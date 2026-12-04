"""Create and preflight a project in a background process."""
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from splat_tools import config, proc, workspace
from splat_tools.result import check


def prepare_scan(scan, root, copy_scan):
    if scan.suffix.lower() == ".spz" or copy_scan:
        copies = root / "scans"
        copies.mkdir(exist_ok=True)
        copy = copies / (uuid.uuid4().hex + ".ply")
        try:
            if scan.suffix.lower() == ".spz":
                cfg = config.load()
                cli = Path(cfg["repo"]) / "perplexity/node_modules/@playcanvas/splat-transform/bin/cli.mjs"
                subprocess.run([cfg["node"], cli, scan, copy], cwd=root, check=True)
            else:
                shutil.copyfile(scan, copy)
        except BaseException:
            copy.unlink(missing_ok=True)
            raise
        scan = copy
    return scan


def create(name, scan, engine, source, copy_scan, report_path):
    cfg = config.load()
    root = workspace.root()
    dest = workspace.named(name)
    if dest.exists():
        raise ValueError("Project already exists. Call open_project or choose a new name.")
    scan = prepare_scan(scan, root, copy_scan)
    tools = Path(cfg["repo"]) / "tools"
    with tempfile.TemporaryDirectory(dir=root, prefix=".install-") as pending:
        args = proc.python_cmd(tools / "new_scan.py", "--name", name, "--ply", scan, "--engine", engine,
                               "--parent", pending, "--install")
        if source:
            args.extend(["--from", source])
        project = Path(pending) / name
        subprocess.run(args, check=True, cwd=pending)
        p = subprocess.run(proc.python_cmd(tools / "preflight.py", project), cwd=project, text=True,
                           encoding="utf-8", errors="replace", stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        print(p.stdout, flush=True)
        checks = []
        for status, tag, message in re.findall(r"^(PASS|WARN|FAIL)\s+(\S+)\s+(.+)$", p.stdout, re.M):
            if tag.startswith("("):
                continue
            checks.append(check("preflight", status, message.strip(), tag=tag,
                                fix="Review the preflight message and retry start_project." if status == "FAIL" else None))
        report = {"ok": p.returncode == 0, "checks": checks, "name": name}
        config.write_json(report_path, report)
        p.check_returncode()
        if not checks:
            raise RuntimeError("Preflight produced no checks.")
        workspace.set_state(project, project=True, engine=engine)
        project.rename(dest)
    workspace.select(dest)


if __name__ == "__main__":
    config.CONFIG_FILE = Path(sys.argv[1])
    create(sys.argv[2], Path(sys.argv[3]), sys.argv[4], sys.argv[5], sys.argv[6] == "copy", Path(sys.argv[7]))

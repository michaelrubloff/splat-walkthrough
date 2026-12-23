"""Create and preflight a project in a background process."""
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from splat_tools import config, engines, maintenance, proc, workspace
from splat_tools.result import check


MAX_SKY_FAR_M = 50_000


def header(scan):
    with scan.open("rb") as f:
        buf = f.read(65536)
    match = re.search(rb"(?m)^end_header\r?\n", buf)
    if not buf.startswith((b"ply\n", b"ply\r\n")) or not match:
        raise ValueError("Incomplete or unrecognized PLY header.")
    return buf[:match.end()]


def prepare_scan(scan, root, copy_scan):
    convert = scan.suffix.lower() == ".spz"
    if not convert:
        hdr = header(scan)
        properties = [p.split() for p in hdr.splitlines() if p.startswith(b"property ")]
        if any(len(p) < 3 for p in properties):
            raise ValueError("Malformed PLY property declaration.")
        convert = (b"\r" in hdr or b"format binary_little_endian 1.0" not in hdr
                   or hdr.count(b"\nelement ") != 1 or any(p[1] != b"float" for p in properties))
    if convert or copy_scan:
        copies = root / "scans"
        copies.mkdir(exist_ok=True)
        cached = None
        if scan.suffix.lower() == ".spz":
            stat = scan.stat()
            key = f"{scan.resolve()}:{stat.st_size}:{stat.st_mtime_ns}"
            cached = copies / (hashlib.sha256(key.encode()).hexdigest() + ".ply")
            if cached.is_file():
                return cached
        copy = copies / (uuid.uuid4().hex + ".ply")
        try:
            if convert:
                cfg = config.load()
                cli = Path(cfg["repo"]) / "perplexity/node_modules/@playcanvas/splat-transform/bin/cli.mjs"
                subprocess.run([cfg["node"], cli, scan, copy], cwd=root, check=True)
            else:
                shutil.copyfile(scan, copy)
        except BaseException:
            copy.unlink(missing_ok=True)
            raise
        if cached:
            copy.replace(cached)
            return cached
        scan = copy
    return scan


def publish(source, dest):
    for attempt in range(7):
        try:
            source.rename(dest)
            return
        except PermissionError:
            if dest.exists() or attempt == 6:
                raise
            time.sleep(.1 * 2 ** attempt)


def _sky_far(sky):
    """Cover the dome at three times its 99.5th-percentile radius."""
    from splat_tools.survey import ply_vertices
    import numpy as np
    vertices, fields = ply_vertices(sky)
    missing = [axis for axis in "xyz" if axis not in fields]
    if missing:
        raise ValueError(f"Missing PLY coordinates: {', '.join(missing)}.")
    x,y,z = (vertices[:,fields.index(axis)] for axis in "xyz")
    radius = np.hypot(x,y,dtype=np.float64)
    np.hypot(radius,z,out=radius)
    if not np.isfinite(radius).all():
        raise ValueError("Non-finite sky coordinates.")
    # Use an observed radius. Interpolating toward one remote splat can swamp a small dome.
    extent = np.percentile(radius,99.5,method="lower",overwrite_input=True)
    return 500*math.ceil(3*extent/500)


def _publish_sky(scan, project, staging, source):
    scene_file = project / "src/scene.json"
    scene = json.loads(scene_file.read_bytes())
    companion = next((p for suffix in ("-sky","_sky") for ext in (".ply",".spz")
                      if (p := scan.with_name(scan.stem+suffix+ext)).is_file()),None)
    if companion is None:
        if not (source and scene.get("sky")):
            return []
        # A same-scan fork can inherit an explicitly configured dome.
        companion = Path(source)/"public"/scene["sky"]
    dome = project/"public/scene_sky.ply"
    previous_far = scene.get("far")
    inherited_far = max(200,previous_far) if isinstance(previous_far,(int,float)) else 200
    try:
        if not companion.is_file():
            raise ValueError("Missing sky file.")
        sky = prepare_scan(companion,staging,False)
        if not sky.is_file():
            raise ValueError("Sky conversion produced no PLY.")
        far = max(inherited_far,_sky_far(sky))
        # A failed copy must not leave a partial dome in the project being published.
        prepared = staging/"prepared-sky.ply"
        shutil.copyfile(sky,prepared)
        prepared.replace(dome)
        config.write_json(scene_file,dict(scene,sky=dome.name,far=min(far,MAX_SKY_FAR_M)))
    except (OSError,ValueError,subprocess.CalledProcessError) as exc:
        dome.unlink(missing_ok=True)
        if "sky" in scene or inherited_far > MAX_SKY_FAR_M:
            scene.pop("sky",None)
            scene.pop("skyNear",None)
            if "far" in scene:
                scene["far"] = min(inherited_far,MAX_SKY_FAR_M)
            config.write_json(scene_file,scene)
        reason = (f"Sky conversion failed with exit code {exc.returncode}."
                  if isinstance(exc,subprocess.CalledProcessError) else str(exc))
        if inherited_far > MAX_SKY_FAR_M:
            reason += f" Far plane clamped to {MAX_SKY_FAR_M} m."
        return [check("sky","WARN",f"Skipped {companion.name}. {reason}")]
    if far > MAX_SKY_FAR_M:
        return [check("sky","WARN",f"{companion.name} (far plane clamped to {MAX_SKY_FAR_M} m)")]
    return [check("sky","PASS",f"{companion.name} (far plane {far:g} m)")]


def create(name, scan, engine, source, copy_scan, report_path):
    cfg = config.load()
    root = workspace.root()
    dest = workspace.named(name)
    if dest.exists():
        raise ValueError("Project already exists. Call open_project or choose a new name.")
    original_scan = scan
    scan = prepare_scan(scan, root, copy_scan)
    tools = Path(cfg["repo"]) / "tools"
    with tempfile.TemporaryDirectory(dir=root, prefix=".install-") as pending:
        args = proc.python_cmd(tools / "new_scan.py", "--name", name, "--ply", scan, "--engine", engine,
                               "--parent", pending)
        if source:
            args.extend(["--from", source])
        project = Path(pending) / name
        subprocess.run(args, check=True, cwd=pending)
        deps = engines.tool(cfg["repo"], "deps")
        engines.install_shared(deps, project, maintenance.run_npm, maintenance.fetch_browser, sys.stderr)
        sky_checks = _publish_sky(original_scan,project,Path(pending),source)
        p = subprocess.run(proc.python_cmd(tools / "preflight.py", project), cwd=project, text=True,
                           encoding="utf-8", errors="replace", stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        print(p.stdout, flush=True)
        checks = []
        for status, tag, message in re.findall(r"^(PASS|WARN|FAIL)\s+(\S+)\s+(.+)$", p.stdout, re.M):
            if tag.startswith("("):
                continue
            checks.append(check("preflight", status, message.strip(), tag=tag,
                                fix="Review the preflight message and retry start_project." if status == "FAIL" else None))
        report = {"ok": p.returncode == 0, "checks": [*checks,*sky_checks], "name": name}
        config.write_json(report_path, report)
        p.check_returncode()
        if not checks:
            raise RuntimeError("Preflight produced no checks.")
        workspace.set_state(project, project=True, engine=engine)
        # A crash after the rename must still be repairable with update_engine.
        config.write_json(project / engines.PENDING, dict(count=0, backup=None))
        publish(project, dest)
        engines.install_shared(deps, dest, maintenance.run_npm, maintenance.fetch_browser, sys.stderr)
        (dest / engines.PENDING).unlink()
    workspace.select(dest)


if __name__ == "__main__":
    config.CONFIG_FILE = Path(sys.argv[1])
    create(sys.argv[2], Path(sys.argv[3]), sys.argv[4], sys.argv[5], sys.argv[6] == "copy", Path(sys.argv[7]))

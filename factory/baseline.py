"""Time one short film from its walk to its cover, stage by stage, on a real clock. It renders, so it needs the GPU to
itself. It stops at the first stage that fails and still writes what it has.

usage: python -I factory/baseline.py <project> --out <new .json file> [--dry-run]
  <project>   a HyperFrames project made for this, with factory/baseline/queensboro.blocking.ts as its src/blocking.ts.
              Its focus, exposure, sound and out/base_* files are written.
"""
import argparse
import datetime
import json
import os
import platform
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import store
from store import FactoryError
import scans
import shots

COVER_S = 9.5
MASTER = "out/base_master_v1.mp4"
PROFILE = "tools/out/profile.json"


def stages(ffmpeg="ffmpeg"):
    def tool(name, *args): return [sys.executable, "-I", f"tools/{name}.py", *args]
    def node(name): return ["node", f"scripts/{name}.mts"]
    return [
        ("focus and checks", [node("export-timeline"), tool("afdepth"), node("export-timeline"), node("glidecheck"),
                              tool("turncheck"), tool("plan"), tool("qa")]),
        ("draft", [tool("hf_render", "--out", "tools/out/pv.mp4", "--res", "preview", "--mode", "meter", "--crf", "20"),
                   tool("vsheet", "tools/out/pv.mp4", "tools/out/pv_sheet.png")]),
        ("metering", [tool("hf_render", "--out", "tools/out/meter.mp4", "--res", "meter", "--mode", "meter"),
                      tool("exposure", "tools/out/meter.mp4", "src/generated/exposure.json")]),
        ("master", [tool("hf_render", "--out", MASTER, "--profile", PROFILE)]),
        ("checks", [tool("shotqa", MASTER, "--", "--no-audio-ok")]),
        ("sound", [tool("audio"), tool("mixbed", "--master", MASTER, "--out", "base_v1", "--lufs", "-14")]),
        ("cover", [[ffmpeg, "-v", "error", "-n", "-ss", str(COVER_S), "-i", MASTER, "-frames:v", "1", "out/base_cover.png"]]),
    ]


def _version(command):
    try:
        said = subprocess.run(command, capture_output=True, text=True, errors="replace", timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return said.splitlines()[0] if said else None


def about(project, ffmpeg):
    package = project / "node_modules/hyperframes/package.json"
    return {"skill": shots.skill_version(), "python": platform.python_version(), "node": _version(["node", "--version"]),
            "ffmpeg": _version([ffmpeg, "-version"]), "system": platform.platform(),
            "hyperframes": store.read_json(package).get("version") if package.is_file() else None,
            "splats": sum(scans.splat_count(project / "public" / n) or 0 for n in scans.film_files(project))}


def measure(project, out, plan, ffmpeg="ffmpeg"):
    """Run the plan and write the record after every command, so a crash loses nothing."""
    record = {"format": "splat-walkthrough-baseline", "version": 1, "project": project.name,
              "startedAt": datetime.datetime.now().isoformat(timespec="seconds"), "finished": False, "gpu": None, "frames": None,
              **about(project, ffmpeg), "stages": []}
    began = time.perf_counter()
    with open(out.with_suffix(".log"), "w", encoding="utf-8", newline="\n") as log:
        for name, commands in plan:
            stage = {"name": name, "seconds": 0, "commands": []}
            record["stages"].append(stage)
            for command in commands:
                print(f"{name}: {subprocess.list2cmdline(command[-4:])}")
                start = time.perf_counter()
                try:
                    result = subprocess.run(command, cwd=project, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                            stderr=subprocess.STDOUT, encoding="utf-8", errors="replace")
                    code, said = result.returncode, result.stdout
                except OSError as exc:
                    code, said = 127, str(exc)
                seconds = time.perf_counter() - start
                log.write(f"--- {name}: {subprocess.list2cmdline(command)}\n{said}\n")
                log.flush()
                rendered = re.search(r": (\d+) frames, .*hardware GPU, (.+)", said)
                if rendered:
                    record["frames"], record["gpu"] = int(rendered[1]), rendered[2].strip()
                stage["commands"].append({"command": Path(command[2] if command[1] == "-I" else command[1] if command[0] == "node"
                                                          else command[0]).name, "seconds": round(seconds, 2), "exit": code})
                stage["seconds"] = round(stage["seconds"] + seconds, 2)
                record["seconds"] = round(time.perf_counter() - began, 2)
                store.write_json(out, record)
                if code:
                    print(f"{name} failed (exit {code}). See {out.with_suffix('.log')}")
                    return record
    record["finished"] = True
    if (project / PROFILE).is_file():
        record["masterProfile"] = store.read_json(project / PROFILE)
    record["files"] = {p.name: p.stat().st_size for p in sorted((project / "out").glob("base_*")) if p.is_file()}
    store.write_json(out, record)
    return record


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("project", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    from presets import ff  # the configured ffmpeg
    plan = stages(ff.FFMPEG)
    if args.dry_run:
        for name, commands in plan:
            for command in commands:
                print(f"{name}: {subprocess.list2cmdline(command)}")
        return
    project, out = args.project.resolve(), args.out.resolve()
    if not (project / "scripts/hf-build.mts").is_file():
        raise FactoryError(f"{project} is not a HyperFrames project")
    if os.path.lexists(out) or (project / MASTER).exists():
        raise FactoryError(f"{out} or the project's {MASTER} exists. Each run needs a new project and a new file")
    out.parent.mkdir(parents=True, exist_ok=True)
    record = measure(project, out, plan, ff.FFMPEG)
    print(f"{record['seconds']:.0f} s, {'finished' if record['finished'] else 'stopped early'}: {out}")
    if not record["finished"]:
        sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except FactoryError as exc:
        sys.exit(f"baseline: {exc}")

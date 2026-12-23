"""Run with a real local PLY path to verify installation and preflight over stdio."""
import argparse
import json
from pathlib import Path
import shutil
import sys
import time

from client import Client, SERVER


def exercise(scan, folder):
    folder.mkdir(parents=True, exist_ok=False)
    config = folder / "local_config.json"
    config.write_text(json.dumps(dict(tools_python=sys.executable, tts_python=sys.executable,
        node=shutil.which("node"), npx=shutil.which("npx"), ffmpeg=shutil.which("ffmpeg"),
        workspace=str(folder / "projects"), repo=str(SERVER.parents[1]))), encoding="utf-8")
    connection = Client(config)
    connection.params.env.update(SPLAT_ENGINES=str(folder / "engines"), SPLAT_CACHE=str(folder / "cache"))
    with connection as client:
        check_install(client, scan)


def check_install(client, scan):
    started = client.call("start_project", name="room", scan_path=str(scan))
    assert started["ok"], started
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        r = client.call("job_status", job_id=started["job_id"])
        if r["state"] != "running":
            assert r["state"] == "done" and r["ok"], r
            assert r["checks"] and all(c["status"] != "FAIL" for c in r["checks"]), r
            print(r)
            return
        time.sleep(1)
    raise TimeoutError("Project installation and preflight did not finish")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scan", type=Path)
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    exercise(args.scan.resolve(strict=True), args.folder.resolve())

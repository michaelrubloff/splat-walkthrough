import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

import numpy as np
import pytest
from PIL import Image, ImageDraw

from client import Client, SERVER
from smoke_hyperframes import write_test_wall
from splat_tools import tools_doctor, workspace


REPO = SERVER.parents[1]


def finish(client, name, **args):
    result = client.call(name, **args)
    if "job_id" in result:
        job = result["job_id"]
        for _ in range(150):
            result = client.call("job_status", job_id=job)
            if result["state"] != "running":
                break
            time.sleep(.4)
        else:
            pytest.fail(f"{job} did not finish")
    return result


def test_diagnose_hole(configured):
    client = Client(configured)
    rows = client.call("diagnose", words="there is a hole of splats in the 4K")["rows"]
    assert rows[0]["tag"] == "[pixel-radius]"
    assert 1 <= len(rows) <= 3 and rows[0]["can_measure"]
    assert not client.call("diagnose", words="xyzzy")["ok"]


def test_scan_stats(configured, room_ply):
    with Client(configured) as client:
        r = finish(client, "scan_stats", scan_path=str(room_ply))
    assert r["ok"] and 15000 < r["splats"] < 25000
    assert set(r["bounds"]) == {"x", "y", "z"}
    assert r["scale_m"]["p999"] >= r["scale_m"]["p50"] > 0


def test_foreground_depth_survives_occluded_white_background():
    # A small white layer is separated from the nearest surrounding surface;
    # many pale splats behind that surface also project into the white mask.
    patch = [(0.80, 400, .98, 1.0), (0.85, 200, .98, 1.0),
             (1.25, 500, .70, 0.0), (1.30, 500, .70, 0.0),
             (1.80, 5000, .70, .7), (1.85, 5000, .70, .7)]
    ring = [(1.25, 400, .70, 0.0), (1.30, 400, .70, 0.0),
            (1.80, 6000, .70, .7), (1.85, 6000, .70, .7)]
    depth, surface = tools_doctor.layer_depths(patch, ring)
    assert .80 <= depth < .90 and 1.25 <= surface < 1.40


def test_distance_note_beyond_room():
    note = tools_doctor.distance_note({"id": "c4", "near_limit_m": 20.05}, {"length_m": 5.59, "width_m": 2.27})
    assert "c4" in note and "20.05 m" in note and "farther than the scan allows" in note
    assert "Keep the camera at least" not in note


def test_distance_note_within_room():
    note = tools_doctor.distance_note({"id": "c4", "near_limit_m": 1.4}, {"length_m": 5.59, "width_m": 2.27})
    assert "Keep the camera at least 1.40 m away" in note


def test_report_card(configured, room_ply):
    with Client(configured) as client:
        r = finish(client, "report_card", scan_path=str(room_ply), ceiling_height_m=2.6)
    assert r["ok"], r
    report = Path(r["report"]).read_text(encoding="utf-8")
    assert report.count("\n") > 8
    assert "slope" in report and "c1" in report and "smear" in report
    assert report.strip().splitlines()[-1] in r["summary"]


def make_fault(source, dest):
    return subprocess.run([sys.executable, "-I", REPO / "perplexity/sample/make_faulty.py",
                           source, dest, "--center", "2", "1.65", "0", "--radius", "0.075"],
                          cwd=dest.parent, capture_output=True)


def test_fault_generator_refuses_existing_file(tmp_path):
    source = tmp_path / "wall.ply"
    write_test_wall(source)
    before = source.read_bytes()
    assert make_fault(source, source).returncode != 0
    dest = tmp_path / "existing.ply"
    dest.write_bytes(before)
    assert make_fault(source, dest).returncode != 0
    assert source.read_bytes() == dest.read_bytes() == before


@pytest.fixture
def faulty_project(configured, tmp_path):
    source = tmp_path / "wall.ply"
    wall = tmp_path / "wall-template.ply"
    write_test_wall(wall)
    # Saturated wall so the core tool can separate it from the inserted white patch.
    with wall.open("rb") as f:
        header = b""
        while not header.endswith(b"end_header\n"):
            header += f.readline()
        data = np.frombuffer(f.read(), dtype="<f4").reshape(-1, 14).copy()
        data[:, 3:6] = [-1.4, .8, -1.4]
        source.write_bytes(header + data.tobytes())
    faulty = tmp_path / "faulty.ply"
    made = make_fault(source, faulty)
    assert made.returncode == 0, made.stderr
    root = workspace.root()
    subprocess.run([sys.executable, "-I", REPO / "tools/new_scan.py", "--name", "box", "--ply", faulty,
                    "--engine", "hyperframes", "--parent", root], check=True)
    project = root / "box"
    workspace.set_state(project, project=True, master=True, walk_plan=True)
    workspace.select(project)
    out = project / "tools/out"
    timeline = dict(size=[1920, 1080], fps=30, hfov=64, perFrame=[dict(x=0, y=1.65, z=0, yaw=0, pitch=0)])
    (out / "timeline.json").write_text(json.dumps(timeline), encoding="utf-8")
    img = Image.new("RGB", (960, 540), (25, 145, 25))
    ImageDraw.Draw(img).ellipse((449, 239, 511, 301), fill="white")
    img.save(out / "frame.png")
    video = project / "out/box_master_v1.mp4"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-loop", "1", "-i", out / "frame.png",
                    "-r", "30", "-frames:v", "6", "-pix_fmt", "yuv420p", video], check=True)
    return project, faulty, video


def test_blotch_and_patch_preserve_original(configured, faulty_project):
    project, original, video = faulty_project
    before = hashlib.sha256(original.read_bytes()).digest(), original.stat().st_mtime_ns
    args = dict(frame=0, box="400,190,560,350", video=str(video))
    with Client(configured) as client:
        found = finish(client, "find_blotch", **args)
        assert found["ok"] and "in front" in found["summary"], found
        patched = finish(client, "patch_blotch", **args)
    assert patched["ok"] and patched["recolored"] > 0, patched
    assert patched["before_count"] == patched["after_count"]
    clean = Path(patched["clean_ply"])
    assert clean.name.endswith("_clean.ply") and clean.is_relative_to(project)
    assert (project / "public/scene.ply").samefile(clean)
    assert Path(json.loads((project / "src/scene.json").read_text())["ply"]).samefile(clean)
    assert (hashlib.sha256(original.read_bytes()).digest(), original.stat().st_mtime_ns) == before
    assert not clean.samefile(original)


def test_measured_video_returns_check_for_each_test(configured, faulty_project):
    project, _, video = faulty_project
    for name in ("dupes", "popcheck", "clipcheck"):
        (project / "tools" / f"{name}.py").write_bytes(b"raise RuntimeError('obsolete project tool')")
    with Client(configured) as client:
        r = finish(client, "measure_video", video=str(video))
        assert {"vidqa", "dupes", "pops", "exposure"} <= {c["name"] for c in r["checks"]}, r
        compare = finish(client, "compare_videos", before=str(video), after=str(video))
        assert any(c["tag"] == "[versions]" for c in compare["checks"]), compare

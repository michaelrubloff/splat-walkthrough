import json
from pathlib import Path
import shutil
import sys

import pytest


SERVER = Path(__file__).resolve().parents[1] / "server"
sys.path.insert(0, str(SERVER))


def pytest_addoption(parser):
    parser.addoption("--walk-scan", help="Real indoor Gaussian PLY for the GPU acceptance test.")
    parser.addoption("--walk-plan", help="Fixed walk plan JSON matched to that test scan.")


@pytest.fixture(autouse=True)
def isolated_stores(tmp_path, tmp_path_factory, monkeypatch):
    # Keep real package installs within this pytest run and reuse them between projects.
    monkeypatch.setenv("SPLAT_ENGINES", str(tmp_path_factory.getbasetemp() / "node-engines"))
    monkeypatch.setenv("SPLAT_CACHE", str(tmp_path / "cache"))


@pytest.fixture
def configured(tmp_path, monkeypatch):
    from splat_tools import config

    path = tmp_path / "local_config.json"
    data = dict(tools_python=sys.executable, tts_python=sys.executable,
                node=shutil.which("node"), npx=shutil.which("npx"), ffmpeg=shutil.which("ffmpeg"),
                workspace=str(tmp_path / "workspace"), repo=str(SERVER.parents[1]))
    Path(data["workspace"]).mkdir()
    path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(config, "CONFIG_FILE", path)
    return path


@pytest.fixture
def room_ply(tmp_path):
    from room_fixture import write_room
    return write_room(tmp_path / "test room.ply")


@pytest.fixture
def project_with_room(configured, room_ply):
    import subprocess
    from splat_tools import workspace

    root = workspace.root()
    subprocess.run([sys.executable, "-I", SERVER.parents[1] / "tools/new_scan.py", "--name", "room",
                    "--ply", room_ply, "--engine", "hyperframes", "--parent", root], check=True)
    p = root / "room"
    workspace.set_state(p, project=True, engine="hyperframes")
    workspace.select(p)
    return p


@pytest.fixture
def surveyed_project(project_with_room):
    import subprocess
    from splat_tools import survey

    subprocess.run([sys.executable, "-I", SERVER.parents[1] / "tools/deps.py", "install", project_with_room],
                   check=True)
    survey.run(project_with_room, ceiling_height_m=2.6)
    return project_with_room


@pytest.fixture
def good_plan():
    return {"promise":"Visit the cabinet and the panel.", "viewer":"a visitor", "length_s":32,
            "start":"c2", "end":"centre", "stops":[{"subject":"c1","pause_s":3,"lean":False},
                                                   {"subject":"c3","pause_s":3,"lean":False}]}

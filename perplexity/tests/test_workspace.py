from pathlib import Path
import json
from PIL import Image
import pytest
from splat_tools import workspace
from client import Client


def test_spz_conversion_keeps_original(configured, tmp_path):
    import gzip
    import struct
    from splat_tools.project_job import prepare_scan
    # SPZ v2, SH0: one fixed-point position, alpha, RGB, scale and quaternion.
    blob = gzip.compress(struct.pack("<IIIBBBB", 0x5053474e, 2, 1, 0, 12, 0, 0)
                         + bytes(9) + bytes([255, 127, 127, 127, 128, 128, 128, 128, 128, 128]))
    scan = tmp_path / "tiny.spz"
    scan.write_bytes(blob)
    converted = prepare_scan(scan, workspace.root(), False)
    assert converted.suffix == ".ply" and converted.read_bytes().startswith(b"ply\n")
    assert scan.read_bytes() == blob


def test_invalid_ply_refused_before_install(configured, tmp_path):
    scan = tmp_path / "broken.ply"
    scan.write_bytes(b"ply\nformat binary_little_endian 1.0\n")
    answer = Client(configured).call("start_project", name="broken", scan_path=str(scan))
    assert not answer["ok"] and "PLY" in answer["summary"] and "job_id" not in answer


def test_transient_windows_directory_lock(monkeypatch, tmp_path):
    from splat_tools.project_job import publish
    source, dest = tmp_path / "staging", tmp_path / "ready"
    source.mkdir()
    original = Path.rename
    attempts = []
    def delayed(path, target):
        attempts.append(path)
        if len(attempts) == 1:
            raise PermissionError("folder still open")
        return original(path, target)
    monkeypatch.setattr(Path, "rename", delayed)
    publish(source, dest)
    assert dest.is_dir() and len(attempts) == 2


def test_out_of_order_and_restart(configured):
    p = workspace.root() / "room"
    p.mkdir()
    workspace.set_state(p, project=True)
    workspace.select(p)
    assert workspace.current() == p
    assert "survey_scan" in workspace.require(p, "project", "survey")
    workspace.set_state(p, survey=True)
    assert workspace.require(p, "project", "survey") is None
    assert Client(configured).call("open_project", name="room")["ok"]
    assert workspace.state(p)["survey"]


def test_source_validation(configured):
    client = Client(configured)
    missing = client.call("start_project", name="x", scan_path=str(configured.parent / "a b.ply"))
    assert not missing["ok"] and "exist" in missing["summary"].lower()
    assert not client.call("open_project", name="../outside")["ok"]
    if Path(configured).drive:
        other = "Z" if Path(configured).drive.upper() != "Z:" else "X"
        answer = client.call("start_project", name="x", scan_path=f"{other}:/far/scan.ply")
        assert not answer["ok"] and "copy_scan" in answer["next"]


def test_look_returns_caption_and_scaled_jpeg(configured):
    project = workspace.root() / "room"
    (project / "out").mkdir(parents=True)
    workspace.set_state(project, project=True)
    workspace.select(project)
    Image.new("RGB", (1500, 800), "blue").save(project / "out/survey_plan.png")
    client = Client(configured)
    content = client.content("look", target="plan")
    assert json.loads(content[0].text)["ok"] and content[-2].type == "text"
    assert content[-1].type == "image" and content[-1].mime_type == "image/jpeg"
    import base64, io
    assert Image.open(io.BytesIO(base64.b64decode(content[-1].data))).width == 960
    (project / "perplexity_survey.json").write_text('{"candidates":[{"id":"c1"}]}')
    assert "c1" in str(client.call("look", target="c99"))
    assert not client.call("look", target=str(configured))["ok"]

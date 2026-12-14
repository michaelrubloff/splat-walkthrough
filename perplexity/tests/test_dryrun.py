import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from splat_tools import (checks, config, doorway, proc, project_job, tools_doctor, tools_fx,
                         tools_sound, tools_walk, walk_backup, walkplan, workspace)


@pytest.mark.parametrize("names,heard,errors", [
    (["QUEENSBORO"], "Queensborough", 0), ([], "Queensborough", 1),
    (["Queensboro"], "Albany", 1), (["Queensboro"], "Queensborough today", 1)])
def test_names(project_with_room, monkeypatch, names, heard, errors):
    p = project_with_room
    workspace.set_state(p, master=True)
    config.write_json(p / "tools/out/timeline.json", dict(frames=150, fps=30))
    script = dict(names=names, lines=[dict(start_s=0, end_s=4, text="At Queensboro.")])
    assert json.loads(tools_sound.submit_script(script))["ok"]
    assert not json.loads(tools_sound.submit_script(dict(script, names="Queensboro")))["ok"]
    monkeypatch.setattr(tools_sound, "_ensure_models", lambda p: None)
    output = f"line  1: DIFF heard: At {heard}.\nword differences: {len(heard.split())}/2"
    monkeypatch.setattr(tools_sound, "_run", lambda p, file, **kw: (0, output if file == "vocheck.py" else ""))
    reply = tools_sound.speak(p)
    assert reply["ok"] == (errors == 0)
    assert reply["checks"][-1]["value"] == errors
    if errors:
        assert any("names" in (c["fix"] or "") for c in reply["checks"] if c["status"] == "FAIL")
    else:
        assert any(c["status"] == "WARN" and "Queensboro" in str(c) and "Queensborough" in str(c)
                   for c in reply["checks"])


def test_cached_spz(configured, room_ply, monkeypatch):
    scan = room_ply.with_suffix(".spz")
    scan.touch()
    calls = []

    def convert(cmd, **kwargs):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(room_ply.read_bytes())
    with monkeypatch.context() as m:
        m.setattr(project_job.subprocess, "run", convert)
        cached = project_job.prepare_scan(scan, workspace.root(), False)
        assert project_job.prepare_scan(scan, workspace.root(), False) == cached
    assert len(calls) == 1
    monkeypatch.setattr(tools_doctor, "_job", lambda name, fn, project=None, **kw: fn(workspace.root(), **kw))
    assert json.loads(tools_doctor.report_card(str(scan), size="as captured"))["ok"]
    assert json.loads(tools_doctor.scan_stats(str(scan)))["splats"] > 15000
    assert json.loads(tools_doctor.scan_stats(str(configured)))["summary"] == "Supply an absolute PLY or SPZ file path."


@pytest.mark.parametrize("options,source", [({"size": "as captured"}, "as captured"),
                                           ({"longest_wall_m": 6}, "longest wall"), ({}, "assumed")])
def test_report_size(configured, room_ply, monkeypatch, options, source):
    monkeypatch.setattr(tools_doctor, "_job", lambda name, fn, **kw: fn(workspace.root(), **kw))
    r = json.loads(tools_doctor.report_card(str(room_ply), **options))
    assert r["ok"], r
    report = Path(r["report"]).read_text(encoding="utf-8")
    assert source in report and source in r["summary"]
    warns = [c for c in r["checks"] if c["name"] == "scale-assumed"]
    if options:
        assert not warns and "assumed" not in report + r["summary"]
    else:
        assert "report_card" in warns[0]["fix"]


def test_remove_in_menu(configured):
    from client import Client
    with Client(configured) as client:
        assert client.call("how_to", entry="place-shifter")["ok"]
        assert "remove_doorway" in client.names()


def test_length_retry(configured, monkeypatch, tmp_path):
    measured = []

    def fake_write(stage, plan, **kw):
        if plan["length_s"] < 58:
            raise walkplan.TooLong("Minimum length_s 58.")
        config.write_json(stage / "perplexity_plan.json", dict(plan=plan))
        return {}

    def fake_checks(stage, kind):
        assert kind == "walk"
        length = workspace.current_plan(stage)["length_s"]
        measured.append(length)
        return [dict(name="focus", status="FAIL" if length < 62 else "PASS")]

    monkeypatch.setattr(walkplan, "write", fake_write)
    monkeypatch.setattr(checks, "run", fake_checks)
    monkeypatch.setattr(proc, "run", lambda *args: SimpleNamespace(code=0))
    config.write_json(tmp_path / "perplexity_plan.json", dict(plan=dict(length_s=55)))
    for start in (40, 55, 58):
        measured.clear()
        r = doorway.measure_lengths(tmp_path, dict(length_s=start), {}, None, {})
        assert not r["ok"] and "focus" in r["summary"] and "58" not in r["summary"]
        assert r["next"] == ("Ask the user whether the film may run 62 s. If yes, call add_doorway again "
                             "with the same portal and length_s 62.")
        assert measured == list(range(58, 63))
    measured.clear()
    assert doorway.measure_lengths(tmp_path, dict(length_s=62), {}, None, {}) == {}
    assert measured == [62]

    def fail(stage, kind):
        measured.append(workspace.current_plan(stage)["length_s"])
        return [dict(name="focus", status="FAIL")]

    monkeypatch.setattr(checks, "run", fail)
    monkeypatch.setattr(walkplan, "write", lambda stage, plan, **kw: config.write_json(
        stage / "perplexity_plan.json", dict(plan=plan)))
    for start, last in ((35, 45), (119, 120)):
        measured.clear()
        r = doorway.measure_lengths(tmp_path, dict(length_s=start), {}, None, {})
        assert not r["ok"] and "focus" in r["summary"]
        assert "open_at_stop" in r["next"] and "Walk Director" in r["next"]
        assert measured == list(range(start, last + 1))


def test_progress(configured, monkeypatch):
    from splat_tools import jobs, tools_shared
    monkeypatch.setattr(tools_shared, "STATUS_WAIT_S", 0)
    monkeypatch.setattr(jobs, "status", lambda job: dict(kind="add_doorway", state="running", seconds=42,
                                                         log_tail="Checking doorway at 61 s.\n"))
    assert "61 s" in json.loads(tools_shared.job_status("j1"))["summary"]


def test_backup_scan(project_with_room, monkeypatch):
    from zipfile import ZipFile
    p = project_with_room
    scene = doorway.read(p / "src/scene.json")
    scene.update(places=[dict(name="studio")], portals=[dict(to="studio")])
    config.write_json(p / "src/scene.json", scene)
    config.write_json(p / "perplexity_plan.json", dict(plan={}, portals=dict(place="studio")))
    scan = p / "public/studio.ply"
    scan.write_bytes(b"second scan")
    (p / "tools/out/splats_1.npy").write_bytes(b"regenerable cache")
    walk_backup.save(p)
    with ZipFile(p / walk_backup.ARCHIVE) as archive:
        assert "public/studio.ply" not in archive.namelist()
        assert "tools/out/splats_1.npy" not in archive.namelist()
    sibling, = [f for f in p.glob("*.ply") if f.samefile(scan)]
    walk_backup.save(p)
    scan.unlink()
    walk_backup.restore(p)
    assert scan.samefile(sibling) and scan.read_bytes() == b"second scan"
    scan.unlink()
    scan.write_bytes(b"replacement")
    walk_backup.save(p)
    assert sibling.samefile(scan)
    config.write_json(p / "perplexity_plan.json", dict(plan={}, portals=None))
    walk_backup.save(p)
    assert not sibling.exists() and scan.read_bytes() == b"replacement"

    config.write_json(p / "perplexity_plan.json", dict(plan={}, portals=dict(place="studio")))

    def no_links(*args):
        raise OSError("hard links unavailable")

    with monkeypatch.context() as patch:
        patch.setattr("os.link", no_links)
        walk_backup.save(p)
        assert not sibling.samefile(scan)
        scan.unlink()
        walk_backup.restore(p)
        assert scan.read_bytes() == b"replacement" and not sibling.samefile(scan)

    # Legacy backups contain the published PLY inside the archive.
    with ZipFile(p / walk_backup.ARCHIVE, "a") as archive:
        archive.writestr("public/studio.ply", b"old scan")
    sibling.unlink()
    walk_backup.restore(p)
    assert scan.read_bytes() == b"old scan"


def test_master_next(project_with_room, monkeypatch):
    p = project_with_room
    config.write_json(workspace.root() / "entry.json", {"entry": "place-shifter"})
    config.write_json(p / "tools/out/timeline.json", dict(frames=90))
    monkeypatch.setattr(tools_walk, "_execute", lambda *args: None)
    monkeypatch.setattr(tools_walk, "video_checks", lambda *args, **kw: [])
    (p / "out/room_share_v1.mp4").touch()
    assert tools_walk.build_master(p)["next"] == "Call fx_summary."


def test_focus_next(project_with_room, monkeypatch):
    monkeypatch.setattr(checks, "run", lambda *args: [dict(name="focus", status="FAIL", fix="Increase standoff_m.")])
    monkeypatch.setattr(proc, "run", lambda *args: SimpleNamespace(code=0, out="PASS"))
    r = tools_fx.measure_effects(project_with_room)
    for instruction in (r["next"], r["checks"][0]["fix"]):
        assert "focus" in instruction and "Walk Director" in instruction and "submit_effects" not in instruction


@pytest.mark.node
def test_replace_doorway(surveyed_project, good_plan, room_ply, monkeypatch):
    def focus(stage, kind):
        assert stage != surveyed_project and kind == "walk"
        return [dict(name="focus", status="FAIL" if workspace.current_plan(stage)["length_s"] < 35 else "PASS")]

    monkeypatch.setattr(checks, "run", focus)
    p = surveyed_project
    walkplan.write(p, good_plan)
    workspace.set_state(p, walk_plan=True)
    walk_backup.save(p)
    second = p.parent / "original.ply"
    second.write_bytes(room_ply.read_bytes())
    portal = dict(name="studio", to_scan=str(second), to_ceiling_height_m=2.6, open_at_stop=1,
                  ring_near="c1", style="morph", mask="ribbon bloom", length_s=35)
    files = ["src/scene.json", "perplexity_plan.json", "perplexity_state.json", "src/blocking.ts",
             "tools/out/timeline.json"]
    before = [(p / path).read_bytes() for path in files]
    failed = doorway.build(p, dict(portal, length_s=34))
    assert not failed["ok"] and "length_s" in failed["next"]
    assert "length_s 35" in failed["next"] and "focus" in failed["summary"]
    assert before == [(p / path).read_bytes() for path in files]
    assert not (p / "public/studio.ply").exists()
    assert all("remove_doorway" not in str(c) for c in failed["checks"])
    r = doorway.build(p, portal)
    assert r.get("ok", True), r
    assert "facing studio's c" in r["summary"] and "m from studio's c" in r["summary"]
    assert "Opens at stop 1 (c3)" in r["summary"] and "32" in r["summary"] and "35" in r["summary"]
    assert any(c["status"] == "WARN" and "stop 0" in str(c) for c in r["checks"])
    assert doorway.read(p / "perplexity_plan.json")["portals"]["open_at_stop"] == 2
    assert "remove_doorway" in doorway.build(p, portal)["next"]
    for restore in (False, True):
        if restore:
            assert doorway.build(p, portal).get("ok", True)
            walk_backup.restore(p)
        else:
            workspace.set_state(p, fx_stills=True, fx_checks=True, master=True, preview=True)
            assert json.loads(doorway.remove_doorway())["ok"]
            assert not any(workspace.state(p)[key] for key in
                           ("fx_stills", "fx_checks", "master", "preview", "walk_checks"))
        assert not (p / "public/studio.ply").exists() and second.read_bytes() == room_ply.read_bytes()
        scene = doorway.read(p / "src/scene.json")
        assert not scene.get("places") and not scene.get("portals")
        saved = doorway.read(p / "perplexity_plan.json")
        assert not saved.get("portals") and not saved["effects"]
        assert not workspace.state(p)["effects"]
        assert not (p / "perplexity_survey_1.json").exists()


def _soft_project(tmp_path, monkeypatch):
    from splat_tools import tools_doctor
    out = tmp_path / "tools/out"
    out.mkdir(parents=True)
    sigma = [1.0] * 90
    sigma[10], sigma[60] = 9.0, 3.5
    (out / "focus_center.json").write_text(json.dumps({"sigma": sigma}), encoding="utf-8")
    (out / "timeline.json").write_text(json.dumps({"fps": 30}), encoding="utf-8")
    monkeypatch.setattr(tools_doctor, "_run", lambda *a, **k: None)
    return tools_doctor


def test_softness_reports_the_viewers_time(tmp_path, monkeypatch):
    doctor = _soft_project(tmp_path, monkeypatch)
    answer = json.loads(doctor._softness(tmp_path, at_s=2.0))
    assert answer["at"] == {"frame": 60, "seconds": 2.0, "pixels": 3.5}
    assert answer["summary"] == "Center blur is 3.5 px at 2.0 s. The softest moment is 9.0 px at 0.33 s."
    assert answer["next"] == "Call look with frame:60, then frame:59 and frame:61."
    assert answer["softest"][0]["frame"] == 10


def test_softness_without_a_time_is_unchanged(tmp_path, monkeypatch):
    doctor = _soft_project(tmp_path, monkeypatch)
    answer = json.loads(doctor._softness(tmp_path))
    assert "at" not in answer and answer["next"] == "Call look with frame:10."


def test_softness_refuses_a_time_outside_the_film(tmp_path, monkeypatch):
    doctor = _soft_project(tmp_path, monkeypatch)
    with pytest.raises(ValueError, match="between 0 and 2.97"):
        doctor._softness(tmp_path, at_s=20)


@pytest.mark.parametrize("entry,after", [("place-shifter", "Call list_effects."),
                                         ("sound-stage", "Call submit_script or floor_under_steps.")])
def test_moments_next(project_with_room, monkeypatch, entry, after):
    p = project_with_room
    workspace.set_state(p, walk_checks=True)
    config.write_json(workspace.root() / "entry.json", {"entry": entry})
    monkeypatch.setattr(tools_sound.narration, "moments", lambda project: [dict(stop=0)])
    assert json.loads(tools_sound.walk_moments())["next"] == after

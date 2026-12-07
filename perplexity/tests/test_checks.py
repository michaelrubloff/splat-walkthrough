import json
import pytest
from client import Client
from splat_tools import checks, config, tools_walk, walkplan, workspace


def test_check_before_plan(configured, project_with_room):
    workspace.set_state(project_with_room,survey=True)
    r = Client(configured).call("check_walk")
    assert not r["ok"] and "submit_walk_plan" in r["next"]


def test_restore_without_passing_walk(configured):
    project = workspace.root() / "room"
    project.mkdir()
    workspace.select(project)
    reply = json.loads(tools_walk.restore_walk_plan())
    assert not reply["ok"] and "passing" in reply["summary"].lower()


@pytest.mark.parametrize("repaired", [False, True])
def test_restore_last_passing_walk(configured, good_plan, monkeypatch, repaired):
    project = workspace.root() / "room"
    files = ["src/blocking.ts", "tools/subjects.json", "tools/out/timeline.json", "src/generated/afdepth.json",
             "tools/out/focus_center.json", "tools/out/qa_path.png", "tools/out/focuscheck.png"]
    for name in files:
        path = project / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(name.encode())
    workspace.select(project)
    workspace.set_state(project, project=True, walk_plan=True, master=True, fx_checks=True, preview=repaired)
    record = project / "perplexity_plan.json"
    config.write_json(record, dict(plan=good_plan, effects=[], portals=None))
    # A successful automatic repair writes its own plan and files before the check returns.
    def repair(folder, rows):
        plan = dict(good_plan, length_s=45)
        config.write_json(record, dict(plan=plan, effects=[], portals=None))
        (folder / "src/blocking.ts").write_bytes(b"repaired")
        return plan, [], "the film is 45 s long"

    failure = [{"status": "FAIL", "name": "turns"}]
    monkeypatch.setattr(checks, "run", lambda *args: failure if repaired else [])
    monkeypatch.setattr(tools_walk, "_repair", repair)
    assert tools_walk.measure_walk(project)["ok"]
    expected = {name: (project / name).read_bytes() for name in [*files, record.name]}
    # A master rendered after the check belongs to the saved walk too.
    workspace.set_state(project, master=True, master_path="out/m_v1.mp4")
    flags = workspace.state(project)
    for name in expected:
        (project / name).write_bytes(b"revision")
    places = project / "tools/out/places.json"
    places.write_bytes(b"revision only")
    workspace.set_state(project, walk_checks=False, master=False, fx_checks=False, preview=False, script=True)
    monkeypatch.setattr(checks, "run", lambda *args: failure)
    monkeypatch.setattr(tools_walk, "_repair", lambda *args: None)
    for _ in range(2):
        failed = tools_walk.measure_walk(project)
        assert not failed["ok"] and "restore_walk_plan" in failed["next"]
    reply = json.loads(tools_walk.restore_walk_plan())
    assert reply["ok"] and reply["summary"] == "Restored the last walk that passed its checks."
    assert workspace.state(project) == {**flags, "script": True}
    assert not places.exists()
    assert all((project / name).read_bytes() == content for name, content in expected.items())


@pytest.mark.node
def test_walk_checks_are_measured_and_actionable(surveyed_project, good_plan):
    walkplan.write(surveyed_project,good_plan)
    rows = checks.run(surveyed_project,"walk")
    assert {"body clearance","view distance","turns","focus","height","aim","budget","typecheck"} <= {c["name"] for c in rows}
    assert all(c["status"] in ("PASS","WARN","FAIL") and c["tag"] for c in rows)
    assert all(c["fix"] for c in rows if c["status"]=="FAIL")

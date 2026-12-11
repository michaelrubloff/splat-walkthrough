import json
import pytest
from client import Client
from splat_tools import checks, config, tools_walk, walkplan, workspace


@pytest.mark.parametrize("output, remedy", [
    ("path             2.00  8.00   1.00   1.00   43.0   43.0 walk FAST\n"
     "whole clip: peak angular speed 43.0 deg/s at 6.0 s; time over 30 deg/s: 2.0 s", "8 s turn cap"),
    ("lens acceleration: max 1.14 m/s^2 at 37.0 s (limit 1.0)", "standoff_m"),
])
def test_turn_fix_addresses_the_measured_failure(output, remedy):
    row = checks._turns(output, 85, "[turn-speed]")
    assert remedy in row["fix"] and "length_s" not in row["fix"]


@pytest.mark.parametrize("dur,at_cap",[(5.90,False),(8.00,True)])
def test_fast_helper_row_preserves_its_name_and_clock(dur,at_cap):
    output = ("path             0.00  2.00   1.00   1.00   38.0   38.0 walk FAST\n"
              f"turn 1           6.23  {dur:.2f}  -0.01    nan   43.0    nan walk FAST OVERLAP\n"
              "whole clip: peak angular speed 43.0 deg/s at 12.0 s")
    fix = checks._turns(output,55,"[turn-speed]")["fix"]
    assert "turn 1" in fix and "standoff_m" in fix and "length_s" not in fix
    assert ("8 s turn cap" in fix) == at_cap


@pytest.mark.parametrize("failure",[
    "whole clip: peak angular speed 41.0 deg/s at 4.0 s",
    "lens acceleration: max 1.18 m/s^2 at 6.8 s",
])
def test_walking_bend_and_fast_short_leg_have_actionable_speed_advice(failure):
    text = "path             2.00  2.30   3.00   3.00   41.0   41.0 walk" + (
        " FAST" if "angular" in failure else "") + "\n" + failure
    timeline = dict(fps=1,stops=[dict(dep=2),dict(arr=7,dep=10)],
                    perFrame=[dict(bx=min(4,max(0,t-2)*.8),bz=0,speed=.8) for t in range(11)])
    fix = checks._turns(text,55,"[turn-speed]",timeline)["fix"]
    assert "length_s" in fix and "straighter approach" not in fix


def test_lurch_does_not_report_a_passing_turn_as_a_second_failure():
    output = ("path             2.00  6.20   1.00   1.00   31.7   31.7 walk\n"
              "whole clip: peak angular speed 31.7 deg/s at 6.0 s; time over 30 deg/s: 0.5 s\n"
              "lens acceleration: max 1.03 m/s^2 at 37.0 s (limit 1.0)")
    row = checks._turns(output, 55, "[turn-speed]")
    assert "lurches" in row["value"] and "turns at" not in row["value"]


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

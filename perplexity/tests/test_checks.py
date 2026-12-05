import pytest
from client import Client
from splat_tools import checks, walkplan


def test_check_before_plan(configured, project_with_room):
    from splat_tools import workspace
    workspace.set_state(project_with_room,survey=True)
    r = Client(configured).call("check_walk")
    assert not r["ok"] and "submit_walk_plan" in r["next"]


@pytest.mark.node
def test_walk_checks_are_measured_and_actionable(surveyed_project, good_plan):
    walkplan.write(surveyed_project,good_plan)
    rows = checks.run(surveyed_project,"walk")
    assert {"body clearance","view distance","turns","focus","height","aim","budget","typecheck"} <= {c["name"] for c in rows}
    assert all(c["status"] in ("PASS","WARN","FAIL") and c["tag"] for c in rows)
    assert all(c["fix"] for c in rows if c["status"]=="FAIL")

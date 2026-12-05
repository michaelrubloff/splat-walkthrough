import json
import pytest
from splat_tools import fxsheet, workspace
from client import Client


SURVEY = {"candidates": [{"id": "c3", "u": 2., "v": 1., "y": 1.5}]}
PLAN = {"stops": [{"subject": "c3", "pause_s": 3}, {"subject": "c3", "pause_s": 3}]}


def cue(kind="snow", stop=2, where="walker", **kw):
    return {"effects": [{"kind": kind, "when": {"at_stop": stop, "after_s": .5},
                         "where": where, "strength": "medium", **kw}]}


def test_snow_cue():
    c, = fxsheet.to_cues(cue(), SURVEY, PLAN)
    assert c["kind"] == "snow" and c["at"] == {"a": ["arr", 2], "o": .5} and c["grow"] == 4


def test_unknown_kind_lists_six():
    with pytest.raises(fxsheet.Invalid) as e:
        fxsheet.to_cues(cue("fog"), SURVEY, PLAN)
    assert all(kind in str(e.value) for kind in ("dissolve", "scan", "night", "snow", "unroll", "ripple"))


def test_stop_out_of_range():
    with pytest.raises(fxsheet.Invalid, match="stop"):
        fxsheet.to_cues(cue(stop=9), SURVEY, PLAN)


def test_moments_use_the_same_stop_numbers_as_effects(tmp_path):
    from splat_tools import script
    folder = tmp_path / "tools/out"
    folder.mkdir(parents=True)
    timeline = dict(frames=150, fps=30, stops=[dict(arr=0, dep=1), dict(arr=4, dep=5)], looks=[])
    (folder / "timeline.json").write_text(json.dumps(timeline))
    assert {"t0": 4, "t1": 5, "what": "at stop 1"} in script.moments(tmp_path)


def test_location_undo_and_invalid_time():
    c, = fxsheet.to_cues(cue("dissolve", 1, "c3", undo_at_stop=2), SURVEY, PLAN)
    assert c["from"] == [2., 1., 1.5] and c["back"] == {"a": ["arr", 2], "o": 0}
    with pytest.raises(fxsheet.Invalid, match="c3"):
        fxsheet.to_cues(cue("scan", 1, "absent"), SURVEY, PLAN)
    invalid = cue()
    invalid["effects"][0]["when"]["after_s"] = float("nan")
    with pytest.raises(fxsheet.Invalid):
        fxsheet.to_cues(invalid, SURVEY, PLAN)


def test_timed_walker_uses_position_at_requested_offset():
    positions = {(1, .5): [2., 3., 1.6]}
    c, = fxsheet.to_cues(cue("ripple", 1), SURVEY, PLAN, positions)
    assert c["from"] == [2., 3., 0.]
    with pytest.raises(fxsheet.Invalid, match="timeline"):
        fxsheet.to_cues(cue("snow", 2), SURVEY, PLAN, positions)


def test_playcanvas_refused(configured):
    project = workspace.root() / "pc"
    project.mkdir()
    workspace.set_state(project, project=True, walk_plan=True, engine="playcanvas")
    workspace.select(project)
    r = Client(configured).call("submit_effects", sheet={"effects": []})
    assert r["ok"] is False and "hyperframes" in r["next"]


@pytest.mark.node
def test_effects_survive_in_blocking(surveyed_project, good_plan):
    from splat_tools import proc, walkplan
    survey = json.loads((surveyed_project / "perplexity_survey.json").read_text())
    cues = fxsheet.to_cues(cue(), survey, good_plan)
    walkplan.write(surveyed_project, good_plan, effects=cues)
    outcome = proc.run(proc.node_cmd("scripts/fxcheck.mts"), surveyed_project, 120)
    assert outcome.code == 0 and "snow" in outcome.out, outcome.out

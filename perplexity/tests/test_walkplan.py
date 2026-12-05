import json
import pytest
from splat_tools import proc, walkplan


def test_unknown_subject_lists_choices():
    scene = {"candidates":[{"id":"c1","name":"cabinet"},{"id":"c3","name":"blue panel"}]}
    plan = {"promise":"See the panel.","viewer":"visitor","length_s":40,"start":"centre","end":"c1",
            "stops":[{"subject":"c99","pause_s":2}]}
    assert any("c99" in m and "c1" in m and "cabinet" in m for m in walkplan.validate(plan,scene))


@pytest.mark.node
def test_walk_exports_compile_and_meet_length(surveyed_project, good_plan):
    report = walkplan.write(surveyed_project,good_plan)
    source = (surveyed_project/"src/blocking.ts").read_text()
    for name in ["SUBJ","PATH","LOOKS","LEANS","PUPIL_BOOST_MM","BASE_SPEED","LENS_HFOV","TURN_PEAK_DEG",
                 "PORTAL_KEYS","PORTAL_LOOK","EFFECTS","FX_LOOK"]:
        assert f"export const {name}" in source
    assert proc.run(proc.node_cmd("node_modules/typescript/bin/tsc","--noEmit"),surveyed_project,120).code == 0
    timeline = json.loads((surveyed_project/"tools/out/timeline.json").read_text())
    assert report["length_s"] == timeline["durationS"]
    assert abs(report["length_s"] - good_plan["length_s"]) <= good_plan["length_s"]*.1
    assert all(k in {l["target"] for l in timeline["looks"]} for k in ["c1","c3"])
    record = json.loads((surveyed_project/"perplexity_plan.json").read_text())
    assert record["plan"]["promise"] == good_plan["promise"]

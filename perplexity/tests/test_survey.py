import json
from PIL import Image
from splat_tools import survey
from client import Client


def test_measures_geometry_and_colours(project_with_room):
    s = survey.run(project_with_room, ceiling_height_m=2.6)
    assert abs(s["room"]["length_m"] - 6) < .3 and abs(s["room"]["width_m"] - 4) < .3
    assert abs(s["room"]["floor_slope_deg"]) < .5
    by_kind = {c["kind"]: c for c in s["candidates"]}
    box = by_kind["object"]
    assert box["colour"] == "red" and .7 < box["width_m"] < 1.4
    assert by_kind["wall-feature"]["colour"] == "blue"
    assert .6 <= by_kind["opening"]["width_m"] <= 1.25
    assert json.loads((project_with_room / "perplexity_survey.json").read_text())["candidates"] == s["candidates"]
    assert Image.open(project_with_room / "out/survey_plan.png").width > 200


def test_scale_assumed_warns(project_with_room):
    s = survey.run(project_with_room)
    assert any(k["name"] == "scale-assumed" and k["status"] == "WARN" for k in s["checks"])


def test_names_persist_and_unknown_id_lists_choices(configured, project_with_room):
    survey.run(project_with_room, longest_wall_m=6)
    client = Client(configured)
    ans = client.call("name_subjects", names={"c99":"sofa"})
    assert not ans["ok"] and "c1" in str(ans)
    assert client.call("name_subjects", names={"c1":"red cabinet"})["ok"]
    assert json.loads((project_with_room / "perplexity_survey.json").read_text())["candidates"][0]["name"] == "red cabinet"

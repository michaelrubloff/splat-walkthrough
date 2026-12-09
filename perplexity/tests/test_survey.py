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


def test_survey_scan_keeps_capture_units(project_with_room, monkeypatch):
    from splat_tools import background, tools_walk
    # Exercise the public argument and worker with a real survey, omitting the GPU stills.
    monkeypatch.setattr(survey, "render_stills", lambda project: None)
    monkeypatch.setattr(background, "start_action", lambda kind, project, handler, **kw:
                        json.dumps(handler(project, **kw)))
    report = json.loads(tools_walk.survey_scan(size="As_captured", up_axis=" Y-"))
    assert not any(c["name"] == "scale-assumed" for c in report["checks"])
    assert json.loads((project_with_room / "src/scene.json").read_text())["scale"] == 1
    room = json.loads((project_with_room / "perplexity_survey.json").read_text())["room"]
    assert abs(room["length_m"] - 3) < .1


def test_names_persist_and_unknown_id_lists_choices(configured, project_with_room):
    survey.run(project_with_room, longest_wall_m=6)
    client = Client(configured)
    ans = client.call("name_subjects", names={"c99":"sofa"})
    assert not ans["ok"] and "c1" in str(ans)
    assert client.call("name_subjects", names={"c1":"red cabinet"})["ok"]
    assert json.loads((project_with_room / "perplexity_survey.json").read_text())["candidates"][0]["name"] == "red cabinet"


def _box(rng, size, up):
    """Points on the six faces of a room, with its height along capture axis `up`."""
    p = rng.uniform(0, 1, (60000, 3)) * size
    face = rng.integers(0, 6, len(p))
    for k in range(6):
        p[face == k, k // 2] = 0 if k % 2 == 0 else size[k // 2]
    return p + rng.normal(0, .01, p.shape)


def test_fit_finds_the_vertical_axis_of_a_z_up_capture():
    import numpy as np
    rng = np.random.default_rng(3)
    rotation, floor, ceiling, *_ = survey._fit(_box(rng, np.array([22., 15., 3.5]), 2))
    assert abs(abs(rotation.apply([0, 0, 1.])[1]) - 1) < .02
    assert abs((ceiling - floor) - 3.5) < .2


def test_fit_keeps_a_y_up_capture_and_honours_a_named_axis():
    import numpy as np
    rng = np.random.default_rng(4)
    points = _box(rng, np.array([6., 2.6, 4.]), 1)
    assert abs(abs(survey._fit(points)[0].apply([0, 1., 0])[1]) - 1) < .02
    assert abs(abs(survey._fit(points, "x")[0].apply([1., 0, 0])[1]) - 1) < .02



def test_truncated_ply_is_named_as_such(tmp_path):
    import pytest
    path = tmp_path / "cut.ply"
    names = ("x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity")
    header = ["ply", "format binary_little_endian 1.0", "element vertex 1000",
              *(f"property float {k}" for k in names), "end_header", ""]
    path.write_bytes(chr(10).join(header).encode() + bytes(280))
    with pytest.raises(ValueError, match="shorter than its header"):
        survey._points(path)


def test_a_room_inside_a_thin_outdoor_shell_is_cropped_to_the_room():
    import numpy as np
    from scipy.spatial.transform import Rotation
    rng = np.random.default_rng(5)
    room = rng.uniform([-2, 0, -2], [2, 2.6, 2], (9000, 3))
    garden = rng.uniform([-20, 0, -12], [20, 6, 12], (1500, 3))
    points = np.vstack([room, garden])
    mask = survey._captured(points, Rotation.identity())
    assert mask is not None and mask[:9000].mean() > .95 and mask[9000:].mean() < .2
    assert survey._captured(room, Rotation.identity()) is None

import asyncio
import json
import numpy as np
import pytest
from PIL import Image
from scipy.spatial.transform import Rotation
from splat_tools import survey
from client import Client
from room_fixture import write_room


def test_measures_geometry_and_colours(project_with_room):
    s = survey.run(project_with_room, ceiling_height_m=2.6)
    assert any(c["name"] == "orientation" and c["value"] == "plane and furniture" for c in s["checks"])
    assert all(c["status"] != "WARN" for c in s["checks"]), s["checks"]
    scene = json.loads((project_with_room / "src/scene.json").read_text(encoding="utf-8"))
    assert Rotation.from_euler("XYZ", scene["rot"]).apply([0, 1, 0])[1] > .99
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


def test_survey_finds_inverted_floor_beneath_furniture_despite_floaters(project_with_room, tmp_path):
    path = write_room(tmp_path / "inverted.ply", upside_down=True)
    scene_file = project_with_room / "src/scene.json"
    scene = json.loads(scene_file.read_text(encoding="utf-8"))
    scene["ply"] = str(path)
    scene_file.write_text(json.dumps(scene), encoding="utf-8")
    report = survey.run(project_with_room, ceiling_height_m=2.6)
    assert any(c["name"] == "orientation" and c["value"] == "plane support" for c in report["checks"])
    scene = json.loads(scene_file.read_text(encoding="utf-8"))
    points, rgb = survey._points(path)
    rotation = Rotation.from_euler("XYZ", scene["rot"])
    assert rotation.apply([0, 1, 0])[1] < -.99
    heights = rotation.apply(points)[:, 1] * scene["scale"] - scene["floor"]
    floor = np.all(np.isclose(rgb, .4), axis=1)
    cabinet = rgb[:, 0] > rgb[:, 1] + .5
    assert abs(np.median(heights[floor])) < .02
    assert .4 < np.median(heights[cabinet]) < .6
    assert abs(report["room"]["length_m"] - 6) < .1
    assert all(c["name"] != "floor-support" for c in report["checks"])
    as_captured, *_ = survey._fit(points, upside_down=False)
    assert as_captured.apply([0, 1, 0])[1] > .99
    # In a dense phone capture the same floor can occupy over 80% of the height samples.
    dense = np.vstack([points, np.repeat(points[floor], 25, axis=0)])
    rotation, bottom, top, *_ = survey._fit(dense)
    assert rotation.apply([0, 1, 0])[1] < -.99
    assert abs((top - bottom) - 1.3) < .02  # The 2.6 m room is 1.3 units tall in the PLY.


def test_survey_warns_when_the_open_area_lacks_floor_splats(project_with_room, tmp_path):
    path = write_room(tmp_path / "sparse-floor.ply", upside_down=True)
    with path.open("rb") as stream:
        for line in stream:
            if line == b"end_header\n":
                break
        offset = stream.tell()
    points = np.memmap(path, dtype="<f4", mode="r+", offset=offset).reshape(-1, 14)
    floor = np.isclose(.5 + .2820948 * points[:, 3], .4)
    points[floor & (abs(points[:, 0]) > .05), 6] = -20
    points.flush()
    del points
    survey.run_tool(project_with_room, "addplace", "sparse", str(path))
    report = survey.run(project_with_room, place="sparse", upside_down=True, ceiling_height_m=2.6)
    warning, = (c for c in report["checks"] if c["name"] == "floor-support")
    assert warning["status"] == "WARN" and "to_upside_down" in warning["fix"]
    assert "walkable cells" in warning["value"]


@pytest.mark.parametrize("override,expected_sign", [(None, 1), (False, 1), (True, -1)])
def test_survey_scan_keeps_capture_units(project_with_room, monkeypatch, tmp_path, override, expected_sign):
    from splat_tools import app, background, tools_walk
    # Exercise the public argument and worker with a real survey, omitting the GPU stills.
    monkeypatch.setattr(survey, "render_stills", lambda project: None)
    monkeypatch.setattr(background, "start_action", lambda kind, project, handler, **kw:
                        json.dumps(handler(project, **kw)))
    args = {"size": "As_captured", "up_axis": " Y "}
    if override is not True:
        scene_file = project_with_room / "src/scene.json"
        scene = json.loads(scene_file.read_text(encoding="utf-8"))
        capture = (write_room(tmp_path / "two-floors.ply", two_floors=True) if override is None else
                   write_room(tmp_path / "ducts.ply", duct_samples=3200))
        scene["ply"] = str(capture)
        scene_file.write_text(json.dumps(scene), encoding="utf-8")
    if override is not None:
        args["Upside-Down"] = "T_R UE" if override else False
    reply = asyncio.run(app.server.call_tool(tools_walk.survey_scan.__name__, args))
    report = json.loads(reply.content[0].text)
    checks = {c["name"]: c for c in report["checks"]}
    if override is None:
        assert checks["orientation"]["value"] == "kept the capture's axis (ambiguous)"
        warning = checks["orientation-ambiguous"]
        assert warning["status"] == "WARN" and "Look at the survey views" in warning["fix"]
        assert "survey_scan again" in warning["fix"] and "upside_down true" in warning["fix"]
    else:
        assert checks["orientation"]["value"] == "set by upside_down"
        assert "orientation-ambiguous" not in checks
    assert not any(c["name"] == "scale-assumed" for c in report["checks"])
    scene = json.loads((project_with_room / "src/scene.json").read_text())
    assert scene["scale"] == 1
    assert expected_sign * Rotation.from_euler("XYZ", scene["rot"]).apply([0, 1, 0])[1] > .99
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
    assert rotation.apply([0, 0, 1.])[1] > .98
    assert abs((ceiling - floor) - 3.5) < .2


def test_fit_keeps_a_y_up_capture_and_honours_a_named_axis():
    import numpy as np
    rng = np.random.default_rng(4)
    points = _box(rng, np.array([6., 2.6, 4.]), 1)
    assert survey._fit(points)[0].apply([0, 1., 0])[1] > .98
    assert survey._fit(points, "x")[0].apply([1., 0, 0])[1] > .98


@pytest.mark.parametrize("duct_samples", [1500, 3200])
def test_busy_ceiling_keeps_positive_y(tmp_path, duct_samples):
    points, _ = survey._points(write_room(tmp_path / "busy-ceiling.ply", duct_samples=duct_samples))
    rotation, *_ = survey._fit(points)
    assert rotation.apply([0, 1, 0])[1] > .99


@pytest.mark.parametrize("low,high,low_inside,high_inside,flipped,rule", [
    (100, 170, 50, 90, True, "plane and furniture"),               # 3.06x combined
    (150, 100, 90, 50, False, "plane and furniture"),              # 2.7x in the upright direction
    (4545, 3779, 5459, 2887, False, "kept the capture's axis (ambiguous)"),  # 2.27x
    (100, 125, 50, 40, False, "kept the capture's axis (ambiguous)"),  # 1x combined
    (120, 100, 10, 80, False, "kept the capture's axis (ambiguous)"),  # furniture cannot reverse the plane vote
    (10470, 110702, 82168, 113400, True, "plane support"),          # house
    (25646, 36700, 9791, 9080, False, "kept the capture's axis (ambiguous)"),  # subway, metric
])
def test_orientation_evidence(low, high, low_inside, high_inside, flipped, rule):
    heights = np.repeat([.5, 2.1], [low_inside, high_inside])
    assert survey._orientation(heights, 0, 2.6, low, high, .01, None, True, None) == (flipped, rule)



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

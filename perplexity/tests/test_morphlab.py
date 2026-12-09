import json
from pathlib import Path
import re
import shutil
import subprocess

import numpy as np
import pytest

from client import Client
from room_fixture import write_room
from splat_tools import doorway, fxsheet, morphlab_menu as menu, walkplan, workspace
from test_fx_e2e import wait
from test_fxsheet import PLAN, SURVEY, cue


CORE = Path(__file__).resolve().parents[2] / "core"


@pytest.fixture
def room_ply(tmp_path):
    # Resolve the painted walls on the autofocus check's 4 cm voxel grid.
    return write_room(tmp_path / "test room.ply", density=16)


def test_curated_ids_exist_in_their_mode_registries():
    source = (CORE / "src/morphlab/modes.ts").read_text(encoding="utf-8")
    for registry, ids in (("PATTERN_MODES", [mode for mode, _ in menu.PATTERNS.values()]),
                          ("MASK_MODES", menu.MASKS.values())):
        literal = re.search(rf"export const {registry} = \{{(.*?)\}} as const", source, re.S)[1]
        assert set(ids) <= set(re.findall(r"^  (\w+): \d+,", literal, re.M))
    styles = re.search(r"export type MorphStyle = ([^;]+);", source)[1]
    assert set(menu.EDGES) <= set(re.findall(r'"(\w+)"', styles))


@pytest.mark.node
def test_showcase_and_bounds_match_core():
    script = """
        import { PATTERN_RAMP, PATTERN_RANGES, PATTERN_SHOWCASE } from './src/morphlab/defaults.ts';
        console.log(JSON.stringify([PATTERN_RAMP, PATTERN_RANGES, PATTERN_SHOWCASE]));
    """
    ramp, ranges, showcase = json.loads(subprocess.check_output(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", script], cwd=CORE))
    assert menu.RAMP == ramp
    for name, bounds in menu.SCALED_RANGES.items():
        assert list(bounds) == ranges[name]
    for mode, _ in menu.PATTERNS.values():
        assert menu.settings(mode, "medium") == showcase[mode]


@pytest.mark.parametrize("strength,displacement,color,scale,phase", [
    ("light", .36, .39, 1.8, 15), ("medium", .6, .65, 3, 25), ("strong", .9, .975, 4, 37.5)])
def test_pattern_sheet_strengths(strength, displacement, color, scale, phase):
    positions = {(1, .5): [1.2, 2.3, 1.6], (2, 0): [0, 0, 0]}
    for look, (mode, _) in menu.PATTERNS.items():
        where = "walker" if look == "spin" else "c3"
        sheet = cue("pattern", 1, where, look=look, strength=strength, undo_at_stop=2)
        c, = fxsheet.to_cues(sheet, SURVEY, PLAN, positions)
        assert c["kind"] == "pattern" and c["mode"] == mode and c["ramp"] == 4
        assert c["from"] == (positions[1, .5] if where == "walker" else [2., 1., 1.5])
        assert c["at"] == dict(a=["arr", 1], o=.5) and c["back"] == dict(a=["arr", 2], o=0)
        if look == "spin":
            assert c["settings"]["effectScale"] == pytest.approx(scale)
        elif look == "kaleidoscope":
            assert c["settings"]["phaseDegrees"] == phase
        else:
            assert c["settings"]["displacementMeters"] == pytest.approx(displacement)
            assert c["settings"]["colorIntensity"] == pytest.approx(color)


def test_unknown_names_show_the_menu():
    with pytest.raises(fxsheet.Invalid, match=", ".join(menu.PATTERNS)):
        fxsheet.to_cues(cue("pattern", 1, "c3", look="spiral"), SURVEY, PLAN)
    with pytest.raises(ValueError, match=", ".join(menu.MASKS)):
        doorway.validate(None, dict(style="morph", mask="spiral"))
    with pytest.raises(ValueError, match=", ".join(menu.EDGES)):
        doorway.validate(None, dict(style="morph", mask="cells", edge="glow"))


@pytest.mark.node
@pytest.mark.parametrize("sheet_first", [False, True])
def test_morph_doorway_on_a_measured_walk(configured, surveyed_project, good_plan, room_ply, sheet_first):
    p = surveyed_project
    plan = dict(good_plan, start="centre", stops=[*reversed(good_plan["stops"])])
    walkplan.write(p, plan)
    workspace.set_state(p, walk_plan=True)
    second = p.parent / "second.ply"
    shutil.copyfile(room_ply, second)
    sheet = cue("pattern", 0, "c1", look="rose", undo_at_stop=1)
    sheet["effects"] += cue("pattern", 2, "walker", look="spin")["effects"]
    with Client(configured) as client:
        assert client.call("how_to", entry="place-shifter")["ok"]
        choices = client.call("list_effects")
        assert choices["pattern_looks"] == {k: v[1] for k, v in menu.PATTERNS.items()}
        assert choices["morph_masks"] == list(menu.MASKS)
        if sheet_first:
            wait(client, client.call("submit_effects", sheet=sheet))
        wait(client, client.call("add_doorway", portal=dict(style="morph", mask="ribbon bloom", edge="plasma",
             name="studio", to_scan=str(second), open_at_stop=1, ring_near="c3")))
        assert json.loads((p / "src/scene.json").read_text())["portals"][0]["morphOnly"] is True
        assert workspace.state(p)["effects"]
        saved = json.loads((p / "perplexity_plan.json").read_text())["effects"]
        assert len(saved) == (3 if sheet_first else 1)
        assert f"{len(saved)} effect cue" in client.call("fx_summary")["summary"]
        before = saved[-1]
        assert before["kind"] == "morph" and before["mask"] == "radialRibbonBloom" and before["style"] == "plasma"
        assert (before["place"], before["to"], before["via"]) == (0, 1, 0)
        assert before["at"] == dict(a=["arr", 1], o=0) and 2 <= before["dur"] <= 4
        if not sheet_first:
            wait(client, client.call("submit_effects", sheet=sheet))
        pattern, far_pattern, morph = json.loads((p / "perplexity_plan.json").read_text())["effects"]
        assert pattern["mode"] == "quaternionRose" and morph == before
        wait(client, client.call("check_effects"))
    checks = json.loads((p / "out/fx_checks.json").read_text(encoding="utf-8"))
    assert {"body clearance", "view distance", "fxcheck", "portalcheck"} <= {r["name"] for r in checks}
    assert all(r["status"] != "FAIL" for r in checks), checks
    film = json.loads((p / "tools/out/places.json").read_text())
    timeline = json.loads((p / "tools/out/timeline.json").read_text())
    assert far_pattern["place"] == 1
    room = json.loads((p / "src/scene.json").read_text())["places"][0]["room"]
    u, v, y = far_pattern["from"]
    x, z = room["C"] + u * np.array(room["A"]) + v * np.array(room["N"])
    world = np.array(film["places"][1]["unfold"]).reshape(4, 4).T @ [x, y, z, 1]
    frame = timeline["perFrame"][round((timeline["stops"][2]["arr"] + .5) * timeline["fps"])]
    assert world[:3] == pytest.approx([frame["x"], frame["y"], frame["z"]])
    end = timeline["stops"][1]["arr"] + morph["dur"]
    assert film["portals"][0]["tCross"] == pytest.approx(end)
    for frame, state in zip(timeline["perFrame"], film["perFrame"]):
        assert state["r"] == 0 and state["place"] == int(frame["t"] >= end)
        if abs(frame["t"] - end) > 1 / timeline["fps"]:
            assert state["body"] == state["place"]

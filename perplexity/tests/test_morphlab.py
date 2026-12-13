import json
import os
from pathlib import Path
import re
import shutil
import subprocess

import numpy as np
import pytest

from client import Client
from room_fixture import write_room
from splat_tools import doorway, fxsheet, morphlab_menu as menu, tools_fx, walkplan, workspace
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


def test_walker_warning_uses_the_cue_time_even_during_a_stop(tmp_path):
    out = tmp_path / "tools/out"
    out.mkdir(parents=True)
    (out / "timeline.json").write_text(json.dumps(dict(fps=10, stops=[dict(arr=0)])), encoding="utf-8")
    frames = [dict(place=0)] * 5 + [dict(place=1)] * 5
    (out / "places.json").write_text(json.dumps(dict(perFrame=frames)), encoding="utf-8")
    kinds = ("dissolve", "ripple", "scan", "unroll")
    items = [cue(kind, 0, "walker")["effects"][0] for kind in (*kinds, "pattern")]
    items.append(dict(items[0], when=dict(at_stop=0)))
    warning, = tools_fx.doorway_warnings(tmp_path, {"effects": items})
    assert warning["value"] == ", ".join(f"{k} at stop 0 (walker)" for k in kinds)
    for kind in ("snow", "night"):
        for where in ("walker", "c3"):
            weather = cue(kind, 0, where)
            warn, = tools_fx.doorway_warnings(tmp_path, weather)
            assert warn["value"] == f"{kind} at stop 0"
            assert "before the crossing" in warn["fix"] and "pattern" not in warn["fix"]
            weather["effects"][0]["when"] = dict(at_stop=0)
            assert not tools_fx.doorway_warnings(tmp_path, weather)


@pytest.mark.node
def test_core_resolves_the_full_strength_menu(surveyed_project):
    effects = [cue("pattern", 0, "c3", look=look, strength=strength)["effects"][0]
               for look in menu.PATTERNS for strength in fxsheet.LEVELS]
    cues = fxsheet.to_cues({"effects": effects}, SURVEY, PLAN)
    script = """
        import { readFileSync } from 'node:fs';
        import { resolve } from './src/fxState.ts';
        const items = JSON.parse(readFileSync(0, 'utf8')).map(resolve);
        console.log(JSON.stringify(items.map(item => item.kind)));
    """
    kinds = subprocess.check_output(["node", "--experimental-strip-types", "--input-type=module", "-e", script],
                                    input=json.dumps(cues), text=True, cwd=surveyed_project)
    assert json.loads(kinds) == ["pattern"] * 24


def test_bad_doorway_choices_through_mcp(configured, project_with_room):
    workspace.set_state(project_with_room, walk_plan=True)
    with Client(configured) as client:
        for fields, choices in ((dict(style="arch"), ("ring", "morph")),
                                (dict(style="morph", mask="unknown"), menu.MASKS),
                                (dict(style="morph", mask="Tunnel-Weave", edge="unknown"), menu.EDGES)):
            reply = client.call("add_doorway", portal=fields)
            assert not reply["ok"] and all(s in reply["summary"] for s in choices)
        for fields in (dict(to_size="guess"), dict(to_longest_wall_m=-2), dict(to_ceiling_height_m=0),
                       dict(to_ceiling_height_m=True), dict(to_longest_wall_m="4"),
                       dict(to_size="as captured", to_longest_wall_m=6),
                       dict(to_longest_wall_m=6, to_ceiling_height_m=3)):
            reply = client.call("add_doorway", portal=fields)
            assert not reply["ok"] and all(s in reply["summary"] for s in
                                           ("to_size", "as captured", "to_longest_wall_m", "to_ceiling_height_m"))
        reply = client.call("add_doorway", portal={"to_up_axis": "w"})
        assert not reply["ok"] and "x, y or z" in reply["summary"]
        for signed in ("-y", " Y-", "+z", "x+"):
            reply = client.call("survey_scan", up_axis=signed)
            assert not reply["ok"] and "upside_down" in reply["summary"] and "job_id" not in reply
            reply = client.call("add_doorway", portal={"to_up_axis": signed})
            assert not reply["ok"] and "to_upside_down" in reply["summary"] and "job_id" not in reply
        reply = client.call("survey_scan", size="as captured", ceiling_height_m=3)
        assert not reply["ok"] and "as captured" in reply["summary"]


@pytest.mark.node
@pytest.mark.parametrize("sheet_first,requested_pause", [(False, 1), (True, 1), (True, 3)])
def test_morph_doorway_on_a_measured_walk(configured, surveyed_project, good_plan, room_ply, sheet_first, requested_pause):
    p = surveyed_project
    plan = dict(good_plan, start="centre", stops=[*reversed(good_plan["stops"])])
    short = dict(plan["stops"][0], pause_s=requested_pause)
    if sheet_first:
        plan["stops"].insert(1, short)  # Same standing position, so the second arrival has an offset.
    else:
        # A short walk leaves just the minimum sweep time at the doorway.
        plan.update(length_s=15, end=short["subject"], stops=[short, plan["stops"][0]])
    walkplan.write(p, plan)
    workspace.set_state(p, walk_plan=True)
    second = p.parent / "second.ply"
    shutil.copyfile(room_ply, second)
    sheet = cue("pattern", 0, "c1", look="rose", undo_at_stop=1)
    sheet["effects"] += cue("pattern", 2, "walker", look="spin")["effects"]
    sheet["effects"] += cue("pattern", 2, "c3", look="MOSQUE_tiles")["effects"]
    sheet["effects"] += cue("ripple", 2, "walker")["effects"]
    with Client(configured) as client:
        assert client.call("how_to", entry="place-shifter")["ok"]
        choices = client.call("list_effects")
        assert choices["pattern_looks"] == {k: v[1] for k, v in menu.PATTERNS.items()}
        assert choices["morph_masks"] == list(menu.MASKS)
        if sheet_first:
            wait(client, client.call("submit_effects", sheet=sheet))
        size = dict(to_longest_wall_m=6, to_up_axis="Y") if sheet_first else dict(to_size="assume 2.6 m ceiling")
        answer = wait(client, client.call("add_doorway", portal=dict(style="M or_ph", mask="Tunnel-Weave", edge="Fire",
             name="studio", to_scan=str(second), open_at_stop=1 if sheet_first else 0, ring_near="c3", **size)))
        scene = json.loads((p / "src/scene.json").read_text())
        assert scene["portals"][0]["morphOnly"] is True
        far_survey = json.loads((p / "perplexity_survey_1.json").read_text())
        measured = far_survey["room"]
        far = next(c for c in far_survey["candidates"] if f"facing studio's {c['id']}." in answer["summary"])
        distance = np.linalg.norm(np.array(scene["portals"][0]["exit"]["at"]) - [far["u"], far["v"]])
        assert f"landing is {distance:.2f} m from studio's {far['id']}" in answer["summary"]
        dims = " x ".join(f"{measured[k]:.2f}" for k in ("length_m", "width_m", "height_m"))
        assert dims + " m" in answer["summary"]
        scale_checks = [c for c in answer["checks"] if c["name"] == "scale-assumed"]
        if sheet_first:
            assert not scale_checks and measured["length_m"] == pytest.approx(6, abs=.01)
            assert scene["places"][0]["scale"] == pytest.approx(2, abs=.03)
        else:
            warn, = scale_checks
            assert warn["status"] == "WARN" and "2.6 m ceiling" in warn["fix"]
        assert workspace.state(p)["effects"]
        saved = json.loads((p / "perplexity_plan.json").read_text())["effects"]
        assert len(saved) == (5 if sheet_first else 1)
        assert f"{len(saved)} effect cue" in client.call("fx_summary")["summary"]
        before = saved[-1]
        assert before["kind"] == "morph" and before["mask"] == "domainTunnelWeave" and before["style"] == "fire"
        assert (before["place"], before["to"], before["via"]) == (0, 1, 0)
        assert before["at"] == dict(a=["arr", 1], o=3 if sheet_first else 0) and 2 <= before["dur"] <= 4
        if not sheet_first:
            assert before["dur"] == 2
        assert f"Morph duration {before['dur']:.2f} s" in answer["summary"]
        if requested_pause < 2:
            assert "pause lengthened from 1 s to 2.00 s for the sweep" in answer["summary"]
        else:
            assert "pause lengthened" not in answer["summary"]
        if not sheet_first:
            submitted = wait(client, client.call("submit_effects", sheet=sheet))
            assert submitted["checks"][0]["status"] == "WARN"
        pattern, far_pattern, tiles, ripple, morph = json.loads((p / "perplexity_plan.json").read_text())["effects"]
        assert tiles["mode"] == "wallpaperMosqueHybrid" and not tiles.get("place") and not ripple.get("place")
        assert pattern["mode"] == "quaternionRose" and morph == before
        checked = wait(client, client.call("check_effects"))
        warn, = [c for c in checked["checks"] if c["name"] == "Out of view after the doorway"]
        assert warn["status"] == "WARN" and "before the crossing" in warn["fix"]
        assert warn["value"] == "pattern at stop 2 (c3), ripple at stop 2 (walker)"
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
    held = timeline["stops"][1]
    pause = held["dep"] - held["arr"] - morph["at"]["o"]
    if requested_pause == 3:
        assert pause > requested_pause  # Ordinary length fitting still extends this pause.
    end = held["arr"] + morph["at"]["o"] + morph["dur"]
    assert film["portals"][0]["tCross"] == pytest.approx(end)
    for frame, state in zip(timeline["perFrame"], film["perFrame"]):
        assert state["r"] == 0 and state["place"] == int(frame["t"] >= end)
        if abs(frame["t"] - end) > 1 / timeline["fps"]:
            assert state["body"] == state["place"]


@pytest.mark.node
def test_morph_orientation_retry_preserves_project_and_resolves_saved_sheet(
        configured, surveyed_project, good_plan, monkeypatch):
    p = surveyed_project
    walkplan.write(p, good_plan)
    workspace.set_state(p, walk_plan=True)
    second = write_room(p.parent / "Two Floors.ply", two_floors=True)
    portal = dict(name="studio", style="morph", mask="tunnel weave", edge="fire", ring_near="c3",
                  open_at_stop=0, to_scan=str(second), to_ceiling_height_m=2.6)
    corrected = dict(portal, to_upside_down=True)
    sheet = cue("pattern", 2, "walker", look="rose")
    plan_file = p / "perplexity_plan.json"
    sheet_file = p / "perplexity_effects.json"

    # Isolate orientation and sheet correction on the deliberately doubled floor.
    monkeypatch.setattr("splat_tools.checks.run", lambda *args: [])
    with Client(configured) as client:
        answer = doorway.build(p, portal)
        assert answer.get("ok", True), answer
        assert any(c["name"] == "orientation-ambiguous" for c in answer["checks"])
        wait(client, client.call("submit_effects", sheet=sheet))
        saved_sheet = sheet_file.read_bytes()
        plan = json.loads(plan_file.read_bytes())
        old_pattern, old_morph = plan["effects"]
        assert old_pattern["place"] == 1 and old_morph["kind"] == "morph"
        if os.name == "nt":
            # A previously recorded Windows path can differ in case from today's resolved path.
            plan["portals"]["orientation_retry"]["to_scan"] = str(second.resolve()).swapcase()
            plan_file.write_text(json.dumps(plan), encoding="utf-8")

        reply = client.call("add_doorway", portal=dict(corrected, edge="plasma"))
        assert not reply["ok"] and "same portal with only to_upside_down" in reply["summary"]

        def published_files():
            globs = ("perplexity*.json", "src/*", "tools/subjects.json", "tools/out/*", "out/*", "public/*")
            return {f: f.read_bytes() for pattern in globs for f in p.glob(pattern) if f.is_file()}

        before = published_files()
        replace = Path.replace

        def fail_after_scene_update(src, dst):
            if dst == p / "src/blocking.ts":
                raise OSError("simulated publish failure")
            return replace(src, dst)

        with monkeypatch.context() as patch:
            patch.setattr(Path, "replace", fail_after_scene_update)
            failure = doorway.build(p, corrected)
            assert not failure["ok"] and "simulated publish failure" in failure["summary"]
            assert failure["next"] == "Stop and tell the user what failed."
        assert published_files() == before
        assert (p / "public/studio.ply").samefile(second)

        answer = doorway.build(p, corrected)
        assert answer.get("ok", True), answer
        assert any(c["name"] == "orientation" and c["value"] == "set by upside_down" for c in answer["checks"])
    assert sheet_file.read_bytes() == saved_sheet
    plan, near = tools_fx.inputs(p)
    pattern, morph = plan["effects"]
    assert morph == old_morph and "orientation_retry" not in plan["portals"]
    assert [pattern] == tools_fx.sheet_cues(p, sheet, plan, near)
    assert pattern["place"] == 1 and not np.allclose(pattern["from"], old_pattern["from"])

    removed = json.loads(doorway.remove_doorway())
    assert removed["ok"] and "check_effects" in removed["next"], removed
    plan, near = tools_fx.inputs(p)
    assert sheet_file.read_bytes() == saved_sheet and not plan["portals"]
    assert plan["effects"] == tools_fx.sheet_cues(p, sheet, plan, near)
    assert not plan["effects"][0].get("place") and second.exists()

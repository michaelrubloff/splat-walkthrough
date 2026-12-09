import hashlib
import json
import time

import numpy as np
import pytest
from scipy.spatial.transform import Rotation

from client import Client
from room_fixture import write_room
from test_fx_e2e import wait
from splat_tools import doorway, proc, survey, workspace, walkplan


def test_landing_stays_on_captured_floor_with_stray_splats(project_with_room, tmp_path):
    project = project_with_room
    far_scan = write_room(tmp_path / "strays.ply", density=4, stray_splats=True)
    survey.run_tool(project, "addplace", "far", str(far_scan))
    # Map the full stray-inflated bounds with core's planner, in the fixture's known room frame.
    scene_file = project / "src/scene.json"
    scene = json.loads(scene_file.read_text())
    scene["places"][0].update(scale=2, rot=[-np.deg2rad(3), 0, 0])
    scene_file.write_text(json.dumps(scene), encoding="utf-8")
    survey.run_tool(project, "plan", "-14.75,14.75,-4.6,4.6", place="far")
    frame = dict(C=[0, 0], A=[1, 0], N=[0, 1])
    far = dict(u=2.9, v=0)
    landing, length = doorway.landing_point(project, dict(length_m=29.4, width_m=9.1), frame, far)
    direction = np.array([far["u"], far["v"]]) - landing
    assert np.linalg.norm(direction) - length >= 1.2
    with np.load(project / "tools/out/clearance_1.npz") as grid:
        floor = grid["floorcnt"]
        for step in np.linspace(0, length, round(length / .05) + 1):
            x, z = landing + step * direction / np.linalg.norm(direction)
            i, j = int((z-grid["Z0"])/grid["RES"]), int((x-grid["X0"])/grid["RES"])
            patch = floor[max(i-2, 0):i+3, max(j-2, 0):j+3]
            assert np.count_nonzero(patch) >= 3, f"No supported floor at ({x:.2f}, {z:.2f}), step {step:.2f} m"
    # The same clearance grid includes a wide empty stretch past the room.
    with pytest.raises(ValueError, match="no clear, floor-supported landing"):
        doorway.landing_point(project, dict(length_m=5, width_m=4), dict(frame, C=[10, 0]), far)


def test_ring_faces_the_approach_and_exit_faces_next_subject():
    near = {"id": "c1", "u": 4, "v": 0}
    far = {"id": "c3", "u": 0, "v": 3}
    scene, route = doorway.geometry(near, far, [0, 0], [0, 0], "second", 1)
    assert scene["entry"]["at"] == [2.5, 0]
    assert scene["entry"]["face"] == [-1, 0]
    assert scene["exit"]["see"] == [0, 1]
    assert route["far_stop"][1] > 0 and route["open_at_stop"] == 1


def test_invalid_approach_rejected():
    p = {"u": 1, "v": 1}
    with pytest.raises(ValueError, match="approach"):
        doorway.geometry(p, p, [1, 1], [-1, 0], "second", 1)


def failure(client, reply):
    deadline = time.monotonic() + 60
    job_id = reply.get("job_id")
    while job_id and reply["ok"] and reply.get("state") != "done":
        assert time.monotonic() < deadline, reply
        time.sleep(.1)
        reply = client.call("job_status", job_id=job_id)
    assert not reply["ok"], reply
    return reply["summary"]


@pytest.mark.node
@pytest.mark.parametrize("override", [None, True, False])
def test_doorway_rolls_back_failure_then_crosses_once(configured, surveyed_project, good_plan, room_ply, override):
    project = surveyed_project
    walkplan.write(project, good_plan)
    workspace.set_state(project, walk_plan=True)
    source = project / "src/scene.json"
    blocking = project / "src/blocking.ts"
    originals = source.read_bytes(), blocking.read_bytes(), (project / "perplexity_plan.json").read_bytes()
    broken = project.parent / "broken.ply"
    broken.write_bytes(b"ply\nnot a complete scan\n")
    inputs = dict(name="studio", to_scan=str(broken), ring_near="c3", open_at_stop=2)
    with Client(configured) as client:
        missing = client.call("add_doorway", portal=inputs)
        assert not missing["ok"] and "job_id" not in missing
        assert missing["summary"].startswith("Ask the user how to size the second place")
        assert all(choice in missing["summary"] for choice in
                   ("to_ceiling_height_m", "to_longest_wall_m", "as captured", "phone-app captures", "assume 2.6 m ceiling"))
        assert originals == (source.read_bytes(), blocking.read_bytes(), (project / "perplexity_plan.json").read_bytes())
        assert not (project / "public/studio.ply").exists()
        if override is not None:
            inputs.update(style="ring", to_size="As_captured", to_up_axis=" Y ", **{"To Upside-Down": override})
        else:
            inputs.update(to_size="Assume_2.6-m ceiling")
        assert "PLY" in failure(client, client.call("add_doorway", portal=inputs))
        assert originals == (source.read_bytes(), blocking.read_bytes(), (project / "perplexity_plan.json").read_bytes())
        assert not (project / "public/studio.ply").exists()
        assert not (project / "perplexity_survey_1.json").exists()
        # A second capture with the same surveyed geometry and visibly different colors.
        second = project.parent / "second room.ply"
        capture = room_ply
        if override is None:
            capture = write_room(project.parent / "two-floors.ply", two_floors=True)
        elif override is False:
            capture = write_room(project.parent / "ducts.ply", duct_samples=3200)
        data = capture.read_bytes().split(b"end_header\n", 1)
        points = np.frombuffer(data[1], dtype="<f4").reshape(-1, 14).copy()
        if override is not None:
            points[:, :3] *= 2  # This version of the fixture stores the room in metres.
        if override is True:
            points[:, 1:3] *= -1  # Upside-down phone export.
        points[:, [3, 4]] = points[:, [4, 3]]
        second.write_bytes(data[0] + b"end_header\n" + points.tobytes())
        original_hash = hashlib.sha256(second.read_bytes()).digest()
        inputs["to_scan"] = str(second)
        answer = wait(client, client.call("add_doorway", portal=inputs))
        assert answer["ok"] and (project / "public/studio.ply").samefile(second)
        assert hashlib.sha256(second.read_bytes()).digest() == original_hash
        accepted = source.read_bytes(), blocking.read_bytes()
        assert "already" in failure(client, client.call("add_doorway", portal=inputs))
        assert accepted == (source.read_bytes(), blocking.read_bytes())
    cfg = json.loads(source.read_text())
    assert len(cfg["places"]) == len(cfg["portals"]) == 1
    assert not cfg["portals"][0].get("morphOnly")
    survey_far = json.loads((project / "perplexity_survey_1.json").read_text())
    far = next(c for c in survey_far["candidates"] if f"facing {c['id']}." in answer["summary"])
    route = json.loads((project / "perplexity_plan.json").read_text())["portals"]
    assert np.linalg.norm(np.array(route["far_stop"]) - [far["u"], far["v"]]) >= 1.2
    expected_sign = -1 if override is True else 1
    assert expected_sign * Rotation.from_euler("XYZ", cfg["places"][0]["rot"]).apply([0, 1, 0])[1] > .99
    if override is not None:
        assert cfg["places"][0]["scale"] == 1
        assert any(c["name"] == "orientation" and c["value"] == "set by upside_down" for c in answer["checks"])
        assert all(c["name"] != "scale-assumed" for c in answer["checks"])
    else:
        warning, = [c for c in answer["checks"] if c["name"] == "orientation-ambiguous"]
        assert warning["status"] == "WARN" and "Ask the user" in warning["fix"]
        assert "add_doorway again" in warning["fix"] and "to_upside_down true" in warning["fix"]
        assert cfg["places"][0]["scale"] == pytest.approx(2, abs=.03)
        assert any(c["name"] == "scale-assumed" and c["status"] == "WARN" for c in answer["checks"])
    r = proc.run(proc.node_cmd("scripts/portalcheck.mts"), project, 120)
    assert r.code == 0 and "through at" in r.out, r.out
    film = json.loads((project / "tools/out/places.json").read_text())["perFrame"]
    sides = [f["place"] for f in film]
    assert sides[0] == 0 and sides[-1] == 1 and sides.count(0) + sides.count(1) == len(sides)
    assert sides == sorted(sides)
    if override is None:
        with Client(configured) as client:
            corrected = dict(inputs, to_upside_down=True)
            assert "same portal with only to_upside_down" in failure(
                client, client.call("add_doorway", portal=dict(corrected, open_at_stop=1)))
            answer = wait(client, client.call("add_doorway", portal=corrected))
            assert answer["ok"] and all(c["name"] != "orientation-ambiguous" for c in answer["checks"])
            assert any(c["name"] == "orientation" and c["value"] == "set by upside_down" for c in answer["checks"])
            assert "already" in failure(client, client.call("add_doorway", portal=corrected))
        cfg = json.loads(source.read_text())
        assert len(cfg["places"]) == len(cfg["portals"]) == 1
        assert Rotation.from_euler("XYZ", cfg["places"][0]["rot"]).apply([0, 1, 0])[1] < -.99
        assert (project / "public/studio.ply").samefile(second)

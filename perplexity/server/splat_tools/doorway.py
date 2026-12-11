"""Survey a second capture and publish a single verified portal crossing."""
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

import numpy as np
from scipy import ndimage

from . import config, jobs, morphlab_menu as menu, proc, survey, walkplan, workspace
from .app import tool
from .background import start_action
from .project_job import header
from .result import check, result


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


class FarLandingError(ValueError):
    """Far-place geometry that could change if the far scan were inverted."""


class PortalRequestError(ValueError):
    """A doorway request field has a correction named in the message."""


def geometry(near, far, approach, landing, name, open_at_stop, landing_length=1.15):
    target = np.array([near["u"], near["v"]])
    forward = target - approach
    distance = np.linalg.norm(forward)
    if distance < 2.15:
        raise PortalRequestError("Choose a ring_near subject at least 2.15 m from the stop's approach.")
    # Unit vectors in each room's surveyed frame.
    forward = forward / distance
    ring = target - 1.5 * forward
    exit_at = np.array(landing)
    see = np.array([far["u"], far["v"]]) - exit_at
    if np.linalg.norm(see) < .01:
        raise FarLandingError("The exit and far subject coincide.")
    see = see / np.linalg.norm(see)
    portal = dict(to=name, radius=.90, center=1.55,
                  entry=dict(at=ring.tolist(), face=(-forward).tolist()),
                  exit=dict(at=exit_at.tolist(), see=see.tolist()))
    portal["from"] = 0
    route = dict(place=name, open_at_stop=open_at_stop, approach=(ring-.6*forward).tolist(),
                 ring=ring.tolist(), landing=exit_at.tolist(), exit=(exit_at+.30*see).tolist(),
                 far_stop=(exit_at+landing_length*see).tolist())
    return portal, route


def landing_point(stage, room, frame, far):
    """Find a clear, floor-supported landing and continuation toward the subject."""
    with np.load(stage / "tools/out/clearance_1.npz") as grid:
        clear = grid["clear"]
        occupied_floor = (grid["floorcnt"] > 0).astype(np.uint8)
        # At 5 cm resolution, three distinct floor cells in a 25 cm patch allow small sampling holes.
        support = ndimage.convolve(occupied_floor, np.ones((5, 5), dtype=np.uint8), mode="constant") >= 3
        walkable = support & (clear >= .32)
        res, x0, z0 = (float(grid[k]) for k in ("RES", "X0", "Z0"))
    i, j = np.indices(clear.shape)
    x = x0 + (j + .5) * res - frame["C"][0]
    z = z0 + (i + .5) * res - frame["C"][1]
    a, n = frame["A"], frame["N"]
    u, v = x * a[0] + z * a[1], x * n[0] + z * n[1]
    du, dv = far["u"] - u, far["v"] - v
    length = np.hypot(du, dv)
    du, dv = du / np.maximum(length, .01), dv / np.maximum(length, .01)
    viable = walkable.copy()
    available = np.zeros_like(length)
    for step in np.linspace(0, 1.15, 24):
        su, sv = u + step * du, v + step * dv
        ci = np.rint(i + step * (du * a[1] + dv * n[1]) / res).astype(int)
        cj = np.rint(j + step * (du * a[0] + dv * n[0]) / res).astype(int)
        viable &= (abs(su) < room["length_m"] / 2 - .2) & (abs(sv) < room["width_m"] / 2 - .2)
        height, width = clear.shape
        viable &= (ci >= 0) & (ci < height) & (cj >= 0) & (cj < width)
        viable &= walkable[np.clip(ci, 0, height - 1), np.clip(cj, 0, width - 1)]
        viable &= length - step >= 1.2
        available[viable] = step
    candidates = available >= .65
    if not candidates.any():
        raise FarLandingError("There is no clear, floor-supported landing facing the largest subject in the second scan. "
                              "Check to_up_axis. Use to_upside_down true for an inverted capture or false if the survey flipped an upright capture.")
    clearance = np.minimum(clear, 1.5)
    best = candidates & (clearance == clearance[candidates].max())
    idx = np.unravel_index(np.where(best, length, np.inf).argmin(), clear.shape)
    return [float(u[idx]), float(v[idx])], float(available[idx])


def entry_geometry(project, near, far, approach, landing, length, frame, room, name, stop_number, anchor):
    """Keep the ring out of the route the walker took before the requested stop."""
    timeline = read(project / "tools/out/timeline.json")
    earlier = [f for f in timeline["perFrame"] if f["t"] <= timeline["stops"][anchor]["dep"]]
    basis = np.array([frame["A"], frame["N"]])
    body = (np.array([[f["bx"], f["bz"]] for f in earlier]) - frame["C"]) @ basis.T
    target = np.array([near["u"], near["v"]])
    direct = target - approach
    if np.linalg.norm(direct) < .01:
        raise PortalRequestError("Choose a ring_near away from the walker's approach.")
    with np.load(project / "tools/out/clearance.npz") as grid:
        clear = grid["clear"]
        origin = np.array([grid["X0"], grid["Z0"]])
        resolution = float(grid["RES"])
    bounds = np.array([room["length_m"], room["width_m"]]) / 2 - .20
    for angle in sorted(range(-175, 181, 5), key=abs):
        theta = np.radians(angle)
        sin, cos = np.sin(theta), np.cos(theta)
        heading = np.array([[cos, -sin], [sin, cos]]) @ direct
        heading /= np.linalg.norm(heading)
        disc, route = geometry(near, far, target - 3 * heading, landing, name, stop_number, length)
        ring = np.array(route["ring"])
        corridor = ring - np.linspace(0, .6, 13)[:, None] * heading
        xz = corridor @ basis + frame["C"]
        ij = np.floor((xz - origin) / resolution).astype(int)
        if (np.any(abs(corridor) > bounds) or np.any((ij < 0) | (ij >= clear.shape[::-1])) or
                clear[ij[:, 1], ij[:, 0]].min() < .32):
            continue
        signed = (body - ring) @ heading
        k = np.where((signed[:-1] > 0) != (signed[1:] > 0))[0]
        fraction = (signed[k] / (signed[k] - signed[k + 1]))[:, None]
        hits = body[k] + (body[k + 1] - body[k]) * fraction
        if not np.any(np.linalg.norm(hits - ring, axis=1) < disc["radius"] + .15):
            return disc, route
    raise PortalRequestError("The earlier walk or obstacles occupy this ring. Choose a different ring_near or stop.")


def validate(project, portal):
    style = menu.match_name(portal.get("style", "ring"), ("ring", "morph"))
    if style is None:
        raise PortalRequestError("Choose a doorway style from ring, morph.")
    portal = dict(portal, style=style)
    if style == "morph":
        portal["mask"] = menu.match_name(portal.get("mask"), menu.MASKS)
        if portal["mask"] is None:
            raise PortalRequestError("Choose a morph mask from " + ", ".join(menu.MASKS) + ".")
        portal["edge"] = menu.match_name(portal.get("edge", "clean"), menu.EDGES)
        if portal["edge"] is None:
            raise PortalRequestError("Choose a morph edge from " + ", ".join(menu.EDGES) + ".")
    options = {k: portal["to_" + k] for k in ("size", "ceiling_height_m", "longest_wall_m", "up_axis")
               if "to_" + k in portal}
    try:
        options["size"], options["up_axis"] = survey.validate_size(**options, prefix="to_")
    except ValueError as exc:
        raise PortalRequestError(str(exc)) from exc
    options["upside_down"] = portal.get("to_upside_down")
    if options["upside_down"] is not None and not isinstance(options["upside_down"], bool):
        raise PortalRequestError("Choose true or false for to_upside_down, or omit it for automatic orientation.")
    if all(options.get(k) is None for k in ("ceiling_height_m", "longest_wall_m", "size")):
        raise PortalRequestError("Ask the user how to size the second place before adding the doorway. "
                         "Use to_ceiling_height_m for a measured ceiling height in metres. "
                         "Use to_longest_wall_m for a measured longest wall in metres. "
                         "Choose to_size 'as captured' for scans already in metres, such as phone-app captures. "
                         "Choose to_size 'assume 2.6 m ceiling' if the user wants to assume a 2.6 m ceiling.")
    name = portal.get("name")
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", name) or (
            Path(name).is_reserved() or name.lower() in {"first", "scene"} or name.isdigit()):
        raise PortalRequestError("Give the second place a unique name using letters, digits, hyphens or underscores.")
    scene = read(project / "src/scene.json")
    raw = portal.get("to_scan")
    path = Path(raw) if isinstance(raw, str) and raw else None
    if not path or not path.is_absolute() or path.suffix.lower() != ".ply" or not path.is_file():
        raise PortalRequestError("to_scan needs the absolute path of a second Gaussian PLY.")
    if path.samefile(scene["ply"]):
        raise PortalRequestError("Choose a different capture for to_scan.")
    stored = read(project / "perplexity_plan.json")
    plan = stored["plan"]
    # Only a warned doorway can be corrected in place, with the same capture, cue and size.
    request = dict(name=name, to_scan=str(path.resolve()), ring_near=portal.get("ring_near"),
                   open_at_stop=portal.get("open_at_stop"), style=style, mask=portal.get("mask"), edge=portal.get("edge"),
                   size=options["size"], up_axis=options["up_axis"], ceiling_height_m=options.get("ceiling_height_m"),
                   longest_wall_m=options.get("longest_wall_m"))
    published_ply = project / "public" / f"{name}.ply"
    correcting = bool(scene.get("places") or scene.get("portals") or published_ply.exists())
    if correcting:
        recorded = (stored.get("portals") or {}).get("orientation_retry")
        if options["upside_down"] is not True or not recorded:
            raise ValueError("This walk already has a second place or a file with that name.")
        if (dict(recorded, to_scan=os.path.normcase(recorded["to_scan"])) !=
                dict(request, to_scan=os.path.normcase(request["to_scan"]))):
            raise PortalRequestError("Repeat the same portal with only to_upside_down added and set to true.")
        if not (len(scene.get("places", [])) == 1 and len(scene.get("portals", [])) == 1
                and scene["places"][0]["name"] == name and published_ply.is_file() and published_ply.samefile(path)):
            raise ValueError("This walk already has a second place or a file with that name.")
    i = portal.get("open_at_stop")
    if type(i) is not int or not 1 <= i <= len(plan["stops"]):
        raise PortalRequestError(f"Choose an open_at_stop from 1 to {len(plan['stops'])}.")
    subjects = {c["id"]: c for c in read(project / "perplexity_survey.json")["candidates"]}
    if not isinstance(portal.get("ring_near"), str) or portal["ring_near"] not in subjects:
        raise PortalRequestError(f"Choose a ring_near from {', '.join(subjects)}.")
    return path.resolve(), plan, subjects, portal, options, request, correcting


def morph_geometry(portal, near, subject, stand, far, landing, length):
    # Align the two floors at the held stop, facing the far subject when the walk resumes.
    facing = np.array([subject["u"], subject["v"]]) - stand
    if np.linalg.norm(facing) < .01:
        raise PortalRequestError("Choose an open_at_stop with room to face its subject.")
    see = np.array([far["u"], far["v"]]) - landing
    see /= np.linalg.norm(see)
    name = portal["name"]
    pair = {"from": 0, "to": name, "morphOnly": True, "radius": .9, "center": 1.55,
            "entry": dict(at=list(stand), face=(-facing / np.linalg.norm(facing)).tolist()),
            "exit": dict(at=landing, see=see.tolist())}
    morph = {"kind": "morph", "mask": menu.MASKS[portal["mask"]], "style": portal.get("edge", "clean"),
             "place": 0, "to": 1, "via": 0, "from": [near[k] for k in ("u", "v", "y")]}
    route = dict(place=name, open_at_stop=portal["open_at_stop"], keys=[], morph=morph,
                 landing=landing, far_stop=(landing + length * see).tolist())
    return pair, route


def publish(project, stage, paths):
    """Replace validated working files. Restore previously published files on an I/O error."""
    backup = stage / "previous"
    backup.mkdir()
    published = []
    try:
        for rel in paths:
            dst = project / rel
            saved = None
            if dst.exists():
                saved = backup / str(len(published))
                os.link(dst, saved)
            (stage / rel).replace(dst)
            published.append((dst, saved))
    except BaseException:
        for dst, saved in reversed(published):
            if saved is None:
                dst.unlink()
            else:
                saved.replace(dst)
        raise


def failure(exc, checks):
    warning = next((c for c in checks if c["name"] == "orientation-ambiguous"), None)
    if warning and isinstance(exc, FarLandingError):
        after = warning["fix"]
    elif isinstance(exc, PortalRequestError):
        after = "Correct the named request field and call add_doorway again."
    else:
        after = "Stop and tell the user what failed."
    return dict(ok=False, summary=str(exc) or type(exc).__name__, checks=checks, next=after)


def build(project, portal):
    checks = []
    try:
        return _build(project, portal, checks)
    except Exception as exc:
        return failure(exc, checks)


def _build(project, portal, checks):
    capture, plan, subjects, portal, options, request, correcting = validate(project, portal)
    name, stop_number = portal["name"], portal["open_at_stop"]
    morph = portal.get("style") == "morph"
    stop = plan["stops"][stop_number-1]
    near_survey = read(project / "perplexity_survey.json")
    near = subjects[portal["ring_near"]]
    subject = subjects[stop["subject"]]
    approach = (survey.standoff(project,subject,near_survey["room"],stop["standoff_m"])
                if stop.get("standoff_m") else subject["stand_uv"])
    with tempfile.TemporaryDirectory(prefix=".door-", dir=project) as tmp:
        stage = Path(tmp)
        for folder in ["src", "scripts", "tools"]:
            shutil.copytree(project/folder, stage/folder, ignore=shutil.ignore_patterns("out", "__pycache__"))
        for filename in ["perplexity_plan.json", "perplexity_survey.json", "package.json"]:
            shutil.copy2(project/filename, stage/filename)
        for folder in ["out", "tools/out", "public"]:
            (stage/folder).mkdir()
        shutil.copy2(project/"tools/out/clearance.npz", stage/"tools/out/clearance.npz")
        if correcting:
            os.link(capture, stage / "public" / f"{name}.ply")
        else:
            survey.run_tool(stage, "addplace", name, str(capture))
        header(capture)  # Older project copies of plystats expect a complete header.
        far_survey = survey.run(stage, place=name, **options)
        checks.extend(far_survey["checks"])
        warning = next((c for c in checks if c["name"] == "orientation-ambiguous"), None)
        if not far_survey["candidates"]:
            raise FarLandingError("Survey found no subject to face in the second place.")
        candidates = far_survey["candidates"]
        if morph:
            # Give the walker a surface to focus on as the new place appears.
            candidates = [c for c in candidates if c["kind"] != "opening"] or candidates
        far = max(candidates, key=lambda c: c["width_m"]*c["height_m"])
        cfg = read(stage / "src/scene.json")
        landing, length = landing_point(stage, far_survey["room"], cfg["places"][0]["room"], far)
        if morph:
            disc, route = morph_geometry(portal, near, subject, approach, far, landing, length)
        else:
            # Merged standing positions share one clock anchor in the generated walk.
            _, all_looks, _, _ = walkplan._itinerary(stage, plan, near_survey, None)
            arrival = [look for look in all_looks if look["a"][0]=="arr"][stop_number]
            anchor = arrival["a"][1]
            disc, route = entry_geometry(project,near,far,approach,landing,length,cfg["room"],
                                         near_survey["room"],name,stop_number,anchor)
            route["keys"] = [dict(ignite=dict(a=["arr",anchor],o=arrival["o"]), openS=.75,
                                  close=dict(a=["dep",anchor+1],o=-.60), closeS=.5)]
        if warning:
            route["orientation_retry"] = request
        cfg["portals"] = [disc]
        config.write_json(stage/"src/scene.json", cfg)
        fit = walkplan.write(stage, plan, portals=route)
        sheet_file = project / "perplexity_effects.json"
        if (morph or correcting) and sheet_file.is_file():
            from .tools_fx import sheet_cues
            # A sheet may already place a pattern at the walker. Resolve it against the new two-place timeline.
            cues = sheet_cues(stage, read(sheet_file), read(stage / "perplexity_plan.json"), near_survey)
            fit = walkplan.write(stage, plan, effects=cues, portals=route)
        r = proc.run(proc.node_cmd("scripts/portalcheck.mts"), stage, 120)
        if r.code:
            raise ValueError(r.out.strip()[-650:])
        film = read(stage/"tools/out/places.json")
        crossing = film["portals"][0]["tCross"]
        timing = ""
        if morph:
            # Allow one frame for the walker's sampled clock at the boundary.
            frames = film["perFrame"]
            landed = int(crossing * film["fps"]) + 1 if crossing is not None else len(frames)
            if landed >= len(frames) or any(f["body"] != 1 or f["place"] != 1 for f in frames[landed:]):
                raise FarLandingError("The morph must finish with the walker on the second place's floor.")
            cue = next(c for c in read(stage/"perplexity_plan.json")["effects"] if c["kind"] == "morph")
            timing = f" Morph duration {cue['dur']:.2f} s."
            if fit.get("sweep_extension"):
                timing += " " + fit["sweep_extension"]
        paths = ["perplexity_survey_1.json", "out/survey_plan_1.png",
                 *(str(p.relative_to(stage)) for p in (stage/"tools/out").glob("*_1.*")),
                 "src/scene.json", "src/blocking.ts", "perplexity_plan.json", "tools/subjects.json",
                 "tools/out/timeline.json", "tools/out/places.json"]
        if not correcting:
            paths.insert(0, f"public/{name}.ply")
        with jobs.transaction():
            state = workspace.state(project)
            if morph:
                state["effects"] = True
            state.update(fx_checks=False, fx_stills=False, walk_checks=False, preview=False,
                         master=False, script=False, voice=False, bed=False, mix=False)
            config.write_json(stage/"perplexity_state.json", state)
            publish(project, stage, [*paths, "perplexity_state.json"])
    room = far_survey["room"]
    next_step = "Call check_effects." if workspace.state(project).get("effects") else "Call submit_effects."
    if warning:
        next_step = warning["fix"] + " Otherwise " + next_step.lower()
    distance = np.linalg.norm(np.array(landing) - [far["u"], far["v"]])
    return dict(summary=f"The walk crosses once into {name} at {crossing:.2f} s, facing {far['id']}. "
                        f"The second place measures {room['length_m']:.2f} x {room['width_m']:.2f} x "
                        f"{room['height_m']:.2f} m (length x width x height). "
                        f"The landing is {distance:.2f} m from {far['id']}.{timing}",
                checks=[*checks, check("crossing", "PASS", round(crossing,2),tag="[portal-through]")],
                next=next_step)


@tool("fx", engine=True, scans=True)
def add_doorway(portal: dict) -> str:
    """Connect to_scan (absolute PLY path), named name, near subject ring_near at open_at_stop.
    style is ring (default) or morph. For morph choose mask and edge (default clean) from list_effects.
    Ask the user first. Supply exactly one size: positive to_ceiling_height_m or to_longest_wall_m,
    or to_size 'as captured' for metres or 'assume 2.6 m ceiling' for an estimated size.
    Omit to_up_axis to detect it, or choose x, y or z. Omit to_upside_down for automatic orientation,
    use true to flip the capture axis or false to keep it upright."""
    from .tools_fx import guard
    project = workspace.current()
    if error := guard(project, "walk_plan"):
        return error
    try:
        validate(project, portal)
    except Exception as exc:
        return result(**failure(exc, []))
    return start_action("add_doorway", project, build, portal=portal)

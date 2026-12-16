import json
from pathlib import Path
import re
import tempfile

import numpy as np
from PIL import Image

from . import config, fxsheet, morphlab_menu as menu, proc, workspace
from .doorway import add_doorway  # register the doorway tool in the effects group
from .app import tool
from .background import start_action
from .result import check, result


def read(path):
    return path.read_text(encoding="utf-8")


def inputs(project):
    return json.loads(read(project / "perplexity_plan.json")), json.loads(read(project / "perplexity_survey.json"))


def guard(project, *steps):
    if project and (workspace.state(project).get("engine") == "playcanvas" or (project / "scripts/pc-render.mts").exists()):
        return result(False, "Place Shifter requires an effects entry engine.", "Call start_project with hyperframes or remotion.")
    need = workspace.require(project, *steps)
    if need:
        return result(False, "The project needs an earlier step.", need)


def run(project, cmd, timeout=3600):
    r = proc.run(cmd, project, timeout)
    if r.code:
        raise ValueError(r.out.strip() or f"The command exited {r.code}.")
    return r.out


def sheet_cues(project, sheet, stored, survey):
    timeline = project / "tools/out/timeline.json"
    if not timeline.exists():
        return fxsheet.to_cues(sheet, survey, stored["plan"])
    tl = json.loads(read(timeline))
    scene = json.loads(read(project / "src/scene.json"))
    room = scene["room"]
    frame_indices = {}
    positions = {}
    moments = [(i, 0) for i in range(len(tl["stops"]))]
    for item in sheet.get("effects", []):
        when = item.get("when") if isinstance(item, dict) else None
        if isinstance(when, dict):
            moments.append((when.get("at_stop"), when.get("after_s", 0)))
    for i, delay in moments:
        if type(i) is not int or not 0 <= i < len(tl["stops"]) or type(delay) not in (int, float):
            continue
        t = tl["stops"][i]["arr"] + delay
        if not 0 <= t < tl["durationS"]:
            continue
        index = min(round(t * tl["fps"]), tl["frames"] - 1)
        frame_indices[i, delay] = index
        frame = tl["perFrame"][index]
        offset = np.array([frame["x"], frame["z"]]) - room["C"]
        positions[i, delay] = [float(offset @ room["A"]), float(offset @ room["N"]), frame["y"]]
    cues = fxsheet.to_cues(sheet, survey, stored["plan"], positions)
    walker_patterns = [cue for item, cue in zip(sheet["effects"], cues)
                       if cue["kind"] == "pattern" and item["where"] == "walker"]
    if walker_patterns and scene.get("places"):
        film = json.loads(read(project / "tools/out/places.json"))
        for cue in walker_patterns:
            at = cue["at"]
            index = frame_indices[at["a"][1], at["o"]]
            place = film["perFrame"][index]["place"]
            if place:
                # The camera is in unfolded world coordinates. Center the pattern in the active scan's room.
                frame = tl["perFrame"][index]
                unfold = np.array(film["places"][place]["unfold"]).reshape(4, 4).T
                x, y, z, _ = np.linalg.solve(unfold, [frame["x"], frame["y"], frame["z"], 1])
                target = scene["places"][place - 1]["room"]
                offset = np.array([x, z]) - target["C"]
                cue["place"] = place
                cue["from"] = [float(offset @ target["A"]), float(offset @ target["N"]), float(y)]
    return cues


def doorway_warnings(project, sheet):
    places = project / "tools/out/places.json"
    if not places.is_file():
        return []
    film = json.loads(read(places))
    tl = json.loads(read(project / "tools/out/timeline.json"))
    hidden = []
    has_weather = False
    for item in sheet["effects"]:
        when, where, kind = item["when"], item["where"], item["kind"]
        stop = when["at_stop"]
        if where == "walker" and kind == "pattern":
            continue
        if not 0 <= stop < len(tl["stops"]):
            continue  # fxcheck reports a stop removed by a later route edit.
        t = tl["stops"][stop]["arr"] + when.get("after_s", 0)
        index = min(round(t * tl["fps"]), len(film["perFrame"]) - 1)
        if film["perFrame"][index]["place"] != 0:
            weather = kind in ("snow", "night")
            has_weather |= weather
            anchor = "" if weather else f" ({where})"
            hidden.append(f"{kind} at stop {stop}{anchor}")
    if not hidden:
        return []
    fix = "These cues stay in the first place. Move them to a stop before the crossing."
    if not has_weather:
        fix += " For a pattern in the second place, choose walker."
    return [check("Out of view after the doorway", "WARN", ", ".join(hidden[:4]) +
                  (f" and {len(hidden)-4} more" if len(hidden) > 4 else ""), tag="[fx]",
                  fix=fix)]


@tool("fx")
def list_effects() -> str:
    """List effects, pattern looks and the mask and edge choices for a morph doorway."""
    return result(True, "Choose light, medium or strong for a sheet effect.", "Call walk_moments.",
                  effects=fxsheet.DESCRIPTIONS, pattern_looks={k: v[1] for k, v in menu.PATTERNS.items()},
                  morph_masks=list(menu.MASKS), edges=menu.EDGES)


def write_effects(project, sheet):
    from . import walkplan
    stored, survey = inputs(project)
    cues = sheet_cues(project, sheet, stored, survey)
    walkplan.write(project, stored["plan"], effects=cues, portals=stored.get("portals"))
    config.write_json(project / "perplexity_effects.json", sheet)
    workspace.set_state(project, effects=True, fx_checks=False, fx_stills=False, master=False)
    return dict(summary=f"Saved {len(cues)} effects.", checks=doorway_warnings(project, sheet), next="Call check_effects.")


@tool("fx", engine=True, scans=True)
def submit_effects(sheet: dict) -> str:
    """Set the effects on the saved walk from stop times, candidate IDs and strengths."""
    p = workspace.current()
    if error := guard(p, "walk_plan"):
        return error
    sheet_cues(p, sheet, *inputs(p))
    return start_action("submit_effects", p, write_effects, sheet=sheet)


def measure_effects(project):
    from . import checks
    rows = list(checks.run(project, "walk"))
    plan_file = project / "perplexity_plan.json"
    doorway = plan_file.is_file() and json.loads(read(plan_file)).get("portals")
    change_door = "Call remove_doorway, then add_doorway with a different open_at_stop or ring_near."
    for row in rows:
        if row["status"] == "FAIL":
            name = row["name"]
            reblock = f"Stop and tell the user to re-block the walk with Walk Director for the {name} check."
            if doorway and name in ("turns", "body clearance", "view distance", "budget", "aim", "height", "focus"):
                row["fix"] = (f"If the {name} failure is at the crossing or landing, call remove_doorway, "
                              "then add_doorway at another stop. Otherwise stop and tell the user to "
                              f"re-block the walk with Walk Director for the {name} check.")
            else:
                row["fix"] = reblock
    for script in ("fxcheck", "portalcheck"):
        r = proc.run(proc.node_cmd(f"scripts/{script}.mts"), project, 120)
        fail = [line.strip() for line in r.out.splitlines() if "FAIL" in line]
        rows.append(check(script, "FAIL" if r.code else "PASS", "; ".join(fail)[:400] or r.out.strip().splitlines()[-1],
                          0, "[fx]" if script == "fxcheck" else "[portal-through]",
                          (change_door if script == "portalcheck" else
                           "Correct the flagged effect timing and call submit_effects.") if r.code else None))
    ok = not any(c["status"] == "FAIL" for c in rows)
    sheet = project / "perplexity_effects.json"
    warnings = doorway_warnings(project, json.loads(read(sheet))) if sheet.is_file() else []
    config.write_json(project / "out/fx_checks.json", rows + warnings)
    workspace.set_state(project, fx_checks=ok, fx_stills=False)
    failures = [c for c in rows if c["status"] == "FAIL"]
    return dict(ok=ok, summary=f"Ran {len(rows) + len(warnings)} walk and effects checks.",
                checks=[*warnings, *(failures or rows[-2:])],
                next="Call render_effect_stills." if ok else failures[0]["fix"])


@tool("fx", engine=True, scans=True)
def check_effects() -> str:
    """Check effect cues, portal crossings and the walk before rendering."""
    p = workspace.current()
    return guard(p, "effects") or start_action("check_effects", p, measure_effects)


def still_batch(project, track, indices, debug, folder):
    folder.mkdir(parents=True, exist_ok=True)
    if (project / "scripts/hf-build.mts").is_file():
        sample = {**track, "frameCount": len(indices), "frames": [track["frames"][i] for i in indices]}
        track_path = folder / "track.json"
        config.write_json(track_path, sample)
        args = proc.python_cmd("tools/hf_render.py", "--track", track_path, "--out", folder,
                               "--res", "preview", "--mode", "final", "--png")
        if debug:
            args.extend(["--debug-opts", debug + "=true"])
        run(project, args)
        frames = sorted(folder.glob("*.png"))
    else:
        frames = []
        props = json.loads(read(project / "tools/props_noaudio.json"))
        if debug:
            props["debug"] = {debug: True}
        props_file = folder / "props.json"
        config.write_json(props_file, props)
        for i in indices:
            path = folder / f"{i:06}.png"
            run(project, proc.python_cmd("tools/prio.py", "--", config.load()["npx"], "--no-install", "remotion",
                       "still", "Walkthrough", path, f"--frame={i}", f"--props={props_file}", "--scale=0.333333"))
            frames.append(path)
    if len(frames) != len(indices):
        raise ValueError(f"Expected {len(indices)} effect stills, got {len(frames)}.")
    return dict(zip(indices, frames))


def differences(a, b):
    with Image.open(a) as left, Image.open(b) as right:
        delta = np.asarray(left.convert("RGB"), dtype=np.int16) - np.asarray(right.convert("RGB"), dtype=np.int16)
    return [round(float(np.any(delta, axis=2).mean()), 7), round(float(delta.mean()), 4)]


def render_stills(project):
    run(project, proc.node_cmd("scripts/export-track.mts"))
    track = json.loads(read(project / "tools/out/track.json"))
    fps, last = track["fps"], track["frameCount"] - 1
    windows = run(project, proc.node_cmd("scripts/fxcheck.mts"))
    ranges = re.findall(r"at work ([-.\d]+)(?:-([.\d]+) s| s to the end)", windows)
    picks, idle = [], set(range(last + 1))
    for start_s, end_s in ranges:
        first = max(0, min(last, round(float(start_s) * fps)))
        end = max(first, min(last, round(float(end_s) * fps))) if end_s else last
        picks.append([first, min(first+fps,end), min(first+3*fps,end), end])
        idle.difference_update(range(first, end+1))
    if not idle:
        raise ValueError("Leave at least one idle frame in the walk for the glow check.")
    idle_frame = min(idle)
    wanted = sorted({i for group in picks for i in group} | {idle_frame})
    folder = project / "out/fx_stills"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as work:
        base = Path(work)
        normal = still_batch(project, track, wanted, "", base / "normal")
        off = still_batch(project, track, wanted, "noFx", base / "off")
        no_glow = still_batch(project, track, [idle_frame], "noGlow", base / "no_glow")
        glow, _ = differences(normal[idle_frame], no_glow[idle_frame])
        rows = [check("idle glow", "PASS" if not glow else "FAIL", glow, 0, "[glow-key]",
                      "Raise FX_LOOK.glowKey above the idle highlights." if glow else None)]
        strongest = []  # per effect: (changed fraction of its most changed still, effect number)
        for number, group in enumerate(picks, 1):
            values = []
            for i in group:
                values.append([i, *differences(normal[i], off[i])])
                with Image.open(normal[i]) as image:
                    image.save(folder / f"effect_{number}_f{i}.png")
            frame, pct, _ = max(values, key=lambda v: v[1])
            # `look` takes "effect <n>": the still where this effect changes the picture most.
            with Image.open(normal[frame]) as image:
                image.save(folder / f"effect_{number}.png")
            strongest.append((pct, -number))
            visible = any(pct > 0 for _, pct, _ in values)
            rows.append(check(f"effect {number}: frame, changed fraction, brightness delta", "PASS" if visible else "FAIL",
                              values, "visible change", "[fx]", None if visible else "Change the cue, place or strength."))
    ok = all(c["status"] != "FAIL" for c in rows)
    config.write_json(folder / "measurements.json", rows)
    workspace.set_state(project, fx_stills=ok)
    shown = -max(strongest)[1] if strongest else None
    look = f"Call look with effect {shown}, then call render_master." if shown else "Call render_master."
    return dict(ok=ok, summary=f"Measured {len(picks)} cues and the idle frame.", checks=rows,
                next=look if ok else "Apply the fixes and call submit_effects.")


@tool("fx", engine=True, scans=True)
def render_effect_stills() -> str:
    """Render effect-on and effect-off stills and compare the idle glow pixel by pixel."""
    p = workspace.current()
    return guard(p, "fx_checks") or start_action("render_effect_stills", p, render_stills)


@tool("fx")
def fx_summary() -> str:
    """List saved effects, the measured stills and the checked master."""
    p = workspace.current()
    if error := guard(p, "effects"):
        return error
    s = workspace.state(p)
    sheet = p / "perplexity_effects.json"
    plan = p / "perplexity_plan.json"
    effects = json.loads(read(plan))["effects"]
    frames = sorted((p / "out/fx_stills").glob("effect_*.png"))
    count = len(effects)
    return result(True, f"The project has {count} effect cue{'s' if count != 1 else ''}.", "Call look for an effect still.",
                  master=s.get("master_path") if s.get("master") else None, sheet=str(sheet) if sheet.exists() else None,
                  plan=str(plan),
                  stills=[str(f.relative_to(p)) for f in frames[:8]], checks_passed=s.get("fx_checks", False))

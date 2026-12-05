import json
from pathlib import Path
import re
import tempfile

import numpy as np
from PIL import Image

from . import config, fxsheet, proc, workspace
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


def walker_positions(project, sheet):
    timeline = project / "tools/out/timeline.json"
    if not timeline.exists():
        return None
    tl = json.loads(read(timeline))
    room = json.loads(read(project / "src/scene.json"))["room"]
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
        frame = tl["perFrame"][min(round(t * tl["fps"]), tl["frames"] - 1)]
        offset = np.array([frame["x"], frame["z"]]) - room["C"]
        positions[i, delay] = [float(offset @ room["A"]), float(offset @ room["N"]), frame["y"]]
    return positions


@tool("fx")
def list_effects() -> str:
    """List the six effects, their descriptions and available strengths."""
    return result(True, "Six effects support light, medium and strong settings.", "Call walk_moments.",
                  effects={k: v[0] for k, v in fxsheet.PRESETS.items()})


def write_effects(project, sheet):
    from . import walkplan
    stored, survey = inputs(project)
    cues = fxsheet.to_cues(sheet, survey, stored["plan"], walker_positions(project, sheet))
    walkplan.write(project, stored["plan"], effects=cues, portals=stored.get("portals"))
    config.write_json(project / "perplexity_effects.json", sheet)
    workspace.set_state(project, effects=True, fx_checks=False, fx_stills=False, master=False)
    return dict(summary=f"Saved {len(cues)} effects.", next="Call check_effects.")


@tool("fx")
def submit_effects(sheet: dict) -> str:
    """Set the effects on the saved walk from stop times, candidate IDs and strengths."""
    p = workspace.current()
    if error := guard(p, "walk_plan"):
        return error
    stored, survey = inputs(p)
    fxsheet.to_cues(sheet, survey, stored["plan"], walker_positions(p, sheet))
    return start_action("submit_effects", p, write_effects, sheet=sheet)


def measure_effects(project):
    from . import checks
    rows = list(checks.run(project, "walk"))
    for script in ("fxcheck", "portalcheck"):
        r = proc.run(proc.node_cmd(f"scripts/{script}.mts"), project, 120)
        fail = [line.strip() for line in r.out.splitlines() if "FAIL" in line]
        rows.append(check(script, "FAIL" if r.code else "PASS", "; ".join(fail)[:400] or r.out.strip().splitlines()[-1],
                          0, "[fx]" if script == "fxcheck" else "[portal-through]",
                          "Adjust the effect timing or doorway and resubmit." if r.code else None))
    ok = not any(c["status"] == "FAIL" for c in rows)
    config.write_json(project / "out/fx_checks.json", rows)
    workspace.set_state(project, fx_checks=ok, fx_stills=False)
    failures = [c for c in rows if c["status"] == "FAIL"]
    return dict(ok=ok, summary=f"Ran {len(rows)} walk and effects checks.", checks=failures or rows[-2:],
                next="Call render_effect_stills." if ok else "Use the reported fixes and call submit_effects.")


@tool("fx")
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
        for number, group in enumerate(picks, 1):
            values = []
            for i in group:
                values.append([i, *differences(normal[i], off[i])])
                with Image.open(normal[i]) as image:
                    image.save(folder / f"effect_{number}_f{i}.png")
            visible = any(pct > 0 for _, pct, _ in values)
            rows.append(check(f"effect {number}: frame, changed fraction, brightness delta", "PASS" if visible else "FAIL",
                              values, "visible change", "[fx]", None if visible else "Change the cue, place or strength."))
    ok = all(c["status"] != "FAIL" for c in rows)
    config.write_json(folder / "measurements.json", rows)
    workspace.set_state(project, fx_stills=ok)
    return dict(ok=ok, summary=f"Measured {len(picks)} cues and the idle frame.", checks=rows,
                next="Call render_master." if ok else "Apply the fixes and call submit_effects.")


@tool("fx")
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
    effects = json.loads(read(sheet))["effects"] if sheet.exists() else []
    frames = sorted((p / "out/fx_stills").glob("effect_*.png"))
    return result(True, f"The project has {len(effects)} effect cues.", "Call look for an effect still.",
                  master=s.get("master_path") if s.get("master") else None, sheet=str(sheet),
                  stills=[str(f.relative_to(p)) for f in frames[:8]], checks_passed=s.get("fx_checks", False))

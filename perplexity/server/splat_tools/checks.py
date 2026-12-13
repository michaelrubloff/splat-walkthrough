"""Run each camera check against one freshly exported timeline."""
import json
import math
from pathlib import Path
import re
import subprocess

from . import proc
from .result import check


def _run(project, cmd):
    p = subprocess.run(cmd, cwd=project,env=proc.child_env(),stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                       text=True,encoding="utf-8",errors="replace",timeout=300)
    return p.returncode,p.stdout


def _failed(name, text, tag, fix):
    lines = text.strip().splitlines()
    why = next((line.strip() for line in lines if "FAIL:" in line),lines[-1] if lines else "No output.")
    return check(name,"FAIL",why[:180],tag=tag,fix=fix)


def _fast_approach(timeline,t):
    if not timeline:
        return False
    fps = timeline["fps"]
    for a,b in zip(timeline["stops"],timeline["stops"][1:]):
        if a["dep"] <= t <= b["arr"]+.2:
            frames = timeline["perFrame"][round(a["dep"]*fps):round(b["arr"]*fps)+1]
            length = sum(math.hypot(q["bx"]-p["bx"],q["bz"]-p["bz"]) for p,q in zip(frames,frames[1:]))
            return 2 <= length < 5 and max((f["speed"] for f in frames),default=0) >= .7
    return False


def _turns(text, target, tag, timeline=None):
    """Use the failing look and acceleration measurements to suggest a route change."""
    accel = re.search(r"lens acceleration: max ([\d.]+) m/s\^2 at\s+([\d.]+) s",text)
    spin = re.search(r"peak angular speed ([\d.]+) deg/s at ([\d.]+) s",text)
    parts = []
    remedies = []
    slower = (f"Resubmit the same stops and pauses with length_s {min(120,math.ceil(target*1.25))} to slow the walk."
              if target < 120 else "Choose closer stop subjects or change standoff_m within the 120 s limit.")
    if accel and float(accel[1]) > 1:
        parts.append(f"the camera brakes or lurches at {accel[1]} m/s² near {float(accel[2]):.0f} s (limit 1.0)")
        remedies.append(slower if _fast_approach(timeline,float(accel[2])) else
                        "Change standoff_m at the stop or select a different next subject.")
    # Anchor on all six turncheck columns so a numbered target keeps its full name.
    value = r"(?:-?\d+(?:\.\d+)?|nan)"
    fast = re.findall(rf"^[ \t]*(.+?)[ \t]+({value})[ \t]+({value})(?:[ \t]+{value}){{4}}"
                      r"[ \t]+(?:(walk)[ \t]+)?FAST\b",text,re.M)
    if spin and fast:
        parts.append(f"it turns at {float(spin[1]):.0f}°/s near {float(spin[2]):.0f} s (limit 30)")
        name,start,dur,walking = next((row for row in fast if float(row[1]) <= float(spin[2])
                                       <= float(row[1])+float(row[2])+.3),fast[0])
        if abs(float(dur)-8) < .01:
            remedies.append(f"The look to {name} reaches the 8 s turn cap. Change standoff_m or choose a different next subject.")
        elif name == "path" and walking:
            if slower not in remedies:
                remedies.append(slower)
        else:
            remedies.append(f"For {name}, change standoff_m at the stop or choose a next subject closer to the current viewing heading.")
    if not parts:
        return _failed("turns",text,tag,"Allow more pause at the flagged look or choose stops with a smaller change of heading.")
    return check("turns","FAIL","; ".join(parts)[:180],tag=tag,fix=" ".join(remedies))


def run(project,set_name="walk"):
    if set_name!="walk":
        raise ValueError("Choose the walk check set.")
    for name,cmd in [("timeline",proc.node_cmd("scripts/export-timeline.mts")),
                     ("autofocus",proc.python_cmd("tools/afdepth.py")),
                     ("focus timeline",proc.node_cmd("scripts/export-timeline.mts"))]:
        code,text = _run(project,cmd)
        if code:
            return [_failed(name,text,"[focus]","Call submit_walk_plan to rebuild the camera and check_walk again.")]
    rows = []
    code, text = _run(project,proc.python_cmd("tools/qa.py"))
    clearance = re.findall(r"body clearance\s+min ([\d.]+)",text)
    near = re.findall(r"frames < [\d.]+ m: (\d+)",text)
    if clearance and near:
        minimum = min(map(float,clearance))
        count = sum(map(int,near))
        rows.extend([check("body clearance","PASS" if minimum>=.3 else "FAIL",minimum,.3,"[clearance]",
                           "Choose a different stop or standoff_m." if minimum<.3 else None),
                     check("view distance","PASS" if count<=3 else "FAIL",count,"≤3 frames under 0.6 m","[distance]",
                           "Move the camera farther back with standoff_m." if count>3 else None)])
    if (code and not any(c["status"]=="FAIL" for c in rows)) or not clearance or not near:
        rows.append(_failed("camera QA",text,"[distance]","Resurvey the project and call check_walk."))
    record = json.loads((project/"perplexity_plan.json").read_text(encoding="utf-8"))
    target = record["plan"]["length_s"]
    tsc = Path("node_modules/typescript/bin/tsc")
    # The staged doorway is a child of the project and shares its installed dependencies.
    if project.name.startswith(".door-") and not (project / tsc).is_file():
        tsc = project.parent / tsc
    commands = [
        ("turns",proc.python_cmd("tools/turncheck.py"),"[turn-speed]",r"lens acceleration: max ([\d.]+)",
         "accel ≤1 m/s²; turn ≤30°/s","Choose a different stop order or lengthen the pause."),
        ("focus",proc.python_cmd("tools/focuscheck.py","--band",".2"),"[focus]",None,
         "≤2 px for stretches <0.4 s","Increase standoff_m at the soft subject and resubmit."),
        ("height",proc.node_cmd("scripts/camheight.mts"),"[height]",r"median ([\d.]+)",
         "1.62–1.68 m","Choose a subject closer to eye height or increase standoff_m."),
        ("aim",proc.node_cmd("scripts/aimcheck.mts"),"[eye-level]",r"(\d+) off by more than",
         "0 settled looks >3°","Lengthen the pause at the subject or increase standoff_m."),
        ("budget",proc.python_cmd("tools/budget.py","--walk-max",target*1.1),"[length]",r"walk ([\d.]+) s",
         f"{target*1.1:g} s; ≤1 turnaround","Choose closer subjects, fewer turnarounds or a longer film."),
        ("typecheck",proc.node_cmd(tsc,"--noEmit"),"[same-frames]",None,
         "exit 0","Recreate the project from the current starter and resubmit the plan."),
    ]
    for name,cmd,tag,pattern,limit,fix in commands:
        code,text = _run(project,cmd)
        if code and name=="turns":
            timeline = json.loads((project/"tools/out/timeline.json").read_bytes())
            rows.append(_turns(text,target,tag,timeline))
            continue
        if code:
            rows.append(_failed(name,text,tag,fix))
            continue
        if name=="focus":
            sigma = json.loads((project/"tools/out/focus_center.json").read_text())["sigma"]
            longest = length = 0
            for v in sigma:
                length = length+1 if v>2 else 0
                longest = max(longest,length)
            # focuscheck.py lists each soft stretch and marks the ones where the camera is turning. A soft
            # centre in a turn is the lens racking between two distances while the picture is moving, and
            # no stand-off cures it, so it warns. A soft centre while the camera is settled on a subject fails.
            soft = [line for line in text.splitlines() if " px at " in line and "focused at" in line]
            # Walking with the gaze on the path, the centre of the frame can pass over a window or an open
            # door, where the nearest surface is beyond the 30 m the check measures to. Nothing in the
            # room is soft there, so that warns as well.
            outward = lambda line: "look 'path'" in line and "center at 30.00 m" in line
            settled = [line for line in soft if "(turning)" not in line and not outward(line)]
            if longest<12 or (soft and not settled):
                rows.append(check(name,"WARN" if longest>=12 else "PASS",round(longest/30,2),limit,tag,
                                  "Soft only while the camera turns or its centre looks out through a window or door. Continue." if longest>=12 else None))
            else:
                rows.append(check(name,"FAIL",round(longest/30,2),limit,tag,fix))
        else:
            m = re.search(pattern,text) if pattern else None
            rows.append(check(name,"PASS",float(m[1]) if m else code,limit,tag))
    return rows

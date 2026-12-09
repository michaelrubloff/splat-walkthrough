"""Translate a subject itinerary into the engine's measured route and gaze keys."""
import json
import math
from pathlib import Path
import re

import numpy as np

from . import config, proc, survey

APPROACH_M = 4.0
SHORT_M = 0.2


def _number(value):
    return isinstance(value,(int,float)) and not isinstance(value,bool) and math.isfinite(value)


def validate(plan, scene):
    if not isinstance(plan,dict):
        return ["Submit a walk plan object."]
    issues = []
    candidates = {c["id"]:c.get("name") or c.get("kind","subject") for c in scene["candidates"]}
    choices = ", ".join(f"{key} ({value})" for key,value in candidates.items())
    for key in ("viewer","promise"):
        if not isinstance(plan.get(key),str) or not plan[key].strip():
            issues.append(f"Give the {key} in words.")
    length = plan.get("length_s")
    if not _number(length) or not 15 <= length <= 120:
        issues.append("Choose a length_s from 15 to 120 seconds.")
    for key in ("start","end"):
        value = plan.get(key)
        if not isinstance(value,str) or value not in {*candidates,"centre"}:
            issues.append(f"Unknown {key} {value}. Choose centre or {choices}.")
    stops = plan.get("stops")
    if not isinstance(stops,list):
        return [*issues,"Supply a list of two to six stops."]
    if not 2 <= len(stops) <= 6:
        issues.append("Visit two to six stops.")
    paused = 0
    for i,stop in enumerate(stops,1):
        if not isinstance(stop,dict):
            issues.append(f"Stop {i} needs subject and pause_s.")
            continue
        key = stop.get("subject")
        if not isinstance(key,str) or key not in candidates:
            issues.append(f"Unknown subject {key} at stop {i}. Choose {choices}.")
        pause = stop.get("pause_s")
        if not _number(pause) or pause < 0:
            issues.append(f"Stop {i} needs a nonnegative pause_s.")
        else:
            paused += pause
        if "standoff_m" in stop and (not _number(stop["standoff_m"]) or stop["standoff_m"] <= 0):
            issues.append(f"Stop {i} needs a positive standoff_m in meters.")
        if not isinstance(stop.get("lean",False),bool):
            issues.append(f"Stop {i} needs a true or false lean.")
        if stop.get("lean") and _number(pause) and pause < 3.2:
            issues.append(f"Allow at least 3.2 seconds to lean and return at stop {i}.")
    if _number(length) and paused>length/2:
        issues.append(f"Pauses total {paused:g} s. Use at most {length/2:g} s.")
    return issues


def _centre(project, room):
    scene = json.loads((project/"src/scene.json").read_text(encoding="utf-8"))["room"]
    with np.load(project/"tools/out/clearance.npz") as grid:
        i,j = np.indices(grid["clear"].shape)
        x = grid["X0"]+(j+.5)*grid["RES"]-scene["C"][0]
        z = grid["Z0"]+(i+.5)*grid["RES"]-scene["C"][1]
        clear = grid["clear"]
    u = x*scene["A"][0]+z*scene["A"][1]
    v = x*scene["N"][0]+z*scene["N"][1]
    inside = (abs(u)<room["length_m"]/2-.28) & (abs(v)<room["width_m"]/2-.28) & (clear>.35)
    if not inside.any():
        raise ValueError("There is no clear standing position near the centre.")
    k = np.unravel_index(np.where(inside,np.hypot(u,v)-.18*np.minimum(clear,1),np.inf).argmin(),u.shape)
    return [float(u[k]),float(v[k])]


def _reachable(project, room, origin, candidates):
    """IDs of the candidates whose standing position can be walked to from origin."""
    from scipy import ndimage
    scene = json.loads((project/"src/scene.json").read_text(encoding="utf-8"))["room"]
    with np.load(project/"tools/out/clearance.npz") as grid:
        i,j = np.indices(grid["clear"].shape)
        x = grid["X0"]+(j+.5)*grid["RES"]-scene["C"][0]
        z = grid["Z0"]+(i+.5)*grid["RES"]-scene["C"][1]
        clear = grid["clear"]
    u = x*scene["A"][0]+z*scene["A"][1]
    v = x*scene["N"][0]+z*scene["N"][1]
    open_floor = (abs(u)<room["length_m"]/2-.12) & (abs(v)<room["width_m"]/2-.12) & (clear>=.32)
    labels,_ = ndimage.label(open_floor, structure=np.ones((3,3)))
    def area(uv):
        k = np.unravel_index(np.where(open_floor,np.hypot(u-uv[0],v-uv[1]),np.inf).argmin(),u.shape)
        return labels[k]
    here = area(origin)
    return [c["id"] for c in candidates if area(c["stand_uv"]) == here]


def _route(project, pos, dest, room):
    fmt = lambda uv: ",".join(f"{x:.4f}" for x in uv)
    if math.dist(pos,dest)<.08:
        return []
    h,w = room["length_m"]/2-.12,room["width_m"]/2-.12
    out = survey.run_tool(project,"routefind",fmt(pos),fmt(dest),"--min",".32","--step",".6","--room",
                          fmt([-h,h,-w,w]),"--json")
    return json.loads(out)["route"][1:]


def _itinerary(project, plan, scene, portals, approach=True):
    room = scene["room"]
    subjects = {c["id"]:c for c in scene["candidates"]}
    def pos(key, distance=None):
        if key=="centre":
            return _centre(project,room)
        subject = subjects[key]
        # A start or end named after a featured subject stands where that stop stands, so the walk
        # does not cross the room between two views of one subject.
        distance = distance or chosen.get(key)
        return survey.standoff(project,subject,room,distance) if distance else subject["stand_uv"]
    chosen = {stop["subject"]: stop.get("standoff_m") for stop in plan["stops"]}
    opening = plan["stops"][0]["subject"]
    start = pos(plan["start"])
    if approach and plan["start"] == opening:
        # Starting on the first subject opens the film standing still, and write() then stretches the
        # pauses to fill whatever time the route does not use. Spend that spare time walking in from
        # farther back along the same view instead.
        stands = [pos(stop["subject"],stop.get("standoff_m")) for stop in plan["stops"]]
        stands.append(pos(plan["end"]))
        walked = sum(math.hypot(b[0]-a[0],b[1]-a[1]) for a,b in zip(stands,stands[1:]))
        spare_s = plan["length_s"] - sum(float(stop["pause_s"]) for stop in plan["stops"]) - 3.2 - walked/.8
        approach = min(APPROACH_M,.65*.8*spare_s)
        if approach >= .8:
            subject = subjects[opening]
            start = survey.standoff(project,subject,room,
                                    math.hypot(start[0]-subject["u"],start[1]-subject["v"])+approach)
    path = [dict(u=start[0],v=start[1],dwell=1.6)]
    first = plan["stops"][0]["subject"]
    # A walk that starts at another subject opens on that subject and then watches where it is going.
    # Opening on the first stop instead holds one view from the first frame to the end of that stop.
    opens_elsewhere = plan["start"] in subjects and plan["start"] != first
    looks = [dict(a=["arr",0],o=0,target=plan["start"] if opens_elsewhere else first,dur=.01)]
    leans = []
    order = 0
    def leg(dest, dwell=None, name="the end position"):
        previous = [path[-1]["u"],path[-1]["v"]]
        try:
            segment = _route(project,previous,dest,room)
        except Exception as exc:
            if "no route" not in str(exc):
                raise
            ids = _reachable(project,room,previous,scene["candidates"])
            raise ValueError(f"Furniture or a wall blocks the way to {name}. From the position before it the walker "
                             f"can reach {', '.join(ids) or 'no surveyed subject'}. Choose the start, stops and end "
                             "from that list.") from None
        # The route finder steps along its grid and then jumps to the exact destination, which can leave a
        # step of a few centimetres at an angle beside a stop. The walker's heading swings through it in a
        # few frames and the turn check reads a lurch that no stop order or pause cures. Drop a waypoint
        # that sits within SHORT_M of the stop at either end of the leg.
        while len(segment) > 1 and math.dist(segment[-2],segment[-1]) < SHORT_M:
            del segment[-2]
        while len(segment) > 1 and math.dist(previous,segment[0]) < SHORT_M:
            del segment[0]
        for u,v in segment:
            path.append(dict(u=u,v=v))
        if dwell is not None:
            path[-1]["dwell"] = path[-1].get("dwell",0) + dwell
        return bool(segment)
    for i,stop in enumerate(plan["stops"],1):
        subject = stop["subject"]
        pause = float(stop["pause_s"])
        prior_dwell = path[-1]["dwell"]
        moved = leg(pos(subject,stop.get("standoff_m")),pause,subject)
        if moved:
            order += 1
            if i == 1 and opens_elsewhere:
                looks.append(dict(a=["dep",0],o=0,target="path",dur=.6))
        looks.append(dict(a=["arr",order],o=0 if moved else prior_dwell,target=subject,dur=.6))
        if stop.get("lean"):
            leans.append(dict(a=["arr",order],o=.1,fwd=.12,down=.05,inDur=1.5,hold=.1,outDur=1.5))
        looks.append(dict(a=["dep",order],o=0,target="path",dur=.6))
        if portals and i == portals["open_at_stop"]:
            break
    if portals and "morph" in portals:
        u, v = portals["far_stop"]
        path.append(dict(u=u, v=v, place=portals["place"], dwell=2.0))
    elif portals:
        leg(portals["approach"])
        for u,v in [portals["ring"]]:
            path.append(dict(u=u,v=v))
        for key in ("exit","far_stop"):
            u,v = portals[key]
            path.append(dict(u=u,v=v,place=portals["place"]))
        path[-1]["dwell"] = 2.0
    else:
        leg(pos(plan["end"]),1.6)
    if len(path)<2:
        raise ValueError("All selected subjects share one standing position. Choose another start or standoff_m.")
    # When the last subject and final position coincide, keep that final view.
    if not portals and plan["end"] == plan["stops"][-1]["subject"]:
        looks.pop()
    return path,looks,leans,subjects


def _blocking(template,path,looks,leans,subjects,speed,effects,portals):
    js = lambda obj:json.dumps(obj,allow_nan=False,ensure_ascii=True)
    sub = ",\n".join(f'{js(k)}: at({c["u"]}, {c["v"]}, {c["y"]})' for k,c in subjects.items())
    waypoint = []
    for p in path:
        fields = {k:v for k,v in p.items() if k!="place"}
        fields["speed"] = speed
        if "place" in p:
            u,v = fields.pop("u"),fields.pop("v")
            waypoint.append(f'wpPlace({js(p["place"])}, {u}, {v}, {js(fields)})')
        else:
            waypoint.append(js(fields))
    changes = {"SUBJ":"{\n"+sub+"\n}", "PATH":"[\n"+",\n".join(waypoint)+"\n]", "LOOKS":js(looks),
               "LEANS":js(leans),"BASE_SPEED":js(speed),"EFFECTS":js(effects),"PORTAL_KEYS":js(portals["keys"] if portals else [])}
    source = template.replace("import { at,", "import { at, wpPlace,") if portals else template
    for key, value in changes.items():
        # Starter literals end at the declaration's semicolon; the data itself is JSON.
        pattern = rf"(^export const {key}\b[^=\n]*=\s*)[^;]*;"
        source,n = re.subn(pattern,lambda m:m[1]+value+";",source,count=1,flags=re.M)
        if n!=1:
            raise ValueError(f"The starter is missing the {key} declaration.")
    return source


def write(project,plan,effects=None,portals=None):
    project = Path(project)
    scene = json.loads((project/"perplexity_survey.json").read_text(encoding="utf-8"))
    issues = validate(plan,scene)
    if issues:
        raise ValueError(" ".join(issues))
    plan_file = project/"perplexity_plan.json"
    before = json.loads(plan_file.read_text(encoding="utf-8")) if plan_file.is_file() else {}
    effects = before.get("effects",[]) if effects is None else effects
    portals = before.get("portals") if portals is None else portals
    target = plan["length_s"]
    try:
        return _fit(project,plan,scene,effects,portals,plan_file,target,True)
    except TooLong:
        # The walk-in before the first stop did not fit the requested length. Fit the plan without it.
        return _fit(project,plan,scene,effects,portals,plan_file,target,False)


class TooLong(ValueError):
    pass


def _fit(project,plan,scene,effects,portals,plan_file,target,approach):
    path,looks,leans,subjects = _itinerary(project,plan,scene,portals,approach)
    asked = [p.get("dwell") for p in path]
    pauses = [p for p in path if "dwell" in p]
    morph = portals and portals.get("morph")
    sweep_extension = None
    near_path = path[:-1] if morph else path
    distance = sum(math.hypot(b["u"]-a["u"],b["v"]-a["v"]) for a,b in zip(near_path,near_path[1:]))
    if morph:
        # The last subject arrival is the doorway. It can share a waypoint with an earlier stop.
        arrival = next(look for look in reversed(looks) if look["a"][0] == "arr")
        at = dict(a=arrival["a"], o=arrival["o"])
        hold = pauses[at["a"][1]]
        minimum_hold = at["o"] + 2
        if hold["dwell"] < minimum_hold:
            pause = hold["dwell"] - at["o"]
            hold["dwell"] = minimum_hold
            sweep_extension = f"Doorway pause lengthened from {pause:g} s to 2.00 s for the sweep."
        # The last leg is measured in the target's coordinates.
        distance += math.dist(portals["landing"], portals["far_stop"])
        effects = [e for e in effects if not (e["kind"] == "morph" and e["via"] == morph["via"])]
    dwell = sum(p["dwell"] for p in pauses)
    overhead = (len(pauses)-1)*1.5
    speed = round(float(np.clip(distance/max(.01,target-dwell-overhead),.35,.8)),3)
    template = (Path(config.load()["repo"])/"core/src/blocking.ts").read_text(encoding="utf-8")
    blocking = project/"src/blocking.ts"
    timeline = project/"tools/out/timeline.json"
    backed = {p:p.read_bytes() if p.exists() else None for p in
              [blocking,timeline,project/"tools/subjects.json",project/"tools/out/places.json"]}
    changes = []
    try:
        for attempt in range(5):
            cues = effects
            if morph:
                dur = min(4, hold["dwell"] - at["o"])
                cues = [*effects, dict(morph, at=at, dur=dur)]
            blocking.write_text(_blocking(template,path,looks,leans,subjects,speed,cues,portals),encoding="utf-8")
            r = proc.run(proc.node_cmd("scripts/export-timeline.mts"),project,120)
            if r.code:
                raise ValueError(f"Timeline export failed: {r.out[-500:]}")
            seconds = json.loads(timeline.read_text(encoding="utf-8"))["durationS"]
            error = target-seconds
            if abs(error)<max(.15,target*.035):
                break
            moving = max(.1,seconds-sum(p["dwell"] for p in pauses))
            updated_speed = round(float(np.clip(speed*moving/max(.1,moving+error),.35,.8)),3)
            if abs(updated_speed-speed)>.015:
                speed=updated_speed
                continue
            for p in pauses:
                p["dwell"] = max(.15,p["dwell"]+error/len(pauses))
            if morph:
                hold["dwell"] = max(hold["dwell"], minimum_hold)
            if not changes:
                changes.append("Adjusted the pauses to meet the requested length within walking speed limits.")
        if abs(seconds-target)>target*.10:
            raise TooLong(f"This route measures {seconds:.1f} s at {speed} m/s. Allow more time or choose closer stops.")
        if approach and any(want and p["dwell"] < want-.5 for p,want in zip(path,asked)):
            raise TooLong("The walk-in squeezed the pauses.")
        config.write_json(plan_file,dict(plan=plan,effects=cues,portals=portals))
    except BaseException:
        for p,content in backed.items():
            if content is None:
                p.unlink(missing_ok=True)
            else:
                p.write_bytes(content)
        raise
    result = dict(length_s=seconds,speed_m_s=speed,adjustments=changes)
    if sweep_extension:
        result["sweep_extension"] = sweep_extension
    return result

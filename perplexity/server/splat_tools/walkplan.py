"""Translate a subject itinerary into the engine's measured route and gaze keys."""
from copy import deepcopy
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


def normalize(plan, scene):
    """A plan that opens on one subject and names a single other stop is a two-stop walk. A small model
    reads `start` as the first stop and otherwise invents a middle stop to reach the minimum of two."""
    if not isinstance(plan,dict) or not isinstance(plan.get("stops"),list) or len(plan["stops"]) != 1:
        return plan,None
    start,only = plan.get("start"),plan["stops"][0]
    ids = {c["id"] for c in scene["candidates"]}
    if not isinstance(only,dict) or not isinstance(start,str) or start not in ids or only.get("subject") == start:
        return plan,None
    fixed = {**plan,"stops":[{"subject":start,"pause_s":3},only]}
    return fixed,f"Added the start {start} as the first stop with a 3 s pause."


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
        issues.append("Visit two to six stops. The opening counts as one: to open on a subject, list it as the first stop.")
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
            walk_in = survey.standoff(project,subject,room,
                                      math.hypot(start[0]-subject["u"],start[1]-subject["v"])+approach)
            # A walk-in from the way out makes a hairpin at the stop. Core's spline
            # distance clock is least accurate there, just as the walker brakes or sets off.
            onward = next((uv for uv in stands[1:] if math.dist(uv,start) >= .08),None)
            if onward is not None:
                incoming = np.subtract(start,walk_in)
                outgoing = np.subtract(onward,start)
                if incoming @ outgoing >= math.cos(math.radians(135))*np.linalg.norm(incoming)*np.linalg.norm(outgoing):
                    start = walk_in
            else:
                start = walk_in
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
        for j,(u,v) in enumerate(segment):
            # Core maps the whole spline through a fixed-size arc-length table. Redundant
            # grid samples on a long straight leave too few samples around a braking turn.
            if j+1 < len(segment):
                du,dv = u-path[-1]["u"], v-path[-1]["v"]
                eu,ev = segment[j+1][0]-u, segment[j+1][1]-v
                span = math.hypot(du+eu,dv+ev)
                if span <= 2 and du*eu+dv*ev > 0 and abs(du*ev-dv*eu) <= .02*span:
                    continue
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
        elif looks[-1]["a"][0] == "dep":
            # Two subjects at one standing position share a departure.
            looks.pop()
        looks.append(dict(a=["arr",order],o=0 if moved else prior_dwell,target=subject,dur=.6))
        if stop.get("lean"):
            leans.append(dict(a=["arr",order],o=looks[-1]["o"]+.1,fwd=.12,down=.05,inDur=1.5,hold=.1,outDur=1.5))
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
    elif not leg(pos(plan["end"]),1.6):
        # Keep the final subject in view when the end uses the same standing position.
        looks.pop()
    if len(path)<2:
        raise ValueError("All selected subjects share one standing position. Choose another start or standoff_m.")
    return _bracket_bends(path),looks,leans,subjects


def _bracket_bends(path):
    """Keep long straight spans from pulling the interpolated curve wide at a corner."""
    bends = set()
    for i,(a,b,c) in enumerate(zip(path,path[1:],path[2:]),1):
        if a.get("place") != b.get("place") or c.get("place") != b.get("place"):
            continue
        incoming = math.atan2(b["v"]-a["v"],b["u"]-a["u"])
        outgoing = math.atan2(c["v"]-b["v"],c["u"]-b["u"])
        if abs(math.remainder(outgoing-incoming,math.tau)) > math.radians(15):
            bends.add(i)
    result = [path[0]]
    for i,(a,b) in enumerate(zip(path,path[1:])):
        du,dv = b["u"]-a["u"],b["v"]-a["v"]
        length = math.hypot(du,dv)
        if length > .5 and a.get("place") == b.get("place"):
            near = min(.5/length,1/3)
            fractions = ([near] if i in bends else []) + ([1-near] if i+1 in bends else [])
            for f in fractions:
                result.append(dict(a,u=a["u"]+f*du,v=a["v"]+f*dv))
                result[-1].pop("dwell",None)
        result.append(b)
    return result


def _blocking(template,path,looks,leans,subjects,speed,effects,portals):
    js = lambda obj:json.dumps(obj,allow_nan=False,ensure_ascii=True)
    sub = ",\n".join(f'{js(k)}: at({c["u"]}, {c["v"]}, {c["y"]})' for k,c in subjects.items())
    waypoint = []
    # Slow the final metres of a fast approach before core starts its fixed 1.8 s
    # brake. At cruise speed, the brake and the last footfall can exceed 1 m/s² together.
    braking = set()
    stops = [i for i,p in enumerate(path) if "dwell" in p]
    for start,end in zip(stops,stops[1:]):
        approach = []
        remaining = 0
        for i in range(end,start,-1):
            p,previous = path[i],path[i-1]
            if p.get("place") != previous.get("place"):
                break
            remaining += math.hypot(previous["u"]-p["u"],previous["v"]-p["v"])
            if remaining <= 2.5:
                approach.append(i)
        if remaining >= 5:
            braking.update(approach)
    for i,p in enumerate(path):
        fields = {k:v for k,v in p.items() if k!="place"}
        fields["speed"] = min(speed,.55) if i in braking else speed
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
        if plan["start"] == "centre":
            raise
        # Try without the optional opening approach or the extra view at a named start.
        return _fit(project,plan,scene,effects,portals,plan_file,target,False)


class TooLong(ValueError):
    pass


class _TurnSpace:
    """Room bearings and unobstructed sight distances for intermediate gaze targets."""
    def __init__(self, project):
        frame = project/"src/scene.json"
        self.room = (json.loads(frame.read_bytes())["room"] if frame.is_file()
                     else dict(A=[1,0],N=[0,1],C=[0,0]))
        self.grid_path = project/"tools/out/clearance.npz"
        self.clear = None

    def bearing(self, yaw):
        direction = [math.cos(yaw), math.sin(yaw)]
        return math.atan2(np.dot(direction,self.room["N"]),np.dot(direction,self.room["A"]))

    def sight(self, stand, heading):
        if self.clear is None:
            if not self.grid_path.is_file():
                return 5.
            with np.load(self.grid_path) as grid:
                self.clear = grid["clear"]
                self.origin = np.array([grid["X0"],grid["Z0"]])
                self.res = float(grid["RES"])
        distances = np.linspace(0,5,1+math.ceil(5/min(.1,self.res/2)))
        uv = np.array([stand["u"],stand["v"]])+distances[:,None]*[math.cos(heading),math.sin(heading)]
        world = uv @ np.array([self.room["A"],self.room["N"]])+self.room["C"]
        x,z = np.floor((world-self.origin)/self.res).astype(int).T
        h,w = self.clear.shape
        blocked = (x<0)|(x>=w)|(z<0)|(z>=h)|(self.clear[z.clip(0,h-1),x.clip(0,w-1)] < .1)
        hits = np.flatnonzero(blocked)
        return max(.01,distances[max(0,hits[0]-1)]) if hits.size else 5.

    def helper(self, subjects, stand, facing, angle, height):
        heading = facing+angle/2
        distance = self.sight(stand,heading)
        # Spend time on the longer pan only to gain a clearer view in a tight space.
        if distance < 2.5 and 180-math.degrees(abs(angle))/2 <= 120:
            other = self.sight(stand,heading+math.pi)
            if other >= distance+.5:
                heading += math.pi
                distance = other
                angle = math.tau-abs(angle)
        name = f"turn {1+sum(key.startswith('turn ') for key in subjects)}"
        subjects[name] = dict(u=stand["u"]+distance*math.cos(heading),
                              v=stand["v"]+distance*math.sin(heading),y=height)
        duration = max(.8,1.875*math.degrees(abs(angle))/2/27)
        return name,duration


def _departure_helpers(path, looks, subjects, changes, space):
    """Split a reversal around the signed bisector of gaze and core's 1.6 m path lookahead."""
    indices = [i for i,p in enumerate(path) if "dwell" in p]
    for j in reversed(range(1,len(looks))):
        departure = looks[j]
        anchor,stop = departure["a"]
        if anchor != "dep":
            continue
        index = indices[stop]
        stand = path[index]
        if index+1 >= len(path) or "place" in path[index+1]:
            continue
        u,v = stand["u"],stand["v"]
        left = 1.6
        x,z = u,v
        for point in path[index+1:]:
            if "place" in point:
                break
            dx,dz = point["u"]-x,point["v"]-z
            length = math.hypot(dx,dz)
            if length > left:
                x,z = x+dx*left/length,z+dz*left/length
                break
            x,z = point["u"],point["v"]
            left -= length
            if "dwell" in point:
                break
        name = looks[j-1]["target"]
        subject = subjects[name]
        facing = math.atan2(subject["v"]-v,subject["u"]-u)
        angle = math.remainder(math.atan2(z-v,x-u)-facing,2*math.pi)
        if abs(angle) <= math.radians(120):
            continue
        key,duration = space.helper(subjects,stand,facing,angle,1.65)
        lead = duration+.75
        stand["dwell"] += lead
        # The helper moves behind the lens as the walker sets off. Budget for the
        # additional yaw while core blends that moving bearing into the path heading.
        departure["dur"] = duration*1.15
        looks.insert(j,dict(a=["dep",stop],o=-lead,target=key,dur=duration))
        changes.append(f"Lengthened the pause at {name} by {lead:.1f} s to turn halfway toward the next leg.")


def _split_arrivals(timeline,looks,leans,subjects,pauses,minimum,space,changes):
    changed = False
    for j in reversed(range(1,len(looks))):
        cue = looks[j]
        measured = timeline["looks"][j]
        if (cue["a"][0] != "arr" or measured["angDeg"] <= 120 or
                cue["target"].startswith("turn ") or looks[j-1]["target"].startswith("turn ")):
            continue
        # At the arrival instant the exported camera still faces the previous look.
        frame = timeline["perFrame"][min(len(timeline["perFrame"])-1,round(measured["t"]*timeline["fps"]))]
        i = cue["a"][1]
        stand = pauses[i]
        facing = space.bearing(frame["yaw"])
        subject = subjects[cue["target"]]
        toward = math.atan2(subject["v"]-stand["v"],subject["u"]-stand["u"])
        name,duration = space.helper(subjects,stand,facing,math.remainder(toward-facing,math.tau),frame["base"]+1.65)
        offset = cue["o"]
        lead = duration+1
        for k in [*looks[j:],*leans]:
            if k["a"] == cue["a"] and k["o"] >= offset:
                k["o"] += lead
        looks.insert(j,dict(a=cue["a"],o=offset,target=name,dur=duration))
        cue["dur"] = max(cue["dur"],duration)
        minimum[i] += lead
        stand["dwell"] += lead
        changes.append(f"Lengthened the pause at {cue['target']} for a two-part arrival turn.")
        changed = True
    return changed


def _settle(timeline, looks, leans, subjects, pauses, minimum, changes):
    """Reserve time for each exported arrival, including successive looks at one waypoint."""
    changed = False
    for j,(cue,measured) in enumerate(zip(looks,timeline["looks"])):
        anchor,i = cue["a"]
        if anchor == "dep":
            if cue["o"] < 0:
                extra = measured["dur"]+.75+cue["o"]
                if extra > .01:
                    cue["o"] -= extra
                    minimum[i] += extra
                    pauses[i]["dwell"] += extra
                    changed = True
                frames = timeline.get("perFrame", [])
                if frames:
                    frame = frames[min(len(frames)-1,round(measured["t"]*timeline["fps"]))]
                    height = frame["base"]+1.65
                    helper = subjects[cue["target"]]
                    if abs(helper["y"]-height) > .01:
                        helper["y"] = height
                        changed = True
            continue
        following = next((k for k in looks[j+1:] if k["a"][1] == i),None)
        extended = False
        end = cue["o"]+measured["dur"]+1
        if following and following["a"][0] == "arr":
            extra = end-following["o"]
            if extra > .01:
                boundary = following["o"]
                for k in [*looks[j+1:],*leans]:
                    if k["a"] == ["arr",i] and k["o"] >= boundary:
                        k["o"] += extra
                minimum[i] += extra
                pauses[i]["dwell"] += extra
                extended = True
        else:
            needed = end - (following["o"] if following else 0)
            if needed > minimum[i]+.01:
                minimum[i] = needed
                if pauses[i]["dwell"] < needed:
                    pauses[i]["dwell"] = needed
                    extended = True
        if extended:
            changed = True
            note = f"Reserved time at {cue['target']} for the arrival look to settle."
            if note not in changes:
                changes.append(note)
    return changed


def _route_distance(path, portals):
    """Measure each portion in its own room, starting at the landing after a transfer."""
    distance = 0.
    for a,b in zip(path,path[1:]):
        if a.get("place") == b.get("place"):
            distance += math.hypot(b["u"]-a["u"],b["v"]-a["v"])
        elif portals and "landing" in portals:
            distance += math.dist(portals["landing"],(b["u"],b["v"]))
        else:
            # Earlier ring records put their first exit waypoint 30 cm beyond the disc.
            distance += .30
    return distance


def _too_long(plan, scene, timeline, path, looks, speed, minimum, portals=None):
    stops = timeline["stops"]
    names = [plan["start"]]*len(stops)
    names[-1] = plan["end"]
    for cue in looks:
        if cue["a"][0] == "arr":
            names[cue["a"][1]] = cue["target"]
    names[0] = plan["start"]
    times = []
    truncated = stops[-1].get("dep") is None
    for a,b in zip(stops,stops[1:]):
        if b.get("arr") is not None and a.get("dep") is not None:
            times.append(b["arr"]-a["dep"])
        else:
            # Core stops simulating at 180 s. Estimate only legs missing from its clock.
            leg = path[a["wp"]:b["wp"]+1]
            dist = _route_distance(leg,portals)
            times.append(dist/speed+1.5)
    longest = max(range(len(times)),key=times.__getitem__)
    landing = path[stops[longest+1]["wp"]].get("place")
    far = f"the landing in {landing}" if landing is not None else names[longest+1]
    needed = math.ceil(sum(times)+sum(minimum)-1e-8)
    qualifier = "Estimated minimum" if truncated else "Minimum"
    duration = timeline["durationS"]
    clock = (f"The export reached its {duration:.1f} s limit at {speed:g} m/s before the route finished."
             if truncated else f"This route measures {duration:.1f} s at {speed:g} m/s.")
    approx = "about " if stops[longest+1].get("arr") is None else ""
    message = (f"{clock} Longest leg: {names[longest]} to {far}, {approx}{times[longest]:.1f} s. "
               f"{qualifier} length_s {needed}.")
    if landing is None:
        by_id = {s["id"]:s for s in scene["candidates"]}
        point = by_id.get(far,path[stops[longest+1]["wp"]])
        nearby = sorted((s for s in scene["candidates"] if s["id"] != far),
                        key=lambda s: math.hypot(s["u"]-point["u"],s["v"]-point["v"]))[:2]
        message += f" Nearest surveyed subjects to {far}: " + ", ".join(s["id"] for s in nearby)+"."
    if needed > 120:
        message += " Choose closer stops to fit the 120 s limit."
    return TooLong(message)


def _fit(project,plan,scene,effects,portals,plan_file,target,approach):
    portals = deepcopy(portals)
    path,looks,leans,subjects = _itinerary(project,plan,scene,portals,approach)
    changes = []
    if not approach and plan["start"] not in ("centre",plan["stops"][0]["subject"]):
        # The opening subject is an optional extra view. On a tight schedule keep
        # the chosen start position and face the first leg, preserving every featured stop.
        looks[0]["target"] = "path"
        if looks[1]["a"] == ["dep",0]:
            del looks[1]
        changes.append(f"Opened at {plan['start']} facing the first leg to fit the requested stops.")
    space = _TurnSpace(project)
    _departure_helpers(path,looks,subjects,changes,space)
    pauses = [p for p in path if "dwell" in p]
    morph = portals and portals.get("morph")
    sweep_extension = None
    distance = _route_distance(path,portals)
    if portals:
        arrival = next(look for look in reversed(looks) if look["a"][0] == "arr")
    if morph:
        # The last subject arrival is the doorway. It can share a waypoint with an earlier stop.
        hold = pauses[arrival["a"][1]]
        minimum_hold = arrival["o"] + 2
        if hold["dwell"] < minimum_hold:
            pause = hold["dwell"] - arrival["o"]
            hold["dwell"] = minimum_hold
            sweep_extension = f"Doorway pause lengthened from {pause:g} s to 2.00 s for the sweep."
        effects = [e for e in effects if not (e["kind"] == "morph" and e["via"] == morph["via"])]
    dwell = sum(p["dwell"] for p in pauses)
    minimum = [p["dwell"] for p in pauses]
    # The closing hold includes a spare 1.6 s for the recording button. A tight
    # film can use that time after preserving the requested pause and settled view.
    if not portals:
        final_subject = looks[-1]["a"][0] == "arr" and looks[-1]["a"][1] == len(pauses)-1
        minimum[-1] = max(.8,minimum[-1]-1.6) if final_subject else .8
    overhead = (len(pauses)-1)*1.5
    speed = round(float(np.clip(distance/max(.01,target-dwell-overhead),.35,.8)),3)
    template = (Path(config.load()["repo"])/"core/src/blocking.ts").read_text(encoding="utf-8")
    blocking = project/"src/blocking.ts"
    timeline = project/"tools/out/timeline.json"
    backed = {p:p.read_bytes() if p.exists() else None for p in
              [blocking,timeline,project/"tools/subjects.json",project/"tools/out/places.json"]}
    try:
        for attempt in range(24):
            if attempt == 16:
                # Finish at the fastest cruise with the measured minimum holds. From
                # here only dwell changes, so speed quantization cannot restart a cycle.
                speed = .8
                for p,floor in zip(pauses,minimum):
                    p["dwell"] = floor
            cues = effects
            if portals and not morph:
                key, = portals["keys"]
                key["ignite"] = dict(a=arrival["a"],o=arrival["o"])
                key["close"]["a"] = ["dep",arrival["a"][1]+1]
            if morph:
                at = dict(a=arrival["a"], o=arrival["o"])
                dur = min(4, hold["dwell"] - at["o"])
                cues = [*effects, dict(morph, at=at, dur=dur)]
            blocking.write_text(_blocking(template,path,looks,leans,subjects,speed,cues,portals),encoding="utf-8")
            r = proc.run(proc.node_cmd("scripts/export-timeline.mts"),project,120)
            if r.code:
                raise ValueError(f"Timeline export failed: {r.out[-500:]}")
            measured = json.loads(timeline.read_text(encoding="utf-8"))
            seconds = measured["durationS"]
            if any(s.get("dep") is None for s in measured["stops"]):
                if speed < .8:
                    speed = .8
                    continue
                raise _too_long(plan,scene,measured,path,looks,speed,minimum,portals)
            if _split_arrivals(measured,looks,leans,subjects,pauses,minimum,space,changes):
                continue
            if _settle(measured,looks,leans,subjects,pauses,minimum,changes):
                continue
            error = target-seconds
            if abs(error) < max(.15,target*.035):
                break
            slack = sum(p["dwell"]-floor for p,floor in zip(pauses,minimum))
            if error < 0 and slack > .01:
                fraction = min(1,-error/slack)
                for p,floor in zip(pauses,minimum):
                    p["dwell"] -= fraction*(p["dwell"]-floor)
                continue
            moving = max(.1,seconds-sum(p["dwell"] for p in pauses))
            updated_speed = round(float(np.clip(speed*moving/max(.1,moving+error),.35,.8)),3)
            if attempt < 16 and updated_speed != speed and (error < 0 or abs(updated_speed-speed)>.015):
                speed=updated_speed
                continue
            if error < 0:
                if speed < .8:
                    speed = .8
                    continue
                raise _too_long(plan,scene,measured,path,looks,speed,minimum,portals)
            for p in pauses:
                p["dwell"] += error/len(pauses)
            note = "Adjusted the pauses to meet the requested length within walking speed limits."
            if note not in changes:
                changes.append(note)
        else:
            raise _too_long(plan,scene,measured,path,looks,speed,minimum,portals)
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

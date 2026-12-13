import json
from pathlib import Path
import re
from pydantic import StrictBool, StrictFloat
from . import config, survey, walk_backup, workspace
from . import proc
from .app import server, tool
from .result import check, result


def survey_and_stills(project, ceiling_height_m, longest_wall_m, up_axis="", size=None, upside_down=None):
    data = survey.run(project,ceiling_height_m,longest_wall_m,up_axis=up_axis,size=size,upside_down=upside_down)
    survey.render_stills(project)
    ids = [f"{c['id']} {c['colour']} {c['kind']} {c['width_m']:.1f} m" for c in data["candidates"]]
    room = data["room"]
    return dict(summary=f"Measured a {room['length_m']} by {room['width_m']} m room with {len(ids)} candidates.",
                checks=data["checks"], next='Call look for plan and each candidate, then name_subjects and ask what matters. If the views are sideways or the room size is absurd, call survey_scan again with up_axis x, y or z. Use upside_down true for an inverted capture or false if the survey flipped an upright capture.',
                candidates=ids)


@tool("walk", engine=True, scans=True)
def survey_scan(ceiling_height_m: StrictFloat | None = None, longest_wall_m: StrictFloat | None = None,
                up_axis: str = "", size: str | None = None, upside_down: StrictBool | None = None) -> str:
    """Measure the room and render numbered candidate views in a background job.
    Supply one positive ceiling_height_m or longest_wall_m, or size 'as captured' for scans in metres.
    The default size is 'assume 2.6 m ceiling'. Leave up_axis empty to detect it, or choose x, y or z.
    Omit upside_down for automatic orientation, use true to flip the capture axis or false to keep it upright."""
    from .background import start_action
    project = workspace.current()
    need = workspace.require(project,"project")
    if need:
        return result(False,"Open a project to survey its scan.",need)
    size, up_axis = survey.validate_size(ceiling_height_m, longest_wall_m, size, up_axis)
    return start_action("survey_scan",project,survey_and_stills,ceiling_height_m=ceiling_height_m,
                        longest_wall_m=longest_wall_m, up_axis=up_axis, size=size, upside_down=upside_down)


@tool("walk")
def name_subjects(names: dict[str,str]) -> str:
    """Record the subject names you see in the numbered survey images."""
    project = workspace.current()
    need = workspace.require(project,"survey")
    if need:
        return result(False,"A survey is required.",need)
    f = project/"perplexity_survey.json"
    data = json.loads(f.read_text(encoding="utf-8"))
    candidates = {c["id"]:c for c in data["candidates"]}
    bad = set(names)-set(candidates)
    if bad or any(not n.strip() or len(n)>100 for n in names.values()):
        return result(False,"Use a short nonempty name and a known candidate ID.",
                      "Call name_subjects with IDs " + ", ".join(candidates) + ".")
    for key, name in names.items():
        candidates[key]["name"] = name.strip()
    config.write_json(f,data)
    return result(True,f"Named {len(names)} subjects.","Discuss the important subjects and call submit_walk_plan.")


def write_plan(project, plan, note=None):
    from . import walkplan
    measures = walkplan.write(project,plan)
    if note:
        measures["adjustments"] = [note,*measures.get("adjustments",[])]
    workspace.set_state(project,walk_plan=True,walk_checks=False,preview=False,master=False,fx_checks=False)
    return dict(summary=f"Wrote a {measures['length_s']:.1f} second walk.",next="Call check_walk.",**measures)


@tool("walk", engine=True, scans=True)
def submit_walk_plan(plan: dict) -> str:
    """Choose the film's promise, start, end, two to six subject stops and their pauses.
    The opening counts as a stop: to open on a subject, list it as the first stop.
    Example: {"promise": "Show the hall, then the mural.", "viewer": "first-time visitor", "length_s": 20,
    "start": "centre", "end": "c9", "stops": [{"subject": "c2", "pause_s": 3.5, "lean": true},
    {"subject": "c9", "pause_s": 4, "lean": false, "standoff_m": 4}]}"""
    from . import walkplan
    from .background import start_action
    p = workspace.current()
    need = workspace.require(p,"survey")
    if need:
        return result(False,"A measured survey is required.",need)
    data = json.loads((p/"perplexity_survey.json").read_text(encoding="utf-8"))
    plan,note = walkplan.normalize(plan,data)
    issues = walkplan.validate(plan,data)
    if issues:
        return result(False," ".join(issues),"Correct the plan and call submit_walk_plan.")
    return start_action("submit_walk_plan",p,write_plan,plan=plan,note=note)


REPAIR_TRIES = 20


def _nearby(plan):
    """Plans close to the submitted one, nearest first. Each keeps the submitted pauses and leans.
    Ending on the last subject comes first because a separate end position adds a leg that doubles back."""
    import itertools
    stops = [{k:v for k,v in stop.items() if k != "standoff_m"} for stop in plan["stops"]]
    seen = [json.dumps(plan,sort_keys=True)]
    def offer(chosen, extra):
        length = min(120,plan["length_s"]+extra)
        for order in itertools.permutations(chosen):
            if sum(stop["pause_s"] for stop in order) > length/2:
                continue
            variant = dict(plan,stops=list(order),end=order[-1]["subject"],length_s=length)
            key = json.dumps(variant,sort_keys=True)
            if key not in seen:
                seen.append(key)
                yield variant
    yield from offer(stops,0)
    # A stop on the subject the walk starts at is the likeliest one to spare: the film opens there anyway.
    opening = [i for i,stop in enumerate(stops) if stop["subject"] == plan["start"]] if len(stops) > 2 else []
    for left_out in opening:
        rest = stops[:left_out]+stops[left_out+1:]
        yield from offer(rest,0)
        yield from offer(rest,15)
    yield from offer(stops,15)
    if len(stops) > 2:
        # One stop fewer, leaving out the later stops first.
        for left_out in reversed(range(len(stops))):
            if left_out not in opening:
                yield from offer(stops[:left_out]+stops[left_out+1:],0)
    yield from offer(stops,30)


def _describe(plan):
    stops = ", then ".join(stop["subject"] for stop in plan["stops"])
    return f"start {plan['start']}, stops {stops}, end {plan['end']}, length_s {plan['length_s']:g}"


def _changes(before, after):
    said = []
    if any("standoff_m" in stop for stop in before["stops"]):
        said.append("the standing distances are the surveyed ones")
    kept = [s["subject"] for s in before["stops"] if s["subject"] in {x["subject"] for x in after["stops"]}]
    if kept != [s["subject"] for s in after["stops"]]:
        said.append("the stops are in a different order")
    dropped = {s["subject"] for s in before["stops"]} - {s["subject"] for s in after["stops"]}
    if dropped:
        said.append(f"the stop at {', '.join(sorted(dropped))} is left out")
    if before["end"] != after["end"]:
        said.append(f"the walk ends at {after['end']}")
    if before["length_s"] != after["length_s"]:
        said.append(f"the film is {after['length_s']:g} s long")
    return "; ".join(said)


def _repair(project, failed):
    """Try nearby plans in place of one that failed and keep the first that passes every check.
    Whether a route lurches depends on where its legs double back, which only measuring shows. A small
    model guessing at stop orders spends its step budget on that, so the measuring is done here."""
    from . import checks, walkplan
    record = json.loads((project/"perplexity_plan.json").read_text(encoding="utf-8"))
    if record.get("portals") or record.get("effects"):
        return None
    original = record["plan"]
    for tried,variant in enumerate(_nearby(original)):
        if tried >= REPAIR_TRIES:
            break
        try:
            walkplan.write(project,variant)
        except ValueError:
            continue
        rows = checks.run(project,"walk")
        if not any(c["status"]=="FAIL" for c in rows):
            return variant,rows,_changes(original,variant)
    walkplan.write(project,original)
    return None


def measure_walk(project):
    from . import checks
    try:
        rows = checks.run(project,"walk")
        if _passed(rows):
            walk_backup.save(project)
            return dict(ok=True, summary="Walk checks passed.", checks=rows, next="Call render_preview.")
        names = ", ".join(c["name"] for c in rows if c["status"]=="FAIL")
        repaired = _repair(project,rows)
        if repaired:
            plan,rows,changes = repaired
            walk_backup.save(project)
            return dict(ok=True,plan=plan,checks=rows,
                        summary=f"The submitted plan failed {names}. A nearby plan passes every check and is now "
                                f"the written plan: {_describe(plan)}. Changed: {changes}.",
                        next="Tell the user what changed, then call render_preview. Do not submit the plan again.")
        summary = "The walk needs a correction. Nearby stop orders and lengths were tried and none passed."
        after = "Choose two subjects on the walls, or apply the first fix, and call submit_walk_plan."
    except Exception as exc:
        rows = []
        summary = f"Walk checks could not finish. {exc}"
        after = "Correct the problem and call check_walk again."
    workspace.set_state(project, walk_checks=False)
    if (project / walk_backup.ARCHIVE).is_file():
        after = "Call restore_walk_plan to go back to the last passing walk. " + after
    return dict(ok=False, summary=summary, checks=rows, next=after)


@tool("walk", engine=True, scans=True)
def check_walk() -> str:
    """Measure focus, clearance, speed, height, aim, budget and TypeScript compilation."""
    from .background import start_action
    project = workspace.current()
    need = workspace.require(project,"walk_plan")
    if need:
        return result(False,"A walk plan is required.",need)
    return start_action("check_walk",project,measure_walk)


@tool("walk")
def restore_walk_plan() -> str:
    """Restore the plan, camera files and check state of the last walk that passed check_walk."""
    project = workspace.current()
    if not project:
        return result(False, "There is no open project.", "Call open_project.")
    if not (project / walk_backup.ARCHIVE).is_file():
        return result(False, "There is no saved passing walk.", "Call check_walk on a submitted plan.")
    walk_backup.restore(project)
    return result(True, "Restored the last walk that passed its checks.", "Call walk_summary.")


def _command(project, video, preview):
    engine = workspace.state(project)["engine"]
    if engine == "remotion":
        cmd = [config.load()["npx"],"remotion","render","Preview" if preview else "Walkthrough",str(video),
               "--codec=h264",f"--crf={20 if preview else 12}"]
        if not preview:
            cmd += ["--props=tools/props_noaudio.json","--image-format=png"]
        return cmd
    script = {"hyperframes":"hf_render","playcanvas":"pc_render"}[engine]
    return proc.python_cmd(f"tools/{script}.py","--out",video,"--res","preview" if preview else "1080p",
                           "--mode","meter" if preview else "final","--crf",20 if preview else 12)


def _execute(project,cmd):
    run = proc.run(cmd,project,7200)
    if run.code:
        raise ValueError(f"{Path(str(cmd[0])).name} failed: {run.out[-700:]}")
    return run.out


def video_checks(project,video,max_mib=None,expected_frames=None):
    cmd = proc.python_cmd(Path(config.load()["repo"])/"tools/vidqa.py",video,"--no-audio-ok")
    if max_mib:
        cmd += ["--max-mib",str(max_mib)]
    if expected_frames:
        cmd += ["--frames",str(expected_frames)]
    run = proc.run(cmd,project,900)
    rows = []
    tags = {"color":"[colorspace]","format":"[review-1080]","audio":"[audio-length]","dupes":"[dupes]"}
    for status,kind,value in re.findall(r"^(PASS|WARN|FAIL)\s+(\w+)\s+(.+)$",run.out,re.M):
        rows.append(check(kind,status,value.strip()[:125],tag=tags.get(kind,"[versions]"),
                          fix="Inspect the failed measurement and render a new version." if status=="FAIL" else None))
    if not rows or run.code and not any(c["status"]=="FAIL" for c in rows):
        rows.append(check("vidqa","FAIL",run.out[-200:],tag="[versions]",fix="Check the video path and rerun check_video."))
    return rows


def _passed(rows):
    return all(c["status"]!="FAIL" for c in rows)


def _latest(project):
    prefix = re.escape(project.name) + r"_master_v(\d+)\.mp4$"
    outputs = [(int(m[1]),file) for file in (project/"out").glob("*_master_v*.mp4")
               if (m:=re.fullmatch(prefix,file.name))]
    return max(outputs,default=(0,None))


def build_preview(project):
    video = project/"tools/out/pv.mp4"
    sheet = project/"tools/out/pv_sheet.png"
    _execute(project,_command(project,video,True))
    _execute(project,proc.python_cmd("tools/vsheet.py",video,sheet,"1.0","0"))
    frames = json.loads((project/"tools/out/timeline.json").read_text(encoding="utf-8"))["frames"]
    rows = video_checks(project,video,expected_frames=frames)
    ok = _passed(rows)
    workspace.set_state(project,preview=ok,preview_path=str(video))
    return dict(ok=ok,summary="Rendered the internal preview and contact sheet.",checks=rows,
                next="Call look with sheet." if ok else "Correct the first failed check and call render_preview.",
                video=str(video),sheet=str(sheet))


@tool("walk", engine=True, scans=True)
def render_preview() -> str:
    """Render the internal 640-wide route check, a contact sheet and its video measurements."""
    from .background import start_action
    p = workspace.current()
    need = workspace.require(p,"walk_checks")
    if need:
        return result(False,"Complete the camera checks before previewing.",need)
    return start_action("render_preview",p,build_preview)


def build_master(project):
    version = _latest(project)[0]+1
    master = project/"out"/f"{project.name}_master_v{version}.mp4"
    share = project/"out"/f"{project.name}_share_v{version}.mp4"
    _execute(project,_command(project,master,False))
    frames = json.loads((project/"tools/out/timeline.json").read_text(encoding="utf-8"))["frames"]
    rows = video_checks(project,master,expected_frames=frames)
    if workspace.state(project).get("effects"):
        pop = proc.run(proc.python_cmd("tools/popcheck.py",master),project,900)
        rows.append(check("pops","PASS" if pop.code==0 else "FAIL",pop.out.strip()[-180:],tag="[glow-key]",
                          fix="Inspect the reported frame and resubmit the effect sheet." if pop.code else None))
    if _passed(rows):
        _execute(project,proc.python_cmd("tools/share.py",master,share))
        share_checks = video_checks(project,share,max_mib=30,expected_frames=frames)
        rows.append(check("share","PASS" if _passed(share_checks) else "FAIL",round(share.stat().st_size/2**20,2),
                          "30 MiB","[send-cap]",None if _passed(share_checks) else "Inspect the share copy with check_video."))
        rows.extend(c for c in share_checks if c["status"]=="FAIL")
    ok = _passed(rows)
    if ok:
        workspace.set_state(project,master=True,master_path=str(master),share_path=str(share))
    summary_tool = "fx_summary" if server.menu().get("entry") == "place-shifter" else "walk_summary"
    return dict(ok=ok,summary=f"Measured master version {version}.",checks=rows,master=str(master),
                next=f"Call {summary_tool}." if ok else "Inspect the failed measurement with check_video.")


@tool("walk", engine=True, scans=True)
def render_master() -> str:
    """Render and check a new 1080p master and share copy; preserve prior versions."""
    from .background import start_action
    p = workspace.current()
    if p and workspace.state(p).get("effects"):
        state = workspace.state(p)
        if not state.get("fx_checks") or not state.get("fx_stills"):
            return result(False,"Check the effects and their stills before rendering.",
                          "Call check_effects." if not state.get("fx_checks") else "Call render_effect_stills.")
    else:
        need = workspace.require(p,"preview")
        if need:
            return result(False,"Review the preview before the master.",need)
    return start_action("render_master",p,build_master)


def inspect_video(project,path):
    rows = video_checks(project,Path(path))
    return dict(ok=_passed(rows),summary="Measured the video.",checks=rows,next="Call walk_summary.")


@tool("walk")
def check_video(path: str = "") -> str:
    """Check a supplied video or the newest versioned master for readability, color, audio and repeated frames."""
    from .background import start_action
    p = workspace.current()
    if not p:
        return result(False,"Open a walkthrough project first.","Call open_project.")
    video = p/Path(path) if path else _latest(p)[1]
    if not video or not video.is_file():
        return result(False,"There is no video at that path.","Call check_video with an existing file or render_master.")
    return start_action("check_video",p,inspect_video,path=str(video))


@tool("walk")
def walk_summary() -> str:
    """Describe the film, its stop order, check state and the files available to watch."""
    p = workspace.current()
    if not p:
        return result(False,"There is no open project.","Call open_project.")
    state = workspace.state(p)
    plan = workspace.current_plan(p)
    subjects = {}
    if (p/"perplexity_survey.json").is_file():
        subjects = {c["id"]:c["name"] or c["id"] for c in json.loads((p/"perplexity_survey.json").read_text(encoding="utf-8"))["candidates"]}
    stops = [subjects.get(s["subject"],s["subject"]) for s in plan.get("stops",[])]
    return result(True,plan.get("promise","The project is open."),"Review the files or call submit_walk_plan for another version.",
                  required={"plan": plan},viewer=plan.get("viewer"),stops=stops,walk_checks=bool(state.get("walk_checks")),
                  master=state.get("master_path") if state.get("master") else None,
                  share=state.get("share_path") if state.get("master") else None,
                  preview=state.get("preview_path") if state.get("preview") else None)

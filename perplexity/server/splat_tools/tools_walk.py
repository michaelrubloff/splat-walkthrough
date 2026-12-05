import json
from . import config, survey, workspace
from .app import tool
from .result import result


def survey_and_stills(project, ceiling_height_m, longest_wall_m):
    data = survey.run(project,ceiling_height_m,longest_wall_m)
    survey.render_stills(project)
    ids = [f"{c['id']} {c['colour']} {c['kind']} {c['width_m']:.1f} m" for c in data["candidates"]]
    room = data["room"]
    return dict(summary=f"Measured a {room['length_m']} by {room['width_m']} m room with {len(ids)} candidates.",
                checks=data["checks"], next='Call look for plan and each candidate, then name_subjects and ask what matters.',
                candidates=ids)


@tool("walk")
def survey_scan(ceiling_height_m: float = 0, longest_wall_m: float = 0) -> str:
    """Measure the room and render numbered candidate views in a background job."""
    from .background import start_action
    project = workspace.current()
    need = workspace.require(project,"project")
    if need:
        return result(False,"Open a project to survey its scan.",need)
    return start_action("survey_scan",project,survey_and_stills,ceiling_height_m=ceiling_height_m,
                        longest_wall_m=longest_wall_m)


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


def write_plan(project, plan):
    from . import walkplan
    measures = walkplan.write(project,plan)
    workspace.set_state(project,walk_plan=True,walk_checks=False,preview=False,master=False,fx_checks=False)
    return dict(summary=f"Wrote a {measures['length_s']:.1f} second walk.",next="Call check_walk.",**measures)


@tool("walk")
def submit_walk_plan(plan: dict) -> str:
    """Choose the film's promise, start, end, two to six subject stops and their pauses."""
    from . import walkplan
    from .background import start_action
    p = workspace.current()
    need = workspace.require(p,"survey")
    if need:
        return result(False,"A measured survey is required.",need)
    data = json.loads((p/"perplexity_survey.json").read_text(encoding="utf-8"))
    issues = walkplan.validate(plan,data)
    if issues:
        return result(False," ".join(issues),"Correct the plan and call submit_walk_plan.")
    return start_action("submit_walk_plan",p,write_plan,plan=plan)


def measure_walk(project):
    from . import checks
    rows = checks.run(project,"walk")
    ok = not any(c["status"]=="FAIL" for c in rows)
    workspace.set_state(project,walk_checks=ok)
    return dict(ok=ok,summary="Walk checks passed." if ok else "The walk needs a correction.",checks=rows,
                next="Call render_preview." if ok else "Apply the first fix and call submit_walk_plan.")


@tool("walk")
def check_walk() -> str:
    """Measure focus, clearance, speed, height, aim, budget and TypeScript compilation."""
    from .background import start_action
    project = workspace.current()
    need = workspace.require(project,"walk_plan")
    if need:
        return result(False,"A walk plan is required.",need)
    return start_action("check_walk",project,measure_walk)

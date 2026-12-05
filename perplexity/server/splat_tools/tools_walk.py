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

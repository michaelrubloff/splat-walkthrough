"""Set the walking surface at each footfall and the room's measured decay controls."""
import ast
import json
import math
from . import config, script


class Invalid(ValueError):
    pass


# Low/mid/tick decay (s), mid/tick gain and contact low-pass (Hz) used by audio.py.
CONTACT = {"wood": (.044, .024, .006, 1.1, .32, 4200), "tile": (.030, .014, .007, .9, 2.2, 11000),
           "asphalt": (.050, .028, .006, .9, .10, 3000)}
# Low and high RT60, length, early-reflection low-pass, high gain, wet return (dB).
ROOM = {"small-soft": (.30, .18, .65, 2300, .30, -19), "small-hard": (.55, .45, 1.1, 4200, .65, -14),
        "large-hard": (1.15, .95, 2.25, 4800, .75, -12), "hall": (1.5, 1.52, 3, 6000, .85, -11),
        "outdoor": (.08, .04, .2, 1600, .10, -100)}


def _surface_db(source):
    try:
        return {**CONTACT, **ast.literal_eval(script.assignment(source, "SURF").value)}
    except (ValueError, TypeError) as exc:
        raise Invalid("The project needs a literal SURF table in tools/audio.py.") from exc


def _schedule(sheet, choices, length):
    if not isinstance(sheet, dict) or sheet.get("room") not in ROOM:
        raise Invalid("Choose a room from " + ", ".join(ROOM) + ".")
    rows = sheet.get("surfaces")
    if not isinstance(rows, list) or not rows:
        raise Invalid("Supply a surface at 0 seconds, then one at each material change.")
    last = -1
    schedule = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("surface"), str) or row["surface"] not in choices:
            raise Invalid("Choose a surface from " + ", ".join(sorted(choices)) + ".")
        t = row.get("from_s")
        if type(t) not in (float, int) or not math.isfinite(t) or t <= last or t >= length or (not schedule and t != 0):
            raise Invalid(f"Start at 0 s and place subsequent surface changes in order before {length:g} s.")
        last = t
        schedule.append((t, row["surface"]))
    return schedule


def _place_audio(source, schedule, surfaces, hall, wet_db, outdoor):
    """Configure the multi-place engine's contact responses and step selector."""
    defaults = dict(lvl=0, hgain=.9, heel=(.007, .012), knock=(.0008, .0014),
                    kgain=(.8, 1.2), glo=.8, mid=(450, 1800), grit=0)
    extra = {}
    for _, name in schedule:
        lo, mid, tick, mid_gain, tick_gain, top = surfaces[name]
        extra[name] = dict(defaults, lo60=lo, mid60=mid, tick60=tick,
                           gmid=mid_gain, gtick=tick_gain, top=top)
    # Retain the multi-place engine's existing tuned materials where it knows them.
    ac = None if outdoor else {"ir": hall, "top": hall["burst_lp"], "return_db": wet_db}
    snippet = (f"SOUND_STAGE_SURFACES = {list(reversed(schedule))!r}\n"
               f"for material, profile in {extra!r}.items():\n"
               "    SURF.setdefault(material, profile)\n"
               "for place in PLACES.values():\n"
               "    place['surface'] = lambda step: next(s for t, s in SOUND_STAGE_SURFACES if step['t'] >= t)\n"
               f"    place['acoustic'] = {ac!r}\n")
    nodes = ast.parse(source).body
    if not (isinstance(nodes[-1], ast.Expr) and isinstance(nodes[-1].value, ast.Call)
            and ast.unparse(nodes[-1].value.func) == "render"):
        raise Invalid("The project's multi-place tool has no final render call.")
    insertion = nodes[-1].lineno - 1
    lines = source.splitlines(keepends=True)
    previous = next((i for i, line in enumerate(lines) if line.startswith("SOUND_STAGE_SURFACES = ")), insertion)
    lines[previous:insertion] = [snippet]
    out = "".join(lines)
    compile(out, "audio_places.py", "exec")
    return out


def write(project, sheet):
    source_path = project / "tools/audio.py"
    source = source_path.read_text(encoding="utf-8")
    surfaces = _surface_db(source)
    schedule = _schedule(sheet, surfaces, script.duration(script.timeline(project)))
    room = sheet["room"]
    lo, hi, length, lp, high_gain, wet_db = ROOM[room]
    early = [] if room == "outdoor" else [(0.009, .32), (.018, .19), (.034, .14)]
    hall = dict(rt_lo=lo, rt_hi=hi, length=length, burst_lp=lp, hi_gain=high_gain, early=early)
    scene = project / "src/scene.json"
    multi = scene.is_file() and json.loads(scene.read_text(encoding="utf-8")).get("places")
    if multi:
        places_path = project / "tools/audio_places.py"
        places = _place_audio(places_path.read_text(encoding="utf-8"), schedule, surfaces, hall, wet_db,
                              room == "outdoor")
    for name, value in (("SURF", surfaces), ("HALL", hall), ("WET_DB", wet_db)):
        source = script.replace_statement(source, script.assignment(source, name), f"{name} = {value!r}")
    loop = next((n for n in ast.parse(source).body if isinstance(n, ast.For) and ast.unparse(n.iter) in ("tl['steps']", "steps")), None)
    select = next((n for n in getattr(loop, "body", []) if isinstance(n, ast.Assign) and
                   any(isinstance(t, ast.Name) and t.id == "s" for t in n.targets)), None)
    if select is None:
        raise Invalid("The audio tool has no per-step surface selector.")
    source = script.replace_statement(source, select,
        f"s = next(surface for start, surface in {list(reversed(schedule))!r} if st['t'] >= start)")
    source = source.replace(", all carpet')", ", surfaces {sorted(set(step_surf))}')")
    compile(source, str(source_path), "exec")
    script.save_text(source_path, source)
    if multi:
        script.save_text(places_path, places)
    config.write_json(project / "perplexity_sound_sheet.json", sheet)

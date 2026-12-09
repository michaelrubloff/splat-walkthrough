"""Translate an effects sheet to the engine's FxCue values in room coordinates."""
import math

from . import morphlab_menu as menu


class Invalid(ValueError):
    pass


# Rows within each preset are light, medium and strong. Distances are metres and times are seconds.
PRESETS = {
    "dissolve": ("Turn the capture to drifting dust.", ("speed", "reach"), [(6, 8), (10, 20), (15, 35)]),
    "scan": ("Send a wave of light and bare points across the scan.", ("speed", "depth"), [(8, 5), (12, 14), (16, 20)]),
    "night": ("Fade daylight and reveal stars.", ("fall", "count"), [(4, 800), (2.5, 2500), (1.5, 4500)]),
    "snow": ("Drop flakes around the walker and let snow settle.", ("grow", "flakes", "fog"),
             [(6, 900, .008), (4, 2400, .018), (2.5, 4800, .035)]),
    "unroll": ("Build the place ahead of the walker.", ("speed", "twist"), [(3, 2), (5, 4), (8, 6)]),
    "ripple": ("Send waves across the surfaces.", ("speed", "amp", "wave", "life"),
               [(2, .08, 2.5, 2.5), (3.2, .2, 2.1, 3.4), (4, .35, 1.8, 4)]),
}
LEVELS = ("light", "medium", "strong")
DESCRIPTIONS = {**{k: v[0] for k, v in PRESETS.items()}, "pattern": "Bend or recolor the scan around a point."}
UNDO = {"dissolve": "back", "night": "dawn", "snow": "melt", "pattern": "back"}


def to_cues(sheet, survey, plan, walker_positions=None):
    if not isinstance(sheet, dict) or not isinstance(sheet.get("effects"), list):
        raise Invalid("Submit an effects list.")
    candidates = {c["id"]: c for c in survey["candidates"]}
    last = len(plan["stops"])
    cues = []
    for item in sheet["effects"]:
        if not isinstance(item, dict) or item.get("kind") not in DESCRIPTIONS:
            raise Invalid("Choose an effect from " + ", ".join(DESCRIPTIONS) + ".")
        kind = item["kind"]
        when = item.get("when")
        if not isinstance(when, dict):
            raise Invalid("Give when.at_stop and when.after_s.")
        stop, delay = when.get("at_stop"), when.get("after_s", 0)
        if type(stop) is not int or not 0 <= stop <= last:
            raise Invalid(f"Choose a stop from 0 to {last}.")
        if type(delay) not in (int, float) or not math.isfinite(delay) or delay < 0:
            raise Invalid("after_s must be a finite number of seconds at or after arrival.")
        if walker_positions is not None and (stop, delay) not in walker_positions:
            raise Invalid("That stop or offset is outside the exported timeline. Call walk_moments for its times.")
        where, level = item.get("where"), item.get("strength")
        if where != "walker" and where not in candidates:
            raise Invalid("Choose walker or a survey subject: " + ", ".join(candidates) + ".")
        if level not in LEVELS:
            raise Invalid("Choose light, medium or strong.")
        cue = dict(kind=kind, at={"a": ["arr", stop], "o": delay})
        if kind == "pattern":
            look = item.get("look")
            if not isinstance(look, str) or look not in menu.PATTERNS:
                raise Invalid("Choose a pattern look from " + ", ".join(menu.PATTERNS) + ".")
            mode = menu.PATTERNS[look][0]
            cue.update(mode=mode, ramp=menu.RAMP, settings=menu.settings(mode, level))
        else:
            _, names, values = PRESETS[kind]
            cue.update(zip(names, values[LEVELS.index(level)]))
        if kind == "night":
            cue["stars"] = {"count": cue.pop("count"), "radius": 100}
        if kind in ("dissolve", "ripple", "scan", "unroll", "pattern"):
            if where == "walker":
                if walker_positions is None:
                    raise Invalid("Export the walk timeline for the walker's position.")
                point = list(walker_positions[stop, delay])
            else:
                point = [candidates[where][k] for k in ("u", "v", "y")]
            cue["from"] = point
            if kind == "ripple":
                cue["from"][2] = 0
            if kind in ("scan", "unroll"):
                cue["dir"] = [1, 0]
        undo = item.get("undo_at_stop")
        if undo is not None:
            if kind not in UNDO:
                raise Invalid(f"{kind} has no undo cue.")
            if type(undo) is not int or not stop < undo <= last:
                raise Invalid(f"Choose an undo stop after {stop} and at most {last}.")
            if walker_positions is not None and (undo, 0) not in walker_positions:
                raise Invalid("The undo stop is outside the exported timeline. Call walk_moments.")
            cue[UNDO[kind]] = {"a": ["arr", undo], "o": 0}
        cues.append(cue)
    return cues

"""Where a clip is posted: its shape, length and the parts of the frame the app covers. The numbers are in
presets.json, each with its source. Sizes come from tools/ff.py, so shapes keep one table."""
import math
import sys
from fractions import Fraction
from pathlib import Path

import store
sys.path.insert(0, str(store.SKILL / "core/tools"))
import ff

SIDES = ("top", "bottom", "left", "right")
_file = store.read_json(Path(__file__).with_name("presets.json"))
SOURCES, LIMITS = _file["sources"], _file["limits"]
PRESETS = {p["id"]: p for p in _file["presets"]}


def get(preset):
    if preset not in PRESETS:
        raise store.FactoryError(f"no preset {store.quoted(preset)}. Choose {', '.join(PRESETS)}")
    return PRESETS[preset]


def size(preset):
    return ff.resolve_size(preset["shape"], preset["tier"])


def safe_rect(preset):
    """The covered pixels on each side, rounded up."""
    width, height = size(preset)
    safe = preset["safe"]
    if safe["unit"] == "px":
        return {side: safe[side] for side in SIDES}
    return {side: math.ceil(Fraction(str(safe[side])) * (height if side in ("top", "bottom") else width))
            for side in SIDES}


def crop_box(aspect, width, height):
    """The largest centered box of this aspect: left, top, right, bottom."""
    w, h = aspect
    cw, ch = min(width, height * w / h), min(height, width * h / w)
    left, top = round((width - cw) / 2), round((height - ch) / 2)
    return left, top, width - left, height - top


def _source(name):
    source = SOURCES[name]
    return f"{source['url']}, read {source['read']}" if source["verified"] else f"UNVERIFIED: {source['note']}"


def describe(preset):
    width, height = size(preset)
    seconds, rect = preset["seconds"], safe_rect(preset)
    lines = [f"{preset['id']}: {preset['name']}, {preset['shape']}, {width}x{height}, {preset['fps']} fps, "
             f"{seconds['min']}-{seconds['max']} s (usually {seconds['default']})",
             "  keep clear: " + ", ".join(f"{side} {rect[side]} px" for side in SIDES)
             + f" ({_source(preset['safe']['source'])})"]
    for crop in preset["coverCrops"]:
        lines.append(f"  cover cropped to {crop['aspect'][0]}:{crop['aspect'][1]} ({_source(crop['source'])})")
    return "\n".join(lines)

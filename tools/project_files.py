"""Starter files shared by project creation and engine updates."""
import json
import os
import re
from pathlib import Path


TOP_LEVEL = ("package.json", "package-lock.json", "remotion.config.ts", "tsconfig.json", "eslint.config.mjs",
             ".prettierrc", ".gitignore", ".puppeteerrc.cjs", "TOOLS.md", "ENGINE.md")
SCRIPTS = {".py", ".ps1"}
TREES = (
    ("src", None, {"generated"}),
    ("scripts", None, set()),
    ("tools", SCRIPTS | {".json"}, {"out", "__pycache__", "morphlab-parity", "morphlab-stills"}),
    ("vendor", None, set()),
)
STALE_TOOLS = {"tools/youtube.ps1", "tools/finish.ps1"}


def starter_entries(source):
    """Yield relative paths, including empty directories that a new project inherits."""
    source = Path(source)
    for name in TOP_LEVEL:
        if (source / name).is_file():
            yield Path(name)
    for tree, extensions, skip in TREES:
        for folder, dirs, files in os.walk(source / tree):
            dirs[:] = [name for name in dirs if name not in skip]
            relative = Path(folder).relative_to(source)
            yield relative
            for name in files:
                path = relative / name
                if path.as_posix() not in STALE_TOOLS and (extensions is None or path.suffix.lower() in extensions):
                    yield path


def scene_scans(scene):
    """Yield (place index, key, name) for each splat file src/scene.json names in public/, beside scene.ply itself."""
    places = scene.get("places") or []
    for index, place in enumerate([scene, *places]):
        for key in ("file", "sky") if index else ("sky",):
            if place.get(key):
                yield index, key, place[key]
        for name in place.get("added") or ():
            yield index, "added", name


def is_plain_name(name):
    """The rule scripts/hf-build.mts has for a file in public/, without the two names that are folders."""
    return isinstance(name, str) and re.fullmatch(r"[\w.-]+", name, re.A) is not None and name not in (".", "..")


PACKAGE_NAMES = {"package.json": 1, "package-lock.json": 2}


def with_package_name(content, filename, name):
    replacement = b'"name": ' + json.dumps(name, ensure_ascii=False).encode("utf-8")
    return re.sub(rb'"name": "[^"]*"', lambda match: replacement, content, count=PACKAGE_NAMES[filename])


# Each row supplies the paths to preserve and the instructions printed after a project is made.
SCENE_ROWS = (
    (("src/scene.json",), "", "Stage 1: capture -> world (scale, flipX, rot, floor) and the room frame"),
    (("src/objects.json", "src/objects/"), "", "Stage 1 optional inventory measured by tools/objects.py"),
    (("src/place.json",), "", "Stage 1: the place sheet (tools/placesheet.py, then the side agent; guide-graphics-reference.md#place-sheet)"),
    (("README.md",), ', "Scene notes"', "Stage 1: write them right after the survey; later stages read them instead of surveying again"),
    (("STATE.md",), "", "every review gate: what is approved, what is pending, the exact next step"),
    (("src/generated/floor.json",), "", "Stage 1, stepped floors only: tools/floormap.py (until then the floor is flat at 0)"),
    (("src/blocking.ts",), "", "Stage 2: SHAPE, LENS_HFOV, LENS_MODE, subjects, route, gaze keys, leans; from the brief and story.md"),
    (("src/generated/afdepth.json",), "", "Stage 2: after blocking, run tools/afdepth.py (center autofocus), then re-export"),
    (("src/brand.json",), "", "titles and end card on the place's or organization's real identity ([brand-research])"),
    (("tools/vo.py", "tools/cues.json"), "", "Stage 3: the approved script lines, their windows, and the subtitle cues"),
    (("tools/audio.py",), "", "Stage 3: floor surfaces, acoustics, room tone for this space"),
    (("tools/budget.py", "tools/depthgrid.py"), "", "the brief's limits; how far and high the depth grid reaches"),
)
MULTI_PLACE_AUDIO = "tools/audio_places.py"
SCENE_FILES = {path for paths, _, _ in SCENE_ROWS for path in paths} | {MULTI_PLACE_AUDIO}

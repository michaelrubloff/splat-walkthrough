"""The render check's films: reading their manifest, and building the kit of prepared projects from a person's scans.

A kit film holds only what a film owns (its walk, scene, graphics, look and the links to its scans). Engine files are
added to a copy at check time by each side's own tools/engine_sync.py, so a kit never goes out of date.
"""
import json
import os
import re
import shutil
from pathlib import Path

FILMS = Path(__file__).resolve().parent / "films"
ADAPTERS = ("hyperframes", "remotion")
BACKENDS = ("webgpu", "webgl2")
BASES = {"queensboro": ("queensboro",), "chambers": ("chambers",), "doorway": ("queensboro", "chambers")}
NEUTRAL = {
    "exposure.json": '{"ev":[],"wb":[]}',
    "survey.json": "[]",
    "afdepth.json": '{"fps":30,"frames":0,"checksum":0,"depth":[]}',
    "floor.json": '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}',
    "floors.json": "[]",
}
REQUIRED = {"name", "kind", "base", "adapters", "backends", "frames", "exercises"}
OPTIONAL = {"added", "background", "black", "effects", "graphics", "look", "lookUp", "quick", "sky", "window"}


class KitError(Exception):
    pass


def check_film(film):
    if not isinstance(film, dict):
        raise KitError("each film must be an object")
    name = film.get("name")
    if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name):
        raise KitError(f"film name {name!r}: use lower-case letters, digits and -")
    missing, unknown = REQUIRED - film.keys(), film.keys() - REQUIRED - OPTIONAL
    if missing or unknown:
        raise KitError(f"{name}: " + "; ".join(filter(None, (
            missing and "missing " + ", ".join(sorted(missing)), unknown and "unknown " + ", ".join(sorted(unknown))))))
    if film["base"] not in BASES:
        raise KitError(f"{name}: base must be one of {', '.join(BASES)}")
    for key, allowed in (("adapters", ADAPTERS), ("backends", BACKENDS)):
        if not isinstance(film[key], list) or not film[key] or not set(film[key]) <= set(allowed):
            raise KitError(f"{name}: {key} must list some of {', '.join(allowed)}")
    added = film.get("added", [])
    if (not isinstance(added, list) or any(not isinstance(f, str) or not re.fullmatch(r"[\w-][\w.-]*\.ply", f, re.I)
                                          or f.lower() in {"scene.ply", "scene_sky.ply"} for f in added)
            or len({f.lower() for f in added}) != len(added)):
        raise KitError(f"{name}: added must list distinct PLY filenames in public/")
    frames = film["frames"]
    if (not isinstance(frames, list) or not frames or any(type(f) is not int or f < 0 for f in frames)
            or frames != sorted(set(frames))):
        raise KitError(f"{name}: frames must be different whole numbers in rising order")
    black = film.get("black", [])  # frames that are meant to be all black
    if not isinstance(black, list) or any(type(f) is not int or f not in frames for f in black):
        raise KitError(f"{name}: black must list some of its frames")
    return film


def read_manifest(file):
    try:
        data = json.loads(Path(file).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise KitError(f"cannot read {file}: {exc}") from exc
    if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("films"), list):
        raise KitError(f"{file} is not a version 1 film list")
    films = [check_film(film) for film in data["films"]]
    names = [film["name"] for film in films]
    twice = sorted({name for name in names if names.count(name) > 1})
    if twice:
        raise KitError(f"{file} lists {', '.join(twice)} more than once")
    return films


def select(films, *, quick=False, names=(), kinds=()):
    """The films to check. A name or kind that matches nothing is an error, never an empty pass."""
    for wanted, key in ((names, "name"), (kinds, "kind")):
        unknown = set(wanted) - {film[key] for film in films}
        if unknown:
            raise KitError(f"no film with the {key} {', '.join(sorted(unknown))}")
    chosen = [f for f in films if (not names or f["name"] in names) and (not kinds or f["kind"] in kinds)
              and (not quick or f.get("quick"))]
    if not chosen:
        raise KitError("no film matches these options")
    return chosen


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as stream:
        stream.write(text)


def link(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(source, target)
    except OSError as exc:
        raise KitError(f"cannot hard-link {source} to {target} ({exc}). Keep the kit on the scans' volume.") from exc


def blocking(film, source=FILMS):
    text = (source / f"{film['base']}.ts").read_text(encoding="utf-8")
    text = text.replace("//UP ", "") if film.get("lookUp") else re.sub(r"^.*//UP .*\n", "", text, flags=re.M)
    text += "export const EFFECTS: FxCue[] = " + json.dumps(film.get("effects", [])) + ";\n"
    if "background" in film:
        text += "export const BACKGROUND: Background | null = " + json.dumps(film["background"]) + ";\n"
    else:
        text = text.replace("type Background, ", "", 1)  # an older film's file does not know the type
    return text


def graphics(film, source=FILMS):
    text = (source / "gfxItems.ts").read_text(encoding="utf-8")
    config = film.get("graphics", {})
    items = "".join("    " + json.dumps(item, ensure_ascii=False) + ",\n" for item in config.get("items", []))
    text = text.replace("    // gfx-add:", items + "    // gfx-add:", 1)
    return text.replace("  items: [\n", "  fit: true,\n  items: [\n", 1) if config.get("fit") else text


def make_film(film, folder, scans, source=FILMS):
    """One film's own files in `folder`. `scans` has queensboro, chambers and, when there is one, queensboro-sky."""
    base, src = film["base"], folder / "src"
    write(src / "blocking.ts", blocking(film, source))
    write(src / "gfxItems.ts", graphics(film, source))
    shutil.copyfile(source / "brand.json", src / "brand.json")
    place = source / f"{base}.place.json"
    write(src / "place.json", place.read_text(encoding="utf-8") if place.is_file() else '{ "name": "", "measured": null }\n')
    first, *rest = (Path(scans[name]) for name in BASES[base])
    scene = {"ply": first.as_posix(), **json.loads((source / f"{base}.scene.json").read_text(encoding="utf-8"))}
    link(first, folder / "public/scene.ply")
    for entry, scan in zip(scene.get("places", []), rest):
        entry["ply"] = scan.as_posix()
        link(scan, folder / "public" / entry["file"])
    sky = scans.get("queensboro-sky") if base == "queensboro" and film.get("sky") else None
    if sky:
        link(sky, folder / "public/scene_sky.ply")
    else:
        scene.pop("sky", None)
    if film.get("added"):
        scene["added"] = film["added"]
        for name in scene["added"]:
            if name not in scans:
                raise KitError(f"{film['name']}: missing added file {name}")
            link(scans[name], folder / "public" / name)
    write(src / "scene.json", json.dumps(scene, indent=2) + "\n")
    for name, text in NEUTRAL.items():
        own = source / f"{base}.{name}"
        write(src / "generated" / name, own.read_text(encoding="utf-8") if own.is_file() else text)
    if film.get("look"):
        write(src / "looks/parity.json", json.dumps(film["look"], indent=2) + "\n")


def build(out, scans, source=FILMS):
    """A new kit in `out`: manifest.json and one folder per film under films/. Returns the film list."""
    out = Path(out).resolve()
    films = read_manifest(source / "films.json")
    for name, scan in scans.items():
        if scan and not Path(scan).is_file():
            raise KitError(f"{name}: no such file: {scan}")
    scans = {name: Path(scan).resolve() for name, scan in scans.items() if scan}
    # Added files are optional inputs. Keep the base kit usable before building snow.
    if "snow.ply" not in scans:
        films = [f for f in films if f["kind"] != "built-snow"]
    if (out / "films").exists():
        raise KitError(f"{out} already holds a kit. Choose another folder, or delete its films folder first.")
    for film in films:
        make_film(film, out / "films" / film["name"], scans, source)
    write(out / "manifest.json", json.dumps(dict(version=1, films=films), indent=2) + "\n")
    return films

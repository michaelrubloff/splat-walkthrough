"""Clip recipes: a template with its slots filled. Templates and recipes are data; neither can hold a command."""
import hashlib
import json
import re
import tempfile
from pathlib import Path

import freeze
import presets
import shots
import store
from store import FactoryError

TEMPLATES = Path(__file__).with_name("templates")
SLOTS = {"place", "look", "credit"}
MAX_LOOKS = 50
# These leave every splat where it is. Any other effect can thin, bend or replace a person.
KEEP_SHAPES = {"night", "snow", "fog"}


def read_template(name, folder=None):
    path = (folder or TEMPLATES) / (store.ident(name, "--template") + ".json")
    if not path.is_file():
        raise FactoryError(f"no template {name}. Choose {', '.join(sorted(p.stem for p in TEMPLATES.glob('*.json')))}")
    data = store.header(store.read_json(path), path, "template", ("id", "name", "look", "when", "seconds", "caption"))
    if data["id"] != name:
        raise FactoryError(f"{path}: the id must match the file name")
    store.text(data["name"], f"{path}: name", 100)
    store.choice(data["look"], f"{path}: look", ("required", "none"))
    store.choice(data["when"], f"{path}: when", ("beat", "held") if data["look"] == "required" else (None,))
    store.fields(data["seconds"], f"{path}: seconds", ("min", "max"))
    low, high = presets.LIMITS["seconds"]
    store.number(data["seconds"]["max"], f"{path}: seconds.max", store.number(data["seconds"]["min"], f"{path}: seconds.min", low, high), high)
    caption = store.text(data["caption"], f"{path}: caption", 300)
    plain = re.sub(r"\{(%s)\}" % "|".join(sorted(SLOTS)), "", caption)
    if "{" in plain or "}" in plain:
        raise FactoryError(f"{path}: a caption may use only {{place}}, {{look}} and {{credit}}")
    return data


def _look(value, path):
    """The engine checks the rest of a look. The factory needs an id it can use as a file name, and a plain name."""
    if not isinstance(value, dict):
        raise FactoryError(f"{path}: expected a look")
    if store.ident(value.get("id"), f"{path}.id") == "none":
        raise FactoryError(f"{path}.id: none is reserved")
    store.text(value.get("name"), f"{path}.name", 100)


def look_bytes(look):
    return (json.dumps(look, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode()


def look_hash(look):
    return hashlib.sha256(json.dumps(look, sort_keys=True, allow_nan=False).encode()).hexdigest()


def look_flags(when, beat):
    """The timing options that export-look.mts, export-track.mts and render_look.py share."""
    return {"held": ["--held"], "beat": ["--at", "beat", "--moment", f"beat={beat}"], None: []}[when]


def inspect(project, source, when, shot):
    """Fit a look to the shot with the shot's own engine, and refuse what the queue cannot render well."""
    said = freeze.run_node(project, "export-look", source, "--inspect", *look_flags(when, shot["beat"]))
    try:
        look = json.loads(said)["look"]
        name = store.quoted(look["id"])
        if "hyperframes" not in look["engines"]:
            raise FactoryError(f"look {name} cannot be rendered by HyperFrames")
        if look["unset"]:
            raise FactoryError(f"look {name} needs something pointed at in this scan: {store.quoted(look['unset'])}. Save a fit for "
                               "it in the film's review window, then add the shot again")
        kinds = {cue["kind"] for cue in look["cues"]}
        report = [str(line) for line in look["report"]]
    except (ValueError, KeyError, TypeError) as exc:
        raise FactoryError("scripts/export-look.mts answered in a form this version does not know") from exc
    through = sorted(kinds - KEEP_SHAPES)
    if through and shot["peopleThroughEffects"] != "clear":
        raise FactoryError(f"look {name} uses {', '.join(through)}, which can take a person apart or bend them. Check the shot for people, "
                           "then add it with --people-through-effects clear")
    return report


def read_recipe(home, clip):
    path = home / "clips" / (store.ident(clip, "clip") + ".json")
    data = store.header(store.read_json(path, MAX_LOOKS * store.MAX_BYTES), path, "clip",
                        ("id", "template", "shot", "looks", "presets"))
    if data["id"] != clip:
        raise FactoryError(f"{path}: the id must match the file name")
    return check_recipe(data, str(path))


def check_recipe(data, path):
    template = read_template(data["template"])
    if not isinstance(data["shot"], str) or data["shot"].count("/") != 1:
        raise FactoryError(f"{path}: shot: expected <scan>/<shot>")
    for part in data["shot"].split("/"):
        store.ident(part, f"{path}: shot")
    store.items(data["looks"], f"{path}: looks", _look, high=MAX_LOOKS)
    ids = [look["id"] for look in data["looks"]]
    if template["look"] == "none" and ids:
        raise FactoryError(f"template {template['id']} takes no look")
    if template["look"] == "required" and not ids:
        raise FactoryError(f"template {template['id']} needs a --look")
    store.items(data["presets"], f"{path}: presets", lambda value, where: presets.get(store.ident(value, where)), 1)
    for name, values in (("look", ids), ("preset", data["presets"])):
        if len(set(values)) != len(values):
            raise FactoryError(f"{path}: the same {name} twice")
    return data


def make(home, clip, template, shot, looks, preset_ids):
    """Check every slot against the approved shots, and write the recipe."""
    store.ident(clip, "--id")
    if not isinstance(shot, str) or shot.count("/") != 1:
        raise FactoryError("name the --shot as <scan>/<shot>")
    if not preset_ids:
        raise FactoryError("give at least one --preset")
    scan, shot_id = shot.split("/")
    snapshots = [shots.approved(home, scan, shot_id, presets.get(p)["shape"]) for p in preset_ids]
    contents = []
    for source in looks:
        path = Path(source) if source.endswith(".json") else \
            snapshots[0][0] / "project/src/looks" / (store.ident(source, "--look") + ".json")
        content = store.read_json(path)
        _look(content, str(path))
        if content["id"] != path.stem:
            raise FactoryError(f"{path}: the look's id must match the file name")
        contents.append(content)
    recipe = check_recipe({"format": "splat-walkthrough-clip", "version": 1, "id": clip, "template": template, "shot": shot,
                           "looks": contents, "presets": list(preset_ids)}, "recipe")
    timing = read_template(template)
    warnings = []
    for folder, data in {data["shape"]: (folder, data) for folder, data in snapshots}.values():
        if not timing["seconds"]["min"] <= data["seconds"] <= timing["seconds"]["max"]:
            warnings.append(f"warning: the shot lasts {data['seconds']:g} s; {template} suits "
                            f"{timing['seconds']['min']}-{timing['seconds']['max']} s")
        for content in contents:
            with tempfile.TemporaryDirectory(prefix="factory-") as temp:
                path = Path(temp) / (content["id"] + ".json")
                path.write_bytes(look_bytes(content))
                warnings += [f"{content['id']}, {data['shape']}: {line}" for line in inspect(folder / "project", path, timing["when"], data)]
    target = home / "clips" / (clip + ".json")
    if target.exists() and store.read_json(target, MAX_LOOKS * store.MAX_BYTES) != recipe:
        raise FactoryError(f"clip {clip} exists with other contents. Use a new --id")
    store.write_json(target, recipe)
    return recipe, warnings

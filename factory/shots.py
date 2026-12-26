"""Camera moves the owner approved: a frozen copy of the film's source for one scan and one shape, and its camera."""
import json
import math
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path

import freeze
import presets
import scans
import store
from store import FactoryError

FORMAT = "shot"
FIELDS = ("id", "scan", "shape", "frames", "fps", "seconds", "beat", "cover", "exposure", "people",
          "peopleThroughEffects", "files", "skillVersion", "approved")
CAMERA_LIMIT = 64 * 2 ** 20
SHAPES = sorted({p["shape"] for p in presets.PRESETS.values()})


def skill_version():
    try:
        found = subprocess.run(["git", "describe", "--tags", "--always", "--dirty"], cwd=store.SKILL, capture_output=True,
                               text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        found = ""
    return found or "unknown"


def shape_folder(shape):
    return shape.replace(":", "x")


def check_file(value, path):
    store.fields(value, path, ("name", "size", "hash", "splats"))
    scans._file({k: value[k] for k in ("name", "size", "hash")}, path)
    if value["splats"] is not None:
        store.number(value["splats"], path + ".splats", 0, 2 ** 40, whole=True)


def read_shot(folder):
    path = folder / "shot.json"
    shot = store.header(store.read_json(path), path, FORMAT, FIELDS)
    for key in ("id", "scan"):
        store.ident(shot[key], f"{path}: {key}")
    store.choice(shot["shape"], f"{path}: shape", SHAPES)
    low, high = presets.LIMITS["seconds"]
    store.number(shot["seconds"], f"{path}: seconds", low, high)
    store.number(shot["fps"], f"{path}: fps", *presets.LIMITS["fps"])
    store.number(shot["frames"], f"{path}: frames", 1, 10 ** 6, whole=True)
    for key in ("beat", "cover"):
        store.number(shot[key], f"{path}: {key}", 0, shot["seconds"])
    store.choice(shot["exposure"], f"{path}: exposure", ("metered", "fixed"))
    store.choice(shot["people"], f"{path}: people", ("clear", "allowed"))
    store.choice(shot["peopleThroughEffects"], f"{path}: peopleThroughEffects", ("clear", "unchecked"))
    store.items(shot["files"], f"{path}: files", check_file, 1)
    store.text(shot["skillVersion"], f"{path}: skillVersion", 100)
    if shot["approved"] is not None:
        store.fields(shot["approved"], f"{path}: approved", ("on", "words"))
        store.text(shot["approved"]["on"], f"{path}: approved.on", 40)
        store.text(shot["approved"]["words"], f"{path}: approved.words")
    return shot


def find(home, scan, shot, shape):
    folder = home / "shots" / store.ident(scan, "scan") / store.ident(shot, "shot") / shape_folder(shape)
    if not (folder / "shot.json").is_file():
        raise FactoryError(f"no shot {scan}/{shot} in {shape}. Add and approve one in that shape first")
    return folder


def approved(home, scan, shot, shape):
    folder = find(home, scan, shot, shape)
    data = read_shot(folder)
    if (data["scan"], data["id"], data["shape"]) != (scan, shot, shape):
        raise FactoryError(f"{folder / 'shot.json'} describes another shot")
    if not data["approved"]:
        raise FactoryError(f"{scan}/{shot} is not approved in {shape}. The owner must approve that shape")
    return folder, data


# ---- the camera ----

def _round(values, digits):
    return [round(v, digits) for v in values]


def camera_of(track):
    return {"format": "splat-walkthrough-camera", "version": 1, "shape": track["shape"], "fps": track["fps"],
            "lens": round(track["camera"]["hFov"], 4),
            "frames": [[*_round(f["pos"], 5), *_round(f["quat"], 6), round(f["focus"], 5), round(f["pupilMm"], 4)]
                       for f in track["frames"]]}


def check_camera(camera, track):
    """A comparison with a tolerance, not a hash: two versions of Node may differ in a number's last digit."""
    now = camera_of(track)
    if (camera["shape"], camera["fps"], len(camera["frames"])) != (now["shape"], now["fps"], len(now["frames"])):
        raise FactoryError(f"the camera is not the approved one: {now['shape']}, {len(now['frames'])} frames at {now['fps']} fps, "
                           f"approved as {camera['shape']}, {len(camera['frames'])} frames at {camera['fps']} fps")
    if not abs(camera["lens"] - now["lens"]) <= 0.01:
        raise FactoryError("the camera is not the approved one: the lens angle differs")
    for index, (old, new) in enumerate(zip(camera["frames"], now["frames"])):
        turn = min(max(abs(a - sign * b) for a, b in zip(old[3:7], new[3:7])) for sign in (1, -1))
        close = (math.dist(old[:3], new[:3]) <= 0.001 and turn <= 0.0005
                 and abs(old[7] - new[7]) <= 0.001 and abs(old[8] - new[8]) <= 0.01)
        if not close:
            raise FactoryError(f"the camera is not the approved one from frame {index}")


def read_camera(folder):
    path = folder / "camera.json"
    camera = store.header(store.read_json(path, CAMERA_LIMIT), path, "camera", ("shape", "fps", "lens", "frames"))
    def frame(value, where):
        if not isinstance(value, list) or len(value) != 9:
            raise FactoryError(f"{where}: expected 9 numbers")
        for number in value:
            store.number(number, where)
    store.items(camera["frames"], f"{path}: frames", frame, 1, 10 ** 6)
    store.number(camera["lens"], f"{path}: lens", 0, 180)
    return camera


# ---- the source ----

def check_source(folder, project):
    """Stop unless project, the shot's own or a copy of it, still has every file as it was when the shot was added."""
    path = folder / "source.json"
    then = store.header(store.read_json(path, CAMERA_LIMIT), path, "source", ("files",))["files"]
    if not isinstance(then, dict):
        raise FactoryError(f"{path}: files: expected an object")
    now = freeze.source_hashes(project)
    changed = sorted(name for name in then.keys() | now.keys() if then.get(name) != now.get(name))
    if changed:
        more = f" and {len(changed) - 3} more" if len(changed) > 3 else ""
        raise FactoryError(f"the shot in {folder} changed after it was added: {', '.join(store.quoted(n, 200) for n in changed[:3])}{more}. "
                           "Put the files back, or add the film again as a new shot for the owner to approve")


# ---- adding and approving ----

def export_track(project, *args):
    """The project's camera track, written outside it."""
    with tempfile.TemporaryDirectory(prefix="factory-") as temp:
        out = Path(temp) / "track.json"
        freeze.run_node(project, "export-track", *args, "--out", out)
        return out.read_bytes()


def _exposure(project, frames):
    path = project / "src/generated/exposure.json"
    data = store.read_json(path, CAMERA_LIMIT) if path.is_file() else {}
    lengths = [len(data.get(key) or []) for key in ("ev", "wb")] if isinstance(data, dict) else [-1]
    if any(n not in (0, frames) for n in lengths):
        raise FactoryError(f"src/generated/exposure.json is for a walk of {max(lengths)} frames, and this walk has {frames}. Meter this "
                           "walk again: python -I tools/hf_render.py --out tools/out/meter.mp4 --res meter --mode meter, then "
                           "python -I tools/exposure.py tools/out/meter.mp4 src/generated/exposure.json")
    return "metered" if any(lengths) else "fixed"


def add(home, project, scan, shot, beat, cover, people, through="unchecked", say=print):
    store.ident(scan, "--scan"), store.ident(shot, "--id")
    project = Path(project).resolve()
    if not (project / "scripts/hf-build.mts").is_file():
        raise FactoryError(f"{project} is not a HyperFrames project, and the queue renders only those")
    if not (project / "scripts/lookFiles.mts").is_file():
        raise FactoryError(f"this project's engine has no looks. Run: python -I tools/engine_sync.py \"{project}\"")
    if not (project / "node_modules/three").is_dir():
        raise FactoryError(f"this project's engine is not installed. Run: python -I tools/deps.py install \"{project}\"")
    if home == project or project in home.parents or home in project.parents:
        raise FactoryError("the project and the factory home must be apart")
    try:
        track = json.loads(export_track(project, "--require-autofocus"))
    except FactoryError as exc:
        if "autofocus" in str(exc):
            raise FactoryError(f"{exc}. Focus belongs to one walk. Run in the project: node scripts/export-timeline.mts, "
                               "python -I tools/afdepth.py, node scripts/export-timeline.mts") from exc
        raise
    frames, fps = track["frameCount"], track["fps"]
    seconds = round(frames / fps, 3)
    if track["shape"] not in SHAPES:
        raise FactoryError(f"no preset uses {track['shape']}. Set SHAPE in src/blocking.ts to {', '.join(SHAPES)}")
    rates = sorted({p["fps"] for p in presets.PRESETS.values() if p["shape"] == track["shape"]})
    if fps not in rates:
        raise FactoryError(f"the film runs at {fps:g} fps, and {track['shape']} clips at {', '.join(map(str, rates))} fps")
    low, high = presets.LIMITS["seconds"]
    if not low <= seconds <= high:
        raise FactoryError(f"the walk lasts {seconds:g} s. A clip lasts {low} s to {high // 60} min")
    if (track.get("fx") or {}).get("items"):
        raise FactoryError("the film has effects of its own, and a look would be added on top. Empty EFFECTS in src/blocking.ts "
                           "(and take the companions off its graphics)")
    exposure = _exposure(project, frames)
    for name, at in (("--beat", beat), ("--cover", cover)):
        if not 0 <= at < seconds:
            raise FactoryError(f"{name} {at:g} is outside the film, which lasts {seconds:g} s")
    freeze.run_node(project, "fxcheck")
    freeze.run_node(project, "glidecheck")

    final = home / "shots" / scan / shot / shape_folder(track["shape"])
    if (final / "shot.json").is_file() and read_shot(final)["approved"]:
        raise FactoryError(f"{scan}/{shot} is approved in {track['shape']} and never overwritten. Use a new --id")
    files = [entry | {"splats": scans.splat_count(project / "public" / entry["name"])} for entry in scans.fingerprints(home, project)]
    data = {"format": "splat-walkthrough-" + FORMAT, "version": 1, "id": shot, "scan": scan, "shape": track["shape"],
            "frames": frames, "fps": fps, "seconds": seconds, "beat": beat, "cover": cover, "exposure": exposure,
            "people": people, "peopleThroughEffects": through, "files": files, "skillVersion": skill_version(), "approved": None}
    part = freeze.part_folder(final)
    try:
        freeze.freeze(project, part / "project")
        freeze.link_engine(part / "project", final / "project", download=True)
        # The copy, not the film, is what gets approved. This also catches an edit made during the copy.
        check_camera(camera_of(track), json.loads(export_track(part / "project", "--require-autofocus")))
        store.write_json(part / "camera.json", camera_of(track))
        store.write_json(part / "source.json", {"format": "splat-walkthrough-source", "version": 1,
                                                "files": freeze.source_hashes(part / "project")})
        store.write_json(part / "shot.json", data)
        read_shot(part)
        if final.exists():  # a shot nobody approved steps aside; nothing is deleted
            store.replace(final, final.with_name(f".replaced-{time.time_ns()}-{final.name}"))
        store.replace(part, final)
    except BaseException:
        freeze.discard(part)
        raise
    if exposure == "fixed":
        say("warning: this walk was never metered, so its exposure is fixed")
    for preset in presets.PRESETS.values():
        wanted = preset["seconds"]
        if preset["shape"] == track["shape"] and not wanted["min"] <= seconds <= wanted["max"]:
            say(f"warning: {seconds:g} s; {preset['id']} clips usually last {wanted['min']}-{wanted['max']} s")
    return final, data


def approve(home, name, words):
    parts = name.replace("\\", "/").split("/")
    if len(parts) != 3 or not re.fullmatch(r"\d+[x:]\d+", parts[2]):
        raise FactoryError("name the shot as <scan>/<shot>/<shape>, such as queensboro/crossing/9x16")
    folder = find(home, parts[0], parts[1], parts[2].replace("x", ":"))
    data = read_shot(folder)
    if data["approved"]:
        raise FactoryError(f"{name} is approved already")
    check_source(folder, folder / "project")
    data["approved"] = {"on": scans.today(), "words": store.text(words, "--owner-said")}
    store.write_json(folder / "shot.json", data)
    return data


def listing(home):
    for path in sorted((home / "shots").glob("*/*/*/shot.json")):
        if not any(part.startswith(".") for part in path.relative_to(home).parts):
            yield path.parent

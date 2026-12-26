"""Queued renders. Each job is its own frozen project beside job.json, so nothing done later can change what it renders.
job.json holds checked fields and never a command."""
import datetime
import json
import os

import clips
import freeze
import presets
import scans
import shots
import store
from store import FactoryError

STATUSES = ("queued", "running", "done", "failed", "canceled", "interrupted")
FIELDS = ("id", "clip", "scan", "shot", "shape", "preset", "template", "look", "when", "moment", "frames", "files",
          "skillVersion", "status", "attempts", "addedAt", "startedAt", "finishedAt", "renderSeconds", "pid", "pidStarted",
          "output", "error")


def now():
    return datetime.datetime.now().isoformat(timespec="microseconds")


def folder_of(home):
    return home / "queue/jobs"


def _optional(value, check, *args, **more):
    if value is not None:
        check(value, *args, **more)


def read_job(folder, name=None):
    path = folder / "job.json"
    job = store.header(store.read_json(path), path, "job", FIELDS)
    for key in ("id", "clip", "scan", "shot", "template"):
        store.ident(job[key], f"{path}: {key}")
    if job["id"] != (name or folder.name):
        raise FactoryError(f"{path}: the id must match the folder name")
    preset = presets.get(job["preset"])
    store.choice(job["shape"], f"{path}: shape", (preset["shape"],))
    if job["look"] is not None:
        store.fields(job["look"], f"{path}: look", ("id", "hash"))
        store.ident(job["look"]["id"], f"{path}: look.id")
        store.text(job["look"]["hash"], f"{path}: look.hash", 64)
    store.choice(job["when"], f"{path}: when", ("beat", "held") if job["look"] else (None,))
    if job["when"] == "beat":
        store.number(job["moment"], f"{path}: moment", 0, presets.LIMITS["seconds"][1])
    else:
        store.choice(job["moment"], f"{path}: moment", (None,))
    store.number(job["frames"], f"{path}: frames", 1, 10 ** 6, whole=True)
    store.items(job["files"], f"{path}: files", shots.check_file, 1)
    store.text(job["skillVersion"], f"{path}: skillVersion", 100)
    store.choice(job["status"], f"{path}: status", STATUSES)
    store.number(job["attempts"], f"{path}: attempts", 0, 10 ** 6, whole=True)
    store.text(job["addedAt"], f"{path}: addedAt", 40)
    for key in ("startedAt", "finishedAt"):
        _optional(job[key], store.text, f"{path}: {key}", 40)
    _optional(job["renderSeconds"], store.number, f"{path}: renderSeconds", 0)
    _optional(job["pid"], store.number, f"{path}: pid", 1, 2 ** 32, whole=True)
    _optional(job["pidStarted"], store.text, f"{path}: pidStarted", 200)
    _optional(job["output"], store.text, f"{path}: output", 200)
    if job["error"] is not None and (not isinstance(job["error"], str) or len(job["error"]) > 20000):
        raise FactoryError(f"{path}: error: expected text")
    return job


def write_job(folder, job):
    store.write_json(folder / "job.json", job)


def load(home):
    """(folder, job or None, problem or None) for every job, oldest first."""
    rows = []
    root = folder_of(home)
    for folder in sorted(root.iterdir()) if root.is_dir() else []:
        if folder.name.startswith(".") or not folder.is_dir():
            continue
        try:
            rows.append((folder, read_job(folder), None))
        except FactoryError as exc:
            rows.append((folder, None, str(exc)))
    return sorted(rows, key=lambda row: (row[1]["addedAt"] if row[1] else "", row[0].name))


def _free_id(home, wanted, taken):
    base = wanted[:50].rstrip("-")
    name, number = base, 2
    while name in taken or os.path.lexists(folder_of(home) / name):
        name, number = f"{base}-{number}", number + 1
    return name


def _build(part, final, home, recipe, preset, look, template):
    scan, shot_id = recipe["shot"].split("/")
    source, shot = shots.approved(home, scan, shot_id, preset["shape"])
    project = part / "project"
    freeze.freeze(source / "project", project)
    # The copy is what renders, so the copy is what must be listed, and it must be the scan that was approved.
    files = scans.fingerprints(home, project)
    scans.check_posted(home, files, scan)
    if files != [{k: f[k] for k in ("name", "size", "hash")} for f in shot["files"]]:
        raise FactoryError(f"the scan files of {recipe['shot']} are not the ones that were approved")
    shots.check_source(source, project)
    freeze.link_engine(project, final / "project")
    lines, args = [], []
    if look:
        path = project / "src/looks" / (look["id"] + ".json")
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(clips.look_bytes(look))
        lines = clips.inspect(project, look["id"], template["when"], shot)
        args = ["--look", look["id"], *clips.look_flags(template["when"], shot["beat"])]
    track = json.loads(shots.export_track(project, "--require-autofocus", *args))
    if track["fps"] != preset["fps"]:
        raise FactoryError(f"the walk runs at {track['fps']:g} fps, and preset {preset['id']} at {preset['fps']}")
    if track["frameCount"] != shot["frames"]:
        raise FactoryError(f"the walk has {track['frameCount']} frames, approved with {shot['frames']}")
    shots.check_camera(shots.read_camera(source), track)
    job = dict.fromkeys(FIELDS) | {
        "id": final.name, "clip": recipe["id"], "scan": scan, "shot": shot_id, "shape": shot["shape"], "preset": preset["id"],
        "template": template["id"], "look": look and {"id": look["id"], "hash": clips.look_hash(look)},
        "when": template["when"], "moment": shot["beat"] if template["when"] == "beat" else None, "frames": shot["frames"],
        "files": shot["files"], "skillVersion": shots.skill_version(), "status": "queued", "attempts": 0, "addedAt": now()}
    write_job(part, {"format": "splat-walkthrough-job", "version": 1, **job})
    read_job(part, final.name)
    return lines


def add(home, clip, dry_run=False):
    """Queue every look and preset of a clip, or nothing. Returns [(id, report lines)]."""
    recipe = clips.read_recipe(home, clip)
    template = clips.read_template(recipe["template"])
    built, placed = [], []
    with store.lock(folder_of(home)):
        try:
            taken = set()
            for look in recipe["looks"] or [None]:
                for name in recipe["presets"]:
                    job_id = _free_id(home, "-".join((clip, look["id"] if look else "plain", name)), taken)
                    taken.add(job_id)
                    final = folder_of(home) / job_id
                    part = freeze.part_folder(final)
                    built.append([part, final, []])
                    built[-1][2] = _build(part, final, home, recipe, presets.get(name), look, template)
            if not dry_run:
                for part, final, _ in built:
                    store.replace(part, final)
                    placed.append((part, final))
        finally:
            if len(placed) < len(built):  # all or none: a dry run, or something failed
                for part, final in placed:
                    store.replace(final, part)
                for part, _, _ in built:
                    freeze.discard(part)
    return [(final.name, lines) for _, final, lines in built]

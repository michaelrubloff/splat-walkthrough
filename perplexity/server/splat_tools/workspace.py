import json
from pathlib import Path
import re
from . import config, jobs


STEPS = {"project": "start_project", "survey": "survey_scan", "walk_plan": "submit_walk_plan",
         "walk_checks": "check_walk", "preview": "render_preview", "master": "render_master",
         "script": "submit_script", "voice": "speak_script", "bed": "build_bed", "mix": "mix",
         "effects": "submit_effects", "fx_checks": "check_effects"}


def root():
    return Path(config.load()["workspace"]).resolve()


def named(name):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", name) or Path(name).is_reserved():
        raise ValueError("Project names use letters, numbers, hyphens and underscores.")
    folder = root()
    p = (folder / name).resolve()
    if p.parent != folder:
        raise ValueError("Choose a project inside the workspace.")
    samples = folder / "samples"
    sample = (samples / name).resolve()
    if not p.exists() and sample.parent == samples and (sample / "src/scene.json").is_file():
        return sample
    return p


def projects():
    folder = root()
    return sorted({p.name for parent in (folder, folder / "samples") if parent.is_dir()
                   for p in parent.iterdir() if not p.name.startswith(".")
                   and (p / "src/scene.json").is_file() and p.resolve().parent == parent})


def select(project):
    p = named(project.name)
    if not p.is_dir() or p != project.resolve():
        raise ValueError("Choose an existing workspace project.")
    with jobs.transaction():
        f = root() / "current.txt"
        tmp = f.with_suffix(".tmp")
        tmp.write_text(p.name, encoding="utf-8")
        tmp.replace(f)


def current():
    f = root() / "current.txt"
    if f.is_file():
        p = named(f.read_text(encoding="utf-8").strip())
        if p.is_dir():
            return p
    return None


def state(project):
    f = project / "perplexity_state.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}


def set_state(folder, **kv):
    with jobs.transaction():
        s = state(folder)
        s.update(kv)
        config.write_json(folder / "perplexity_state.json", s)


def require(project, *done):
    s = state(project) if project else {}
    for step in ("project", *done):
        if not s.get(step):
            return f"Call {STEPS[step]} first."
    return None

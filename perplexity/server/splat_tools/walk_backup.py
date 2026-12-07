"""Keep the plan and the outputs written by the plan writer and camera checks."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from . import config, jobs, workspace


ARCHIVE = workspace.PASSING_WALK
FLAGS = workspace.PASSING_FLAGS
FILES = ("perplexity_plan.json", "src/blocking.ts", "tools/subjects.json", "tools/out/timeline.json",
         "tools/out/places.json", "src/generated/afdepth.json", "tools/out/focus_center.json",
         "tools/out/focuscheck.png", "tools/out/qa_path.png")
STATE_KEYS = workspace.WALK_KEYS


def save(project):
    with TemporaryDirectory(dir=project) as temp:
        pending = Path(temp) / ARCHIVE
        with ZipFile(pending, "w", ZIP_DEFLATED) as archive:
            for name in FILES:
                if (project / name).is_file():
                    archive.write(project / name, name)
        pending.replace(project / ARCHIVE)
        # set_state records the flags beside the archive, and again when a later render finishes on this walk.
        workspace.set_state(project, walk_checks=True)


def restore(project):
    with jobs.edit(), TemporaryDirectory(dir=project) as temp:
        with ZipFile(project / ARCHIVE) as archive:
            flags = json.loads((project / FLAGS).read_text(encoding="utf-8"))
            for name in FILES:
                if name in archive.namelist():
                    archive.extract(name, temp)
        # Publish the saved flags only after every file is back in place. An interrupted restore can be retried.
        workspace.set_state(project, walk_checks=False, master=False, fx_checks=False, preview=False)
        for name in FILES:
            saved = Path(temp) / name
            target = project / name
            if saved.is_file():
                target.parent.mkdir(parents=True, exist_ok=True)
                saved.replace(target)
            else:
                target.unlink(missing_ok=True)
        state = {k: v for k, v in workspace.state(project).items() if k not in STATE_KEYS}
        config.write_json(project / "perplexity_state.json", {**state, **flags})

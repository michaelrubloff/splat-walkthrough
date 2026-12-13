"""Keep the plan and the outputs written by the plan writer and camera checks."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from . import config, jobs, workspace
from .doorway import FAR_FILES, link_or_copy, publish, published_scan, read


ARCHIVE = workspace.PASSING_WALK
FLAGS = workspace.PASSING_FLAGS
SCAN = "perplexity_passing_walk.ply"
FILES = ("perplexity_plan.json", "src/blocking.ts", "tools/subjects.json", "tools/out/timeline.json",
         "tools/out/places.json", "src/generated/afdepth.json", "tools/out/focus_center.json",
         "tools/out/focuscheck.png", "tools/out/qa_path.png")
STATE_KEYS = workspace.WALK_KEYS


def save(project):
    with TemporaryDirectory(dir=project) as temp:
        stage = Path(temp)
        pending = stage / ARCHIVE
        paths, remove = [], []
        with ZipFile(pending, "w", ZIP_DEFLATED) as archive:
            if read(project / "perplexity_plan.json").get("portals"):
                scene = read(project / "src/scene.json")
                scan = published_scan(scene)
                archive.writestr("doorway.json", json.dumps({k: scene[k] for k in ("places", "portals")}))
                link_or_copy(project / scan, stage / SCAN)
                paths.append(SCAN)
            else:
                remove.append(SCAN)
            for name in (*FILES, "perplexity_effects.json", *FAR_FILES):
                # scene.raw regenerates this large cache from the restored scan.
                if name != "tools/out/splats_1.npy" and (project / name).is_file():
                    archive.write(project / name, name)
        publish(project, stage, [*paths, ARCHIVE], remove)
        # set_state records the flags beside the archive, and again when a later render finishes on this walk.
        workspace.set_state(project, walk_checks=True)


def restore(project):
    with jobs.edit(), TemporaryDirectory(dir=project) as temp:
        with ZipFile(project / ARCHIVE) as archive:
            flags = json.loads((project / FLAGS).read_text(encoding="utf-8"))
            stage = Path(temp)
            paths, remove = [], []
            for name in (*FILES, "perplexity_effects.json", *FAR_FILES):
                if name in archive.namelist():
                    archive.extract(name, stage)
                    paths.append(name)
                else:
                    remove.append(name)
            stored = read(stage / "perplexity_plan.json")
            scene_path = "src/scene.json"
            scene = read(project / scene_path) if (project / scene_path).exists() else {}
            current = published_scan(scene) if scene.get("portals") else None
            if "doorway.json" in archive.namelist():
                scene.update(json.loads(archive.read("doorway.json")))
                scan = published_scan(scene)
                if (project / scan).exists() and scan != current:
                    raise ValueError("The restored doorway would overwrite an unrelated scan.")
                if scan in archive.namelist():
                    archive.extract(scan, stage)  # Earlier doorway backups embedded the PLY.
                else:
                    link_or_copy(project / SCAN, stage / scan)
                paths.append(scan)
                if scan != current and current:
                    remove.append(current)
            elif stored.get("portals"):
                # Older archives relied on the doorway still being published.
                if current != f"public/{stored['portals']['place']}.ply" or not (project / current).is_file():
                    raise ValueError("This older backup lacks the doorway scan. Call add_doorway to reconnect it.")
            elif current:
                del scene["places"], scene["portals"]
                remove.append(current)
            if current or "doorway.json" in archive.namelist():
                config.write_json(stage / scene_path, scene)
                paths.append(scene_path)
        state = {k: v for k, v in workspace.state(project).items() if k not in STATE_KEYS}
        if current or stored.get("portals") or "effects" in state:
            state.update(effects=bool(stored.get("effects")), fx_stills=False)
        config.write_json(stage / "perplexity_state.json", {**state, **flags})
        publish(project, stage, [*paths, "perplexity_state.json"], remove)

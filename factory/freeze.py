"""Copy a film project so that no later edit of the film can reach the copy. Only the scans are hard links: nothing
ever writes them, while some other files in public/ (the sound) are rewritten in place."""
import datetime
import hashlib
import os
import re
import shutil
import subprocess
from pathlib import Path

import scans
import store
from store import FactoryError
import deps
from project_files import starter_entries

SCAN_TYPES = {".ply", ".spz", ".sog", ".splat", ".ksplat", ".lcc", ".lcc2"}
NODE_TIMEOUT = 600


def run_node(project, script, *args):
    """Run one of the project's own scripts and return what it printed."""
    try:
        result = subprocess.run(["node", f"scripts/{script}.mts", *map(str, args)], cwd=project, capture_output=True,
                                encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL, timeout=NODE_TIMEOUT)
    except FileNotFoundError as exc:
        raise FactoryError("node was not found on the PATH") from exc
    except subprocess.TimeoutExpired as exc:
        raise FactoryError(f"scripts/{script}.mts did not finish in {NODE_TIMEOUT} s") from exc
    if result.returncode:
        said = [line for line in (result.stdout + "\n" + result.stderr).splitlines() if line.strip()]
        told = [line for line in said if re.match(r"(\w*Error\b.*:|FAIL)", line)] or said[-3:]
        raise FactoryError(f"scripts/{script}.mts failed: " + " | ".join(line.strip()[:300] for line in told[:3]))
    return result.stdout


def _walk(root):
    """Every file under root. A link is refused: a copy that follows one could change later."""
    if deps.is_link(root):
        raise FactoryError(f"{root} is a link. A frozen copy needs the real files")
    if root.is_dir():
        for entry in sorted(root.iterdir()):
            yield from _walk(entry)
    elif root.is_file():
        yield root


def project_file_list(project):
    """The files to copy, relative to the project."""
    files = []
    for relative in starter_entries(project):
        path = project / relative
        if deps.is_link(path):
            raise FactoryError(f"{path} is a link. A frozen copy needs the real files")
        if path.is_dir():
            # os.walk lists a linked folder but does not enter it, so it would be lost without a word.
            linked = [p for p in path.iterdir() if p.is_dir() and deps.is_link(p) and p.name not in ("out", "__pycache__")]
            if linked:
                raise FactoryError(f"{linked[0]} is a link. A frozen copy needs the real files")
        else:
            files.append(relative)
    files += [path.relative_to(project) for path in _walk(project / "src/generated")]
    files += [path.relative_to(project) for path in _walk(project / "public") if path.suffix.lower() not in SCAN_TYPES]
    return files


def source_hashes(project):
    """Each file that freeze copies, with its hash. What a render writes (tools/out) is not among them, nor the scans,
    which have their own check."""
    return {path.as_posix(): hashlib.sha256((project / path).read_bytes()).hexdigest() for path in project_file_list(project)}


def freeze(project, dest):
    """Fill the new folder dest. The caller builds in a .part- folder and renames it, so half a copy is never used."""
    named = scans.film_files(project)
    dest.mkdir(parents=True)
    for relative in project_file_list(project):
        target = dest / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(project / relative, target)
    (dest / "public").mkdir(exist_ok=True)
    for name in named:
        try:
            os.link(os.path.realpath(project / "public" / name), dest / "public" / name)
        except OSError as exc:
            raise FactoryError(f"{name} could not be hard-linked ({exc.strerror or exc}). The factory home and the scan must be "
                               "on one drive: set SPLAT_FACTORY to a folder there") from exc
    # The skill's own core, as for a film made from the starter: the tools find the skill's settings and checks by it.
    now = datetime.datetime.now().isoformat(timespec="seconds")
    (dest / ".forked_from").write_text(f"{store.SKILL / 'core'}\n{now}\nengine: hyperframes\n", encoding="utf-8", newline="\n")


def link_engine(project, final, download=False):
    """Link the shared engine install into a project that will be renamed to `final`, and record it under that name."""
    try:
        place = deps.store_path()
        install = deps.install_folder(project, place)
        if not deps.is_complete(install):
            if not download:
                raise FactoryError("this shot's engine is not installed on this machine, and the queue never downloads one. Run: "
                                   f"python -I tools/deps.py install <a project of the same version>")
            deps.install(project)
        with deps.store_lock(place):
            deps.link_project(install, project)
            deps._record_user(install, final)
    except deps.DepsError as exc:
        raise FactoryError(str(exc)) from exc


def part_folder(final):
    """A new staging folder beside `final`."""
    final.parent.mkdir(parents=True, exist_ok=True)
    part = final.parent / f".part-{os.getpid()}-{final.name}"
    if os.path.lexists(part):
        raise FactoryError(f"{part} is left from an earlier run. Move it away first")
    part.mkdir()
    return part


def discard(part):
    """Remove a staging folder this run made. Engine links go first, as links. A file that resists stays."""
    try:
        deps.remove_node_modules(part / "project")
    except (OSError, deps.DepsError):
        return
    shutil.rmtree(part, ignore_errors=True)

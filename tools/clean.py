"""Report, and with --apply delete, what a scan project can make again: its node_modules, the image sequences of
renders, the caches the tools rebuild by themselves, and draft renders. Without --apply nothing is deleted.

usage: python -I <skill>/tools/clean.py <project> [<project> ...] [--deps] [--frames] [--caches] [--drafts] [--all]
                                        [--older-than DAYS] [--apply] [--json]
       python -I <skill>/tools/clean.py --under <folder> [the same options]
       python -I <skill>/tools/clean.py --shared-caches [--older-than DAYS] [--apply] [--json]

  <project>  a project folder: package.json and src/motion.ts, as tools/new_scan.py makes it
  --under    every project in this folder and the folders below it. node_modules, .git, public, links, skill
             folders and the review window's test fixtures are not searched
  --deps     node_modules. A project that shares an install (tools/deps.py) loses only its links and its own cache;
             the shared install is never touched (tools/deps.py prune removes installs no project uses)
  --frames   image sequences: a folder below out/ or tools/out/ with 20 or more .png, .jpg, .jpeg or .exr files of
             one name and one step of number (f00000.png, f00001.png, ...) loses those frames, and its other files
             stay, numbered photographs and stills among them. Survey views (out/ or tools/out/ sv*, survey*)
             are kept
  --caches   what the tools make again by themselves: local splat caches, the bundle cache (node_modules/.cache),
             the HyperFrames and PlayCanvas page builds, the review window's decoded scan, reduced preview copies of
             a scan (tools/previewscan.py), __pycache__
  --shared-caches  separately list the decoded captures in SPLAT_CACHE or ~/splat-cache. Only complete entries
             with scene.py's matching manifest qualify. Without an age limit this selects every such entry.
  --older-than DAYS  only with --caches or --shared-caches. Keep an item if any file in it was modified in
             the last DAYS times 24 hours. Each cache folder counts as one item, each loose file separately.
             Use the folder time for an empty folder. Skip links and unreadable items. Reading a file need
             not change its times, so for scene.py entries use the last open recorded in the manifest.
  --drafts   draft, metering and comparison renders and the check images in tools/out and review/out
  --all      all four
  --apply    delete what the options name; it needs at least one of them
  --json     the report as JSON

With no category the report lists all four and deletes nothing. Each row says what makes it again: a file or
folder is in a row only when the code that writes it is known (RULES below). Never deleted: public/ (the scan, a
screen's frames, the voice and the sound bed), the files in out/ itself (masters, deliveries, subtitles, stills),
versions/, src/, scripts/, tools/*.py, tts/ (voice takes), vendor/, README.md, STATE.md, the package files, the
review window's notes and history, the .venv-tts link, every file in tools/out that no row names (the walk's JSON,
the clearance map, the patches, the render logs preflight reads), and a scan file anywhere that has no other hard
link, except a copy that tools/previewscan.py made and marked. What else is large in out/, tools/out/ and review/out/ is listed as kept. A file with another hard link (the
scan in hyperframes/, a screen's frames there) frees nothing and counts as 0. Links are removed as links; nothing
is deleted through one.
Exit code 1 if something could not be deleted (a render or the review window may have it open: run it again when
they have stopped), 2 for a wrong argument. Runs on Windows, macOS and Linux.
"""
import argparse
import json
import os
import re
import shlex
import stat
import sys
import time
from collections import namedtuple
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import deps  # noqa: E402

WINDOWS = sys.platform == "win32"
DAY_NS = 86400 * 10**9
CATEGORIES = ("deps", "frames", "caches", "drafts")
FRAME_EXT = {".png", ".jpg", ".jpeg", ".exr"}
MIN_FRAMES = 20
FRAME_BASES = ("out", "tools/out")  # a sequence is a folder below one of these, never the folder itself
SURVEY = re.compile(r"(sv|survey)", re.I)  # tools/out/sv... (out/survey... in older projects): survey views
SCAN_EXT = {".ply", ".spz", ".splat", ".ksplat", ".sog", ".lcc", ".lcc2"}  # keep a scan with no other hard link
LISTED = ("out", "tools/out", "review/out")  # what else is large in these is reported as kept
KEPT_MIN_BYTES = 50 * 10**6
# first parts of a project path that are never deleted, whatever a rule says
NEVER = {"public", "src", "scripts", "versions", "tts", "vendor", ".git", ".venv-tts"}
# folders of a project that hold no __pycache__ worth a walk, and folders --under does not search in a project
NO_PYCACHE = NEVER | {"node_modules", "out", "review", "hyperframes"}
NO_PYCACHE_ANYWHERE = {"out", ".git", "node_modules"}
NOT_SEARCHED_IN_PROJECT = NEVER | {"node_modules", "out", "review", "hyperframes", "tools"}
NOT_SEARCHED = {"node_modules", ".git", "public", "__pycache__"}

# What a project can make again, and what makes it: (category, folder in the project, entry name, file or dir,
# what it is, what makes it again, a file the project must have for the row to apply). Each row was read from the
# code that writes it.
Rule = namedtuple("Rule", "category folder pattern kind what recreated needs")
RULES = (
    Rule("caches", "tools/out", r"splats(_\d+)?\.npy", "file", "tools/out/splats*.npy (old local splat cache)",
         "tools/scene.py decodes the scan again if needed, now normally in the shared cache", None),
    Rule("caches", "node_modules", r"\.cache", "dir", "node_modules/.cache (Remotion's bundle cache)",
         "the next Remotion render or Studio start bundles again (the project's own cache: tools/deps.py)", None),
    Rule("caches", "", r"hyperframes", "dir", "hyperframes/ (the HyperFrames composition and its state)",
         "node scripts/hf-build.mts, which tools/hf_render.py runs before every render", "scripts/hf-build.mts"),
    Rule("caches", "tools/out", r"playcanvas", "dir", "tools/out/playcanvas/ (the PlayCanvas page)",
         "scripts/pc-render.mts builds it at every render (tools/pc_render.py)", "scripts/pc-render.mts"),
    Rule("caches", "review/out/scan-cache", r".+\.swscan(\.[\w-]+\.part)?", "file",
         "review/out/scan-cache/ (the review window's decoded scan)",
         "the review window saves it again when it next opens the project (review/src/scanCache.mts)", None),
    Rule("drafts", "tools/out", r"pv\.(mp4|png)", "file", "tools/out/pv.mp4, pv.png (the route-check draft)",
         "the draft render and its contact sheet: the first two commands in ENGINE.md", None),
    Rule("drafts", "tools/out", r"meter\.mp4", "file", "tools/out/meter.mp4 (the metering render)",
         "the metering render in ENGINE.md; tools/exposure.py read it to write src/generated/exposure.json", None),
    Rule("drafts", "tools/out", r"setup_check\.mp4", "file", "tools/out/setup_check.mp4 (the setup render test)",
         "tools/setup.py --scan", None),
    Rule("drafts", "tools/out", r"start_v\d+\.mp4", "file", "tools/out/start_v<N>.mp4 (a fix's comparison starts)",
         "the ffmpeg cuts in stages/5-fixes.md, from the masters in out/", None),
    Rule("drafts", "tools/out", r"fixplan-[0-9a-f]{32}", "dir", "tools/out/fixplan-*/ (a fix's comparison starts)",
         "the commands tools/fixplan.py prints, from the masters in out/", None),
    Rule("drafts", "tools/out/shotqa", r".+_(sheet|dips|t\d+\.\d{3})\.png", "file",
         "tools/out/shotqa/ (contact sheets and stills of the checks)", "tools/shotqa.py <video>", None),
    Rule("drafts", "tools/out/gfx", r"gfxstills_\w+", "dir", "tools/out/gfx/gfxstills_*/ (a stopped run's work)",
         "nothing needs it: tools/gfxstills.py deletes its work folder when it finishes", None),
    Rule("drafts", "tools/out", r"capture", "dir", "tools/out/capture/ (the views that match the capture's photos)",
         "tools/capture.py pairs, from capture/capture.json", "tools/capture.py"),
    Rule("drafts", "review/out", r"preview_v\d+(\.raw)?\.mp4", "file",
         "review/out/preview_v<N>.mp4 (the review window's drafts)", "the review window's Preview render", None),
)
PYCACHE = ("__pycache__/ (Python's compiled tools)", "Python writes it again when the tools run")
FRAMES = ("a render with --png (tools/hf_render.py, tools/pc_render.py) or --sequence (npx remotion render); "
          "the frames showed the walk as it was then")
DEPS = "the skill's tools/deps.py install <project> (links the shared install; --local runs npm ci)"


def stop(msg):
    print(f"clean: {msg}", file=sys.stderr)
    raise SystemExit(2)


def fwd(path):
    return str(path).replace("\\", "/")


def size_text(n):
    if n < 1000:
        return f"{n} B"
    if n < 10**6:
        return f"{n / 1e3:.0f} KB"
    if n < 10**9:
        return f"{n / 1e6:.1f} MB"
    return f"{n / 1e9:.2f} GB"


def lstat_link(path):
    """os.lstat and whether the path is a link, in one system call: the same test as deps.is_link (a symbolic link,
    or on Windows a junction or other reparse point)."""
    st = os.lstat(path)
    link = stat.S_ISLNK(st.st_mode) or bool(WINDOWS and getattr(st, "st_file_attributes", 0)
                                            & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    return st, link


def real_subfolders(entries):
    """The entries that are real folders, not links to one (a junction passes os.scandir's is_dir test)."""
    for e in entries:
        if e.is_dir(follow_symlinks=False):
            try:
                st, link = lstat_link(e.path)
            except OSError:
                continue
            if not link and stat.S_ISDIR(st.st_mode):
                yield e


def is_project(folder):
    return (Path(folder) / "package.json").is_file() and (Path(folder) / "src" / "motion.ts").is_file()


def through_link(path):
    """Check the path from the top down so even a link above a named root stops a delete."""
    return any(deps.is_link(p) for p in (*reversed(path.parents), path))


def is_skill(folder):
    # the skill's own page, named in two parts so that the doc check for quoted section names passes over this line
    page, starter = Path(folder) / ("SKILL" + ".md"), Path(folder) / "core" / "src" / "motion.ts"
    return page.is_file() and starter.is_file()


def is_fixture(folder):
    parts = [p.lower() for p in Path(folder).parts]
    return any(parts[i:i + 3] == ["review", "test", "fixtures"] for i in range(len(parts) - 2))


def real_folder(project, relative):
    """The project's folder at `relative` when it and every folder on the way are real folders (no link), or None."""
    folder = Path(project)
    for part in Path(relative).parts:
        folder = folder / part
        try:
            st, link = lstat_link(folder)
        except OSError:
            return None
        if link or not stat.S_ISDIR(st.st_mode):
            return None
    return folder


def deletable(project, path):
    """True when `path` may be deleted: it is inside the project folder, not the folder itself and not in a part that
    is never deleted (NEVER), every folder from the project down to the one that holds it is a real folder (no link
    on the way), and that folder resolves inside the project. `path` itself may be a link: it goes as a link."""
    project, path = Path(os.path.abspath(project)), Path(os.path.abspath(path))
    try:
        parts = path.relative_to(project).parts
    except ValueError:
        return False
    if not parts or ".." in parts or parts[0].lower() in NEVER:
        return False
    holder = real_folder(project, Path(*parts[:-1])) if len(parts) > 1 else project
    if holder is None:
        return False
    if through_link(project):
        return False
    ancestor = Path(os.path.realpath(holder))
    for _ in parts[:-1]:
        ancestor = ancestor.parent
    return deps.same_place(ancestor, project)


def is_only_scan(path, st):
    return st.st_nlink <= 1 and Path(path).suffix.lower() in SCAN_EXT


def measure(paths, skip=frozenset()):
    """What deleting these files and folders would free, without following a link: bytes, files, files with another
    hard link outside what is deleted (they free nothing), scan files with no other link (never deleted). A file
    whose every name is among the deleted ones is counted once."""
    m = {"bytes": 0, "files": 0, "linked": 0, "scans": []}
    names = {}  # (device, inode) -> [names seen here, names in all, size]: files with several hard links
    stack = [str(p) for p in paths]
    while stack:
        path = stack.pop()
        if os.path.normcase(path) in skip:
            continue
        try:
            st, link = lstat_link(path)
        except OSError:
            continue
        if link:
            continue
        if stat.S_ISDIR(st.st_mode):
            try:
                with os.scandir(path) as it:
                    stack.extend(e.path for e in it)
            except OSError:
                pass
            continue
        m["files"] += 1
        if is_only_scan(path, st):
            m["scans"].append(Path(path))
        elif st.st_nlink > 1:
            seen = names.setdefault((st.st_dev, st.st_ino), [0, st.st_nlink, st.st_size])
            seen[0] += 1
        else:
            m["bytes"] += st.st_size
    for here, in_all, size in names.values():
        if here >= in_all:  # every name of this file goes: its bytes are freed, once
            m["bytes"] += size
        else:
            m["linked"] += here
    return m


def delete_file(path):
    try:
        os.unlink(path)
    except PermissionError:
        # Windows will not delete a read-only file (npm leaves some): make it writable and try once more. Not
        # elsewhere, where the folder's rights decide, and not a file with another hard link, whose rights are
        # shared with the name that stays.
        if not WINDOWS or os.lstat(path).st_nlink > 1:
            raise
        os.chmod(path, stat.S_IWRITE)
        os.unlink(path)


def remove(path, failures):
    """Delete a file or folder, never through a link: a link is removed as a link, a folder is emptied from inside.
    A scan file with no other hard link stays. Returns True when the path is gone; what could not go is added to
    `failures` and the rest still goes."""
    try:
        st, link = lstat_link(path)
    except FileNotFoundError:
        return True
    except OSError as exc:
        failures.append((Path(path), str(exc)))
        return False
    try:
        if link:
            deps.remove_link(path)
            return True
        if not stat.S_ISDIR(st.st_mode):
            if is_only_scan(path, st):
                return False
            delete_file(path)
            return True
        with os.scandir(path) as it:
            children = [e.path for e in it]
        gone = all([remove(child, failures) for child in children])
        if gone:
            os.rmdir(path)
        return gone
    except (OSError, deps.DepsError) as exc:
        failures.append((Path(path), str(exc)))
        return False


def rule_rows(project):
    rows = []
    for rule in RULES:
        if rule.needs and not (project / rule.needs).is_file():
            continue
        folder = real_folder(project, rule.folder)
        if folder is None:
            continue
        found = []
        try:
            with os.scandir(folder) as it:
                entries = sorted(it, key=lambda e: e.name)
        except OSError:
            continue
        for e in entries:
            if not re.fullmatch(rule.pattern, e.name):
                continue
            try:
                st, link = lstat_link(e.path)
            except OSError:
                continue
            if link or (stat.S_ISDIR(st.st_mode) == (rule.kind == "dir")):
                found.append(Path(e.path))
        if found:
            rows.append({"category": rule.category, "what": rule.what, "recreated": rule.recreated, "paths": found,
                         "items": len(found)})
    return rows


def pycache_row(project):
    found, stack = [], [project]
    while stack:
        folder = stack.pop()
        try:
            with os.scandir(folder) as it:
                entries = list(it)
        except OSError:
            continue
        for e in real_subfolders(entries):
            if e.name == "__pycache__":
                found.append(Path(e.path))
            elif not ((folder == project and e.name.lower() in NO_PYCACHE) or e.name in NO_PYCACHE_ANYWHERE
                      or e.name.startswith(".venv") or (Path(e.path) / "pyvenv.cfg").is_file() or is_project(e.path)):
                stack.append(Path(e.path))
    if not found:
        return None
    return {"category": "caches", "what": PYCACHE[0], "recreated": PYCACHE[1], "paths": sorted(found),
            "items": len(found)}


FRAME_NAME = re.compile(r"(.*?)(\d+)")


def sequences(names):
    """The file names that belong to an image sequence: MIN_FRAMES or more with one prefix, one extension and one
    width of number, whose numbers go up by one step (1 for a render, 10 for every tenth frame). A folder of
    numbered photographs or approved stills (lobby_1.jpg, staircase2.png, approved_v3.png) is not one."""
    groups = {}
    for name in names:
        stem, ext = os.path.splitext(name)
        match = FRAME_NAME.fullmatch(stem)
        if match and ext.lower() in FRAME_EXT:
            groups.setdefault((match.group(1), ext.lower(), len(match.group(2))), []).append((int(match.group(2)), name))
    found = []
    for members in groups.values():
        if len(members) < MIN_FRAMES:
            continue
        numbers = sorted(n for n, _ in members)
        steps = [b - a for a, b in zip(numbers, numbers[1:])]
        step = max(set(steps), key=steps.count)
        if step > 0 and steps.count(step) >= 0.9 * len(steps):
            found += [name for _, name in members]
    return found


def frame_rows(project, claimed):
    """A row for each folder below out/ or tools/out/ that holds an image sequence (sequences)."""
    rows = []
    for base in FRAME_BASES:
        top = real_folder(project, base)
        if top is None:
            continue
        stack = [top]
        while stack:
            folder = stack.pop()
            try:
                with os.scandir(folder) as it:
                    entries = sorted(it, key=lambda e: e.name)
            except OSError:
                continue
            entries = [e for e in entries if os.path.normcase(e.path) not in claimed]
            for e in real_subfolders(entries):
                survey = folder == top and SURVEY.match(e.name)
                if not survey and not is_project(e.path):
                    stack.append(Path(e.path))
            frames = []
            if folder != top:
                files = [e.name for e in entries if not e.is_symlink() and not e.is_dir(follow_symlinks=False)]
                frames = [folder / name for name in sequences(files)]
            if frames:
                rows.append({"category": "frames", "what": f"{folder.relative_to(project).as_posix()}/ "
                             f"({len(frames)} numbered frames)", "recreated": FRAMES, "paths": frames,
                             "items": len(frames), "folder": folder})
    return sorted(rows, key=lambda r: r["what"])


def deps_row(project):
    nm = project / "node_modules"
    if not os.path.lexists(nm):
        return None
    if deps.is_link(nm):
        kind = "one link to a folder elsewhere: only the link goes"
    elif deps.shared_install(project) and not deps.own_packages(project):
        kind = "links to the shared install and the project's own files: the install stays"
    elif nm.is_dir():
        kind = "the project's own packages"
    else:
        return None
    return {"category": "deps", "what": f"node_modules ({kind})", "recreated": DEPS, "paths": [nm], "items": 1}


def kept_reason(relative, is_dir):
    parts = relative.split("/")
    name = parts[-1]
    if parts[0] == "out" and not is_dir:
        return "out/ holds the masters and deliveries: never removed"
    if is_dir and relative in (f"out/{name}", f"tools/out/{name}") and SURVEY.match(name):
        return "survey views: later stages read them"
    if relative == "review/out/history":
        return "the review window's undo history"
    return "not known to be regenerable"


def kept_rows(project, claimed):
    """What is large in out/, tools/out/ and review/out/ and no row deletes."""
    kept = []
    for base in LISTED:
        top = real_folder(project, base)
        if top is None:
            continue
        try:
            with os.scandir(top) as it:
                entries = sorted(it, key=lambda e: e.name)
        except OSError:
            continue
        for e in entries:
            if os.path.normcase(e.path) in claimed or (e.is_dir(follow_symlinks=False) and is_project(e.path)):
                continue
            m = measure([e.path], claimed)
            if m["bytes"] >= KEPT_MIN_BYTES:
                relative = Path(e.path).relative_to(project).as_posix()
                why = kept_reason(relative, e.is_dir(follow_symlinks=False))
                kept.append({"path": relative, "bytes": m["bytes"], "why": why})
    return kept


def old_enough(path, cutoff):
    """Every file must be old enough. Directory times alone miss writes to files deeper in the tree."""
    stack = [path]
    try:
        while stack:
            current = stack.pop()
            st, link = lstat_link(current)
            if link:
                return False
            if stat.S_ISDIR(st.st_mode):
                children = list(current.iterdir())
                if children:
                    stack.extend(children)
                    continue
            if st.st_mtime_ns > cutoff:
                return False
    except OSError:
        return False
    return True


ENTRY = re.compile(r"splats-v([1-9]\d*)-([1-9]\d*)-([0-9a-f]{64})")


def splat_manifest(root, entry):
    """Only the two ordinary files published together by scene.py. No paths come from the manifest."""
    match = ENTRY.fullmatch(entry.name)
    if not match or through_link(root) or deps.is_link(entry):
        return None
    try:
        if not entry.is_dir() or not os.path.samefile(entry.resolve().parent, root):
            return None
        if set(os.listdir(entry)) != {"manifest.json", "splats.npy"}:
            return None
        for name in ("splats.npy", "manifest.json"):
            st, link = lstat_link(entry / name)
            if link or not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                return None
            if name == "manifest.json" and st.st_size > 4096:
                return None
        info = json.loads((entry / "manifest.json").read_bytes())
        numbers = ("schema", "size", "made_ns", "last_used_ns", "rows")
        if not isinstance(info, dict) or any(type(info.get(k)) is not int for k in numbers):
            return None
        if (info.get("made_by") == "scene.raw" and info.get("digest") == match[3]
                and str(info["schema"]) == match[1] and str(info["size"]) == match[2]
                and 0 < info["made_ns"] <= info["last_used_ns"] and info["rows"] >= 0):
            return info
    except (OSError, ValueError, RecursionError):
        pass
    return None


def splat_rows(root, cutoff, category):
    rows = []
    if root is None or deps.is_link(root) or not root.is_dir():
        return rows
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return rows
    for entry in entries:
        info = splat_manifest(root, entry)
        if info is None or (cutoff is not None and info["last_used_ns"] > cutoff):
            continue
        days = max(0, (time.time_ns() - info["last_used_ns"]) // DAY_NS)
        rows.append({"category": category, "what": f"{entry.name} (last used {days} days ago)",
                     "recreated": "tools/scene.py decodes the scan on the next open", "paths": [entry],
                     "items": 1, "manifest": info})
    return rows


PREVIEWS = "review/out/preview-scans"
PREVIEW_MARK = b"comment splat-walkthrough preview copy, not for final renders\n"


def preview_copy(path):
    """The files of a reduced copy that tools/previewscan.py finished: a PLY with its mark and a record that fits it,
    neither a link nor shared with another name. Anything else in that folder is somebody's scan, and stays."""
    path = Path(path)
    note = path.with_name(path.name + ".json")
    try:
        for part in (path, note):
            st, link = lstat_link(part)
            if link or not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                return None
        with path.open("rb") as f:
            head = f.read(512)
        record = json.loads(note.read_bytes()) if note.stat().st_size <= 4096 else None
        if (head.startswith(b"ply\n") and PREVIEW_MARK in head.split(b"element ", 1)[0] and isinstance(record, dict)
                and record.get("format") == "splat-walkthrough-preview-scan"
                and record.get("bytes") == path.stat().st_size):
            return [path, note]
    except (OSError, ValueError, RecursionError):
        pass
    return None


def file_bytes(paths):
    return sum(os.lstat(p).st_size for p in paths if os.path.lexists(p))


def preview_row(project, cutoff):
    folder = real_folder(project, PREVIEWS)
    if folder is None:
        return None
    try:
        names = sorted(p for p in folder.iterdir() if p.suffix.lower() == ".ply")
    except OSError:
        return None
    copies = [c for c in map(preview_copy, names) if c and (cutoff is None or old_enough(c[0], cutoff))]
    if not copies:
        return None
    paths = [p for c in copies for p in c]
    return {"category": "caches", "what": f"{PREVIEWS}/ (reduced copies of a scan, for looking only)",
            "recreated": "tools/previewscan.py", "paths": paths, "items": len(copies), "previews": copies,
            "bytes": file_bytes(paths), "files": len(paths), "linked": 0, "scans": []}


def plan(project, cats, cutoff=None):
    """The rows of the categories in `cats` for one project, and what stays. Only what was asked for is looked at:
    a --deps run does not walk the renders, and a --drafts run does not walk node_modules. What else is large is
    listed only by the full report (all four categories), which is the one that has looked at everything."""
    if cats == ["shared-caches"]:
        rows = splat_rows(project, cutoff, "shared-caches")
        for row in rows:
            row.update(measure(row["paths"]))
        return rows, []
    rows = [r for r in rule_rows(project) if r["category"] in cats]
    if "caches" in cats:
        py = pycache_row(project)
        if py:
            rows.append(py)
        if cutoff is not None:
            for row in rows:
                row["paths"] = [p for p in row["paths"] if old_enough(p, cutoff)]
                row["items"] = len(row["paths"])
                row["cutoff"] = cutoff
            rows = [r for r in rows if r["paths"]]
        rows += splat_rows(real_folder(project, "tools/out"), cutoff, "caches")
        previews = preview_row(project, cutoff)
        if previews:
            rows.append(previews)
    claimed = {os.path.normcase(str(p)) for r in rows for p in r["paths"]}
    nm = deps_row(project) if "deps" in cats else None
    if nm:
        claimed.add(os.path.normcase(str(nm["paths"][0])))
    if "frames" in cats:
        rows += frame_rows(project, claimed)
        claimed |= {os.path.normcase(str(p)) for r in rows for p in r["paths"]}
    if nm:
        rows.append(nm)  # node_modules/.cache goes with node_modules
        rows = [r for r in rows if not (r["category"] == "caches" and r["what"].startswith("node_modules/"))]
    rows.sort(key=lambda r: CATEGORIES.index(r["category"]))
    for r in rows:
        if "previews" not in r:
            r.update(measure(r["paths"]))
    return rows, (kept_rows(project, claimed) if len(cats) == len(CATEGORIES) else [])


def apply_row(project, row, failures):
    if "cutoff" in row and (through_link(project) or not is_project(project)):
        failures.append((project, "project changed since it was listed"))
        return
    if "previews" in row:
        for copy in row["previews"]:
            if not deletable(project, copy[0]) or preview_copy(copy[0]) != copy:
                failures.append((copy[0], "copy changed since it was listed"))
                continue
            try:
                for path in copy:
                    delete_file(path)
            except OSError as exc:
                failures.append((copy[0], str(exc)))
        return
    if "manifest" in row:
        entry, = row["paths"]
        shared = row["category"] == "shared-caches"
        root = project if shared else real_folder(project, "tools/out")
        if (root is None or (not shared and not deletable(project, entry))
                or splat_manifest(root, entry) != row["manifest"]):
            failures.append((entry, "cache changed since it was listed"))
            return
        try:
            (entry / "splats.npy").unlink()  # leave the manifest intact if a mapping prevents removal
            (entry / "manifest.json").unlink()
            entry.rmdir()
        except OSError as exc:
            failures.append((entry, str(exc)))
        return
    if row["category"] == "deps":
        nm = row["paths"][0]
        if not deletable(project, nm):
            failures.append((nm, "not inside the project folder"))
            return
        if row.get("scans"):  # the only copy of a scan is in there: nothing in node_modules goes until it is out
            failures.append((row["scans"][0], "a scan with no other copy is inside node_modules: move it out first"))
            return
        try:
            deps.remove_node_modules(project)
        except (OSError, deps.DepsError) as exc:
            before = len(failures)
            remove(nm, failures)  # what is left goes file by file, so the report names what could not go
            if len(failures) == before and os.path.lexists(nm):
                failures.append((nm, str(exc)))
        return
    folder = row.get("folder")
    if folder is not None:  # frames: the folder was checked once, the frames are its own files
        if not deletable(project, folder / "frame"):
            failures.append((folder, "not inside the project folder"))
            return
        for path in row["paths"]:
            remove(path, failures)
        try:
            os.rmdir(folder)  # only when the frames were all it held
        except OSError:
            pass
        return
    for path in row["paths"]:
        if deletable(project, path):
            if "cutoff" not in row or old_enough(path, row["cutoff"]):
                remove(path, failures)
            else:
                failures.append((path, "cache changed since it was listed"))
        else:
            failures.append((path, "not inside the project folder"))


def in_skill(path):
    return next((f for f in (Path(path), *Path(path).parents) if is_skill(f)), None)


def find_projects(top):
    """The project folders in `top` and below it: no link is followed, and node_modules, .git, public, skill folders
    and the review window's test fixtures are not searched. `top` itself must be a real folder outside a skill."""
    top = Path(os.path.abspath(top))
    if deps.is_link(top):
        stop(f"--under {fwd(top)} is a link: give the folder it leads to")
    top = Path(os.path.realpath(top))  # a link further up (a home folder on another disk) is the user's own layout
    if in_skill(top):
        stop(f"--under {fwd(top)} is inside the skill folder {fwd(in_skill(top))}: its starter and fixtures are "
             "not projects")
    found, stack = [], [top]
    while stack:
        folder = stack.pop()
        if is_fixture(folder) or is_skill(folder):
            continue
        project = is_project(folder)
        if project:
            found.append(folder)
        try:
            with os.scandir(folder) as it:
                entries = list(it)
        except OSError:
            continue
        for e in real_subfolders(entries):
            if not (e.name in NOT_SEARCHED or e.name.startswith(".venv")
                    or (project and e.name.lower() in NOT_SEARCHED_IN_PROJECT)):
                stack.append(Path(e.path))
    return sorted(found, key=lambda p: os.path.normcase(str(p)))


def check_project(path):
    path = Path(os.path.abspath(path))
    if deps.is_link(path):
        stop(f"{fwd(path)} is a link: give the project folder it leads to")
    path = Path(os.path.realpath(path))  # a link further up (a home folder on another disk) is the user's own layout
    if not path.is_dir():
        stop(f"{fwd(path)}: no such folder")
    for folder in (path, *path.parents):
        if is_skill(folder):
            stop(f"{fwd(path)} is the skill folder, not a project" if folder == path
                 else f"{fwd(path)} is inside the skill folder {fwd(folder)}, not a project")
    if is_fixture(path):
        stop(f"{fwd(path)} is one of the review window's test fixtures, not a project")
    missing = [name for name in ("package.json", "src/motion.ts") if not (path / name).is_file()]
    if missing:
        stop(f"{fwd(path)} is not a project folder: it has no {' and no '.join(missing)} (a project made by "
             "tools/new_scan.py has both)")
    return path


def quoted(arg):
    """One word of a command line that a shell can be given as it is: POSIX rules elsewhere; on Windows, double
    quotes around anything but plain path characters (cmd and PowerShell both read `&`, `(` and spaces)."""
    arg = fwd(arg)
    if not WINDOWS:
        return shlex.quote(arg)
    return arg if re.fullmatch(r"[\w./:\\+=,@~-]+", arg) else '"' + arg.replace('"', '\\"') + '"'


def apply_command(a, cats):
    words = [sys.executable or "python", "-I", Path(__file__).resolve()]
    words += [os.path.abspath(p) for p in a.projects]
    for folder in a.under:
        words += ["--under", os.path.abspath(folder)]
    words += ["--all"] if len(cats) == len(CATEGORIES) else [f"--{c}" for c in cats]
    if a.older_than is not None:
        words += ["--older-than", str(a.older_than)]
    return " ".join(quoted(w) for w in words + ["--apply"])


def row_json(project, row):
    out = {k: row[k] for k in ("category", "what", "items", "bytes", "linked")}
    out["recreated_by"] = row["recreated"]
    out["scans_kept"] = [p.relative_to(project).as_posix() for p in row["scans"]]
    folder = row.get("folder")
    out["paths"] = ([folder.relative_to(project).as_posix()] if folder is not None
                    else [p.relative_to(project).as_posix() for p in row["paths"]])
    if "freed" in row:
        out["freed"] = row["freed"]
    return out


def print_project(res, applied):
    project = res["project"]
    print(f"{project.name}  ({fwd(project)}, {res['engine']})")
    if not res["rows"] and not res["kept"]:
        print("  nothing to remove")
        return
    for row in res["rows"]:
        size = size_text(row["freed"] if applied else row["bytes"])
        notes = []
        n = row["linked"]
        if n:
            notes.append(f"{n} file{'s' if n != 1 else ''} with another hard link: 0 bytes")
        n = len(row["scans"])
        if n:
            notes.append(f"{n} scan file{'s' if n != 1 else ''} with no other link: kept")
        what = "; ".join([row["what"]] + notes)
        print(f"  {row['category']:<7}{row['items']:>7}{size:>11}  {what}")
        print(f"  {'':<7}{'':>7}{'':>11}    made again by: {row['recreated']}")
    for k in res["kept"]:
        print(f"  {'kept':<7}{'':>7}{size_text(k['bytes']):>11}  {k['path']}: {k['why']}")
    total = sum(r["freed"] if applied else r["bytes"] for r in res["rows"])
    print(f"  {'freed' if applied else 'would free'} {size_text(total)}")


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("projects", nargs="*", type=Path)
    ap.add_argument("--under", type=Path, action="append", default=[])
    for category in CATEGORIES:
        ap.add_argument(f"--{category}", action="store_true")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--shared-caches", action="store_true")
    ap.add_argument("--older-than", type=int, metavar="DAYS")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    chosen = [c for c in CATEGORIES if a.all or getattr(a, c)]
    cutoff = None
    if a.shared_caches:
        if chosen or a.projects or a.under:
            stop("--shared-caches is a separate run, without project folders or other categories")
        chosen = ["shared-caches"]
    if a.older_than is not None:
        if a.older_than < 0 or chosen not in (["caches"], ["shared-caches"]):
            stop("--older-than needs nonnegative days and only --caches or --shared-caches")
        cutoff = time.time_ns() - a.older_than * DAY_NS
    if not a.projects and not a.under and not a.shared_caches:
        stop("give a project folder, or --under <folder>")
    if a.apply and not chosen:
        stop("--apply deletes only the categories it is given: add --deps, --frames, --caches, --drafts or --all")
    projects = [check_project(p) for p in a.projects]
    for folder in a.under:
        if not folder.is_dir():
            stop(f"--under {fwd(folder)}: no such folder")
        projects += find_projects(folder)
    if a.shared_caches:
        root = Path(os.path.expanduser(os.environ.get("SPLAT_CACHE") or "~/splat-cache")).absolute()
        if deps.is_link(root):
            stop(f"{root} is a link: give the real cache folder")
        root = Path(os.path.realpath(root))
        projects.append(root)
    seen, unique = {}, []
    for project in projects:
        if a.shared_caches:  # the cache may not exist yet
            unique.append(project)
            continue
        st = project.stat()
        key = st.st_dev, st.st_ino
        if key not in seen or not deps.same_place(project, seen[key]):
            seen[key] = project
            unique.append(project)
    cats = chosen or list(CATEGORIES)

    results, failures = [], []
    for project in unique:
        rows, kept = plan(project, cats, cutoff)
        if a.apply:
            for row in reversed(rows):  # node_modules last
                apply_row(project, row, failures)
            for row in rows:
                left = [p for p in row["paths"] if os.path.lexists(p)]
                left = file_bytes(left) if "previews" in row else measure(left)["bytes"]
                row["freed"] = max(0, row["bytes"] - left)
        engine = "shared splat cache" if a.shared_caches else deps.engine_of(project)
        results.append({"project": project, "engine": engine, "rows": rows, "kept": kept})

    total = sum(r["freed"] if a.apply else r["bytes"] for res in results for r in res["rows"])
    command = None if a.apply else apply_command(a, cats)
    if a.json:
        print(json.dumps({
            "applied": a.apply, "categories": cats,
            "projects": [{"project": fwd(res["project"]), "engine": res["engine"],
                          "rows": [row_json(res["project"], r) for r in res["rows"]], "kept": res["kept"]}
                         for res in results],
            "bytes": total, "failed": [{"path": fwd(p), "error": e} for p, e in failures], "command": command,
        }, indent=1))
    else:
        if not results:
            print("no projects found")
        for res in results:
            print_project(res, a.apply)
        if len(results) > 1:
            print(f"{len(results)} projects: {'freed' if a.apply else 'would free'} {size_text(total)}")
        if failures:
            print(f"\ncould not delete {len(failures)} (a render or the review window may have it open; run this "
                  "again when they have stopped):")
            for path, error in failures[:30]:
                print(f"  {fwd(path)}: {error}")
            if len(failures) > 30:
                print(f"  ... and {len(failures) - 30} more")
        if command and results:
            what = "these categories" if chosen else "all of it (or name the categories: --deps --frames ...)"
            print(f"\nNothing was deleted. To delete {what}:\n  {command}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

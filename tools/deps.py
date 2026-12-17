"""One engine install for every project that uses it. The packages are installed once into a folder on this
machine (default ~/splat-engines), and a project's node_modules is a small folder of links to them, one per
package, so twenty projects of one engine cost one install, not twenty. The headless browser that Remotion downloads
lives in that install too, so it is downloaded once.

A project's node_modules stays a real folder so that what a tool writes there stays the project's own: Remotion keeps
its bundle cache in node_modules/.cache and clears every cache there that is not the running project's, which two
projects sharing one cache folder would do to each other. The links are one per package for the same reason: npm
writes through a link to a folder of packages, and replaces a link to one package ([shared-engine]). To change a
project's packages, give it its own first (`install --local`), then use npm as usual.

Two projects share an install when their package.json, package-lock.json, vendor/ folder and .puppeteerrc.cjs are the
same apart from the package's name: every project made from one version of one adapter. A project whose engine was
updated (tools/engine_sync.py) gets the install that matches its new files, and the old one stays for the projects
that still use it until `prune` removes it.

usage: python -I deps.py install <project> [--local] [--replace] [--store DIR]
       python -I deps.py status [<project> ...] [--store DIR]
       python -I deps.py prune [--apply] [--store DIR]

  install   make the shared install if this machine has none yet (npm ci, once), then fill the project's
            node_modules with links to it. Run it again at any time: it repairs missing links and changes nothing else. --local runs npm ci in the project instead, as before (a project that patches its packages, or a
            file system without links). A project that already has its own node_modules folder is left alone unless
            --replace is given, which deletes that folder and links the shared install.
  status    what each project's node_modules is (none, its own folder, or links and where they lead), and what the
            store holds. With no project it lists the store only.
  prune     list the shared installs that no project links to any more; --apply deletes them. An install knows a
            project by the folder it had when `install` linked it. A project that was moved or renamed since, or
            linked by hand, is not known, so its install can be pruned: run `install` on that project again, which
            takes a second and records it. A project on a drive that is not connected keeps its install. Only
            folders with an install's name are ever touched, whatever else the store folder holds.
  --store   the folder that holds the shared installs. Default: the SPLAT_ENGINES environment variable, else the
            `engines:` line in <skill>/projects.local.md, else ~/splat-engines. It may be on any volume: the links are junctions on Windows and symbolic links
            elsewhere, and neither needs the project's volume.

Deleting a project never deletes the shared install: every way of removing a folder that was tried removes the
links and leaves what they lead to (`rm -rf`, `rd /s /q`, PowerShell's `Remove-Item -Recurse` on Windows 11, and
Python's shutil.rmtree). If a tool ever did follow one, nothing is lost that `install` cannot put
back: the store holds only packages.
Runs on Windows, macOS and Linux.
"""
import argparse
import datetime
import hashlib
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from project_files import PACKAGE_NAMES, with_package_name

SKILL = Path(__file__).resolve().parent.parent
WINDOWS = sys.platform == "win32"
ENGINES = ("remotion", "hyperframes", "playcanvas")
KEY_FILES = ("package.json", "package-lock.json", ".puppeteerrc.cjs", ".npmrc")  # what npm ci reads, with vendor/
NEUTRAL_NAME = "splat-walkthrough-engine"
MARKER = ".complete"  # written last: a folder without it is an install that did not finish
USERS = "users.txt"  # the projects linked to an install, one path per line
SHARED = ".splat-shared"  # in a project's node_modules: the install its links lead to
OWN = {".cache"}  # what a project keeps for itself: Remotion's bundle cache ([shared-engine])
STALE_PART_SECONDS = 24 * 3600
# What the store holds: <engine>-<key> and, while one is being made, <engine>-<key>.part-<random>. Nothing else in
# the store folder is ever listed, sized or deleted, whatever it is.
INSTALL_NAME = re.compile(r"(?:%s|engine)-[0-9a-f]{16}(\.part-[\w-]+)?" % "|".join(ENGINES))


class DepsError(Exception):
    pass


def default_store(local_md=None):
    if os.environ.get("SPLAT_ENGINES"):
        return Path(os.environ["SPLAT_ENGINES"])
    local_md = Path(local_md) if local_md else SKILL / "projects.local.md"
    if local_md.is_file():
        m = re.search(r"^engines:[ \t]*(.+)$", local_md.read_text(encoding="utf-8", errors="replace"), re.M | re.I)
        if m:
            return Path(m.group(1).strip())
    return Path.home() / "splat-engines"


def store_path(store=None):
    """The store as one spelling of one place: absolute, with links and `~` resolved, so that the path a project's
    marker records at install time is the path prune sees later, however the store was named each time."""
    return Path(store if store else default_store()).expanduser().resolve()


def is_link(path):
    """True for a symbolic link and for a Windows junction (which os.path.islink does not report)."""
    try:
        st = os.lstat(path)
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode):
        return True
    return bool(WINDOWS and getattr(st, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def make_link(target, link):
    """A directory link that needs no special rights: a junction on Windows, a symbolic link elsewhere."""
    target = os.path.abspath(target)
    if WINDOWS:
        import _winapi
        _winapi.CreateJunction(target, str(link))
    else:
        os.symlink(target, link, target_is_directory=True)


def remove_link(link):
    """Remove the link itself; what it leads to is never touched."""
    if not is_link(link):
        raise DepsError(f"{link} is not a link")
    try:
        os.rmdir(link)  # a junction, or a directory symbolic link on Windows
    except OSError:
        os.unlink(link)


def link_target(link):
    """The real path of a link or a folder, or None when it leads nowhere."""
    try:
        return Path(os.path.realpath(link, strict=True))
    except OSError:
        return None


def _rmtree(folder):
    def retry(func, path, _exc):
        # npm leaves read-only files in some packages, which Windows will not delete. Anywhere else, and for a link
        # (chmod would change what it leads to), the failure stands.
        if not WINDOWS or is_link(path):
            raise
        os.chmod(path, stat.S_IWRITE)
        func(path)
    # `onerror` became `onexc` in Python 3.12; both hand the callback the same first two arguments
    if sys.version_info >= (3, 12):
        shutil.rmtree(folder, onexc=retry)
    else:
        shutil.rmtree(folder, onerror=retry)


def shared_install(project):
    """The install a project's node_modules was linked to (its marker), or None. The links may since have been
    replaced by npm's own copies: owns_packages says so."""
    mark = Path(project) / "node_modules" / SHARED
    try:
        return Path(json.loads(mark.read_text(encoding="utf-8"))["install"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def own_packages(project):
    """The packages in a project's node_modules that are real folders, not links: its own copies. npm, run in a
    linked project, replaces links with copies and leaves the marker, so the marker alone does not say."""
    nm = Path(project) / "node_modules"
    found = []
    if is_link(nm) or not nm.is_dir():
        return found
    for entry in sorted(nm.iterdir()):
        if is_link(entry) or not entry.is_dir() or entry.name in OWN or entry.name == ".bin":
            continue
        if entry.name.startswith("@"):
            found += [f"{entry.name}/{c.name}" for c in sorted(entry.iterdir()) if c.is_dir() and not is_link(c)]
        else:
            found.append(entry.name)
    return found


def remove_node_modules(project):
    """Remove a project's node_modules, whichever kind it is. Returns 'links', 'folder' or None (there was none).
    Links are removed as links: what they lead to is never touched."""
    nm = Path(project) / "node_modules"
    if is_link(nm):
        remove_link(nm)
        return "links"
    if not nm.is_dir():
        return None
    kind = "links" if shared_install(project) else "folder"
    for entry in list(nm.iterdir()):
        if is_link(entry):
            remove_link(entry)
        elif entry.is_dir() and entry.name.startswith("@"):
            for child in list(entry.iterdir()):
                if is_link(child):
                    remove_link(child)
    _rmtree(nm)
    return kind


def engine_of(project):
    try:
        package = json.loads((Path(project) / "package.json").read_bytes())
        declared = set(package.get("dependencies") or {})
    except (OSError, ValueError, AttributeError):
        return "engine"
    found = [e for e in ENGINES if e in declared]
    return found[0] if len(found) == 1 else "engine"


def _neutral(project, filename):
    """A package file's bytes with the project's own name taken out, so every project of one adapter matches."""
    content = (Path(project) / filename).read_bytes().replace(b"\r\n", b"\n")
    if filename in PACKAGE_NAMES:
        content = with_package_name(content, filename, NEUTRAL_NAME)
    return content


def vendor_files(project):
    vendor = Path(project) / "vendor"
    if not vendor.is_dir():
        return []
    return sorted(p for p in vendor.rglob("*") if p.is_file())


def install_key(project):
    """The identity of what npm ci would install for this project on this machine."""
    project = Path(project)
    if not (project / "package.json").is_file():
        raise DepsError(f"{project} has no package.json: not a project folder")
    if not (project / "package-lock.json").is_file():
        raise DepsError(f"{project} has no package-lock.json, and a shared install is made from one "
                        "(use --local, or restore the lockfile with tools/engine_sync.py)")
    digest = hashlib.sha256()
    digest.update(f"{sys.platform}|{platform.machine().lower()}\n".encode())
    for name in KEY_FILES:
        if (project / name).is_file():
            content = _neutral(project, name)
            digest.update(f"{name}|{len(content)}\n".encode())
            digest.update(content)
    for path in vendor_files(project):
        content = path.read_bytes()
        digest.update(f"{path.relative_to(project).as_posix()}|{len(content)}\n".encode())
        digest.update(content)
    return digest.hexdigest()[:16]


def install_folder(project, store):
    return Path(store) / f"{engine_of(project)}-{install_key(project)}"


def is_complete(install):
    return (Path(install) / MARKER).is_file() and (Path(install) / "node_modules").is_dir()


def run_npm_ci(folder, say=print):
    npm = shutil.which("npm")  # on Windows npm is a .cmd file: a bare name would not start it
    if not npm:
        raise DepsError("npm was not found on the PATH: install Node, which brings npm")
    r = subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd=folder, stdout=subprocess.PIPE,
                       stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    lines = r.stdout.strip().splitlines()
    if r.returncode != 0:
        raise DepsError(f"npm ci failed in {folder} (exit {r.returncode}):\n" + "\n".join(lines[-12:]))
    for line in lines[-2:]:
        say(f"  {line}")


def fetch_browser(folder, say=print):
    """Remotion keeps its headless browser inside node_modules and downloads it on the first render. Fetch it now,
    so the shared install is whole before any project uses it and two first renders never download it at once."""
    cli = Path(folder) / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
    if not cli.is_file():
        return
    try:
        r = subprocess.run(["node", str(cli), "browser", "ensure"], cwd=folder, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", timeout=1800)
    except (OSError, subprocess.TimeoutExpired) as exc:
        say(f"  (Remotion's browser was not fetched now: {exc}; the first render downloads it)")
        return
    if r.returncode != 0:
        tail = " ".join(r.stdout.strip().splitlines()[-1:])
        say(f"  (Remotion's browser was not fetched now: {tail}; the first render downloads it)")
    else:
        say("  Remotion's headless browser is in the install")


def _folder_bytes(folder):
    """The bytes a folder itself holds; a link inside it counts as nothing, since its files are elsewhere."""
    total = 0
    stack = [str(folder)]
    while stack:
        try:
            entries = list(os.scandir(stack.pop()))
        except OSError:
            continue
        for entry in entries:
            try:
                if is_link(entry.path):
                    continue
                if entry.is_dir(follow_symlinks=False):
                    stack.append(entry.path)
                else:
                    total += entry.stat(follow_symlinks=False).st_size
            except OSError:
                pass
    return total


def _gb(n):
    return f"{n / 1e9:.2f} GB" if n >= 1e8 else f"{n / 1e6:.0f} MB"


def ensure_install(project, store, npm=None, browser=None, say=None):
    """The shared install for this project: made now if this machine has none. Returns (folder, made)."""
    project, store = Path(project), Path(store)
    npm, browser, say = npm or run_npm_ci, browser or fetch_browser, say or print
    final = install_folder(project, store)
    if is_complete(final):
        return final, False
    if os.path.lexists(final):
        raise DepsError(f"{final} is there but is not a finished install: run deps.py prune --apply, which removes "
                        "it, then this again")
    store.mkdir(parents=True, exist_ok=True)
    part = Path(tempfile.mkdtemp(dir=store, prefix=f"{final.name}.part-"))  # a name no other run has
    try:
        for name in KEY_FILES:
            if (project / name).is_file():
                (part / name).write_bytes(_neutral(project, name))
        for path in vendor_files(project):
            target = part / path.relative_to(project)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)
        say(f"  installing the {engine_of(project)} engine once for this machine (npm ci in {store}) ...")
        npm(part, say)
        if not (part / "node_modules").is_dir():
            raise DepsError(f"npm ci made no node_modules in {part}")
        browser(part, say)
        (part / MARKER).write_text(json.dumps({
            "key": install_key(project), "engine": engine_of(project),
            "made": datetime.datetime.now().isoformat(timespec="seconds"), "from": str(project),
        }, indent=1) + "\n", encoding="utf-8", newline="\n")
        for attempt in range(10):
            try:
                os.rename(part, final)
                break
            except OSError:
                if is_complete(final):  # another run finished the same install first: use that one
                    _rmtree(part)
                    break
                if attempt == 9:
                    raise
                time.sleep(1.0)  # a scanner or indexer still has a file open
    except BaseException:
        if part.exists():
            try:
                _rmtree(part)
            except OSError:
                pass
        raise
    return final, True


def _read_users(install):
    path = Path(install) / USERS
    if not path.is_file():
        return []
    return [line for line in path.read_text(encoding="utf-8", errors="replace").splitlines() if line.strip()]


def _record_user(install, project):
    users = _read_users(install)
    project = str(Path(project).resolve())
    if not any(os.path.normcase(u) == os.path.normcase(project) for u in users):
        with open(Path(install) / USERS, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(project + "\n")


def users(install):
    """The projects recorded for an install, sorted into three lists: `live` (its node_modules still names this
    install), `away` (the project's drive or volume is not there now, so nothing can be said) and `gone` (the
    folder is not there, or it uses something else now)."""
    install = Path(install)
    here = link_target(install)
    live, away, gone = [], [], []
    for user in _read_users(install):
        anchor = Path(user).anchor
        if anchor and not os.path.exists(anchor):
            away.append(user)
            continue
        other = shared_install(user)
        if other and here and link_target(other) == here:
            live.append(user)
        else:
            gone.append(user)
    return live, away, gone


def live_users(install):
    """The recorded projects whose node_modules still names this install."""
    return users(install)[0]


def link_entries(install):
    """What a project links from an install, as {path inside node_modules: the folder it leads to}: every package
    (a scoped one such as @remotion/cli by itself, inside a real @remotion folder) and Remotion's .remotion (its
    browser). Each link is one package, so that npm, run in a project by mistake, replaces links with its own
    copies instead of writing through a link into the install every other project uses ([shared-engine])."""
    wanted = {}
    for entry in sorted((Path(install) / "node_modules").iterdir()):
        if not entry.is_dir() or entry.name in OWN or entry.name == ".bin":
            continue
        if entry.name.startswith("@"):
            for child in sorted(p for p in entry.iterdir() if p.is_dir()):
                wanted[f"{entry.name}/{child.name}"] = child
        else:
            wanted[entry.name] = entry
    return wanted


def _copy_bin(install, nm):
    """The command shims are the project's own small files (they find their package by a relative path, through the
    project's link to it), never a link: npm rewrites them."""
    source, target = Path(install) / "node_modules" / ".bin", Path(nm) / ".bin"
    if is_link(target):
        remove_link(target)
    if not source.is_dir():
        return
    target.mkdir(exist_ok=True)
    for item in source.iterdir():
        dest = target / item.name
        if item.is_symlink():  # macOS and Linux: a relative link to ../<package>/<script>
            if os.path.islink(dest) and os.readlink(dest) == os.readlink(item):
                continue
            if os.path.lexists(dest):
                os.unlink(dest)
            os.symlink(os.readlink(item), dest)
        elif item.is_file():
            if dest.is_file() and dest.read_bytes() == item.read_bytes():
                continue
            if os.path.lexists(dest):
                os.unlink(dest)
            shutil.copy2(item, dest)


def link_project(install, project):
    """Fill the project's node_modules with links to the install. Returns how many links were made or repaired.
    Only links are ever replaced: a package that is a real folder there stops it."""
    install, nm = Path(install), Path(project) / "node_modules"
    mine = own_packages(project)
    if mine:
        raise DepsError(f"{nm} holds packages of its own ({', '.join(mine[:3])}{' ...' if len(mine) > 3 else ''})")
    nm.mkdir(exist_ok=True)
    # the marker first: a run that stops part way leaves a folder that the next run knows as its own to finish
    (nm / SHARED).write_text(json.dumps({"install": str(install)}) + "\n", encoding="utf-8", newline="\n")
    wanted = link_entries(install)
    made = 0
    scopes = {name.split("/")[0] for name in wanted if "/" in name}
    for scope in scopes:
        if is_link(nm / scope):  # a scope linked whole by an earlier layout
            remove_link(nm / scope)
        (nm / scope).mkdir(exist_ok=True)
    for folder in [nm] + [nm / scope for scope in scopes]:  # links left from another install
        for entry in list(folder.iterdir()):
            if is_link(entry) and entry.relative_to(nm).as_posix() not in wanted:
                remove_link(entry)
    for name, target in wanted.items():
        link = nm / name
        if is_link(link):
            if link_target(link) == link_target(target):
                continue
            remove_link(link)
        elif os.path.lexists(link):
            raise DepsError(f"{link} is in the way and is not a link")
        make_link(target, link)
        made += 1
    _copy_bin(install, nm)
    return made


def install(project, store=None, local=False, replace=False, npm=None, browser=None, say=None):
    """Give a project its node_modules. Returns 'local', 'linked' (links were made) or 'kept' (already right)."""
    project = Path(project).resolve()
    nm = project / "node_modules"
    say = say or print
    if local:
        if is_link(nm) or (shared_install(project) and not own_packages(project)):
            remove_node_modules(project)
        say(f"  npm ci in {project} (its own node_modules)")
        (npm or run_npm_ci)(project, say)
        return "local"
    store = store_path(store)
    mine = own_packages(project)
    if mine and not replace:
        raise DepsError(f"{project} has packages of its own in node_modules ({len(mine)}, such as {mine[0]}). "
                        "--replace deletes that folder and links the shared install; --local reinstalls it in place")
    target, made = ensure_install(project, store, npm, browser, say)
    freed = _folder_bytes(nm) if mine else 0
    if mine or is_link(nm):
        remove_node_modules(project)  # its own packages (--replace), or one link for the whole folder
    links = link_project(target, project)  # links to another install are replaced; the project's .cache stays
    _record_user(target, project)
    if not links:
        say(f"  node_modules -> {target} (already linked)")
        return "kept"
    size = _gb(_folder_bytes(target))
    say(f"  node_modules -> {target} ({'made now' if made else 'shared, already on this machine'}, {size})"
        + (f"; the project's own copy is deleted, {_gb(freed)} freed" if freed else ""))
    return "linked"


def describe(project, store):
    project, store = Path(project), store_path(store)
    nm = project / "node_modules"
    if is_link(nm):
        return "one link for the whole folder (made by hand): run deps.py install to replace it"
    mine = own_packages(project)
    if mine:
        was = " (npm replaced the links it had)" if shared_install(project) else ""
        return f"its own packages{was}, {_gb(_folder_bytes(nm))} (deps.py install --replace would share it)"
    target = shared_install(project)
    if target:
        if not is_complete(target):
            return f"links that lead nowhere ({target} is gone): run deps.py install"
        try:
            stale = "" if link_target(install_folder(project, store)) == link_target(target) else (
                " (not the install its package files ask for: run deps.py install)")
        except DepsError:
            stale = ""
        return f"shared: {target}{stale}; its own files there, {_gb(_folder_bytes(nm))}"
    if nm.is_dir():
        return "an empty folder: run deps.py install"
    return "none: run deps.py install"


def store_rows(store):
    """(folder, complete, size in bytes, (live, away, gone) users) for each install in the store. Only real folders
    with an install's name count (INSTALL_NAME): anything else that sits in the store folder is not the store's."""
    store = Path(store)
    rows = []
    if store.is_dir():
        for folder in sorted(store.iterdir()):
            if INSTALL_NAME.fullmatch(folder.name) and folder.is_dir() and not is_link(folder):
                rows.append((folder, is_complete(folder), _folder_bytes(folder), users(folder)))
    return rows


def prune(store, apply=False, say=print, now=None):
    """Delete (or with apply=False, list) the installs no project links to, and unfinished installs a day old.
    Returns the folders removed (or that would be)."""
    store = store_path(store)
    now = time.time() if now is None else now
    removed, freed, failed = [], 0, []
    for folder, complete, size, (live, away, gone) in store_rows(store):
        if ".part-" in folder.name:
            if now - folder.stat().st_mtime < STALE_PART_SECONDS:
                say(f"  keep    {folder.name}: an install that may still be running")
                continue
            why = "an install that never finished"
        elif not complete:
            why = "not a finished install"
        elif live:
            say(f"  keep    {folder.name}: {_gb(size)}, used by {len(live)} project{'s' if len(live) != 1 else ''}")
            continue
        elif away:
            say(f"  keep    {folder.name}: {_gb(size)}, last used by {len(away)} project{'s' if len(away) != 1 else ''} "
                f"on a drive that is not here now ({away[0]})")
            continue
        else:
            why = "no project links to it"
            if gone:
                why += f" (of the {len(gone)} that did, each is deleted, moved or on another install now)"
        say(f"  {'delete' if apply else 'unused'}  {folder.name}: {_gb(size)}, {why}")
        if apply:
            try:
                (folder / MARKER).unlink(missing_ok=True)  # first: a delete that stops part way is not a finished install
                _rmtree(folder)
            except OSError as exc:
                failed.append(folder)
                say(f"          could not delete all of it ({exc}); a render may be using it: run prune again later")
                continue
        removed.append(folder)
        freed += size
    if removed:
        say(f"{_gb(freed)} {'freed' if apply else 'would be freed: run again with --apply'}")
    elif not failed:
        say("nothing to remove")
    return removed


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    p = sub.add_parser("install")
    p.add_argument("project", type=Path)
    p.add_argument("--local", action="store_true")
    p.add_argument("--replace", action="store_true")
    p.add_argument("--store", type=Path)
    p = sub.add_parser("status")
    p.add_argument("projects", type=Path, nargs="*")
    p.add_argument("--store", type=Path)
    p = sub.add_parser("prune")
    p.add_argument("--apply", action="store_true")
    p.add_argument("--store", type=Path)
    a = ap.parse_args(argv)
    store = store_path(a.store)
    try:
        if a.command == "install":
            if not a.project.is_dir():
                raise DepsError(f"{a.project}: no such folder")
            install(a.project, store, a.local, a.replace)
        elif a.command == "status":
            for project in a.projects:
                print(f"{project}: {describe(project, store)}")
            print(f"store: {store}")
            rows = store_rows(store)
            for folder, complete, size, (live, away, _gone) in rows:
                state = f"used by {len(live)}" + (f", and {len(away)} on a drive that is away" if away else "")
                state = state if complete else "unfinished"
                print(f"  {folder.name}: {_gb(size)}, {state}")
            if not rows:
                print("  (empty)")
        else:
            prune(store, a.apply)
    except (DepsError, OSError) as exc:
        sys.exit(f"deps: {exc}")


if __name__ == "__main__":
    main()

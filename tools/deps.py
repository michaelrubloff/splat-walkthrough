"""One engine install for every project that uses it. The packages are installed once into a folder on this
machine (default ~/splat-engines), and a project's node_modules is a small folder of links to them, one per
package, so twenty projects of one engine cost one install, not twenty. The headless browser that Remotion downloads
lives in that install too, so it is downloaded once.

A project's node_modules stays a real folder so that what a tool writes there stays the project's own: Remotion keeps
its bundle cache in node_modules/.cache and clears every cache there that is not the running project's, which two
projects sharing one cache folder would do to each other. The links are one per package for the same reason: npm
writes through a link to a folder of packages, and replaces a link to one package ([shared-engine]). To change a
project's packages, give it its own first (`install --local`), then use npm as usual.

Two projects share an install when their package files, referenced vendor packages, Radix notice and npm settings are the
same apart from the package's name (and they are on the same system and processor): every project made from one
version of one adapter. A project whose engine was
updated (tools/engine_sync.py) gets the install that matches its new files, and the old one stays for the projects
that still use it until `prune` removes it.

usage: python -I deps.py install <project> [--local] [--replace] [--store DIR]
       python -I deps.py status [<project> ...] [--store DIR]
       python -I deps.py prune [--apply] [--store DIR]

  install   make the shared install if this machine has none yet (npm ci, once), then fill the project's
            node_modules with links to it. Run it again at any time: it repairs missing links and command shims,
            and replaces links that lead to another install (after an engine update); packages that are real
            folders are never touched without --replace. --local runs npm ci in the project instead, as before (a project that patches its packages, or a
            file system without links). A project that already has its own node_modules folder is left alone unless
            --replace is given, which deletes that folder and links the shared install.
  status    what each project's node_modules is (none, its own folder, or links and where they lead), and what the
            store holds. With no project it lists the store only.
  prune     list the shared installs that no project links to any more; --apply deletes them. An install knows a
            project by the folder it had when `install` linked it. A project that was moved or renamed since, or
            linked by hand, is not known, so its install can be pruned: run `install` on that project again, which
            takes a second and records it. A project on a drive or volume that is not connected, or that cannot be
            read, keeps its install. Only folders this tool made (an install's name and its own file inside) are
            ever touched, whatever else the store folder holds. Exit code 1 if an install could not be deleted.
            Install and prune lock the store while choosing and linking or removing an install. They wait up to
            60 seconds. A stopped process releases its lock. The slow package and browser steps run separately
            in each install's staging folder so other projects can still install.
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
import errno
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
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from project_files import PACKAGE_NAMES, with_package_name

SKILL = Path(__file__).resolve().parent.parent
WINDOWS = sys.platform == "win32"
ENGINES = ("remotion", "hyperframes", "playcanvas")
KEY_FILES = ("package.json", "package-lock.json", ".puppeteerrc.cjs", ".npmrc")  # what npm ci reads, with vendor/
NEUTRAL_NAME = "splat-walkthrough-engine"
MARKER = ".complete"  # written last: a folder without it is an install that did not finish
OWNER = ".splat-engine"  # written first: a folder in the store without it (or MARKER) was not made by this tool
USERS = "users.txt"  # the projects linked to an install, one path per line
SHARED = ".splat-shared"  # in a project's node_modules: the install its links lead to
OWN = {".cache"}  # what a project keeps for itself: Remotion's bundle cache ([shared-engine])
STALE_PART_SECONDS = 24 * 3600
LOCK_TIMEOUT = 60
LOCK_NAME = ".splat-install.lock"
# What the store holds: <engine>-<key> and, while one is being made, <engine>-<key>.part-<random>, each with this
# tool's own file in it (OWNER, or MARKER on an install an earlier version made). Nothing else in the store folder is
# ever sized or deleted, whatever it is called.
INSTALL_NAME = re.compile(r"(?:%s|engine)-[0-9a-f]{16}(\.part-[\w-]+)?" % "|".join(ENGINES))


class DepsError(Exception):
    pass


@contextmanager
def store_lock(folder, timeout=None):
    """The kernel releases the lock on close, including after a kill. Never unlink a lock another run might own.
    On Unix lock the directory itself. On Windows create an exclusive file deleted on the last handle's close."""
    deadline = time.monotonic() + (LOCK_TIMEOUT if timeout is None else timeout)
    if not WINDOWS:
        import fcntl
    while True:
        try:
            if WINDOWS:
                flags = os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_TEMPORARY
                fd = os.open(folder / LOCK_NAME, flags)
            else:
                fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BaseException:
                    os.close(fd)
                    raise
            break
        except OSError as exc:
            if exc.errno not in (errno.EEXIST, errno.EAGAIN, errno.EACCES):
                raise
            if time.monotonic() >= deadline:
                raise DepsError(f"timed out waiting for the install/prune lock in {folder}: "
                                "check for a running install or prune and write access") from exc
            time.sleep(0.05)
    try:
        yield
    finally:
        os.close(fd)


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


def same_place(a, b):
    """True when two paths are one folder, however each is spelled: through a link, in another case on a volume
    that ignores case, relative or absolute. False when either is not there."""
    try:
        return os.path.samefile(a, b)
    except (OSError, ValueError):
        return False


def is_inside(path, folder):
    """True when `path` is `folder` or lies in it (both resolved)."""
    path, folder = Path(os.path.realpath(path)), Path(os.path.realpath(folder))
    return path == folder or folder in path.parents


def write_new(path, text):
    """Write a small file as a new directory entry that replaces the old one. A plain write would go through a
    link that sits at `path` and overwrite what it leads to."""
    path = Path(path)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".")
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


def mount_of(path):
    """The volume a folder is on: the drive on Windows, the mount point elsewhere (/Volumes/Disk on a Mac)."""
    path = Path(os.path.abspath(path))
    if WINDOWS:
        return path.anchor
    for folder in (path, *path.parents):
        if os.path.ismount(folder):
            return str(folder)
    return path.anchor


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
    """Hash and stage the same local dependencies. Unrelated project files stay out of the shared store."""
    project = Path(project)
    vendor = project / "vendor"
    if not vendor.is_dir():
        return []

    def references(value):
        if isinstance(value, dict):
            for item in value.values():
                yield from references(item)
        elif isinstance(value, str) and value.startswith("file:"):
            yield Path(value[5:])

    refs = set()
    for name in PACKAGE_NAMES:
        refs.update(references(json.loads((project / name).read_bytes())))
    # Keep the notice with Radix and preserve the keys of existing clean installs.
    if any(path.parent == Path("vendor/radix") for path in refs):
        refs.add(Path("vendor/radix/NOTICE.md"))
    return sorted(p for p in vendor.rglob("*") if p.relative_to(project) in refs and p.is_file())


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
    # --include=dev: the engines' type checker and bundler are devDependencies, and a shared install must not depend
    # on what NODE_ENV or an npm setting happened to be when the first project asked for it
    r = subprocess.run([npm, "ci", "--no-audit", "--no-fund", "--include=dev"], cwd=folder, stdout=subprocess.PIPE,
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


def _available(final):
    if is_link(final):
        raise DepsError(f"{final} is a link: give the store a real install folder")
    if is_complete(final):
        return True
    if os.path.lexists(final):
        if (final / OWNER).is_file() or (final / MARKER).is_file():
            raise DepsError(f"{final} is there but is not a finished install: run deps.py prune --apply, which "
                            "removes it, then this again")
        raise DepsError(f"{final} is in the way and was not made by this tool: move it out of the store folder")
    return False


@contextmanager
def locked_install(project, store, npm, browser, say):
    """Yield (install, made) under the store lock until the project has registered and linked it."""
    store.mkdir(parents=True, exist_ok=True)
    with store_lock(store):
        key, engine = install_key(project), engine_of(project)
        final = store / f"{engine}-{key}"
        if _available(final):
            yield final, False
            return
        part = Path(tempfile.mkdtemp(dir=store, prefix=f"{final.name}.part-"))
    try:
        with store_lock(part):
            _build(project, part, engine, key, npm, browser, say)
        with store_lock(store):
            if _available(final):  # another run published the same key while npm worked
                yield final, False
                return
            for attempt in range(10):
                try:
                    os.rename(part, final)
                    break
                except OSError:
                    if attempt == 9:
                        raise
                    time.sleep(1.0)  # a scanner or indexer still has a file open
            part = None
            yield final, True
    finally:
        if part is not None and owned_install(part) and same_place(part.parent, store):
            try:
                _rmtree(part)
            except OSError:
                pass


def _build(project, part, engine, key, npm, browser, say):
    write_new(part / OWNER, json.dumps({"made_by": "splat-walkthrough tools/deps.py", "key": key}) + "\n")
    for name in KEY_FILES:
        if (project / name).is_file():
            (part / name).write_bytes(_neutral(project, name))
    for path in vendor_files(project):
        target = part / path.relative_to(project)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
    say(f"  installing the {engine} engine once for this machine (npm ci in {part.parent}) ...")
    npm(part, say)
    if not (part / "node_modules").is_dir():
        raise DepsError(f"npm ci made no node_modules in {part}")
    browser(part, say)
    write_new(part / MARKER, json.dumps({
        "key": key, "engine": engine, "made": datetime.datetime.now().isoformat(timespec="seconds"),
        "from": str(project), "bytes": _folder_bytes(part),  # measured once: status and prune read it here
    }, indent=1) + "\n")


def _read_users(install):
    """[(project folder, the volume it was on when it was linked)] as recorded; the volume is '' in old records."""
    path = Path(install) / USERS
    if is_link(path) or not path.is_file():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.strip():
            folder, _, mount = line.partition("\t")
            rows.append((folder.strip(), mount.strip()))
    return rows


def _record_user(install, project):
    path = Path(install) / USERS
    if is_link(path):
        raise DepsError(f"{path} is a link, and this tool only writes its own file there")
    project = str(Path(project).resolve())
    if not any(os.path.normcase(u) == os.path.normcase(project) for u, _ in _read_users(install)):
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(f"{project}\t{mount_of(project)}\n")


def install_bytes(install):
    """An install's size as measured when it was made (its MARKER), else measured now."""
    try:
        return int(json.loads((Path(install) / MARKER).read_text(encoding="utf-8"))["bytes"])
    except (OSError, ValueError, KeyError, TypeError):
        return _folder_bytes(install)


def users(install):
    """The projects recorded for an install, sorted into three lists: `live` (its node_modules still names this
    install), `away` (nothing can be said now: the project's volume is not connected, or its folder cannot be
    read) and `gone` (the folder is not there on a volume that is, or it uses something else now)."""
    install = Path(install)
    live, away, gone = [], [], []
    for user, mount in _read_users(install):
        anchor = Path(user).anchor
        if (anchor and not os.path.exists(anchor)) or (mount and not os.path.ismount(mount)
                                                         and not os.path.isdir(user)):
            away.append(user)  # a drive letter that is not there, or a volume that is not mounted
            continue
        mark = Path(user) / "node_modules" / SHARED
        try:
            other = Path(json.loads(mark.read_text(encoding="utf-8"))["install"])
        except FileNotFoundError:
            gone.append(user)
            continue
        except OSError:
            away.append(user)  # there, but not readable now
            continue
        except (ValueError, KeyError, TypeError):
            gone.append(user)
            continue
        (live if same_place(other, install) else gone).append(user)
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
    project's link to it), never a link: npm rewrites them. Returns how many were written or removed."""
    source, target = Path(install) / "node_modules" / ".bin", Path(nm) / ".bin"
    if is_link(target):
        remove_link(target)
    names = {item.name for item in source.iterdir()} if source.is_dir() else set()
    changed = 0
    if target.is_dir():
        for stale in [e for e in target.iterdir() if e.name not in names]:  # a command the new install does not have
            if stale.is_dir() and not stale.is_symlink():
                continue
            os.unlink(stale)
            changed += 1
    if not names:
        return changed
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
            if dest.is_file() and not dest.is_symlink() and dest.read_bytes() == item.read_bytes():
                continue
            if os.path.lexists(dest):
                os.unlink(dest)
            shutil.copy2(item, dest)
        else:
            continue
        changed += 1
    return changed


def link_project(install, project):
    """Fill the project's node_modules with links to the install. Returns how many links and command shims were
    made, repaired or removed. Only links and shims are ever replaced: a package that is a real folder stops it."""
    install, nm = Path(install), Path(project) / "node_modules"
    mine = own_packages(project)
    if mine:
        raise DepsError(f"{nm} holds packages of its own ({', '.join(mine[:3])}{' ...' if len(mine) > 3 else ''})")
    nm.mkdir(exist_ok=True)
    # the marker first: a run that stops part way leaves a folder that the next run knows as its own to finish
    write_new(nm / SHARED, json.dumps({"install": str(install)}) + "\n")
    wanted = link_entries(install)
    made = 0
    scopes = {name.split("/")[0] for name in wanted if "/" in name}
    for scope in scopes:
        if is_link(nm / scope):  # a scope linked whole by an earlier layout
            remove_link(nm / scope)
        (nm / scope).mkdir(exist_ok=True)
    # links left from another install, in every scope folder that is here, not only the new install's
    here = [e for e in nm.iterdir() if e.name.startswith("@") and e.is_dir() and not is_link(e)]
    for folder in [nm] + here:
        for entry in list(folder.iterdir()):
            if is_link(entry) and entry.relative_to(nm).as_posix() not in wanted:
                remove_link(entry)
                made += 1
        if folder != nm and folder.name not in scopes and not any(folder.iterdir()):
            folder.rmdir()
    for name, target in wanted.items():
        link = nm / name
        if is_link(link):
            if same_place(link, target):
                continue
            remove_link(link)
        elif os.path.lexists(link):
            raise DepsError(f"{link} is in the way and is not a link")
        make_link(target, link)
        made += 1
    return made + _copy_bin(install, nm)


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
    if is_inside(store, project) or is_inside(project, store):
        raise DepsError(f"the store ({store}) and the project ({project}) must be apart: neither inside the other")
    mine = own_packages(project)
    if mine and not replace:
        raise DepsError(f"{project} has packages of its own in node_modules ({len(mine)}, such as {mine[0]}). "
                        "--replace deletes that folder and links the shared install; --local reinstalls it in place")
    with locked_install(project, store, npm or run_npm_ci, browser or fetch_browser, say) as (target, made):
        return _register(project, target, made, mine, say)


def _register(project, target, made, mine, say):
    nm = project / "node_modules"
    _record_user(target, project)
    freed, aside = 0, None
    if mine:  # --replace: the project's own packages step aside, and go only when the links are in place
        freed = _folder_bytes(nm)
        aside = Path(tempfile.mkdtemp(dir=project, prefix="node_modules.replaced-"))
        aside.rmdir()
        os.rename(nm, aside)
    elif is_link(nm):
        remove_link(nm)  # one link for the whole folder
    try:
        links = link_project(target, project)  # links to another install are replaced; the project's .cache stays
    except BaseException:
        if aside is not None:  # this volume cannot hold the links, or the run was stopped: put the packages back
            remove_node_modules(project)
            os.rename(aside, nm)
        raise
    if aside is not None:
        _rmtree(aside)
    if not links:
        say(f"  node_modules -> {target} (already linked)")
        return "kept"
    size = _gb(install_bytes(target))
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
            stale = "" if same_place(install_folder(project, store), target) else (
                " (not the install its package files ask for: run deps.py install)")
        except DepsError:
            stale = ""
        return f"shared: {target}{stale}; its own files there, {_gb(_folder_bytes(nm))}"
    if nm.is_dir():
        return "an empty folder: run deps.py install"
    return "none: run deps.py install"


def store_rows(store):
    """(folder, complete, size in bytes, (live, away, gone) users) for each install in the store. Only a real folder
    with an install's name (INSTALL_NAME) and this tool's own file in it counts: anything else that sits in the
    store folder is not the store's, whatever it is called."""
    store = Path(store)
    rows = []
    if store.is_dir():
        for folder in sorted(store.iterdir()):
            if not INSTALL_NAME.fullmatch(folder.name) or is_link(folder) or not folder.is_dir():
                continue
            if not owned_install(folder):
                continue
            complete = is_complete(folder)
            rows.append((folder, complete, install_bytes(folder) if complete else _folder_bytes(folder), users(folder)))
    return rows


def owned_install(folder):
    return (not is_link(folder) and all(not is_link(folder / name) for name in (OWNER, MARKER))
            and ((folder / OWNER).is_file() or (folder / MARKER).is_file()))


def prune(store, apply=False, say=print, now=None, failed=None):
    """Delete (or with apply=False, list) the installs no project links to, and unfinished installs a day old.
    Returns the folders removed (or that would be); the ones that could not be deleted are added to `failed`."""
    store = store_path(store)
    if not store.is_dir():
        say("nothing to remove")
        return []
    with store_lock(store):
        return _prune(store, apply, say, now, failed)


def _prune(store, apply, say, now, failed):
    now = time.time() if now is None else now
    failed = [] if failed is None else failed
    removed, freed = [], 0
    for folder, complete, size, (live, away, gone) in store_rows(store):
        if ".part-" in folder.name:
            try:
                if now - folder.stat().st_mtime < STALE_PART_SECONDS:
                    say(f"  keep    {folder.name}: a recent staging folder")
                    continue
                if WINDOWS:  # creating a lock here would reset the folder's age on a dry run
                    if os.path.lexists(folder / LOCK_NAME):
                        say(f"  keep    {folder.name}: an install still running")
                        continue
                else:
                    with store_lock(folder, timeout=0):
                        pass  # an old staging folder is safe only after its builder has stopped
            except (DepsError, OSError):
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
                f"that cannot be read now, such as on a drive that is away ({away[0]})")
            continue
        else:
            why = "no project links to it"
            if gone:
                why += f" (of the {len(gone)} that did, each is deleted, moved or on another install now)"
        say(f"  {'delete' if apply else 'unused'}  {folder.name}: {_gb(size)}, {why}")
        if apply:
            if not owned_install(folder) or not same_place(folder.parent, store):
                continue
            if complete and any(users(folder)[:2]):  # looked at again now: a project may have linked it meanwhile
                say("          kept after all: a project linked it just now")
                continue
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
            failed = []
            prune(store, a.apply, failed=failed)
            if failed:
                sys.exit(1)
    except (DepsError, OSError) as exc:
        sys.exit(f"deps: {exc}")


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="backslashreplace")
        except (AttributeError, ValueError):
            pass
    main()

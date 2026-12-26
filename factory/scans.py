"""The posted-scans list: the only scans the queue may render. It is private, and empty until the owner lists a scan.
A scan is known by its size and the hash of the whole file, never by its name or folder."""
import datetime
import hashlib
import re

import store
from store import FactoryError
from project_files import is_plain_name, scene_scans

FORMAT = "posted-scans"
HASHES = "scan-hashes.json"  # hashes already worked out, in the home
MAX_HASHES = 500


def today():
    return datetime.date.today().isoformat()


def _file(value, path):
    store.fields(value, path, ("name", "size", "hash"))
    store.text(value["name"], path + ".name", 200)
    store.number(value["size"], path + ".size", 0, 2 ** 53, whole=True)
    if not isinstance(value["hash"], str) or not re.fullmatch("[0-9a-f]{64}", value["hash"]):
        raise FactoryError(f"{path}.hash: expected a SHA-256")


def _scan(value, path):
    store.fields(value, path, ("id", "name", "files", "on", "words"))
    store.ident(value["id"], path + ".id")
    store.text(value["name"], path + ".name", 100)
    store.items(value["files"], path + ".files", _file, 1)
    store.text(value["on"], path + ".on", 40)
    store.text(value["words"], path + ".words")


def read_list(home):
    path = home / "posted-scans.json"
    if not path.exists():
        return []
    data = store.header(store.read_json(path), path, FORMAT, ("scans",))
    return store.items(data["scans"], f"{path}: scans", _scan)


def film_files(project):
    """Every splat file the film can show: scene.ply, its sky, and each further place and sky."""
    scene_file = project / "src/scene.json"
    scene = store.read_json(scene_file)
    try:
        names = [name for _, _, name in scene_scans(scene)]
    except (AttributeError, TypeError) as exc:
        raise FactoryError(f"{scene_file}: the places cannot be read") from exc
    files = []
    for name in ["scene.ply", *names]:
        if not is_plain_name(name):
            raise FactoryError(f"{scene_file}: {store.quoted(name)} is not a plain file name in public/")
        if name not in files:
            files.append(name)
        if not (project / "public" / name).is_file():
            raise FactoryError(f"{project / 'public' / name} is missing, and the film names it")
    return files


def _sha256(path):
    with open(path, "rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _state(path):
    """Which file this is, whatever its name, and its size and time."""
    stat = path.stat()
    return f"{stat.st_dev}:{stat.st_ino}", stat.st_size, stat.st_mtime_ns


def _known(home):
    """Hashes worked out earlier. A record that cannot be read only costs the time to work them out again."""
    try:
        path = home / HASHES
        files = store.header(store.read_json(path), path, "scan-hashes", ("files",))["files"]
    except FactoryError:
        return {}
    return files if isinstance(files, dict) else {}


def fingerprints(home, project, fresh=False):
    """Each splat file with its size and the hash of all of it. A scan is read again when its size or time changed.
    fresh: read it whatever is recorded."""
    out, known, new = [], {} if fresh else _known(home), {}
    for name in film_files(project):
        path = project / "public" / name
        try:
            file, size, time = _state(path)
            row = known.get(file)
            if isinstance(row, list) and len(row) == 3 and row[:2] == [size, time] and re.fullmatch("[0-9a-f]{64}", str(row[2])):
                digest = row[2]
            else:
                digest = _sha256(path)
                if _state(path) != (file, size, time):
                    raise FactoryError(f"{path} changed while it was read")
                new[file] = [size, time, digest]
        except OSError as exc:
            raise FactoryError(f"{path}: cannot be read ({exc.strerror or exc})") from exc
        out.append({"name": name, "size": size, "hash": digest})
    if new:
        try:
            with store.lock(home, timeout=5):
                rows = [*({k: v for k, v in _known(home).items() if k not in new} | new).items()][-MAX_HASHES:]
                store.write_json(home / HASHES, {"format": "splat-walkthrough-scan-hashes", "version": 1, "files": dict(rows)})
        except (FactoryError, OSError):
            pass  # it only saves time
    return out


def splat_count(path):
    """The splats a PLY's header declares, or None."""
    with open(path, "rb") as source:
        found = re.search(rb"^element vertex (\d+)\s*$", source.read(65536), re.M)
    return int(found[1]) if found else None


def check_posted(home, files, scan_id):
    """Stop unless every file is on the list and the film's own scan is scan_id's."""
    listed = {}
    for scan in read_list(home):
        for entry in scan["files"]:
            listed.setdefault((entry["size"], entry["hash"]), set()).add(scan["id"])
    for entry in files:
        owners = listed.get((entry["size"], entry["hash"]), set())
        if not owners:
            raise FactoryError(f"{entry['name']} is not on the posted-scans list. The owner must list the scan first: "
                               "factory.py scans allow")
        if entry["name"] == "scene.ply" and scan_id not in owners:
            raise FactoryError(f"scene.ply is not a file of the posted scan {scan_id}, but of {', '.join(sorted(owners))}")


def allow(home, project, scan_id, name, words):
    entry = {"id": store.ident(scan_id, "--id"), "name": store.text(name, "--name", 100),
             "files": fingerprints(home, project, fresh=True), "on": today(), "words": store.text(words, "--owner-said")}
    with store.lock(home):
        scans = read_list(home)
        if any(scan["id"] == scan_id for scan in scans):
            raise FactoryError(f"{scan_id} is on the list already. Remove it first, or use another id")
        _write(home, [*scans, entry])
    return entry


def remove(home, scan_id):
    with store.lock(home):
        scans = read_list(home)
        left = [scan for scan in scans if scan["id"] != scan_id]
        if len(left) == len(scans):
            raise FactoryError(f"no scan {store.quoted(scan_id)} on the list")
        _write(home, left)


def _write(home, scans):
    store.write_json(home / "posted-scans.json",
                     {"format": "splat-walkthrough-" + FORMAT, "version": 1, "scans": scans})

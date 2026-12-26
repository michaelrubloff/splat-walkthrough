"""Optional measured object inventory. Run from a project with python -I tools/objects.py.
Use --place <name|index> to survey one place. check covers the entire inventory.
propose searches near Survey cameras, or inside --box u0,u1,v0,v1[,h0,h1].
Use --offset N to skip N entries in check, list or the saved proposals. Run propose without it to refresh.
add --batch reads a JSON list. Give each name a proposal number n or a Survey view and
a pixel box [left,top,right,bottom] or outline [[x,y],...]. Use also for a second view.
Correct with {"id":"bench","cut":{"view":0,"box":[200,300,340,360]}}, grow or drop.
export [--format csv|json|usda|all] [--all] writes the user-confirmed objects to out/objects. --all makes a draft.
"""
import argparse
import base64
import colorsys
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import unicodedata

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
PLACE_FLAG = "--place" in sys.argv
import scene
import placesheet
import stairs
import objects_views as views
import objects_propose as search
from objects_propose import VOXEL, SIZE, CHUNK, MAX_PROPOSALS

AGENT_CONFIRM = "drafts"  # Confirmation policy for the later review step.
MAX_LINES = 30  # Includes the summary of omitted groups.
FLAG_SCORE = .5  # Suspected cuts and mergers require review.
CONFIDENCE = "Confidence is position, coverage and warnings, not the odds it is an object. ? review."
RECALL = ("Suggestions only. This misses most objects (found 14 of 52 in trials): mark the rest.",
          "? marks a shape warning, not how likely a group is to be an object.")
CARRY_FILL = .8  # Minimum fraction of old cells still occupied.
CARRY_COLOR = .05  # Maximum change of any dominant RGB channel.
CARRY_SHARE = .8  # The main color must keep this much of its share, as strict as the cell rule.
AGREE = .25  # Separation in meters that reduces two-view position confidence to zero.
DOUBTFUL = .6  # Scores below this get an explanation.
NAME_SCORE = {"user": 1., "seen": .9, "once": .6, "guess": .3}  # Name evidence.
PROPOSED = .9  # Position confidence from a scan group.
SINGLE = .6  # Position confidence from one outline.
FIND_LIMIT = 5  # Keep lookup results short.
MAX_NUMBER = 255  # Per-place object tags fit in one byte.
NEAR_FACTOR = 50  # Near distance in median splat radii, a survey quality heuristic.
FORMAT = "splat-walkthrough-objects"
SHAPE = "splat-walkthrough-object-shape"
JOINERS = "\u200c\u200d"  # Persian and Hindi spelling needs these two invisible characters.
NAME_LENGTH = 120  # Characters in a name or synonym.
MAX_WORDS = 50  # Synonyms for one object.
ROOT = Path(scene.ROOT)
FILE = ROOT / "src/objects.json"


def require(ok, why):
    if not ok:
        raise ValueError(why)


def encode(data):
    return (json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def digest(data):
    return hashlib.sha256(encode(data)).hexdigest()


def confirmation_digest(e):
    return digest([e["name"], e["at"], e["size"], e["yawDeg"], e["shape"]["digest"]])


class Inventory(dict):
    """The manifest plus the fingerprint of the file it was read from."""
    stamp = None


def file_stamp():
    return hashlib.sha256(FILE.read_bytes()).hexdigest() if FILE.exists() else None


@contextmanager
def one_writer():
    """An operating system lock, released even if the process is stopped."""
    path = ROOT / "tools/out/objects.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a+b") as f:
        try:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX)
        except ImportError:
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)  # waits up to ten seconds
        try:
            yield
        finally:
            if os.name == "nt":
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


def atomic(path, data):
    require(path.resolve().is_relative_to(ROOT.resolve()), "output outside project")
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".objects-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(encode(data))
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def header(data, fmt):
    require(isinstance(data, dict) and data.get("format") == fmt, f"expected {fmt}")
    require(data.get("version") == 1, f"unsupported {fmt} version {data.get('version')}")


def validate(doc):
    header(doc, FORMAT)
    require(isinstance(doc["places"], dict) and isinstance(doc["objects"], list), "bad inventory")
    ids, numbers = set(), set()
    for e in doc["objects"]:
        key, k, n = e["id"], e["place"], e["number"]
        require(isinstance(key, str) and re.fullmatch("[a-z0-9-]+", key) and key not in ids, "bad or duplicate id")
        require(type(k) is int and str(k) in doc["places"], "unknown place")
        require(type(n) is int and 1 <= n <= MAX_NUMBER and (k, n) not in numbers, "bad object number")
        require(e["shape"]["file"] == f"src/objects/{key}.json", "bad shape path")
        for v in (e["at"]["room"], e["at"]["world"], e["size"], e["seed"]):
            require(len(v) == 3 and all(map(math.isfinite, v)), f"invalid geometry for {key}")
        require(0 <= e["yawDeg"] < 180 and e["size"][0] >= e["size"][1] >= 0 and e["size"][2] >= 0,
                "invalid box")
        require(e["state"] in ("ok", "carried", "look") and e["confidence"]["name"] in NAME_SCORE
                and all(0 <= e["confidence"][f] <= 1 for f in ("position", "extent", "score")), "bad confidence")
        require(1 <= len(e["colors"]) <= 4 and all(len(c["rgb"]) == 3 and all(0 <= x <= 1 for x in c["rgb"])
                and 0 <= c["share"] <= 1 for c in e["colors"]), "bad palette")
        ids.add(key)
        numbers.add((k, n))


def load():
    if not FILE.exists():
        return Inventory(format=FORMAT, version=1, places={}, objects=[])
    data = FILE.read_bytes()
    doc = json.loads(data)
    validate(doc)
    doc = Inventory(doc)
    doc.stamp = hashlib.sha256(data).hexdigest()
    for e in doc["objects"]:
        if e.get("confirmed") and e["confirmed"]["digest"] != confirmation_digest(e):
            e["confirmed"] = None
    return doc


def runs(shape):
    a = np.frombuffer(base64.b64decode(shape["runs"], validate=True), "<u4").reshape(-1, 2).astype(np.int64)
    dims = shape["dims"]
    require(len(dims) == 3 and min(dims) > 0 and shape["voxel"] > 0 and len(a)
            and np.all(a[:, 1] > 0) and np.all(a[1:, 0] >= a[:-1].sum(1))
            and a[-1].sum() <= math.prod(dims), "invalid shape runs")
    return a


def read_shape(e):
    path = ROOT / e["shape"]["file"]
    # A process may have stopped between the two renames. The old manifest still owns its backup.
    for candidate in (path, path.with_suffix(".previous")):
        if candidate.is_file():
            shape = json.loads(candidate.read_bytes())
            if digest(shape) == e["shape"]["digest"]:
                header(shape, SHAPE)
                require((shape["id"], shape["place"]) == (e["id"], e["place"])
                        and runs(shape)[:, 1].sum() == e["shape"]["cells"], "shape mismatch")
                return shape
    raise ValueError(f"missing or changed shape for {e['id']}")


def metadata(doc):
    doc.setdefault("units", "meters")
    doc.setdefault("axes", dict(room=["u", "v", "height"], world=["x", "y", "z"], up="+Y",
                                size=["length", "width", "height"], yawDeg="+U toward +V"))
    for e in doc["objects"]:
        # Include both permanent identifiers so different scripts and duplicate names cannot collide.
        e.setdefault("key", f"p{e['place']}_{e['number']}_{e['id'].replace('-', '_')}")
        score(e)


@one_writer()
def save(doc, shapes, masks=None):
    require(getattr(doc, "stamp", None) == file_stamp(),
            "src/objects.json changed meanwhile, nothing saved. Run the command again.")
    metadata(doc)
    validate(doc)
    old = {e["id"]: e for e in load()["objects"]}
    backups = {}
    try:
        for e in doc["objects"]:
            key = e["id"]
            if e.get("confirmed") and e["confirmed"]["digest"] != confirmation_digest(e):
                e["confirmed"] = None
            if key not in shapes:
                if "problem" not in e:
                    read_shape(e)
                continue
            shape = shapes[key]
            require(digest(shape) == e["shape"]["digest"], "wrong shape digest")
            path = ROOT / e["shape"]["file"]
            if key in old:
                backup = path.with_suffix(".previous")
                atomic(backup, read_shape(old[key]))
                backups[path] = backup
            atomic(path, shape)
            if masks and key in masks:
                import objects_model
                objects_model.save_masks(sys.modules[__name__], e, masks[key], backups)
        atomic(FILE, doc)
        doc.stamp = file_stamp()
    except Exception:
        for path, backup in backups.items():
            os.replace(backup, path)
        raise
    for backup in backups.values():
        backup.unlink(missing_ok=True)


@contextmanager
def selected(k, frame=None):
    """Use scene's own transforms even for a saved calibration. Restore its import-time selection."""
    previous, cfg = scene.PLACE, scene.DEFS[k]
    try:
        if frame is not None:
            calibration = {name: frame[name] for name in ("scale", "floor", "rot", "flipX")}
            scene.DEFS[k] = dict(cfg, **calibration, room=frame)
        scene.select(k)
        yield
    finally:
        scene.DEFS[k] = cfg
        scene.select(previous)


def room_to_world(k, room):
    u, v, h = room
    with selected(k):
        x, z = scene.uv_to_xz(u, v)
        return np.array([x, h, z])


def world_to_room(k, world):
    x, h, z = world
    with selected(k):
        return np.array([*scene.to_uv(x, z), h])


def place_record(k):
    with selected(k):
        c = scene.CFG
        key = scene.capture_key(c["ply"])
        scan = dict(size=key["size"], digest=key["digest"], splats=scene.read_ply_header(c["ply"])[2])
        frame = dict(scale=c["scale"], flipX=c.get("flipX", False), rot=c.get("rot", [0]*3),
                     floor=c["floor"], C=scene.C.tolist(), A=scene.A.tolist(), N=scene.N.tolist())
        return dict(name=scene.NAMES[k], scan=scan, frame=frame, scaleFrom=c.get("scaleFrom", ""))


class Cloud:
    def __init__(self, k, frame=None):
        self.k = k
        self.raw = scene.raw(k)
        self.scale = scene.DEFS[k]["scale"]
        self.views = survey(k)
        self.sh = None
        self.picks = {}  # Share transient depth/front grids across outlines in one batch.
        # scene.world in blocks, so we need only one full array in addition to the shared map.
        self.points = np.empty((len(self.raw), 3))
        with selected(k, frame):
            for i in range(0, len(self.raw), CHUNK):
                block = self.raw[i:i+CHUNK]
                xyz = np.column_stack([block[c] for c in "xyz"]).astype(float)
                x, y, z = (xyz * scene.CFG["scale"] @ scene.rotation().T).T
                out = self.points[i:i+CHUNK]
                out[:, 0], out[:, 1] = scene.to_uv(x, z)
                out[:, 2] = y - scene.CFG["floor"]
            try:
                self.grid = stairs.load_floor()
            except FileNotFoundError:
                self.grid = None

    def ground(self, u, v):
        if not self.grid or not self.grid[1].size:
            return 0.
        with selected(self.k):
            return np.nan_to_num(stairs.floor_at(*self.grid, *scene.uv_to_xz(u, v)))


def grid(points, voxel=VOXEL):
    return np.floor(points / voxel).astype(np.int64)


def shape_grid(p, voxel=VOXEL):
    # Center cells on the room lattice, keeping the floor datum away from a boundary.
    return np.floor(p / voxel + .5 + 1e-8).astype(np.int64)


def make_shape(p, e, previous=None):
    cells = shape_grid(p)
    origin = cells.min(0)
    cells -= origin
    dims = (cells.max(0) + 1).tolist()
    require(math.prod(dims) < 2**32, "shape spans too many cells")
    filled = np.unique(np.ravel_multi_index(cells.T, dims, order="F"))
    starts = np.r_[0, np.flatnonzero(np.diff(filled) > 1) + 1]
    pairs = np.column_stack([filled[starts], np.diff(np.r_[starts, len(filled)])])
    shape = dict(previous or {}, format=SHAPE, version=1, id=e["id"], place=e["place"], voxel=VOXEL,
                 origin=((origin - .5) * VOXEL).tolist(), dims=dims,
                 runs=base64.b64encode(pairs.astype("<u4").tobytes()).decode())
    e["shape"] = dict(e.get("shape", {}), file=f"src/objects/{e['id']}.json", cells=len(filled), digest=digest(shape))
    return shape


def members(points, shape):
    """Sparse interval lookup. Only quantize points inside the local bounds."""
    a = runs(shape)
    origin, dims, voxel = np.array(shape["origin"]), shape["dims"], shape["voxel"]
    keep = np.ones(len(points), bool)
    for col, lo, n in zip(points.T, origin, dims):
        keep &= (col >= lo - 1e-8) & (col < lo + n * voxel + 1e-8)
    idx = np.flatnonzero(keep)
    cells = np.floor((points[idx] - origin) / voxel + 1e-8).astype(np.int64)
    valid = np.all((cells >= 0) & (cells < dims), axis=1)
    flat = np.ravel_multi_index(cells[valid].T, dims, order="F")
    start = np.searchsorted(a[:, 0], flat, side="right") - 1
    return idx[valid][(start >= 0) & (flat < a.sum(1)[start])]


def box(p):
    """Minimum-area upright rectangle over the plan hull, including line and point cases."""
    from scipy.spatial import ConvexHull, QhullError
    uv = p[:, :2]
    try:
        hull = uv[ConvexHull(uv).vertices]
        edge = hull - np.roll(hull, 1, axis=0)
    except QhullError:
        hull = uv
        longest = np.ptp(uv, axis=0).argmax()
        edge = (uv[uv[:, longest].argmax()] - uv[uv[:, longest].argmin()])[None]
    angles = np.unique(np.arctan2(edge[:, 1], edge[:, 0]) % (np.pi / 2))
    c, s = np.cos(angles), np.sin(angles)
    axes = np.array([[c, s], [-s, c]]).transpose(2, 0, 1)
    # Bound the angle-by-vertex temporary even for large curved groups.
    step = max(1, 1_000_000 // len(hull))
    areas = np.concatenate([np.ptp(hull @ axes[i:i+step].transpose(0, 2, 1), axis=1).prod(1)
                            for i in range(0, len(axes), step)])
    basis = axes[areas.argmin()]
    local = uv @ basis.T
    size = np.ptp(local, axis=0)
    center = (local.min(0) + size / 2) @ basis
    along = basis[int(size[1] > size[0])]
    yaw = round(float(np.degrees(np.arctan2(along[1], along[0])) % 180), 5) % 180
    height = np.ptp(p[:, 2])
    return np.r_[center, p[:, 2].min() + height/2], np.r_[np.sort(size)[::-1], height], yaw


def palette(col, op):
    colors = list(dict.fromkeys(placesheet.estimate_palette(col, op, k=4)))
    rgb = np.array([list(bytes.fromhex(c[1:])) for c in colors]) / 255
    nearest = np.argmin([np.sum((col - c)**2, axis=1) for c in rgb], axis=0)
    counts = np.bincount(nearest, minlength=len(colors))
    return [dict(rgb=rgb[i].round(5).tolist(), hex=colors[i], share=round(int(counts[i])/len(col), 5))
            for i in np.argsort(-counts, kind="stable") if counts[i]]


def survey(k):
    path = ROOT / "src/generated/survey.json"
    if not path.exists():
        path = ROOT / "tools/out/survey_views.json"
    views = json.loads(path.read_bytes()) if path.exists() else []
    return {i: c for i, c in enumerate(views) if c.get("place", 0) == k}


def eye(k, camera):
    return world_to_room(k, [camera["x"], camera["h"], camera["z"]])


def harmonics(x, y, z):
    """Real SH basis in the PLY's capture axes, excluding the constant term."""
    return np.array([-.488603*y, .488603*z, -.488603*x,
                     1.092548*x*y, -1.092548*y*z, .315392*(3*z*z-1), -1.092548*x*z, .546274*(x*x-y*y),
                     -.590044*y*(3*x*x-y*y), 2.890611*x*y*z, -.457046*y*(5*z*z-1),
                     .373176*z*(5*z*z-3), -.457046*x*(5*z*z-1), 1.445306*z*(x*x-y*y), -.590044*x*(x*x-3*y*y)])


def shine(cloud, idx, center, rgb):
    if cloud.sh is None:
        path = scene.DEFS[cloud.k]["ply"]
        off, props, n = scene.read_ply_header(path)
        count = sum(p.startswith("f_rest_") for p in props)
        cloud.sh = False
        if count and scene.DEFS[cloud.k].get("source", {}).get("format") != "splat":
            data = np.memmap(path, dtype="<f4", mode="r", offset=off, shape=(n, len(props)))
            # Match scene._decode before touching any SH column.
            visible = np.flatnonzero(1 / (1 + np.exp(-np.array(data[:, props.index("opacity")]))) > .05)
            cloud.sh = data, visible, [props.index(f"f_rest_{i}") for i in range(count)]
    if not cloud.sh:
        return None
    data, visible, cols = cloud.sh
    dirs = np.array([[v["x"], v["h"], v["z"]] for v in cloud.views.values()]).reshape(-1, 3)
    dirs = (room_to_world(cloud.k, center) - dirs) @ scene.rotation(cloud.k)
    dirs = dirs[np.linalg.norm(dirs, axis=1) > 0]
    if len(dirs) < 2:
        return 0.
    basis = harmonics(*(dirs / np.linalg.norm(dirs, axis=1)[:, None]).T)[:len(cols)//3]
    total = 0.
    for start in range(0, len(idx), 32768):
        values = data[np.ix_(visible[idx[start:start+32768]], cols)].reshape(-1, 3, len(cols)//3)
        luma = placesheet.LUMA_WEIGHTS @ values
        total += np.std(luma @ basis, axis=1).sum()
    return round(float(total / len(idx) / max(.01, rgb @ placesheet.LUMA_WEIGHTS)), 5)


def extent(p, center, size, yaw):
    # Occupied tiles on each of the four sides and the top, averaged over faces.
    c, s = np.cos(np.radians(yaw)), np.sin(np.radians(yaw))
    local = (p - center) @ [[c, -s, 0], [s, c, 0], [0, 0, 1]] + size / 2
    dims = np.maximum(1, np.ceil(size / VOXEL - 1e-5)).astype(int)
    tiles = np.clip(grid(local), 0, dims - 1)
    shares = []
    for axis, a, b in [(0, 1, 2), (1, 0, 2), (2, 0, 1)]:
        for end in ([size[axis]] if axis == 2 else [0, size[axis]]):
            face = tiles[abs(local[:, axis] - end) <= VOXEL]
            shares.append(len(np.unique(face[:, a] * dims[b] + face[:, b])) / (dims[a] * dims[b]))
    return round(float(np.mean(shares)), 4)


def score(e):
    conf = e["confidence"]
    flags = e.setdefault("flags", [])
    if "model" in e and conf["name"] in ("once", "seen"):
        # Count distinct cameras, including on entries saved before multi-view scoring.
        conf["name"] = "once" if e["model"]["views"] == 1 else "seen"
        if conf["name"] == "seen" and "seen once" in flags:
            flags.remove("seen once")
    if any(c["kind"] == "floor" for c in e.get("cuts", [])):
        e["cuts"] = [c for c in e["cuts"] if c["kind"] != "floor"]
        if not e["cuts"] and "clipped" in flags:
            flags.remove("clipped")
    if conf["name"] == "once" and "seen once" not in flags:
        flags.append("seen once")
    # Face coverage is weak evidence on a curved or perforated shell. A proposal has no name yet.
    evidence = 1. if conf["name"] == "guess" else NAME_SCORE[conf["name"]]
    geometry = .75*conf["position"] + .25*conf["extent"]
    risk = bool(set(flags) - {"seen once"}) or e.get("state") == "look"
    conf["score"] = round(min(evidence, geometry, conf["position"], FLAG_SCORE if risk else 1.), 4)


def measure(cloud, idx, e, previous=None):
    require(len(idx), "empty selection")
    p = cloud.points[idx]
    raw = cloud.raw[idx]
    col = np.column_stack([raw[c] for c in "rgb"])
    order = np.lexsort((raw["op"], *col.T, *p.T))
    p = p[order]
    center, size, yaw = box(p)
    at = dict(e.get("at", {}), room=center.round(6).tolist(), world=room_to_world(cloud.k, center).round(6).tolist())
    e.update(at=at, size=size.round(6).tolist(), yawDeg=yaw, colors=palette(col[order], raw["op"][order].astype(float)),
             seed=p[0].tolist(), views=[], shine=shine(cloud, idx[order], center, col[order].mean(0, dtype=float)))
    off = float(p[:, 2].min() - cloud.ground(*center[:2]))
    e.update(heightOffFloor=round(off, 5), standsOn="floor" if abs(off) <= 2*VOXEL else None,
             nearLimit=round(float(np.median(raw["smax"]) * scene.DEFS[cloud.k]["scale"] * NEAR_FACTOR), 4))
    e["confidence"]["extent"] = extent(p, center, size, yaw)
    score(e)
    return make_shape(p, e, previous)


def move_points(k, points, frame):
    """Old room -> capture -> current room, independent of current scan coverage."""
    with selected(k, frame):
        x, z = scene.uv_to_xz(*points[:, :2].T)
        capture = np.column_stack([x, points[:, 2]+frame["floor"], z]) @ scene.rotation() / frame["scale"]
    with selected(k):
        x, y, z = (capture @ scene.rotation().T * scene.CFG["scale"]).T
        return np.column_stack([*scene.to_uv(x, z), y-scene.CFG["floor"]])


def cell_centers(shape):
    """Expand only occupied runs, never a dense volume."""
    start, count = runs(shape).T
    offsets = np.cumsum(count) - count
    flat = np.arange(count.sum()) + np.repeat(start - offsets, count)
    cells = np.column_stack(np.unravel_index(flat, shape["dims"], order="F"))
    return shape["origin"] + (cells + .5) * shape["voxel"]


def reframe(cloud, e, frame):
    """Move the authored box itself. Re-fitting to whole cells can include a neighboring surface."""
    k = cloud.k
    t = np.radians(e["yawDeg"])
    c, s = np.cos(t), np.sin(t)
    offsets = (np.indices((2, 2, 2)).reshape(3, -1).T - .5) * e["size"]
    corners = e["at"]["room"] + offsets @ [[c, s, 0], [-s, c, 0], [0, 0, 1]]
    p = move_points(k, corners, frame)
    e["seed"] = move_points(k, np.array([e["seed"]]), frame)[0].tolist()
    center, size, yaw = box(p)
    e["at"].update(room=center.round(6).tolist(), world=room_to_world(k, center).round(6).tolist())
    off = float(center[2] - size[2]/2 - cloud.ground(*center[:2]))
    e.update(size=size.round(6).tolist(), yawDeg=yaw, heightOffFloor=round(off, 5),
             standsOn="floor" if abs(off) <= 2*VOXEL else None)


def differs(saved, current):
    return any(saved.get(key) != value for key, value in current.items())


def average(colors):
    return np.average([c["rgb"] for c in colors], axis=0, weights=[c["share"] for c in colors])


def same_finish(reference, share, mean, colors):
    """The mean survives a different palette split. Otherwise the main color must still cover its area."""
    kept = sum(c["share"] for c in colors if np.max(abs(np.array(reference) - c["rgb"])) <= CARRY_COLOR)
    return kept >= CARRY_SHARE*share or np.max(abs(average(colors) - mean)) <= CARRY_COLOR


def current_place(k):
    """The place as it is now, or the reason that it cannot be read."""
    if not 0 <= k < len(scene.DEFS):
        return None, f"place {k} is not in src/scene.json"
    try:
        return place_record(k), None
    except (OSError, ValueError, IndexError):
        return None, f"cannot read the scan of place {k}"


def mark_problems(doc, unreadable):
    """Set aside each entry that cannot be used. Its previous state returns once the cause is gone."""
    for e in doc["objects"]:
        why = unreadable.get(e["place"])
        if not why:
            try:
                read_shape(e)
            except (OSError, ValueError, KeyError, TypeError, IndexError):
                why = "missing or changed shape, drop it and add it again"
        if why:
            e["problem"] = dict(state=e.get("problem", e)["state"], why=why)
            e["state"] = "look"
        elif "problem" in e:
            e["state"] = e.pop("problem")["state"]


def check(doc, repair=False, offset=0, stale=False):
    require(offset >= 0, "--offset must be zero or greater")
    moved = carried = look = 0
    shapes = {}
    places = {int(key): current_place(int(key)) for key in doc["places"]}
    mark_problems(doc, {k: why for k, (_, why) in places.items() if why})
    for key, record in doc["places"].items():
        k = int(key)
        current, why = places[k]
        if why:
            continue
        changed = differs(record["scan"], current["scan"])
        reframed = differs(record["frame"], current["frame"])
        if not changed and not reframed:
            continue
        if stale:
            continue
        require(repair, "stale inventory, run python -I tools/objects.py check")
        cloud = Cloud(k)
        old = Cloud(k, record["frame"]) if reframed else cloud
        measured = []
        for e in doc["objects"]:
            if e["place"] != k:
                continue
            if "problem" in e:
                # Only the box can follow. A shape file that returns later belongs to the old scan or frame.
                e["problem"]["state"] = "look"
                e.update(confirmed=None, views=[])
                if reframed:
                    reframe(cloud, e, record["frame"])
                    e["shape"]["digest"] = None
                continue
            shape = read_shape(e)
            idx = members(old.points, shape)
            local = (old.points[idx] - shape["origin"]) / shape["voxel"]
            filled = len(np.unique(np.floor(local + 1e-8), axis=0)) / e["shape"]["cells"]
            e["overlap"] = round(filled, 5)
            if changed or not len(idx):
                e["confirmed"] = None
                e["state"] = "look"
                e["views"] = []
                # Compare with the original color even after a scan with a different finish.
                if "referenceColor" not in e:
                    e["referenceShare"] = e["colors"][0]["share"]
                reference = e.setdefault("referenceColor", e["colors"][0]["rgb"])
                mean = e.setdefault("referenceMean", average(e["colors"]).tolist())
                if len(idx):
                    raw = cloud.raw[idx]
                    col = np.column_stack([raw[c] for c in "rgb"])
                    order = np.lexsort((raw["op"], *col.T, *cloud.points[idx].T))
                    colors = palette(col[order], raw["op"][order].astype(float))
                    if filled >= CARRY_FILL:
                        e["colors"] = colors
                        if same_finish(reference, e.get("referenceShare", 1.), mean, colors):
                            e["state"] = "carried"
            if reframed:
                frame = record["frame"]
                reframe(cloud, e, frame)
                e["nearLimit"] *= current["frame"]["scale"] / frame["scale"]
                # A partial scan must not redefine the reference on a calibration change.
                if filled == 1 and not changed and e["state"] == "ok":
                    points = cloud.points[idx]
                else:
                    points = move_points(k, cell_centers(shape), frame)
                shapes[e["id"]] = make_shape(points, e, shape)
                e["cuts"] = []
                if e.get("confirmed"):
                    e["confirmed"]["digest"] = confirmation_digest(e)
            if len(idx) and e["state"] != "look":
                measured.append((e, idx))
            moved += reframed
            carried += changed and e["state"] == "carried"
            look += e["state"] == "look"
        views.best_views(cloud, measured)
        for part in ("scan", "frame"):
            record[part].update(current.pop(part))
        record.update(current)
    if repair:
        metadata(doc)
        if doc["places"] and (moved or carried or look or doc != json.loads(FILE.read_bytes())):
            save(doc, shapes)
        entries = sorted(doc["objects"], key=lambda e: e["state"] != "look")
        reports = [f"{e['id']}  look  {e['problem']['why']}" if "problem" in e else
                   f"{e['id']}  overlap {e.get('overlap', 1.):.1%}  {e['state']}" for e in entries]
        look = sum(e["state"] == "look" for e in entries)
        page(reports, offset, [f"{moved} moved, {carried} carried, {look} look"])


def limited(lines, summary=""):
    limit = MAX_LINES - int(bool(summary) or len(lines) > MAX_LINES)
    for line in lines[:limit]:
        print(line[:90])
    if len(lines) > limit:
        summary = f"{len(lines)-limit} more. " + summary
    if summary:
        print(summary.strip()[:90])


def proposal_path(k):
    return Path(scene.out("objects/proposals.json", k))


def page(lines, offset, notes):
    require(offset >= 0, "--offset must be zero or greater")
    limit = MAX_LINES - len(notes) - 1
    shown = lines[offset:offset+limit]
    end = offset + len(shown)
    next_page = f", next --offset {end}" if end < len(lines) else ""
    limited(shown + notes, f"{len(lines)} total{next_page}")


def cut_text(e):
    return " ".join(f"{c['kind']}~{c['meters']:.2f}m" for c in e.get("cuts", []))


def priority(e):
    """Prefer supported, upright objects over broad horizontal scraps or boundary cuts."""
    cells = int(runs(e["shape"])[:, 1].sum())
    length, width, height = e["size"]
    aspect = min(2., max(.5, height / max(length, VOXEL)))
    coverage = .04 + min(.3, e["confidence"]["extent"])
    edge = .5 if "scan edge" in e["flags"] else 1.
    return (-math.sqrt(cells * coverage) * aspect * edge, e["at"]["room"])


def propose(k, bounds, offset=0):
    require(offset >= 0, "--offset must be zero or greater")
    if offset and proposal_path(k).exists():
        cached = proposal_file(k, place_record(k))
        if bounds is None or bounds == cached.get("bounds"):
            show_proposals(cached, offset)
            return
    cloud = Cloud(k)
    eyes = [eye(k, c) for c in cloud.views.values()]
    idx, planes, stats = search.search_area(cloud, bounds, eyes)
    proposals, measured = [], []
    for group in search.groups(cloud, idx, stats) if len(idx) else ():
        p = cloud.points[group]
        center, dims, _ = box(p)
        size = dims.max()
        if size > SIZE[1] and (dims[2] > search.POST_HEIGHT or dims[0] > search.POST_WIDTH):
            stats["large"] += 1
            stats.setdefault("oversize", []).append(dict(at=center.round(2).tolist(), size=dims.round(2).tolist()))
        elif size < SIZE[0]:
            stats["tiny"] += 1
        else:
            e = dict(id="proposal", place=k, confidence=dict(name="guess", position=PROPOSED))
            shape = measure(cloud, group, e)
            search.warnings(cloud, p, e, planes, bounds, eyes, cloud.limits)
            score(e)
            del e["id"], e["confidence"]["score"]  # The flags are the only evidence about a proposal.
            e["shape"] = shape
            proposals.append(e)
            measured.append((e, group))
    views.best_views(cloud, measured)
    proposals.sort(key=priority)
    for number, e in enumerate(proposals, 1):
        e["n"] = number
    path = proposal_path(k)
    rec = place_record(k)
    data = dict(place=k, frame=rec["frame"], proposals=proposals, planes=planes, dropped=stats,
                settings=cloud.settings, bounds=bounds)
    atomic(path, data)
    # Keep the order-sensitive capture fingerprint separate from the reproducible proposals.
    atomic(path.with_suffix(".stamp"), dict(scan=rec["scan"], digest=digest(data)))
    show_proposals(data, offset)


def show_proposals(data, offset):
    planes, stats, proposals = data["planes"], data["dropped"], data["proposals"]
    lines = []
    for e in proposals:
        number = e["n"]
        u, v, h = e["at"]["room"]
        dims = "x".join(f"{x:.2f}" for x in e["size"])
        reasons = [f for f in e["flags"] if f != "clipped"]
        if e["cuts"]:
            reasons.append(cut_text(e))
        risk = " ? " + ", ".join(reasons) if reasons else ""
        lines.append(f"{number}  {dims}m {u:.2f},{v:.2f},{h:.2f} {e['colors'][0]['hex']}{risk}")
    notes = [*RECALL, f"dropped {stats['faint']} faint splats, {stats['tiny']} tiny groups, {stats['capped']} over cap"]
    if stats["large"]:
        notes.append(f"{stats['large']} too large, outline them. First locations in meters, details in JSON.")
        for big in stats.get("oversize", [])[:2]:
            notes.append("x".join(map(str, big["size"])) + " at " + ",".join(map(str, big["at"])))
    if planes:
        labels = [f"{a['kind']} {a['axis']}={a['level']:.2f}" for a in planes]
        notes.append("removed " + ", ".join(labels[:4]) + (" (more in JSON)" if len(labels) > 4 else ""))
    if not proposals:
        frame = data["frame"]
        notes.extend([f"No groups in {SIZE[0]}-{SIZE[1]} m range. {stats['outside']} outside search, "
                      f"{stats['below']} below floor.",
                      f"Check src/scene.json scale={frame['scale']:g}, floor={frame['floor']:g} and Survey coverage.",
                      "Run python -I tools/plystats.py public/scene.ply first, then tools/floorfit.py."])
    page(lines, offset, notes)


def seen(place, camera):
    """Depth, transient front contributors and RGB on a 320 by 180 grid."""
    return views.blend(Cloud(scene.place_index(place)), camera)


def proposal_file(k, rec):
    path = proposal_path(k)
    why = "missing or stale groups, run objects.py propose"
    require(path.exists() and path.with_suffix(".stamp").exists(), why)
    data = json.loads(path.read_bytes())
    stamp = json.loads(path.with_suffix(".stamp").read_bytes())
    require(data["place"] == k and not differs(rec["frame"], data["frame"]) and not differs(rec["scan"], stamp["scan"])
            and stamp["digest"] == digest(data), why)
    require("outside" in data.get("dropped", {}), why)
    return data


def load_proposals(k, rec):
    data = proposal_file(k, rec)
    opacity = data.get("settings", {}).get("opacity", search.MIN_OPACITY)
    return {e["n"]: dict(e, opacity=opacity) for e in data["proposals"]}


def one_line(text):
    """Visible text in any script on one line, without control, direction or unassigned characters."""
    return (isinstance(text, str) and len(text) <= NAME_LENGTH and bool(text.strip(JOINERS + " "))
            and all(c in JOINERS or c == " " or unicodedata.category(c)[0] not in "CZ" for c in text))


def names(item):
    name, words, kind = item.get("name"), item.get("words", []), item.get("kind", "thing")
    require(one_line(name), f"expected name, one line of up to {NAME_LENGTH} characters")
    require(isinstance(words, list) and len(words) <= MAX_WORDS and all(map(one_line, words)),
            f"expected words, up to {MAX_WORDS} short texts")
    require(kind in ("thing", "surface", "sign", "light", "opening", "person"), "invalid kind")
    return name.strip(), words, kind


def new_entry(doc, k, item, suffix, position):
    name, words, kind = names(item)
    name += suffix
    base = re.sub("[^a-z0-9]+", "-", name.lower()).strip("-")[:36].rstrip("-") or "object"
    if re.fullmatch(r"con|prn|aux|nul|com[1-9]|lpt[1-9]", base):
        base = "object-" + base
    used = {e["id"] for e in doc["objects"]}
    key = base
    i = 1
    while key in used or (ROOT / f"src/objects/{key}.json").exists():
        i += 1
        key = f"{base}-{i}"
    record = doc["places"][str(k)]
    n = record["nextNumber"]
    require(n <= MAX_NUMBER, "all 255 numbers used for this place")
    record["nextNumber"] += 1
    e = dict(id=key, number=n, name=name, kind=kind, words=words, place=k, note="", selection=None,
             confirmed=None, state="ok", confidence=dict(name="seen" if "also" in item else "once", position=position))
    e["from"] = "agent+scan"
    if "also" in item and item["view"] == item["also"]["view"]:
        e["confidence"]["name"] = "once"
    if kind == "person":
        e["mayAppear"] = None
    doc["objects"].append(e)
    return e


def only_drops(items):
    return isinstance(items, list) and all(isinstance(item, dict) and set(item) == {"drop"} for item in items)


def batch_jobs(doc, k, items):
    """Check names, references and all pixel masks before decoding the scan."""
    # Dropping must work without a readable scan.
    rec = doc["places"].get(str(k), {}) if only_drops(items) else doc["places"].setdefault(str(k), place_record(k))
    entries = {e["id"]: e for e in doc["objects"] if e["place"] == k}
    # --place cannot select a place that has been removed. Its entries can still be dropped.
    orphans = {e["id"]: e for e in doc["objects"] if e["place"] >= len(scene.DEFS)}
    rec.setdefault("nextNumber", max((e["number"] for e in entries.values()), default=0) + 1)
    cameras, proposals = survey(k), None
    candidates = None
    jobs = []

    def pixels(spec):
        views.mask(spec)
        require(type(spec["view"]) is int and spec["view"] in cameras, "unknown view for this place")
        return spec

    def groups(numbers):
        nonlocal proposals
        if proposals is None:
            proposals = load_proposals(k, rec)
        ns = numbers if isinstance(numbers, list) else [numbers]
        require(ns and all(type(n) is int and n in proposals for n in ns)
                and len(set(ns)) == len(ns), "bad proposal number")
        return [proposals[n] for n in ns]

    for line, item in enumerate(items, 1):
        try:
            require(isinstance(item, dict), "expected object")
            if "m" in item or any(isinstance(item.get(a), dict) and "m" in item[a] for a in ("grow", "replace")):
                import objects_model
                module = sys.modules[__name__]
                if candidates is None:
                    candidates = objects_model.candidates_for(module, k, rec)
                jobs.append((line, *objects_model.model_job(module, doc, k, entries, item, candidates)))
            elif set(item) == {"drop"}:
                key = item["drop"]
                require(key in entries or key in orphans, "unknown object")
                e = entries.pop(key, None) or orphans.pop(key)
                doc["objects"].remove(e)
                jobs.append((line, e, "drop", None))
            elif set(item) in ({"id", "grow"}, {"id", "cut"}):
                require(item["id"] in entries, "unknown object")
                action = "cut" if "cut" in item else "grow"
                arg = item[action]
                if action == "grow" and isinstance(arg, dict) and set(arg) == {"n"}:
                    jobs.append((line, entries[item["id"]], "extend", groups(arg["n"])))
                else:
                    jobs.append((line, entries[item["id"]], action, pixels(arg)))
            elif "n" in item:
                require(set(item) <= {"n", "each", "name", "words", "kind"}, "unexpected proposal field")
                selected_groups = groups(item["n"])
                each = item.get("each", False)
                require(type(each) is bool, "each must be true or false")
                for i, group in enumerate(([g] for g in selected_groups) if each else [selected_groups], 1):
                    e = new_entry(doc, k, item, f" {i}" if each else "", PROPOSED)
                    entries[e["id"]] = e
                    jobs.append((line, e, "groups", group))
            else:
                spec = {a: b for a, b in item.items() if a not in {"name", "words", "kind", "also"}}
                picks = [pixels(spec)]
                if "also" in item:
                    picks.append(pixels(item["also"]))
                e = new_entry(doc, k, item, "", SINGLE)
                entries[e["id"]] = e
                jobs.append((line, e, "pick", picks))
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            raise ValueError(f"batch line {line}: {exc}") from exc
    return jobs


def forget_reference(e):
    for key in ("referenceColor", "referenceShare", "referenceMean"):
        e.pop(key, None)


def add(doc, k, batch):
    items = json.loads(Path(batch).read_bytes())
    require(isinstance(items, list) and items, "expected a nonempty batch list")
    jobs = batch_jobs(doc, k, items)
    cloud = Cloud(k) if any(job[2] != "drop" for job in jobs) else None
    shapes, measured, lines, before = {}, {}, {}, {}
    masks = {}
    for line, e, action, spec in jobs:
        key = e["id"]
        old = None
        try:
            if action == "drop":
                measured.pop(key, None)
                shapes.pop(key, None)
                lines[key] = f"dropped {key}"
                continue
            if action in ("cut", "grow", "extend", "model-grow", "model-replace"):
                before.setdefault(key, (e["shape"], e["size"]))
                old = shapes.get(key) or read_shape(e)
            if action.startswith("model-"):
                import objects_model
                idx = objects_model.selection(sys.modules[__name__], cloud, e, action, spec, old, masks,
                                              doc["places"][str(k)]["frame"])
            elif action in ("cut", "grow"):
                picked = views.pick(cloud, spec, VOXEL)
                idx = members(cloud.points, old)
                if action == "cut":
                    cut = make_shape(cloud.points[picked], dict(id=key, place=k))
                    idx = np.delete(idx, members(cloud.points[idx], cut))
                else:
                    idx = np.union1d(idx, picked)
            elif action in ("groups", "extend"):
                idx = np.unique(np.concatenate([members(cloud.points, g["shape"]) for g in spec]))
                idx = idx[cloud.raw["op"][idx] >= spec[0]["opacity"]]
                if old:
                    idx = np.union1d(members(cloud.points, old), idx)
                    spec = [e, *spec]
                e["flags"] = list(dict.fromkeys(flag for g in spec for flag in g.get("flags", [])))
                e["cuts"] = [cut for g in spec for cut in g.get("cuts", [])]
            else:
                idx = views.pick(cloud, spec[0], VOXEL)
                if len(spec) == 2:
                    other = views.pick(cloud, spec[1], VOXEL)
                    idx, agreement = views.combine(cloud, idx, other, spec, AGREE)
                    e["confidence"]["position"] = round(agreement, 4)
                    if agreement < DOUBTFUL:
                        e["flags"] = ["views disagree"]
            e["state"] = "ok"  # The user or agent has just marked it in the current scan.
            shapes[key] = measure(cloud, idx, e, old)
            forget_reference(e)
            e.pop("overlap", None)
            measured[key] = e, idx
            lines[key] = e
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            raise ValueError(f"batch line {line}: {exc}") from exc
    views.best_views(cloud, list(measured.values()))
    save(doc, shapes, masks)
    limited([line if isinstance(line, str) else description(line, before.get(key))
             for key, line in lines.items()], CONFIDENCE)


def model_views(e):
    if "model" not in e:
        return ""
    count = e["model"]["views"]
    return f" {count} view" + ("" if count == 1 else "s")


def description(e, before=None):
    c = e["confidence"]
    seen = model_views(e)
    if before:
        shape, size = before
        delta = e["shape"]["cells"] - shape["cells"]
        detail = f" score {c['score']:.2f}{seen}" if seen else ""
        if shape["digest"] == e["shape"]["digest"]:
            return f"{e['id']} unchanged{detail}"
        change = ",".join(f"{x:+.2f}" for x in np.subtract(e["size"], size))
        return f"{e['id']} {delta:+d} cells, size change {change}m{detail}"
    reasons = ["position"] if c["position"] < DOUBTFUL else []
    if c["score"] < DOUBTFUL and not reasons and not e.get("flags"):
        reasons.append("coverage")
    if NAME_SCORE[c["name"]] < DOUBTFUL:
        reasons.append("name")
    reasons.extend(e.get("flags", []))
    warning = (" ? " if c["score"] < DOUBTFUL else " ") + ", ".join(reasons)
    return f"{e['number']} {e['id']}  score {c['score']:.2f}{seen}{warning} {cut_text(e)}".rstrip()


def color_words(rgb):
    hue, sat, value = colorsys.rgb_to_hsv(*rgb)
    if value < .16:
        return {"black"}
    if sat < .16:
        return {"white"} if value > .85 else {"gray", "grey"}
    degrees = hue * 360
    if 12 <= degrees < 50 and value < .65:
        return {"brown"}
    if degrees >= 325 and value > .75 and sat < .6:
        return {"pink"}
    for end, name in [(15, "red"), (45, "orange"), (70, "yellow"), (165, "green"), (195, "cyan"),
                      (255, "blue"), (295, "purple"), (340, "pink"), (360, "red")]:
        if degrees < end:
            return {name}


def tokens(text):
    return set(re.findall(r"\w+", text.casefold())) - {"the", "a", "an"}


def matches(entries, query):
    """Literal id, name and synonyms take precedence over measured color."""
    wanted = tokens(query)
    ranked = []
    for e in entries:
        words = tokens(" ".join([e["name"], *e["words"]]))
        if e["id"] == query:
            rank = 0
        elif wanted and wanted <= words:
            rank = 1
        elif wanted and wanted <= words | color_words(e["colors"][0]["rgb"]):
            rank = 2
        else:
            continue
        ranked.append((rank, e))
    return [e for _, e in sorted(ranked, key=lambda r: r[0])]


def find(entries, query):
    query = query.strip().casefold()
    if any(e["id"] == query for e in entries):
        return matches(entries, query)[:FIND_LIMIT]
    parts = re.split(r"\bnear(?:est)?\b", query, maxsplit=1)
    if len(parts) == 1:
        return matches(entries, query)[:FIND_LIMIT]
    subject, landmark = (s.strip() for s in parts)
    anchors = matches(entries, landmark)
    nearby = []
    for e in matches(entries, subject) if subject else entries:
        if e in anchors:
            continue
        distances = [math.dist(e["at"]["room"], a["at"]["room"]) for a in anchors if a["place"] == e["place"]]
        if distances:
            nearby.append((min(distances), e))
    return [e for _, e in sorted(nearby, key=lambda item: item[0])[:FIND_LIMIT]]


def ask(doc, args):
    entries = [e for e in doc["objects"] if not PLACE_FLAG or e["place"] == scene.PLACE]
    if args.command == "subject":
        entry = next((e for e in entries if e["id"] == args.id), None)
        require(entry, "no matching id")
        require(entry["place"] < len(scene.DEFS), entry.get("problem", {}).get("why"))
        k = entry["place"]
        call = f"atPlace({k}, " if k else "at("
        print(f'{json.dumps(entry["id"])}: {call}{", ".join(map(str, entry["at"]["room"]))}),')
        return
    for e in entries:
        score(e)
    if args.command == "find":
        entries = find(entries, args.words)
    lines = []
    for e in entries:
        pos = ",".join(f"{v:.2f}" for v in e["at"]["room"])
        state = "" if e["state"] == "ok" else " " + e["state"]
        mark = " ?" if e["confidence"]["score"] < DOUBTFUL else ""
        warning = ", ".join(([e["problem"]["why"]] if "problem" in e else []) + e.get("flags", []))
        identity = f"{e['id']} {e['name']}"
        if len(identity) > 80:
            identity = f"{e['name']} p{e['place']}#{e['number']}"
        label = f"{identity} {e['confidence']['score']:.2f}{model_views(e)}{state}{mark} {warning}".rstrip()
        detail = f" p{e['place']} {pos} {e['colors'][0]['hex']}"
        lines.append(label + detail if len(label + detail) <= 90 else label)
    if args.command == "find":
        limited(lines or ["No match."])
    elif len(lines) > 28 or args.offset or any(e.get("flags") for e in entries) or (lines and len(lines[0]) > 75):
        page(lines, args.offset, [CONFIDENCE])
    elif lines:
        lines[0] = f"{len(lines)} total | " + lines[0] + " | confidence from name, position, coverage"
        limited(lines)
    else:
        print("No objects. 0 total.")


def usable(e, purpose):
    require(purpose in ("draft", "send"), "expected draft or send")
    record = e.get("confirmed")
    if e["state"] == "look" or not record or record["digest"] != confirmation_digest(e):
        return False
    return record["by"] == "user" or (record["by"] == "agent" and (
        AGENT_CONFIRM == "always" or (purpose == "draft" and AGENT_CONFIRM == "drafts")))


def confirm(doc, args):
    require(bool((args.said or "").strip()) == (args.by == "user"), "give --said only for user confirmation")
    entries = {e["id"]: e for e in doc["objects"] if not PLACE_FLAG or e["place"] == scene.PLACE}
    for key in args.ids:
        require(key in entries, "unknown object")
        e = entries[key]
        require("problem" not in e, f"{key}: {e.get('problem', {}).get('why')}")
        require(args.by == "user" or e["state"] != "look", f"{key} needs another look")
        require(args.by != "agent" or (e.get("confirmed") or {}).get("by") != "user",
                f"{key} already confirmed by user")
        if e["state"] == "look":
            e["state"] = "ok"
            forget_reference(e)
        e["confirmed"] = dict(by=args.by, at=datetime.now(timezone.utc).isoformat(), digest=confirmation_digest(e))
        if args.by == "user":
            e["confirmed"]["said"] = args.said
        require(usable(e, "draft"), "agent confirmation disabled")
    save(doc, {})
    print(f"{len(args.ids)} confirmed by {args.by}")


def safe_streams():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(line_buffering=True, errors="backslashreplace")
        except (AttributeError, ValueError, OSError):
            pass


def main():
    safe_streams()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check").add_argument("--offset", type=int, default=0)
    confirmation = commands.add_parser("confirm")
    confirmation.add_argument("ids", nargs="+")
    confirmation.add_argument("--by", choices=("agent", "user"), required=True)
    confirmation.add_argument("--said")
    commands.add_parser("list").add_argument("--offset", type=int, default=0)
    commands.add_parser("find").add_argument("words")
    commands.add_parser("subject").add_argument("id")
    commands.add_parser("add").add_argument("--batch", required=True)
    proposals = commands.add_parser("propose")
    proposals.add_argument("--box", metavar="u0,u1,v0,v1[,h0,h1]")
    proposals.add_argument("--offset", type=int, default=0)
    export = commands.add_parser("export")
    export.add_argument("--format", choices=("csv", "json", "usda", "all"), default="all")
    export.add_argument("--all", action="store_true", help="a draft with every object and its status")
    argv = sys.argv[1:]
    if "--box" in argv:  # argparse mistakes a comma list starting with a minus sign for an option.
        i = argv.index("--box")
        if i + 1 < len(argv):
            argv[i:i+2] = ["--box=" + argv[i+1]]
    args = parser.parse_args(argv)
    doc = load()
    # Dropping needs no measurement, so a stale inventory must not prevent it.
    stale = args.command == "add" and only_drops(json.loads(Path(args.batch).read_bytes()))
    check(doc, args.command == "check", getattr(args, "offset", 0), stale)
    if args.command == "confirm":
        confirm(doc, args)
    elif args.command == "propose":
        propose(scene.PLACE, args.box, args.offset)
    elif args.command == "add":
        add(doc, scene.PLACE, args.batch)
    elif args.command == "export":
        from types import SimpleNamespace
        import objects_export
        inventory = SimpleNamespace(ROOT=ROOT, PLACE_FLAG=PLACE_FLAG, scene=scene, place_record=place_record,
                                    metadata=metadata, usable=usable, require=require)
        objects_export.run(inventory, doc, args)
    elif args.command != "check":
        ask(doc, args)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, IndexError) as exc:
        sys.exit("objects: " + " ".join(str(exc).split())[:82])

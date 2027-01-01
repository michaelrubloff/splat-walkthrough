"""The exchange file in plain Python: reading, axes, strips, and the numbers a person changed.

Standard library only, Python 3.11, and no `bpy`, so it is tested without Blender.
`node review/review.mts exchange export` writes the file, and `exchange import`
takes back what `apply_moves` returns.

The film's world is right-handed with +Y up; Blender's has +Z up. Both cameras look down their own -Z with +Y up, so
only the world turns: (x, y, z) -> (x, -z, y).
"""
import copy
import json
import math
import os
import re
import tempfile

MAX_BYTES = 32 * 1024 * 1024
STEP = 0.001  # a changed number is rounded to this; less than half of it is the noise of 32-bit positions
FIELD_KEYS = {"ref", "path", "value", "unit", "edit", "why", "base"}
TOP_KEYS = {"format", "version", "conventions", "project", "film", "room", "scan", "places", "waypoints", "subjects",
            "stops", "camera", "rows", "fields"}
REF_KEYS = {"PATH": {"list", "index"}, "SUBJ": {"list", "name"}, "LOOKS": {"list", "index"}, "LEANS": {"list", "index"},
            "EFFECTS": {"list", "index"}, "PORTAL_KEYS": {"list", "index"}, "GFX": {"list", "index", "name"}}
PATHS = {
    "PATH": r"u|v|dwell|speed",
    "SUBJ": r"u|v|y",
    "LOOKS": r"o|dur",
    "LEANS": r"o|fwd|side|down|inDur|hold|outDur",
    "EFFECTS": r"(at|back)(\.o)?",
    "PORTAL_KEYS": r"(ignite|close)(\.o)?|openS|closeS",
    "GFX": r"t0|until|fx\.[0-9]+\.(at|back)(\.o)?",
}


class ExchangeError(ValueError):
    """The file or what was moved cannot be used. The message is one line for the person."""


def _need(ok, why):
    if not ok:
        raise ExchangeError(why)


def _is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def _is_number(x):
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return False
    try:
        return math.isfinite(x)
    except OverflowError:  # an integer no float can hold
        return False


def _numbers(x, count):
    return isinstance(x, list) and len(x) == count and all(map(_is_number, x))


def _key(ref, path=()):
    return (ref.get("list"), ref.get("index"), ref.get("name"), tuple(path))


# ------------------------------------------------------------------ the file --

def _object(pairs):
    out = dict(pairs)
    _need(len(out) == len(pairs), "The file has the same key twice in one object.")
    return out


def _constant(name):
    raise ExchangeError(f"The file holds {name}, which is not a number.")


def load(path):
    """Read and check an exchange file."""
    with open(path, "rb") as f:
        data = f.read(MAX_BYTES + 1)
    _need(len(data) <= MAX_BYTES, "The file is larger than 32 MB.")
    try:
        doc = json.loads(data.decode("utf-8-sig"), object_pairs_hook=_object, parse_constant=_constant)
    except ExchangeError:
        raise
    except (ValueError, RecursionError) as err:
        raise ExchangeError("The file is not valid JSON.") from err
    return check(doc)


def check(doc):
    """Raise ExchangeError unless `doc` is an exchange file this module can use; returns it."""
    _need(isinstance(doc, dict) and doc.get("format") == "splat-walkthrough-exchange", "This is not an exchange file.")
    _need(_is_int(doc.get("version")) and doc["version"] == 1, "This exchange file has another version than 1.")
    extra = sorted(set(doc) - TOP_KEYS)
    _need(not extra, f"The file has an unknown key {extra[:1]}.")
    for key, kind in (("film", dict), ("room", dict), ("scan", dict), ("camera", dict), ("rows", list), ("fields", list),
                      ("waypoints", list), ("subjects", list)):
        _need(isinstance(doc.get(key), kind), f"The file has no usable {key}.")
    fps = doc["film"].get("fps")
    _need(_is_number(fps) and fps > 0, "The film's fps is not a number above 0.")
    _need(all(_numbers(doc["room"].get(k), 2) for k in "CAN"), "The room frame is not three pairs of numbers.")
    _need(_numbers(doc["scan"].get("matrix"), 16), "The scan's matrix is not 16 numbers.")
    for key, count in (("pos", 3), ("quat", 4)):
        frames = doc["camera"].get(key)
        _need(isinstance(frames, list) and all(_numbers(f, count) for f in frames), f"The camera's {key} is not numbers.")
    for w in doc["waypoints"]:
        _need(isinstance(w, dict) and _is_int(w.get("index")) and _is_number(w.get("floorY")), "A waypoint is not usable.")
    seen = set()
    for i, f in enumerate(doc["fields"]):
        _check_field(i, f)
        key = _key(f["ref"], f["path"])
        _need(key not in seen, f"{_name(f)} is in the file twice.")
        seen.add(key)
    ids = set()
    for row in doc["rows"]:
        _need(isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"] not in ids and isinstance(row.get("entries"), list),
              "A timeline row is not usable.")
        ids.add(row["id"])
        for e in row["entries"]:
            _need(isinstance(e, dict) and isinstance(e.get("label"), str) and _is_number(e.get("t0")) and _is_number(e.get("t1")),
                  f"An entry of the row {row['id']!r} is not usable.")
            for edge in ("start", "end"):
                _need(e.get(edge) is None or (_is_int(e[edge]) and 0 <= e[edge] < len(doc["fields"])),
                      f"An entry of the row {row['id']!r} points at no field.")
    return doc


def _check_field(i, f):
    _need(isinstance(f, dict) and not set(f) - FIELD_KEYS, f"Field {i} is not a field.")
    ref, path = f.get("ref"), f.get("path")
    _need(isinstance(ref, dict) and isinstance(ref.get("list"), str) and ref["list"] in REF_KEYS and set(ref) == REF_KEYS[ref["list"]],
          f"Field {i} names an unknown entry.")
    _need("index" not in ref or (_is_int(ref["index"]) and ref["index"] >= 0), f"Field {i} has an index that is not a whole number.")
    _need("name" not in ref or isinstance(ref["name"], str), f"Field {i} has a name that is not text.")
    _need(isinstance(path, list) and all(isinstance(p, str) or _is_int(p) for p in path)
          and re.fullmatch(PATHS[ref["list"]], ".".join(map(str, path))), f"Field {i} names an unknown number.")
    _need("value" in f and isinstance(f.get("edit"), bool), f"Field {i} is not complete.")
    for key in ("value", "base"):
        _need(f.get(key) is None or _is_number(f[key]), f"Field {i} has a {key} that is not a number.")


def save(doc, path, *, replace=True):
    """Check and write the file through a temporary file beside it."""
    check(doc)
    path = os.path.abspath(path)
    data = (json.dumps(doc, allow_nan=False, separators=(",", ":")) + "\n").encode("ascii")
    fd, temp = tempfile.mkstemp(prefix=".exchange-", suffix=".tmp", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        if replace:
            os.replace(temp, path)
        else:
            # Publish the complete file only if its name is still free.
            os.link(temp, path)
            os.unlink(temp)
    except BaseException:
        os.unlink(temp)
        raise


# ------------------------------------------------------------------ axes --

def to_blender(p):
    x, y, z = p
    return [x, -z, y]


def from_blender(p):
    x, y, z = p
    return [x, z, -y]


def quat_to_blender(q):
    """A camera's [x, y, z, w] in the film's world as Blender's (w, x, y, z): a quarter turn about X, then the camera."""
    x, y, z, w = q
    h = math.sqrt(0.5)
    return [h * (w - x), h * (x + w), h * (y - z), h * (z + y)]


def scan_matrix(doc):
    """The scan object's matrix_world: rows, Z up. The PLY's own coordinates go in unchanged."""
    m = doc["scan"]["matrix"]
    x, y, z, w = ([m[4 * col + row] for col in range(4)] for row in range(4))
    return [x, [-c for c in z], y, w]


def room_to_world(room, u, v):
    c, a, n = room["C"], room["A"], room["N"]
    return c[0] + u * a[0] + v * n[0], c[1] + u * a[1] + v * n[1]


def world_to_room(room, x, z):
    """The full inverse: a room's axes are rounded, so they are not exactly unit length or square to each other."""
    c, a, n = room["C"], room["A"], room["N"]
    det = a[0] * n[1] - a[1] * n[0]
    _need(abs(det) > 1e-9, "The room's two axes are parallel, so a place in the world has no room position.")
    dx, dz = x - c[0], z - c[1]
    return (dx * n[1] - dz * n[0]) / det, (dz * a[0] - dx * a[1]) / det


# ------------------------------------------------------------------ objects and strips --

def _name(field):
    ref = field["ref"]
    index = f"[{ref['index']}]" if "index" in ref else ""
    name = f" {ref['name']!r}" if "name" in ref else ""
    return f"{ref['list']}{index}{name} {'.'.join(map(str, field['path']))}"


def _by_key(doc):
    return {_key(f["ref"], f["path"]): f for f in doc["fields"]}


def positions(doc):
    """Where the waypoints and subjects stand: [{object, ref, location}], in Blender's axes."""
    fields = _by_key(doc)
    floors = {w["index"]: w["floorY"] for w in doc["waypoints"]}
    out = []
    for f in doc["fields"]:
        ref = f["ref"]
        if ref["list"] not in ("PATH", "SUBJ") or f["path"] != ["u"]:
            continue
        v = fields.get(_key(ref, ["v"]))
        y = fields.get(_key(ref, ["y"])) if ref["list"] == "SUBJ" else {"value": floors.get(ref["index"], 0)}
        _need(v and y and None not in (f["value"], v["value"], y["value"]), f"{_name(f)} has no whole position.")
        x, z = room_to_world(doc["room"], f["value"], v["value"])
        name = f"Waypoint {ref['index']}" if ref["list"] == "PATH" else f"Subject {ref['name']}"
        out.append({"object": name, "ref": dict(ref), "location": to_blender([x, y["value"], z])})
    return out


def strips(doc):
    """One strip per timeline entry: [{object, row, entry, label, channel, first, last, start, end}].

    first and last are the strip's left and right edges in whole film frames (last is the first frame after it). A row
    takes as many channels as it needs, because strips in one channel cannot overlap. start and end index `fields`.
    """
    fps = doc["film"]["fps"]
    out = []
    base = 1
    for row in doc["rows"]:
        ends = []  # per channel of this row, the frame where it is free again
        placed = []
        for i, e in enumerate(row["entries"]):
            first = math.floor(e["t0"] * fps + 0.5)
            placed.append((first, max(first + 1, math.floor(e["t1"] * fps + 0.5)), i, e))
        channels = {}
        for first, last, i, _ in sorted(placed, key=lambda p: p[:3]):
            lane = next((k for k, end in enumerate(ends) if end <= first), len(ends))
            ends[lane:lane + 1] = [last]
            channels[i] = base + lane
        for first, last, i, e in placed:
            out.append({"object": f"{row['id']} {i}: {e['label']}", "row": row["id"], "entry": i, "label": e["label"],
                        "channel": channels[i], "first": first, "last": last, "start": e.get("start"), "end": e.get("end")})
        base += len(ends)
    return out


def _match(expected, given, key):
    """Pair what came back with what was made: each exactly once."""
    left = {key(e): e for e in expected}
    known = set(left)
    pairs = []
    for g in given:
        k = key(g)
        _need(k in known, f"{g['object']} is not from this film.")
        _need(k in left, f"{g['object']} is a copy. Delete it: an import cannot add an entry.")
        pairs.append((left.pop(k), g))
    _need(not left, f"{next(iter(left.values()))['object'] if left else ''} is missing. Undo the delete: an import cannot remove an entry.")
    return pairs


def apply_moves(doc, positions_now, strips_now, numbers=()):
    """A copy of `doc` with the changed values, each with its `base`.

    positions_now and strips_now: what positions() and strips() gave, as they stand now (every one of them).
    numbers: [{object, ref, path, value}], for the numbers set by hand; only those to look at.
    """
    check(doc)
    _need(not any("base" in f for f in doc["fields"]), "This file already holds changes. Start from the exported one.")
    out = copy.deepcopy(doc)
    fields = _by_key(out)
    wanted = {}

    def want(field, value, who):
        if field["value"] is not None:
            if abs(value - field["value"]) <= STEP / 2:
                return
        value = round(value, 3) + 0.0
        _need(field["edit"], f"{who} cannot be changed here: {field.get('why', 'it is read-only')}")
        key = _key(field["ref"], field["path"])
        _need(wanted.get(key, value) == value, f"{who} gives {_name(field)} two different values.")
        wanted[key] = value

    room = doc["room"]
    for _, now in _match(positions(doc), positions_now, lambda p: _key(p["ref"])):
        where = list(now["location"])
        _need(_numbers(where, 3), f"{now['object']} has no usable position.")
        x, y, z = from_blender(where)
        u, v = world_to_room(room, x, z)
        for key, value in (("u", u), ("v", v), ("y", y)):
            field = fields.get(_key(now["ref"], [key]))
            if field:  # a waypoint has no height of its own
                want(field, value, now["object"])

    fps = doc["film"]["fps"]
    for was, now in _match(strips(doc), strips_now, lambda s: (s["row"], s["entry"])):
        who = now["object"]
        _need(_is_int(now["first"]) and _is_int(now["last"]) and now["last"] > now["first"], f"{who} has no usable frames.")
        start, end = now["first"] - was["first"], now["last"] - was["last"]
        if not start and not end:
            continue
        _need(was["start"] is not None or was["end"] is not None, f"{who} cannot be moved: it follows from the walk or the sound.")
        _need(not start or was["start"] is not None, f"{who}: its start is set by the entry before it. Drag only its end.")
        _need(end in (0, start) or was["end"] is not None, f"{who}: its end follows from its own numbers. Change those instead.")
        for delta, index in ((start, was["start"]), (end, was["end"])):
            if delta and index is not None:
                field = out["fields"][index]
                want(field, field["value"] + delta / fps, who)

    for n in numbers:
        field = fields.get(_key(n["ref"], n["path"]))
        _need(field, f"{n['object']} has a number that is not from this film.")
        if n["value"] is None and field["value"] is None:
            continue
        _need(_is_number(n["value"]), f"{n['object']}: {_name(field)} is not a number.")
        want(field, n["value"], n["object"])

    for key, value in wanted.items():
        field = fields[key]
        field["base"], field["value"] = field["value"], value
    return out

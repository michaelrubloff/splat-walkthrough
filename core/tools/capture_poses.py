"""Read the cameras a capture was solved with: a COLMAP model (cameras, images, points3D as .bin or .txt).

A module for tools/capture.py, not a command. It knows nothing of a project or a scan.

  read_model(folder)      -> Model: cameras {id: Camera}, images [Image], points (Points or None), digest, notes
  project(camera, xyz)    -> photo pixels, and which points the photo can show
  lens_limit(camera)      -> the largest usable angle off the lens axis, in radians
  centre(image)           -> where the camera stood;  to_world(image)  its camera-to-world rotation

Conventions are COLMAP's: x right, y down, z forward, poses stored world to camera, quaternions [w, x, y, z]. The
MIDDLE of a photo's first pixel is at (0.5, 0.5), so a photo spans 0..width and 0..height. Everything here keeps that.

A model is a file from somewhere else, so it is data: counts are checked against the bytes that are left before any
array is made, and an image's name is refused if it could lead out of the photo folder. Every refusal is a
CaptureError with one plain sentence.
"""
import functools
import hashlib
import math
import re
import struct
from collections import namedtuple
from pathlib import Path

import numpy as np


class CaptureError(Exception):
    """The capture cannot be used; the message is one sentence for the user."""


# COLMAP's model id -> (name, number of parameters)
LENSES = {0: ("SIMPLE_PINHOLE", 3), 1: ("PINHOLE", 4), 2: ("SIMPLE_RADIAL", 4), 3: ("RADIAL", 5), 4: ("OPENCV", 8),
          5: ("OPENCV_FISHEYE", 8), 8: ("SIMPLE_RADIAL_FISHEYE", 4), 9: ("RADIAL_FISHEYE", 5),
          10: ("THIN_PRISM_FISHEYE", 12)}
REFUSED = {6: "FULL_OPENCV", 7: "FOV"}
COUNT = dict(LENSES.values())
FISHEYE = {name for name in COUNT if name.endswith("_FISHEYE")}

Camera = namedtuple("Camera", "id model width height params")
Image = namedtuple("Image", "id name camera quat t xy point_ids")
Points = namedtuple("Points", "ids xyz rgb sightings")
Model = namedtuple("Model", "cameras images points digest notes")


# ---- the files ----

def read_model(folder):
    folder = Path(folder)
    if not folder.is_dir():
        raise CaptureError("the pose folder does not exist or is not a folder")
    parts = ("cameras", "images", "points3D")
    have = {ext: [p for p in parts if (folder / (p + ext)).is_file()] for ext in (".bin", ".txt")}
    if not have[".bin"] and not have[".txt"]:
        raise CaptureError("the pose folder has no COLMAP model (cameras, images and points3D, as .bin or .txt)")
    whole = {"cameras", "images"} <= set(have[".bin"])
    ext = ".bin" if whole or not have[".txt"] else ".txt"
    other = ".txt" if ext == ".bin" else ".bin"
    lacking = [p for p in parts if p not in have[ext]]
    if set(lacking) & set(have[other]) or (ext == ".txt" and have[".bin"]):
        raise CaptureError("the pose folder mixes .bin and .txt files of a model; keep one complete set")
    if set(lacking) & {"cameras", "images"}:
        raise CaptureError(f"the pose folder has no {lacking[0]}{ext}")
    notes = ["both .bin and .txt files are there; the .bin files were read"] if have[other] else []
    digest, data = hashlib.sha256(), {}
    for p in have[ext]:
        try:
            data[p] = (folder / (p + ext)).read_bytes()
        except OSError as exc:
            raise CaptureError(f"{p}{ext} cannot be read ({exc.strerror})") from None
        digest.update(f"{p}{ext} {len(data[p])}\n".encode())
        digest.update(data[p])
    read = _BIN if ext == ".bin" else _TXT
    try:
        cameras = read["cameras"](data["cameras"])
        images = read["images"](data["images"])
        points = read["points3D"](data["points3D"]) if "points3D" in data else None
    except _Damaged as exc:
        raise CaptureError(str(exc)) from None
    return Model(_check_cameras(cameras), _check_images(images, cameras), _check_points(points), digest.hexdigest(),
                 notes)


class _Damaged(Exception):
    pass


class _Reader:
    """Little-endian fields from bytes; nothing is read or reserved past the end."""

    def __init__(self, data, what):
        self.data, self.what, self.at = data, what, 0

    def need(self, n):
        if n > len(self.data) - self.at:
            raise _Damaged(f"{self.what} is cut off or damaged: it needs more bytes than it has")

    def take(self, fmt):
        fmt = "<" + fmt
        size = struct.calcsize(fmt)
        self.need(size)
        values = struct.unpack_from(fmt, self.data, self.at)
        self.at += size
        return values

    def count(self, smallest):
        """A count of entries, each of at least `smallest` bytes."""
        (n,) = self.take("Q")
        self.need(n * smallest)
        return n

    def end(self):
        if self.at != len(self.data):
            raise _Damaged(f"{self.what} is damaged: {len(self.data) - self.at} bytes are left over at its end")


def _lens(model):
    if model in COUNT:
        return model
    raise _Damaged(f"the lens model {_shown(model)} is not supported (supported: {', '.join(COUNT)})")


def _bin_cameras(data):
    f, out = _Reader(data, "cameras.bin"), []
    for _ in range(f.count(24)):
        cid, model, width, height = f.take("IiQQ")
        name = LENSES[model][0] if model in LENSES else REFUSED.get(model, f"number {model}")
        out.append(Camera(cid, _lens(name), width, height, f.take(f"{COUNT[name]}d")))
    f.end()
    return out


SIGHTING = np.dtype([("x", "<f8"), ("y", "<f8"), ("p", "<i8")])


def _bin_images(data):
    f, out = _Reader(data, "images.bin"), []
    for _ in range(f.count(73)):
        iid, *pose, cid = f.take("I7dI")
        end = data.find(b"\0", f.at)
        if end < 0:
            raise _Damaged("images.bin is cut off or damaged: an image name does not end")
        name, f.at = data[f.at:end], end + 1
        n = f.count(SIGHTING.itemsize)
        seen = np.frombuffer(data, SIGHTING, n, f.at)
        f.at += n * SIGHTING.itemsize
        out.append(Image(iid, name, cid, pose[:4], pose[4:], np.stack([seen["x"], seen["y"]], 1),
                         seen["p"].astype(np.int64)))
    f.end()
    return out


POINT = np.dtype([("id", "<u8"), ("xyz", "<f8", 3), ("rgb", "u1", 3), ("error", "<f8"), ("n", "<u8")])


def _bin_points(data):
    f = _Reader(data, "points3D.bin")
    n = f.count(POINT.itemsize)
    starts, at, size, length = np.empty(n, np.int64), f.at, POINT.itemsize, len(data)
    track = struct.Struct("<Q").unpack_from
    for i in range(n):  # the entries differ in length: walk them once, then lift all the fixed parts together
        if at + size > length:
            raise _Damaged("points3D.bin is cut off or damaged: it needs more bytes than it has")
        starts[i] = at
        at += size + 8 * track(data, at + size - 8)[0]
    f.at = at
    f.need(0)
    f.end()
    raw = np.frombuffer(data, np.uint8)
    rows = np.empty((n, size), np.uint8)
    for a in range(0, n, 1 << 18):
        rows[a:a + (1 << 18)] = raw[starts[a:a + (1 << 18), None] + np.arange(size)]
    rows = rows.reshape(-1).view(POINT)
    return Points(rows["id"].astype(np.int64), rows["xyz"].copy(), rows["rgb"].copy(), rows["n"].astype(np.int64))


def _lines(data, what):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise _Damaged(f"{what} is not UTF-8 text") from None
    return [line.strip(" \t\r") for line in text.split("\n")]


def _numbers(words, what, kind=float):
    try:
        return [kind(w) for w in words]
    except (ValueError, OverflowError):
        raise _Damaged(f"{what} is damaged: a number was expected and something else is there") from None


def _txt_cameras(data):
    out, what = [], "cameras.txt"
    for line in _lines(data, what):
        if not line or line.startswith("#"):
            continue
        w = line.split()
        if len(w) < 4:
            raise _Damaged(f"{what} is damaged: a camera's line is too short")
        name = _lens(w[1])
        if len(w) - 4 != COUNT[name]:
            raise _Damaged(f"{what} is damaged: {name} has {COUNT[name]} parameters and a camera's line has {len(w) - 4}")
        cid, width, height = _numbers([w[0], w[2], w[3]], what, int)
        out.append(Camera(cid, name, width, height, tuple(_numbers(w[4:], what))))
    return out


def _txt_images(data):
    out, what = [], "images.txt"
    lines = iter(_lines(data, what))
    for line in lines:
        if not line or line.startswith("#"):
            continue
        w = line.split(None, 9)
        if len(w) < 10:
            raise _Damaged(f"{what} is damaged: an image's line is too short")
        (iid, cid), pose = _numbers([w[0], w[8]], what, int), _numbers(w[1:8], what)
        seen = next(lines, "").split()  # always the next line, and it may be empty
        if len(seen) % 3:
            raise _Damaged(f"{what} is damaged: the line after an image must hold x, y and a point for each sighting")
        xy = np.array(_numbers([v for i, v in enumerate(seen) if i % 3 < 2], what), float).reshape(-1, 2)
        out.append(Image(iid, w[9].encode(), cid, pose[:4], pose[4:], xy, _ids(_numbers(seen[2::3], what, int), what)))
    return out


def _ids(values, what):
    try:
        return np.array(values, np.int64).reshape(-1)
    except OverflowError:
        raise _Damaged(f"{what} is damaged: a point's number is too large") from None


def _txt_points(data):
    ids, rows, rgb, seen, what = [], [], [], [], "points3D.txt"
    for line in _lines(data, what):
        if not line or line.startswith("#"):
            continue
        w = line.split()
        if len(w) < 8 or len(w) % 2:
            raise _Damaged(f"{what} is damaged: a point's line has the wrong length")
        ids += _numbers(w[:1], what, int)
        rows.append(_numbers(w[1:4], what))
        rgb.append([min(255, max(0, v)) for v in _numbers(w[4:7], what, int)])
        seen.append((len(w) - 8) // 2)
    return Points(_ids(ids, what), np.array(rows, float).reshape(-1, 3), np.array(rgb, np.uint8).reshape(-1, 3),
                  np.array(seen, np.int64))


_BIN = {"cameras": _bin_cameras, "images": _bin_images, "points3D": _bin_points}
_TXT = {"cameras": _txt_cameras, "images": _txt_images, "points3D": _txt_points}


# ---- what the files may say ----

def _shown(text):
    """A value from a file, quoted and cut, safe to print."""
    return ascii(str(text)[:80])


def _check_cameras(cameras):
    out = {}
    for c in cameras:
        if c.id in out:
            raise CaptureError(f"two cameras have the number {c.id}")
        if not (0 < c.width <= 10**6 and 0 < c.height <= 10**6):
            raise CaptureError(f"camera {c.id} has an impossible photo size")
        if not all(map(math.isfinite, c.params)):
            raise CaptureError(f"camera {c.id} has a lens number that is not finite")
        if min(_split(c)[:2]) <= 0:
            raise CaptureError(f"camera {c.id} has a focal length that is not positive")
        out[c.id] = c
    if not out:
        raise CaptureError("the model has no cameras")
    return out


def _name(raw):
    """An image's name as a relative path with forward slashes, or a refusal."""
    try:
        name = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise CaptureError(f"an image's name is not UTF-8 text: {_shown(raw)}") from None
    path = name.replace("\\", "/")
    if (not path or path.startswith("/") or re.match(r"[A-Za-z]:", path) or ".." in path.split("/")
            or any(ord(ch) < 32 or 127 <= ord(ch) < 160 for ch in path)):
        raise CaptureError(f"an image's name is not a plain path inside the photo folder: {_shown(name)}")
    return path


def _check_images(images, cameras):
    out, names, ids, known = [], set(), set(), {c.id for c in cameras}
    for i in images:
        name = _name(i.name)
        if name in names:
            raise CaptureError(f"two images have the name {_shown(name)}")
        if i.id in ids:
            raise CaptureError(f"two images have the number {i.id}")
        if i.camera not in known:
            raise CaptureError(f"the image {_shown(name)} names camera {i.camera}, which the model does not have")
        quat, t = np.array(i.quat, float), np.array(i.t, float)
        if not (np.isfinite(quat).all() and np.isfinite(t).all() and np.isfinite(i.xy).all()):
            raise CaptureError(f"the image {_shown(name)} has a number that is not finite")
        length = float(np.linalg.norm(quat))
        if not 1e-9 < length < 1e9:
            raise CaptureError(f"the image {_shown(name)} has no usable rotation (a zero quaternion)")
        names.add(name)
        ids.add(i.id)
        out.append(Image(i.id, name, i.camera, quat / length, t, i.xy, i.point_ids))
    if not out:
        raise CaptureError("the model has no images")
    return out


def _check_points(points):
    if points is None or not len(points.ids):
        return None
    if not np.isfinite(points.xyz).all():
        raise CaptureError("a sparse point has a number that is not finite")
    if len(np.unique(points.ids)) != len(points.ids):
        raise CaptureError("two sparse points have the same number")
    return points


# ---- the lens ----

def _split(camera):
    """(fx, fy, cx, cy, the distortion numbers by name)."""
    p, m = camera.params, camera.model
    if m in ("SIMPLE_PINHOLE", "SIMPLE_RADIAL", "RADIAL", "SIMPLE_RADIAL_FISHEYE", "RADIAL_FISHEYE"):
        return p[0], p[0], p[1], p[2], dict(zip(("k1", "k2"), p[3:]))
    names = {"PINHOLE": (), "OPENCV": ("k1", "k2", "p1", "p2"), "OPENCV_FISHEYE": ("k1", "k2", "k3", "k4"),
             "THIN_PRISM_FISHEYE": ("k1", "k2", "p1", "p2", "k3", "k4", "sx1", "sy1")}[m]
    return p[0], p[1], p[2], p[3], dict(zip(names, p[4:]))


def _radial(q, d):
    return q * (d.get("k1", 0) + q * (d.get("k2", 0) + q * (d.get("k3", 0) + q * d.get("k4", 0))))


@functools.lru_cache(maxsize=256)
def lens_limit(camera):
    """The angle where the picture stops growing outward. Past it a lens formula folds back and gives false pixels."""
    fisheye = camera.model in FISHEYE
    angle = np.radians(np.arange(0, 18000 if fisheye else 9000) * 0.01)
    r = angle if fisheye else np.tan(angle)
    with np.errstate(over="ignore", invalid="ignore"):
        out = r * (1 + _radial(r * r, _split(camera)[4]))
        back = np.flatnonzero(~(np.diff(out) > 0))
    return float(angle[back[0]] if len(back) else angle[-1])


def project(camera, xyz, inside=True):
    """Camera-space points (N x 3) as photo pixels (N x 2), and which of them the photo shows. With inside=False a
    point the lens can see still counts when it falls outside the photo's edges."""
    xyz = np.asarray(xyz, float).reshape(-1, 3)
    x, y, z = xyz.T
    fx, fy, cx, cy, d = _split(camera)
    r = np.hypot(x, y)
    angle = np.arctan2(r, z)
    if camera.model in FISHEYE:
        k = np.divide(angle, r, out=np.ones_like(r), where=r > 0)  # on the axis x and y are 0 anyway
        ok = (r > 0) | (z > 0)
    else:
        ok = z > 0
        k = np.divide(1.0, z, out=np.zeros_like(z), where=ok)
    ok = ok & (angle <= lens_limit(camera))
    with np.errstate(over="ignore", invalid="ignore"):
        u, v = x * k, y * k
        q = u * u + v * v
        g, p1, p2 = _radial(q, d), d.get("p1", 0), d.get("p2", 0)
        px = fx * (u + u * g + 2 * p1 * u * v + p2 * (q + 2 * u * u) + d.get("sx1", 0) * q) + cx
        py = fy * (v + v * g + 2 * p2 * u * v + p1 * (q + 2 * v * v) + d.get("sy1", 0) * q) + cy
    ok &= np.isfinite(px) & np.isfinite(py)
    if inside:
        ok &= (px >= 0) & (px <= camera.width) & (py >= 0) & (py <= camera.height)
    return np.stack([px, py], 1), ok


# ---- poses ----

def matrix(quat):
    """The 3x3 rotation of a unit quaternion [w, x, y, z]."""
    w, x, y, z = quat
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def to_world(image):
    return matrix(image.quat).T


def centre(image):
    return -to_world(image) @ image.t


def to_camera(image, xyz):
    """World points in the image's camera axes."""
    return np.asarray(xyz, float) @ matrix(image.quat).T + image.t

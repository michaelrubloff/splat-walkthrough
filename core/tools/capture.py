"""The capture this scan was made from: do its cameras line up with the scan, and which render camera matches a photo?
Experimental. Needs the capture's photos and its COLMAP model; a project without them needs nothing from here.

usage: python -I tools/capture.py add <pose folder> --photos <folder> [--accept-refit]
       python -I tools/capture.py check
       python -I tools/capture.py pairs [--views 8] [--ids a,b] [--hfov 80] [--unchecked]
  add      read the cameras (cameras, images, points3D as .bin or .txt), match them to the photos by relative path,
           find how the capture lies on the scan (as it is, or a right-angle turn), check it, and write
           capture/capture.json. Photos stay where they are: only their headers are read, for size and rotation tag
    --accept-refit  store the small correction the refit suggests, then run every check again
  check    run the checks again on what capture/capture.json names
  pairs    write tools/out/capture/pairs.json: for each chosen photo, the camera a render uses to show the same view
    --views  how many, spread over position and direction (default 8)
    --ids    these photos instead, by the ids an earlier run printed
    --hfov   how wide each view is, degrees (default 80); every view is 1600 x 1200, upright
    --unchecked  write them although the capture is not aligned; the file says so

For an aligned set, python -I tools/captureviews.py tracks prepares the matching render cameras. Run the printed
render commands, then use captureviews.py sheet for private photo comparisons. Those diagnostics never grant approval.

State "ambiguous" means that the capture fits more than one way, as in a room that looks the same after a half turn; the
checks cannot tell which is right. State "aligned" means that the poses, the lens, the sparse points and the scan agree. It does not mean that anyone has
looked at a picture, nor that each photo file is the one that was solved: no photo is opened. A small offset is
reported and never applied unasked. The scan, src/scene.json and the capture's own folder are never written.

pairs.json: "render" is a camera in the film's world (meters, +Y up, looking down -Z, quaternion [x, y, z, w], as in
src/track.ts). "cutToPhoto" turns a direction in the view (x right, y down, z forward) into the photo's own camera
axes, the same way round. With the lens, that is all it takes to cut the matching picture out of the photo. All of it is
in the photo's pixels as they are stored: "rotationTag" is the photo's own tag (1: none), and must not be applied.
The file holds only while its "ply", "poses" digest and "poseToPly" equal those in capture/capture.json, and its "scene"
equals src/scene.json: whatever reads it compares them first. When this tool finds the capture is no longer aligned as it
was, it sets "alignment" in the old file to "unchecked".
The scan digest covers every byte. For an older record that sampled the ends of a scan over 8 MiB,
run check and pairs again. Rechecking keeps the recorded placement, including an accepted refit.

Exit code 0: aligned (add, check) or written (pairs). 1: any other state. 2: the input cannot be read; nothing written.
"""
import argparse
import datetime
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import unicodedata
from pathlib import Path

import numpy as np
from PIL import Image as Picture
from scipy.spatial.transform import Rotation

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_align as align  # noqa: E402
import capture_poses as poses  # noqa: E402
import scanin  # noqa: E402
from capture_poses import CaptureError  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
RECORD = ROOT / "capture" / "capture.json"
PAIRS = ROOT / "tools" / "out" / "capture" / "pairs.json"
FORMAT = "splat-walkthrough-capture"
PAIRS_FORMAT = FORMAT + "-pairs"
GOOD = ("aligned", "checked")
PHOTOS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".bmp"}
WIDTH, HEIGHT = 1600, 1200
NEAR, COVERED = 0.25, 0.98  # meters to the nearest solid splat, and the share of a view its photo covers
FLIP = np.diag([1.0, -1.0, -1.0])  # COLMAP's camera axes (y down, z forward) to the track's (y up, z back)
Picture.MAX_IMAGE_PIXELS = None  # only headers are read here


def say(name):
    """A name from a file, safe on any terminal."""
    return "".join(ch if ch.isprintable() else "?" for ch in str(name))


def tidy(value):
    """Rounded, plain JSON values. What is not finite becomes null."""
    if isinstance(value, dict):
        return {k: tidy(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [tidy(v) for v in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (float, np.floating)):
        return round(float(value), 6) + 0.0 if math.isfinite(value) else None
    return int(value) if isinstance(value, np.integer) else value


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=".capture-", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write((json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode())
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


# ---- the project's side ----

def are_numbers(value, count):
    """A list of `count` plain numbers; the bound also keeps out what is not finite."""
    return (isinstance(value, list) and len(value) == count
            and all(type(n) in (int, float) and abs(n) < 1e12 for n in value))


def load_scene():
    try:
        import scene
    except SystemExit as exc:
        raise CaptureError(f"src/scene.json: {exc}") from None
    except (ValueError, KeyError, TypeError) as exc:
        raise CaptureError(f"src/scene.json cannot be used ({type(exc).__name__})") from None
    if scene.ALL.get("places"):
        raise CaptureError("this film has several places; capture.py works on a film of one place for now")
    cfg = scene.CFG
    if not are_numbers([cfg.get("scale"), cfg.get("floor")], 2) or cfg["scale"] <= 0:
        raise CaptureError('src/scene.json needs a "scale" above 0 and a "floor"')
    if not are_numbers(cfg.get("rot", [0, 0, 0]), 3):
        raise CaptureError('"rot" in src/scene.json must be three numbers, in radians')
    if "room" in cfg and not all(are_numbers(cfg["room"][k], 2) for k in "CAN"):
        raise CaptureError('"room" in src/scene.json needs "C", "A" and "N", each of two numbers')
    return scene


def scan_key(scene):
    """The full file, even for hard links. The survey cache's bounded key is not proof of alignment."""
    try:
        path = Path(scene.CFG["ply"])
        digest = hashlib.sha256()
        with path.open("rb") as f:
            before = os.fstat(f.fileno())
            for block in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(block)
            after = path.stat()
            if (not os.path.samestat(before, after) or before.st_size != f.tell()
                    or before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns):
                raise CaptureError("the scan changed while it was being read; try again")
    except (OSError, KeyError) as exc:
        raise CaptureError(f"the scan that src/scene.json names cannot be read ({type(exc).__name__})") from None
    return {"size": before.st_size, "digest": digest.hexdigest()}


def load_scan(scene):
    """Read just geometry and opacity directly. A same-size edit can leave scene.raw()'s cache key unchanged."""
    try:
        path = scene.CFG["ply"]
        scanin.check_plain(path, check_payload=True)
        offset, props, count = scene.read_ply_header(path)
        raw = np.memmap(path, dtype=[(name, "<f4") for name in props], mode="r", offset=offset, shape=(count,))
        with np.errstate(over="ignore"):
            solid = 1 / (1 + np.exp(-raw["opacity"])) > 0.5
        xyz = np.stack([raw[c][solid] for c in "xyz"], 1)
    except (ValueError, KeyError, IndexError, scanin.ScanError) as exc:
        raise CaptureError(f"the scan that src/scene.json names is not a splat PLY ({type(exc).__name__})") from None
    xyz = xyz[np.isfinite(xyz).all(1)]
    if len(xyz) < 1000:
        raise CaptureError("the scan has almost no solid splats (opacity over 0.5)")
    return align.Scan(xyz, scene.CFG["scale"])


# ---- the photos ----

def _key(name):
    return unicodedata.normalize("NFC", name)


def match_photos(model, folder):
    """({image row: (relative path, size, rotation tag)}, counts, what to tell the user). A photo of another size than its lens is
    fine when the shape is the same: the lens then scales with it. The folder is listed and the names are looked up
    in the list, so a name from the model is never used as a path."""
    folder = Path(folder)
    if not folder.is_dir():
        raise CaptureError("the photo folder does not exist or is not a folder")
    there = {}
    for path, dirs, files in os.walk(folder):
        dirs.sort()
        for name in files:
            if os.path.splitext(name)[1].lower() in PHOTOS:
                relative = Path(path, name).relative_to(folder).as_posix()
                there[_key(relative)] = relative
    found, missing, misfit, unread, turned = {}, [], [], [], []
    for k, image in enumerate(model.images):
        relative = there.pop(_key(image.name), None)
        if relative is None:
            missing.append(image.name)
            continue
        try:
            with Picture.open(folder / relative) as picture:
                size, tag = picture.size, picture.getexif().get(274, 1)
        except Exception:  # Pillow raises many kinds on a damaged file; whichever it is, the photo cannot be used
            unread.append(image.name)
            continue
        tag = tag if type(tag) is int and 2 <= tag <= 8 else 1
        if tag != 1:
            turned.append(image.name)
        camera = model.cameras[image.camera]
        if abs(size[0] * camera.height / (size[1] * camera.width) - 1) > 0.005:
            misfit.append(image.name)
            continue
        found[k] = (relative, size, tag)
    first = lambda names: ", ".join(say(n) for n in names[:5]) + (", ..." if len(names) > 5 else "")
    if misfit:
        raise CaptureError(f"{len(misfit)} photos have another shape than their lens: {first(misfit)}")
    if not found:
        raise CaptureError(f"none of the {len(model.images)} posed photos is in the photo folder (first: "
                           f"{first(missing or unread)}); names are matched with their subfolders")
    notes = [f"{len(found)} of {len(model.images)} posed photos found"]
    for names, what in ((missing, "posed photos are missing"), (sorted(there), "photos have no pose"),
                        (unread, "photos cannot be read"),
                        (turned, "photos carry a rotation tag, which is not applied")):
        if names:
            notes.append(f"{len(names)} {what}: {first(names)}")
    counts = {"posed": len(model.images), "found": len(found), "missing": len(missing), "extra": len(there),
              "unreadable": len(unread), "rotationTag": len(turned)}
    return found, counts, notes


# ---- the record ----

def read_record():
    try:
        data = json.loads(RECORD.read_bytes())
    except FileNotFoundError:
        raise CaptureError("this project has no capture yet: run capture.py add first") from None
    except (OSError, ValueError, RecursionError):
        raise CaptureError("capture/capture.json cannot be read; run capture.py add again") from None
    try:
        if data["format"] != FORMAT or data["version"] != 1:
            raise CaptureError("capture/capture.json was written by another version of this tool")
        at = data["poseToPly"]
        numbers = np.array([at["scale"], *at["quat"], *at["t"]], float)
        if (len(at["quat"]) != 4 or numbers.shape != (8,) or not np.isfinite(numbers).all() or numbers[0] <= 0
                or abs(np.linalg.norm(numbers[1:5]) - 1) > 1e-3):
            raise ValueError
        fit = align.Fit(numbers[0], Rotation.from_quat(numbers[1:5]).as_matrix(), numbers[5:])
        if not (isinstance(data["poses"]["path"], str) and isinstance(data["photos"], str)
                and isinstance(data["poses"]["digest"], str) and isinstance(data["ply"], dict)
                and isinstance(data["check"]["state"], str) and isinstance(at["from"], str)):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise CaptureError("capture/capture.json is damaged; run capture.py add again") from None
    return data, fit


def make_record(source, model, photos, counts, key, fit, origin, report):
    quat = Rotation.from_matrix(fit.turn).as_quat(canonical=True)
    kind = "colmap-bin" if (source / "cameras.bin").is_file() and (source / "images.bin").is_file() else "colmap-txt"
    return {
        "format": FORMAT, "version": 1,
        "poses": {"kind": kind, "path": source.as_posix(), "digest": model.digest},
        "photos": photos.as_posix(), "matched": counts, "ply": key,
        # Not rounded to 6 places as the numbers below are: far from the origin that would move the capture.
        "poseToPly": {"scale": float(fit.scale), "quat": [float(v) for v in quat], "t": [float(v) for v in fit.shift],
                      "from": origin},
        "check": tidy({"state": report["state"], "at": datetime.datetime.now().isoformat(timespec="seconds"),
                       **{k: v for k, v in report.items() if k != "state"}}),
    }


def retire_pairs(record):
    """An old pairs.json must not go on saying "aligned" when the record no longer does, or lies elsewhere by now."""
    try:
        old = json.loads(PAIRS.read_bytes())
        if old["format"] != PAIRS_FORMAT or old["alignment"] not in GOOD:
            return
        if (record["check"]["state"] in GOOD and old.get("ply") == record["ply"]
                and old.get("poseToPly") == record["poseToPly"]
                and old.get("poses") == {"digest": record["poses"]["digest"]}):
            return
        write_json(PAIRS, {**old, "alignment": "unchecked"})
    except (FileNotFoundError, ValueError, KeyError, TypeError, RecursionError):
        return  # none there, or not one of ours
    print("the old tools/out/capture/pairs.json is out of date and now says unchecked: run capture.py pairs again")


def show(report, unit):
    """The table: each check with its numbers and its limits."""
    def number(v, digits=2):
        return "none" if v is None or not math.isfinite(v) else f"{v:.{digits}f}"
    cm = lambda v: number(v * unit * 100, 1) + " cm"
    size = report["size"]
    say_how = {
        "parsing": lambda c, m: f"median {number(c['medianPx'])} px (limit {m['medianPx']:g}); {c['photoShare']:.0%} of "
                                f"{c['photos']} photos under {m['photoPx']:g} px (limit {m['photoShare']:.0%})",
        "distance": lambda c, m: f"median {cm(c['median'])} (limit {cm(m['ofSize'] * size)}); {number(c['timesBetter'], 1)} "
                                 f"times better than any other right-angle turn (limit {m['timesBetter']:g})"
                                 + ("; another turn or a mirror image fits about as well" if c["alike"] else
                                    "; a MIRRORED capture fits better, and that is never used" if c["looksMirrored"] else ""),
        "refit": lambda c, m: f"wants to move {cm(c['move'])} (limit {cm(m['moveOfSize'] * size)}), turn "
                              f"{number(c['turnDeg'])} degrees (limit {m['turnDeg']:g}), scale {number(c['scale'], 4)} "
                              f"(limit {m['scale']:.1%})" + ("" if c["settled"] else "; it did not settle"),
        "nudge": lambda c, m: f"the least noticed small error ({c['weakest']}) puts it {number(c['times'])} times as far off "
                              f"(limit {m['times']:g})",
        "repeat": lambda c, m: f"the next best place is {number(c['times'])} times as far off (limit {m['times']:g})"
                               + (f", {number(c['away'] * unit)} m away" if c["away"] else ""),
        "cameras": lambda c, m: f"{c['insideShare']:.0%} inside the scan (limit {m['insideShare']:.0%}); nearest solid splat "
                                f"{cm(c['nearest'])}; {c['nearCount']} within 25 cm"
                                + (f": {', '.join(map(say, c['near']))}" if c["near"] else ""),
        "views": lambda c, m: f"the right photo wins at {c['wins']} of {c['of']} views by {m['margin']:g} "
                              f"(limit {math.ceil(m['winShare'] * c['of'])})",
    }
    for name, c in report["checks"].items():
        text = c["why"] if c["result"] == "not possible" else say_how[name](c, c["limits"])
        print(f"  {name:<9} {c['result']:<13} {text}")
    if report["leastSightings"] == 2:
        print("  few points were seen in 3 photos or more, so points seen in 2 were used as well")


ENDS = {
    "aligned": "aligned: the poses, the lens and the scan agree. No picture has been compared yet",
    "ambiguous": "ambiguous: the capture fits more than one way; the scan does not hold it in place",
    "failed": "failed: the capture does not lie on this scan as it is",
    "unchecked": "unchecked: there is too little in the model to check it by",
}


def run_checks(source, photos, scene, fit=None, origin=None, accept=False, had_refit=False, previous=None):
    key = scan_key(scene)
    model = poses.read_model(source)
    if previous is not None:
        for what in changed(previous, model, key):
            print(f"{what} changed since the last check")
    _, counts, notes = match_photos(model, photos)
    for note in model.notes + notes:
        print(note)
    scan = load_scan(scene)
    if fit is None:
        fit, origin, _ = align.best_turn(model, scan)
        if origin == "turn":
            x, y, z, w = np.round(Rotation.from_matrix(fit.turn).as_quat(canonical=True), 3) + 0.0
            print(f"the scan is turned against its capture: using the right-angle turn [{x:.3f}, {y:.3f}, {z:.3f}, {w:.3f}]")
    report, new = align.check(model, scan, fit)
    if accept:
        if new is None or not report["checks"]["refit"]["settled"]:
            print("--accept-refit: the refit did not settle, so there is nothing to accept")
        else:
            show(report, scan.unit)
            print("the refit's correction is applied; checking again")
            fit, origin = new, "refit"
            report, _ = align.check(model, scan, fit)
    if scan_key(scene) != key:
        raise CaptureError("the scan changed while it was being checked; try again")
    show(report, scan.unit)
    record = make_record(source, model, photos, counts, key, fit, origin, report)
    if had_refit and origin != "refit":
        print("the refit accepted earlier is dropped: add starts again; use --accept-refit to apply it once more")
    retire_pairs(record)
    write_json(RECORD, record)
    print(f"capture/capture.json: {ENDS[report['state']]}")
    return 0 if report["state"] == "aligned" else 1


def changed(record, model, key):
    return [what for what, same in (("the scan", record["ply"] == key),
                                    ("the pose files", record["poses"]["digest"] == model.digest)) if not same]


def command_add(args):
    source, photos = Path(os.path.abspath(args.poses)), Path(os.path.abspath(args.photos))
    try:
        had_refit = read_record()[0]["poseToPly"]["from"] == "refit"
    except CaptureError:  # none yet, or one that add replaces
        had_refit = False
    return run_checks(source, photos, load_scene(), accept=args.accept_refit, had_refit=had_refit)


def command_check(args):
    record, fit = read_record()
    return run_checks(Path(record["poses"]["path"]), Path(record["photos"]), load_scene(), fit,
                      record["poseToPly"]["from"], previous=record)


# ---- the pairs ----

def make_ids(names):
    """One id per name, of letters, digits, - and _ only. The same names always give the same ids."""
    out, used = {}, set()
    for name in sorted(names):
        stem = re.sub(r"[^A-Za-z0-9_-]", "-", os.path.splitext(name)[0]).strip("-") or "photo"
        made, n = stem, 1
        while made.casefold() in used:
            n += 1
            made = f"{stem}-{n}"
        used.add(made.casefold())
        out[name] = made
    return out


def world_camera(image, fit, scene):
    """(centre, rotation with COLMAP's camera axes as columns) of a photo in the film's world."""
    turn = scene.rotation()
    at = scene.CFG["scale"] * (turn @ align.place(fit, poses.centre(image))) - [0, scene.CFG["floor"], 0]
    return at, turn @ fit.turn @ poses.to_world(image)


def upright(photo):
    """(the view's rotation in the track's axes, whether it is upright): the photo's own direction with its roll taken
    out. A photo that looks within 15 degrees of straight up or down keeps its roll."""
    ahead = photo[:, 2]
    if abs(ahead[1]) > math.cos(math.radians(15)):
        return photo @ FLIP, False
    right = np.cross(ahead, [0, 1, 0])
    right /= np.linalg.norm(right)
    return np.stack([right, np.cross(right, ahead), -ahead], 1), True


def view_rays(hfov, across=64, down=48):
    """Directions over the view, x right, y down, z forward."""
    half = math.tan(math.radians(hfov) / 2)
    x = ((np.arange(across) + 0.5) / across * 2 - 1) * half
    y = ((np.arange(down) + 0.5) / down * 2 - 1) * half * HEIGHT / WIDTH
    return np.stack([*(g.ravel() for g in np.meshgrid(x, y)), np.ones(across * down)], 1)


def scene_frame(cfg):
    return {"scale": cfg["scale"], "flipX": bool(cfg.get("flipX", False)),
            "rot": list(cfg.get("rot", [0, 0, 0])), "floor": cfg["floor"]}


def pair_camera(image, fit, scene):
    at, photo = world_camera(image, fit, scene)
    view, level = upright(photo)
    return at, view, level, photo.T @ view @ FLIP


def camera_fields(at, view, to_photo):
    cut, quat = [Rotation.from_matrix(m).as_quat(canonical=True) for m in (to_photo, view)]
    return tidy({"cutToPhoto": cut, "render": {"pos": at, "quat": quat}})


def command_pairs(args):
    if not 10 <= args.hfov <= 130:
        raise CaptureError("--hfov must be between 10 and 130 degrees")
    if not 1 <= args.views <= 500:
        raise CaptureError("--views must be between 1 and 500")
    record, fit = read_record()
    scene = load_scene()
    key, model = scan_key(scene), poses.read_model(Path(record["poses"]["path"]))
    state, different = record["check"]["state"], changed(record, model, key)
    if different and state != "unchecked":
        state = record["check"]["state"] = "unchecked"
        retire_pairs(record)
        write_json(RECORD, record)
    for what in different:
        print(f"{what} changed since the last check: run capture.py check")
    if state not in GOOD:
        retire_pairs(record)
        if not args.unchecked:
            print(f"the capture is {say(state)}, not aligned: no pairs written (--unchecked writes them anyway)")
            return 1
        print(f"UNCHECKED: the capture is {say(state)}, not aligned; the views may not match their photos")
    found, _, notes = match_photos(model, record["photos"])
    print(notes[0])
    ids = make_ids([image.name for image in model.images])
    scan = load_scan(scene)
    centres = align.camera_centres(model, fit)
    nearest = scan.distance(centres) * scan.unit
    rays = view_rays(args.hfov)

    def look(k):
        image = model.images[k]
        at, view, level, to_photo = pair_camera(image, fit, scene)
        covered = float(poses.project(model.cameras[image.camera], rays @ to_photo.T)[1].mean())
        return at, view, level, to_photo, covered

    if args.ids:
        rows = {ids[model.images[k].name]: k for k in found}
        wanted = list(dict.fromkeys(i for i in args.ids.split(",") if i))
        unknown = [i for i in wanted if i not in rows]
        if unknown or not wanted:
            raise CaptureError(f"no photo has the id {say(', '.join(unknown[:5]))}")
        chosen = [rows[i] for i in wanted]
    else:
        good = [k for k in found if nearest[k] >= NEAR and look(k)[4] >= COVERED]
        if not good:
            print(f"no photo stands {NEAR} m clear of the scan and covers its view: try a smaller --hfov, or --ids")
            return 1
        if len(good) < args.views:
            print(f"only {len(good)} photos stand {NEAR} m clear of the scan and cover their view")
        chosen = align.spread(model.images, args.views, centres, good)
    pairs = []
    for k in chosen:
        image = model.images[k]
        at, view, level, to_photo, covered = look(k)
        relative, size, tag = found[k]
        pairs.append(tidy({"id": ids[image.name], "photo": relative, "photoSize": list(size), "rotationTag": tag, "camera": image.camera,
                           **camera_fields(at, view, to_photo),
                           "covered": covered, "nearest": nearest[k], "postApproved": False}))
        u, v = scene.to_uv(at[0], at[2])
        du, dv = (view[0, 2] * scene.A[0] + view[2, 2] * scene.A[1], view[0, 2] * scene.N[0] + view[2, 2] * scene.N[1])
        warn = [text for bad, text in (
            (tag != 1, f"the photo carries rotation tag {tag}: cut it from the stored pixels, without applying the tag"),
            (nearest[k] < NEAR, "very close to the scan"), (covered < COVERED, "the photo does not cover the view"),
            (not level, "looks almost straight up or down: the photo's own roll is kept")) if bad]
        print(f"  {ids[image.name]}  u {u:.2f}  v {v:.2f}  height {at[1]:.2f} m  heading {math.degrees(math.atan2(-dv, -du)):.0f}"
              f"  covered {covered:.0%}  nearest {nearest[k]:.2f} m" + "".join(f"  WARNING: {w}" for w in warn))
    write_json(PAIRS, {
        "format": PAIRS_FORMAT, "version": 1, "alignment": state,
        "ply": key, "poses": {"digest": model.digest}, "poseToPly": record["poseToPly"],
        "scene": scene_frame(scene.CFG),
        "lens": {"hFov": args.hfov, "width": WIDTH, "height": HEIGHT}, "pairs": pairs})
    print(f"tools/out/capture/pairs.json: {len(pairs)} pairs. No photo is approved for posting; that is the user's choice, "
          "photo by photo")
    return 0


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")  # a photo's name may hold letters this terminal cannot show
    ap = argparse.ArgumentParser(prog="capture.py", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = ap.add_subparsers(dest="command", required=True)
    add = commands.add_parser("add")
    add.add_argument("poses")
    add.add_argument("--photos", required=True)
    add.add_argument("--accept-refit", action="store_true")
    commands.add_parser("check")
    pairs = commands.add_parser("pairs")
    pairs.add_argument("--views", type=int, default=8)
    pairs.add_argument("--ids")
    pairs.add_argument("--hfov", type=float, default=80)
    pairs.add_argument("--unchecked", action="store_true")
    args = ap.parse_args(argv)
    try:
        return {"add": command_add, "check": command_check, "pairs": command_pairs}[args.command](args)
    except CaptureError as exc:
        print(f"capture: {exc}", file=sys.stderr)
    except MemoryError:
        print("capture: this computer is out of memory; close something and run it again", file=sys.stderr)
    except OSError as exc:
        print(f"capture: {exc.strerror or type(exc).__name__}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())

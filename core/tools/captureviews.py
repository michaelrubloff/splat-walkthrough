"""Private capture diagnostics, after capture.py add and capture.py pairs (usually 8 views).

    python -I tools/captureviews.py tracks [--time <film seconds>]
    # Run the printed render commands in order. They need a GPU. These two commands do not.
    python -I tools/captureviews.py sheet <batch name> [--masks <folder> --keep white|black]

tracks exports fresh cameras to tools/out/capture/<batch>/ for a HyperFrames or PlayCanvas project. Plain is the
scan without graphics, effects, added splats or a painted background. With --time, a second track shows the film
at the nearest frame through the same cameras. The sheet needs each track's numbered 1600 x 1200 PNGs in order
in <batch>/plain/ and, if requested, <batch>/film/. It cannot verify what produced those PNGs.

Only aligned pairs are accepted. A separate public/scene.ply must match the aligned scan byte for byte.
If the capture uses masks, give their folder and which color to KEEP. Each photo needs a distinct binary PNG
named like the photo with the extension changed to .png. No mask folder or polarity is guessed.
The cut, render, optional film and checkerboard show the same visible pixels. Provisional edge checks never set a
capture to checked. The output includes private pictures. Keep it local. No photo is approved for posting here.

Exit 0 for tracks or a comparison within the provisional limits, 1 for a failed or incomplete check with sheets,
2 for an input error. Use a fresh batch after changing the project or to keep an earlier comparison.
"""
import argparse
import hashlib
import json
import math
import re
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage, signal
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parent))
import capture as rig
import capture_poses as poses
from capture_poses import CaptureError

OUTPUT = rig.PAIRS.parent
SIZE = (rig.WIDTH, rig.HEIGHT)
MAX_PIXELS = 60_000_000
GREY = 128
# Round 2 targets. Correlation and diagnostics are provisional until tested on a real capture.
LIMITS = {"views": 8, "winShare": 7/8, "shift": 0.01, "minScore": 0.30}


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def read_json(path):
    try:
        return json.loads(path.read_bytes())
    except (ValueError, OSError, RecursionError):
        raise CaptureError(f"{path.name} is missing or unreadable") from None


def child(folder, name):
    """Only read regular files under the named folder, even for nested names in capture metadata."""
    root = Path(folder).resolve()
    if any(":" in part or part in ("", ".", "..") for part in str(name).replace("\\", "/").split("/")):
        raise CaptureError("an input name is not a relative path inside its folder")
    path = root / name
    if not path.resolve().is_relative_to(root) or not path.is_file():
        raise CaptureError("a required input is missing or outside its folder")
    return path


def same_scan(source, public):
    """Compare the renderer's bytes to the aligned source. A hard link needs no second read."""
    if source.samefile(public):
        return True
    if source.stat().st_size != public.stat().st_size:
        return False
    with source.open("rb") as a, public.open("rb") as b:
        while True:
            block = a.read(1024 * 1024)
            if block != b.read(1024 * 1024):
                return False
            if not block:
                return True


def inputs():
    """Reconstruct the cameras from the live model before trusting pairs.json, even when checking an old render."""
    record, fit = rig.read_record()
    scene = rig.load_scene()
    manifest = read_json(rig.PAIRS)
    model = poses.read_model(record["poses"]["path"])
    state = record["check"]["state"]
    if state not in rig.GOOD or manifest["alignment"] != state:
        raise CaptureError("only aligned pairs can be compared; run capture.py check and pairs")
    if (manifest["format"] != rig.PAIRS_FORMAT or manifest["version"] != 1
            or rig.changed(record, model, rig.scan_key(scene))
            or manifest["ply"] != record["ply"] or manifest["poses"] != {"digest": model.digest}
            or manifest["poseToPly"] != record["poseToPly"] or manifest["scene"] != rig.scene_frame(scene.CFG)):
        raise CaptureError("the scan, poses, placement or scene changed; run capture.py check and pairs")
    # Track renderers load public/scene.ply. It must agree with the PLY used for alignment.
    if not same_scan(Path(scene.CFG["ply"]), rig.ROOT / "public" / "scene.ply"):
        raise CaptureError("the renderer's public/scene.ply differs from the aligned scan")
    photos = Path(record["photos"]).resolve()
    if (OUTPUT.resolve() != OUTPUT or OUTPUT.is_relative_to(photos)
            or OUTPUT.is_relative_to(Path(record["poses"]["path"]).resolve())):
        raise CaptureError("the capture output must be a private project folder separate from the capture")
    lens, pairs = manifest["lens"], manifest["pairs"]
    if (not rig.are_numbers([lens["hFov"]], 1) or not 10 <= lens["hFov"] <= 130
            or (lens["width"], lens["height"]) != SIZE or not isinstance(pairs, list) or not 1 <= len(pairs) <= 500):
        raise CaptureError("invalid lens or pair count; run capture.py pairs")
    ids = rig.make_ids(i.name for i in model.images)
    by_id = {ids[i.name]: i for i in model.images}
    sources = []
    for row in pairs:
        image = by_id.pop(row["id"], None)
        if (image is None or image.camera != row["camera"] or rig._key(image.name) != rig._key(row["photo"])):
            raise CaptureError("a pair is repeated or does not match its pose")
        at, view, _, cut = rig.pair_camera(image, fit, scene)
        fields = rig.camera_fields(at, view, cut)
        if any(row[k] != v for k, v in fields.items()) or row["postApproved"] is not False:
            raise CaptureError("a camera or approval field changed; run capture.py pairs")
        path = child(photos, row["photo"])
        with Image.open(path) as source:
            tag = source.getexif().get(274, 1)
            tag = tag if type(tag) is int and 2 <= tag <= 8 else 1
            if (list(source.size) != row["photoSize"] or tag != row["rotationTag"]
                    or source.width * source.height > MAX_PIXELS or (source.format == "TIFF" and tag != 1)):
                raise CaptureError("a photo changed, exceeds 60 megapixels or is a rotated TIFF")
        sources.append((path, model.cameras[image.camera]))
    return manifest, sources


def make_track(base, manifest, seconds):
    """Capture cameras in the project's world. Leave the walk and the exported track untouched."""
    if (base["format"] != "splat-walkthrough-track" or base["version"] != 1 or base["qTab"]["count"] != 16
            or rig.scene_frame(base["scene"]) != manifest["scene"] or base["fps"] <= 0
            or base["frameCount"] != len(base["frames"]) or not base["frames"]):
        raise CaptureError("expected a complete export of this project's track")
    plain = seconds is None
    if not plain and not 0 <= seconds < base["frameCount"] / base["fps"]:
        raise CaptureError("--time must be inside this walk")
    frame = 0 if plain else min(math.floor(seconds * base["fps"] + 0.5), base["frameCount"] - 1)
    if base["frames"][frame]["frame"] != frame:
        raise CaptureError("the exported walk is missing the requested frame")
    h = manifest["lens"]["hFov"]
    camera = {**base["camera"], "hFov": h}
    for key in ("readout", "exposure", "k1", "ca", "bloom", "sharpen", "shading", "noise", "overscanDeg"):
        camera[key] = 0
    frames = [{"frame": frame, "t": frame / base["fps"], **pair["render"], "focus": 1, "pupilMm": 0,
               "qTab": [0, 0, 0, 1] * 16, "ev": 0, "wb": [1, 1, 1]} for pair in manifest["pairs"]]
    track = {**base, "source": "capture cameras", "camera": camera, "lensMode": "horizontal", "lensFov": h,
             "qTab": {"count": 16, "t0": -0.002, "t1": 0.002}, "frameCount": len(frames), "frames": frames,
             "focusSource": "capture (no depth of field)", "checksum": round(sum(sum(f["pos"]) for f in frames), 2)}
    # 4:3 is outside the built-in shapes. Pass both dimensions explicitly on the render command.
    for key in ("shape", "size"):
        track.pop(key, None)
    if base.get("film"):
        film = base["film"]
        if len(film["places"]) != 1 or film["portals"]:
            raise CaptureError("only single-place tracks without portals can be compared")
        place = film["places"][0]
        if plain:
            files = [f for f in place["files"] if f not in place.get("added", [])]
            track["film"] = {**film, "places": [{**place, "files": files, "added": []}]}
    if plain:
        for field in ("fx", "look", "background"):
            track.pop(field, None)
    return track


def batch_identity(manifest, sources):
    # Bind to the actual cameras used, even if another process regenerates pairs during the export.
    data = json.dumps(manifest, sort_keys=True, allow_nan=False).encode()
    return {"pairs": hashlib.sha256(data).hexdigest(), "photos": [digest(path) for path, _ in sources]}


def tracks(seconds):
    from gfxstills import run

    manifest, sources = inputs()
    with tempfile.TemporaryDirectory(dir=OUTPUT) as tmp:
        track = Path(tmp) / "walk.json"
        run(["node", "scripts/export-track.mts", "--out", str(track)], rig.ROOT, Path(tmp) / "export.log")
        base = read_json(track)
        states = {"plain": make_track(base, manifest, None)}
        if seconds is not None:
            states["film"] = make_track(base, manifest, seconds)
        info = batch_identity(manifest, sources)
        info["time"] = None if seconds is None else states["film"]["frames"][0]["t"]
        info["tracks"] = {}
        staged = Path(tmp) / "batch"
        for name, data in states.items():
            file = staged / f"{name}.json"
            rig.write_json(file, data)
            info["tracks"][name] = digest(file)
        rig.write_json(staged / "views.json", info)
        folder = OUTPUT / f"views-{Path(tmp).name}"
        if folder.exists():
            raise CaptureError("that batch already exists; try tracks again")
        staged.rename(folder)
    prefix = folder.relative_to(rig.ROOT).as_posix()
    runner = next((n for n in ("hf_render", "pc_render") if (rig.ROOT / f"tools/{n}.py").is_file()), None)
    if runner:
        for name in states:
            debug = ""
            if name == "plain":
                debug = " --debug-opts noFx=true,noGfx=true" + (",noSpill=true" if runner == "hf_render" else "")
            print(f"python -I tools/{runner}.py --track {prefix}/{name}.json --width {SIZE[0]} --height {SIZE[1]} "
                  f"--mode meter --png --out {prefix}/{name}{debug}")
    else:
        print(f"{prefix}: render the tracks in a HyperFrames or PlayCanvas copy of this film before making the sheet")
    print(f"python -I tools/captureviews.py sheet {folder.name}")
    return 0


def cut(photo, camera, quat, lens, keep=None):
    """Perspective cut in stored-pixel coordinates. Use four subpixels to average down finer source pixels.
    A single invalid footprint makes the pixel unavailable on every side of the comparison."""
    w, h = lens["width"], lens["height"]
    focal = (w / 2) / math.tan(math.radians(lens["hFov"]) / 2)
    turn = Rotation.from_quat(quat).as_matrix()
    iw, ih = photo.size
    scale = np.array([iw / camera.width, ih / camera.height])
    fx, fy, *_ = poses._split(camera)
    steps = 2 if max(fx * scale[0], fy * scale[1]) > focal * 1.01 else 1
    if "A" in photo.getbands() or "transparency" in photo.info:
        alpha = np.asarray(photo.convert("RGBA").getchannel("A")) == 255
        keep = alpha if keep is None else keep & alpha
    src = np.asarray(photo.convert("RGB"))
    out = np.empty((h, w, 3), np.uint8)
    valid = np.ones((h, w), bool)
    for start in range(0, h, 48):
        sl = slice(start, min(start + 48, h))
        yy, xx = np.mgrid[sl, :w]
        sums = np.zeros((xx.size, 3), np.float32)
        ok = valid[sl].ravel()
        for dy in (np.arange(steps) + 0.5) / steps:
            for dx in (np.arange(steps) + 0.5) / steps:
                rays = np.column_stack((xx.ravel() + dx - w / 2, yy.ravel() + dy - h / 2, np.full(xx.size, focal)))
                uv, good = poses.project(camera, rays @ turn.T)
                uv[~good] = 0
                coords = (uv * scale - 0.5).T[::-1]
                if keep is not None:
                    # Discard mixed samples at the mask boundary too.
                    good &= ndimage.map_coordinates(keep, coords, order=1, mode="nearest", output=np.float32) >= 1
                ok &= good
                for k in range(3):
                    sums[:, k] += ndimage.map_coordinates(src[:, :, k], coords, order=1, mode="nearest", output=np.float32)
        out[sl] = np.rint(sums / steps**2).reshape(*xx.shape, 3)
    out[~valid] = GREY
    return Image.fromarray(out), valid


def mask_paths(folder, pairs):
    if folder is None:
        return [None] * len(pairs)
    paths = [child(folder, Path(pair["photo"]).with_suffix(".png")).resolve() for pair in pairs]
    if len(set(paths)) != len(paths):
        raise CaptureError("two photos resolve to the same mask; choose photos with distinct mask paths")
    return paths


def keep_mask(path, row, polarity):
    if path is None:
        return None
    with Image.open(path) as im:
        if im.format != "PNG" or list(im.size) != row["photoSize"] or im.mode not in ("1", "L"):
            raise CaptureError("each mask must be a grey PNG the same size as its photo")
        pixels = np.asarray(im.convert("L"))
    if np.any((pixels != 0) & (pixels != 255)):
        raise CaptureError("a mask must contain only black and white")
    return pixels == (255 if polarity == "white" else 0)


# ---- picture check ----

def detail(photo, valid):
    """Return 400-wide edge strengths, a conservative support mask, and sharpness for ranking cuts."""
    size = (400, 300)
    grey = np.asarray(photo.convert("L").resize(size, Image.Resampling.BOX), dtype=np.float32)
    mask = np.array(Image.fromarray(valid.astype(np.uint8) * 255).resize(size, Image.Resampling.BOX)) == 255
    mask = ndimage.binary_erosion(mask, iterations=5)
    edge = ndimage.gaussian_gradient_magnitude(grey, 1)
    return edge, mask, float(ndimage.laplace(grey)[mask].var()) if mask.any() else 0.0


def match(scan, photo):
    """Peak cosine similarity at translations up to 5% of the width. No edges means no evidence."""
    common = scan[1] & photo[1]
    if common.mean() < 0.1:
        return None
    a, b = (item[0] * common for item in (scan, photo))
    if min(np.count_nonzero(a > 2), np.count_nonzero(b > 2)) < 100:
        return None
    full = signal.fftconvolve(a, b[::-1, ::-1])
    h, w = a.shape
    r = round(w * 0.05)
    area = full[h-1-r:h+r, w-1-r:w+r]
    i, j = np.unravel_index(area.argmax(), area.shape)
    score = float(area[i, j] / math.sqrt(float((a*a).sum()) * float((b*b).sum())))
    return {"score": min(1, score), "shift": math.hypot(i - r, j - r) / w}


def compare(rows, photos, scans):
    """Do not count the softest tenth. Keep them identifiable on the pages. Distinct wrong controls per row."""
    soft = sorted(range(len(rows)), key=lambda i: photos[i][2])[:len(rows)//10]
    chosen = [i for i in range(len(rows)) if i not in soft]
    xyz = np.array([r["render"]["pos"] for r in rows])
    along = Rotation.from_quat([r["render"]["quat"] for r in rows]).as_matrix()[:, :, 2]
    shifts, wins = [], 0
    for i, row in enumerate(rows):
        row["sharpness"] = photos[i][2]
        if i in soft:
            row["result"] = "softest tenth"
            continue
        if len(chosen) < 4:
            row["result"] = "too few controls"
            continue
        distances = np.linalg.norm(xyz - xyz[i], axis=1)
        controls = {}
        others = [j for j in chosen if i != j]
        for name, metric in (("near", distances), ("far", -distances), ("heading", -along @ along[i])):
            j = min(others, key=lambda k: metric[k])
            others.remove(j)
            controls[name] = {"id": rows[j]["id"], "match": match(scans[i], photos[j])}
        right = match(scans[i], photos[i])
        row.update(match=right, controls=controls)
        if right is None or any(c["match"] is None for c in controls.values()):
            row["result"] = "insufficient edges"
            continue
        shifts.append(right["shift"])
        best_wrong = max(c["match"]["score"] for c in controls.values())
        if right["score"] >= LIMITS["minScore"] and right["score"] > best_wrong + 1e-6:
            wins += 1
            row["result"] = "right photo wins"
        else:
            row["result"] = "weak or ambiguous"
    median = float(np.median(shifts)) if shifts else None
    if len(chosen) < LIMITS["views"] or len(shifts) != len(chosen):
        status = "incomplete"
    elif wins >= math.ceil(len(chosen) * LIMITS["winShare"]) and median <= LIMITS["shift"]:
        status = "within limits"
    else:
        status = "failed"
    return {"status": status, "wins": wins, "of": len(chosen), "medianShift": median, "limits": LIMITS}


# ---- local, private sheets ----

def frames(folder, count, *, batch=None):
    """A gap, repeated number or stray PNG could pair every subsequent render with the wrong photo."""
    # Expand aliases in the batch path, but never follow a redirected render folder.
    if batch is None:
        batch = folder.parent
    if folder.resolve() != batch.resolve() / folder.name:
        raise CaptureError("keep the render folder inside this batch")
    names = list(folder.glob("*.png"))
    if len(names) != count:
        raise CaptureError(f"expected {count} numbered PNGs in {folder.name}, found {len(names)}")
    nums = [re.search(r"[0-9]+$", p.stem) for p in names]
    if any(not n for n in nums):
        raise CaptureError("each render file name must end in a frame number before .png")
    order = sorted((int(n[0]), child(folder, path.name)) for n, path in zip(nums, names))
    if [n for n, _ in order] != list(range(order[0][0], order[0][0] + count)):
        raise CaptureError("the renders must have consecutive frame numbers without duplicates")
    return [p for _, p in order]


def brightness(im, mask):
    """Mean linear luminance. Use a histogram to avoid another full-sized float RGB image."""
    counts = np.array(im.histogram(mask=mask)).reshape(3, 256)
    x = np.arange(256) / 255
    linear = np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055)**2.4)
    return float(np.array([0.2126, 0.7152, 0.0722]) @ counts @ linear / counts[0].sum())


def cells(folder, i, source, pair, lens, sequences, keep):
    path, camera = source
    with Image.open(path) as im:
        photo, valid = cut(im, camera, pair["cutToPhoto"], lens, keep)
    if not valid.any():
        raise CaptureError("one photo has no visible pixels in this cut")
    mask = Image.fromarray(valid)
    images = {"photo": photo}
    for key, sequence in sequences.items():
        with Image.open(sequence[i]) as im:
            if im.format != "PNG" or im.size != SIZE:
                raise CaptureError(f"expected {SIZE[0]} x {SIZE[1]} PNG renders")
            plain = im.convert("RGB")
        images[key] = Image.composite(plain, Image.new("RGB", SIZE, (GREY,)*3), mask)
    y, x = np.ogrid[:SIZE[1], :SIZE[0]]
    checks = Image.fromarray((x // 100 + y // 100) % 2 == 0)
    images["check"] = Image.composite(photo, images["plain"], checks)
    details = [detail(images[name], valid) for name in ("photo", "plain")]
    row = {"id": pair["id"], "render": pair["render"], "postApproved": False, "covered": valid.mean(),
           "files": {}, "stops": {}}
    reference = brightness(photo, mask)
    for name, image in images.items():
        if name in sequences:
            level = brightness(image, mask)
            row["stops"][name] = math.log2(level / reference) if min(reference, level) > 0 else None
        row["files"][name] = f"{i + 1:03}-{name}.png"
        # Labels are added after all measurements, including the checkerboard.
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 0, 335, 40), fill="#101c28")
        draw.text((12, 7), f"UNCHECKED   /   {i + 1:03}   {name}", fill="#ffdca0", font=ImageFont.load_default(size=22))
        image.save(folder / row["files"][name])
    return row, *details


def pages(folder, rows, time, status):
    """At most four rows per comparison page. Each row's checkerboard is available full-size."""
    keys = ["photo", "plain"] + (["film"] if time is not None else [])
    headings = ["Capture photo", "Plain scan"] + ([f"Film at {time:g} s"] if time is not None else [])
    width = (1600 - 48 - (len(keys) - 1) * 8) // len(keys)
    height = round(3 * width / 4)
    title, body = ImageFont.load_default(size=30), ImageFont.load_default(size=20)
    files = []
    for first in range(0, len(rows), 4):
        chunk = rows[first:first+4]
        sheet = Image.new("RGB", (1600, 116 + (height + 58) * len(chunk)), "#101820")
        draw = ImageDraw.Draw(sheet)
        draw.text((24, 16), f"Capture comparison   /   {first // 4 + 1}", fill="white", font=title)
        draw.text((1576, 36), f"Private   /   UNCHECKED   /   Edges {status}", fill="#ffdca0",
                  font=body, anchor="rm")
        for k, label in enumerate(headings):
            draw.text((24 + (width+8)*k, 70), label, fill="#9adfd3", font=body)
        for j, row in enumerate(chunk):
            y = 104 + j * (height + 58)
            for k, key in enumerate(keys):
                with Image.open(folder / row["files"][key]) as img:
                    sheet.paste(img.resize((width, height), Image.Resampling.LANCZOS), (24+(width+8)*k, y))
            result = row["result"]
            if row.get("match"):
                result += f"   /   shift {row['match']['shift']:.2%}"
            draw.text((24, y + height + 10), f"{first+j+1:03}   {row['id'][:36]}   /   {result}", fill="white", font=body)
            stops = [f"{name} {v:+.2f} stops" if v is not None else f"{name} - " for name, v in row["stops"].items()]
            draw.text((1576, y + height + 20), "   /   ".join(stops), fill="#abbecd", font=body, anchor="rm")
        files.append("sheet.jpg" if first == 0 else f"sheet-{first//4+1}.jpg")
        sheet.save(folder / files[-1], quality=93, subsampling=0)
    return files


def sheet(name, masks=None, keep=None):
    if not re.fullmatch(r"views-[A-Za-z0-9_-]+", name):
        raise CaptureError("give the batch name printed by tracks, for example views-abcd")
    if bool(masks) != bool(keep):
        raise CaptureError("use --masks and --keep together; confirm which color marks the pixels to keep")
    manifest, sources = inputs()
    batch = OUTPUT / name
    if batch.resolve() != batch or (batch / "sheets").exists():
        raise CaptureError("this is not a fresh local batch; run tracks again")
    info = read_json(child(batch, "views.json"))
    if any(info[k] != v for k, v in batch_identity(manifest, sources).items()):
        raise CaptureError("the manifest or a source photo changed since tracks; make a new batch")
    seconds = info["time"]
    if seconds is not None and (not rig.are_numbers([seconds], 1) or seconds < 0):
        raise CaptureError("invalid film time; make a new batch")
    names = ["plain"] if seconds is None else ["plain", "film"]
    if set(info["tracks"]) != set(names) or any(
            digest(child(batch, key + ".json")) != info["tracks"][key] for key in names):
        raise CaptureError("the tracks changed; make a new batch")
    if seconds is not None and read_json(batch / "film.json")["frames"][0]["t"] != seconds:
        raise CaptureError("the film time changed; make a new batch")
    sequences = {key: frames(batch / key, len(sources), batch=batch) for key in names}
    paths = mask_paths(masks, manifest["pairs"])
    rows, photos, scans = [], [], []
    with tempfile.TemporaryDirectory(dir=batch) as temp:
        folder = Path(temp) / "sheets"
        folder.mkdir()
        for i, (source, pair) in enumerate(zip(sources, manifest["pairs"])):
            row, photo, plain = cells(folder, i, source, pair, manifest["lens"], sequences, keep_mask(paths[i], pair, keep))
            rows.append(row)
            photos.append(photo)
            scans.append(plain)
        report = compare(rows, photos, scans)
        sheets = pages(folder, rows, seconds, report["status"])
        result = {"format": "splat-walkthrough-capture-sheet", "version": 1, "ply": manifest["ply"],
                  "alignment": manifest["alignment"], "checked": False, "time": seconds, "keep": keep,
                  "lens": manifest["lens"], "pages": sheets, "picture": report, "rows": rows}
        rig.write_json(folder / "sheet.json", rig.tidy(result))
        folder.rename(batch / "sheets")
    shift = "unavailable" if report["medianShift"] is None else f"{report['medianShift']:.2%} of width"
    print(f"tools/out/capture/{name}/sheets/sheet.jpg: UNCHECKED, private. Edges {report['status']}. "
          f"The right photo won in {report['wins']} of {report['of']} views. Median shift {shift}. "
          "Inspect the checkerboards. No approval recorded.")
    return 0 if report["status"] == "within limits" else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = ap.add_subparsers(dest="command", required=True)
    prepare = commands.add_parser("tracks")
    prepare.add_argument("--time", type=float)
    show = commands.add_parser("sheet")
    show.add_argument("name")
    show.add_argument("--masks", type=Path)
    show.add_argument("--keep", choices=("white", "black"))
    args = ap.parse_args(argv)
    try:
        if args.command == "tracks":
            return tracks(args.time)
        return sheet(args.name, args.masks, args.keep)
    except (CaptureError, OSError, ValueError) as exc:
        print(f"captureviews: {rig.say(exc)}", file=sys.stderr)
    except ImportError:
        print("captureviews: project tools are incomplete; run tools/engine_sync.py", file=sys.stderr)
    except (KeyError, TypeError, AttributeError, IndexError, OverflowError, RecursionError, SyntaxError):
        print("captureviews: invalid manifest, photo or track; regenerate the pairs and tracks", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())

"""Export read-only, fixed-camera object layers to the Repaint page in Review."""
import argparse
import base64
import hashlib
import io
import json
import re
from pathlib import Path
import sys

import numpy as np
from PIL import Image


def view(title, original, selected, weight, *, bands=None):
    """Pack RGB, premultiplied visible member RGB and member visibility side by side in an opaque PNG."""
    h, w = weight.shape
    if original.shape != (h, w, 3) or selected.shape != original.shape or not (1 <= w <= 1280 and 1 <= h <= 960):
        raise ValueError("unsupported layer dimensions")
    if not all(np.isfinite(a).all() for a in (original, selected, weight)):
        raise ValueError("non-finite layer")
    if (weight.min() < -.0001 or weight.max() > 1.0001 or selected.min() < -.0001
            or (selected - weight[..., None]).max() > .0001 or (selected - original).max() > .0001):
        raise ValueError("invalid visible layer")
    planes = np.concatenate([original, selected, np.broadcast_to(weight[..., None], original.shape)], axis=1)
    if bands is not None:
        if len(bands) != 5 or not np.allclose(sum(c for c, _ in bands), selected, atol=1.e-4) or not np.allclose(
                sum(wt for _, wt in bands), weight, atol=1.e-4):
            raise ValueError("tone contributions do not match the visible selection")
        # Batch the five visible luma groups below the original, reusing the same
        # color + membership layout and leaving each original slot black.
        planes = np.concatenate([planes] + [np.concatenate(
            [np.zeros_like(original), c, np.broadcast_to(wt[..., None], original.shape)], axis=1) for c, wt in bands])
    stream = io.BytesIO()
    Image.fromarray(np.rint(255 * planes.clip(0, 1)).astype("u1")).save(stream, "PNG", compress_level=3)
    return dict(title=title, width=w, height=h, png=base64.b64encode(stream.getvalue()).decode("ascii"),
                **({"bands": 5} if bands is not None else {}))


def study(items):
    if not 1 <= len(items) <= 12 or sum(len(o["views"]) for o in items) > 32:
        raise ValueError("choose 1–12 objects and at most 32 views")
    if len({o["id"] for o in items}) != len(items):
        raise ValueError("duplicate object")
    data = json.dumps(dict(format="splat-repaint", version=1, objects=items), separators=(",", ":"), allow_nan=False)
    if len(data) > 64 * 1024 * 1024:
        raise ValueError("over 64 MiB, export fewer views together")
    return data.encode("ascii")


def source_rows(path, raw, mask):
    """Audit filtered survey rows against every PLY vertex before mapping the selection.

    Reading from a shared raw cache alone cannot authenticate the middle of a large PLY.
    The exact input bytes used to compute indices are also hashed for the renderer.
    """
    if mask.dtype != bool or mask.shape != (len(raw),) or not 0 < int(mask.sum()) <= 100000:
        raise ValueError("select 1 to 100000 survey rows")
    with Path(path).open("rb") as f:
        lines = f.read(65536).splitlines(keepends=True)
        if not lines or lines[0].strip() != b"ply":
            raise ValueError("expected standard PLY")
        headers = []
        offset = 0
        for line in lines:
            offset += len(line)
            if line.strip() == b"end_header":
                break
            if not line.startswith((b"comment ", b"obj_info ")):
                headers.append(line.strip().decode("ascii"))
        else:
            raise ValueError("missing PLY header")
        if len(headers) < 4 or headers[1] != "format binary_little_endian 1.0" or not re.fullmatch(r"element vertex [0-9]+", headers[2]):
            raise ValueError("expected a little-endian vertex PLY")
        fields = []
        for item in headers[3:]:
            if not re.fullmatch(r"property (float|float32) \S+", item):
                raise ValueError("use a standard, uncompressed float PLY")
            fields.append(item.split()[-1])
        must = set("x y z f_dc_0 f_dc_1 f_dc_2 scale_0 scale_1 scale_2 opacity rot_0 rot_1 rot_2 rot_3".split())
        if len(fields) != len(set(fields)) or not must.issubset(fields):
            raise ValueError("expected unique Gaussian PLY fields and orientation")
        rows, chunks, carry = [], [], b""
        n, stride, size = int(headers[2].split()[-1]), 4*len(fields), 0
        kept = processed = 0
        f.seek(0)
        while block := f.read(4 * 1024 * 1024):
            chunks.append(hashlib.sha256(block).hexdigest())
            data = carry + (block[offset:] if not size else block)
            size += len(block)
            length = len(data)//stride
            carry = data[length*stride:]
            block_rows = np.frombuffer(data, dtype="<f4", count=length*len(fields)).reshape(length, len(fields))
            col = lambda key: block_rows[:, fields.index(key)]
            op = 1/(1 + np.exp(-col("opacity")))
            keep = np.flatnonzero(op > .05)
            segment = raw[kept:kept+len(keep)]
            same = len(segment) == len(keep) and all(np.array_equal(segment[c], col(c)[keep]) for c in "xyz")
            same = same and np.array_equal(segment["op"], op[keep])
            for i, c in enumerate("rgb"):
                color = np.clip(.5 + .2820948 * col(f"f_dc_{i}")[keep], 0, 1)
                same = same and np.array_equal(segment[c], color)
            smax = np.exp(np.maximum.reduce([col(f"scale_{i}")[keep] for i in range(3)]))
            if not same or not np.array_equal(segment["smax"], smax):
                raise ValueError("survey rows do not match this PLY, rebuild the survey cache")
            rows.extend((processed + keep[mask[kept:kept+len(keep)]]).tolist())
            processed += length
            kept += len(keep)
        if carry or processed != n or kept != len(raw) or len(rows) != int(mask.sum()):
            raise ValueError("incomplete PLY or survey row mapping")
    return dict(bytes=size, vertices=n, chunks=chunks, rows=rows)


def bind_finish(key, signature, preset, place, source):
    if (type(preset) is not dict or set(preset) != {"format", "version", "id", "mask", "paint"}
            or preset["format"] != "splat-repaint-look" or type(preset["version"]) is not int or preset["version"] != 1
            or preset["id"] != key or preset["mask"] != signature):
        raise ValueError("saved mask differs from this survey, export and check the study again")
    paint = preset["paint"]
    if (type(paint) is not dict or set(paint) != {"color", "strength", "brightness", "highlights", "edge"}
            or not isinstance(paint["color"], str) or not re.fullmatch("#[0-9a-fA-F]{6}", paint["color"])
            or any(type(paint[k]) is not int or not 0 <= paint[k] <= 100 for k in ("highlights", "strength", "edge"))
            or type(paint["brightness"]) is not int or abs(paint["brightness"]) > 50):
        raise ValueError("invalid repaint preset")
    identity = [1, key, signature, place, source["vertices"], source["bytes"], source["chunks"], source["rows"]]
    binding = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode("ascii")).hexdigest()
    return dict(version=1, id=key, mask=signature, place=place, binding=binding, **source,
                paint={k: v for k, v in paint.items() if k != "edge"})


def inventory(ids, *, protect=(), preset=None, tones=False):
    # Delay scene imports so high-resolution projection tools can use the same encoder without a project.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import objects
    doc = objects.load()
    objects.check(doc)
    entries = {e["id"]: e for e in doc["objects"]}
    if len(set(ids)) != len(ids) or len(ids) > 12:
        raise ValueError("choose up to 12 distinct inventory IDs")
    for key in ids:
        if key not in entries:
            raise ValueError(f"unknown inventory ID {key}")
        entry = entries[key]
        if "problem" in entry or entry["state"] == "look" or not entry["views"]:
            raise ValueError(f"check the inventory and survey views for {key}")
    if preset is not None and len(ids) != 1:
        raise ValueError("export one object per render look")
    if set(protect) & set(ids) or set(protect) - set(entries):
        raise ValueError("choose distinct existing objects to protect")
    result = []
    cloud = None
    for key in sorted(ids, key=lambda x: entries[x]["place"]):
        entry = entries[key]
        if cloud is None or cloud.k != entry["place"]:
            cloud = None
            cloud = objects.Cloud(entry["place"])
        shape = objects.read_shape(entry)
        mask = np.zeros(len(cloud.points), bool)
        mask[objects.members(cloud.points, shape)] = True
        for label in protect:
            other = entries[label]
            if other["place"] != cloud.k or "problem" in other:
                raise ValueError(f"check protected object {label} in this place")
            mask[objects.members(cloud.points, objects.read_shape(other))] = False
        signature = objects.digest([doc["places"][str(cloud.k)]["scan"], entry["shape"]["digest"],
                                    hashlib.sha256(np.packbits(mask)).hexdigest()])
        if preset is not None:
            source = source_rows(objects.scene.DEFS[cloud.k]["ply"], cloud.raw, mask)
            result.append(bind_finish(key, signature, preset, cloud.k, source))
            continue
        if tones:
            # Split selected colors by luma before projection, keeping occluders in every pass.
            which = np.flatnonzero(mask)
            raw = cloud.raw[which]
            group = np.digitize(.2126*raw["r"] + .7152*raw["g"] + .0722*raw["b"], [.20, .40, .63, .82])
        frames = []
        for frame in entry["views"]:
            rgb, layer, w = objects.views.blend(cloud, frame["camera"], membership=mask)
            if np.any(w >= .5):
                bands = None
                if tones:
                    bands = []
                    for n in range(5):
                        part = np.zeros_like(mask)
                        part[which[group == n]] = True
                        bands.append(objects.views.blend(cloud, frame["camera"], membership=part)[1:])
                frames.append(view("Survey " + str(frame["survey"]), rgb, layer, w, bands=bands))
        if not frames:
            raise ValueError(f"no visible selection for {key}")
        result.append(dict(id=key, name=entry["name"], place=objects.scene.NAMES[cloud.k],
                           words=entry["words"], mask=signature, views=frames))
    if doc.stamp != objects.file_stamp():
        raise ValueError("inventory changed during export")
    return result


def main():
    parser = argparse.ArgumentParser(description="Build a local Repaint study from measured object IDs.")
    parser.add_argument("ids", nargs="+")
    parser.add_argument("--out", type=Path, required=True, help="new .repaint study or src/looks/<id>.json with --finish")
    parser.add_argument("--tones", action="store_true", help="separate five luma bands for more accurate preview")
    parser.add_argument("--protect", action="append", default=[], metavar="ID", help="exclude these survey members, repeat per notice or rail")
    parser.add_argument("--finish", type=Path, help="bind a saved Review finish to the original PLY")
    args = parser.parse_args()
    dest = args.out
    if args.finish:
        folder = Path(__file__).resolve().parents[1] / "src/looks"
        if (dest.resolve().parent != folder or dest.is_symlink() or dest.exists() or dest.suffix != ".json"
                or not re.fullmatch("[a-z0-9][a-z0-9-]{0,63}", dest.stem) or dest.stem in ("none", "looks")):
            parser.error("choose a new src/looks/<id>.json")
        try:
            if not args.finish.is_file() or args.finish.stat().st_size > 8192:
                raise ValueError("choose a saved Review finish under 8 KiB")
            preset = json.loads(args.finish.read_bytes())
            if not isinstance(preset, dict):
                raise ValueError("expected a saved finish")
            repaints = inventory(args.ids, protect=args.protect, preset=preset)
            look = dict(format="splat-walkthrough-look", version=1, id=dest.stem, name=dest.stem,
                        view=1, effects=[], repaint=repaints)
            data = json.dumps(look, allow_nan=False, separators=(",", ":")).encode("ascii")
            if len(data) > 1024*1024:
                raise ValueError("over 1 MiB, select a smaller area")
            folder.mkdir(exist_ok=True)
            with dest.open("xb") as file:
                file.write(data)
            print(f"Open {dest.stem} in Review. {len(repaints[0]['rows'])} source rows. Edge cleanup is study-only.")
            return
        except (ValueError, OSError, KeyError, TypeError) as exc:
            parser.error(str(exc))
    if (dest.suffix != ".repaint" or not dest.resolve().is_relative_to(Path(__file__).resolve().parents[1])
            or dest.is_symlink() or dest.exists() or not dest.parent.is_dir()):
        parser.error("choose an unused .repaint path in an existing project folder")
    try:
        data = study(inventory(args.ids, protect=args.protect, tones=args.tones))
        with dest.open("xb") as file:
            file.write(data)
        print(f"Open {dest} in Review > Repaint. Draft layers only. Inventory unchanged.")
    except (ValueError, OSError, KeyError, TypeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()

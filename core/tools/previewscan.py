"""Write a reduced copy of a big scan, for looking at it on a small computer. It is a preview, never a film's source:
no render, export or measuring tool reads it, and public/ is only read. The review window cannot open it yet.

usage: python -I tools/previewscan.py [--splats 3000000] [--sh 0|1|2|3] [--place <name|index>] [--force] [--check]
  --splats  the most splats a copy may have. A scan under 1.5 times this gets no copy
  --sh      keep view-dependent color up to this degree (default: all the scan has)
  --place   only this place's files (default: every place's scan and sky)
  --force   make the copy again although it is current
  --check   say whether each copy is current, and build nothing

Splats that share a cell of space become one splat with their mean color and their joint shape. A splat wider than a
cell, or alone in one, stays as it is. The copy and its record go in review/out/preview-scans/; tools/clean.py
--caches removes them. new_scan.py and addplace.py refuse a copy as a film's scan.
"""
import argparse
import json
import math
import os
import re
import sys
import uuid
from pathlib import Path

import numpy as np

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import scanin  # noqa: E402

FORMAT = "splat-walkthrough-preview-scan"
VERSION = 1
METHOD = "cells-1"
FOLDER = Path("review/out/preview-scans")
COMMENT = scanin.PREVIEW_MARK
SPLATS = 3_000_000
WORTH = 1.5          # a scan under this many times the limit gets no copy
BLOCK = 2 ** 20      # rows read at a time
CORE = 1.5625        # the engine draws an opacity over 1 as a wider solid core, up to this
LOGIT = 16.0         # 1 in float32, without an infinity in the file
LOG_SCALE = -20.0
SHAPE = "opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()


class PreviewError(Exception):
    pass


class Rows:
    """A scan's columns by name, a block of rows at a time. Opened for reading only."""

    def __init__(self, path):
        lines = scanin._header(path)
        self.path = path
        self.count, self.width = scanin._plain(lines)
        self.offset = sum(map(len, lines))
        names = [line.split()[-1].decode() for line in lines if line.startswith(b"property ")]
        self.column = {name: i for i, name in enumerate(names)}
        rest = sum(re.fullmatch(r"f_rest_\d+", name) is not None for name in names)
        self.sh = {0: 0, 9: 1, 24: 2, 45: 3}.get(rest)

    def color(self, sh):
        """f_dc, then the first coefficients of each channel: a file stores all of red, then green, then blue."""
        have, want = ((d + 1) ** 2 - 1 for d in (self.sh or 0, sh))
        return [f"f_dc_{c}" for c in range(3)] + [f"f_rest_{c * have + k}" for c in range(3) for k in range(want)]

    def blocks(self, names, block):
        take = [self.column[name] for name in names]
        with open(self.path, "rb") as f:
            f.seek(self.offset)
            for start in range(0, self.count, block):
                rows = min(block, self.count - start)
                data = np.fromfile(f, "<f4", rows * self.width)
                if len(data) != rows * self.width:
                    raise PreviewError(f"{self.path.name} is cut off")
                yield start, data.reshape(rows, self.width)[:, take]


def bounded(shape):
    """Opacity and scales without infinities: some converters write them for fully solid, clear or flat splats."""
    shape[:, 0] = np.clip(shape[:, 0], -LOGIT, LOGIT)
    shape[:, 1:4] = np.maximum(shape[:, 1:4], LOG_SCALE)
    return shape


def alpha_of(logit):
    return 1 / (1 + np.exp(-logit.astype(np.float64)))


def rotations(q):
    """3x3 matrices of (w, x, y, z) quaternions."""
    q = q.astype(np.float64)
    norm = np.linalg.norm(q, axis=1)
    q[norm == 0] = 1, 0, 0, 0
    w, x, y, z = (q / np.where(norm == 0, 1, norm)[:, None]).T
    return np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
                     2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                     2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], 1).reshape(-1, 3, 3)


def quaternions(m):
    """(w, x, y, z) of proper rotation matrices. Each row uses its largest component, so nothing divides by zero."""
    d = np.stack([m[:, 0, 0], m[:, 1, 1], m[:, 2, 2]], 1)
    four = np.stack([1 + d.sum(1), 1 + 2 * d[:, 0] - d.sum(1), 1 + 2 * d[:, 1] - d.sum(1), 1 + 2 * d[:, 2] - d.sum(1)], 1)
    a, b, c = m[:, 2, 1] - m[:, 1, 2], m[:, 0, 2] - m[:, 2, 0], m[:, 1, 0] - m[:, 0, 1]
    e, f, g = m[:, 0, 1] + m[:, 1, 0], m[:, 0, 2] + m[:, 2, 0], m[:, 1, 2] + m[:, 2, 1]
    rows = np.stack([np.stack([four[:, 0], a, b, c], 1), np.stack([a, four[:, 1], e, f], 1),
                     np.stack([b, e, four[:, 2], g], 1), np.stack([c, f, g, four[:, 3]], 1)], 1)
    q = rows[np.arange(len(m)), four.argmax(1)]
    return q / np.linalg.norm(q, axis=1, keepdims=True)


def solid_core(opacity, scales, widen=True):
    """The camera cuts an opacity over 1 to 1, which would lose the wider solid core the engine draws for it. Widen
    the splat instead, keeping the area it covers. The smallest scale (first) stays, so a wall stays thin."""
    grow = np.sqrt(1 + np.log(np.clip(opacity, 1, CORE))) if widen else 1.0
    scales = scales.copy()
    scales[:, 1:] *= np.reshape(grow, (-1, 1))
    return np.minimum(opacity, 1), scales


def cell_keys(pos, wide, center, cell):
    """Each splat's cell as one number, or -1 for a splat that is never merged."""
    at = np.floor((pos.astype(np.float64) - center) / cell + 0.5)
    inside = (np.abs(at) < 2 ** 20).all(1) & (wide <= cell)
    at = np.where(inside[:, None], at, 0).astype(np.int64) + 2 ** 20
    return np.where(inside, (at[:, 0] << 42) | (at[:, 1] << 21) | at[:, 2], -1)


def count_after(keys):
    keys = np.sort(keys)
    alone = np.searchsorted(keys, 0)
    cells = keys[alone:]
    return int(alone) + (1 + int((cells[1:] != cells[:-1]).sum()) if len(cells) else 0)


def find_cell(pos, wide, center, target):
    """The smallest cell found that leaves at most `target` splats, by halving on a logarithmic scale."""
    spread = float(np.percentile(np.abs(pos - center.astype(np.float32)), 99))
    high = max(spread, 1e-6)
    while count_after(cell_keys(pos, wide, center, high)) > target:
        high *= 4
        if not math.isfinite(high):
            raise PreviewError("no cell size reaches that number of splats")
    low = high * 1e-6
    for _ in range(40):
        middle = math.sqrt(low * high)
        n = count_after(cell_keys(pos, wide, center, middle))
        if n > target:
            low = middle
        else:
            high = middle
            if n >= 0.98 * target:
                break
        if high / low < 1.0005:
            break
    return high


def groups(keys):
    """Per splat its merged cell in key order, or -1 for one that stays."""
    group = np.full(len(keys), -1, np.int32)
    order = np.argsort(keys, kind="stable")
    keys = keys[order]
    alone = np.searchsorted(keys, 0)
    order, keys = order[alone:], keys[alone:]
    if not len(keys):
        return group, 0
    starts = np.flatnonzero(np.r_[True, keys[1:] != keys[:-1]])
    sizes = np.diff(np.r_[starts, len(keys)])
    shared = sizes > 1
    label = np.where(shared, np.cumsum(shared) - 1, -1).astype(np.int32)
    group[order] = np.repeat(label, sizes)
    return group, int(shared.sum())


def reduce_scan(source, target, sh, out, block=BLOCK, widen=True, say=print):
    """Write the reduced copy of `source` (a Rows) to the open file `out`. Returns what the record says about it."""
    n = source.count
    pos, wide = np.empty((n, 3), np.float32), np.empty(n, np.float32)
    weight, usable = np.empty(n, np.float64), np.empty(n, bool)
    color = source.color(sh)
    for start, rows in source.blocks(["x", "y", "z", *SHAPE, *color], block):
        part = slice(start, start + len(rows))
        shape = bounded(rows[:, 3:11])
        good = np.isfinite(rows).all(1)
        with np.errstate(over="ignore", invalid="ignore"):
            scales = np.sort(np.exp(shape[:, 1:4].astype(np.float64)), axis=1)
        weight[part] = np.maximum(alpha_of(np.where(good, shape[:, 0], 0)) * scales[:, 1] * scales[:, 2], 1e-300)
        pos[part], wide[part], usable[part] = rows[:, :3], scales[:, 2], good
    lost = n - int(usable.sum())
    if lost == n:
        raise PreviewError(f"{source.path.name} has no splat with finite values")
    if lost:
        say(f"  {lost:,} splats with values that are not numbers are left out")
    pos[~usable] = 0
    wide[~usable] = np.inf  # never merged, and not written
    center = np.median(pos[usable], axis=0).astype(np.float64)
    cell = find_cell(pos, wide, center, target + lost)
    group, merged = groups(cell_keys(pos, wide, center, cell))
    inside = group >= 0

    total = np.bincount(group[inside], weight[inside], merged)
    mean = np.stack([np.bincount(group[inside], weight[inside] * pos[inside, k], merged) for k in range(3)], 1)
    mean /= total[:, None]
    pairs = ((0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2))
    spread = np.zeros((6, merged))
    tint = np.zeros((len(color), merged))
    for start, rows in source.blocks([*SHAPE, *color], block):
        part = slice(start, start + len(rows))
        take = inside[part]
        g, w, rows = group[part][take], weight[part][take], rows[take]
        shape = bounded(rows[:, :8])
        turned = rotations(shape[:, 4:8]) * np.exp(shape[:, 1:4].astype(np.float64))[:, None, :]
        off = pos[part][take] - mean[g]
        for k, (i, j) in enumerate(pairs):
            spread[k] += np.bincount(g, w * ((turned[:, i] * turned[:, j]).sum(1) + off[:, i] * off[:, j]), merged)
        for k in range(len(color)):
            tint[k] += np.bincount(g, w * rows[:, 8 + k], merged)
    spread /= total
    tint /= total

    kept = int((usable & ~inside).sum())
    names = ["x", "y", "z", *(f"f_dc_{c}" for c in range(3)), *(f"f_rest_{k}" for k in range(len(color) - 3)), *SHAPE]
    out.write(b"ply\nformat binary_little_endian 1.0\n" + COMMENT + f"element vertex {merged + kept}\n".encode()
              + "".join(f"property float {name}\n" for name in names).encode() + b"end_header\n")
    raised = 0
    for start in range(0, merged, block):
        part = slice(start, min(start + block, merged))
        size = part.stop - start
        matrix = np.empty((size, 3, 3))
        for k, (i, j) in enumerate(pairs):
            matrix[:, i, j] = matrix[:, j, i] = spread[k, part]
        values, axes = np.linalg.eigh(matrix)  # smallest first
        axes[np.linalg.det(axes) < 0, :, 0] *= -1
        scales = np.sqrt(np.maximum(values, math.exp(2 * LOG_SCALE)))
        opacity = total[part] / (scales[:, 1] * scales[:, 2])
        raised += int((opacity > 1).sum())
        opacity, scales = solid_core(opacity, scales, widen)
        with np.errstate(divide="ignore"):
            logit = np.clip(np.log(opacity) - np.log1p(-opacity), -LOGIT, LOGIT)
        rows = np.concatenate([mean[part], tint[:, part].T, logit[:, None], np.log(scales), quaternions(axes)], 1)
        rows.astype("<f4").tofile(out)
    for start, rows in source.blocks(["x", "y", "z", *color, *SHAPE], block):
        part = slice(start, start + len(rows))
        rows = rows[usable[part] & ~inside[part]]
        bounded(rows[:, 3 + len(color):])
        rows.tofile(out)
    return dict(splats=merged + kept, sourceSplats=n, sh=sh, cell=cell, merged=merged, raised=raised)


def identity(path):
    info = path.stat()
    return dict(name=path.name, size=info.st_size, mtimeNs=info.st_mtime_ns, digest=scanin._fingerprint(path)["hash"])


def is_copy(path):
    """Whether this tool made the file. Its own mark is in the header."""
    try:
        return COMMENT in (scanin._header(path) or ())
    except (OSError, scanin.ScanError):
        return False


def refuse_foreign(copy, note):
    """Raise when either file at a copy's place was not made by this tool. When unsure, it was not."""
    foreign = copy if os.path.lexists(copy) and not is_copy(copy) else None
    try:
        data = note.read_bytes()
        if data and json.loads(data)["format"] != FORMAT:
            foreign = foreign or note
    except FileNotFoundError:
        pass
    except (ValueError, KeyError, TypeError, RecursionError):
        foreign = foreign or note
    if foreign:
        raise PreviewError(f"{foreign} was not made by this tool. Move it away first.")


def current(copy, source):
    """The copy's record when it still belongs to the source as it is now, or None. The record is data to be checked."""
    try:
        record = json.loads(copy.with_name(copy.name + ".json").read_bytes())
        if (record["format"], record["version"], record["method"]) != (FORMAT, VERSION, METHOD):
            return None
        if record["source"] != source or any(type(record[k]) is not int for k in ("splats", "sourceSplats", "sh", "limit")):
            return None
        if record["bytes"] != copy.stat().st_size or not is_copy(copy):
            return None
        return record if record["splats"] == scanin.check_plain(copy, check_payload=True) else None
    except (OSError, ValueError, KeyError, TypeError, RecursionError, scanin.ScanError):
        return None


def build(path, folder, target, sh, say=print):
    source, before = Rows(path), identity(path)
    copy = folder / path.name
    note = copy.with_name(copy.name + ".json")
    refuse_foreign(copy, note)
    folder.mkdir(parents=True, exist_ok=True)
    scanin._check_space(folder, 2 * scanin._ply_bytes(target, sh))
    temp = folder / f".preview.part-{uuid.uuid4().hex}.ply"
    pending = temp.with_name(temp.name + ".json")
    try:
        with temp.open("xb") as out:
            facts = reduce_scan(source, target, sh, out, say=say)
        if scanin.check_plain(temp, check_payload=True) != facts["splats"]:
            raise PreviewError("the copy has the wrong number of splats")
        if identity(path) != before:
            raise PreviewError(f"{path.name} changed while it was read. Run this again.")
        record = dict(format=FORMAT, version=VERSION, purpose="preview only, never a film", source=before, **facts,
                      limit=target, bytes=temp.stat().st_size, method=METHOD)
        scanin._write_record(pending, record)
        # Without its record a copy is not trusted, so a stop between these steps leaves nothing wrong behind.
        refuse_foreign(copy, note)
        note.unlink(missing_ok=True)
        os.replace(temp, copy)
        os.replace(pending, note)
        return record
    finally:
        temp.unlink(missing_ok=True)
        pending.unlink(missing_ok=True)


def scan_files(root, place=None):
    """The scan and sky files in public/ that the film draws, by the names in src/scene.json."""
    scene = json.loads((root / "src/scene.json").read_bytes())
    places = [dict(scene, file="scene.ply"), *scene.get("places", [])]
    names = [p.get("name", "first" if k == 0 else f"place{k}") for k, p in enumerate(places)]
    if place is not None:
        if place in names:
            k = names.index(place)
        elif place.isascii() and place.isdigit() and int(place) < len(places):
            k = int(place)
        else:
            raise PreviewError(f'src/scene.json has no place "{place}" (it has: {", ".join(names)})')
        places = [places[k]]
    files = []
    for p in places:
        if p.get("added"):
            print(f"{p['file']}: added files ({', '.join(p['added'])}) are not reduced and are left out of the copy's record.")
        for name in (p.get("file"), p.get("sky")):
            if name is None or name in files:
                continue
            if not isinstance(name, str) or not name or re.search(r'[/\\:]', name) or name in (".", ".."):
                raise PreviewError(f"src/scene.json names a scan that is not a file in public/: {name!r}")
            files.append(name)
    return files


def copies_folder(root):
    """Where the copies go. A link on the way there would put them outside the project, or into another part of it."""
    folder = root / FOLDER
    if os.path.normcase(folder.resolve()) != os.path.normcase(root.resolve() / FOLDER):
        raise PreviewError(f"{folder} leads somewhere else through a link. Remove the link first.")
    return folder


def millions(n):
    return f"{n / 1e6:.1f} M" if n >= 1e5 else f"{n:,}"


def main(argv=None, root=TOOLS.parent):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--splats", type=int, default=SPLATS)
    parser.add_argument("--sh", type=int, choices=range(4))
    parser.add_argument("--place")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    if args.splats < 1:
        parser.error("--splats must be at least 1")
    failed = False
    try:
        files = scan_files(root, args.place)
        folder = copies_folder(root)
        if not args.check:
            scanin._reap_parts(folder, root / "src/scene.json")  # what a killed run left, a day later
    except (OSError, ValueError, AttributeError, TypeError, PreviewError) as exc:
        print(f"previewscan: {exc}", file=sys.stderr)
        return 1
    for name in files:
        path, copy = root / "public" / name, folder / name
        try:
            scanin.refuse_preview(path, scanin._header(path) or ())
            if args.check:
                record = current(copy, identity(path))
                state = (f"current, {millions(record['splats'])} of {millions(record['sourceSplats'])} splats" if record
                         else "out of date" if is_copy(copy) else "no copy")
                print(f"{name}: {state}")
                continue
            source = Rows(path)
            if source.count < WORTH * args.splats:
                print(f"{name}: {source.count:,} splats, too few for a copy of {args.splats:,}. Open the scan itself.")
                continue
            if source.sh is None:
                print(f"{name}: unknown layout of view-dependent color, so the copy has none")
            sh = min(source.sh or 0, 3 if args.sh is None else args.sh)
            record = None if args.force else current(copy, identity(path))
            if record and (record["limit"], record["sh"]) == (args.splats, sh):
                print(f"{name}: the copy is current ({millions(record['splats'])} splats). --force makes it again.")
                continue
            print(f"{name}: reducing {source.count:,} splats to at most {args.splats:,}", flush=True)
            record = build(path, folder, args.splats, sh)
            print(f"  {copy.relative_to(root).as_posix()}: {record['splats']:,} splats, {record['bytes']:,} bytes, "
                  f"cells of {record['cell']:.4g} units. A preview only: renders use the whole scan.")
        except (OSError, MemoryError, scanin.ScanError, PreviewError) as exc:
            print(f"previewscan: {name}: {str(exc) or 'not enough memory'}", file=sys.stderr)
            failed = True
        except KeyboardInterrupt:
            print("previewscan: stopped. Nothing half-written is left.", file=sys.stderr)
            return 130
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

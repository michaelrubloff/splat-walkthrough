"""Read a bounded sample of the linked scan. Print a preview pose or a decline reason."""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/tools"))
from floorfit import alignment, fit


def sample(path, rng):
    # Like plystats, read binary float splats. Random blocks bound page faults
    # even on captures sorted by position. Never follow a path from scene.json.
    with open(path, "rb") as f:
        if f.readline(128).strip() != b"ply" or f.readline(128).strip() != b"format binary_little_endian 1.0":
            return None
        props, n = [], 0
        while f.tell() < 65536:
            line = f.readline(min(1024, 65536 - f.tell())).split()
            if not line:
                return None
            if line == [b"end_header"]:
                break
            if line[0] == b"element":
                if line[1] != b"vertex" or n:
                    return None
                n = int(line[2])
            if line[0] == b"property":
                if line[1] not in (b"float", b"float32"):
                    return None
                props.append(line[2])
        else:
            return None
        if n < 500 or len(props) > 128:
            return None
        columns = [props.index(k) for k in (b"x", b"y", b"z", b"opacity")]
        data = np.memmap(f, dtype="<f4", mode="r", offset=f.tell(), shape=(n, len(props)))
        if n > 65536:
            edges = np.linspace(0, n, 1025, dtype=np.int64)
            starts = rng.integers(edges[:-1], edges[1:] - 63)
            data = data[(starts[:, None] + np.arange(64)).ravel()[:, None], columns]
        else:
            data = data[:, columns]
        return data[np.isfinite(data).all(axis=1) & (data[:, 3] > 0), :3].astype(float)


def planes(points, rng):
    # A plane has two possible up directions. Keep its normal pointing
    # along its largest file axis until we have seen the other levels.
    probe = points[rng.choice(len(points), min(2048, len(points)), replace=False)]
    a, b, c = points[rng.integers(len(points), size=(3, 12000))]
    normals = np.cross(b-a, c-a)
    norms = np.linalg.norm(normals, axis=1)
    valid = (norms > .25) & (abs(normals).max(axis=1) >= .9063*norms)
    normals = normals[valid] / norms[valid, None]
    offsets = (normals*a[valid]).sum(axis=1)
    # Include exact axis hypotheses even for a sparsely sampled floor.
    for axis, values in enumerate(probe.T):
        bins, counts = np.unique(np.round(values/.08), return_counts=True)
        peaks = bins[counts.argsort()[-6:]]*.08
        normals = np.vstack((normals, np.tile(np.eye(3)[axis], (len(peaks), 1))))
        offsets = np.r_[offsets, peaks]
    scores = np.zeros(len(offsets), dtype=int)
    for start in range(0, len(scores), 128):
        part = slice(start, start+128)
        dist = np.einsum('ij,kj->ik', probe, normals[part]) - offsets[part]
        scores[part] = (abs(dist) < .045).sum(axis=0)

    found = []
    ranked = scores.argsort()[::-1]
    tried = np.zeros(len(scores), dtype=bool)
    attempts = [0, 0, 0]
    for k in ranked:
        if scores[k] < .05*len(probe):
            break
        normal = normals[k]
        axis = abs(normal).argmax()
        if tried[k] or attempts[axis] >= 24:
            continue
        attempts[axis] += 1
        dots = normals @ normal
        tried |= (abs(dots) > .9995) & (abs(offsets - np.sign(dots)*offsets[k]) < .08)
        i, j = [d for d in range(3) if d != axis]
        up, floor = normal, offsets[k]
        # Recenter in a tighter band to shed nearby walls and curbs.
        for width in (.08, .045):
            near = abs(points @ up - floor) < width
            if near.sum() < 100:
                break
            coef, res, count = fit(*points[near][:, [i, j, axis]].T)
            up = np.eye(3)[axis]
            up[[i, j]] = -coef[:2]
            length = np.linalg.norm(up)
            if count < 100 or res.std() > .03 or 1/length < .9063:
                break
            up /= length
            floor = coef[2]/length
        else:
            distance = abs(points @ up - floor)
            inside = distance < .045
            # Require a sharp peak over adjacent bands, not just a
            # slice through a dense, unstructured cloud.
            if inside.mean() < .06 or (distance < .135).sum() > 2*inside.sum():
                continue
            score = coverage(points[inside][:, [i, j]], distance)
            if score:
                found.append((up, floor, score))
    return sorted(found, key=lambda item: -item[2])


def coverage(flat, distance):
    lo, hi = np.percentile(flat, [5, 95], axis=0)
    if (hi-lo).min() < 1.5 or np.percentile(distance, 90) > 1.35*(hi-lo).max():
        return 0
    bins = np.histogram2d(*flat.T, bins=6, range=list(zip(lo, hi)))[0]
    if (bins > 0).sum() < 18:
        return 0
    # Large walls can be sampled much more densely than the floor.
    # Compare area, discounting gaps and rewarding tight inliers.
    return np.prod(hi-lo) * (bins > 0).mean() * np.sqrt((distance < .025).mean())


def opposite_boundary(points, up, floor):
    # A poorly sampled floor can miss the random triples or support
    # cutoff. Search along the known normal, requiring a sharper peak.
    height = points @ up
    outer = max(floor+1.5, np.percentile(height, 88)-.4)
    bins, counts = np.unique(np.round(height[height >= outer]/.08), return_counts=True)
    for k in counts.argsort()[::-1][:6]:
        peak = np.median(height[abs(height-bins[k]*.08) < .08])
        distance = abs(height-peak)
        near = distance < .045
        count = near.sum()
        if count < 20 or (distance < .135).sum() > 1.6*count:
            continue
        if peak < outer or (height < peak-1.5).mean() < .06:
            continue
        # A sharp but undersampled peak can veto a sign, never supply one.
        flat = np.delete(points[near], abs(up).argmax(), axis=1)
        if count < 100 or coverage(flat, distance):
            return peak, count


def floor_side(points, first, second):
    # Count occupied plan cells, not splats. Ignore the surface skin,
    # full-height walls and cells with clutter at both ends. Repeat on
    # a shifted grid so a wall falling on a cell edge can't decide up.
    normal = first[0] - second[0]
    normal /= np.linalg.norm(normal)
    axis = abs(normal).argmax()
    across = np.cross(normal, np.eye(3)[(axis+1) % 3])
    across /= np.linalg.norm(across)
    flat = points @ np.column_stack((across, np.cross(normal, across)))
    a, b = (points @ up - floor for up, floor in (first, second))
    depth = min(1.1, .4*np.median(a+b))
    if depth < .6:
        return None
    choices = []
    for shift in (0, .5):
        grid, cells = np.unique(np.floor(flat/.5 + shift), axis=0, return_inverse=True)

        def occupied(mask):
            return np.bincount(cells[mask], minlength=len(grid)) > 0

        middle = occupied((a > depth) & (b > depth))
        left, right = (occupied((h > .12) & (h < depth)) for h in (a, b))
        x = (left & ~right & ~middle).sum()
        y = (right & ~left & ~middle).sum()
        if max(x, y) >= 1.5*min(x, y) and abs(x-y) >= max(12, 2*np.sqrt(x+y)):
            choices.append(0 if x > y else 1)
            continue

        # A suspended deck can cut through walls that end cleanly at
        # the other surface. Require this across most shared wall cells.
        walls = middle & left & right
        beyond = [(walls & occupied((h < -.12) & (h > -.4))).sum() for h in (a, b)]
        if max(beyond) < max(12, .5*walls.sum()) or min(beyond) > .05*walls.sum():
            return None
        choices.append(0 if beyond[0] < beyond[1] else 1)
    if choices[0] == choices[1]:
        return (first, second)[choices[0]]


def choose_level(region, points, candidates):
    normal, _, best = candidates[0]
    levels = []
    for up, floor, score in candidates:
        if abs(normal @ up) < np.cos(np.deg2rad(5)):
            if score >= .7*best:
                return {"reason": "conflicting_planes"}
            continue
        # Prefer an outer level with structure rising above it. Ignore
        # small drops (curbs), and never average heights between decks.
        height = region @ up - floor
        if (height < -.4).sum() > (height > .4).sum():
            up, floor, height = -up, -floor, -height
        below = (height < -.4).mean()
        if below <= .12 and (height > 1.5).mean() >= .06:
            levels.append((score*(1-below)**4, up, floor))
    if not levels:
        return None
    levels.sort(key=lambda item: -item[0])
    _, up, floor = levels[0]
    other = next(((n, f) for _, n, f in levels if n @ up < 0), None)
    if other is None:
        peak = opposite_boundary(region, up, floor)
        if peak is not None:
            height, count = peak
            if count < 100:
                return {"reason": "unclear_up"}
            other = (-up, -height)
    if other is not None:
        # Use the wider context for sparse clutter only if these are
        # still outer boundaries there.
        pair = ((up, floor), other)
        if any((points @ n < f-.4).mean() > .12 for n, f in pair):
            points = region
        choice = floor_side(points, *pair)
        if choice is None:
            return {"reason": "unclear_up"}
        up, floor = choice
    return alignment(up, floor)


def estimate(path, scale):
    rng = np.random.default_rng(510)
    points = sample(path, rng)
    if points is None or len(points) < 500 or not 0 < scale < 1e6:
        return {"reason": "insufficient_sample"}
    points *= scale
    # A local street can be nearly planar even when the wider district
    # has several grades. Expand just enough to keep a useful sample.
    radius = np.linalg.norm(points, axis=1)
    target = min(1500, len(points))
    limit = max(12, np.partition(radius, target-1)[target-1])
    local = points[radius <= limit]
    reason = "no_plane"
    for region in ([local, points] if len(local) < len(points) else [points]):
        candidates = planes(region, rng)
        if candidates:
            result = choose_level(region, points, candidates)
            if result is not None:
                return result
            # A local patch may lack tall structure. Retry only if no
            # level qualified, never to override a conflicting sign.
            reason = "unclear_up"
    return {"reason": reason}


if __name__ == "__main__":
    try:
        result = estimate(Path("public/scene.ply"), float(sys.argv[1]))
    except (OSError, IndexError, ValueError, OverflowError, np.linalg.LinAlgError):
        result = {"reason": "invalid_scan"}
    print(json.dumps(result, allow_nan=False))

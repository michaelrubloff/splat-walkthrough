"""Read a bounded sample of the linked scan. Print only a preview pose or null."""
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
            line = f.readline(1024).split()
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
    # Score random triples cheaply, then refine against all sampled opaque points.
    probe = points[rng.choice(len(points), min(2048, len(points)), replace=False)]
    a, b, c = points[rng.integers(len(points), size=(3, 6000))]
    normals = np.cross(b-a, c-a)
    norms = np.linalg.norm(normals, axis=1)
    valid = (norms > .25) & (abs(normals[:, 1]) >= .9063*norms)
    normals = normals[valid] / norms[valid, None]
    offsets = (normals*a[valid]).sum(axis=1)
    scores = np.zeros(len(offsets), dtype=int)
    for start in range(0, len(scores), 128):
        part = slice(start, start+128)
        dist = probe @ normals[part].T - offsets[part]
        scores[part] = (abs(dist) < .045).sum(axis=0)
    x, y, z = points.T
    for k in scores.argsort()[::-1][:64]:
        if scores[k] < .07*len(probe):
            break
        near = abs(points @ normals[k] - offsets[k]) < .08
        if near.sum() < 100:
            continue
        coef, res, count = fit(x[near], z[near], y[near])
        if count < 100 or res.std() > .025:
            continue
        normal = np.array([-coef[0], 1., -coef[1]])
        scale = np.linalg.norm(normal)
        if 1/scale < .9063:
            continue
        up = normal/scale
        floor = coef[2]/scale
        height = points @ up - floor
        inside = abs(height) < .045
        if inside.mean() < .07:
            continue
        # Reject narrow ledges and dense isolated patches.
        flat = points[inside][:, [0, 2]]
        lo, hi = np.percentile(flat, [5, 95], axis=0)
        if (hi-lo).min() < 1.5:
            continue
        bins = np.histogram2d(*flat.T, bins=6, range=list(zip(lo, hi)))[0]
        if (bins > 0).sum() < 22:
            continue
        return up, floor, height
    return None


def estimate(path, scale):
    rng = np.random.default_rng(510)
    points = sample(path, rng)
    if points is None or len(points) < 500 or not 0 < scale < 1e6:
        return None
    points *= scale
    best = planes(points, rng)
    if best is None:
        return None
    up, floor, height = best
    if (height < -.15).sum() > (height > .15).sum():
        up, floor, height = -up, -floor, -height
    if (height < -.15).mean() > .035 or (height > 1.5).mean() < .06:
        return None
    # A second broad plane can be another level or the ceiling. Neither
    # orientation is defensible if the competing support is substantial.
    rest = points[abs(height) > .12]
    if len(rest) >= 100:
        second = planes(rest, rng)
        if second and (abs(second[2]) < .045).sum() >= .45*(abs(height) < .045).sum():
            return None
    return alignment(up, floor)


if __name__ == "__main__":
    try:
        result = estimate(Path("public/scene.ply"), float(sys.argv[1]))
    except (OSError, IndexError, ValueError, OverflowError, np.linalg.LinAlgError):
        result = None
    print(json.dumps(result, allow_nan=False))

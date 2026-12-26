"""Measure the walking surface, overhead cover and air colors of the first place."""
import argparse
from collections import deque
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[1]
RES, BAND = .25, .05


def layers(cell, height, opacity):
    """Sparse 5 cm histograms. Keep the opacity-weighted height in each occupied bin."""
    level = np.floor(height / BAND).astype(np.int64)
    width = int(level.max() - level.min()) + 1
    code = cell * width + (level - level.min())
    order = np.argsort(code)
    keys = code[order]
    starts = np.r_[0, np.flatnonzero(keys[1:] != keys[:-1]) + 1]
    mass = np.add.reduceat(opacity[order], starts)
    dense = mass > 3
    means = np.add.reduceat((height * opacity)[order], starts) / mass
    return keys[starts[dense]] // width, means[dense], mass[dense]


def connected_ground(shape, cells, heights, mass, walk_cells, lens):
    nz, nx = shape
    n = nx * nz
    first = np.searchsorted(cells, np.arange(n + 1))
    result = np.full(n, np.nan)
    queue = deque()
    # Seed all walked cells before expanding. Breadth first gives the nearest
    # walked cell priority, with the earlier frame breaking ties at a crossing.
    for c, eye in zip(walk_cells, lens):
        if np.isfinite(result[c]):
            continue
        sl = slice(first[c], first[c + 1])
        h, w = heights[sl], mass[sl]
        below = h < eye
        valid = h[below & (w > .15 * w[below].max(initial=0))]
        if len(valid):
            result[c] = valid[-1]
            queue.append(c)
    if not queue:
        raise ValueError("No dense ground under the walk. Check the track and the scan alignment.")
    while queue:
        c = queue.popleft()
        z, x = divmod(c, nx)
        for j in (c - nx if z else -1, c + nx, c - 1 if x else -1, c + 1 if x + 1 < nx else -1):
            if not 0 <= j < n or np.isfinite(result[j]) or first[j] == first[j + 1]:
                continue
            choices = heights[first[j]:first[j + 1]]
            d = np.abs(choices - result[c])
            k = d.argmin()
            if d[k] <= .35 + 1e-6:
                result[j] = choices[k]
                queue.append(j)
    grid = result.reshape(shape)
    nearest = ndimage.distance_transform_edt(np.isnan(grid), return_distances=False, return_indices=True)
    return grid[tuple(nearest)].ravel()


def linear_mean(rgb, weights):
    c = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    return np.average(c, axis=0, weights=weights)


def horizon(scene):
    name = scene.CFG.get("sky")
    if not name:
        return None
    if Path(name).name != name:
        raise ValueError("sky must be a plain filename")
    path = ROOT / "public" / name
    if not path.is_file():
        raise ValueError("Missing sky file " + name)
    sky = scene._decode(path)
    x, y, z = (np.stack([sky[k] for k in "xyz"], 1) @ scene.rotation().T * scene.CFG["scale"]).T
    y -= scene.CFG["floor"]
    use = (y >= 0) & (y <= np.hypot(x, z) * np.tan(np.radians(12)))
    if not use.any():
        return None
    rgb = linear_mean(np.stack([sky[k][use] for k in "rgb"], 1), sky["op"][use])
    return rgb * (.75 / max(.75, rgb.max()))


def measure(w, route, sky):
    x, z, h, op = (w[key] for key in ("x", "z", "h", "op"))
    if not len(x):
        raise ValueError("No opaque splats in the scan")
    # Trim isolated distant floaters as floormap does. Always include the whole walk.
    def extent(a, path):
        lo, hi = np.percentile(a, [.2, 99.8])
        start = np.floor(min(lo, path.min()) / RES) * RES
        return start, int(np.floor((max(hi, path.max()) - start) / RES)) + 1

    x0, nx = extent(x, route[:, 0])
    z0, nz = extent(z, route[:, 2])
    if max(nx, nz) > 8192 or nx * nz > 4194304:
        raise ValueError("Air map too large. Check scale and walk alignment.")

    def indices(a, origin):
        return np.floor((a - origin) / RES).astype(np.int64)

    ix, iz = indices(x, x0), indices(z, z0)
    ok = (ix >= 0) & (iz >= 0) & (ix < nx) & (iz < nz) & np.isfinite(h)
    cell = iz[ok] * nx + ix[ok]
    h, op = h[ok], op[ok]
    walk = indices(route[:, 2], z0) * nx + indices(route[:, 0], x0)
    c, y, mass = layers(cell, h, op)
    ground = connected_ground((nz, nx), c, y, mass, walk, route[:, 1])
    # As in vclear, compare overhead peaks only to other overhead peaks.
    high = y >= ground[c] + 2.2 - 1e-6
    peak = np.zeros_like(ground)
    np.maximum.at(peak, c[high], mass[high])
    roof = high & (mass > .15 * peak[c])
    under = np.full_like(ground, np.inf)
    np.minimum.at(under, c[roof], y[roof])
    top = ground.copy()
    keep = ~high | roof
    np.maximum.at(top, c[keep], y[keep])
    outside = np.isinf(under)
    # The 10%-90% transition across a straight roof edge is about 1.5 m.
    openness = ndimage.gaussian_filter(outside.reshape(nz, nx).astype(float), .6 / RES, mode="nearest").ravel()
    band = (h >= ground[cell] + 1) & (h <= ground[cell] + 6)
    colors = w["col"][ok]

    def air(mask):
        use = band & mask[cell]
        if not use.any():
            use = band if band.any() else np.ones(len(h), bool)
        rgb = linear_mean(colors[use], op[use])
        return (rgb + rgb.mean()) / 2

    def values(a):
        return np.asarray(a, dtype=float).round(4).tolist()

    return dict(version=1, x0=float(x0), z0=float(z0), res=RES, nx=nx, nz=nz, ground=values(ground),
                top=values(top), under=[None if np.isinf(y) else round(float(y), 4) for y in under],
                open=values(openness), walkOpen=round(float(outside[walk].mean()), 4),
                airOpen=values(air(outside) if sky is None else sky), airCovered=values(air(~outside)))


def preview(m, route, path):
    nx, nz = m["nx"], m["nz"]
    ground = np.array(m["ground"])
    span = max(.5, np.percentile(ground, 99) - np.percentile(ground, 1))
    level = np.clip((ground - np.percentile(ground, 1)) / span, 0, 1)
    cover = np.array(m["open"])
    pixels = np.stack([np.stack([40 + 175 * level, 90 + 95 * level, 155 - 100 * level], 1),
                       np.stack([35 + 160 * cover, 48 + 182 * cover, 70 + 138 * cover], 1)], 1)
    pixels = pixels.reshape(nz, nx, 2, 3).transpose(0, 2, 1, 3).reshape(nz, nx * 2, 3)
    k = max(1, min(6, 1200 // max(nx, nz)))
    image = Image.fromarray(pixels.astype("uint8")).resize((nx * 2 * k, nz * k), Image.Resampling.NEAREST)
    draw = ImageDraw.Draw(image)
    for offset in [0, nx * k]:
        points = [(offset + (x - m["x0"]) / RES * k, (z - m["z0"]) / RES * k) for x, _, z in route]
        draw.line(points + points[-1:], fill="#ff3757", width=max(1, k // 2))
    image.save(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--track", type=Path, default=ROOT / "tools/out/track.json")
    args = parser.parse_args()
    sys.path.insert(0, str(ROOT / "tools"))
    import scene
    track = json.loads(args.track.read_bytes())
    if len(track.get("film", {}).get("places", [])) > 1:
        parser.error("airmap needs a walk in one place")
    route = np.asarray([frame["pos"] for frame in track["frames"]], dtype=float)
    if route.shape != (track["frameCount"], 3) or not len(route) or not np.isfinite(route).all():
        parser.error("track.frames needs finite lens positions")
    scan = (ROOT / "public/scene.ply").stat()
    (ROOT / "tools/out").mkdir(parents=True, exist_ok=True)
    m = measure(scene.world(min_op=.3), route, horizon(scene))
    m["stamp"] = dict(bytes=scan.st_size, modified=scan.st_mtime_ns // 1000000,
                      frames=len(route), checksum=track["checksum"])
    preview(m, route, ROOT / "tools/out/airmap.png")
    (ROOT / "public/air.json").write_text(json.dumps(m, allow_nan=False, separators=(",", ":")) + "\n",
                                           encoding="utf-8", newline="\n")
    print(f'public/air.json: {m["nx"]} x {m["nz"]}, {m["walkOpen"]:.1%} of the walk open')
    print("tools/out/airmap.png: ground on left, cover on right, walk in red")


if __name__ == "__main__":
    main()

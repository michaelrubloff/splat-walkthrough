"""Build snow as new splats on the ground along the walk. The scan is only read, never written.

    node scripts/export-timeline.mts
    python -I tools/snowbuild.py [--depth 0.10] [--under 0..1] [--install] [--range 25] [--prints side|none]
                                 [--tires=U0,V0:U1,V1 ...] [--out tools/out/snow] [--limit 1500000]

Writes snow.ply (in the capture's own coordinates, so scene.json places it like the scan), report.json and map.png.
The ground starts under the walk and spreads to its neighbors: snow lies only where ground was found, or on small gaps
in it. Shelter, shade and standing things come from the scan. Prints run beside the walk, because the walker's own fall
behind the lens.

For each roof, count the edge facing open sky or tall walls, ignoring missing
ground and range cuts. With at least 3 m known, 60% sky means outdoors and 60% wall means indoors.
Otherwise the answer is unsure. Only outdoors gets snow under cover, across the whole region.
Open ground takes snow if it connects to the range edge or the main outdoor area. Open patches
inside an interior are unsure and stay bare. Use --full for a real courtyard.
Edges taper over 70 cm. Check every region and any missing ceilings on map.png before installing.

Read U,V in room meters on map.png or from a pin in the review window.
Use --full or --dry with opposite corners U0,V0:U1,V1 to correct a rectangle. Override with --under 1 for full
cover or --under 0 to keep roofs dry. Only --install links public/snow.ply and lists it in src/scene.json.
--tires gives the middle line of a vehicle in room meters. The equals sign matters when U0 is negative.
"""
import argparse
from collections import deque
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, signal, sparse
from scipy.sparse.linalg import spsolve
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[1]
RES, COARSE, FINE = .05, .25, .02  # Snow squares, ground search squares, squares around prints and tracks (m).
WIDE = round(COARSE / RES)
BLOCK = 500_000  # Rows of the scan read at a time.
SOLID = .3  # Opacity of a splat that counts as a surface.
NEEDLE = .03  # A ground splat's largest vertical size (1 sigma, m).
CLIMB = .35  # Ground may rise this much from one search square to the next.
SEEN = .015  # A splat this much higher counts e times as much toward the visible surface.
MOUND = 4.25  # A rise of 30 cm on less than this much ground is a thing, not the ground.
OFF = .12  # Fine ground stays this close to the search squares around it.
THIN = .08  # The same, where only a few broad splats show the ground.
GAP = .5  # Close holes in the ground up to this size.
HEADROOM = 2.2  # Lower than this is not a roof.
HIDES = .10  # Thinner snow lets the scan show through (m).
RIB = 1.  # Closing radius for a roof captured as ribs.
STAND = (.15, 2.05)  # Heights searched for standing things.
CAP = (.15, 1.7)  # Heights whose flat tops get snow. Higher tops cannot be seen from a walker's lens.
PRESS = .8  # Share of the depth a foot presses down.
STRIDE = .45  # Prints run this far to the side of the walk.
SHOE = .15  # Half a print's length.
GAUGE, TIRE = 1.5, .1  # Between the two tracks, and half of one track's width.
PACKED = .01  # Snow left in a tire track.
MARGIN = .6  # Fine squares reach this far past a print or track.
WHITE = np.array([.90, .93, .98])
SUN = np.array([.55, .62, .55]) / np.linalg.norm([.55, .62, .55])
SH_DC = .28209479
MADE = ("snow.ply", "report.json", "map.png")
FIELDS = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()


@dataclass
class Splats:
    pos: np.ndarray
    normal: np.ndarray
    wide: np.ndarray
    thin: np.ndarray
    rgb: np.ndarray
    op: np.ndarray
    rise: np.ndarray  # Height above the supporting surface, in meters.


def merge(*parts):
    return Splats(*(np.concatenate([getattr(p, k) for p in parts]) for k in Splats.__dataclass_fields__))


def smooth(a):
    a = np.clip(a, 0, 1)
    return a * a * (3 - 2 * a)


def blur(a, meters, res=RES):
    return ndimage.gaussian_filter(a, meters / res, mode="nearest")


def disc(radius):
    return np.hypot(*np.mgrid[-radius:radius + 1, -radius:radius + 1]) <= radius + .5


def close(mask, radius):
    pad = radius + 2
    return ndimage.binary_closing(np.pad(mask, pad), disc(radius))[pad:-pad, pad:-pad]


def sample(g, field, x, z):
    """Bilinear, between the middles of the 5 cm squares."""
    return ndimage.map_coordinates(field, [(z - g.z0) / g.res - .5, (x - g.x0) / g.res - .5], order=1, mode="nearest")


def upsample(field, times):
    return ndimage.zoom(field.astype(float), times, order=1, mode="nearest", grid_mode=True)


def cells(g, s, use):
    """Rows and columns of the splats in `use` that lie on the grid, and which splats those are."""
    ix, iz = np.floor((s["x"] - g.x0) / g.res), np.floor((s["z"] - g.z0) / g.res)
    k = np.flatnonzero(use & (ix >= 0) & (iz >= 0) & (ix < g.shape[1]) & (iz < g.shape[0]))
    return iz[k].astype(int), ix[k].astype(int), k


# ---- the ground, its cover and what stands on it ----

def _layers(cell, height, weight):
    """Occupied 5 cm height bins of every search square: square, mean height and weight, sorted."""
    level = np.floor(height / .05).astype(np.int64)
    span = int(level.max() - level.min()) + 1
    code = cell * span + level - level.min()
    order = np.argsort(code)
    keys = code[order]
    first = np.r_[0, np.flatnonzero(np.diff(keys)) + 1]
    mass = np.add.reduceat(weight[order], first)
    mean = np.add.reduceat((height * weight)[order], first) / mass
    dense = mass > 3
    return keys[first[dense]] // span, mean[dense], mass[dense]


def _spread(shape, layers, walk, eye):
    """Ground height per search square, from the walk outward. NaN where no layer connects."""
    square, height, mass = layers
    first = np.searchsorted(square, np.arange(shape[0] * shape[1] + 1))
    out = np.full(shape[0] * shape[1], np.nan)
    for c, lens in zip(walk, eye):
        h, m = height[first[c]:first[c + 1]], mass[first[c]:first[c + 1]]
        below = h < lens - .5
        good = h[below & (m > .15 * m[below].max(initial=0))]
        if np.isnan(out[c]) and len(good):
            out[c] = good[-1]
    if np.isnan(out).all():
        raise ValueError("No ground under the walk. Check that the walk and src/scene.json belong to this scan.")

    def lowest(h, m, level):  # The lowest solid layer in reach, or the search would climb into shrubs.
        near = np.abs(h - level) <= CLIMB + 1e-6
        return h[near & (m > .15 * m[near].max())][0] if near.any() else None

    return _grow(out, shape, layers, lowest)


def _grow(out, shape, layers, choose):
    """Go on from the squares already known, nearest first. choose takes a square's layers and the level beside it."""
    square, height, mass = layers
    n, nx = shape[0] * shape[1], shape[1]
    first = np.searchsorted(square, np.arange(n + 1))
    out = out.ravel().copy()
    queue = deque(np.flatnonzero(~np.isnan(out)))
    while queue:
        c = queue.popleft()
        x = c % nx
        for j in (c - nx, c + nx, c - 1 if x else -1, c + 1 if x + 1 < nx else -1):
            if 0 <= j < n and np.isnan(out[j]) and first[j] < first[j + 1]:
                h = choose(height[first[j]:first[j + 1]], mass[first[j]:first[j + 1]], out[c])
                if h is not None:
                    out[j] = h
                    queue.append(j)
    return out.reshape(shape)


def _nearest(field, known):
    return field[tuple(ndimage.distance_transform_edt(~known, return_distances=False, return_indices=True))]


def _fill(h, known, gap):
    """Stretch a skin over each gap from its rim. It is exact on a plane, however thin the capture is at the rim."""
    unknown = np.flatnonzero(gap)
    if not len(unknown):
        return h
    order = np.full(h.size, -1)
    order[unknown] = np.arange(len(unknown))
    flat, inside = h.ravel().copy(), (known | gap).ravel()
    diagonal, right = np.full(len(unknown), 1e-6), 1e-6 * flat[unknown]
    links = []
    for step in (1, -1, h.shape[1], -h.shape[1]):  # The grid's margin never holds ground, so no link wraps around.
        j = unknown + step
        use = inside[j]
        diagonal += use
        to = order[j]
        fixed = use & (to < 0)
        right[fixed] += flat[j[fixed]]
        links.append((np.flatnonzero(use & (to >= 0)), to[use & (to >= 0)]))
    row, col = (np.concatenate(a) for a in zip(*links))
    n = len(unknown)
    matrix = sparse.diags(diagonal).tocsr() - sparse.csr_matrix((np.ones(len(row)), (row, col)), (n, n))
    flat[unknown] = spsolve(matrix.tocsc(), right)
    return flat.reshape(h.shape)


def _settle(h):
    """Snow evens out bumps of a centimeter or two (paint, coarse capture) and keeps steps such as a curb."""
    h = ndimage.median_filter(h, 7, mode="nearest")  # Splats of one flat road lie centimeters apart in height.
    for _ in range(2):
        mean = blur(h, .3)
        var = np.maximum(blur(h * h, .3) - mean * mean, 0)
        a = var / (var + .013 ** 2)
        h = blur(a, .3) * h + blur((1 - a) * mean, .3)
    return h


def _sheet_planes(peak, x, z, rough, possible):
    """Fit the visible layer in a one-meter radius and evaluate it at each search square."""
    plane = np.zeros((*rough.shape, 3))
    core = np.zeros_like(possible)
    for i, j in zip(*np.nonzero(possible)):
        window = np.s_[max(0, i - 4):i + 5, max(0, j - 4):j + 5]
        ok = np.isfinite(peak[window])
        h = peak[window][ok]
        if len(h) < 10:
            continue
        dx = x[window][ok] - (j + .5) * COARSE
        dz = z[window][ok] - (i + .5) * COARSE
        X = np.column_stack([dx, dz, np.ones(len(h))])
        # Start at the median to resist isolated high returns. Tighten around
        # the tilt, requiring at least ten columns and half the votes to agree.
        fit = np.array([0., 0., np.median(h)])
        for width in (THIN, .04, .035):
            agree = np.abs(h - X @ fit) < width
            if agree.sum() < max(10, .5 * len(h)):
                break
            fit, _, rank, _ = np.linalg.lstsq(X[agree], h[agree], rcond=None)
            if rank < 3:
                break
        else:
            # Reject steep flights even if several tread edges happen to line up.
            if fit[2] > rough[i, j] + OFF and np.linalg.norm(fit[:2]) <= .3:
                plane[i, j] = fit
                core[i, j] = True
    if not core.any():
        return None
    distance, index = ndimage.distance_transform_edt(~core, return_indices=True)
    dz, dx = (np.indices(rough.shape) - index) * COARSE
    a, b, c = plane[tuple(index)].transpose(2, 0, 1)
    return a * dx + b * dz + c, distance * COARSE


def _join_sheet(g, dense, sheet, use):
    """Keep patches that meet the original ground. Limit their height by that ground's local grade."""
    if not use.any():
        return None
    centers = np.s_[WIDE // 2::WIDE, WIDE // 2::WIDE]
    level = g.h[centers]
    good = g.have[centers] & ~use
    # Look across up to three search squares of broken capture at the rim.
    # A flat object hanging above the road has no such points of contact.
    rim = ndimage.binary_dilation(use, iterations=3) & good
    meet = rim & (np.abs(sheet - level) < THIN)
    label, n = ndimage.label(use, np.ones((3, 3)))
    keep = np.bincount(_nearest(label, use)[meet], minlength=n + 1) >= 3
    solid = good & dense
    good &= ~ndimage.binary_dilation(use)
    use &= keep[label]
    if not use.any():
        return None

    # Fit within two meters, preferring solid ground. With too little surrounding
    # ground (e.g. inside a wide depression) rely on the rim-connected sheet alone.
    reference = sheet.copy()
    for i, j in zip(*np.nonzero(use)):
        window = np.s_[max(0, i - 8):i + 9, max(0, j - 8):j + 9]
        mask = solid[window] if solid[window].sum() >= 12 else good[window]
        dz, dx = np.nonzero(mask)
        if len(dx) < 12:
            continue
        X = np.column_stack([dz - min(i, 8), dx - min(j, 8), np.ones(len(dx))])
        y = level[window][mask]
        ok = np.ones(len(y), bool)
        for _ in range(4):
            fit, _, rank, _ = np.linalg.lstsq(X[ok], y[ok], rcond=None)
            if rank < 3:
                break
            error = np.abs(y - X @ fit)
            ok = error < max(.02, 2 * np.median(error))
        else:
            reference[i, j] = min(fit[2], sheet[i, j] + .025)

    # A one-sided fit can extrapolate badly. Reject disagreement and taper
    # corrections to zero within 4 cm of the surrounding grade. Allow at most
    # one thin sigma above the sheet and one visibility length above the grade.
    reference = ndimage.median_filter(_nearest(reference, use), 5)
    use &= np.abs(sheet - reference) < THIN
    predicted = upsample(reference, WIDE)
    target = np.minimum(upsample(sheet, WIDE) + NEEDLE, predicted + SEEN)
    blend = smooth((predicted - g.h - .04) / .025)
    lift = blend * np.maximum(target - g.h, 0)
    return np.where(use.repeat(WIDE, 0).repeat(WIDE, 1) & g.known, lift, 0)


def _sparse_surface(s, g, rough, dense):
    """Find a thin upper surface over diffuse, buried returns missed by the solid-layer search."""
    # Look independently of the fine height window. In a sparse capture the opaque splats that
    # connect the search can lie an entire step below a much thinner, less opaque sheet.
    iz, ix, k = cells(g, s, (s["op"] > SOLID / 2) & (s["vert"] < NEEDLE) & (s["up"] > .9))
    at = iz // WIDE * rough.shape[1] + ix // WIDE
    h = s["h"][k]
    delta = h - rough.ravel()[at]
    near = (delta > -OFF) & (delta < CLIMB)
    count = np.bincount(at[near & (s["op"][k] > SOLID)], minlength=rough.size).reshape(rough.shape)
    sparse = ((ndimage.uniform_filter(dense.astype(float), 7) < .1)
              & (ndimage.uniform_filter(count.astype(float), 5) < 2.5))
    # One vote per column at the splat's actual coordinates. Fit inside the
    # visible footprint (1.5 sigma), away from the faint two-sigma tails.
    use = near & ~dense.ravel()[at]
    peak = np.full(rough.shape, -np.inf)
    y = h + 1.5 * s["vert"][k]
    np.maximum.at(peak.ravel(), at[use], y[use])
    pick = use & (y == peak.ravel()[at])
    x, z = np.zeros_like(rough), np.zeros_like(rough)
    x.ravel()[at[pick]] = s["x"][k[pick]] - g.x0
    z.ravel()[at[pick]] = s["z"][k[pick]] - g.z0

    iz, ix, k = cells(g, s, (s["op"] > SOLID) & (s["mid"] > RES) & (s["vert"] >= NEEDLE))
    at = iz // WIDE * rough.shape[1] + ix // WIDE
    mass = np.bincount(at, minlength=rough.size).reshape(rough.shape)
    possible = sparse & (ndimage.uniform_filter(mass.astype(float), 3) > 1)
    possible &= ndimage.maximum_filter(peak, 5) > rough + OFF
    fitted = _sheet_planes(peak, x, z, rough, possible)
    if fitted is None:
        return None
    sheet, distance = fitted
    # Check for buried splats against the plane in their own column. Extend
    # at most one fitting radius, with four agreeing columns in the local 5x5.
    below = sheet.ravel()[at] - s["h"][k]
    buried = at[(below > OFF) & (below < CLIMB + RES)]
    mass = np.bincount(buried, minlength=rough.size).reshape(rough.shape)
    cloud = ndimage.uniform_filter(mass.astype(float), 3)
    support = ndimage.uniform_filter((np.abs(peak - sheet) < .04).astype(float), 5)
    use = (distance <= 1) & (cloud > .5) & (support > .15) & (sheet < rough + CLIMB + RES)
    return _join_sheet(g, dense, sheet, use)


def ground(s, route, reach):
    """Ground height on 5 cm squares, up to `reach` meters from the walk (rows of x, lens height, z)."""
    lo = np.floor(route[:, [0, 2]].min(0) - reach - 1)
    nx, nz = (np.ceil(route[:, [0, 2]].max(0) + reach + 1) - lo).astype(int) * round(1 / RES)
    g = SimpleNamespace(x0=lo[0], z0=lo[1], res=RES, shape=(nz, nx), reach=reach)
    path = np.ones(g.shape, bool)
    along = np.arange(0, len(route) - 1 + 1e-9, .1)
    px, pz = (np.interp(along, np.arange(len(route)), route[:, k]) for k in (0, 2))
    path[((pz - g.z0) / RES).astype(int), ((px - g.x0) / RES).astype(int)] = False
    g.dist = ndimage.distance_transform_edt(path) * RES

    iz, ix, k = cells(g, s, s["op"] > SOLID)
    wide = (nz // WIDE, nx // WIDE)
    walk = [((route[:, a] - o) / COARSE).astype(int) for a, o in ((2, g.z0), (0, g.x0))]
    if not len(k):
        raise ValueError("No ground under the walk: the scan has no solid splats there.")
    at, height, op = iz // WIDE * wide[1] + ix // WIDE, s["h"][k].astype(float), s["op"][k]
    found = _spread(wide, _layers(at, height, op), walk[0] * wide[1] + walk[1], route[:, 1])
    dense = np.isfinite(found)
    # Where the capture is thin, a few broad splats make the road. There each counts by the area it covers, and has
    # to lie close to the ground beside it, because broad splats also float.
    broad = _layers(at, height, op * np.clip((s["mid"][k] / .02) ** 2, 1, 6))
    level = lambda h, m, beside: h[np.abs(h - beside).argmin()] if np.abs(h - beside).min() < THIN else None
    found = _grow(found, wide, broad, level)
    rough = _nearest(found, ~np.isnan(found))
    # Where shrubs hide the ground, the search still climbs onto them. Ramps, stairs and wide terraces survive this.
    mound = rough > ndimage.grey_opening(rough, round(MOUND / COARSE), mode="nearest") + .3
    g.search = ~np.isnan(found) & ~mound
    rough = _nearest(found, g.search)
    low, high = ndimage.minimum_filter(rough, 3), ndimage.maximum_filter(rough, 3)
    # The coarse search can climb onto an object and reject the whole cell, including real
    # ground visible at its foot. Let thin splats near the surrounding floor vote there too.
    enclosed = ndimage.binary_fill_holes(g.search) & (ndimage.distance_transform_edt(~g.search) <= 3)
    near = (ndimage.binary_dilation(g.search, disc(2)) & ~mound) | enclosed
    jz, jx, h = iz // WIDE, ix // WIDE, s["h"][k]
    use = near[jz, jx] & (h > low[jz, jx] - OFF) & (h < high[jz, jx] + OFF) & (s["vert"][k] < NEEDLE)
    iz, ix, k, h = iz[use], ix[use], k[use], h[use].astype(float)

    # Splat middles miss much of a smooth surface, so each one votes over its whole footprint.
    size = np.rint(np.minimum(1.5 * s["mid"][k], .4) / RES).astype(int)
    lum = s["rgb"][k] @ [.299, .587, .114]
    # Captures hold many splats buried under the surface that is seen, so a plain mean lies centimeters too low.
    seen = np.exp(np.clip((h - upsample(rough, WIDE)[iz, ix]) / SEEN, -12, 12))
    total = np.zeros((4, *g.shape))
    for r in np.unique(size):
        a = size == r
        weight = s["op"][k][a]
        fine = weight / (1 + r) ** 2 * seen[a]  # A broad splat fills holes but does not overrule small ones.
        at = iz[a] * nx + ix[a]
        for i, w in enumerate((weight, fine, fine * h[a], fine * lum[a])):
            total[i] += signal.oaconvolve(np.bincount(at, w, nz * nx).reshape(g.shape), disc(r).astype(float),
                                          mode="same")
    inside = g.dist <= reach
    g.have = (total[0] > .5) & inside
    if not g.have.any():
        raise ValueError("No ground under the walk: nothing flat enough was found.")
    share = np.maximum(total[1], 1e-9)
    height = total[2] / share
    height = _nearest(np.where(g.have, height, 0), g.have)
    g.lum = np.where(g.have, total[3] / share, 0)
    g.filled = close(g.have, round(GAP / 2 / RES)) & ~g.have & inside
    g.known = g.have | g.filled
    height = _fill(height, g.have, g.filled)
    g.raw = height
    g.h = _settle(_nearest(height, g.known))
    lift = _sparse_surface(s, g, rough, dense | mound)
    if lift is not None:
        g.h += lift
        raised = lift > 0
        g.raw[raised] = np.maximum(g.raw[raised], g.h[raised])
    return g


def cover(s, g):
    """Where something hangs overhead: as captured, with a roof's ribs joined, and eased over about 2 m."""
    iz, ix, k = cells(g, s, s["op"] > SOLID)
    height = s["h"][k] - g.h[iz, ix]
    k_high = height > HEADROOM
    wide = (g.shape[0] // WIDE, g.shape[1] // WIDE)
    at = iz[k_high] // WIDE * wide[1] + ix[k_high] // WIDE
    raw = np.bincount(at, s["op"][k][k_high], wide[0] * wide[1]).reshape(wide) > 3
    repeat = lambda a: a.repeat(WIDE, 0).repeat(WIDE, 1)
    # Only standing things solid near head height divide a roof. Cars and
    # railings still block the floor, but cannot turn a deck into a room.
    high = (height > 1.75) & (height < 2.15)
    mass = np.bincount(iz[high] * g.shape[1] + ix[high], s["op"][k][high], g.h.size).reshape(g.shape)
    blocked = standing(s, g)
    tall = blocked & (blur(mass, RES) > .6)
    wall = (tall & (g.dist <= g.reach)).reshape(wide[0], WIDE, wide[1], WIDE).any((1, 3))
    # A vertical facade also has hits overhead. Never use it as a roof rib
    # to bridge an actual strip of open sky between the roof and the wall.
    closed = raw | close(raw & ~wall, round(RIB / COARSE))
    labels, regions = roof_regions(g, closed, wall)
    open_patches(g, labels, regions, wall, closed)
    region = repeat(labels)
    outdoors = np.array([True] + [r["answer"] == "outdoors" for r in regions])
    outside = outdoors[region]
    if blocked.any():
        outside[blocked] = _nearest(outside, ~blocked)[blocked]
    # Keep the shelter taper off missing ground, which has its own fade.
    outside = _nearest(outside, g.known)
    return SimpleNamespace(raw=repeat(raw), closed=repeat(closed), blocked=blocked, outside=outside, override=None,
                           region=region, regions=regions,
                           soft=upsample(blur(closed.astype(float), .8, COARSE), WIDE))


def standing(s, g):
    """Squares held by something solid at two heights at least 20 cm apart. Grass is dense at one, if any."""
    iz, ix, k = cells(g, s, s["op"] > SOLID)
    band = np.floor((s["h"][k] - g.h[iz, ix] - STAND[0]) / .1)
    use = (band >= 0) & (band < round((STAND[1] - STAND[0]) / .1))
    iz, ix, k, band = iz[use], ix[use], k[use], band[use].astype(int)
    first, last = np.full(g.shape, 99), np.full(g.shape, -99)
    for b in np.unique(band):
        a = band == b
        mass = np.bincount(iz[a] * g.shape[1] + ix[a], s["op"][k][a], g.shape[0] * g.shape[1]).reshape(g.shape)
        dense = blur(mass, RES) > .6
        first[dense & (first == 99)] = b
        last[dense] = b
    return close(last - first >= 2, 3)


def roof_regions(g, roof, wall):
    """Count the 25 cm sides facing sky and wall separately for each connected roof."""
    ground = g.known.reshape(roof.shape[0], WIDE, roof.shape[1], WIDE).any((1, 3))
    under = roof & ~wall & close(ground, round(GAP / COARSE))
    label, count = ndimage.label(under)
    # A splat's footprint may stick out past the last observed ground square.
    # Require actual ground across an opening. A cut through a roof has no vote.
    sky = ground & g.search & ~roof & ~wall
    sides = ndimage.generate_binary_structure(2, 1).astype(int)
    sides[1, 1] = 0

    def lengths(neighbor):
        edges = ndimage.convolve(neighbor.astype(int), sides, mode="constant")
        return np.bincount(label.ravel(), (edges * ground).ravel(), minlength=count + 1)[1:] * COARSE

    regions = []
    for opened, walled in zip(lengths(sky), lengths(wall)):
        known = opened + walled
        answer = "unsure"
        if known >= 3:
            if opened >= .6 * known:
                answer = "outdoors"
            elif walled >= .6 * known:
                answer = "indoors"
        regions.append(dict(answer=answer, openM=float(opened), wallM=float(walled),
                            score=round(float(opened / known), 4) if known else None))

    # Give the unoccupied part of a wall square to the adjoining roof. A
    # facade with nothing above the street does not form a roof by itself.
    if count and wall.any():
        rim = roof & wall & ndimage.binary_dilation(under)
        label[rim] = _nearest(label, under)[rim]
    return label, regions


def open_patches(g, label, regions, wall, roof):
    """Add unsure regions for apparent sky cut off from the outdoors."""
    dry = np.array([False] + [r["answer"] != "outdoors" for r in regions])[label]
    if not dry.any():
        return
    shape = (label.shape[0], WIDE, label.shape[1], WIDE)
    ground = g.known.reshape(shape).any((1, 3))
    # Follow open ground and accepted decks. Neither low obstacles nor gaps
    # between splat footprints divide a street. Walls and dry roofs do.
    barrier = wall | dry
    paths = close(ground, round(GAP / COARSE)) & ~barrier
    patches, count = ndimage.label(paths)
    sky = paths & ground & g.search & ~roof
    if not sky.any():
        return
    sizes = np.bincount(patches[sky], minlength=count + 1)
    # The capture can end before --range. Use actual hits for its limits,
    # never the fringe of a ground splat sticking out through a wall.
    limit = (g.dist > g.reach - RES).reshape(shape).any((1, 3))
    z, x = np.nonzero((ground & g.search) | wall | roof)
    limit[[z.min(), z.max()], :] = True
    limit[:, [x.min(), x.max()]] = True
    exits = np.zeros(count + 1, bool)
    exits[patches[sky & limit]] = True
    # Trace the outside rim of an open capture, including irregular cuts.
    # An internal hole in the floor is not part of that rim.
    if exits.any():
        exterior = ~ndimage.binary_fill_holes(ground | barrier)
        exits[patches[ndimage.binary_dilation(exterior)]] = True
    # The main open area can end short of the limit, for instance beside
    # an outdoor deck. Never promote a walled courtyard or the largest
    # ceiling gap where the only known neighbors are indoor or unsure.
    main = sizes.argmax()
    connected = patches == main
    if exits.any() or (connected & (label > 0)).any():
        if not ndimage.binary_fill_holes(barrier)[connected].any():
            exits[main] = True
    # A wall alone is not evidence of an interior.
    beside = np.zeros_like(exits)
    beside[patches[ndimage.binary_dilation(dry)]] = True
    enclosed = (sizes > 0) & beside & ~exits
    if not enclosed.any():
        return
    # Assign the floor slivers at the foot of a wall to their side too.
    ids = np.zeros_like(sizes, dtype=label.dtype)
    for k in np.flatnonzero(enclosed):
        regions.append(dict(answer="unsure", openPatch=True, score=None))
        ids[k] = len(regions)
    open_ground = paths & (sizes[patches] > 0)
    opening = open_ground & (label == 0)
    label[opening] = ids[patches[opening]]
    fringe = ground & ~open_ground & (label == 0)
    nearest = _nearest(label, open_ground | dry)
    label[fringe] = nearest[fringe]


# ---- the snow surface ----

def print_line(steps):
    """Prints beside the walk, half a step along: middle x and z, and heading."""
    steps = np.asarray(steps, float)
    if len(steps) < 4:
        return np.zeros((0, 4))
    middle = (steps[1:] + steps[:-1]) / 2
    out = []
    for i in range(len(middle)):
        d = middle[min(i + 1, len(middle) - 1)] - middle[max(i - 1, 0)]
        if np.hypot(*d) < .3:
            continue  # Shuffling on the spot has no heading.
        d /= np.hypot(*d)
        side = np.array([-d[1], d[0]])
        p = middle[i] + side * (STRIDE + .1 * (-1) ** i)
        if not out or np.hypot(*(p - out[-1][:2])) > .35:
            out.append([*p, *d])
    return np.array(out).reshape(-1, 4)


def _shoe(a, b):
    """Meters inside the outline of a shoe pointing along a. Negative outside."""
    width = np.interp(a, [-.15, -.10, -.03, .05, .10, .15], [.034, .040, .035, .052, .051, .036])
    return np.minimum(width * np.sqrt(np.clip(1 - (np.abs(a) / .155) ** 4, 0, 1)) - np.abs(b), SHOE - np.abs(a))


def _stamp(x, z, prints, tires):
    """How far each point is pressed by a foot (0 to 1), its raised rim, and how far it is packed by a tire."""
    foot, rim, tire, tread = (np.zeros((len(z), len(x))) for _ in range(4))
    for px, pz, dx, dz in prints:
        i, j = (slice(*np.searchsorted(v, [c - .3, c + .3])) for v, c in ((z, pz), (x, px)))
        X, Z = np.meshgrid(x[j] - px, z[i] - pz)
        inside = _shoe(X * dx + Z * dz, Z * dx - X * dz)
        foot[i, j] = np.maximum(foot[i, j], smooth((inside + .005) / .03))
        rim[i, j] = np.maximum(rim[i, j], np.exp(-((inside + .022) / .012) ** 2))
    X, Z = np.meshgrid(x, z, copy=False)
    for (ax, az), (bx, bz) in tires:
        length = np.hypot(bx - ax, bz - az)
        dx, dz = (bx - ax) / length, (bz - az) / length
        along, across = (X - ax) * dx + (Z - az) * dz, (Z - az) * dx - (X - ax) * dz
        off = np.abs(np.abs(across) - GAUGE / 2)
        # A rounded rut and a small lip of displaced snow. Break up the edges along each
        # wheel without random changes between builds or when a segment is extended.
        edge = .013 * np.sin(19 * along + 7 * across) + .008 * np.sin(43 * along - 13 * across)
        end = smooth(along / .3) * smooth((length - along) / .3)
        p = smooth((TIRE + .04 + edge - off) / .12) * end
        rim = np.maximum(rim, .65 * np.exp(-((off - edge - TIRE - .045) / .035) ** 2) * end)
        tread = np.where(p > tire, smooth(np.sin((along + off) * 2 * np.pi / .16) * 1.5), tread)
        tire = np.maximum(tire, p)
    return foot, rim * (1 - foot), tire, tread


def areas(g, scene, full, dry):
    """Apply room rectangles last. Dry wins in overlaps."""
    if not (full or dry):
        return None
    z, x = np.ogrid[:g.shape[0], :g.shape[1]]
    u, v = scene.to_uv(g.x0 + (x + .5) * RES, g.z0 + (z + .5) * RES)
    mask = np.full(g.shape, -1, dtype=np.int8)
    for value, boxes in ((1, full), (0, dry)):
        for (u0, v0), (u1, v1) in boxes:
            inside = (u >= u0) & (u < u1) & (v >= v0) & (v < v1)
            if not (inside & g.known).any():
                flag = "full" if value else "dry"
                print(f"warning: --{flag}={u0:g},{v0:g}:{u1:g},{v1:g} touches no ground. "
                      "Check U,V on map.png.", file=sys.stderr)
            mask[inside] = value
    return mask


def exposure(c, under):
    if under is None or under == 0:
        share = c.outside if under is None else ~c.closed
        if c.override is not None:
            share = np.where(c.override < 0, share, c.override == 1)
        return edge_weight(share)
    share = 1 - (1 - under) * c.soft
    if c.override is not None:
        share += (1 - share) * edge_weight(c.override == 1)
        share *= edge_weight(c.override != 0)
    return share


def edge_weight(mask):
    """Round grid steps and ease the last 70 cm on the snowy side. Never spill onto the dry side."""
    if mask.all() or not mask.any():
        return mask
    distance = ndimage.distance_transform_edt(mask) - ndimage.distance_transform_edt(~mask)
    line = blur(distance * RES, .12)
    # A thin dry strip can disappear in the blur. Bound the ramp by the actual
    # distance as well, so the last snowy sample is always near zero.
    return smooth(np.minimum(line, distance * RES) / .7)


def edge_opacity(share, under):
    # The last few millimeters would still be opaque. Fade them before the
    # cutoff, preserving the requested opacity of uniformly thin shelter.
    return smooth(share / min(.4, under or 1))


def _banks(g):
    # The gap fill already joins the two banks, but its rim can itself be a bad
    # measurement. Take the median over 70 cm on a half-resolution grid to
    # reject clusters of bad votes without losing a sloping road.
    h = g.h.reshape(g.shape[0] // 2, 2, g.shape[1] // 2, 2).mean((1, 3))
    return ndimage.median_filter(h, 7, mode="nearest")


def _broken_curb(g, h):
    """Look for returns above BOTH banks at a sudden step. A ramp or clean riser alone is insufficient."""
    high = ndimage.maximum_filter(h, 7)
    relief = high - ndimage.minimum_filter(h, 7)
    upper = upsample(high, 2)
    jump = np.maximum(ndimage.maximum_filter(g.h, 3) - g.h, g.h - ndimage.minimum_filter(g.h, 3))
    broken = (g.have & (g.raw > upper + .025) & (jump > .07)
              & (relief.repeat(2, 0).repeat(2, 1) > .08))
    # Keep the anomalous height within 25 cm so a real object's own top cannot
    # be the evidence for discarding its cap.
    return upper, ndimage.minimum_filter(np.where(broken, g.raw, np.inf), 11)


def drift_ground(g, h=None):
    """Only drift uphill from the measured floor. The median guides the drift, never replaces a narrow top."""
    if h is None:
        h = _banks(g)
    bank = np.maximum(h, blur(h, .21, 2 * RES))
    drift = upsample(blur(bank, .13, 2 * RES), 2)
    return np.clip(drift, g.h, g.h + .02)


def surface(g, c, blocked, *, depth=.10, under=None, steps=None, tires=(), vary=.12, seed=1):
    """Snow depth on the 5 cm squares, and the same surface with prints and tracks on 2 cm squares around them."""
    rng = np.random.default_rng(seed)
    noise = [blur(rng.standard_normal(g.shape), m) for m in (.6, .15)]
    wave = sum(np.clip(n / n.std(), -2, 2) * w for n, w in zip(noise, (1, .3)))
    share = exposure(c, under)
    d = depth * (1 + vary * wave) * share
    if under is None:
        # Keep the last open square above the 4 mm cutoff. Opacity still
        # tapers to the door. Range and missing-ground fades apply as usual.
        sky = c.outside & ~c.closed & ~blocked
        if c.override is not None:
            sky &= c.override < 0
        d[sky] = np.maximum(d[sky], .005)
    bank = np.exp(-(ndimage.distance_transform_edt(~blocked) * RES / .2) ** 2) if blocked.any() else 0
    fade = smooth((g.reach - g.dist) / (.2 * g.reach))
    # Snow with bare ground beside it runs out over 15 cm. Against a standing thing it stays deep.
    margin = ndimage.distance_transform_edt(g.known | blocked) * RES
    edge = smooth(margin / .15)
    # Feather only the outside edge. Do not widen enclosed gaps into patches of thin snow.
    outer = ndimage.distance_transform_edt(ndimage.binary_fill_holes(g.known | blocked)) * RES
    feather = smooth(outer / (.15 + .65 * smooth((g.dist - 2) / 6))) * edge_opacity(share, under)
    d = np.clip(d * (1 + .25 * bank) * fade * edge, 0, 1.5 * depth)
    keep = g.known & ~blocked & (d > .004)  # Thinner than this is white paint. With --under 0 a roof keeps snow out.
    prints = print_line(steps) if steps is not None else np.zeros((0, 4))
    at = np.floor((prints[:, :2] - [g.x0, g.z0]) / RES).astype(int)
    at = at[((at >= 0) & (at < g.shape[::-1])).all(1)]
    h = _banks(g)
    # At most a fifth of the local snow (2 cm on a 10 cm sheet). The drift grows from g.h too.
    support = np.minimum(drift_ground(g, h), g.h + .2 * d)
    upper, fragments = _broken_curb(g, h)
    # Absorb isolated high returns in the thickness, leaving at least half the snow over them.
    d = np.where(np.isfinite(fragments), np.clip(upper + d - support, .5 * d, d), d)
    sf = SimpleNamespace(ground=support, depth=d, keep=keep, fade=fade, feather=feather, fragments=fragments,
                         prints=prints, zone=np.zeros(g.shape, bool), fine=None,
                         pressed=int(keep[at[:, 1], at[:, 0]].sum()))  # Prints on bare ground leave no mark.

    seeds = [prints[:, :2] + prints[:, 2:] * a for a in (-SHOE / 2, SHOE / 2)]
    for a, b in np.asarray(tires, float).reshape(-1, 2, 2):
        t = np.linspace(0, 1, int(np.hypot(*(b - a)) / FINE) + 2)[:, None]
        side = np.array([a[1] - b[1], b[0] - a[0]]) / np.hypot(*(b - a)) * GAUGE / 2
        seeds += [a + (b - a) * t + side, a + (b - a) * t - side]
    seeds = np.concatenate(seeds)
    at = np.floor((seeds - [g.x0, g.z0]) / RES).astype(int)
    at = at[((at >= 0) & (at < g.shape[::-1])).all(1)]
    if not len(at):
        return sf
    mark = np.ones(g.shape, bool)
    mark[at[:, 1], at[:, 0]] = False
    sf.zone = ndimage.distance_transform_edt(mark) * RES < MARGIN + TIRE

    rows, cols = (np.flatnonzero(sf.zone.any(a)) for a in (1, 0))
    f = SimpleNamespace(x0=g.x0 + cols[0] * RES, z0=g.z0 + rows[0] * RES)
    x = f.x0 + (np.arange(round((cols[-1] + 1 - cols[0]) * RES / FINE)) + .5) * FINE
    z = f.z0 + (np.arange(round((rows[-1] + 1 - rows[0]) * RES / FINE)) + .5) * FINE
    X, Z = np.meshgrid(x, z)
    # Interpolate thickness, never a riser. Each fine sample belongs to one measured square.
    owner = ((Z - g.z0) / RES).astype(int), ((X - g.x0) / RES).astype(int)
    f.ground = sf.ground[owner]
    f.flat = sample(g, d, X, Z)  # The depth before anything was pressed in.
    foot, rim, f.tire, tread = _stamp(x, z, prints, tires)
    thick = f.flat * (1 - PRESS * foot + .12 * rim)
    packed = np.minimum(f.flat, PACKED + .015 * tread)
    thick = np.minimum(thick, thick + (packed - thick) * f.tire)
    f.top = f.ground + np.clip(thick, 0, 1.5 * depth)
    # The mask is the 5 cm one, so no square is filled twice or missed where the two grids meet.
    f.keep = (keep & sf.zone)[owner]
    sf.fine = f
    return sf


# ---- light and splats ----

def daylight(g):
    """Brightness of the ground around each square, 1 in the open. The darker 40% is used: paint is not sunlight."""
    k = 4
    bins = 32
    shape = (g.shape[0] // k, g.shape[1] // k)
    iz, ix = np.nonzero(g.have)
    level = np.clip((g.lum[g.have] * bins).astype(int), 0, bins - 1)
    votes = np.bincount((iz // k * shape[1] + ix // k) * bins + level, minlength=shape[0] * shape[1] * bins)
    votes = votes.reshape(*shape, bins).astype(float)
    centers = (np.arange(bins) + .5) / bins

    def darker(histogram, radius):
        sigma = radius / (RES * k)
        local = ndimage.gaussian_filter(histogram, (sigma, sigma, 0), mode="nearest")
        want = .4 * local.sum(2, keepdims=True)
        used = np.diff(np.minimum(np.cumsum(local, 2), want), axis=2, prepend=0)
        mean = (used * centers).sum(2) / np.maximum(want[..., 0], 1e-9)
        return mean, want[..., 0]

    mean, mass = darker(votes, .55)
    mean = _nearest(mean, mass > 1e-3)
    # A half-meter blur averages away narrow shadows. At a shorter scale a stripe can fill the
    # whole window, so discard bright votes against the wider estimate before taking detail.
    clean = votes * (centers < 1.55 * mean[..., None])
    fine, support = darker(clean, .24)
    confidence = smooth(support / 4)
    base = blur(fine * confidence, .65, RES * k) / np.maximum(blur(confidence, .65, RES * k), 1e-9)
    wide = upsample(mean, k)
    white = np.percentile(wide[g.have], 70)
    relative = wide / white
    local = np.clip((fine - base) / white, -.10, .10) * confidence
    # Add a little reflected light in shade and preserve broader contrast across the deck.
    nearby = blur(relative[::k, ::k], 2., RES * k)
    bounce = upsample(nearby, k)
    detail = np.clip(relative - bounce, -.12, .12)
    shade = .16 + .84 * relative + .08 * np.clip(bounce - relative, 0, .6)
    return np.clip(shade + .55 * detail + 1.35 * upsample(local, k) * smooth((1 - relative) / .35), .16, 1.08)


def _normals(top, res, soften):
    dz, dx = np.gradient(ndimage.gaussian_filter(top, soften, mode="nearest"), res)
    # At a cliff the centers must follow the treads. Limit tilt to keep at least
    # a third of each splat's width projected onto the ground at the lip.
    n = np.stack([-dx, np.maximum(1., np.hypot(dx, dz) / 2.8), -dz], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def _slope(normal):
    return .62 + .5 * np.clip(normal @ SUN, 0, 1)


def _hollow(top, res, gain, most):
    return 1 - np.clip((blur(top, .1 if res == FINE else .2, res) - top) * gain, 0, most)


def _sides(g, grid, res, keep, top, tone, op, zone=None):
    """Close exposed faces between treads. A tilted top alone cannot span a discontinuity."""
    for axis in (0, 1):
        a, b = (slice(None, -1), slice(None)), (slice(1, None), slice(None))
        if axis:
            a, b = a[::-1], b[::-1]
        jump = top[b] - top[a]
        # The two tops already reach about two thin sigmas each into the gap.
        # Leave a little overlap for jitter and tilt (6 mm coarse, 4 mm fine).
        face = keep[a] & keep[b] & (np.abs(jump) > (.013 if res == FINE else .020))
        if zone is not None:
            # The coarse grid owns the join. Inside the fine grid use the actual pressed heights.
            face &= ~(zone[a] & zone[b])
            # On a continuous ramp the tangent splats already meet. Check that the grade
            # carries on for two squares in both directions before omitting a face.
            face &= ((ndimage.minimum_filter1d(jump, 5, axis) <= .4 * jump)
                     & (ndimage.maximum_filter1d(jump, 5, axis) >= .4 * jump))
        iz, ix = np.nonzero(face)
        if not len(ix):
            continue
        left = iz, ix
        right = iz + 1 - axis, ix + axis
        step = jump[left]
        sign = np.sign(step)
        low = np.minimum(top[left], top[right])
        # Place centers just inside the lower square. A fine edge can miss the measured
        # boundary by 1 cm, so clamp to the same support as the lower square's center.
        coords = []
        owners = []
        for offset, origin, i, across in ((grid.x0, g.x0, ix, axis), (grid.z0, g.z0, iz, 1 - axis)):
            middle = offset + (i + .5 + .5 * across) * res
            center = offset + (i + .5 + (step < 0) * across) * res
            owner = ((center - origin) / RES).astype(int)
            edge = origin + owner * RES
            coords.append(np.clip(middle - .0001 * sign * across, edge + .0001, edge + RES - .0001))
            owners.append(owner)
        base = g.h[owners[1], owners[0]]
        normal = np.column_stack([-axis * sign * np.sqrt(8), np.ones(len(ix)), -(1 - axis) * sign * np.sqrt(8)]) / 3
        wide, thin = (.017, .010) if res == FINE else (.033, .013)
        # The growth table ends at 600 mm. On exceptionally high walls stop there
        # and extend only the last splat, without piling coincident centers at the limit.
        span = np.minimum(np.abs(step), np.maximum(.6 - (low - base), 0))
        # Like the tops, space rows about 1.5 widths apart. Closer rows pile up as
        # growth compresses the face. Reduce opacity where a short row overlaps its tops.
        count = np.maximum(1, np.ceil(span / (1.5 * wide)).astype(int))
        alpha = np.minimum(op[left], op[right]) * np.clip(np.abs(step) / (count * 1.5 * wide), .5, 1)
        row = np.repeat(np.arange(len(ix)), count)
        part = np.arange(len(row)) - (np.cumsum(count) - count)[row]
        y = low[row] + (part + .5) / count[row] * span[row]
        extra = np.where(part == count[row] - 1, (np.abs(step[row]) - span[row]) / 2, 0)
        high = low[row] + np.abs(step[row])
        # Keep the solid part (one sigma) between the support and the high tread.
        radius = np.minimum(np.minimum(wide, np.abs(step[row])), (high - base[row]) / 2)
        y = np.clip(y, np.maximum(low[row], base[row] + radius), high - radius)
        y = np.minimum(y, np.maximum(low[row], base[row] + .6))
        radius = np.minimum(radius + extra, np.minimum(y - base[row], high - y))
        pos = np.column_stack([coords[0][row], y, coords[1][row]])
        color = np.clip(WHITE * (.5 * (tone[left] + tone[right]))[:, None], 0, 1)
        yield Splats(pos, normal[row], radius, np.minimum(radius, thin + extra / 3), color[row],
                     alpha[row], np.clip(y - base[row], 0, .6))


def floor_splats(g, sf, light, seed=2, relief=0):
    rng = np.random.default_rng(seed)
    top = sf.ground + sf.depth
    normal = _normals(top, RES, .7)
    shade = light * _slope(normal) * _hollow(top, RES, 5, .4)
    if relief:
        # Occlusion beside a step, strongest on the low side and fading across 15 cm.
        # Work on light alone, keeping the approved depth, thresholds and coverage.
        step = ndimage.maximum_filter(top, 7, mode="nearest") - top
        shade *= 1 - .32 * relief * smooth((step - .035) / .11)

    def lay(x0, z0, res, mask, heights, normals, tone, op, wide, thin):
        jitter = rng.uniform(-.3 * res, .3 * res, (2, *mask.shape))
        iz, ix = np.nonzero(mask)
        # A steep side is longer than the square it stands on, so it takes up to three splats down the slope.
        n = normals[iz, ix]
        copies = np.ceil(1 / n[:, 1] - .1).astype(int)
        row = np.repeat(np.arange(len(iz)), copies)
        part = (np.arange(len(row)) - np.repeat(np.cumsum(copies) - copies, copies) + .5) / copies[row] - .5
        iz, ix, n = iz[row], ix[row], n[row]
        down = n[:, [0, 2]] / np.maximum(np.hypot(n[:, 0], n[:, 2]), 1e-9)[:, None]
        single = copies[row] == 1
        dx, dz = np.where(single, jitter[:, iz, ix], down.T * part * res)
        x, z = x0 + (ix + .5) * res, z0 + (iz + .5) * res
        col, line = ix, iz
        if res == FINE:
            # Fine centers can land exactly on a coarse boundary. Keep their jitter on the same tread.
            col, line = ((x - g.x0) / RES).astype(int), ((z - g.z0) / RES).astype(int)
            left, near = g.x0 + col * RES, g.z0 + line * RES
            dx = np.clip(x + dx, left + .0001, left + RES - .0001) - x
            dz = np.clip(z + dz, near + .0001, near + RES - .0001) - z
        base = g.h[line, col]
        # Limit the tangent-plane correction at a cliff, especially in a pressed track.
        thick = heights[iz, ix] - base
        tilt = -(n[:, 0] * dx + n[:, 2] * dz) / n[:, 1]
        limit = np.minimum(.01, .2 * thick)
        y = base + np.maximum(.5 * thick, thick + np.clip(tilt, -limit, limit) - thin / 2)
        pos = np.column_stack([x + dx, y, z + dz])
        return Splats(pos, n, np.full(len(pos), wide), np.full(len(pos), thin),
                      np.clip(WHITE * np.clip(tone[iz, ix], 0, 1.08)[:, None], 0, 1), op[iz, ix],
                      np.clip(y - base, 0, .6))

    op = .95 * smooth(sf.fade * 3) * sf.feather
    keep = sf.keep & (op > .05)
    floor = lay(g.x0, g.z0, RES, keep & ~sf.zone, top, normal, shade, op, .033, .006)
    sides = list(_sides(g, g, RES, keep, top, shade, op, sf.zone))
    if sf.fine is None:
        return merge(floor, *sides) if sides else floor
    f = sf.fine
    x = f.x0 + (np.arange(f.top.shape[1]) + .5) * FINE
    z = f.z0 + (np.arange(f.top.shape[0]) + .5) * FINE
    X, Z = np.meshgrid(x, z)
    normal = _normals(f.top, FINE, .8)
    # Only what the prints change is shaded on the fine squares, so the strip has no edge of its own.
    before = f.ground + f.flat
    change = (_slope(normal) * _hollow(f.top, FINE, 9, .5)
              / (_slope(_normals(before, FINE, .8)) * _hollow(before, FINE, 9, .5)))
    # The rut already shades itself. Soften that shadow with reflected light from its sides,
    # keeping a little extra darkening where the tire has pressed the snow most.
    rut = blur(f.tire, .035, FINE)
    change += (1 - change) * .38 * smooth(rut * 3)
    tone = sample(g, shade, X, Z) * change * (1 - .24 * f.tire)
    if relief:
        compressed = np.clip((f.flat - (f.top - f.ground)) / .09, 0, 1)
        tone *= 1 - relief * f.tire * (.20 + .32 * compressed)
    op = sample(g, op, X, Z)
    keep = f.keep & (op > .05)
    fine = lay(f.x0, f.z0, FINE, keep, f.top, normal, tone, op, .013, .004)
    return merge(floor, fine, *sides, *_sides(g, f, FINE, keep, f.top, tone, op))


def caps(s, g, c, light, depth=.10, under=None, fragments=None):
    """Snow on low flat tops. The topmost surface of a column decides which side is up: a splat's normal has no sign."""
    k = 2
    shape = (g.shape[0] // k, g.shape[1] // k)
    iz, ix, i = cells(g, s, s["op"] > SOLID)
    rel = s["h"][i] - g.h[iz, ix]
    level = np.floor((rel - CAP[0]) / .05)
    levels = round((HEADROOM - CAP[0]) / .05)
    use = (level >= 0) & (level < levels) & (g.dist[iz, ix] < g.reach)
    i, level = i[use], level[use].astype(int)
    at = iz[use] // k * shape[1] + ix[use] // k
    op = s["op"][i].astype(float)
    n = shape[0] * shape[1]
    mass = np.bincount(at * levels + level, op, n * levels).reshape(n, levels)
    dense = mass > 1.5
    top = np.where(dense.any(1), levels - 1 - dense[:, ::-1].argmax(1), -1)
    use = level == top[at]
    at, op, i = at[use], op[use], i[use]
    total = np.maximum(np.bincount(at, op, n), 1e-9)
    height = (np.bincount(at, op * s["h"][i], n) / total).reshape(shape)
    flat = np.bincount(at, op * (s["up"][i] > .85), n) / total > .5
    ok = (flat & (top >= 0) & (top < round((CAP[1] - CAP[0]) / .05))).reshape(shape)
    label, count = ndimage.label(ok, np.ones((3, 3)))
    size = np.bincount(label.ravel(), minlength=count + 1) * (k * RES) ** 2
    ok &= size[label] >= .02 - 1e-9
    # Broken curb returns can pass as little flat objects. Don't stack
    # a second layer on isolated, step-height fragments beside a rise.
    low = ok & (top.reshape(shape) < round((CLIMB - CAP[0]) / .05)) & (size[label] < .25)
    if low.any():
        if fragments is None:
            _, fragments = _broken_curb(g, _banks(g))
        below = fragments.reshape(shape[0], k, shape[1], k).min((1, 3))
        ok &= ~(low & (height > below + .05))
    if not ok.any():
        e = np.zeros((0, 3))
        return Splats(e, e, np.zeros(0), np.zeros(0), e, np.zeros(0), np.zeros(0))
    ok, height = (a.repeat(k, 0).repeat(k, 1) for a in (ok, height))
    rim = np.minimum(1, .4 + .6 * ndimage.distance_transform_edt(ok) * RES / .1)
    fade = smooth((g.reach - g.dist) / (.2 * g.reach))
    share = exposure(c, under)
    thick = .6 * depth * rim * fade * share
    iz, ix = np.nonzero(ok & (thick > .004))
    deep = thick[iz, ix]
    opacity = .95 * edge_opacity(share[iz, ix], under)
    parts = []
    up = np.array([0., 1., 0.])
    for step in range(int(deep.max(initial=0) / .02) + 1):  # Thin layers, so the side of a cap is closed too.
        a = np.flatnonzero(deep >= step * .02)
        y = height[iz, ix][a] + np.maximum(deep[a] - step * .02, 0)
        pos = np.column_stack([g.x0 + (ix[a] + .5) * RES, y, g.z0 + (iz[a] + .5) * RES])
        tone = light[iz[a], ix[a]] * .93 * (1 if step == 0 else .9)
        parts.append(Splats(pos, np.tile(up, (len(a), 1)), np.full(len(a), .03), np.full(len(a), .007),
                            np.clip(WHITE * tone[:, None], 0, 1), opacity[a], y - height[iz, ix][a]))
    return merge(*parts)


# ---- files ----

def near_walk(scene, scanin, route, reach):
    """The scan's splats within reach of the walk, in the room's meters. Read in blocks, so the file is never held."""
    path = scene.CFG["ply"]
    scanin.check_plain(path, check_payload=True)
    offset, props, n = scene.read_ply_header(path)
    scale, turn = scene.CFG["scale"], scene.rotation()
    column = {p: i for i, p in enumerate(props)}
    source = np.memmap(path, "<f4", "r", offset, (n, len(props)))
    lo = np.floor(route[:, [0, 2]].min(0) - reach)
    hi = np.ceil(route[:, [0, 2]].max(0) + reach)
    parts = []
    for start in range(0, n, BLOCK):
        rows = np.array(source[start:start + BLOCK])
        take = lambda *names: rows[:, [column[p] for p in names]].astype(float)
        pos = take("x", "y", "z") * scale @ turn.T
        with np.errstate(over="ignore"):
            op = 1 / (1 + np.exp(-take("opacity")[:, 0]))
        k = np.flatnonzero(np.isfinite(rows).all(1) & (op > .05) & (pos[:, 0] > lo[0]) & (pos[:, 0] < hi[0])
                           & (pos[:, 2] > lo[1]) & (pos[:, 2] < hi[1]))
        rows, pos = rows[k], pos[k]
        size = np.exp(take("scale_0", "scale_1", "scale_2")) * scale
        q = take("rot_1", "rot_2", "rot_3", "rot_0")
        q[~q.any(1)] = [0, 0, 0, 1]
        up = np.einsum("j,njk->nk", turn[1], Rotation.from_quat(q).as_matrix()) if len(k) else np.zeros((0, 3))
        parts.append(dict(
            x=pos[:, 0], h=pos[:, 1] - scene.CFG["floor"], z=pos[:, 2], op=op[k],
            rgb=np.clip(.5 + SH_DC * take("f_dc_0", "f_dc_1", "f_dc_2"), 0, 1),
            vert=np.sqrt(((up * size) ** 2).sum(1)), mid=np.sort(size, 1)[:, 1],
            up=np.abs(up[np.arange(len(k)), size.argmin(1)])))
        parts[-1] = {name: a.astype("f4") for name, a in parts[-1].items()}
    return {name: np.concatenate([p[name] for p in parts]) for name in parts[0]}


def rows_of(snow, scene):
    """Snow in room meters to rows of the capture's own coordinates."""
    scale, turn = scene.CFG["scale"], scene.rotation()
    if not len(snow.pos):
        return np.empty((0, len(FIELDS)), "<f4")
    n = snow.normal
    flat = np.hypot(n[:, 0], n[:, 2])
    level = np.where((flat > 1e-6)[:, None], np.column_stack([-n[:, 2], np.zeros(len(n)), n[:, 0]])
                     / np.maximum(flat, 1e-6)[:, None], [1., 0., 0.])
    axes = np.stack([np.cross(level, n), level, n], 2)  # Down the slope, across it, and out of the snow.
    quat = Rotation.from_matrix(turn.T @ axes).as_quat()
    size = np.column_stack([snow.wide, snow.wide, snow.thin]) / scale
    op = np.clip(snow.op, 1e-4, 1 - 1e-4)
    return np.column_stack([(snow.pos + [0, scene.CFG["floor"], 0]) @ turn / scale, (snow.rgb - .5) / SH_DC,
                            np.log(op / (1 - op)), np.log(size), quat[:, [3, 0, 1, 2]]]).astype("<f4")


def installation(folder, original):
    """Only refresh the exact link from this output folder. Never adopt a file on the strength of its name."""
    path, public = ROOT / "src/scene.json", ROOT / "public"
    if public.resolve() != public or path.resolve() != path:
        raise ValueError("--install needs the project's own public folder and src/scene.json.")
    guard(path)
    if path.read_bytes() != original:
        raise ValueError("src/scene.json changed while building snow. Run again.")
    cfg = json.loads(original)
    added = cfg["added"] if cfg.get("added") is not None else []
    if not isinstance(added, list) or not all(isinstance(name, str) for name in added):
        raise ValueError("src/scene.json: added must list filenames.")
    name = "snow.ply"
    target, source = public / name, folder / name
    if (str(cfg.get("sky")).lower() == name or Path(cfg["ply"]).resolve() == target or
            any(f.lower() == name and f != name for f in added)):
        raise ValueError("public/snow.ply is already in use.")
    # A HyperFrames build keeps one more link. Its next build will relink the new file.
    asset = ROOT / "hyperframes/assets" / name
    links = 2 + (asset.is_file() and not asset.is_symlink() and target.is_file() and asset.samefile(target))
    if os.path.lexists(target) and (target.is_symlink() or not target.is_file() or name not in added or
                                   not source.is_file() or not target.samefile(source) or target.stat().st_nlink != links):
        raise ValueError("public/snow.ply already exists. If it is your previous build, move it aside or "
                         "delete public/snow.ply, then rerun --install with a fresh --out folder.")
    if name not in added:
        cfg["added"] = [*added, name]
        return (json.dumps(cfg, indent=2, ensure_ascii=False) + "\n").encode()
    return None


def publish(folder, files, original=None):
    """Stage the output and its optional public link before replacing any file."""
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder, prefix=".part-") as part:
        for name, data in files.items():
            (Path(part) / name).write_bytes(data)
        part = Path(part)
        claim(folder, original)
        if original is not None:
            edited = installation(folder, original)
            os.link(part / "snow.ply", part / "link")
            if edited is not None:
                (part / "scene.json").write_bytes(edited)
        for name in files:
            os.replace(part / name, folder / name)
        if original is not None:
            os.replace(part / "link", ROOT / "public/snow.ply")
            if edited is not None:
                os.replace(part / "scene.json", ROOT / "src/scene.json")


def guard(path):
    if path.is_symlink():
        raise ValueError(f"{path} is a link to another file. Choose another --out.")
    if path.exists() and (not path.is_file() or path.stat().st_nlink > 1):
        raise ValueError(f"{path} has a second hard link, so writing it would change another file. "
                         "Choose another --out.")


def claim(folder, original=None):
    """Refuse a folder whose files this tool would replace and did not make. Its own report.json is the proof."""
    there = [name for name in MADE if os.path.lexists(folder / name)]
    if original is not None:
        installation(folder, original)
    for name in there:
        path = folder / name
        if (original is not None and name == "snow.ply" and not path.is_symlink()
                and (ROOT / "public/snow.ply").is_file() and path.samefile(ROOT / "public/snow.ply")):
            continue
        guard(path)
    try:
        report = json.loads((folder / "report.json").read_bytes())
    except (OSError, ValueError):
        report = None
    ours = isinstance(report, dict) and {"splats", "floorSplats", "capSplats", "rings", "options"} <= report.keys()
    if there and not ours:
        raise ValueError(f"{folder} already holds {', '.join(there)}, not made by this tool. Choose another --out.")


def out_folder(path, scan):
    folder = path.resolve()
    source = scan.resolve()
    project = ROOT.resolve()
    # The project can sit beside the scan. Protect both ends of a linked scan.
    beside = {scan.parent.resolve(), source.parent}
    if folder == source or folder in beside or (beside.intersection(folder.parents) and project not in folder.parents):
        raise ValueError(f"--out {folder} would write over or beside the scan. Use --out <folder inside the project>.")
    for top in (folder, *folder.parents):
        if top != project and not any((top / name).is_file() for name in ("src/scene.json", "package.json")):
            continue
        inside = [part.lower() for part in folder.relative_to(top).parts]
        if not inside or inside[0] in ("public", "src") or inside[0] == "tools" and inside[1:2] != ["out"]:
            raise ValueError(f"--out {folder} is part of the project {top}. Use a folder of its own, such as "
                             "tools/out/snow.")
    return folder


def peak_memory():
    """Bytes, or None where the system does not say."""
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD),
                        *((name, ctypes.c_size_t) for name in ("peak", "now", "a", "b", "c", "d", "e", "f"))]

        got = Counters(cb=ctypes.sizeof(Counters))
        ask = ctypes.windll.kernel32.K32GetProcessMemoryInfo
        ask.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
        ctypes.windll.kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        return int(got.peak) if ask(ctypes.windll.kernel32.GetCurrentProcess(), ctypes.byref(got), got.cb) else None
    import resource
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak if sys.platform == "darwin" else peak * 1024


def bounds(u, v):
    """Enclose the centers in a half-open U,V rectangle, rounded outwards."""
    lo = np.floor(np.array([u.min(), v.min()]) * 10) / 10
    hi = (np.floor(np.array([u.max(), v.max()]) * 10) + 1) / 10
    return f"{lo[0]:g},{lo[1]:g}:{hi[0]:g},{hi[1]:g}"


def patches(g, scene, mask):
    """Three largest connected patches and their enclosing U,V rectangles."""
    label, count = ndimage.label(mask)
    sizes = np.bincount(label.ravel(), minlength=count + 1)
    result = []
    for k in np.argsort(-sizes[1:], kind="stable")[:3] + 1:
        z, x = np.nonzero(label == k)
        u, v = scene.to_uv(g.x0 + (x + .5) * RES, g.z0 + (z + .5) * RES)
        result.append(dict(areaM2=round(float(sizes[k]) * RES ** 2, 2), corners=bounds(u, v)))
    return result


def region_list(g, c, scene):
    """Use the same numbered regions for the automatic verdict, map and corrections."""
    label = np.where(g.known & ~c.blocked, c.region, 0)
    sizes = np.bincount(label.ravel(), minlength=len(c.regions) + 1)
    boxes = ndimage.find_objects(label)
    rows = []
    for k in np.argsort(-sizes[1:], kind="stable") + 1:
        if not sizes[k] or (sizes[k] * RES ** 2 < 3 and not c.regions[k - 1].get("openPatch")):
            continue
        box = boxes[k - 1]
        inside = label[box] == k
        z, x = np.nonzero(inside)
        u, v = scene.to_uv(g.x0 + (box[1].start + x + .5) * RES, g.z0 + (box[0].start + z + .5) * RES)
        # The center of a ring or L can miss the roof. Mark a point well inside.
        distance = ndimage.distance_transform_edt(np.pad(inside, 1))[1:-1, 1:-1]
        at = np.argmax(distance[inside])
        area = float(sizes[k]) * RES ** 2
        rows.append(dict(c.regions[k - 1], id=f"R{len(rows) + 1}", areaM2=round(area, 4 if area < .01 else 2),
                         corners=bounds(u, v), marker=[float(u[at]), float(v[at])]))
    return rows


REGION_COLORS = {"outdoors": (43, 147, 124), "indoors": (98, 88, 158), "unsure": (231, 165, 57)}


def room_map(g, scene, panels, regions=()):
    """Resample each panel in room meters before drawing the grid, even in a rotated room."""
    x, z = np.meshgrid(g.x0 + np.array([0, g.shape[1]]) * RES, g.z0 + np.array([0, g.shape[0]]) * RES)
    u, v = scene.to_uv(x, z)
    u0, v0 = u.min(), v.min()
    scale = min(1 / RES, 1120 / max(np.ptp(u), np.ptp(v)))
    width, height = (int(np.ceil(np.ptp(axis) * scale)) for axis in (u, v))
    # Pillow needs the inverse transform, from output pixel to input pixel.
    def pixel(i, j):
        x, z = scene.uv_to_xz(u0 + i / scale, v0 + j / scale)
        return np.array([x - g.x0, z - g.z0]) / RES
    origin = pixel(0, 0)
    matrix = np.column_stack([pixel(1, 0) - origin, pixel(0, 1) - origin, origin]).ravel()
    dark = (30, 32, 38)
    step = 5 * max(1, int(np.ceil(12 / scale)))
    stride = max(width + 64, 410)  # Leave room for the cover legend on a short walk.
    image = Image.new("RGB", (stride * len(panels), height + 64), dark)
    draw = ImageDraw.Draw(image, "RGBA")
    for i, (name, panel) in enumerate(panels):
        left, top = i * stride + 48, 52
        source = Image.fromarray(panel.astype("uint8"))
        image.paste(source.transform((width, height), Image.Transform.AFFINE, matrix,
                                     Image.Resampling.BILINEAR, fillcolor=dark), (left, top))
        draw.text((left, 7), name + " (m)", fill="white")
        for a in np.arange(np.ceil(u0 / step) * step, u.max(), step):
            x = left + round((a - u0) * scale)
            draw.line((x, top, x, top + height), (100, 198, 230, 100))
            draw.text((x, top - 14), f"U{a:g}", anchor="mm", fill="white")
        for b in np.arange(np.ceil(v0 / step) * step, v.max(), step):
            y = top + round((b - v0) * scale)
            draw.line((left, y, left + width, y), (100, 198, 230, 100))
            draw.text((left - 5, y), f"V{b:g}", anchor="rm", fill="white")
        if i == 1:
            # Keep the IDs legible on small or adjacent roofs. A line points
            # back to the marker if another label is already in the way.
            taken = []
            for row in regions:
                a, b = row["marker"]
                x, y = left + round((a - u0) * scale), top + round((b - v0) * scale)
                w = int(draw.textlength(row["id"]) / 2) + 5
                cx = max(left + w, min(x, left + width - w))
                positions = range(top + 9, top + height - 8)
                cy = min((p for p in positions if all(abs(p - q) >= 18 or abs(cx - r) >= w + t
                                                      for r, q, t in taken)), key=lambda p: abs(p - y), default=y)
                taken.append((cx, cy, w))
                draw.line((x, y, cx, cy), fill="white", width=2)
                # A label can hide the color of a small ceiling gap.
                ink = REGION_COLORS["unsure"] if row.get("openPatch") else "white"
                draw.rounded_rectangle((cx - w, cy - 8, cx + w, cy + 8), 3, fill=dark, outline=ink)
                draw.text((cx, cy), row["id"], anchor="mm", fill=ink)
    return image


def picture(g, c, blocked, sf, scene, regions):
    """From above, U to the right and V down."""
    span = np.percentile(g.h[g.known], [1, 99])
    tone = np.clip((g.h - span[0]) / max(np.ptp(span), .1), 0, 1)[..., None]
    dark = np.array([30, 32, 38])
    one = np.where(g.known[..., None], np.array([40, 70, 140]) * (1 - tone) + np.array([240, 200, 110]) * tone, dark)
    two = np.where(g.have[..., None], [205, 205, 200], dark)
    two = np.where(g.filled[..., None], [141, 195, 230], two)
    colors = np.array([dark] + [REGION_COLORS[r["answer"]] for r in c.regions])
    two = np.where((g.known & (c.region > 0))[..., None], colors[c.region], two)
    two = np.where(blocked[..., None], [220, 50, 60], two)
    deep = np.where(sf.keep, sf.depth, 0)
    if sf.fine:
        f = sf.fine
        iz, ix = np.nonzero(f.keep)
        at = tuple(((start + (i + .5) * FINE - origin) / RES).astype(int)
                   for start, i, origin in ((f.z0, iz, g.z0), (f.x0, ix, g.x0)))
        np.minimum.at(deep, at, (f.top - f.ground)[iz, ix])
    three = np.clip(deep / max(deep.max(), 1e-6), 0, 1)[..., None] * [225, 235, 255] + dark * (deep == 0)[..., None]
    walk = g.dist < .08
    legend = "Cover   Green outdoors, purple indoors, amber unsure, red obstacle"
    panels = [(name, np.where(walk[..., None], [255, 55, 87], p))
              for name, p in (("Ground height", one), (legend, two), ("Snow depth", three))]
    return room_map(g, scene, panels, regions)


def track(text):
    try:
        a, b = ([float(v) for v in end.split(",")] for end in text.split(":"))
        if len(a) == len(b) == 2 and np.isfinite(a + b).all() and .5 < np.hypot(a[0] - b[0], a[1] - b[1]) < 500:
            return a, b
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("expected U0,V0:U1,V1 in room meters, at least 0.5 m long")


def rectangle(text):
    try:
        (a, b), (c, d) = ([float(v) for v in end.split(",")] for end in text.split(":"))
        if a != c and b != d and np.isfinite([a, b, c, d]).all():
            return (min(a, c), min(b, d)), (max(a, c), max(b, d))
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("expected opposite corners U0,V0:U1,V1 in room meters")


def number(lo, hi, kind=float):
    def read(text):
        value = kind(text)
        if not lo <= value <= hi:
            raise argparse.ArgumentTypeError(f"expected {lo} to {hi}")
        return value
    return read


def white_of(root):
    """The brightest white that the survey measured, if there is one."""
    try:
        white = json.loads((root / "src/place.json").read_bytes())["measured"]["white"]["rgb"]
        white = np.array(white, float)
        return white if white.shape == (3,) and np.isfinite(white).all() and (white > .3).all() else np.ones(3)
    except (OSError, ValueError, KeyError, TypeError):
        return np.ones(3)


def read_walk(path):
    """The lens on every frame (x, height, z), and the steps' x and z."""
    again = "Run: node scripts/export-timeline.mts"
    if not path.is_file():
        raise ValueError(f"Missing tools/out/timeline.json. {again}")
    try:
        timeline = json.loads(path.read_bytes())
        route = np.array([[f["x"], f["y"], f["z"]] for f in timeline["perFrame"]], float)
        steps = np.array([[p["x"], p["z"]] for p in timeline.get("steps") or []], float).reshape(-1, 2)
    except (AttributeError, KeyError, TypeError, ValueError):
        raise ValueError(f"tools/out/timeline.json is not an exported walk. {again}") from None
    if len(route) < 2 or not np.isfinite(route).all() or not np.isfinite(steps).all():
        raise ValueError(f"tools/out/timeline.json has no usable walk. {again}")
    return route, steps


def walk_key(route, steps):
    """Lens and step positions in millimeters. Match scripts/fxcheck.mts across JSON round trips."""
    positions = np.concatenate([route.ravel(), steps.ravel()])
    mm = np.floor(positions * 1000 + .5).astype("<i4")
    return hashlib.sha256(f"{len(route)},{len(steps)}:".encode() + mm.tobytes()).hexdigest()


def build(args):
    began = time.monotonic()
    sys.path.insert(0, str(ROOT / "tools"))
    import scanin
    import scene

    if len(scene.DEFS) > 1:
        raise ValueError("Built snow works on a film of one place. This one has several.")
    scan = Path(scene.CFG["ply"])
    folder = out_folder(args.out, scan)
    original = (ROOT / "src/scene.json").read_bytes() if args.install else None
    if original is not None and json.loads(original) != scene.ALL:
        raise ValueError("src/scene.json changed. Run again.")
    claim(folder, original)
    route, steps = read_walk(ROOT / "tools/out/timeline.json")
    key = scene.capture_key(scan)
    s = near_walk(scene, scanin, route, args.range)
    g = ground(s, route, args.range)
    c = cover(s, g)
    blocked = c.blocked
    c.override = areas(g, scene, args.full, args.dry)
    tires = [tuple(scene.uv_to_xz(*end) for end in line) for line in args.tires]
    sf = surface(g, c, blocked, depth=args.depth, under=args.under,
                 steps=steps if args.prints == "side" else None, tires=tires)
    area = lambda mask: round(float(mask.sum()) * RES * RES, 2)
    ground_free = g.known & ~blocked
    unsure = np.array([False] + [r["answer"] == "unsure" for r in c.regions])[c.region] & ground_free
    indoor = ground_free & ~c.outside & ~unsure
    bare = ground_free & ~sf.keep
    if c.override is not None:
        indoor &= c.override < 0
    regions = region_list(g, c, scene)
    decision = dict(regions=regions, unsureM2=area(unsure),
                    indoorsM2=area(indoor) if args.under is None else 0, bareM2=area(bare),
                    coveredSnowM2=area(c.closed & sf.keep), coveredBareM2=area(c.closed & bare))
    print(f"Snow on {area(sf.keep)} m2 of ground. Left bare: {area(bare)} m2, "
          f"including {decision['indoorsM2']} m2 judged indoors.\n"
          f"Under cover: snow on {decision['coveredSnowM2']} m2, bare on {decision['coveredBareM2']} m2.")
    if unsure.any():
        print(f"Unsure about {area(unsure)} m2. Unsure regions stay dry by default.")
    print("Automatic decisions before overrides. Roof labels start at 3 m2. Check all regions, "
          "including small amber patches, on map.png before installing.")
    if any(row.get("openPatch") for row in regions):
        print("open patches inside an interior were left bare: a courtyard needs --full, "
              "a gap in the scanned ceiling does not")
    for row in regions:
        if row.get("openPatch"):
            print(f"{row['id']} unsure, open patch, {row['areaM2']} m2 inside --full={row['corners']}")
            continue
        score = "unknown" if row["score"] is None else f"{row['score']:.1%} open"
        flag = "dry" if row["answer"] == "outdoors" else "full"
        print(f"{row['id']} {row['answer']}, score {score} ({row['openM']:g} m sky, {row['wallM']:g} m wall), "
              f"{row['areaM2']} m2 inside --{flag}={row['corners']}")
    for field, name, flag, mask in (("coveredSnow", "Snow under cover", "dry", sf.keep),
                                    ("coveredBare", "Bare under cover", "full", bare)):
        decision[field] = patches(g, scene, c.closed & mask)
        for patch in decision[field]:
            print(f"{name}: {patch['areaM2']} m2 inside --{flag}={patch['corners']}")
    along = c.closed[g.dist < RES / 2]
    if along.any() and not along.all():
        print("The walk passes through open and covered ground. Check the map at entrances.")
    print("Correct a rectangle with --dry=U0,V0:U1,V1 or --full=U0,V0:U1,V1 in room meters. "
          "Use --under 0 for dry shelter or --under 1 for full depth everywhere.")
    under = 1. if args.under is None else args.under
    if 0 < under and args.depth * under < HIDES and (c.closed & sf.keep).any():
        print(f"warning: snow under cover is only {args.depth * under * 100:.0f} cm deep. The scan shows through snow "
              f"thinner than {HIDES * 100:.0f} cm.", file=sys.stderr)
    light = daylight(g)
    floor = floor_splats(g, sf, light, relief=args.relief)
    top = caps(s, g, c, light, args.depth, args.under, sf.fragments)
    snow = merge(floor, top)
    snow.rgb = np.minimum(snow.rgb, white_of(ROOT))
    if len(snow.pos) > args.limit:
        raise ValueError(f"{len(snow.pos)} splats, over the limit of {args.limit}. "
                         "Lower --range or give fewer --tires.")
    # Stable groups of equal rise keep all 14 PLY fields available to ordinary readers.
    # Round down so even the first fraction of growth cannot start below the support.
    mm = np.floor(snow.rise * 1000).astype(int)
    if mm.max(initial=0) > 600:
        raise ValueError("Snow rise exceeds the film's 601 millimeter groups.")
    counts = " ".join(map(str, np.bincount(mm, minlength=1)))
    if not len(mm) and args.install:
        raise ValueError("No snow to install. Check the areas above. Remove any previous snow.ply from added and its cue.")
    rows = rows_of(snow, scene)[np.argsort(mm, kind="stable")]
    head = "ply\nformat binary_little_endian 1.0\ncomment snow_walk %s\ncomment snow_mm %s\nelement vertex %d\n%send_header\n" % (
        walk_key(route, steps), counts, len(rows), "".join(f"property float {f}\n" for f in FIELDS))
    data = head.encode() + rows.tobytes()
    if scene.capture_key(scan) != key:
        raise ValueError("The scan changed while it was read. Run again.")

    share = lambda mask, of: round(float(mask[of].mean()), 4) if of.any() else None
    free = ~blocked
    rings = []
    for a, b in ((0, 2), (2, 5), (5, 10), (10, 15), (15, 25)):
        ring = (g.dist >= a) & (g.dist < b) & (g.dist <= args.range) & free
        if ring.any():
            rings.append({"from": a, "to": b, "found": share(g.have, ring), "known": share(g.known, ring)})
    walk = g.dist < RES / 2
    report = dict(
        splats=len(rows), floorSplats=len(floor.pos), capSplats=len(top.pos), bytes=len(data),
        floorM2=area(sf.keep), rings=rings, decision=decision,
        cover=dict(walkRaw=share(c.raw, walk), walkClosed=share(c.closed, walk),
                   floorRaw=share(c.raw, sf.keep), floorClosed=share(c.closed, sf.keep)),
        blockedM2=area(blocked & (g.dist < args.range)), filledM2=area(g.filled), prints=sf.pressed,
        scan=dict(size=key["size"], digest=key["digest"]),
        options=dict(depth=args.depth, under=args.under, automatic=args.under is None, range=args.range,
                     prints=args.prints, tires=args.tires, full=args.full, dry=args.dry, relief=args.relief),
        seconds=round(time.monotonic() - began, 1), peakBytes=peak_memory())
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryFile() as f:
        picture(g, c, blocked, sf, scene, regions).save(f, "PNG")
        f.seek(0)
        image = f.read()
    publish(folder, {"snow.ply": data, "map.png": image,
                     "report.json": (json.dumps(report, indent=1, allow_nan=False) + "\n").encode()}, original)
    print(f"{len(rows)} splats ({len(data) / 1e6:.0f} MB) on {report['floorM2']:.0f} m2, {sf.pressed} prints, "
          f"{report['seconds']} s\n{folder / 'snow.ply'}\n{folder / 'map.png'}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--depth", type=number(.02, .4), default=.10, help="snow depth in the open, in meters")
    parser.add_argument("--under", type=number(0, 1), help="share of the depth under cover (default automatic)")
    for option, action in (("--full", "full depth"), ("--dry", "no snow")):
        parser.add_argument(option, type=rectangle, action="append", default=[], metavar="U0,V0:U1,V1",
                            help=f"{action} in this room rectangle (repeatable, --dry wins)")
    parser.add_argument("--range", type=number(3, 60), default=25., help="meters to each side of the walk")
    parser.add_argument("--install", action="store_true", help="link public/snow.ply and add it to src/scene.json")
    parser.add_argument("--prints", choices=("side", "none"), default="side")
    parser.add_argument("--relief", type=number(0, 1), default=0, help="experimental curb and tire shading, 0 to 1")
    parser.add_argument("--tires", type=track, action="append", default=[], metavar="U0,V0:U1,V1")
    parser.add_argument("--out", type=Path, default=ROOT / "tools/out/snow")
    parser.add_argument("--limit", type=number(1, 10_000_000, int), default=1_500_000, help="most splats to write")
    try:
        build(parser.parse_args())
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"snowbuild: {error}")
    except Exception as error:
        if type(error).__name__ != "ScanError":
            raise
        sys.exit(f"snowbuild: {error}")


if __name__ == "__main__":
    main()

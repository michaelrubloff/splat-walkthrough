"""CPU Survey projection, visibility and outline selection for objects.py."""
import numpy as np
from PIL import Image, ImageDraw

import scene

STEP = 3  # Pixels per coarse Survey cell.
W, H = 960, 540  # Survey frame in pixels.
BEST = 3  # Maximum cameras saved per object.
NX, NY = W // STEP, H // STEP
BLOCK = 500_000  # Project large captures in bounded chunks.


def camera_frame(k, camera):
    yaw, pitch, hfov = np.radians([camera["yaw"], camera["pitch"], camera["hfov"]])
    x, z = camera["x"], camera["z"]
    room = scene.DEFS[k].get("room", scene._ROOM0)
    a, n = np.array(room["A"]), np.array(room["N"])
    delta = np.array([x, z]) - room["C"]
    origin = np.array([delta @ a, delta @ n, camera["h"]])
    heading = np.array([np.cos(yaw), np.sin(yaw)])
    along = np.array([heading @ a, heading @ n, 0])
    right = np.array([-along[1], along[0], 0])
    vertical = np.array([0, 0, 1])
    f = np.cos(pitch)*along + np.sin(pitch)*vertical
    down = np.sin(pitch)*along - np.cos(pitch)*vertical
    return origin, np.stack([right, down, f]), NX / (2*np.tan(hfov/2))


def project(p, frame):
    origin, axes, focal = frame
    x, y, d = ((p - origin) @ axes.T).T
    i = np.flatnonzero((d > .1) & (abs(x)*focal < d*NX/2) & (abs(y)*focal < d*NY/2))
    px = (NX/2 + x[i]*focal/d[i]).astype(np.int32)
    py = (NY/2 + y[i]*focal/d[i]).astype(np.int32)
    return i, py.clip(0, NY-1)*NX + px.clip(0, NX-1), d[i]


def blend(cloud, camera, wanted=None, *, membership=None):
    """One strongest contributor per cell, plus its depth and the blended RGB of the full stack."""
    frame = camera_frame(cloud.k, camera)
    chunks = []
    for start in range(0, len(cloud.points), BLOCK):
        idx, cells, depth = project(cloud.points[start:start+BLOCK], frame)
        if wanted is not None:
            keep = wanted[cells]
            idx, cells, depth = idx[keep], cells[keep], depth[keep]
        chunks.append(((idx + start).astype(np.int32), cells, depth))
    front = np.full(NX*NY, -1, np.int32)
    distance = np.full(NX*NY, np.inf)
    color = np.zeros((NX*NY, 3))
    if membership is not None:
        selected = np.zeros_like(color)
        coverage = np.zeros(NX*NY)
    if chunks:
        idx, cells, depth = (np.concatenate(parts) for parts in zip(*chunks))
        del chunks
        order = np.lexsort((depth, cells))
        idx, cells, depth = idx[order], cells[order], depth[order]
        del order
        # Resolve coincident depths by position, then appearance for coincident centers.
        ties = (np.diff(cells) == 0) & (np.diff(depth) == 0)
        if ties.any():
            tied = np.flatnonzero(np.r_[False, ties] | np.r_[ties, False])
            raw = cloud.raw[idx[tied]]
            keys = tuple(raw[k] for k in ("op", "r", "g", "b", "x", "y", "z"))
            idx[tied] = idx[tied[np.lexsort((*keys, depth[tied], cells[tied]))]]
        if len(idx):
            start = np.r_[0, np.flatnonzero(np.diff(cells)) + 1]
            occupied = cells[start]
            op = cloud.raw["op"][idx].astype(float)
            # Use the same opacity for color and transmission. An opaque row
            # blocks every later row in its cell. Count it separately so
            # log(0) cannot contaminate the prefix sum for subsequent cells.
            opaque = op == 1.
            cum = np.r_[0., np.cumsum(np.log1p(-op, where=~opaque, out=np.zeros_like(op)))]
            distance[occupied] = cum[start]
            weight = op * np.exp(cum[:-1] - distance[cells])
            if opaque.any():
                blocked = np.r_[0, np.cumsum(opaque)]
                distance[occupied] = blocked[start]
                weight[blocked[:-1] != distance[cells]] = 0.
            best = np.maximum.reduceat(weight, start)
            distance[occupied] = best
            winners = np.flatnonzero(weight == distance[cells])
            winners = winners[np.r_[True, np.diff(cells[winners]) != 0]]
            front[occupied] = idx[winners]
            distance[occupied] = depth[winners]
            for j, c in enumerate("rgb"):
                color[occupied, j] = np.add.reduceat(weight * cloud.raw[c][idx], start)
            if membership is not None:
                # Keep the full stack's depth ordering and transmittance, including all occluders.
                visible = weight * membership[idx]
                coverage[occupied] = np.add.reduceat(visible, start)
                for j, c in enumerate("rgb"):
                    selected[occupied, j] = np.add.reduceat(visible * cloud.raw[c][idx], start)
    if membership is not None:
        return color.reshape(NY, NX, 3), selected.reshape(NY, NX, 3), coverage.reshape(NY, NX)
    return distance.reshape(NY, NX), front.reshape(NY, NX), color.reshape(NY, NX, 3)


def best_views(cloud, selections):
    """Process one camera at a time, sharing its depth pass across the entire batch."""
    if not selections:
        return
    choices = [[] for _ in selections]
    for number, camera in cloud.views.items():
        frame = camera_frame(cloud.k, camera)
        # Project the short list first. Occluders still come from the full capture,
        # but depth sorting and blending are needed only in these picture cells.
        wanted = np.zeros(NX*NY, bool)
        visible_groups = []
        for options, (entry, idx) in zip(choices, selections):
            _, cells, _ = project(cloud.points[idx], frame)
            if len(cells):
                covered = np.unique(cells)
                wanted[covered] = True
                visible_groups.append((options, entry, idx, covered))
        if not visible_groups:
            continue
        if number in cloud.picks:
            _, front = cloud.picks.pop(number)
        else:
            _, front, _ = blend(cloud, camera, wanted)
        for options, entry, idx, covered in visible_groups:
            candidates = front.ravel()[covered]
            visible = candidates[np.isin(candidates, idx, kind="sort")]
            share = len(visible) / len(covered)
            center = entry["at"]["room"]
            distance = float(np.linalg.norm(frame[0] - center))
            rank = share * min(1., distance/max(.001, entry["nearLimit"])) * np.sqrt(len(covered))
            x, y = covered % NX, covered // NX
            box = (np.array([x.min(), y.min(), x.max()+1, y.max()+1])*STEP).tolist()
            view = dict(survey=number, camera=camera, box=box, seen=round(share, 4), distance=round(distance, 4))
            seed = None
            if len(visible):
                p = cloud.points[visible]
                seed = p[np.lexsort((*p.T, np.sum((p-center)**2, axis=1)))[0]].tolist()
            options.append((rank, view, seed))
    for options, (entry, _) in zip(choices, selections):
        options.sort(key=lambda item: -item[0])
        entry["views"] = [v for _, v, _ in options[:BEST]]
        if options and options[0][2] is not None:
            entry["seed"] = options[0][2]


def mask(spec):
    def pixel(p):
        return (isinstance(p, list) and len(p) == 2 and all(type(x) in (int, float) for x in p)
                and 0 <= p[0] <= W and 0 <= p[1] <= H)

    if set(spec) == {"view", "box"}:
        b = spec["box"]
        if (isinstance(b, list) and pixel(b[:2]) and pixel(b[2:]) and b[0] < b[2] and b[1] < b[3]):
            y, x = np.ogrid[1:H:STEP, 1:W:STEP]
            return (x >= b[0]) & (x < b[2]) & (y >= b[1]) & (y < b[3])
    if set(spec) == {"view", "outline"}:
        points = spec["outline"]
        if isinstance(points, list) and len(points) >= 3 and all(map(pixel, points)):
            image = Image.new("L", (W, H))
            ImageDraw.Draw(image).polygon(list(map(tuple, points)), fill=1)
            return np.asarray(image, bool)[1::STEP, 1::STEP]
    raise ValueError("expected view and one 960x540 box or outline")


def pick(cloud, spec, voxel):
    """Grow a connected visible surface from the dominant depth within a pixel mask."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    inside = mask(spec)
    number = spec["view"]
    if type(number) is not int or number not in cloud.views:
        raise ValueError("unknown view for this place")
    if number not in cloud.picks:
        cloud.picks[number] = blend(cloud, cloud.views[number])[:2]
    depth, front = cloud.picks[number]
    valid = inside & (front >= 0)
    if not valid.any():
        raise ValueError("no surface in outline")
    # Adjacent front cells can follow an inclined surface, but cannot cross a depth break.
    d = depth[valid]
    depth_bin = np.rint(d / (2*voxel))
    bins, count = np.unique(depth_bin, return_counts=True)
    main = bins[count.argmax()]
    labels = np.full(valid.shape, -1, int)
    labels[valid] = np.arange(valid.sum())
    edges = []
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a = labels[:NY-dy, max(0, -dx):NX-max(0, dx)]
        b = labels[dy:, max(0, dx):NX+min(0, dx)]
        good = (a >= 0) & (b >= 0)
        i, j = a[good], b[good]
        same = abs(d[i] - d[j]) <= 2*voxel
        edges.append((i[same], j[same]))
    i, j = np.concatenate(edges, axis=1)
    graph = coo_matrix((np.ones(len(i), bool), (i, j)), shape=(len(d), len(d)))
    _, component = connected_components(graph, directed=False)
    winner = np.bincount(component[depth_bin == main]).argmax()
    seeds = front[valid][component == winner]
    frame = camera_frame(cloud.k, cloud.views[number])
    # A ray can hit a side or the back of an outlined object. Follow occupied
    # cells from the visible surface, without crossing gaps to the background.
    xy = np.argwhere(inside)
    # A tall narrow mask must not walk along the paving for its full height.
    short, long = sorted((np.ptp(xy, axis=0)+1)*main*2*voxel/frame[2])
    reach = max(2*voxel, min(long, 1.25*short))
    parts = [seeds]
    for start in range(0, len(cloud.points), BLOCK):
        i, pixels, distance = project(cloud.points[start:start+BLOCK], frame)
        ok = inside.ravel()[pixels] & (abs(distance - main*2*voxel) <= 2*reach)
        idx = start + i[ok]
        parts.append(idx[cloud.raw["op"][idx] >= .2])
    idx = np.unique(np.concatenate(parts))
    cells = np.floor(cloud.points[idx]/(2*voxel)).astype(np.int64)
    cells -= cells.min(0)
    u, v = (cells.max(0)[:2]+3).tolist()
    keys, inv = np.unique(cells @ [1, u, u*v], return_inverse=True)
    inv = inv.ravel()
    edges = []
    for delta in (1, u, u*v):
        j = np.searchsorted(keys, keys + delta).clip(max=len(keys)-1)
        i = np.flatnonzero(keys[j] == keys + delta)
        edges.append((i, j[i]))
    i, j = np.concatenate(edges, axis=1)
    graph = coo_matrix((np.ones(len(i), bool), (i, j)), shape=(len(keys),)*2)
    _, labels = connected_components(graph, directed=False)
    attached = labels[inv[np.searchsorted(idx, seeds)]]
    return idx[np.isin(labels[inv], attached)]


def combine(cloud, first, second, specs, tolerance):
    """Measure nearest surface agreement and constrain the union by both silhouettes."""
    from scipy.spatial import cKDTree
    a, b = cloud.points[first], cloud.points[second]
    # A shared seam is evidence even for perpendicular faces with distant centers.
    distance = max(np.quantile(cKDTree(x).query(y)[0], .1) for x, y in ((a, b), (b, a)))
    merged = np.union1d(first, second)
    keep = np.ones(len(merged), bool)
    for spec in specs:
        i, cells, _ = project(cloud.points[merged], camera_frame(cloud.k, cloud.views[spec["view"]]))
        inside = np.zeros(len(merged), bool)
        inside[i] = mask(spec).ravel()[cells]
        keep &= inside
    if not keep.any():
        return merged, 0.
    # Even a shared foreground patch is weak evidence if most of either pick
    # lies outside the other silhouette.
    support = min(keep[np.searchsorted(merged, selection)].mean() for selection in (first, second))
    return merged[keep], min(1., 2*float(support), max(0., 1 - float(distance)/tolerance))

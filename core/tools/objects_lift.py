"""Lift room-space silhouettes. Only positions and mask evidence leave this module."""
from collections import Counter, defaultdict

import numpy as np
from scipy import ndimage, sparse
from scipy.spatial import cKDTree

BLOCK = 500_000  # Bound projection temporaries independently of the scan.
NEAR = .25  # Near plane in meters, shared with the CPU drawer.
FAR = 30  # Ignore projections beyond this depth in meters.
OPACITY = .05  # Match scene.raw's cutoff.
MEDIAN = 3  # Remove pinholes from front depth with a square pixel window.
SLACK = .08  # Fixed tolerance behind the front in meters.
RELATIVE = .015  # Additional tolerance proportional to depth.
ERODE_KEEP = .6  # Skip one-pixel erosion if it would destroy a thin mask.
MIN_HITS = 25  # Require evidence before and after component filtering.
RANGE = 15  # Maximum distance from median hit to nearest camera, meters.
SHARED = 32  # Eight mutually visible samples in the trial's quarter sample.
SAME = .8  # Same-view masks must contain this fraction of the smaller one.
DUPLICATE = .6  # Same-view IoU above this counts as a duplicate.
EDGE_WEIGHT = .8  # Discount containment credit for cropped related masks.
UNRELATED = .8  # Discount agreement when labels are unrelated.
JOIN = .45  # Minimum weighted intersection over mutually visible union.
VOTE = .5  # Minimum support among views that see a point.
CELL = .06  # Connect 26-neighbors in cells this wide, in meters.
PART = .08  # Minimum fraction of votes in a connected part.
RIM = .35  # Cap additional reach at the rim in meters.
RADII = 1.5  # Extra reach in splat radii.
TAIL = 1  # Ignore this percentile at each end for the size test.
SPAN = (.12, 10.)  # Accepted longest span in meters.
COARSE = .12  # Compare opposing faces at this resolution in meters.
CONTAIN = (.6, .2)  # Minimum overlap of smaller and larger cell sets respectively.


def camera(view, width):
    yaw, pitch, hfov = np.radians([view["yaw"], view["pitch"], view["hfov"]])
    along = np.array([np.cos(yaw), np.sin(yaw), 0])
    up = np.array([0, 0, 1])
    right = np.array([-along[1], along[0], 0])
    forward = np.cos(pitch)*along + np.sin(pitch)*up
    down = np.sin(pitch)*along - np.cos(pitch)*up
    return np.asarray(view["eye"], "f4"), np.stack([right, down, forward]), width/(2*np.tan(hfov/2))


def bitmap(runs, shape):
    """Decode sorted non-overlapping [start, length] pairs in raster order."""
    start, count = runs.astype(np.int64).T
    end = start + count
    if (not len(start) or start[0] < 0 or (count <= 0).any() or (end[:-1] > start[1:]).any()
            or end[-1] > np.prod(shape)):
        raise ValueError("invalid mask runs")
    changes = np.zeros(np.prod(shape)+1, np.int8)
    changes[start] += 1
    changes[end] -= 1
    return changes[:-1].cumsum(dtype=np.int8).reshape(shape).view(bool)


def project(points, opacity, view, depth):
    h, w = depth.shape
    eye, axes, focal = camera(view, w)
    front = ndimage.median_filter(depth, MEDIAN).ravel()
    parts = []
    for start in range(0, len(points), BLOCK):
        q = points[start:start+BLOCK].astype("f4", copy=False) - eye
        x, y, z = (q @ axes.astype("f4").T).T
        i = np.flatnonzero((z > NEAR) & (z < FAR) & (opacity[start:start+BLOCK] > OPACITY)
                           & (abs(x)*focal <= z*w/2) & (abs(y)*focal <= z*h/2))
        px = w/2 + x[i]*focal/z[i]
        py = h/2 + y[i]*focal/z[i]
        ok = (px >= 0) & (px < w) & (py >= 0) & (py < h)
        pix = py[ok].astype(np.int32)*w + px[ok].astype(np.int32)
        i = i[ok]
        parts.append(((i+start).astype(np.int32), pix, z[i] <= front[pix]*(1+RELATIVE)+SLACK))
    return tuple(np.concatenate(items) for items in zip(*parts))


def collect(points, opacity, views, front, masks):
    # Two bitsets per point suffice for all later denominators. Discard pixels each view.
    framed = np.zeros(len(points), np.uint64)
    seen = np.zeros_like(framed)
    eyes = np.array([v["eye"] for v in views])
    records = []
    for v, view in enumerate(views):
        depth = front(v)
        idx, pixels, visible = project(points, opacity, view, depth)
        bit = np.uint64(1 << v)
        framed[idx] |= bit
        seen[idx[visible]] |= bit
        for mask in masks:
            if mask["view"] != v:
                continue
            image = bitmap(mask["runs"], depth.shape)
            edge = image[[0, -1]].any() or image[:, [0, -1]].any()
            smaller = ndimage.binary_erosion(image)
            if smaller.sum() > ERODE_KEEP*image.sum():
                image = smaller
            inside = np.flatnonzero(image.ravel()[pixels])
            hit = idx[inside[visible[inside]]]
            if len(hit) < MIN_HITS:
                continue
            center = np.median(points[hit], axis=0)
            if np.linalg.norm(eyes-center, axis=1).min() <= RANGE:
                records.append(dict(mask=mask, hit=hit, inside=idx[inside], edge=edge, center=tuple(center)))
        del idx, pixels, visible
    records.sort(key=lambda r: (r["edge"], -r["mask"]["score"], r["center"], r["mask"]["view"]))
    return records, framed, seen


def kin(a, b, groups):
    return a == b or any(a in group and b in group for group in groups)


def clusters(records, seen, views, groups):
    """Compare masks only on common visibility. Never link disjoint neighbors by transitivity."""
    hits = [r.pop("hit") for r in records]
    offsets = np.cumsum([0, *map(len, hits)])
    matrix = sparse.csr_matrix((np.ones(offsets[-1], np.int32), np.concatenate(hits), offsets),
                               shape=(len(records), len(seen)))
    intersections = (matrix @ matrix.T).toarray()
    sizes = intersections.diagonal()
    masks = [r["mask"] for r in records]
    numbers = np.array([m["view"] for m in masks])
    bits = np.array([1 << i for i in range(len(views))], np.uint64)
    common = np.empty((len(hits), len(bits)), np.int32)
    for i, hit in enumerate(hits):
        visibility = seen[hit]
        common[i] = [np.count_nonzero(visibility & bit) for bit in bits]
    result = []
    for i, mask in enumerate(masks):
        best, winner = 0, None
        possible = set(np.flatnonzero(intersections[i, :i]))
        for group in result:
            if possible.isdisjoint(group):
                continue
            same = [j for j in group if numbers[j] == numbers[i]]
            if any(intersections[i, j] < SAME*min(sizes[i], sizes[j]) for j in same):
                continue
            if any(intersections[i, j] > DUPLICATE*(sizes[i]+sizes[j]-intersections[i, j]) for j in same):
                ratio = 1.
            else:
                other = [j for j in group if numbers[j] != numbers[i]
                         and min(common[i, numbers[j]], common[j, numbers[i]]) >= SHARED]
                if not other:
                    continue
                a = common[i, numbers[other]].sum()
                b = common[other, numbers[i]].sum()
                overlap = intersections[i, other].sum()
                ratio = overlap/(a+b-overlap)
                if not any(kin(mask["label"], masks[j]["label"], groups) for j in other):
                    ratio *= UNRELATED
                elif records[i]["edge"] or all(records[j]["edge"] for j in group):
                    ratio = max(ratio, EDGE_WEIGHT*overlap/min(a, b))
            if ratio > best:
                best, winner = ratio, group
        if best >= JOIN:
            winner.append(i)
        else:
            result.append([i])
    return result


def connected(points):
    cells, inv = np.unique(np.floor(points/CELL).astype(np.int32), axis=0, return_inverse=True)
    i, j = cKDTree(cells).query_pairs(1, p=np.inf, output_type="ndarray").T
    graph = sparse.coo_matrix((np.ones(len(i), bool), (i, j)), shape=(len(cells),)*2)
    _, component = sparse.csgraph.connected_components(graph, directed=False)
    labels = component[inv.ravel()]
    return np.bincount(labels)[labels] >= PART*len(points)


def votes(points, radius, records, seen, framed):
    by_view = {}
    for r in records:
        by_view.setdefault(r["mask"]["view"], r["inside"])
    # Each supporting camera has one vote, including when it supplied duplicate labels.
    idx, count = np.unique(np.concatenate(list(by_view.values())), return_counts=True)
    mask = np.uint64(sum(1 << v for v in by_view))
    support = np.zeros(len(idx), np.uint8)
    for v, inside in by_view.items():
        visible = (seen[inside] & np.uint64(1 << v)) != 0
        support[np.searchsorted(idx, inside[visible])] += 1

    def total(bits):
        return np.unpackbits((bits[idx] & mask).view(np.uint8).reshape(-1, 8), axis=1).sum(1)

    visible = total(seen)
    yes = (support > 0) & (support >= VOTE*visible)
    kept = idx[yes]
    if len(kept) < MIN_HITS:
        return
    kept = kept[connected(points[kept])]
    if len(kept) < MIN_HITS:
        return
    body = points[kept]
    span = np.ptp(np.percentile(body, [TAIL, 100-TAIL], axis=0), axis=0).max()
    if not SPAN[0] <= span <= SPAN[1]:
        return
    # Recover large disconnected rim splats and hidden neighbors framed inside the silhouettes.
    candidates = idx[yes | ((visible == 0) & (count >= VOTE*total(framed)))]
    p = points[candidates]
    candidates = candidates[((p > body.min(0)-RIM) & (p < body.max(0)+RIM)).all(1)]
    distance = cKDTree(body).query(points[candidates], distance_upper_bound=CELL+RIM)[0]
    return candidates[distance <= CELL + np.minimum(RADII*radius[candidates], RIM)]


def coarse(points):
    cells = np.ascontiguousarray(np.floor(points/COARSE).astype(np.int32))
    return np.unique(cells.view("V12"))


def separate(first, second):
    """The opposing-face pass must respect separate silhouettes in the same picture."""
    for a in first:
        for b in second:
            if a["mask"]["view"] == b["mask"]["view"]:
                x, y = a["inside"], b["inside"]
                if len(np.intersect1d(x, y, assume_unique=True)) < SAME*min(len(x), len(y)):
                    return True
    return False


def lift(points, opacity, smax, views, front, masks, groups):
    """Use room meters throughout. front(number) loads just one float32 depth image."""
    if not len(points) or not masks:
        return []
    records, framed, seen = collect(points, opacity, views, front, masks)
    if not records:
        return []
    objects = []
    for group in clusters(records, seen, views, groups):
        items = [records[j] for j in group]
        selected = votes(points, smax, items, seen, framed)
        if selected is None:
            continue
        labels, scores = Counter(), defaultdict(float)
        evidence = [item["mask"] for item in items]
        for m in evidence:
            labels[m["label"]] += m["score"]
            scores[m["view"]] = max(scores[m["view"]], m["score"])
        objects.append(dict(selected=selected, keys=coarse(points[selected]), records=items,
                            suggested=labels.most_common(1)[0][0], score=float(sum(scores.values()))))
    # Opposing faces may share cells even if they have no visible centers in common.
    objects.sort(key=lambda o: -o["score"])
    result = []
    for i, obj in enumerate(objects):
        if not obj:
            continue
        for other in objects[i+1:]:
            if not other or not kin(obj["suggested"], other["suggested"], groups):
                continue
            a, b = obj["keys"], other["keys"]
            common = len(np.intersect1d(a, b, assume_unique=True))
            if all(common >= fraction*n for fraction, n in zip(CONTAIN, sorted((len(a), len(b))))):
                if separate(obj["records"], other["records"]):
                    continue
                obj["selected"] = np.union1d(obj["selected"], other["selected"])
                obj["keys"] = np.union1d(a, b)
                obj["score"] += other["score"]
                obj["records"].extend(other["records"])
                other.clear()
        del obj["keys"]
        obj["masks"] = [r["mask"] for r in obj.pop("records")]
        p = points[obj.pop("selected")]
        obj["points"] = p[np.lexsort(tuple(p.T))]
        result.append(obj)
    return sorted(result, key=lambda o: (-o["score"], tuple(o["points"][0])))

"""Signed clearances from a graphic's mounting points to the captured surfaces."""
import numpy as np

PATCH = 0.15  # m: radius of the scan patch whose plane gives the surface's normal
MIN_PATCH = 40  # splats in the patch, under which no plane is fitted
SPARSE = 100  # splats in the patch, under which a reading is only "about"
FLAT = 0.010  # m: the largest spread of the patch about its plane
MAX_SLANT = 60  # degrees between the mounting direction and the normal
BESIDE = 0.03  # m: a surface wholly to one side of the line and this far from it is beside the point, not under it
COLUMN = 0.05  # m: the steps in which a wall is followed across a piece's back
STEP = 0.04  # m: a larger change of depth between neighboring steps is the support's edge
BRIDGE = 0.3  # m: a longer stretch without the support ends it (as wallat.py)
COLUMN_SPLATS = 6
EDGE = 0.05  # m: a smaller overhang is not counted


def _direction(values):
    d = np.asarray(values, dtype=float)
    if d.shape != (3,) or not np.isclose(np.linalg.norm(d), 1):
        raise ValueError("contact direction must be a unit vector")
    return d


def _front(depth, opacity):
    """First sampled depth with a dense neighborhood, in a sorted layer."""
    # A sparse chain can bridge the entire probe. Count opacity over 1 cm
    # windows with prefix sums, without building a pairwise distance matrix.
    left = np.searchsorted(depth, depth - 0.005)
    right = np.searchsorted(depth, depth + 0.005, side="right")
    total = np.r_[0., np.cumsum(opacity, dtype=float)]
    density = total[right] - total[left]
    return float(depth[np.argmax(density >= density.max() / 4)])


def _probe(xyz, opacity, at, direction, near=-0.5, far=0.5):
    delta = xyz - at
    distance = np.einsum("ij,j->i", delta, direction)
    radial2 = np.einsum("ij,ij->i", delta, delta) - distance**2
    along = (distance >= near) & (distance <= far)
    for radius in (0.10, 0.20):
        indices = np.flatnonzero(along & (radial2 <= radius**2))
        if len(indices) >= 12:
            break
    else:
        return dict(gap=None, n=len(indices))

    order = indices[np.argsort(distance[indices])]
    layers = np.split(order, np.flatnonzero(np.diff(distance[order]) > 0.10) + 1)
    weights = [opacity[layer].sum() for layer in layers]
    minimum = max(weights) / 4
    fronts = [(_front(distance[layer], opacity[layer]), layer)
              for layer, weight in zip(layers, weights) if len(layer) >= 12 and weight >= minimum]
    if not fronts:
        return dict(gap=None, n=len(indices))
    gap, chosen = min(fronts, key=lambda pair: abs(pair[0]))
    offsets = distance[chosen] - gap
    skin = offsets[np.abs(offsets) <= 5 / 100]  # front five centimeters
    roughness = float(np.std(skin)) if len(skin) else 0.0
    near = distance[chosen][(offsets >= 0) & (offsets <= 5 / 100)]
    result = dict(gap=gap, n=len(chosen), roughness=roughness, by="ray", range=_spread(near, gap))
    if len(near) < MIN_PATCH:
        result["sparse"] = True
    # Keep the signed candidates in probe order even when the closest one
    # is the first hit. A rod may have penetrated a slab or stopped at a pipe.
    if len(fronts) > 1:
        result["surfaces"] = [front for front, _ in fronts]
    # A pipe may be on the viewer's side of both the mounting point and the wall.
    closer = [front for front, _ in fronts if front < gap]
    if closer:
        result["inFront"] = abs(max(closer))
    return result


def _limit(roughness):
    return max(0.03, 2 * float(roughness))


def _spread(depth, gap):
    low, high = np.percentile(depth, [10, 90])
    return [float(min(low, gap)), float(max(high, gap))]


def _square(xyz, opacity, at, direction, reading):
    """Replace a reading along the mounting line with the distance along the surface's own normal.

    A slanted surface spreads along the line inside the probe, by the radius times the tangent of the slant, and the
    front of that spread is not where the surface is. Too few splats, or no plane, leaves the reading as it is."""
    along = reading["gap"]
    for _ in range(4):  # move the patch to where the line meets the plane
        foot = at + along * direction
        patch = np.flatnonzero(np.einsum("ij,ij->i", xyz - foot, xyz - foot) <= PATCH**2)
        if len(patch) < MIN_PATCH:
            return
        points = xyz[patch]
        kept = np.ones(len(patch), dtype=bool)
        for _ in range(8):
            middle = points[kept].mean(axis=0)
            normal = np.linalg.svd(points[kept] - middle, full_matrices=False)[2][2]
            off = np.abs((points - middle) @ normal)
            kept = off <= max(FLAT, 2 * np.median(off))
        if normal @ direction < 0:
            normal = -normal
        cosine = float(normal @ direction)
        if kept.mean() < 0.65 or np.sqrt(np.mean(off[kept]**2)) > FLAT or cosine < np.cos(np.radians(MAX_SLANT)):
            return
        moved = float((middle - at) @ normal) / cosine
        if abs(moved) > 0.6:
            return
        settled = abs(moved - along) < 0.002
        along = moved
        if settled:
            break
    depth = (points[kept] - at) @ normal
    order = np.argsort(depth)
    gap = _front(depth[order], opacity[patch][kept][order])
    skin = depth[np.abs(depth - gap) <= 5 / 100]
    reading.update(gap=gap, roughness=float(np.std(skin)), by="normal", along=along, range=_spread(depth, gap),
                   slant=float(np.degrees(np.arccos(min(1, cosine)))))
    reading.pop("sparse", None)
    if len(patch) < SPARSE:
        reading["sparse"] = True


def _beside(xyz, at, direction, gap):
    """Whether what the probe read all lies to one side of the mounting line, as a rod past the edge of a deck."""
    delta = xyz - at
    distance = delta @ direction
    across = delta - np.outer(distance, direction)
    across = across[(np.abs(distance - gap) <= 0.10) & (np.einsum("ij,ij->i", across, across) <= 0.20**2)]
    middle = across.mean(axis=0)
    length = np.linalg.norm(middle)
    return length > BESIDE and float(np.percentile(across @ middle / length, 5)) > BESIDE


def _run(position, depth, opacity, start, half):
    """Follow one surface from a piece's middle to both of its ends. Returns the support's two edges and its depths."""
    edges, fronts = [0.0, 0.0], []
    for side in (-1, 1):
        last, reached = start, 0.0
        for k in range(int(np.ceil((half - 1e-9) / COLUMN))):
            near = k * COLUMN
            if near - reached > BRIDGE:
                break
            out = side * position
            column = np.flatnonzero((out >= near) & (out < min(near + COLUMN, half)) & (np.abs(depth - last) <= 0.10))
            if len(column) < COLUMN_SPLATS:
                continue
            column = column[np.argsort(depth[column])]
            front = _front(depth[column], opacity[column])
            if abs(front - last) > STEP:
                continue
            last = front
            fronts.append(front)
            reached = float(out[column][np.abs(depth[column] - front) <= STEP].max())
        edges[(side + 1) // 2] = reached
    return edges, fronts


def _support(xyz, opacity, points, direction, start):
    """How much of a flat back has the wall it hangs on behind it, following the wall outward from the middle."""
    at = {p["label"]: np.array(p["at"], dtype=float) for p in points}
    corners = ("top left", "top right", "bottom left", "bottom right")
    if not all(label in at for label in ("middle", *corners)):
        return None
    middle = at["middle"]
    right = (at["top right"] + at["bottom right"]) / 2 - middle
    up = (at["top left"] + at["top right"]) / 2 - middle
    w, h = np.linalg.norm(right), np.linalg.norm(up)
    if not w or not h:
        return None
    delta = xyz - middle
    x, y, depth = delta @ right / w, delta @ up / h, delta @ direction
    band = np.abs(y) <= h
    (left, end), fronts = _run(x[band], depth[band], opacity[band], start, w)
    if not fronts:
        return None
    band = (x >= -left) & (x <= end)
    (low, high), rows = _run(y[band], depth[band], opacity[band], start, h)
    if not rows:
        return None
    overhang = {side: float(value) for side, value in
                (("left", w - left), ("right", w - end), ("top", h - high), ("bottom", h - low)) if value > EDGE}
    width = left + end if "left" in overhang or "right" in overhang else 2 * w
    height = low + high if "top" in overhang or "bottom" in overhang else 2 * h
    beyond = [label for label in corners if any(side in label.split() for side in overhang)]
    return dict(overhang=overhang, backed=float(width * height / (4 * w * h)),
                backedGap=[float(min(fronts)), float(max(fronts))], beyond=beyond)


def _piece(item, world):
    contact = item["contact"]
    if "error" in contact:
        raise ValueError(contact["error"])
    mode, points = contact["mode"], contact["points"]
    result = dict(name=item["name"], mode=mode, points=[], gap=None)
    if mode == "free":
        return result
    if mode not in ("wall", "lie", "stand", "hang", "pin") or not points:
        raise ValueError("invalid mounting points for " + item["name"])
    direction = _direction(contact["dir"])
    behind = contact.get("behind")

    # Crop once for all the probes, including the longer ray behind a callout.
    centers = np.array([p["at"] for p in points], dtype=float)
    ends = [centers - 0.5 * direction, centers + 0.5 * direction]
    if behind:
        back = _direction(behind["dir"])
        ends.extend([behind["at"], behind["at"] + 3 * back])
    ends = np.vstack(ends)
    if not np.isfinite(ends).all():
        raise ValueError("nonfinite contact position")
    lo, hi = ends.min(axis=0) - 0.35, ends.max(axis=0) + 0.35
    keep = world["op"] > 0.5
    for axis, low, high in zip(("x", "h", "z"), lo, hi):
        keep &= (world[axis] >= low) & (world[axis] <= high)
    xyz = np.column_stack([world[k][keep] for k in ("x", "h", "z")])
    opacity = world["op"][keep]
    if behind:
        result["behind"] = _probe(xyz, opacity, behind["at"], back, 0, 3)["gap"]
    for p in points:
        at = np.array(p["at"], dtype=float)
        reading = _probe(xyz, opacity, at, direction)
        if reading["gap"] is not None and "surfaces" not in reading:
            _square(xyz, opacity, at, direction, reading)
            if (mode in ("hang", "stand") and abs(reading["gap"]) <= _limit(reading["roughness"])
                    and _beside(xyz, at, direction, reading["gap"])):
                reading = dict(gap=None, n=reading["n"], beside=True)
        if reading["gap"] is not None:
            reading["limit"] = _limit(reading["roughness"])
        result["points"].append(dict(label=p["label"], **reading))
    middle = result["points"][0]
    if mode == "wall" and middle["gap"] is not None:
        # With a pipe in front, follow whichever surface lies behind most of the piece.
        starts = middle.get("surfaces") or [middle.get("along", middle["gap"])]
        found = [_support(xyz, opacity, points, direction, start) for start in starts]
        support = max((s for s in found if s), key=lambda s: s["backed"], default=None)
        if support and support["overhang"]:
            for p in result["points"]:
                if p["label"] in support["beyond"]:
                    p["beyond"] = True  # what is behind this corner is not the piece's support
            del support["beyond"]
            result.update(support)
    measured = [p for p in result["points"] if p["gap"] is not None and "beyond" not in p]
    if measured:
        worst = max(measured, key=lambda p: abs(p["gap"]))
        result["worst"] = dict(label=worst["label"], gap=worst["gap"])
        if "overhang" in result:
            # The corners left are on one side only. The middle is where the piece was placed.
            chosen = [middle]
        else:
            chosen = measured if mode in ("wall", "lie") else [worst]
        result["gap"] = float(np.median([p["gap"] for p in chosen]))
        result["limit"] = _limit(np.median([p["roughness"] for p in chosen]))
        # How the reading was made, for the report.
        by = {p["by"] for p in chosen}
        result["by"] = by.pop() if len(by) == 1 else "mixed"
        if any("sparse" in p for p in chosen):
            result["sparse"] = True
            result["range"] = np.median([p["range"] for p in chosen], axis=0).tolist()
        if len(chosen) == 1 and chosen[0].get("slant", 0) >= 10:
            result["along"] = chosen[0]["along"]
    return result


def measure(items, world):
    results = []
    for item in items:
        if "contact" not in item:
            continue
        try:
            results.append(_piece(item, world))
        except Exception as error:
            results.append(dict(name=item["name"], error=str(error)))
    return results

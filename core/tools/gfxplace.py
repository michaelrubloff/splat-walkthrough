"""Signed clearances from a graphic's mounting points to the captured surfaces."""
import numpy as np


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
    result = dict(gap=gap, n=len(chosen), roughness=roughness)
    # Keep the signed candidates in probe order even when the closest one
    # is the first hit. A rod may have penetrated a slab or stopped at a pipe.
    if len(fronts) > 1:
        result["surfaces"] = [front for front, _ in fronts]
    # A pipe may be on the viewer's side of both the mounting point and the wall.
    closer = [front for front, _ in fronts if front < gap]
    if closer:
        result["inFront"] = abs(max(closer))
    return result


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
    lo, hi = ends.min(axis=0) - 0.2, ends.max(axis=0) + 0.2
    keep = world["op"] > 0.5
    for axis, low, high in zip(("x", "h", "z"), lo, hi):
        keep &= (world[axis] >= low) & (world[axis] <= high)
    xyz = np.column_stack([world[k][keep] for k in ("x", "h", "z")])
    opacity = world["op"][keep]
    if behind:
        result["behind"] = _probe(xyz, opacity, behind["at"], back, 0, 3)["gap"]
    for p in points:
        result["points"].append(dict(label=p["label"], **_probe(xyz, opacity, p["at"], direction)))
    measured = [p for p in result["points"] if p["gap"] is not None]
    if measured:
        worst = max(measured, key=lambda p: abs(p["gap"]))
        result["worst"] = dict(label=worst["label"], gap=worst["gap"])
        if mode in ("wall", "lie"):
            result["gap"] = float(np.median([p["gap"] for p in measured]))
            roughness = float(np.median([p["roughness"] for p in measured]))
        else:
            result["gap"], roughness = worst["gap"], worst["roughness"]
        result["limit"] = max(0.03, 2 * roughness)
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

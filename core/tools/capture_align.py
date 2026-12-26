"""Does a capture (its cameras and sparse points) lie on the scan? Seven checks, each with its number and its limit.

A module for tools/capture.py, not a command. Input is arrays, so it knows nothing of a project:

  scan = Scan(solid, unit)          the scan's solid splats (N x 3, opacity over 0.5, the PLY's own frame); unit is
                                    meters per PLY unit
  best_turn(model, scan)            identity or the right-angle turn that lies closest, and the table of all of them
  check(model, scan, fit)           the report: state, size, and each check's result, numbers and limits
  spread(images, count)             images spread over position and direction, every camera represented

A fit takes the capture's frame to the PLY's: ply = scale * turn @ x + shift.

What the checks prove: the poses, the lens, the sightings and the scan agree. What they cannot: that a photo FILE is
the one that was solved. No photo is opened here, so a file swapped for another of the same name passes.
"""
import itertools
import os
import sys
from collections import namedtuple

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_poses as poses  # noqa: E402

Fit = namedtuple("Fit", "scale turn shift")
IDENTITY = Fit(1.0, np.eye(3), np.zeros(3))

# Every limit in one place. "Size" is the diagonal between the 5th and 95th percentiles of the sparse points.
LIMITS = {
    "parsing": {"medianPx": 2.0, "photoPx": 4.0, "photoShare": 0.95},
    "distance": {"ofSize": 0.003, "timesBetter": 3.0, "closer": 1.5},  # closer: how much makes another way the better one
    "refit": {"moveOfSize": 0.001, "turnDeg": 0.25, "scale": 0.005},
    "nudge": {"times": 1.3},
    "repeat": {"times": 1.5},
    "cameras": {"insideShare": 0.95},
    "views": {"winShare": 7 / 8, "margin": 0.15},
}
NUDGE = {"shiftOfSize": 0.005, "turnDeg": 1.0, "scale": 0.02}
SAMPLE, FEW, TOO_FEW = 20000, 500, 200
# The refit keeps the closest 95% of the pairs within reach. Keeping 70% dropped the few walls that hold one direction
# of a plain room, and it then missed a 0.10 m shift there; on a real capture both give the same answer.
KEEP = 0.95
BLOCK = 1 << 18


class Scan:
    def __init__(self, solid, unit=1.0):
        self.solid = np.asarray(solid, float).reshape(-1, 3)
        self.unit = float(unit)
        self.tree = cKDTree(self.solid, balanced_tree=False, compact_nodes=False)

    def nearest(self, xyz, within=np.inf):
        """(distance, row) of the nearest solid splat to each point; the distance is infinite past `within`."""
        # Threads cost more than they save on few points: ten times slower on a busy machine.
        workers = min(8, os.cpu_count() or 1) if len(xyz) > 50000 else 1
        return self.tree.query(xyz, workers=workers, distance_upper_bound=within)

    def distance(self, xyz, within=np.inf):
        return self.nearest(xyz, within)[0]


def place(fit, xyz):
    return fit.scale * (np.asarray(xyz, float) @ fit.turn.T) + fit.shift


def compose(outer, inner):
    return Fit(outer.scale * inner.scale, outer.turn @ inner.turn, outer.scale * (outer.turn @ inner.shift) + outer.shift)


def _median(values):
    return float(np.median(values)) if len(values) else float("inf")


def _score(distances):
    """The median and the 80th percentile. In a room full of detail the median answers a small shift; in a plain room
    only the wall that is moved off does, which the median hides and the 80th percentile shows."""
    return np.percentile(distances, [50, 80])


def _times(score, own):
    return float((score / np.maximum(own, 1e-300)).max())


def sample_points(points):
    """(the points used, the fewest sightings among them), or (None, 0) when there are too few to judge by."""
    if points is None:
        return None, 0
    for least in (3, 2):
        chosen = np.flatnonzero(points.sightings >= least)
        if len(chosen) >= (FEW if least == 3 else TOO_FEW):
            if len(chosen) > SAMPLE:
                chosen = np.sort(np.random.default_rng(1).choice(chosen, SAMPLE, replace=False))
            return points.xyz[chosen], least
    return None, 0


def size_of(xyz):
    lo, hi = np.percentile(xyz, [5, 95], axis=0)
    return float(np.linalg.norm(hi - lo))


# ---- the right-angle turns ----

def _turns():
    """The 24 right-angle turns, identity first."""
    out = []
    for order in itertools.permutations(range(3)):
        for signs in itertools.product((1, -1), repeat=3):
            m = np.eye(3)[list(order)] * np.array(signs)[:, None]
            if np.linalg.det(m) > 0:
                out.append(m)
    return sorted(out, key=lambda m: not np.array_equal(m, np.eye(3)))


TURNS = _turns()
MIRROR = np.diag([-1.0, 1.0, 1.0])


def turn_scores(xyz, scan, fit=IDENTITY):
    """Median distance for each right-angle turn put before `fit` (its own place first), and for the mirrored ones."""
    return tuple([_median(scan.distance(place(fit, xyz @ (t @ m).T))) for t in TURNS] for m in (np.eye(3), MIRROR))


def best_turn(model, scan):
    """(fit, name, scores): identity unless another right-angle turn lies clearly closer: in a place that looks the same
    after a turn, chance decides which is a little closer. Mirrored turns are never taken."""
    xyz, _ = sample_points(model.points)
    if xyz is None:
        return IDENTITY, "identity", []
    scores, _ = turn_scores(xyz, scan)
    k = int(np.argmin(scores))
    if scores[0] <= LIMITS["distance"]["closer"] * scores[k]:
        k = 0
    return Fit(1.0, TURNS[k], np.zeros(3)), "turn" if k else "identity", scores


# ---- the checks ----

def _pairs(model):
    """Each image's sightings that have a sparse point: (indices into the image's list, rows of points)."""
    order = np.argsort(model.points.ids)
    ids = model.points.ids[order]
    for i in model.images:
        at = np.minimum(np.searchsorted(ids, i.point_ids), len(ids) - 1)
        known = np.flatnonzero(ids[at] == i.point_ids)
        yield i, known, order[at[known]]


def _parsing(model):
    per_photo = []
    for i, seen, rows in _pairs(model):
        if len(seen):
            xy, ok = poses.project(model.cameras[i.camera], poses.to_camera(i, model.points.xyz[rows]), inside=False)
            error = np.linalg.norm(xy - i.xy[seen], axis=1)
            per_photo.append(_median(np.where(ok, error, np.inf)))
    if not per_photo:
        return None
    limit, per_photo = LIMITS["parsing"], np.array(per_photo)
    share = float((per_photo < limit["photoPx"]).mean())
    median = _median(per_photo)
    return (median <= limit["medianPx"] and share >= limit["photoShare"],
            {"medianPx": median, "worstPx": float(per_photo.max()), "photoShare": share, "photos": len(per_photo)})


def _distance(xyz, scan, fit, size):
    plain, mirrored = turn_scores(xyz, scan, fit)
    own, other, mirror = plain[0], min(plain[1:]), min(mirrored)
    limit = LIMITS["distance"]
    times = other / own if own else float("inf")
    near = own <= limit["ofSize"] * size
    good = near and times >= limit["timesBetter"] and mirror >= own
    return (good,
            {"median": own, "ofSize": own / size if size else float("inf"), "nextTurn": other, "timesBetter": times, "mirrored": mirror,
             "looksMirrored": mirror < own, "alike": near and not good and own <= limit["closer"] * min(other, mirror)})


def _similarity(a, b):
    """The scale, turn and shift that take points a closest to points b (never a mirror)."""
    ma, mb = a.mean(0), b.mean(0)
    u, s, vt = np.linalg.svd((b - mb).T @ (a - ma) / len(a))
    d = np.array([1, 1, np.sign(np.linalg.det(u @ vt)) or 1])
    turn = u @ np.diag(d) @ vt
    scale = float((s * d).sum() / max(((a - ma) ** 2).sum(1).mean(), 1e-300))
    return Fit(scale, turn, mb - scale * (turn @ ma))


def refit(xyz, scan, fit, size, steps=60):
    """Trimmed nearest-point steps from `fit`: (new fit, whether it settled)."""
    reach = min(0.5 / scan.unit, 0.025 * size)
    now = fit
    for _ in range(steps):
        at = place(now, xyz)
        d, k = scan.nearest(at, reach)
        near = np.flatnonzero(d < reach)
        if len(near) < TOO_FEW // 2:
            return now, False
        near = near[np.argsort(d[near], kind="stable")[:max(int(KEEP * len(xyz)), TOO_FEW // 2)]]
        step = _similarity(at[near], scan.solid[k[near]])
        now = compose(step, now)
        if _median(np.linalg.norm(place(now, xyz) - at, axis=1)) < 1e-5 * size:
            return now, True
    return now, False


def _change(xyz, old, new):
    move = _median(np.linalg.norm(place(new, xyz) - place(old, xyz), axis=1))
    turn = new.turn @ old.turn.T
    skew = np.array([turn[2, 1] - turn[1, 2], turn[0, 2] - turn[2, 0], turn[1, 0] - turn[0, 1]])
    return move, float(np.degrees(np.arctan2(np.linalg.norm(skew) / 2, (np.trace(turn) - 1) / 2))), new.scale / old.scale


def _refit(xyz, scan, fit, size):
    new, settled = refit(xyz, scan, fit, size)
    move, turn, scale = _change(xyz, fit, new)
    limit = LIMITS["refit"]
    return (settled and move <= limit["moveOfSize"] * size and turn <= limit["turnDeg"]
            and abs(scale - 1) <= limit["scale"],
            {"move": move, "moveOfSize": move / size, "turnDeg": turn, "scale": scale, "settled": settled}), new


def _about(axis, degrees):
    a = np.radians(degrees)
    i, j = (axis + 1) % 3, (axis + 2) % 3
    m = np.eye(3)
    m[i, i] = m[j, j] = np.cos(a)
    m[j, i], m[i, j] = np.sin(a), -np.sin(a)
    return m


def _nudge(xyz, scan, fit, size):
    at = place(fit, xyz)
    own, middle = _score(scan.distance(at)), np.median(at, axis=0)
    times = {}
    for sign, way in ((1, "+"), (-1, "-")):
        for axis, name in enumerate("xyz"):
            shifted = at + np.eye(3)[axis] * sign * NUDGE["shiftOfSize"] * size
            turned = (at - middle) @ _about(axis, sign * NUDGE["turnDeg"]).T + middle
            times[f"shift {way}{name}"] = _times(_score(scan.distance(shifted)), own)
            times[f"turn {way}{name}"] = _times(_score(scan.distance(turned)), own)
        scaled = (at - middle) * (1 + sign * NUDGE["scale"]) + middle
        times[f"scale {way}"] = _times(_score(scan.distance(scaled)), own)
    weakest = min(times, key=times.get)
    return times[weakest] >= LIMITS["nudge"]["times"], {"times": times[weakest], "weakest": weakest}


def _repeat(xyz, scan, fit, size):
    """Look for another place along the level plane (the two longest spreads) that fits about as well."""
    at = place(fit, xyz)
    own = _score(scan.distance(at))
    _, _, axes = np.linalg.svd(at - at.mean(0), full_matrices=False)
    few = at[np.linspace(0, len(at) - 1, min(len(at), 400)).astype(int)]
    half = 25  # shifts to a quarter of the size, 1% apart
    steps = np.arange(-half, half + 1) * 0.01 * size
    across = (few[None] + steps[:, None, None] * axes[1]).reshape(-1, 3)
    # Only near misses matter, and a search that may stop at 2.5% of the size is many times faster.
    grid = np.array([np.median(scan.distance(across + a * axes[0], 0.025 * size).reshape(len(steps), -1), axis=1)
                     for a in steps])
    wide = np.pad(grid, 1, constant_values=np.inf)
    around = np.min([wide[1 + i:1 + i + len(steps), 1 + j:1 + j + len(steps)]
                     for i in (-1, 0, 1) for j in (-1, 0, 1) if i or j], axis=0)
    found = [(grid[i, j], i, j) for i, j in np.argwhere((grid <= around) & np.isfinite(grid))
             if max(abs(i - half), abs(j - half)) > 1]
    times, moved = float("inf"), 0.0
    some = xyz[np.linspace(0, len(xyz) - 1, min(len(xyz), 1500)).astype(int)]
    for _, i, j in sorted(found)[:5]:
        rival = Fit(fit.scale, fit.turn, fit.shift + steps[i] * axes[0] + steps[j] * axes[1])
        rival, _ = refit(some, scan, rival, size)
        away = _median(np.linalg.norm(place(rival, xyz) - at, axis=1))
        score = _times(_score(scan.distance(place(rival, xyz))), own)
        if away > 0.01 * size and score < times:
            times, moved = score, away
    return times >= LIMITS["repeat"]["times"], {"times": times, "away": moved}


def camera_centres(model, fit):
    return place(fit, np.array([poses.centre(i) for i in model.images]))


def _cameras(model, scan, fit, size):
    at = camera_centres(model, fit)
    lo, hi = np.percentile(scan.solid, [0.5, 99.5], axis=0) + np.array([[-0.15], [0.15]]) * size  # open ground has no top
    inside = float(((at >= lo) & (at <= hi)).all(1).mean())
    near = scan.distance(at)
    order = np.argsort(near, kind="stable")
    close = [model.images[k].name for k in order[:5] if near[k] * scan.unit < 0.25]
    return inside >= LIMITS["cameras"]["insideShare"], {
        "insideShare": inside, "nearest": float(near.min()), "nearCount": int((near * scan.unit < 0.25).sum()),
        "near": close}


def spread(images, count, centres=None, allowed=None):
    """Indices of `count` images spread over position and direction, taking the cameras in turn. Same input, same
    choice."""
    centres = np.array([poses.centre(i) for i in images]) if centres is None else centres
    ahead = np.array([poses.to_world(i)[:, 2] for i in images])
    reach = max(float(np.linalg.norm(np.ptp(centres, axis=0))), 1e-9)
    where = np.concatenate([centres / reach, 0.5 * ahead], 1)
    left = {}
    for k in range(len(images)) if allowed is None else allowed:
        left.setdefault(images[k].camera, []).append(int(k))
    chosen, far = [], np.full(len(images), np.inf)
    cameras = itertools.cycle(sorted(left))
    while len(chosen) < count and any(left.values()):
        mine = left[next(cameras)]
        if not mine:
            continue
        k = max(mine, key=lambda j: (far[j], -j))
        mine.remove(k)
        chosen.append(k)
        far = np.minimum(far, np.linalg.norm(where - where[k], axis=1))
    return chosen


def depth_picture(camera, image, fit, scan, long_side=480):
    """Distance to the nearest solid splat per pixel, in the capture's units, through the photo's own lens."""
    shrink = long_side / max(camera.width, camera.height)
    w, h = max(1, round(camera.width * shrink)), max(1, round(camera.height * shrink))
    out = np.full(w * h, np.inf)
    for a in range(0, len(scan.solid), BLOCK):
        there = poses.to_camera(image, ((scan.solid[a:a + BLOCK] - fit.shift) / fit.scale) @ fit.turn)
        far = np.linalg.norm(there, axis=1)
        xy, ok = poses.project(camera, there)
        ok &= far * fit.scale * scan.unit >= 0.15
        x = np.minimum((xy[ok, 0] * shrink).astype(int), w - 1)
        y = np.minimum((xy[ok, 1] * shrink).astype(int), h - 1)
        np.minimum.at(out, y * w + x, far[ok])
    return out.reshape(h, w), shrink


def _agreement(depth, shrink, xy, far):
    """The share of sightings at whose spot (3 x 3 pixels) the depth picture has a splat within 5% of the distance."""
    h, w = depth.shape
    wide = np.pad(depth, 1, constant_values=np.inf)
    x = np.clip((xy[:, 0] * shrink).astype(int), 0, w - 1) + 1
    y = np.clip((xy[:, 1] * shrink).astype(int), 0, h - 1) + 1
    good = np.zeros(len(xy), bool)
    for i, j in itertools.product((-1, 0, 1), repeat=2):
        good |= np.abs(wide[y + i, x + j] - far) <= 0.05 * far
    return float(good.mean())


def views(model, scan, fit, count=8):
    """For `count` photos: (name, the share for its own sightings, the best share for another photo's)."""
    usable, seen = [], {}
    for k, (image, rows, points) in enumerate(_pairs(model)):
        often = model.points.sightings[points] >= 3
        if often.sum() >= 50:
            xyz = model.points.xyz[points[often]]
            seen[k] = (image.xy[rows[often]], np.linalg.norm(poses.to_camera(image, xyz), axis=1))
            usable.append(k)
    chosen = spread(model.images, count, allowed=usable)
    by_camera = {}
    for k in sorted(usable, key=lambda k: model.images[k].name):
        by_camera.setdefault(model.images[k].camera, []).append(k)
    out = []
    for k in chosen:
        image = model.images[k]
        camera = model.cameras[image.camera]
        depth, shrink = depth_picture(camera, image, fit, scan)
        line = by_camera[image.camera]
        at = line.index(k)
        others = set(chosen[:8] if len(chosen) > 8 else chosen) | {line[(at + n) % len(line)] for n in (1, 5)}
        wrong = [_agreement(depth, shrink, *seen[j]) for j in sorted(others - {k})]
        out.append((image.name, _agreement(depth, shrink, *seen[k]), max(wrong, default=float("nan"))))
    return out


def _views(model, scan, fit):
    rows = views(model, scan, fit)
    if len(rows) < 3:
        return None
    limit = LIMITS["views"]
    margins = [own - wrong for _, own, wrong in rows]
    wins = sum(m >= limit["margin"] for m in margins)
    return wins >= int(np.ceil(limit["winShare"] * len(rows))), {
        "wins": wins, "of": len(rows), "ahead": sum(m > 0 for m in margins), "own": [own for _, own, _ in rows], "wrong": [w for _, _, w in rows]}


def check(model, scan, fit):
    """(report, the refitted place). The state is aligned, ambiguous, failed or unchecked."""
    xyz, least = sample_points(model.points)
    results, new = {}, None
    if xyz is None:
        nothing = "no sparse points" if model.points is None else "too few sparse points"
        results = {name: None for name in LIMITS}
        results["cameras"] = _cameras(model, scan, fit, size_of(scan.solid))
        size = 0.0
    else:
        nothing = "too few sightings"
        size = size_of(place(fit, xyz))
        results["parsing"] = _parsing(model)
        results["distance"] = _distance(xyz, scan, fit, size)
        results["refit"], new = _refit(xyz, scan, fit, size)
        results["nudge"] = _nudge(xyz, scan, fit, size)
        results["repeat"] = _repeat(xyz, scan, fit, size)
        results["cameras"] = _cameras(model, scan, fit, size)
        results["views"] = _views(model, scan, fit)
    checks = {}
    for name, limit in LIMITS.items():
        got = results[name]
        checks[name] = {"result": "not possible" if got is None else "pass" if got[0] else "fail",
                        **({"why": nothing} if got is None else got[1]), "limits": dict(limit)}
    failed = {name for name in checks if checks[name]["result"] == "fail"}
    # Another place fits as well: nudge and repeat say so, or distance when the place looks the same after a turn or in
    # a mirror. The photos look alike there too (views is then only short of its margin). The other checks cannot decide
    # for distance: in a room with its origin at the middle, the wrong half turn passes them all. Any other failure
    # means that this place is wrong.
    alike = {"nudge", "repeat"} | ({"distance"} if checks["distance"].get("alike") else set())
    if failed & alike and checks["views"].get("ahead", 0) >= LIMITS["views"]["winShare"] * checks["views"].get("of", 1):
        alike.add("views")
    state = ("ambiguous" if failed and failed <= alike else "failed" if failed
             else "unchecked" if any(c["result"] == "not possible" for c in checks.values()) else "aligned")
    return {"state": state, "size": size, "points": 0 if xyz is None else len(xyz), "leastSightings": least,
            "checks": checks}, new

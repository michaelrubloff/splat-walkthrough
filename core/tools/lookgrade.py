"""Fit a grade to a reference picture, and apply one. Used by tools/reflook.py; it has no command of its own.

`apply_grade` is src/fxMath.ts gradeFormula in numpy; a test holds the two together. `fit_grade` solves for the whole
grade. Restraint is left to `amount`: a perfect match of the numbers makes a flat picture.
"""
import numpy as np

from lookstats import LUMA, SAMPLES, luma, sample

KNEE = 0.02  # src/fxMath.ts FX_GRADE
CHROMA_MAX = 2
SETTLE = 8
NODES = np.arange(9) / 8
STEEPEST = 3 / 8  # between two points of the tone curve: three times the input
SHIFT_MAX = 0.25
FEW = 0.05  # a tone range with less of a picture than this is pulled toward no change
ROUNDS = 12
SHIFTS = ("shadows", "mids", "highlights")
NEUTRAL = {"amount": 1, "tone": NODES.tolist(), "saturation": 1, "shadows": [0, 0, 0], "mids": [0, 0, 0], "highlights": [0, 0, 0]}


def _weights(y):
    return np.stack([(1 - y) ** 2, 2 * y * (1 - y), y ** 2], axis=-1)


def apply_grade(colors, grade, weight=1):
    """Grade an array of colors (any shape, the last axis is RGB)."""
    c = np.asarray(colors, dtype=float)
    b = np.clip(c, 0, 1)
    y = luma(b)
    d = np.interp(y, NODES, np.asarray(grade["tone"], dtype=float) - NODES)
    u = y + d
    chroma = grade["saturation"] * np.minimum(CHROMA_MAX, (u + KNEE) / (y + KNEE)) - 1
    edge = np.minimum(1, 8 * np.minimum(u, 1 - u))
    shifts = np.array([grade[name] for name in SHIFTS], dtype=float)
    shifts = shifts - (shifts @ LUMA)[:, None]
    g = b + d[..., None] + (b - y[..., None]) * chroma[..., None] + edge[..., None] * (_weights(u) @ shifts)
    change = (np.clip(g, 0, 1) - b) * grade["amount"] * weight
    return c + change - (c - b) * np.minimum(1, SETTLE * np.abs(change))


def _tone(still, reference):
    """Match the brightness quantiles and read the match at the nine points of the curve."""
    at = np.linspace(0, 1, 257)
    x, target = np.quantile(still, at), np.quantile(reference, at)
    # The ends of a picture are a few stray pixels. Outside them the curve runs on straight, so that a range the
    # still does not have invents nothing.
    lo, hi = np.quantile(still, [0.005, 0.995])
    inside = (x >= lo) & (x <= hi)
    x, target = x[inside], target[inside]
    x, group = np.unique(x, return_inverse=True)
    target = np.bincount(group, target) / np.bincount(group)

    def slope(a, b):  # toward black or toward white, whichever is gentler: 1 when nothing changes
        return min(b / a if a > 0 else np.inf, (1 - b) / (1 - a) if a < 1 else np.inf)

    first, last = (x[0], target[0]), (x[-1], target[-1])
    tone = np.interp(NODES, x, target)
    below, above = NODES < first[0], NODES > last[0]
    tone[below] = first[1] - (first[0] - NODES[below]) * slope(*first)
    tone[above] = last[1] + (NODES[above] - last[0]) * slope(*last)
    # Never falling and never too steep, held at the still's middle brightness.
    steps = np.clip(np.diff(tone), 0, STEEPEST)
    curve = np.concatenate([[0], np.cumsum(steps)])
    middle = np.median(still)
    curve += np.interp(middle, NODES, tone) - np.interp(middle, NODES, curve)
    return np.clip(curve, 0, 1)


def _color(pixels):
    """Share and average tint of each tone range, and how far the colors spread around those averages."""
    y = luma(pixels)
    tint = pixels - y[:, None]
    w = _weights(y)
    share = w.mean(axis=0)
    means = (w.T @ tint) / np.maximum(w.sum(axis=0), 1e-9)[:, None]
    spread = sum((w[:, k] * ((tint - means[k]) ** 2).sum(axis=1)).mean() for k in range(3))
    return share, means, float(np.sqrt(spread))


def pool(stills):
    """The stills' pixels with equal weight, in an order that does not depend on the order of the stills."""
    pixels = np.concatenate([sample(p, SAMPLES) for p in stills])
    return pixels[np.lexsort(pixels.T)]


def fit_grade(stills, reference):
    """(grade, warnings) that moves the stills' pixels toward the reference's. Each is an array of RGB rows."""
    still, reference = pool(stills), sample(reference, SAMPLES)
    warnings = []
    grade = {**NEUTRAL, "tone": np.round(_tone(luma(still), luma(reference)), 3).tolist()}
    want_share, want, want_spread = _color(reference)
    saturation, shifts = 1.0, np.zeros((3, 3))
    colorless = _color(still)[2] < 0.004
    if colorless:
        warnings.append("The stills have almost no color of their own, so color strength was left as it is.")
    if luma(reference).std() < 0.02:
        warnings.append("The reference has almost no light and dark in it. The result will read as a flat filter.")
    trust = None
    for _ in range(ROUNDS):
        # Measure the graded picture as the reference is measured, so that clipping is in both.
        out = apply_grade(still, {**grade, "saturation": saturation, **dict(zip(SHIFTS, shifts))})
        share, _, spread = _color(out)
        if not colorless and spread > 1e-6:
            saturation = float(np.clip(saturation * want_spread / spread, 0, 2))
            out = apply_grade(still, {**grade, "saturation": saturation, **dict(zip(SHIFTS, shifts))})
        share, means, _ = _color(out)
        if trust is None:
            trust = np.clip(np.minimum(share, want_share) / FEW, 0, 1)
        # How much each range's shift moves each range's average, then a small least-squares step.
        u = np.clip(luma(out), 0, 1)
        w = _weights(u)
        edge = np.minimum(1, 8 * np.minimum(u, 1 - u))
        moves = (w.T @ (w * edge[:, None])) / np.maximum(w.sum(axis=0), 1e-9)[:, None]
        pull = 1e-4 + 0.05 * (1 - trust)
        left = moves.T @ (trust[:, None] * moves) + np.diag(pull)
        right = moves.T @ (trust[:, None] * (want - means)) - pull[:, None] * shifts
        shifts = np.clip(shifts + np.linalg.solve(left, right), -SHIFT_MAX, SHIFT_MAX)
        shifts -= (shifts @ LUMA)[:, None]
    if saturation > 1.8:
        warnings.append("Color strength is near its limit. Look for colored speckle in dark areas.")
    grade["saturation"] = round(saturation, 3) + 0.0
    for name, shift in zip(SHIFTS, shifts):
        grade[name] = (np.round(shift, 3) + 0.0).tolist()
    return grade, warnings

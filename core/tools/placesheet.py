"""Measure a scan's dominant colors, brightness, color temperature, main light direction and whites,
and write them into src/place.json under "measured" (keeping every other field).

usage: python -I tools/placesheet.py [--place <name|index>]
"""
import argparse
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene  # noqa: E402


SH_C0 = 0.2820948
MIN_OPACITY = 0.5
MAX_SAMPLES = 200_000
LUMA_WEIGHTS = np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)
SRGB_TO_XYZ = np.array([
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0722050],
    [0.0193339, 0.1191920, 0.9503041],
], dtype=np.float64)


def srgb_to_linear(rgb):
    return np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)


def rgb_to_hex(rgb):
    r, g, b = np.clip(np.rint(rgb * 255.0), 0, 255).astype(int)
    return f"#{r:02x}{g:02x}{b:02x}"


def estimate_palette(col, op, k=6, merge_dist=0.05):
    """Opacity-weighted k-means over opaque splats, returned as six #rrggbb strings most common first."""
    if len(col) > MAX_SAMPLES:
        step = max(1, len(col) // MAX_SAMPLES)
        col = col[::step]
        op = op[::step]

    rng = np.random.default_rng(0)
    w_sum = float(op.sum())
    centers = np.empty((k, 3), dtype=np.float64)
    first = int(rng.choice(len(col), p=op / w_sum))
    centers[0] = col[first]

    min_d2 = np.sum((col - centers[0]) ** 2, axis=1)
    for c in range(1, k):
        probs = op * min_d2
        total = float(probs.sum())
        if total <= 1e-12:
            centers[c] = centers[0]
        else:
            idx = int(rng.choice(len(col), p=probs / total))
            centers[c] = col[idx]
            d2 = np.sum((col - centers[c]) ** 2, axis=1)
            min_d2 = np.minimum(min_d2, d2)

    labels = np.zeros(len(col), dtype=np.int32)
    d2 = np.empty((len(col), k), dtype=np.float64)
    for _ in range(25):
        for j in range(k):
            diff = col - centers[j]
            d2[:, j] = np.einsum("ij,ij->i", diff, diff)
        labels = np.argmin(d2, axis=1)
        next_centers = centers.copy()
        for j in range(k):
            mask = labels == j
            wj = float(op[mask].sum())
            if wj > 0.0:
                next_centers[j] = (op[mask] @ col[mask]) / wj
        shift = float(np.max(np.abs(next_centers - centers)))
        centers = next_centers
        if shift < 1e-4:
            break

    weights = np.array([float(op[labels == j].sum()) for j in range(k)], dtype=np.float64)
    order = np.argsort(-weights, kind="stable")

    # Collapse near-identical clusters so a scene with fewer than k distinct hues keeps
    # distinct dominant colors at the front of the palette.
    kept_centers = []
    kept_weights = []
    extras = []
    for idx in order:
        c = centers[idx]
        w = float(weights[idx])
        if w <= 0.0:
            extras.append(c)
            continue
        merged = False
        for i, kc in enumerate(kept_centers):
            if float(np.linalg.norm(c - kc)) < merge_dist:
                total_w = kept_weights[i] + w
                kept_centers[i] = (kc * kept_weights[i] + c * w) / total_w
                kept_weights[i] = total_w
                extras.append(c)
                merged = True
                break
        if not merged:
            kept_centers.append(c)
            kept_weights.append(w)

    final_order = np.argsort(-np.array(kept_weights, dtype=np.float64), kind="stable")
    ordered = [kept_centers[i] for i in final_order] + extras
    return [rgb_to_hex(c) for c in ordered[:k]]


def estimate_brightness(col, op):
    """Opacity-weighted mean Rec. 709 luminance in [0, 1]."""
    lum = col @ LUMA_WEIGHTS
    val = float(np.dot(lum, op) / op.sum())
    return round(float(np.clip(val, 0.0, 1.0)), 4)


def _planckian_uv(temps):
    # Kang et al. (2002) cubic spline for the Planckian locus across 1667 K .. 25000 K.
    t = temps.astype(np.float64)
    x = np.where(
        t <= 4000.0,
        -0.2661239e9 / (t ** 3) - 0.2343589e6 / (t ** 2) + 0.8776956e3 / t + 0.179910,
        -3.0258469e9 / (t ** 3) + 2.1070379e6 / (t ** 2) + 0.2226347e3 / t + 0.240390,
    )
    y = np.where(
        t <= 2222.0,
        -1.1063814 * (x ** 3) - 1.34811020 * (x ** 2) + 2.18555832 * x - 0.20219683,
        np.where(
            t <= 4000.0,
            -0.9549476 * (x ** 3) - 1.37418593 * (x ** 2) + 2.09137015 * x - 0.16748867,
            3.0817580 * (x ** 3) - 5.87338670 * (x ** 2) + 3.75112997 * x - 0.37001483,
        ),
    )
    denom = -2.0 * x + 12.0 * y + 3.0
    return 4.0 * x / denom, 6.0 * y / denom


def estimate_kelvin(col, op):
    """Gray-world color temperature estimate in Kelvin, rounded to 100 K."""
    if len(col) > MAX_SAMPLES:
        step = max(1, len(col) // MAX_SAMPLES)
        col = col[::step]
        op = op[::step]
    lin = srgb_to_linear(col)
    mean_lin = (op @ lin) / op.sum()
    xyz = SRGB_TO_XYZ @ mean_lin
    total = float(xyz.sum())
    if total <= 1e-9:
        return 6500
    x, y = float(xyz[0] / total), float(xyz[1] / total)
    denom = -2.0 * x + 12.0 * y + 3.0
    if abs(denom) <= 1e-9:
        return 6500
    u, v = 4.0 * x / denom, 6.0 * y / denom
    temps = np.arange(1700, 15100, 100, dtype=np.float64)
    pu, pv = _planckian_uv(temps)
    best = int(np.argmin((pu - u) ** 2 + (pv - v) ** 2))
    return int(temps[best])


def _shortest_axis_normals(d, prop_idx, rows, rot_mat):
    """World-space unit normal for each selected splat (its shortest scale axis rotated by rot_* and scene rot)."""
    scales = np.stack([d[rows, prop_idx[f"scale_{i}"]] for i in range(3)], axis=1)
    axis = np.argmin(scales, axis=1)

    qw = d[rows, prop_idx["rot_0"]].astype(np.float64)
    qx = d[rows, prop_idx["rot_1"]].astype(np.float64)
    qy = d[rows, prop_idx["rot_2"]].astype(np.float64)
    qz = d[rows, prop_idx["rot_3"]].astype(np.float64)
    norm = np.sqrt(qw * qw + qx * qx + qy * qy + qz * qz)
    bad = norm <= 1e-12
    norm = np.where(bad, 1.0, norm)
    qw = np.where(bad, 1.0, qw / norm)
    qx = np.where(bad, 0.0, qx / norm)
    qy = np.where(bad, 0.0, qy / norm)
    qz = np.where(bad, 0.0, qz / norm)

    n = np.empty((len(rows), 3), dtype=np.float64)
    m0 = axis == 0
    if m0.any():
        n[m0, 0] = 1.0 - 2.0 * (qy[m0] ** 2 + qz[m0] ** 2)
        n[m0, 1] = 2.0 * (qx[m0] * qy[m0] + qw[m0] * qz[m0])
        n[m0, 2] = 2.0 * (qx[m0] * qz[m0] - qw[m0] * qy[m0])
    m1 = axis == 1
    if m1.any():
        n[m1, 0] = 2.0 * (qx[m1] * qy[m1] - qw[m1] * qz[m1])
        n[m1, 1] = 1.0 - 2.0 * (qx[m1] ** 2 + qz[m1] ** 2)
        n[m1, 2] = 2.0 * (qy[m1] * qz[m1] + qw[m1] * qx[m1])
    m2 = axis == 2
    if m2.any():
        n[m2, 0] = 2.0 * (qx[m2] * qz[m2] + qw[m2] * qy[m2])
        n[m2, 1] = 2.0 * (qy[m2] * qz[m2] - qw[m2] * qx[m2])
        n[m2, 2] = 1.0 - 2.0 * (qx[m2] ** 2 + qy[m2] ** 2)

    return n @ rot_mat.T


def orient_normals(pw, nw):
    """Resolve 3DGS +-n sign ambiguity using each normal's dominant direction alone.

    - Mostly vertical normals (|ny| >= 0.7): oriented by height alone relative to the scan's
      vertical midpoint (floors face +Y, ceilings/canopies face -Y), so horizontal distance
      along a long street cannot leak in and flip tilted floor splats.
    - Non-vertical normals (|ny| < 0.7): oriented in the horizontal (x, z) plane alone toward
      the nearest point on the medial-axis segment along the scan's 2D PCA principal axis
      (center line of a street, center point of a square room).
    """
    y_mid = 0.5 * (float(np.percentile(pw[:, 1], 5)) + float(np.percentile(pw[:, 1], 95)))
    vert = np.abs(nw[:, 1]) >= 0.7
    flip_vert = np.where(pw[:, 1] <= y_mid, nw[:, 1] < 0.0, nw[:, 1] > 0.0)

    xz = pw[:, [0, 2]]
    lo = np.percentile(xz, 5, axis=0)
    hi = np.percentile(xz, 95, axis=0)
    inlier = (xz[:, 0] >= lo[0]) & (xz[:, 0] <= hi[0]) & (xz[:, 1] >= lo[1]) & (xz[:, 1] <= hi[1])
    pts = xz[inlier] if int(inlier.sum()) >= 10 else xz
    d_in = pts - pts.mean(axis=0)
    cov = (d_in.T @ d_in) / max(len(d_in), 1)
    _, evecs = np.linalg.eigh(cov)
    axis_u = evecs[:, 1]  # long horizontal direction (unit)
    axis_v = evecs[:, 0]  # transverse horizontal direction (unit)

    t = xz @ axis_u
    s = xz @ axis_v
    t_lo, t_hi = float(np.percentile(t, 5)), float(np.percentile(t, 95))
    s_lo, s_hi = float(np.percentile(s, 5)), float(np.percentile(s, 95))
    t_mid = 0.5 * (t_lo + t_hi)
    s_mid = 0.5 * (s_lo + s_hi)
    half_len = max(0.0, 0.5 * ((t_hi - t_lo) - (s_hi - s_lo)))

    tau = np.clip(t, t_mid - half_len, t_mid + half_len)
    nearest_xz = tau[:, None] * axis_u[None, :] + s_mid * axis_v[None, :]
    to_axis = nearest_xz - xz
    flip_horiz = (nw[:, 0] * to_axis[:, 0] + nw[:, 2] * to_axis[:, 1]) < 0.0

    flip = np.where(vert, flip_vert, flip_horiz)
    return np.where(flip[:, None], -nw, nw)


def estimate_key_light(ply_path, rot_mat, min_op=MIN_OPACITY):
    """Unit direction toward the brighter side (rounded to 0.01), or None when up and side brightness agree."""
    if not os.path.exists(ply_path):
        return None
    off, props, count = scene.read_ply_header(ply_path)
    if count == 0:
        return None
    prop_idx = {p: i for i, p in enumerate(props)}
    needed = ("x", "y", "z", "opacity", "f_dc_0", "f_dc_1", "f_dc_2", "scale_0", "scale_1", "scale_2",
              "rot_0", "rot_1", "rot_2", "rot_3")
    if not all(k in prop_idx for k in needed):
        return None

    d = np.memmap(ply_path, dtype=np.float32, mode="r", offset=off, shape=(count, len(props)))
    logit_min = float(np.log(min_op / (1.0 - min_op)))
    rows = np.flatnonzero(d[:, prop_idx["opacity"]] > logit_min)
    if len(rows) == 0:
        return None
    if len(rows) > MAX_SAMPLES:
        rows = rows[::max(1, len(rows) // MAX_SAMPLES)]

    op = 1.0 / (1.0 + np.exp(-d[rows, prop_idx["opacity"]].astype(np.float64)))
    col = np.clip(0.5 + SH_C0 * np.stack([d[rows, prop_idx[f"f_dc_{i}"]] for i in range(3)], axis=1), 0.0, 1.0)
    lum = col.astype(np.float64) @ LUMA_WEIGHTS
    xyz = np.stack([d[rows, prop_idx[k]] for k in ("x", "y", "z")], axis=1).astype(np.float64)
    pw = xyz @ rot_mat.T
    nw = _shortest_axis_normals(d, prop_idx, rows, rot_mat)
    del d

    nw = orient_normals(pw, nw)

    min_count = max(10, int(0.01 * len(rows)))
    up = nw[:, 1] >= 0.7
    side = np.abs(nw[:, 1]) <= 0.4
    if int(up.sum()) < min_count or int(side.sum()) < min_count:
        return None

    lum_up = float(np.dot(lum[up], op[up]) / op[up].sum())
    lum_side = float(np.dot(lum[side], op[side]) / op[side].sum())
    diff = lum_up - lum_side
    if abs(diff) < 0.05 or abs(diff) < 0.10 * max(lum_up, lum_side, 1e-6):
        return None

    # Unified weighted 3D linear regression L ~ c0 + g . n over non-down-facing splats (n_y >= -0.4),
    # keeping gx, gy, gz in identical units (luminance per unit normal) while excluding ceilings.
    fit = nw[:, 1] >= -0.4
    w = op[fit]
    wsum = float(w.sum())
    nf = nw[fit]
    lf = lum[fit]
    dn = nf - (w @ nf) / wsum
    dl = lf - float(np.dot(w, lf) / wsum)
    gram = (dn.T * w) @ dn / wsum + 1e-4 * np.eye(3)
    rhs = (dn.T * w) @ dl / wsum
    g = np.linalg.solve(gram, rhs)

    gx, gy, gz = float(g[0]), float(g[1]), float(g[2])
    horiz = float(np.hypot(gx, gz))
    if gy < 0.0:
        if horiz < 0.05:
            return None
        gy = 0.0
    vec = np.array([gx, gy, gz], dtype=np.float64)
    norm = float(np.linalg.norm(vec))
    if norm <= 1e-9:
        return None
    unit = vec / norm
    return [0.0 if abs(c) < 0.005 else round(float(c), 2) for c in unit]


WHITE_MAX_SAT = 0.12      # HSV saturation below which a splat counts as white, gray or black
WHITE_TOP = 0.02          # the brightest share of those whose median is the white's level
WHITE_CELL = 0.3          # meters: the cells in which a patch must be dense and flat
WHITE_MIN_SPLATS = 12     # fewest splats for a cell's plane fit
WHITE_MAX_RMS = 0.025     # meters: the most a flat cell's splat centers stray from its plane
WHITE_MIN_SPREAD = 0.045  # meters: the least spread along the plane's second axis (a patch, not a line)
WHITE_SAMPLES = 1_000_000


def _round_vec(v, digits=3):
    return [0.0 if abs(float(c)) < 0.5 * 10 ** -digits else round(float(c), digits) for c in v]


def flat_cells(pw, cell=WHITE_CELL):
    """Group points into cubic cells: each point's cell, and per cell its count, unit plane normal (least-variance
    axis), rms distance from that plane, and the spread along the plane's shorter axis."""
    _, inv = np.unique(np.floor(pw / cell).astype(np.int64), axis=0, return_inverse=True)
    inv = np.asarray(inv).reshape(-1)
    n = np.bincount(inv).astype(np.float64)
    mean = np.stack([np.bincount(inv, pw[:, k]) for k in range(3)], axis=1) / n[:, None]
    d = pw - mean[inv]
    cov = np.empty((len(n), 3, 3), dtype=np.float64)
    for a in range(3):
        for b in range(a, 3):
            cov[:, a, b] = cov[:, b, a] = np.bincount(inv, d[:, a] * d[:, b], minlength=len(n)) / n
    evals, evecs = np.linalg.eigh(cov)  # ascending eigenvalues
    rms = np.sqrt(np.maximum(evals[:, 0], 0.0))
    spread = np.sqrt(np.maximum(evals[:, 1], 0.0))
    return inv, n, evecs[:, :, 0], rms, spread


def estimate_white(ply_path, rot_mat, scale=1.0, floor=0.0, min_op=MIN_OPACITY):
    """The scan's whites, or None: `level` is the median luminance of the brightest 2 % of low-saturation splats in
    dense flat patches (white tiles, street markings), as the renderer draws them (stored colors, Rec. 709 weights);
    `at` and `normal` are the center of the patch holding most of them and its plane's normal, toward the side its
    splats face, in the world (meters, floor at 0)."""
    if not os.path.exists(ply_path):
        return None
    off, props, count = scene.read_ply_header(ply_path)
    if count == 0:
        return None
    prop_idx = {p: i for i, p in enumerate(props)}
    needed = ("x", "y", "z", "opacity", "f_dc_0", "f_dc_1", "f_dc_2", "scale_0", "scale_1", "scale_2",
              "rot_0", "rot_1", "rot_2", "rot_3")
    if not all(k in prop_idx for k in needed):
        return None

    d = np.memmap(ply_path, dtype=np.float32, mode="r", offset=off, shape=(count, len(props)))
    logit_min = float(np.log(min_op / (1.0 - min_op)))
    rows = np.flatnonzero(d[:, prop_idx["opacity"]] > logit_min)
    if len(rows) == 0:
        return None
    if len(rows) > WHITE_SAMPLES:
        rows = rows[::max(1, len(rows) // WHITE_SAMPLES)]

    col = np.clip(0.5 + SH_C0 * np.stack([d[rows, prop_idx[f"f_dc_{i}"]] for i in range(3)], axis=1), 0.0, 1.0)
    col = col.astype(np.float64)
    lum = col @ LUMA_WEIGHTS
    top = col.max(axis=1)
    sat = np.where(top > 1e-9, (top - col.min(axis=1)) / np.maximum(top, 1e-9), 0.0)
    xyz = np.stack([d[rows, prop_idx[k]] for k in ("x", "y", "z")], axis=1).astype(np.float64)
    pw = (xyz * scale) @ rot_mat.T
    pw[:, 1] -= floor
    nw = orient_normals(pw, _shortest_axis_normals(d, prop_idx, rows, rot_mat))
    del d

    inv, n, normals, rms, spread = flat_cells(pw)
    good = (n >= max(WHITE_MIN_SPLATS, 0.5 * float(np.median(n)))) & (rms <= WHITE_MAX_RMS) & (spread >= WHITE_MIN_SPREAD)
    cand = np.flatnonzero(good[inv] & (sat < WHITE_MAX_SAT))
    if len(cand) == 0:
        return None
    k = max(1, int(np.ceil(WHITE_TOP * len(cand))))
    brightest = cand[np.argsort(-lum[cand], kind="stable")[:k]]
    level = float(np.median(lum[brightest]))

    cells, counts = np.unique(inv[brightest], return_counts=True)
    patch = int(cells[int(np.argmax(counts))])
    at = pw[brightest[inv[brightest] == patch]].mean(axis=0)
    normal = normals[patch]
    if float(normal @ nw[inv == patch].sum(axis=0)) < 0.0:
        normal = -normal
    return {"level": round(level, 4), "at": _round_vec(at), "normal": _round_vec(normal)}


def measure_place():
    w = scene.world(min_op=MIN_OPACITY)
    if len(w["op"]) == 0:
        w = scene.world(min_op=0.0)
    if len(w["op"]) == 0:
        sys.exit("placesheet: scan has no opaque splats")
    col = np.asarray(w["col"], dtype=np.float64)
    op = np.asarray(w["op"], dtype=np.float64)

    ply_path = scene.CFG["ply"]
    if not os.path.exists(ply_path):
        ply_path = os.path.join(scene.ROOT, ply_path)

    return {
        "palette": estimate_palette(col, op),
        "brightness": estimate_brightness(col, op),
        "kelvin": estimate_kelvin(col, op),
        "keyLight": estimate_key_light(ply_path, scene.rotation()),
        "white": estimate_white(ply_path, scene.rotation(), float(scene.CFG.get("scale", 1.0)),
                                float(scene.CFG.get("floor", 0.0))),
    }


def write_place_json(measured):
    path = os.path.join(scene.ROOT, "src", "place.json")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            sys.exit(f"placesheet: {path} must contain a JSON object")
    else:
        data = {"name": ""}
    data["measured"] = measured
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    measured = measure_place()
    path = write_place_json(measured)
    rel = os.path.relpath(path, scene.ROOT).replace("\\", "/")
    white = measured["white"]
    whites = (f"white {white['level']:.3f} at {white['at']} facing {white['normal']}" if white
              else "white none (no flat, low-saturation patch: fitted pieces keep the uncalibrated light)")
    print(f"wrote {rel}: brightness {measured['brightness']:.3f}, kelvin {measured['kelvin']} K, "
          f"keyLight {measured['keyLight']}, palette {' '.join(measured['palette'])}, {whites}")


if __name__ == "__main__":
    main()

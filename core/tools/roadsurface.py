"""Measure the ground surface, baked bare-ground illumination and holes (manholes, grates) under a line for street paint.

Reads the place's splats via tools/scene.py (opacity > 0.35, ground slab y in [-1.5, 1.5] m) inside a rectangle aligned
with the line from (u0, v0) to (u1, v1) in room (u, v) meters, padded by --pad at both ends along the line and --half
on each side across it. Writes `src/generated/paint_<item>.json`, which the `paint` graphics kind reads to lay
conforming street paint, lettering and arrows onto the ground while cutting out manholes and grates.

usage:
  python -I tools/roadsurface.py <u0>,<v0> <u1>,<v1> --name <item>
                                 [--pad 1.0] [--half 2.0] [--step 0.1]
                                 [--place <name|index>] [--debug <out_dir>]

Options:
  <u0>,<v0> <u1>,<v1>   Line endpoints in the place's room (u, v) frame, meters.
  --name <item>         Output stem; writes src/generated/paint_<item>.json.
  --pad <m>             Padding beyond both ends along the line, meters (default 1.0).
  --half <m>            Half-width on each side across the line, meters (default 2.0).
  --step <m>            Grid spacing along and across the line, meters (default 0.1).
  --place <name|index>  Place to measure in a multi-place film (handled by tools/scene.py).
  --debug <out_dir>     Optional folder for diagnostic PNG maps (height, light, sun, holes).

Why --step 0.1 m (10 cm) is fine enough:
  Bilinear interpolation on a regular grid is exact (0 mm error) on any flat or linearly sloping plane (any constant
  grade or camber). On a curved crown or transition with local curvature k = |d^2h/ds^2|, the maximum 2D bilinear
  sagitta is bounded by (step^2 / 4) * k. At step = 0.10 m, even a sharp R = 2 m crown (k = 0.5 m^-1, much tighter
  than normal street crowns of R = 20..100 m) has sagitta <= 1.25 mm, and a 15 cm curb ramp over 0.5 m (~1.2 m^-1)
  stays around 3 mm — well inside the 1 cm conformance budget for street paint. At the same time, 0.10 m gives 4..10
  cells across typical 0.4..1.0 m manholes and grates, localizing hole centers and radii well within 5 cm while
  keeping the JSON compact (~100..200 KB for a 10 m x 4 m painted zone).

Output JSON format (`src/generated/paint_<item>.json`):
  Coordinate frame:
    - Room plan coordinates (u, v) in meters, matching src/scene.json:
      world (x, z) = C + u * A + v * N.
    - Vertical height y in meters, world +Y up, above the place's floor datum (scene.json "floor" = 0).

  Fields:
    name   (string)              Item name passed to --name.
    place  (string)              Place name from src/scene.json ("first" when unnamed).
    from   ([number, number])    [u0, v0] start of the measured line, room meters.
    to     ([number, number])    [u1, v1] end of the measured line, room meters.
    origin ([number, number])    [ou, ov] room meters of grid sample (i=0, j=0):
                                 origin = from - pad * along - half * across.
    along  ([number, number])    [au, av] unit vector in room (u, v) from `from` to `to` (grid +i axis).
    across ([number, number])    [cu, cv] unit vector perpendicular to `along`: [-av, au] (grid +j axis).
    step   (number)              Grid spacing along both `along` and `across`, meters.
    ns     (integer)             Number of grid samples along `along` (i = 0 .. ns - 1, covers [-pad, L + pad]).
    nd     (integer)             Number of grid samples along `across` (j = 0 .. nd - 1, covers [-half, +half]).
    hMed   (number[nd * ns])     Row-major (idx = j * ns + i) world height y in meters: smoothed opacity-weighted
                                 median of the locally detrended ground surface layer.
    hTop   (number[nd * ns])     Row-major (idx = j * ns + i) world height y in meters: smoothed upper envelope
                                 (opacity-weighted 90th percentile of the locally detrended ground surface layer,
                                 guaranteed >= hMed). Street paint conforms to hTop (plus its own small lift).
    light  (number[3 * nd * ns]) Row-major interleaved RGB (idx = 3 * (j * ns + i) + c, c = 0,1,2), dimensionless
                                 illumination multiplier in [0.52, 1.18] inferred from bare-ground splats relative
                                 to ambient ground brightness, so painted graphics inherit real shadows and sun.
    sun    (number[nd * ns])     Row-major (idx = j * ns + i), dimensionless direct-sunlight mask in [0, 1] from
                                 bare-ground brightness above ambient, driving specular gloss on sunlit paint.
    holes  ({u, v, r}[])         Detected manholes, drain grates and other dense, dark, roughly round patches in
                                 the ground layer, sorted by distance along `along` then `across`. Each entry is a
                                 disk in room meters: center (u, v) and radius r. Paint readers should leave no
                                 triangles or pigment inside `(u - h.u)^2 + (v - h.v)^2 < h.r^2`.
    note   (string)              Human-readable provenance note.

  How a reader samples height (or sun / light) at any room point (u, v):
    1. Project (u, v) into continuous grid coordinates (fs, fd):
         du = u - origin[0]
         dv = v - origin[1]
         fs = clamp((du * along[0]  + dv * along[1])  / step, 0, ns - 1)
         fd = clamp((du * across[0] + dv * across[1]) / step, 0, nd - 1)
    2. Bilinear indices and weights:
         i0 = min(floor(fs), ns - 2),  ts = fs - i0
         j0 = min(floor(fd), nd - 2),  td = fd - j0
         k00 = j0 * ns + i0
         k10 = k00 + 1
         k01 = k00 + ns
         k11 = k01 + 1
         w00 = (1 - ts) * (1 - td),  w10 = ts * (1 - td)
         w01 = (1 - ts) * td,        w11 = ts * td
    3. Scalar field (`hMed`, `hTop`, `sun`):
         val = w00 * arr[k00] + w10 * arr[k10] + w01 * arr[k01] + w11 * arr[k11]
       Interleaved RGB field (`light`, c in 0..2):
         rgb[c] = w00 * arr[3*k00+c] + w10 * arr[3*k10+c] + w01 * arr[3*k01+c] + w11 * arr[3*k11+c]
    4. World position on the measured surface:
         [x, z] = roomToWorld(u, v),  y = sample(hTop, u, v)
"""
import json
import math
import os
import sys

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene  # noqa: E402


MIN_OPACITY = 0.35
H_MIN, H_MAX = -1.5, 1.5
HIST_BIN_M = 0.025
LAYER_HALF_M = 0.055
SURFACE_TOL_M = 0.07
HOLE_TOL_M = 0.08
MAX_LOCAL_SLOPE = 0.35


def _parse_uv(token, label):
    parts = token.split(",")
    if len(parts) != 2:
        sys.exit(f"roadsurface: expected {label} as u,v (got {token!r})")
    try:
        u, v = float(parts[0]), float(parts[1])
    except ValueError:
        sys.exit(f"roadsurface: invalid coordinates for {label}: {token!r}")
    if not (math.isfinite(u) and math.isfinite(v)):
        sys.exit(f"roadsurface: non-finite coordinates for {label}: {token!r}")
    return u, v


def parse_args(argv):
    """Parse CLI arguments without tripping on negative coordinate tokens like '-2.5,3.0'."""
    name = None
    pad = 1.0
    half = 2.0
    step = 0.1
    debug_dir = None
    pos = []

    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok in ("-h", "--help"):
            print(__doc__.rstrip())
            sys.exit(0)
        if tok.startswith("--"):
            if "=" in tok:
                opt, val = tok.split("=", 1)
                i += 1
            else:
                opt = tok
                if i + 1 >= len(argv):
                    sys.exit(f"roadsurface: {opt} requires a value")
                val = argv[i + 1]
                i += 2
            if opt == "--name":
                name = val
            elif opt == "--pad":
                pad = _parse_float(val, opt)
            elif opt == "--half":
                half = _parse_float(val, opt)
            elif opt == "--step":
                step = _parse_float(val, opt)
            elif opt == "--debug":
                debug_dir = val
            else:
                sys.exit(f"roadsurface: unknown option {opt}")
        else:
            pos.append(tok)
            i += 1

    if len(pos) != 2:
        sys.exit("roadsurface: expected two endpoints <u0>,<v0> <u1>,<v1> and --name <item>")
    if not name or any(ch in name for ch in ("/", "\\", "..")):
        sys.exit("roadsurface: --name <item> is required and must be a plain filename stem")
    if pad < 0.0:
        sys.exit(f"roadsurface: --pad must be >= 0 (got {pad})")
    if half <= 0.0:
        sys.exit(f"roadsurface: --half must be > 0 (got {half})")
    if step <= 0.0:
        sys.exit(f"roadsurface: --step must be > 0 (got {step})")

    u0, v0 = _parse_uv(pos[0], "start")
    u1, v1 = _parse_uv(pos[1], "end")
    length = math.hypot(u1 - u0, v1 - v0)
    if length < 1e-6:
        sys.exit("roadsurface: line endpoints must be distinct")

    return {
        "u0": u0,
        "v0": v0,
        "u1": u1,
        "v1": v1,
        "length": length,
        "name": name,
        "pad": pad,
        "half": half,
        "step": step,
        "debug_dir": debug_dir,
    }


def _parse_float(val, opt):
    try:
        x = float(val)
    except ValueError:
        sys.exit(f"roadsurface: {opt} must be a number (got {val!r})")
    if not math.isfinite(x):
        sys.exit(f"roadsurface: {opt} must be finite (got {val!r})")
    return x


def wpercentile(vals, weights, q):
    """Opacity-weighted quantile in [0, 1]."""
    order = np.argsort(vals, kind="mergesort")
    v = vals[order]
    w = weights[order]
    cw = np.cumsum(w)
    if cw[-1] <= 0.0:
        return float(np.median(v))
    return float(np.interp(q * cw[-1], cw, v))


def fill_nan_2d(arr):
    valid = ~np.isnan(arr)
    if valid.all():
        return arr.copy()
    _, inds = ndimage.distance_transform_edt(~valid, return_indices=True)
    return arr[tuple(inds)]


def odd_pad_2d(arr, pad):
    """Point-symmetric reflection padding so linear slopes survive median and Gaussian smoothing unbiased."""
    if pad <= 0:
        return arr
    h, w = arr.shape
    top_idx = np.minimum(np.arange(pad, 0, -1), h - 1)
    bot_idx = np.maximum(h - 1 - np.arange(1, pad + 1), 0)
    a0 = np.vstack([
        2.0 * arr[0:1, :] - arr[top_idx, :],
        arr,
        2.0 * arr[-1:, :] - arr[bot_idx, :],
    ])
    left_idx = np.minimum(np.arange(pad, 0, -1), w - 1)
    right_idx = np.maximum(w - 1 - np.arange(1, pad + 1), 0)
    return np.hstack([
        2.0 * a0[:, 0:1] - a0[:, left_idx],
        a0,
        2.0 * a0[:, -1:] - a0[:, right_idx],
    ])


def smooth_surface(arr, sigma_cells):
    filled = fill_nan_2d(arr)
    med = ndimage.median_filter(odd_pad_2d(filled, 1), size=3, mode="nearest")[1:-1, 1:-1]
    pad = max(1, int(math.ceil(3.0 * sigma_cells)))
    return ndimage.gaussian_filter(odd_pad_2d(med, pad), sigma=sigma_cells, mode="nearest")[pad:-pad, pad:-pad]


def local_plane_detrend(ds, dd, hh, op):
    """Estimate local slope (a, b) around (0, 0) and return detrended heights at the cell center."""
    wsum = float(op.sum())
    if len(hh) < 6 or wsum <= 0.0:
        return hh
    ms = float(np.dot(op, ds) / wsum)
    md = float(np.dot(op, dd) / wsum)
    mh = float(np.dot(op, hh) / wsum)
    xs = ds - ms
    xd = dd - md
    yh = hh - mh
    s_ss = float(np.dot(op, xs * xs) / wsum)
    s_dd = float(np.dot(op, xd * xd) / wsum)
    s_sd = float(np.dot(op, xs * xd) / wsum)
    # Require real 2D spread so collinear or clustered splats fall back to a flat patch.
    tr = s_ss + s_dd
    det = s_ss * s_dd - s_sd * s_sd
    disc = max(0.0, tr * tr - 4.0 * det)
    min_eig = 0.5 * (tr - math.sqrt(disc))
    if min_eig < 0.03 * 0.03:
        return hh
    rhs_s = float(np.dot(op, xs * yh) / wsum)
    rhs_d = float(np.dot(op, xd * yh) / wsum)
    a = (s_dd * rhs_s - s_sd * rhs_d) / det
    b = (s_ss * rhs_d - s_sd * rhs_s) / det
    slope = math.hypot(a, b)
    if slope > MAX_LOCAL_SLOPE:
        scale = MAX_LOCAL_SLOPE / slope
        a *= scale
        b *= scale
    return hh - (a * ds + b * dd)


def detect_holes(tree, S, D, H, LUMA, OP, h_med_f, grid_s, grid_d, origin, along, across, step):
    """Find manholes and grates as dense, dark, roughly round patches in the ground layer."""
    nd, ns = h_med_f.shape
    r_hole = max(0.10, 1.15 * step)
    pts = np.column_stack([grid_s.ravel(), grid_d.ravel()])
    nbrs = tree.query_ball_point(pts, r_hole)

    cell_luma = np.full(nd * ns, np.nan, dtype=np.float64)
    cell_w = np.zeros(nd * ns, dtype=np.float64)
    cell_n = np.zeros(nd * ns, dtype=np.int32)
    h_flat = h_med_f.ravel()

    for k, idx in enumerate(nbrs):
        if len(idx) < 3:
            continue
        ia = np.asarray(idx, dtype=np.intp)
        surf = np.abs(H[ia] - h_flat[k]) < HOLE_TOL_M
        cnt = int(surf.sum())
        if cnt < 3:
            continue
        ia = ia[surf]
        op = OP[ia]
        cell_n[k] = cnt
        cell_w[k] = float(op.sum())
        cell_luma[k] = wpercentile(LUMA[ia], op, 0.50)

    cell_luma = cell_luma.reshape(nd, ns)
    cell_w = cell_w.reshape(nd, ns)
    cell_n = cell_n.reshape(nd, ns)
    valid = ~np.isnan(cell_luma)
    if not valid.any():
        return [], np.zeros((nd, ns), dtype=bool)

    med_w = float(np.median(cell_w[valid]))
    dense = valid & (cell_n >= 3) & (cell_w >= 0.25 * med_w)

    # Local ground brightness from a wide normalized Gaussian so a manhole (< 1 m) barely depresses it.
    sigma_bg = 1.2 / step
    bg_num = ndimage.gaussian_filter(np.where(valid, cell_luma, 0.0), sigma=sigma_bg, mode="nearest")
    bg_den = ndimage.gaussian_filter(valid.astype(np.float64), sigma=sigma_bg, mode="nearest")
    local_bg = bg_num / np.maximum(bg_den, 1e-6)

    dark_dense = dense & (cell_luma < local_bg * 0.65) & ((local_bg - cell_luma) > 0.06) & (cell_luma < 0.35)
    dark_filled = ndimage.binary_fill_holes(dark_dense)

    labeled, n_comp = ndimage.label(dark_filled)
    r_min = max(0.15, 1.5 * step)
    r_max = 1.25

    holes = []
    hole_mask = np.zeros((nd, ns), dtype=bool)
    ou, ov = origin
    au, av = along
    cu, cv = across

    for cid in range(1, n_comp + 1):
        comp = labeled == cid
        count = int(comp.sum())
        r_eq = math.sqrt(count * step * step / math.pi)
        if not (r_min <= r_eq <= r_max):
            continue

        # Require the patch to be genuinely dense (not mostly hollow filled interior).
        if int((comp & dense).sum()) < 0.6 * count:
            continue

        sc = grid_s[comp]
        dc = grid_d[comp]
        s_mean = float(sc.mean())
        d_mean = float(dc.mean())

        # Shape compactness: axis ratio from 2D covariance + IoU with equal-area ideal disk.
        ds = sc - s_mean
        dd = dc - d_mean
        cov_ss = float(np.mean(ds * ds))
        cov_dd = float(np.mean(dd * dd))
        cov_sd = float(np.mean(ds * dd))
        tr = cov_ss + cov_dd
        det = cov_ss * cov_dd - cov_sd * cov_sd
        disc = max(0.0, tr * tr - 4.0 * det)
        lam_max = 0.5 * (tr + math.sqrt(disc))
        lam_min = 0.5 * (tr - math.sqrt(disc))
        if lam_min <= 1e-9 or math.sqrt(lam_max / lam_min) > 2.2:
            continue

        dist = np.hypot(grid_s - s_mean, grid_d - d_mean)
        ideal = dist <= r_eq
        inter = int(np.logical_and(comp, ideal).sum())
        union = int(np.logical_or(comp, ideal).sum())
        if inter / max(union, 1) < 0.55:
            continue

        # Photometric enclosure: the patch must be darker than the surrounding ground ring on most sides
        # (rejects step-edge shadow strips that are only bright on one side).
        ring = valid & (~comp) & (dist >= r_eq + max(0.12, step)) & (dist <= r_eq + 0.60)
        if int(ring.sum()) < 6:
            continue
        comp_luma = float(np.median(cell_luma[comp & valid]))
        ring_luma = float(np.median(cell_luma[ring]))
        if not (comp_luma < ring_luma * 0.65 and (ring_luma - comp_luma) > 0.06 and comp_luma < 0.35):
            continue

        rs = grid_s[ring] - s_mean
        rd = grid_d[ring] - d_mean
        rl = cell_luma[ring]
        quad_masks = [
            (rs >= 0.0) & (rd >= 0.0),
            (rs < 0.0) & (rd >= 0.0),
            (rs < 0.0) & (rd < 0.0),
            (rs >= 0.0) & (rd < 0.0),
        ]
        pop_quads = 0
        bright_quads = 0
        for qm in quad_masks:
            if int(qm.sum()) >= 2:
                pop_quads += 1
                if float(np.median(rl[qm])) > comp_luma + 0.05:
                    bright_quads += 1
        if pop_quads < 2 or bright_quads < math.ceil(0.75 * pop_quads):
            continue

        hu = ou + s_mean * au + d_mean * cu
        hv = ov + s_mean * av + d_mean * cv
        holes.append((s_mean, d_mean, {
            "u": round(float(hu), 3),
            "v": round(float(hv), 3),
            "r": round(float(r_eq), 3),
        }))
        hole_mask |= ideal

    holes.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in holes], hole_mask


def save_debug_maps(debug_dir, h_med_f, light, sun, hole_mask):
    from PIL import Image

    os.makedirs(debug_dir, exist_ok=True)
    nd, ns = h_med_f.shape
    scale = max(2, min(8, 640 // max(ns, nd, 1)))
    size = (ns * scale, nd * scale)

    h_lo, h_hi = float(h_med_f.min()), float(h_med_f.max())
    h_norm = np.zeros_like(h_med_f) if h_hi - h_lo < 1e-6 else (h_med_f - h_lo) / (h_hi - h_lo)
    Image.fromarray((np.clip(h_norm, 0, 1) * 255).astype(np.uint8)).resize(size, Image.NEAREST).save(
        os.path.join(debug_dir, "road_height_map.png")
    )
    Image.fromarray((np.clip(light / 1.18, 0, 1) * 255).astype(np.uint8)).resize(size, Image.NEAREST).save(
        os.path.join(debug_dir, "road_light_map.png")
    )
    Image.fromarray((np.clip(sun, 0, 1) * 255).astype(np.uint8)).resize(size, Image.NEAREST).save(
        os.path.join(debug_dir, "road_sun_map.png")
    )
    Image.fromarray((hole_mask.astype(np.uint8) * 255)).resize(size, Image.NEAREST).save(
        os.path.join(debug_dir, "road_holes_map.png")
    )


def measure_road(cfg):
    u0, v0 = cfg["u0"], cfg["v0"]
    u1, v1 = cfg["u1"], cfg["v1"]
    length = cfg["length"]
    pad = cfg["pad"]
    half = cfg["half"]
    step = cfg["step"]

    au, av = (u1 - u0) / length, (v1 - v0) / length
    cu, cv = -av, au

    ns = max(2, int(math.ceil((length + 2.0 * pad - 1e-9) / step)) + 1)
    nd = max(2, int(math.ceil((2.0 * half - 1e-9) / step)) + 1)
    ou = u0 - pad * au - half * cu
    ov = v0 - pad * av - half * cv

    w = scene.world(min_op=MIN_OPACITY)
    U, V = scene.to_uv(w["x"], w["z"])
    H = np.asarray(w["h"], dtype=np.float64)
    COL = np.asarray(w["col"], dtype=np.float64)
    OP = np.asarray(w["op"], dtype=np.float64)

    S_all = (U - ou) * au + (V - ov) * av
    D_all = (U - ou) * cu + (V - ov) * cv
    s_max = (ns - 1) * step
    d_max = (nd - 1) * step
    margin = max(0.6, 3.0 * step)

    keep = (
        (S_all >= -margin) & (S_all <= s_max + margin)
        & (D_all >= -margin) & (D_all <= d_max + margin)
        & (H >= H_MIN) & (H <= H_MAX)
    )
    if not keep.any():
        sys.exit(
            f"roadsurface: no ground splats found under line ({u0:g},{v0:g}) -> ({u1:g},{v1:g}) "
            f"within y in [{H_MIN:g}, {H_MAX:g}] m"
        )

    S = S_all[keep]
    D = D_all[keep]
    H = H[keep]
    COL = COL[keep]
    OP = OP[keep]
    LUMA = 0.2126 * COL[:, 0] + 0.7152 * COL[:, 1] + 0.0722 * COL[:, 2]

    tree = cKDTree(np.column_stack([S, D]))
    s_coords = np.arange(ns, dtype=np.float64) * step
    d_coords = np.arange(nd, dtype=np.float64) * step
    grid_s, grid_d = np.meshgrid(s_coords, d_coords)
    grid_pts = np.column_stack([grid_s.ravel(), grid_d.ravel()])

    # 1. Ground surface heights (hMed, hTop) with local plane detrending so slopes do not bias p50 or inflate p90.
    r_h = max(0.20, 1.5 * step)
    nbrs_h = tree.query_ball_point(grid_pts, r_h)
    bins = np.arange(H_MIN, H_MAX + 1e-9, HIST_BIN_M)

    h_med = np.full(nd * ns, np.nan, dtype=np.float64)
    h_top = np.full(nd * ns, np.nan, dtype=np.float64)
    gs_flat = grid_s.ravel()
    gd_flat = grid_d.ravel()

    for k, idx in enumerate(nbrs_h):
        if len(idx) < 6:
            continue
        ia = np.asarray(idx, dtype=np.intp)
        hh = H[ia]
        op = OP[ia]
        hist, ed = np.histogram(hh, bins=bins, weights=op)
        c0 = ed[int(hist.argmax())] + 0.5 * HIST_BIN_M
        near = np.abs(hh - c0) < LAYER_HALF_M
        if int(near.sum()) < 4:
            continue
        ia_n = ia[near]
        hn = H[ia_n]
        opn = OP[ia_n]
        hn_adj = local_plane_detrend(S[ia_n] - gs_flat[k], D[ia_n] - gd_flat[k], hn, opn)
        h_med[k] = wpercentile(hn_adj, opn, 0.50)
        h_top[k] = wpercentile(hn_adj, opn, 0.90)

    if np.isnan(h_med).all():
        sys.exit(
            f"roadsurface: no ground surface found under line ({u0:g},{v0:g}) -> ({u1:g},{v1:g}) "
            f"(too few splats in ground slab)"
        )

    h_med = h_med.reshape(nd, ns)
    h_top = h_top.reshape(nd, ns)
    n_miss_h = int(np.isnan(h_med).sum())

    sigma_h = max(0.8, 0.12 / step)
    h_med_f = smooth_surface(h_med, sigma_h)
    h_top_f = smooth_surface(h_top, sigma_h)
    h_top_f = np.maximum(h_top_f, h_med_f)

    # 2. Detect dense dark round holes (manholes, drain grates) in the ground layer.
    holes, hole_mask = detect_holes(
        tree, S, D, H, LUMA, OP, h_med_f, grid_s, grid_d, (ou, ov), (au, av), (cu, cv), step
    )

    # 3. Bare-ground illumination (light RGB, sun mask), keeping the Queensboro Plaza bare-asphalt model.
    # Adaptive upper luma cap keeps the exact 0.56 white-stripe rejection on dark asphalt while still working on
    # brighter concrete or stone surfaces. Illumination is smoothed at 0.40 m, so sampling on a ~0.20 m subgrid
    # when step is finer keeps dense real scans fast without losing shadow sharpness.
    hi_luma = max(0.56, min(0.95, float(np.percentile(LUMA, 75)) * 1.35))
    r_l = max(0.45, 2.0 * step)
    stride_l = max(1, int(round(0.20 / step))) if step < 0.15 else 1
    l_js = np.unique(np.append(np.arange(0, nd, stride_l), nd - 1))
    l_is = np.unique(np.append(np.arange(0, ns, stride_l), ns - 1))
    l_grid_s, l_grid_d = np.meshgrid(s_coords[l_is], d_coords[l_js])
    l_pts = np.column_stack([l_grid_s.ravel(), l_grid_d.ravel()])
    l_h = h_med_f[np.ix_(l_js, l_is)].ravel()
    nbrs_l = tree.query_ball_point(l_pts, r_l)

    asph_sub = np.full((len(l_js) * len(l_is), 3), np.nan, dtype=np.float64)
    for k, idx in enumerate(nbrs_l):
        if len(idx) < 6:
            continue
        ia = np.asarray(idx, dtype=np.intp)
        if len(ia) > 512:
            ia = ia[:: len(ia) // 512]
        hh = H[ia]
        lu = LUMA[ia]
        surf = (np.abs(hh - l_h[k]) < SURFACE_TOL_M) & (lu < hi_luma) & (lu > 0.04)
        if int(surf.sum()) < 6:
            surf = np.abs(hh - l_h[k]) < SURFACE_TOL_M
        if int(surf.sum()) < 4:
            continue
        ia_s = ia[surf]
        if len(ia_s) > 256:
            ia_s = ia_s[:: len(ia_s) // 256]
        op_s = OP[ia_s]
        cc_s = COL[ia_s]
        for ch in range(3):
            asph_sub[k, ch] = wpercentile(cc_s[:, ch], op_s, 0.45)

    asph_sub = asph_sub.reshape(len(l_js), len(l_is), 3)
    n_miss_l = int(np.isnan(asph_sub[:, :, 0]).sum())

    if np.isnan(asph_sub[:, :, 0]).all():
        light = np.tile(np.array([0.92, 0.94, 0.98], dtype=np.float64), (nd, ns, 1))
        sun = np.zeros((nd, ns), dtype=np.float64)
        ref_rgb = np.array([0.5, 0.5, 0.5], dtype=np.float64)
        ref_luma = 0.5
    else:
        sub_filled = np.stack([fill_nan_2d(asph_sub[:, :, c]) for c in range(3)], axis=-1)
        if stride_l > 1:
            # Upsample the subgrid linearly to the full (nd, ns) grid before applying the 0.40 m Gaussian.
            sub_j = np.interp(np.arange(nd, dtype=np.float64), l_js.astype(np.float64), np.arange(len(l_js), dtype=np.float64))
            sub_i = np.interp(np.arange(ns, dtype=np.float64), l_is.astype(np.float64), np.arange(len(l_is), dtype=np.float64))
            jj, ii = np.meshgrid(sub_j, sub_i, indexing="ij")
            asph_full = np.stack(
                [ndimage.map_coordinates(sub_filled[:, :, c], [jj, ii], order=1, mode="nearest") for c in range(3)],
                axis=-1,
            )
        else:
            asph_full = sub_filled
        sigma_l = max(0.8, 0.40 / step)
        asph_f = np.stack(
            [ndimage.gaussian_filter(asph_full[:, :, c], sigma=sigma_l, mode="nearest") for c in range(3)],
            axis=-1,
        )
        asph_luma = 0.2126 * asph_f[:, :, 0] + 0.7152 * asph_f[:, :, 1] + 0.0722 * asph_f[:, :, 2]
        ref_mask = ~hole_mask if int((~hole_mask).sum()) >= max(4, int(0.2 * nd * ns)) else np.ones((nd, ns), dtype=bool)
        ref_luma = float(np.percentile(asph_luma[ref_mask], 45))
        ref_rgb = np.array([float(np.percentile(asph_f[:, :, c][ref_mask], 45)) for c in range(3)])

        ratio = np.clip(asph_f / np.maximum(ref_rgb[None, None, :], 0.05), 0.35, 2.2)
        light = np.clip(np.power(ratio, 0.52) * np.array([0.92, 0.94, 0.98])[None, None, :], 0.52, 1.18)
        sun = np.clip((asph_luma - ref_luma * 1.05) / max(0.08, ref_luma * 0.75), 0.0, 1.0)

    payload = {
        "name": cfg["name"],
        "place": scene.NAMES[scene.PLACE],
        "from": [round(u0, 4), round(v0, 4)],
        "to": [round(u1, 4), round(v1, 4)],
        "origin": [round(ou, 5), round(ov, 5)],
        "along": [round(au, 6), round(av, 6)],
        "across": [round(cu, 6), round(cv, 6)],
        "step": round(step, 4),
        "ns": ns,
        "nd": nd,
        "hMed": [round(float(x), 4) for x in h_med_f.ravel()],
        "hTop": [round(float(x), 4) for x in h_top_f.ravel()],
        "light": [round(float(x), 3) for x in light.ravel()],
        "sun": [round(float(x), 3) for x in sun.ravel()],
        "holes": holes,
        "note": (
            f"Ground surface (hMed, hTop), bare-ground illumination (light RGB, sun) and holes along "
            f"({u0:g},{v0:g}) -> ({u1:g},{v1:g}) (pad {pad:g} m, half {half:g} m, step {step:g} m; tools/roadsurface.py)"
        ),
    }
    stats = {
        "n_miss_h": n_miss_h,
        "n_miss_l": n_miss_l,
        "h_min": float(h_med_f.min()),
        "h_max": float(h_med_f.max()),
        "ref_rgb": ref_rgb,
        "ref_luma": ref_luma,
        "h_med_f": h_med_f,
        "light": light,
        "sun": sun,
        "hole_mask": hole_mask,
    }
    return payload, stats


def main():
    cfg = parse_args(sys.argv[1:])
    payload, stats = measure_road(cfg)

    out_path = os.path.join(scene.ROOT, "src", "generated", f"paint_{cfg['name']}.json")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, separators=(",", ":"))
        f.write("\n")

    if cfg["debug_dir"]:
        save_debug_maps(cfg["debug_dir"], stats["h_med_f"], stats["light"], stats["sun"], stats["hole_mask"])

    rel = os.path.relpath(out_path, scene.ROOT).replace("\\", "/")
    print(
        f"wrote {rel} ({os.path.getsize(out_path) // 1024} KB): "
        f"{payload['ns']}x{payload['nd']} at {payload['step']} m, "
        f"y=[{stats['h_min']:+.3f}..{stats['h_max']:+.3f}] m, "
        f"holes={len(payload['holes'])}, filled h:{stats['n_miss_h']} light:{stats['n_miss_l']}"
    )


if __name__ == "__main__":
    main()

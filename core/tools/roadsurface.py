"""Measure the ground surface, baked bare-ground illumination and holes (manholes, grates) under a line for street paint.

Reads the place's splats via tools/scene.py (opacity > 0.35, within a slab around the local floor) inside a rectangle aligned
with the line from (u0, v0) to (u1, v1) in room (u, v) meters, padded by --pad at both ends along the line and --half
on each side across it. Writes `src/generated/paint_<item>.json`, which the `paint` graphics kind reads to lay
conforming street paint, lettering and arrows onto the ground while cutting out manholes and grates.

usage:
  python -I tools/roadsurface.py <u0>,<v0> <u1>,<v1> --name <item>
                                 [--pad 1.0] [--half 2.0] [--step 0.1] [--slab LO,HI]
                                 [--hole u,v,r ...] [--no-detect]
                                 [--place <name|index>] [--debug <out_dir>]

Options:
  <u0>,<v0> <u1>,<v1>   Line endpoints in the place's room (u, v) frame, meters.
  --name <item>         Output stem; writes src/generated/paint_<item>.json.
  --pad <m>             Padding beyond both ends along the line, meters (default 1.0).
  --half <m>            Half-width on each side across the line, meters (default 2.0).
  --step <m>            Grid spacing along and across the line, meters (default 0.1).
  --slab LO,HI          Inclusive height offsets from the place's floor map, or y=0 without a map
                        (default -0.45,0.45 m). Widen the bounds when a hill, camber or kerb
                        leaves that range. On an unmapped street, include the full rise and fall
                        from y=0 along the strip, or the tool may fill that ground from neighbors.
  --hole u,v,r          Hand-measured hole disk in room meters (repeatable; always written with
                        source="given", superseding any overlapping detected hole).
  --no-detect           Disable automatic hole detection (only --hole entries, if any, are written).
  --place <name|index>  Place to measure in a multi-place film (handled by tools/scene.py).
  --debug <out_dir>     Optional folder for diagnostic PNG maps (height, bare-ground luma, light,
                        sun, holes) and per-candidate detection log (road_holes_log.txt).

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
    - Vertical height y in meters, world +Y up. The place's floor datum is y=0 after the scene transform.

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
    holes  ({u, v, r, source, ...}[])
                                 Manholes, drain grates and other circular cutouts in the ground layer, sorted by
                                 distance along `along` then `across`. Each entry is a disk in room meters: center
                                 (u, v), radius r, and source ("detected" from splats or "given" via --hole).
                                 Detected holes also carry:
                                   cue   ("rim" | "dark")  Which detector cue matched the cover.
                                   score (number)          Cue detection strength (rim: sector detail ratio,
                                                           typically 3.8..15+; dark: relative contrast in 0..1).
                                   fit   (number)          Edge/collar circle-fit objective value.
                                 Given holes (--hole) carry none of cue, score or fit.
                                 stdout warns on any low-confidence detected hole (rim score < 6.0 or dark
                                 score < 0.30) so the user can confirm it in --debug road_holes_log.txt and
                                 road_luma_map.png, pass --hole u,v,r, or turn detection off with --no-detect.
                                 Paint readers should leave no triangles or pigment inside
                                 `(u - h.u)^2 + (v - h.v)^2 < h.r^2`.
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
import stairs  # noqa: E402


# ---- Surface measurement constants ----
MIN_OPACITY = 0.35
DEFAULT_SLAB = (-0.45, 0.45)
SLAB_FILL_WARN_FRACTION = 0.25
SLAB_EDGE_WARN_FRACTION = 0.10
SLAB_EDGE_DISTANCE_M = 0.03
HIST_BIN_M = 0.025
LAYER_HALF_M = 0.055
SURFACE_TOL_M = 0.07
HOLE_TOL_M = 0.08
MAX_LOCAL_SLOPE = 0.35

# ---- Shared bare-ground & paint-stripe exclusion constants ----
BARE_LUMA_MIN = 0.04
BARE_LUMA_FLOOR = 0.56
BARE_LUMA_MULT = 1.30
BARE_LUMA_CEIL = 0.95
STRIPE_REL_BRIGHT = 1.65     # cell luma / local bare-ground luma for white paint stripes (sun or shade)
STRIPE_DETAIL_MULT = 1.75    # splat luma / local bare-ground luma cap for fine-detail rim map (keeps sunlit metal)
STRIPE_MIN_AREA_M2 = 0.12    # minimum painted patch area so tiny metal rim glints are not masked
STRIPE_DILATE_M = 0.10       # border dilation around painted stripes to suppress antialiased halos
PAINT_CELL_FRAC = 0.45       # cell paint opacity fraction above which a cell is treated as paint
DETAIL_SMAX_FLOOR_M = 0.015  # lower bound on splat scale when weighting fine-detail density op/smax

# ---- Hole detection constants (plausible cover radii 0.3..0.7 m) ----
COVER_RADII_M = (0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.65)
HOLE_MIN_RADIUS_M = 0.28
HOLE_MAX_RADIUS_M = 0.75
HOLE_MERGE_DIST_M = 0.55
HOLE_BORDER_CELLS = 2

# Circular fine-detail rim cue (3DGS splits splats around cast-iron rims/embossing regardless of metal albedo)
RIM_RING_SIGMA_M = 0.07
RIM_OUT_INNER_M = 0.14
RIM_OUT_OUTER_M = 0.42
RIM_DET_FLOOR_FRAC = 0.20
RIM_MIN_VALID_SECTORS = 6    # out of 8 angular sectors
RIM_MAX_STRIPE_FRAC = 0.25
RIM_MIN_SEC2_RATIO = 1.70    # 2nd-weakest sector ring/outer detail ratio
# Provisional thresholds calibrated between 1 tiled-floor negative (sc=3.44) and 3 real covers (sc=4.27, 8.85, 11.18):
RIM_MIN_MED_RATIO = 3.80     # provisional median sector ring/outer detail ratio
RIM_MIN_SCORE = 3.80         # provisional combined rim score (0.4*sec2 + 0.6*med) floor
RIM_WARN_SCORE = 6.0         # stdout low-confidence warning threshold for rim detections
RIM_MAX_BRIGHT_RATIO = 1.35  # reject bright road markings (luma > 1.35x surrounding bare ground)

# Dark-disk relative-contrast cue (no absolute luma cap; relaxed density gate for dark metal)
DARK_MIN_OCC = 0.70          # minimum occupied cell fraction inside disk (rejects sparse empty shadow gaps)
DARK_MIN_OP_RATIO = 0.15     # relaxed interior opacity density vs grid median
DARK_PROPOSAL_CONTRAST = 0.16
DARK_MIN_VALID_RAYS = 12     # out of 16 point-probe outer rays
DARK_RAY_MIN_CONTRAST = 0.08
DARK_RAY_SEC2_CONTRAST = 0.12
DARK_RAY_MED_CONTRAST = 0.16
DARK_EDGE_POS_FRAC = 0.78    # fraction of 36 circumference points with positive outward luma gradient
DARK_EDGE_MIN_GRAD = 0.05
DARK_WARN_SCORE = 0.30       # stdout low-confidence warning threshold for subtle dark-disk detections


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


def _parse_hole(token):
    parts = token.split(",")
    if len(parts) != 3:
        sys.exit(f"roadsurface: --hole expects u,v,r (got {token!r})")
    try:
        u, v, r = float(parts[0]), float(parts[1]), float(parts[2])
    except ValueError:
        sys.exit(f"roadsurface: invalid --hole value {token!r}")
    if not (math.isfinite(u) and math.isfinite(v) and math.isfinite(r)) or r <= 0.0:
        sys.exit(f"roadsurface: --hole requires finite u,v and r > 0 (got {token!r})")
    return (u, v, r)


def _parse_float(val, opt):
    try:
        x = float(val)
    except ValueError:
        sys.exit(f"roadsurface: {opt} must be a number (got {val!r})")
    if not math.isfinite(x):
        sys.exit(f"roadsurface: {opt} must be finite (got {val!r})")
    return x


def parse_args(argv):
    """Parse CLI arguments without tripping on negative coordinate tokens like '-2.5,3.0'."""
    name = None
    pad = 1.0
    half = 2.0
    step = 0.1
    slab = DEFAULT_SLAB
    debug_dir = None
    no_detect = False
    given_holes = []
    pos = []

    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok in ("-h", "--help"):
            print(__doc__.rstrip())
            sys.exit(0)
        if tok == "--no-detect":
            no_detect = True
            i += 1
            continue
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
            elif opt == "--slab":
                bounds = val.split(",")
                if len(bounds) != 2:
                    sys.exit("roadsurface: --slab expects LO,HI in meters")
                slab = tuple(_parse_float(b, opt) for b in bounds)
                if slab[0] >= slab[1]:
                    sys.exit("roadsurface: --slab requires LO < HI")
            elif opt == "--hole":
                given_holes.append(_parse_hole(val))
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
        "slab": slab,
        "no_detect": no_detect,
        "given_holes": given_holes,
        "debug_dir": debug_dir,
    }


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


def floor_band(s, d, offset, step):
    """Estimate the extent of the floor layer in heights relative to the survey map."""
    # Split one vote per occupied plan cell between its observed heights. Duplicating
    # the tabletop splats cannot drown out a sparse floor seen through the same cell.
    width = HIST_BIN_M / 2
    along = np.rint(s / step).astype(np.int64)
    across = np.rint(d / step).astype(np.int64)
    bins, height_index = np.unique(np.rint(offset / width).astype(np.int64), return_inverse=True)
    # Pack (along, across, height) in lexicographic order. Height ranks also work
    # for sparse, widely separated bins with a custom slab.
    plan_cell = (along - along.min()) * (np.ptp(across) + 1) + (across - across.min())
    occupied = np.unique(plan_cell * len(bins) + height_index)
    cell, index = np.divmod(occupied, len(bins))
    _, cell, count = np.unique(cell, return_inverse=True, return_counts=True)
    votes = np.bincount(index, weights=1.0 / count[cell])
    # A supported peak closer to the surveyed floor takes precedence over a higher peak.
    peaks = (votes >= np.r_[0, np.where(np.diff(bins) == 1, votes[:-1], 0)])
    peaks &= votes >= np.r_[np.where(np.diff(bins) == 1, votes[1:], 0), 0]
    candidates = np.flatnonzero(peaks & (votes >= 0.1 * votes.max()))
    peak = candidates[np.argmin(abs(bins[candidates]))]
    left = right = peak
    half = votes[peak] / 2
    while left and bins[left - 1] == bins[left] - 1 and votes[left - 1] >= half:
        left -= 1
    while right + 1 < len(bins) and bins[right + 1] == bins[right] + 1 and votes[right + 1] >= half:
        right += 1
    # A single broad road surface can have long tails from grade and kerbs. Tighten
    # the search only when a separate, spatially supported layer rises beyond a valley.
    for other in candidates:
        if abs(bins[other] - bins[peak]) * width <= 2 * LAYER_HALF_M:
            continue
        a, b = sorted((peak, other))
        gap = np.any(np.diff(bins[a:b + 1]) > 1)
        if gap or votes[a:b + 1].min() < 0.5 * votes[other]:
            # Two adjoining levels can also produce two peaks. Only exclude a
            # second peak where the scan actually sees both levels in the same columns.
            floor_cells = cell[(index >= left) & (index <= right)]
            other_cells = cell[index == other]
            if np.isin(other_cells, floor_cells).mean() >= 0.25:
                return (bins[left] - 0.5) * width - HIST_BIN_M, (bins[right] + 0.5) * width + HIST_BIN_M
    return -np.inf, np.inf


def heights_at_node_floor(heights, sample_floor, floor_y, stepped):
    """Align heights across a mapped riser, including a tread just outside the grid."""
    if stepped or np.any(abs(sample_floor - floor_y) > LAYER_HALF_M):
        return heights - sample_floor + floor_y
    return heights


def ground_layer(hh, op, ds, dd, floor_y):
    """Return the local surface layer, resolving overlapping strata toward the floor."""
    bins, index = np.unique(np.floor(hh / HIST_BIN_M).astype(np.int64), return_inverse=True)
    centers = (bins + 0.5) * HIST_BIN_M
    weights = np.bincount(index, weights=op)
    center = centers[np.argmax(weights)]
    # Peaks with overlapping sampling bands can describe the same rough road.
    # Across a clear air gap, require support around the node from the nearer stratum.
    breaks = np.flatnonzero(np.diff(bins) * HIST_BIN_M > 2 * LAYER_HALF_M)
    if breaks.size:
        for group in np.split(np.arange(len(bins)), breaks + 1):
            candidate = centers[group[weights[group].argmax()]]
            if abs(candidate - floor_y) >= abs(center - floor_y):
                continue
            support = np.abs(hh - candidate) < HIST_BIN_M
            quadrants = (ds[support] > 0).astype(int) + 2 * (dd[support] > 0)
            if np.bincount(quadrants, minlength=4).min() >= 2:
                center = candidate
    return abs(hh - center) < LAYER_HALF_M


def build_bare_ground(tree, S, D, H, COL, LUMA, OP, SMAX, h_med_f, s_coords, d_coords, step):
    """Build the shared bare-ground model used by both light/sun estimation and hole detection.

    Excludes bright road paint/stripes consistently:
      1. Uniform-area cell luma determines the bare-ground ceiling `hi_luma` without dense stripes skewing it.
      2. Bare-ground RGB (`asph_f`) is measured via 45th-percentile bare-ground splats (lu < hi_luma, lu > 0.04)
         and smoothed at 0.40 m to estimate the local ground color under the paint.
      3. Large painted stripes are identified relative to the local bare-ground background (`cell_luma >= 1.45 * bg`)
         so both sunlit and shaded white stripes are masked without any absolute exposure assumption.
    """
    nd, ns = h_med_f.shape
    cell_area = step * step

    # 1. Uniform-area ground-layer binning on the (nd, ns) grid.
    in_g = (
        (S >= -0.5 * step) & (S <= (ns - 0.5) * step)
        & (D >= -0.5 * step) & (D <= (nd - 0.5) * step)
    )
    si = np.clip(np.round(S[in_g] / step).astype(int), 0, ns - 1)
    di = np.clip(np.round(D[in_g] / step).astype(int), 0, nd - 1)
    hh = H[in_g]
    lu = LUMA[in_g]
    op = OP[in_g]
    sm = SMAX[in_g]
    surf = np.abs(hh - h_med_f[di, si]) < HOLE_TOL_M

    op_all = np.zeros((nd, ns), dtype=np.float64)
    cnt_all = np.zeros((nd, ns), dtype=np.int32)
    lu_all_sum = np.zeros((nd, ns), dtype=np.float64)
    np.add.at(op_all, (di[surf], si[surf]), op[surf])
    np.add.at(cnt_all, (di[surf], si[surf]), 1)
    np.add.at(lu_all_sum, (di[surf], si[surf]), lu[surf] * op[surf])
    has_all = op_all > 0.1
    cell_lu_all = np.where(has_all, lu_all_sum / np.maximum(op_all, 1e-6), np.nan)

    if has_all.any():
        med_cell_lu = float(np.nanmedian(cell_lu_all))
    else:
        med_cell_lu = float(np.median(LUMA))
    hi_luma = min(BARE_LUMA_CEIL, max(BARE_LUMA_FLOOR, med_cell_lu * BARE_LUMA_MULT))

    # 2. Bare-ground RGB field (shared light model: 0.45 m neighborhood, ~0.20 m subgrid, 0.40 m Gaussian).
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
        hh_k = H[ia]
        lu_k = LUMA[ia]
        bare_k = (np.abs(hh_k - l_h[k]) < SURFACE_TOL_M) & (lu_k < hi_luma) & (lu_k > BARE_LUMA_MIN)
        if int(bare_k.sum()) < 6:
            bare_k = np.abs(hh_k - l_h[k]) < SURFACE_TOL_M
        if int(bare_k.sum()) < 4:
            continue
        ia_s = ia[bare_k]
        if len(ia_s) > 256:
            ia_s = ia_s[:: len(ia_s) // 256]
        op_s = OP[ia_s]
        cc_s = COL[ia_s]
        for ch in range(3):
            asph_sub[k, ch] = wpercentile(cc_s[:, ch], op_s, 0.45)

    asph_sub = asph_sub.reshape(len(l_js), len(l_is), 3)
    n_miss_l = int(np.isnan(asph_sub[:, :, 0]).sum())

    if np.isnan(asph_sub[:, :, 0]).all():
        asph_f = None
        bg_luma = np.full((nd, ns), max(med_cell_lu, 0.1), dtype=np.float64)
    else:
        sub_filled = np.stack([fill_nan_2d(asph_sub[:, :, c]) for c in range(3)], axis=-1)
        if stride_l > 1:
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
        bg_luma = 0.2126 * asph_f[:, :, 0] + 0.7152 * asph_f[:, :, 1] + 0.0722 * asph_f[:, :, 2]

    bg_luma_wide = ndimage.gaussian_filter(bg_luma, sigma=max(1.0, 1.2 / step), mode="nearest")

    # 3. Relative paint-stripe mask (flags both sunlit and shaded painted markings, ignores small metal glints).
    is_paint = surf & (lu >= hi_luma)
    non_paint = surf & (lu < hi_luma)
    non_stripe = surf & (lu < np.minimum(BARE_LUMA_CEIL, bg_luma_wide[di, si] * STRIPE_DETAIL_MULT))

    paint_op = np.zeros((nd, ns), dtype=np.float64)
    bare_op = np.zeros((nd, ns), dtype=np.float64)
    bare_lu_sum = np.zeros((nd, ns), dtype=np.float64)
    detail_map = np.zeros((nd, ns), dtype=np.float64)

    np.add.at(paint_op, (di[is_paint], si[is_paint]), op[is_paint])
    np.add.at(bare_op, (di[non_paint], si[non_paint]), op[non_paint])
    np.add.at(bare_lu_sum, (di[non_paint], si[non_paint]), lu[non_paint] * op[non_paint])
    np.add.at(detail_map, (di[non_stripe], si[non_stripe]), op[non_stripe] / np.maximum(sm[non_stripe], DETAIL_SMAX_FLOOR_M))

    paint_frac = paint_op / np.maximum(op_all, 1e-6)
    op_dens = op_all / cell_area
    detail_map /= cell_area

    raw_stripe = has_all & (cell_lu_all >= bg_luma_wide * STRIPE_REL_BRIGHT)
    lbl_s, n_s = ndimage.label(raw_stripe)
    min_stripe_cells = max(4, int(round(STRIPE_MIN_AREA_M2 / cell_area)))
    big_stripe = np.zeros((nd, ns), dtype=bool)
    for cid in range(1, n_s + 1):
        comp = lbl_s == cid
        if int(comp.sum()) >= min_stripe_cells:
            big_stripe |= comp
    dil_iters = max(1, int(round(STRIPE_DILATE_M / step)))
    stripe_zone = ndimage.binary_dilation(big_stripe, iterations=dil_iters) if big_stripe.any() else big_stripe

    # Bare-ground luma field (excluding bright stripes and their dilated borders, smoothed at 6 cm).
    valid_l = (bare_op > 0.1) & (paint_frac < PAINT_CELL_FRAC) & (~stripe_zone)
    if valid_l.any():
        luma_raw = np.where(valid_l, bare_lu_sum / np.maximum(bare_op, 1e-6), np.nan)
        luma_fill = fill_nan_2d(luma_raw)
        luma_bare = ndimage.gaussian_filter(luma_fill, sigma=max(0.6, 0.06 / step), mode="nearest")
    else:
        luma_bare = bg_luma.copy()

    return {
        "hi_luma": hi_luma,
        "asph_f": asph_f,
        "bg_luma": bg_luma,
        "bg_luma_wide": bg_luma_wide,
        "n_miss_l": n_miss_l,
        "cell_lu_all": cell_lu_all,
        "has_all": has_all,
        "cnt_all": cnt_all,
        "op_dens": op_dens,
        "paint_frac": paint_frac,
        "stripe_zone": stripe_zone,
        "valid_l": valid_l,
        "luma_bare": luma_bare,
        "detail_map": detail_map,
    }


def compute_light_sun(bare, hole_mask):
    """Build normalized RGB illumination multiplier (`light`) and direct-sunlight mask (`sun`) from bare ground."""
    asph_f = bare["asph_f"]
    nd, ns = bare["bg_luma"].shape
    if asph_f is None:
        light = np.tile(np.array([0.92, 0.94, 0.98], dtype=np.float64), (nd, ns, 1))
        sun = np.zeros((nd, ns), dtype=np.float64)
        return light, sun, np.array([0.5, 0.5, 0.5], dtype=np.float64), 0.5

    asph_luma = bare["bg_luma"]
    ref_mask = ~hole_mask if int((~hole_mask).sum()) >= max(4, int(0.2 * nd * ns)) else np.ones((nd, ns), dtype=bool)
    ref_luma = float(np.percentile(asph_luma[ref_mask], 45))
    ref_rgb = np.array([float(np.percentile(asph_f[:, :, c][ref_mask], 45)) for c in range(3)])
    ratio = np.clip(asph_f / np.maximum(ref_rgb[None, None, :], 0.05), 0.35, 2.2)
    light = np.clip(np.power(ratio, 0.52) * np.array([0.92, 0.94, 0.98])[None, None, :], 0.52, 1.18)
    sun = np.clip((asph_luma - ref_luma * 1.05) / max(0.08, ref_luma * 0.75), 0.0, 1.0)
    return light, sun, ref_rgb, ref_luma


def detect_holes(bare, origin, along, across, step):
    """Detect manholes and grates using two complementary circular matched filters + edge fitting.

    1. Fine-detail rim matched filter: 3DGS splits splats around cast-iron rims and embossed lids, producing
       a closed 360-degree ring of small dense splats (op / smax) regardless of metal albedo.
    2. Dark-disk relative-contrast filter: detects darker covers/grates relative to surrounding bare ground
       with no absolute luma cap, verified by 16 outer point-probe rays and edge circularity to reject
       shadow bars, shadow gradients and painted stripe gaps.
    Returns (holes, log_lines).
    """
    luma_bare = bare["luma_bare"]
    valid_l = bare["valid_l"]
    stripe_zone = bare["stripe_zone"]
    detail_map = bare["detail_map"]
    op_dens = bare["op_dens"]
    paint_frac = bare["paint_frac"]
    cnt_all = bare["cnt_all"]
    cell_lu_all = bare["cell_lu_all"]
    has_all = bare["has_all"]

    nd, ns = luma_bare.shape
    ou, ov = origin
    au, av = along
    cu, cv = across
    log = [f"hi_luma={bare['hi_luma']:.3f}, grid={ns}x{nd}, step={step:g} m"]

    if not valid_l.any():
        log.append("no valid bare-ground cells for hole detection")
        return [], log

    valid_det = ~stripe_zone
    detail_valid_f = valid_det.astype(np.float64)
    detail_masked = np.where(valid_det, detail_map, 0.0)
    detail_s = ndimage.gaussian_filter(detail_masked, sigma=max(0.45, 0.045 / step), mode="nearest")

    valid_l_f = valid_l.astype(np.float64)
    inb_ones = np.ones((nd, ns), dtype=np.float64)
    pos_op = op_dens[op_dens > 0]
    med_op = float(np.median(pos_op)) if len(pos_op) > 0 else 1.0
    pos_det = detail_map[valid_det & (detail_map > 0)]
    med_det = float(np.median(pos_det)) if len(pos_det) > 0 else 1.0
    det_floor = max(1.0, RIM_DET_FLOOR_FRAC * med_det)

    best_rim = np.zeros((nd, ns), dtype=np.float64)
    best_rim_r = np.zeros((nd, ns), dtype=np.float64)
    best_dark = np.zeros((nd, ns), dtype=np.float64)
    best_dark_r = np.zeros((nd, ns), dtype=np.float64)

    for r in COVER_RADII_M:
        rad_k = int(math.ceil((r + RIM_OUT_OUTER_M + 0.05) / step))
        ky, kx = np.mgrid[-rad_k:rad_k + 1, -rad_k:rad_k + 1] * step
        kr = np.hypot(kx, ky)
        ang = np.arctan2(ky, kx)

        ring_m = np.exp(-0.5 * ((kr - r) / RIM_RING_SIGMA_M) ** 2)
        out_m = ((kr >= r + RIM_OUT_INNER_M) & (kr <= r + RIM_OUT_OUTER_M)).astype(np.float64)
        in_m = (kr <= r * 0.85).astype(np.float64)

        # --- Cue B: 8-sector circular fine-detail rim ---
        sec_r_det = []
        sec_o_det = []
        sec_ok = []
        for k_sec in range(8):
            a0 = -math.pi + k_sec * (math.pi / 4.0)
            a1 = a0 + math.pi / 4.0
            am = (ang >= a0) & (ang < a1)
            sw = ring_m * am
            ow = out_m * am
            sw /= sw.sum()
            ow /= ow.sum()

            r_v = ndimage.convolve(detail_valid_f, sw, mode="constant", cval=0.0)
            o_v = ndimage.convolve(detail_valid_f, ow, mode="constant", cval=0.0)
            r_inb = ndimage.convolve(inb_ones, sw, mode="constant", cval=0.0)
            o_inb = ndimage.convolve(inb_ones, ow, mode="constant", cval=0.0)
            r_d = ndimage.convolve(detail_masked, sw, mode="constant", cval=0.0) / np.maximum(r_v, 1e-6)
            o_d = ndimage.convolve(detail_masked, ow, mode="constant", cval=0.0) / np.maximum(o_v, 1e-6)
            sec_r_det.append(r_d)
            sec_o_det.append(o_d)
            sec_ok.append((r_inb > 0.5) & (o_inb > 0.35) & (r_v > 0.35) & (o_v > 0.30))

        sec_r_det = np.stack(sec_r_det, axis=0)
        sec_o_det = np.stack(sec_o_det, axis=0)
        sec_ok = np.stack(sec_ok, axis=0)
        n_ok_rim = sec_ok.sum(axis=0)
        raw_ratio = sec_r_det / np.maximum(sec_o_det, det_floor)
        dr_sort = np.sort(np.where(sec_ok, raw_ratio, np.inf), axis=0)
        rim_2nd = dr_sort[1]
        mid_idx = np.clip((n_ok_rim - 1) // 2, 0, 7)
        rim_med = np.take_along_axis(dr_sort, mid_idx[None, :, :], axis=0)[0]

        rw_all = ring_m / ring_m.sum()
        ring_sz = ndimage.convolve(stripe_zone.astype(np.float64), rw_all, mode="nearest")
        raw_rim_sc = rim_2nd * 0.4 + rim_med * 0.6
        rim_ok = (
            (n_ok_rim >= RIM_MIN_VALID_SECTORS)
            & (ring_sz < RIM_MAX_STRIPE_FRAC)
            & (rim_2nd >= RIM_MIN_SEC2_RATIO)
            & (rim_med >= RIM_MIN_MED_RATIO)
            & (raw_rim_sc >= RIM_MIN_SCORE)
        )
        rim_sc = np.where(rim_ok, raw_rim_sc, 0.0)
        better = rim_sc > best_rim
        best_rim = np.where(better, rim_sc, best_rim)
        best_rim_r = np.where(better, r, best_rim_r)

        # --- Cue A: coarse dark-disk proposal (relative bare-ground contrast, no absolute luma cap) ---
        iw = in_m / in_m.sum()
        ow_all = out_m / out_m.sum()
        in_v = ndimage.convolve(valid_l_f, iw, mode="constant", cval=0.0)
        out_v = ndimage.convolve(valid_l_f, ow_all, mode="constant", cval=0.0)
        in_l = ndimage.convolve(np.where(valid_l, luma_bare, 0.0), iw, mode="constant", cval=0.0) / np.maximum(in_v, 1e-6)
        out_l = ndimage.convolve(np.where(valid_l, luma_bare, 0.0), ow_all, mode="constant", cval=0.0) / np.maximum(out_v, 1e-6)
        in_op = ndimage.convolve(op_dens, iw, mode="constant", cval=0.0)
        in_pf = ndimage.convolve(paint_frac, iw, mode="constant", cval=0.0)

        rel_c = (out_l - in_l) / np.maximum(out_l, 0.05)
        dark_ok = (
            (in_v >= 0.65)
            & (out_v > 0.40)
            & (in_op >= DARK_MIN_OP_RATIO * med_op)
            & (in_pf < 0.30)
            & (rel_c >= DARK_PROPOSAL_CONTRAST)
        )
        dark_sc = np.where(dark_ok, rel_c, 0.0)
        better_d = dark_sc > best_dark
        best_dark = np.where(better_d, dark_sc, best_dark)
        best_dark_r = np.where(better_d, r, best_dark_r)

    g_lum_d, g_lum_s = np.gradient(luma_bare, step)
    thetas36 = np.linspace(0.0, 2.0 * math.pi, 36, endpoint=False)
    cos36, sin36 = np.cos(thetas36), np.sin(thetas36)
    thetas16 = np.linspace(0.0, 2.0 * math.pi, 16, endpoint=False)
    cos16, sin16 = np.cos(thetas16), np.sin(thetas16)
    ys_g, xs_g = np.mgrid[0:nd, 0:ns]

    def fit_rim(s0, d0, r0):
        def ring_obj(sc, dc, rr):
            xs = (sc + rr * cos36) / step
            yd = (dc + rr * sin36) / step
            if xs.min() < 0 or xs.max() > ns - 1 or yd.min() < 0 or yd.max() > nd - 1:
                return -1e9
            v_ring = ndimage.map_coordinates(detail_s, [yd, xs], order=1, mode="nearest")
            xo = (sc + (rr + 0.25) * cos36) / step
            yo = (dc + (rr + 0.25) * sin36) / step
            inb_o = (xo >= 0) & (xo <= ns - 1) & (yo >= 0) & (yo <= nd - 1)
            if int(inb_o.sum()) < 24:
                return -1e9
            v_out = ndimage.map_coordinates(detail_s, [yo[inb_o], xo[inb_o]], order=1, mode="nearest")
            diff = np.log(np.maximum(v_ring[inb_o], det_floor)) - np.log(np.maximum(v_out, det_floor))
            dsort = np.sort(diff)
            lo = max(1, int(0.15 * len(dsort)))
            hi = max(lo + 1, int(0.85 * len(dsort)))
            return float(np.mean(dsort[lo:hi]))

        best = (-1e9, s0, d0, r0)
        for dso in np.arange(-0.20, 0.201, 0.05):
            for ddo in np.arange(-0.20, 0.201, 0.05):
                for rr in np.arange(HOLE_MIN_RADIUS_M, 0.641, 0.04):
                    val = ring_obj(s0 + dso, d0 + ddo, rr)
                    if val > best[0]:
                        best = (val, s0 + dso, d0 + ddo, rr)
        _, bs, bd, br = best
        for dso in np.arange(-0.04, 0.041, 0.01):
            for ddo in np.arange(-0.04, 0.041, 0.01):
                for rr in np.arange(max(0.26, br - 0.05), min(0.70, br + 0.05) + 1e-6, 0.01):
                    val = ring_obj(bs + dso, bd + ddo, rr)
                    if val > best[0]:
                        best = (val, bs + dso, bd + ddo, rr)
        _, sc, dc, r_pk = best

        # Fit outer cover radius from the half-maximum drop of the radial detail profile.
        rs_prof = np.arange(0.15, 0.90, 0.02)
        prof = []
        for rr in rs_prof:
            xs = (sc + rr * cos36) / step
            yd = (dc + rr * sin36) / step
            inb = (xs >= 0) & (xs <= ns - 1) & (yd >= 0) & (yd <= nd - 1)
            if int(inb.sum()) < 18:
                prof.append(np.nan)
            else:
                prof.append(float(np.median(ndimage.map_coordinates(detail_s, [yd[inb], xs[inb]], order=1, mode="nearest"))))
        prof = np.array(prof, dtype=np.float64)
        pk_mask = (rs_prof >= 0.24) & (rs_prof <= 0.62) & (~np.isnan(prof))
        if not pk_mask.any():
            return sc, dc, r_pk, best[0]
        pk_idx = int(np.where(pk_mask)[0][np.argmax(prof[pk_mask])])
        r_peak = float(rs_prof[pk_idx])
        v_peak = float(prof[pk_idx])
        out_mask = (rs_prof >= r_peak + 0.22) & (rs_prof <= r_peak + 0.50) & (~np.isnan(prof))
        v_out = float(np.nanmedian(prof[out_mask])) if out_mask.any() else 0.0
        half_v = 0.5 * (v_peak + v_out)
        r_edge = r_peak
        for m in range(pk_idx, len(rs_prof) - 1):
            if math.isnan(prof[m]) or math.isnan(prof[m + 1]):
                break
            if prof[m] >= half_v and prof[m + 1] <= half_v:
                denom = max(prof[m] - prof[m + 1], 1e-9)
                t = (prof[m] - half_v) / denom
                r_edge = float(rs_prof[m] + t * (rs_prof[m + 1] - rs_prof[m]))
                break
        return sc, dc, r_edge, best[0]

    def fit_dark_and_verify(s0, d0, r0):
        def grad_obj(sc, dc, rr):
            xs = (sc + rr * cos36) / step
            yd = (dc + rr * sin36) / step
            inb = (xs >= 0) & (xs <= ns - 1) & (yd >= 0) & (yd <= nd - 1)
            if int(inb.sum()) < 24:
                return -1e9
            gs = ndimage.map_coordinates(g_lum_s, [yd[inb], xs[inb]], order=1, mode="nearest")
            gd = ndimage.map_coordinates(g_lum_d, [yd[inb], xs[inb]], order=1, mode="nearest")
            return float(np.mean(gs * cos36[inb] + gd * sin36[inb]))

        best = (-1e9, s0, d0, r0)
        for dso in np.arange(-0.16, 0.161, 0.04):
            for ddo in np.arange(-0.16, 0.161, 0.04):
                for rr in np.arange(max(0.26, r0 - 0.12), min(0.74, r0 + 0.18) + 1e-6, 0.02):
                    val = grad_obj(s0 + dso, d0 + ddo, rr)
                    if val > best[0]:
                        best = (val, s0 + dso, d0 + ddo, rr)
        _, bs, bd, br = best
        for dso in np.arange(-0.04, 0.041, 0.01):
            for ddo in np.arange(-0.04, 0.041, 0.01):
                for rr in np.arange(max(0.24, br - 0.04), min(0.76, br + 0.04) + 1e-6, 0.01):
                    val = grad_obj(bs + dso, bd + ddo, rr)
                    if val > best[0]:
                        best = (val, bs + dso, bd + ddo, rr)
        _, sc, dc, rr = best

        if not (HOLE_MIN_RADIUS_M <= rr <= HOLE_MAX_RADIUS_M):
            return None, f"radius {rr:.2f} m outside [{HOLE_MIN_RADIUS_M:.2f}, {HOLE_MAX_RADIUS_M:.2f}]"

        dist_g = np.hypot(xs_g * step - sc, ys_g * step - dc)
        in_disk = dist_g <= rr
        occ = float((cnt_all[in_disk] > 0).mean()) if in_disk.any() else 0.0
        if occ < DARK_MIN_OCC:
            return None, f"sparse interior (occupancy {occ:.2f} < {DARK_MIN_OCC:.2f})"

        in_mask = (dist_g <= 0.65 * rr) & valid_l
        if int(in_mask.sum()) < 4:
            return None, "too few valid interior bare-ground cells"
        in_lum = float(np.median(luma_bare[in_mask]))

        ray_contrasts = []
        for k_ray in range(16):
            vals = []
            for r_probe in (rr + 0.20, rr + 0.34):
                xp = (sc + r_probe * cos16[k_ray]) / step
                yp = (dc + r_probe * sin16[k_ray]) / step
                ix, iy = int(round(xp)), int(round(yp))
                if 0 <= ix < ns and 0 <= iy < nd and valid_l[iy, ix]:
                    vals.append(float(ndimage.map_coordinates(luma_bare, [[yp], [xp]], order=1, mode="nearest")[0]))
            if vals:
                ol = float(np.mean(vals))
                ray_contrasts.append((ol - in_lum) / max(ol, 0.05))

        if len(ray_contrasts) < DARK_MIN_VALID_RAYS:
            return None, f"only {len(ray_contrasts)}/16 valid outer bare-ground rays"
        rc_sort = sorted(ray_contrasts)
        rc_med = float(np.median(rc_sort))
        if rc_sort[0] < DARK_RAY_MIN_CONTRAST or rc_sort[1] < DARK_RAY_SEC2_CONTRAST or rc_med < DARK_RAY_MED_CONTRAST:
            return None, f"open side/shadow bar (ray min={rc_sort[0]:.2f}, 2nd={rc_sort[1]:.2f}, med={rc_med:.2f})"

        xs = (sc + rr * cos36) / step
        yd = (dc + rr * sin36) / step
        inb = (xs >= 0) & (xs <= ns - 1) & (yd >= 0) & (yd <= nd - 1)
        gs = ndimage.map_coordinates(g_lum_s, [yd[inb], xs[inb]], order=1, mode="nearest")
        gd = ndimage.map_coordinates(g_lum_d, [yd[inb], xs[inb]], order=1, mode="nearest")
        edge = gs * cos36[inb] + gd * sin36[inb]
        pos_frac = float((edge > DARK_EDGE_MIN_GRAD).mean())
        if pos_frac < DARK_EDGE_POS_FRAC:
            return None, f"weak circular edge ({pos_frac * 100:.0f}% positive)"

        return (sc, dc, rr, best[0]), f"occ={occ:.2f}, ray min={rc_sort[0]:.2f}, med={rc_med:.2f}, edge={pos_frac * 100:.0f}%"

    core = np.zeros((nd, ns), dtype=bool)
    if nd > 2 * HOLE_BORDER_CELLS and ns > 2 * HOLE_BORDER_CELLS:
        core[HOLE_BORDER_CELLS:-HOLE_BORDER_CELLS, HOLE_BORDER_CELLS:-HOLE_BORDER_CELLS] = True

    cands = []
    # 1) Fine-detail rim candidates
    ac_r = np.where(core, best_rim, 0.0)
    mf_r = ndimage.maximum_filter(ac_r, size=11)
    pjs, pis = np.nonzero((ac_r == mf_r) & (ac_r > 0.0))
    for j, i in zip(pjs, pis):
        s0, d0, r0 = float(i * step), float(j * step), float(best_rim_r[j, i])
        rs, rd, rr, fsc = fit_rim(s0, d0, r0)
        pu, pv = ou + rs * au + rd * cu, ov + rs * av + rd * cv
        if not (HOLE_MIN_RADIUS_M <= rr <= HOLE_MAX_RADIUS_M):
            log.append(f"REJECT [rim]  ({pu:.2f},{pv:.2f},r={rr:.2f}) sc={ac_r[j, i]:.2f}: radius out of range")
            continue
        # Reject bright painted road markings (e.g., shaded white crosswalk stripes).
        dist_g = np.hypot(xs_g * step - rs, ys_g * step - rd)
        in_all = (dist_g <= rr) & has_all
        out_bare = (dist_g >= rr + 0.15) & (dist_g <= rr + 0.45) & valid_l
        if in_all.any() and out_bare.any():
            in_lu = float(np.nanmedian(cell_lu_all[in_all]))
            out_lu = float(np.median(luma_bare[out_bare]))
            bright_ratio = in_lu / max(out_lu, 0.05)
            if bright_ratio > RIM_MAX_BRIGHT_RATIO:
                log.append(
                    f"REJECT [rim]  ({pu:.2f},{pv:.2f},r={rr:.2f}) sc={ac_r[j, i]:.2f}: "
                    f"bright paint marking (in/out luma={bright_ratio:.2f} > {RIM_MAX_BRIGHT_RATIO:.2f})"
                )
                continue
        log.append(f"ACCEPT [rim]  ({pu:.2f},{pv:.2f},r={rr:.2f}) sc={ac_r[j, i]:.2f} fit={fsc:.2f}")
        cands.append(("rim", float(ac_r[j, i]), float(fsc), rs, rd, pu, pv, rr))

    # 2) Dark-disk candidates
    ac_d = np.where(core, best_dark, 0.0)
    mf_d = ndimage.maximum_filter(ac_d, size=11)
    pjs, pis = np.nonzero((ac_d == mf_d) & (ac_d > 0.0))
    for j, i in zip(pjs, pis):
        s0, d0, r0 = float(i * step), float(j * step), float(best_dark_r[j, i])
        pu0, pv0 = ou + s0 * au + d0 * cu, ov + s0 * av + d0 * cv
        fit, msg = fit_dark_and_verify(s0, d0, r0)
        if fit is None:
            log.append(f"REJECT [dark] ({pu0:.2f},{pv0:.2f},r={r0:.2f}) sc={ac_d[j, i]:.2f}: {msg}")
            continue
        rs, rd, rr, fsc = fit
        pu, pv = ou + rs * au + rd * cu, ov + rs * av + rd * cv
        log.append(f"ACCEPT [dark] ({pu:.2f},{pv:.2f},r={rr:.2f}) sc={ac_d[j, i]:.2f} fit={fsc:.2f}: {msg}")
        cands.append(("dark", float(ac_d[j, i]), float(fsc), rs, rd, pu, pv, rr))

    # Non-maximum suppression across cues (rim fits take precedence when both fire on the same cover).
    cands.sort(key=lambda x: (0 if x[0] == "rim" else 1, -x[1]))
    kept = []
    for c in cands:
        if any(math.hypot(c[5] - k[5], c[6] - k[6]) < HOLE_MERGE_DIST_M for k in kept):
            log.append(f"MERGE  [{c[0]:4s}] ({c[5]:.2f},{c[6]:.2f},r={c[7]:.2f}) duplicate")
            continue
        kept.append(c)

    holes = [
        {
            "u": round(float(c[5]), 3),
            "v": round(float(c[6]), 3),
            "r": round(float(c[7]), 3),
            "source": "detected",
            "cue": c[0],
            "score": round(float(c[1]), 2),
            "fit": round(float(c[2]), 2),
        }
        for c in kept
    ]
    return holes, log


def merge_holes(detected, given_tuples, origin, along, across, grid_s, grid_d):
    """Combine hand-given (--hole) and detected holes, sorted along `along` then `across`."""
    ou, ov = origin
    au, av = along
    cu, cv = across

    merged = []
    for gu, gv, gr in given_tuples:
        merged.append({
            "u": round(float(gu), 3),
            "v": round(float(gv), 3),
            "r": round(float(gr), 3),
            "source": "given",
        })

    for dh in detected:
        if any(
            math.hypot(dh["u"] - gh["u"], dh["v"] - gh["v"]) < max(HOLE_MERGE_DIST_M, dh["r"], gh["r"])
            for gh in merged
        ):
            continue
        merged.append(dh)

    def sort_key(h):
        du = h["u"] - ou
        dv = h["v"] - ov
        return (du * au + dv * av, du * cu + dv * cv)

    merged.sort(key=sort_key)

    hole_mask = np.zeros(grid_s.shape, dtype=bool)
    for h in merged:
        du = h["u"] - ou
        dv = h["v"] - ov
        hs = du * au + dv * av
        hd = du * cu + dv * cv
        hole_mask |= ((grid_s - hs) ** 2 + (grid_d - hd) ** 2) <= (h["r"] ** 2)
    return merged, hole_mask


def save_debug_maps(debug_dir, h_med_f, luma_bare, light, sun, hole_mask, hole_log):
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
    Image.fromarray((np.clip(luma_bare, 0, 1) * 255).astype(np.uint8)).resize(size, Image.NEAREST).save(
        os.path.join(debug_dir, "road_luma_map.png")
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
    with open(os.path.join(debug_dir, "road_holes_log.txt"), "w", encoding="utf-8", newline="\n") as f:
        for line in hole_log:
            f.write(line + "\n")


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
    SMAX = np.asarray(w["smax"], dtype=np.float64)

    S_all = (U - ou) * au + (V - ov) * av
    D_all = (U - ou) * cu + (V - ov) * cv
    s_max = (ns - 1) * step
    d_max = (nd - 1) * step
    margin = max(0.6, 3.0 * step)

    footprint = (
        (S_all >= -margin) & (S_all <= s_max + margin)
        & (D_all >= -margin) & (D_all <= d_max + margin)
    )
    try:
        floor_grid, floor_h = stairs.load_floor()
    except FileNotFoundError:
        floor_grid = None

    def floor_at(x, z):
        if floor_grid is None or not floor_h.size:
            return np.zeros_like(x)
        return np.nan_to_num(stairs.floor_at(floor_grid, floor_h, x, z))

    footprint_idx = np.flatnonzero(footprint)
    ref = floor_at(w["x"][footprint_idx], w["z"][footprint_idx])
    offset = H[footprint_idx] - ref
    lo, hi = cfg["slab"]
    in_slab = (offset >= lo) & (offset <= hi)
    keep = footprint_idx[in_slab]
    if not keep.size:
        sys.exit(
            f"roadsurface: no ground splats found under line ({u0:g},{v0:g}) -> ({u1:g},{v1:g}) "
            f"within [{lo:g}, {hi:g}] m of the local floor"
        )

    band_lo, band_hi = floor_band(S_all[keep], D_all[keep], offset[in_slab], step)
    in_band = (offset[in_slab] >= band_lo) & (offset[in_slab] <= band_hi)
    keep = keep[in_band]
    sample_floor = ref[in_slab][in_band]
    S = S_all[keep]
    D = D_all[keep]
    H = H[keep]
    COL = COL[keep]
    OP = OP[keep]
    SMAX = SMAX[keep]
    LUMA = 0.2126 * COL[:, 0] + 0.7152 * COL[:, 1] + 0.0722 * COL[:, 2]

    tree = cKDTree(np.column_stack([S, D]))
    s_coords = np.arange(ns, dtype=np.float64) * step
    d_coords = np.arange(nd, dtype=np.float64) * step
    grid_s, grid_d = np.meshgrid(s_coords, d_coords)
    grid_pts = np.column_stack([grid_s.ravel(), grid_d.ravel()])

    # 1. Ground surface heights (hMed, hTop) with local plane detrending so slopes do not bias p50 or inflate p90.
    r_h = max(0.20, 1.5 * step)
    nbrs_h = tree.query_ball_point(grid_pts, r_h)
    grid_floor = floor_at(*scene.uv_to_xz(ou + au * grid_s + cu * grid_d, ov + av * grid_s + cv * grid_d))
    # Work in floor-relative heights across a mapped riser. Neighbor fill and smoothing
    # then transfer the measured surface offset across the step without rounding its edge.
    # On a continuous grade, fit world heights directly to avoid imprinting map quantization.
    stepped = any(np.any(np.abs(np.diff(grid_floor, axis=ax)) > LAYER_HALF_M) for ax in (0, 1))

    h_med = np.full(nd * ns, np.nan, dtype=np.float64)
    h_top = np.full(nd * ns, np.nan, dtype=np.float64)
    gs_flat = grid_s.ravel()
    gd_flat = grid_d.ravel()

    for k, idx in enumerate(nbrs_h):
        if len(idx) < 6:
            continue
        ia = np.asarray(idx, dtype=np.intp)
        floor_y = grid_floor.flat[k]
        hh = heights_at_node_floor(H[ia], sample_floor[ia], floor_y, stepped)
        op = OP[ia]
        ds, dd = S[ia] - gs_flat[k], D[ia] - gd_flat[k]
        near = ground_layer(hh, op, ds, dd, floor_y)
        if near.sum() < 4:
            continue
        opn = op[near]
        hn_adj = local_plane_detrend(ds[near], dd[near], hh[near], opn)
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
    datum = grid_floor if stepped else 0.0
    h_med_f = smooth_surface(h_med - datum, sigma_h) + datum
    h_top_f = smooth_surface(h_top - datum, sigma_h) + datum
    # Slope extrapolation at the border can otherwise push a fitted height outside the slab.
    h_med_f = np.clip(h_med_f, grid_floor + lo, grid_floor + hi)
    h_top_f = np.clip(h_top_f, grid_floor + lo, grid_floor + hi)
    h_top_f = np.maximum(h_top_f, h_med_f)
    # Count each measured node once, whether the raw measurement or its fitted
    # surface reaches an edge. NaNs in the raw grids exclude neighbor-filled nodes.
    near_lo = np.minimum(h_med, h_med_f) <= grid_floor + lo + SLAB_EDGE_DISTANCE_M
    near_hi = np.maximum(h_top, h_top_f) >= grid_floor + hi - SLAB_EDGE_DISTANCE_M

    # 2. Shared bare-ground model (used by both hole detection and light/sun estimation).
    bare = build_bare_ground(tree, S, D, H, COL, LUMA, OP, SMAX, h_med_f, s_coords, d_coords, step)

    # 3. Hole detection (unless --no-detect) + hand-given holes (--hole).
    if cfg["no_detect"]:
        detected_holes = []
        hole_log = ["detection disabled (--no-detect)"]
    else:
        detected_holes, hole_log = detect_holes(bare, (ou, ov), (au, av), (cu, cv), step)

    holes, hole_mask = merge_holes(detected_holes, cfg["given_holes"], (ou, ov), (au, av), (cu, cv), grid_s, grid_d)

    # 4. Bare-ground illumination (light RGB, sun mask) from the shared bare-ground model.
    light, sun, ref_rgb, ref_luma = compute_light_sun(bare, hole_mask)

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
        "captured": np.isfinite(h_med).astype(int).ravel().tolist(),
        "light": [round(float(x), 3) for x in light.ravel()],
        "sun": [round(float(x), 3) for x in sun.ravel()],
        "holes": holes,
        "note": (
            f"Ground surface (hMed, hTop), bare-ground illumination (light RGB, sun) and holes along "
            f"({u0:g},{v0:g}) -> ({u1:g},{v1:g}) (pad {pad:g} m, half {half:g} m, step {step:g} m, "
            f"slab {lo:g},{hi:g} m relative to floor; tools/roadsurface.py)"
        ),
    }
    stats = {
        "n_miss_h": n_miss_h,
        "n_slab_edge": int(np.count_nonzero(near_lo | near_hi)),
        "n_miss_l": bare["n_miss_l"],
        "h_min": float(h_med_f.min()),
        "h_max": float(h_med_f.max()),
        "ref_rgb": ref_rgb,
        "ref_luma": ref_luma,
        "h_med_f": h_med_f,
        "luma_bare": bare["luma_bare"],
        "light": light,
        "sun": sun,
        "hole_mask": hole_mask,
        "hole_log": hole_log,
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
        save_debug_maps(
            cfg["debug_dir"],
            stats["h_med_f"],
            stats["luma_bare"],
            stats["light"],
            stats["sun"],
            stats["hole_mask"],
            stats["hole_log"],
        )

    rel = os.path.relpath(out_path, scene.ROOT).replace("\\", "/")
    print(
        f"wrote {rel} ({os.path.getsize(out_path) // 1024} KB): "
        f"{payload['ns']}x{payload['nd']} at {payload['step']} m, "
        f"y=[{stats['h_min']:+.3f}..{stats['h_max']:+.3f}] m, "
        f"holes={len(payload['holes'])}, filled h:{stats['n_miss_h']} light:{stats['n_miss_l']}"
    )
    n_cells = payload["ns"] * payload["nd"]
    filled_fraction = stats["n_miss_h"] / n_cells
    if filled_fraction >= SLAB_FILL_WARN_FRACTION:
        print(f"  WARNING: {filled_fraction:.1%} of grid cells were filled from neighbors. "
              "If the ground leaves the slab, widen --slab LO,HI to include its full height range.")
    edge_fraction = stats["n_slab_edge"] / n_cells
    if edge_fraction >= SLAB_EDGE_WARN_FRACTION:
        print(f"  WARNING: {edge_fraction:.1%} of grid cells have measured surfaces within "
              f"{SLAB_EDGE_DISTANCE_M * 100:g} cm of a slab edge. Check the bounds and widen --slab LO,HI if needed.")
    for h in payload["holes"]:
        if h["source"] == "detected":
            print(
                f"  hole ({h['u']:+.3f}, {h['v']:+.3f}) r={h['r']:.3f} m "
                f"[detected, cue={h['cue']}, score={h['score']:.2f}, fit={h['fit']:.2f}]"
            )
            warn_floor = RIM_WARN_SCORE if h["cue"] == "rim" else DARK_WARN_SCORE
            if h["score"] < warn_floor:
                print(
                    f"  WARNING: low-confidence hole at ({h['u']:+.3f}, {h['v']:+.3f}) "
                    f"(cue={h['cue']}, score={h['score']:.2f} < {warn_floor:g}); confirm in --debug "
                    f"road_holes_log.txt / road_luma_map.png, or specify --hole u,v,r (or --no-detect)"
                )
        else:
            print(f"  hole ({h['u']:+.3f}, {h['v']:+.3f}) r={h['r']:.3f} m [given]")


if __name__ == "__main__":
    main()

"""Heights at points of the room frame, for graphics that stand in the scan (src/gfxItems.ts): the ground there (the
densest thin layer below 1 m) and the underside of whatever is overhead (the first height above --above where opaque
splats become dense), from the splats within a radius. Use the ground for an item's `ground`, `base` or `post.floor`
and the underside for a dimension's `top` or a sign's `hangTo`. Measure two or three points on the same structure:
they should agree to a few centimeters before a number goes on screen ([gfx-facts]).
Each point's "opacity by height" line, for people, stops at 400 characters ("..."); --profile adds the whole of it
as JSON on the next line, "   profile: [[height, opacity], ...]" (each 0.05 m bin from 2 m up by its lower edge),
which scripts/gfx-add.mts reads to find what a sign or a board hangs from.
With --nearby REACH the three points define the pin and its two side probes. Return the nearest sampled floor pin
under a captured underside within 10 m as JSON, or null. --ground sets the floor if the caller supplied it.
usage: python -I tools/vclear.py <u> <v> [<u> <v> ...] [--r 0.35] [--above 2.5] [--profile] [--place <name|index>]"""
import sys, os, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

a = list(sys.argv[1:])


def opt(name, default):
    if name in a:
        i = a.index(name)
        v = float(a[i + 1])
        del a[i:i + 2]
        return v
    return default


r, above = opt('--r', 0.35), opt('--above', 2.5)
reach, fixed_ground = opt('--nearby', None), opt('--ground', None)
whole = '--profile' in a
if whole:
    a.remove('--profile')
if not a or len(a) % 2:
    sys.exit(__doc__)
pts = [(float(a[i]), float(a[i + 1])) for i in range(0, len(a), 2)]
w = scene.world(min_op=0.3)
U, V = scene.to_uv(w['x'], w['z'])
bins = np.arange(-1.0, 30.0, 0.05)
lo_edge = bins[:-1]


def measurement(h, op):
    hist, _ = np.histogram(h, bins=bins, weights=op)
    low = lo_edge < 1.0
    g = lo_edge[low][np.argmax(hist[low])] + 0.025
    k = np.abs(h - g) < 0.1
    ground = float(np.average(h[k], weights=op[k])) if k.sum() else float('nan')  # opacity-weighted, within 10 cm of the layer
    hi = lo_edge > above
    up = np.flatnonzero(hi & (hist > max(3.0, 0.15 * hist[hi].max(initial=0))))
    return hist, ground, float(lo_edge[up[0]]) if len(up) else None


def nearby():
    from scipy.spatial import cKDTree

    pin = np.array(pts[0])
    offsets = np.asarray(pts) - pin
    # Bound the spatial index to the search disk, including both side probes and their measurement radii.
    local = np.hypot(U - pin[0], V - pin[1]) <= 10 + r + np.linalg.norm(offsets, axis=1).max()
    xy = np.column_stack((U[local], V[local]))
    h, op = w['h'][local], w['op'][local]
    tree = cKDTree(xy)
    # Search occupied 10 cm cells nearest first. Do not suggest a cell outside a beam just because the 35 cm
    # measurement disk at its edge can see the beam.
    high = fixed_ground if fixed_ground is not None else 1.15  # the default ground is measured below 1 m
    overhead = (h >= above) & (h <= high + reach + 0.05)
    step = 0.1
    cells = np.unique(np.rint((xy[overhead] - pin) / step).astype(int), axis=0)
    for i, j in sorted(cells.tolist(), key=lambda ij: ij[0]**2 + ij[1]**2):
        if i == 0 and j == 0:
            continue
        if i*i + j*j > (10 / step)**2:
            break
        at = np.round(pin + np.array([i, j]) * step, 3)
        center, left, right = tree.query_ball_point(at + offsets, r)
        if min(len(center), len(left), len(right)) < 50:
            continue
        hist, ground, under = measurement(h[center], op[center])
        if under is None:
            continue
        # Require a locally dense lower face crossing the pin in both axes, with clear space immediately below.
        # Vertical faces and isolated overhead splats can also produce a peak in a wide measurement disk.
        delta = xy[center] - at
        local_h, local_op = h[center], op[center]
        face = (np.abs(local_h - (under + 0.025)) <= 0.075) & (np.hypot(*delta.T) <= 0.16)
        weight = local_op[face].sum()
        if weight <= 3:
            continue
        if (delta[face].min(axis=0) >= -0.03).any() or (delta[face].max(axis=0) <= 0.03).any():
            continue
        below = (lo_edge >= under - 0.5) & (lo_edge < under - 0.1)
        if hist[below].sum() >= weight:
            continue
        if fixed_ground is None:
            floors = np.round([ground] + [measurement(h[k], op[k])[1] for k in (left, right)], 3)
            if not np.all(np.isfinite(floors)) or np.ptp(floors) > 0.03 + 1e-12:
                continue
            ground = float(np.median(floors))
        else:
            ground = fixed_ground
        if not 2.2 <= round(under, 2) - ground <= reach + 1e-9:
            continue
        return dict(u=at[0], v=at[1], y=round(under, 2))


if reach is not None:
    if len(pts) != 3 or reach <= 0:
        sys.exit('--nearby needs a positive reach and three points')
    print(json.dumps(nearby()))
    sys.exit(0)

for u, v in pts:
    m = np.hypot(U - u, V - v) < r
    h, op = w['h'][m], w['op'][m]
    if m.sum() < 50:
        print(f'UV ({u:.2f}, {v:.2f}) r {r}: only {int(m.sum())} splats here; is the point inside the scan?')
        continue
    hist, ground, under = measurement(h, op)
    if under is not None:
        gap = hist[(lo_edge > ground + 0.4) & (lo_edge < under - 0.2)].sum()
        print(f'UV ({u:.2f}, {v:.2f}) r {r}: {int(m.sum())} splats; ground {ground:+.3f} m; underside overhead {under:.2f} m; '
              f'clear {under - ground:.2f} m; opacity in the gap {gap:.1f} (near 0 = nothing hangs between)')
    else:
        print(f'UV ({u:.2f}, {v:.2f}) r {r}: {int(m.sum())} splats; ground {ground:+.3f} m; nothing dense overhead above {above} m')
    prof = ' '.join(f'{lo_edge[i]:.1f}:{hist[i]:.0f}' for i in range(len(hist)) if hist[i] > 2 and lo_edge[i] > 2.0)
    print('   opacity by height above 2 m:', prof if len(prof) <= 400 else prof[:400] + ' ...')
    if whole:  # every bin from 2 m up, for a program: nothing is cut
        pairs = [[round(float(lo_edge[i]), 2), round(float(hist[i]), 1)] for i in range(len(hist))
                 if hist[i] > 0 and lo_edge[i] > 2.0 - 1e-6]  # not `bins`: the next point's histogram needs the edges
        print('   profile:', json.dumps(pairs))

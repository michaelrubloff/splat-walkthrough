"""The wall at a point the user clicked, for graphics that hang on it (src/gfxPlan.ts WallFit; node scripts/gfx-add.mts
runs it for the kinds that measure "wall"). Fits the wall's line in the floor plan to the splats within --r of the
point and within a height band --band tall centred on it (PCA in the floor plane, as tools/walls.py; two refits on the
splats within 0.15 m of the line drop what stands in front), turns its normal toward --toward (where the walker
stands), then follows the flat wall from the point: sideways at the point's height for `width`, and upward for `top`
(splats within 0.05 m of the plane; a gap over 0.3 m ends the run). The ground is vclear's, 0.4 m in front of the wall.
usage: python -I tools/wallat.py U,V,Y --toward U,V [--r 0.5] [--band 0.6] [--json] [--place <name|index>]
--json prints one line: {"at": [u, v, y], "normal": [u, v], "along": [u, v], "ground", "width", "top", "rms"} in the
room frame (meters); `at` is the point snapped onto the wall, `along` the viewer's right when facing it, `ground` null
when there is no floor to measure there. No wall at the point: prints "no wall at <u>,<v>,<y>: <reason>" and exits 2."""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

MIN_SPLATS = 150  # within --r of the point in the band
MAX_RMS = 0.04  # m, the plane fit's residual
MAX_TILT = 20.0  # degrees from vertical
TRIM = (0.15, 0.15)  # m: each refit keeps the splats this close to the previous line
ON_PLANE = 0.05  # m: a splat this close to the plane is part of the flat wall
MAX_GAP = 0.3  # m: a longer gap between such splats ends the flat run
GROUND_OUT = 0.4  # m in front of the wall where the ground is measured (vclear's radius and method)

a = list(sys.argv[1:])


def opt(name, default):
    if name not in a:
        return default
    i = a.index(name)
    if i + 1 >= len(a):
        sys.exit(f'{name} needs a value')
    value = a[i + 1]
    del a[i:i + 2]
    return value


def numbers(text, count, what):
    try:
        values = [float(s) for s in text.split(',')]
    except ValueError:
        values = []
    if len(values) != count or not all(np.isfinite(values)):
        sys.exit(f'{what} needs {count} comma-separated numbers, got "{text}"')
    return values


as_json = '--json' in a
a = [s for s in a if s != '--json']
toward_arg = opt('--toward', None)
r = numbers(opt('--r', '0.5'), 1, '--r')[0]
band = numbers(opt('--band', '0.6'), 1, '--band')[0]
if len(a) != 1 or toward_arg is None:
    sys.exit(__doc__)
if r <= 0 or band <= 0:
    sys.exit('--r and --band need positive numbers')
u, v, y = numbers(a[0], 3, 'the point U,V,Y')
toward = np.array(scene.uv_to_xz(*numbers(toward_arg, 2, '--toward')))


def no_wall(reason):
    print(f'no wall at {u:.2f},{v:.2f},{y:.2f}: {reason}', file=sys.stderr)
    sys.exit(2)


def run(values, start):
    """The unbroken run of sorted values through `start`: (lowest, highest), each gap at most MAX_GAP."""
    values = np.sort(values)
    up = np.concatenate([[start], values[values >= start]])
    down = np.concatenate([[start], values[values < start][::-1]])
    hi = up[:np.argmax(np.append(np.diff(up) > MAX_GAP, True)) + 1][-1]
    lo = down[:np.argmax(np.append(-np.diff(down) > MAX_GAP, True)) + 1][-1]
    return float(lo), float(hi)


def ground_at(x, z):
    """vclear.py's ground: the densest thin layer below 1 m within 0.35 m (opacity-weighted), or None."""
    m = np.hypot(X - x, Z - z) < 0.35
    if m.sum() < 50:
        return None
    h, op = H[m], OP[m]
    edges = np.arange(-1.0, 30.0, 0.05)
    lo_edge = edges[:-1]
    hist, _ = np.histogram(h, bins=edges, weights=op)
    low = lo_edge < 1.0
    g = lo_edge[low][np.argmax(hist[low])] + 0.025
    k = np.abs(h - g) < 0.1
    return float(np.average(h[k], weights=op[k])) if k.sum() else None


w = scene.world(min_op=0.3)  # vclear's splats; the wall itself uses the opaque ones, as walls.py
X, Z, H, OP = w['x'], w['z'], w['h'], w['op']
solid = OP > 0.5
p = np.array(scene.uv_to_xz(u, v))
near = solid & (np.hypot(X - p[0], Z - p[1]) < r) & (np.abs(H - y) <= band / 2)
count = int(near.sum())
if count < MIN_SPLATS:
    no_wall(f'fewer than {MIN_SPLATS} splats within {r:g} m in the band ({count} in a band {band:g} m tall)')

q, qh = np.stack([X[near], Z[near]], 1), H[near]
keep = np.ones(len(q), bool)
for trim in TRIM + (None,):
    c = q[keep].mean(0)
    ev, V = np.linalg.eigh(np.cov((q[keep] - c).T))
    t = V[:, 1]
    n = np.array([-t[1], t[0]])
    if trim is None:
        break
    closer = np.abs((q - c) @ n) < trim
    if closer.sum() < 3:
        break
    keep = closer

# How far the plane leans: the least spread direction of the same splats in 3D.
p3 = np.column_stack([q[keep][:, 0], qh[keep], q[keep][:, 1]])
_, V3 = np.linalg.eigh(np.cov((p3 - p3.mean(0)).T))
tilt = float(np.degrees(np.arcsin(min(1.0, abs(V3[1, 0])))))
if tilt > MAX_TILT:
    no_wall(f'more than {MAX_TILT:g} degrees from vertical ({tilt:.0f} degrees)')
rms = float(np.sqrt(max(ev[0], 0.0)))
if rms > MAX_RMS:
    no_wall(f'rms above {MAX_RMS:g} m ({rms:.3f} m)')

at = p - ((p - c) @ n) * n
if (toward - at) @ n < 0:
    n = -n
right = np.array([n[1], -n[0]])  # facing the wall (along -n) with up = +Y: right = forward x up, in world x, z

d = (X - at[0]) * n[0] + (Z - at[1]) * n[1]
s = (X - at[0]) * right[0] + (Z - at[1]) * right[1]
on = solid & (np.abs(d) <= ON_PLANE)
lo, hi = run(s[on & (np.abs(H - y) <= band / 2)], 0.0)
_, top = run(H[on & (np.abs(s) <= r) & (H >= y)], y)
ground = ground_at(*(at + GROUND_OUT * n))

au, av = scene.to_uv(at[0], at[1])
dir_uv = lambda dxz: [round(float(dxz @ scene.A), 4), round(float(dxz @ scene.N), 4)]  # noqa: E731
fit = {'at': [round(float(au), 4), round(float(av), 4), round(y, 4)], 'normal': dir_uv(n), 'along': dir_uv(right),
       'ground': None if ground is None else round(ground, 4), 'width': round(hi - lo, 3), 'top': round(top, 3),
       'rms': round(rms, 4)}
if as_json:
    print(json.dumps(fit))
else:
    g = 'not measured' if ground is None else f'{ground:+.3f} m'
    print(f'wall at {au:.2f},{av:.2f},{y:.2f}: rms {rms:.3f} m from {count} splats, faces ({fit["normal"][0]:.2f}, '
          f'{fit["normal"][1]:.2f}), along ({fit["along"][0]:.2f}, {fit["along"][1]:.2f}); flat {hi - lo:.2f} m wide '
          f'({-lo:.2f} m to the left, {hi:.2f} m to the right), clear to {top:.2f} m; ground {g}')

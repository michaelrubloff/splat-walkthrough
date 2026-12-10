"""The wall at a point the user clicked, for graphics that hang on it (src/gfxPlan.ts WallFit; node scripts/gfx-add.mts
runs it for the kinds that measure "wall"). Fits the wall's line in the floor plan to the splats within --r of the
point and within a height band --band tall centred on it (PCA in the floor plane, as tools/walls.py; two refits on the
splats within 0.15 m of the line drop what stands in front). A fit whose rms is too high is tried once more within
0.25 m: a pillar or column face is often narrower than 1 m, and a wider circle takes in its corners. It then turns the
normal toward --toward (where the walker stands) and follows the flat wall from the point: sideways at the point's
height for `width`, and upward for `top` (splats within 0.05 m of the plane; a gap over 0.3 m ends the run). `at` is
the point moved onto the front of the wall the camera sees (the 95th percentile along the normal of the splats the fit
kept, within the radius used), so a piece's standoff is measured from there even on a curved column, and a pipe, a lamp
or a sign standing in front of the wall does not pull it off the wall: when the front of all the band's splats is more
than 0.05 m in front of it, a warning on stderr says how far (`clutter`; splats behind the wall are named as such). What
stands within 0.15 m of the wall (a conduit, a ledge, a frame) is kept with it and does move `at` onto its front, as a
rough wall or a column's curve does: when that front stands more than 0.05 m off the fitted plane, a warning says so,
naming all three (the fit cannot tell them apart). The ground is the
floor 0.4 m in front of the wall: the highest dense, level layer within 8 m below the point (an upper floor on an upper
level rather than the street under it; the street under a sign high on a facade).
usage: python -I tools/wallat.py U,V,Y --toward U,V [--r 0.5] [--band 0.6] [--json] [--place <name|index>]
--json prints one line: {"at": [u, v, y], "normal": [u, v], "along": [u, v], "ground", "width", "top", "rms", "r",
"clutter"} in the room frame (meters); `at` is the point snapped onto the wall, `along` the viewer's right when facing
it, `rms` the plane fit's residual, `r` the radius the fit used, `clutter` how far the front of all the band's splats
stands out from `at` (something in front of the wall when over 0.05 m; below -0.05 m, splats behind it would have put
`at` further back). No wall at the point: prints
"no wall at <u>,<v>,<y>: <reason>" and exits 2."""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

MIN_SPLATS = 150  # within --r of the point in the band
MAX_RMS = 0.04  # m, the plane fit's residual
MAX_TILT = 20.0  # degrees from vertical
RETRY_R = 0.25  # m: the radius of the second try when the rms is too high
TRIM = (0.15, 0.15)  # m: each refit keeps the splats this close to the previous line
ON_PLANE = 0.05  # m: a splat this close to the plane is part of the flat wall
MAX_GAP = 0.3  # m: a longer gap between such splats ends the flat run
GROUND_OUT = 0.4  # m in front of the wall where the floor is measured
GROUND_R = 0.35  # m around that point (vclear's radius)
FLOOR_BELOW = 8.0  # m: how far below the point the floor may be (a sign high on a facade over a street)
FRONT = 95  # percentile of the kept splats along the normal that `at` is moved to: the surface the camera sees
CLUTTER = 0.05  # m: the front of all the band's splats this far from `at` is something in front of the wall (warned)
PROUD = 0.05  # m: the kept splats' front this far off their plane is something close to the wall, kept (warned)
LAYER = 0.05  # m: the height step of the floor search
CELL = 0.1  # m: a floor layer must reach FLOOR_COVER of these cells around the point (level, not a pipe or a ledge)
FLOOR_COVER = 0.4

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


def fit_within(radius):
    """The wall's line fitted to the band's splats within `radius`: {'c', 'n', 'rms', 'q' (those splats in x, z), 'keep'
    (which of them the last refit kept: the wall, not what stands in front of it)}, plus 'fail' (the reason) when it is
    no wall; a fit that failed on its rms keeps 'rms'."""
    near = solid & (np.hypot(X - p[0], Z - p[1]) < radius) & (np.abs(H - y) <= band / 2)
    count = int(near.sum())
    if count < MIN_SPLATS:
        return {'fail': f'fewer than {MIN_SPLATS} splats within {radius:g} m in the band ({count} in a band {band:g} m tall)'}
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
        return {'fail': f'more than {MAX_TILT:g} degrees from vertical ({tilt:.0f} degrees)'}
    fit = {'c': c, 'n': n, 'rms': float(np.sqrt(max(ev[0], 0.0))), 'q': q, 'keep': keep}
    if fit['rms'] > MAX_RMS:
        fit['fail'] = f'rms above {MAX_RMS:g} m ({fit["rms"]:.3f} m)'
    return fit


def floor_below(x, z, top):
    """The floor at (x, z): the highest layer within FLOOR_BELOW under `top` that is dense (vclear's threshold) and
    level (it reaches FLOOR_COVER of the cells around the point). Its opacity-weighted height, or None."""
    m = (np.hypot(X - x, Z - z) < GROUND_R) & (H <= top) & (H > top - FLOOR_BELOW)
    if m.sum() < 50:
        return None
    h, op = H[m], OP[m]
    cell = np.stack([np.rint((X[m] - x) / CELL), np.rint((Z[m] - z) / CELL)], 1).astype(int)
    span = int(np.ceil(GROUND_R / CELL))
    grid = np.arange(-span, span + 1)
    inside = np.hypot(*np.meshgrid(grid, grid)) * CELL < GROUND_R  # [z, x] cells whose centre is within GROUND_R
    edges = top - FLOOR_BELOW + LAYER * np.arange(int(round(FLOOR_BELOW / LAYER)) + 1)
    hist, _ = np.histogram(h, bins=edges, weights=op)
    for i in np.where(hist > max(3.0, 0.15 * hist.max()))[0][::-1]:
        layer = cell[(h >= edges[i]) & (h <= edges[i + 1])]
        layer = layer[(np.abs(layer) <= span).all(1)]
        layer = layer[inside[layer[:, 1] + span, layer[:, 0] + span]]
        if len(np.unique(layer, axis=0)) >= FLOOR_COVER * inside.sum():
            k = np.abs(h - (edges[i] + edges[i + 1]) / 2) < 0.1
            return float(np.average(h[k], weights=op[k]))
    return None


w = scene.world(min_op=0.3)  # vclear's splats; the wall itself uses the opaque ones, as walls.py
X, Z, H, OP = w['x'], w['z'], w['h'], w['op']
solid = OP > 0.5
p = np.array(scene.uv_to_xz(u, v))

used = r
fit = fit_within(r)
if 'fail' in fit and 'rms' in fit and r > RETRY_R:
    print(f'wallat: rms {fit["rms"]:.3f} m within {r:g} m is above {MAX_RMS:g} m (a corner or an edge in the circle?); '
          f'fitting again within {RETRY_R:g} m', file=sys.stderr)
    first, fit, used = fit, fit_within(RETRY_R), RETRY_R
    if 'fail' in fit:
        no_wall(f'rms above {MAX_RMS:g} m ({first["rms"]:.3f} m at r {r:g}, {fit["rms"]:.3f} m at r {RETRY_R:g})'
                if 'rms' in fit else f'rms above {MAX_RMS:g} m ({first["rms"]:.3f} m at r {r:g}); at r {RETRY_R:g} {fit["fail"]}')
if 'fail' in fit:
    no_wall(fit['fail'])
c, n, rms = fit['c'], fit['n'], fit['rms']

on_plane = p - ((p - c) @ n) * n  # the point on the fitted plane: width and top are measured from it
if (toward - on_plane) @ n < 0:
    n = -n
right = np.array([n[1], -n[0]])  # facing the wall (along -n) with up = +Y: right = forward x up, in world x, z
# A curved or rough surface stands in front of the plane through it: `at` goes to its front, as the camera sees it,
# taken over the splats the fit kept, so a pipe or a lamp in front of the wall does not pull it off the wall.
front = lambda splats: float(np.percentile((splats - on_plane) @ n, FRONT))  # noqa: E731
proud = front(fit['q'][fit['keep']])  # how far `at` stands off the fitted plane
at = on_plane + proud * n
clutter = front(fit['q']) - proud  # where all the band's splats would have put it, beyond `at`
if clutter > CLUTTER:
    print(f'wallat: splats stand {clutter:.2f} m in front of the wall within {used:g} m of the point (a pipe, a lamp, '
          f'a sign?); `at` is on the wall itself', file=sys.stderr)
elif clutter < -CLUTTER:
    print(f'wallat: splats stand behind the wall within {used:g} m of the point (a recess, a window, the far side of a '
          f'thin wall?); counted with it, they would put `at` {-clutter:.2f} m further back', file=sys.stderr)
# Within the trim, a conduit, a ledge or a frame is kept with the wall's own splats and `at` goes to its front. A wall
# that is only rough (an rms over about 0.03 m) or curved (a broad column) puts its front as far off the plane, and the
# fit cannot tell these apart: the warning names all three.
if abs(proud) > PROUD:
    side = 'in front of' if proud > 0 else 'behind'
    print(f'wallat: the splats taken for the wall stand {abs(proud):.2f} m {side} its fitted plane within '
          f'{used:g} m of the point (a rough wall, a curved one such as a column, or a conduit, a ledge or a frame '
          f'close to it); `at` is on their front', file=sys.stderr)

d = (X - on_plane[0]) * n[0] + (Z - on_plane[1]) * n[1]
s = (X - on_plane[0]) * right[0] + (Z - on_plane[1]) * right[1]
on = solid & (np.abs(d) <= ON_PLANE)
lo, hi = run(s[on & (np.abs(H - y) <= band / 2)], 0.0)
_, top = run(H[on & (np.abs(s) <= used) & (H >= y)], y)
ground = floor_below(*(at + GROUND_OUT * n), y)
if ground is None:
    no_wall(f'no floor within {FLOOR_BELOW:g} m below')

au, av = scene.to_uv(at[0], at[1])
r4 = lambda x: round(float(x), 4) + 0.0  # noqa: E731  (+ 0.0: no "-0.0")
dir_uv = lambda dxz: [r4(dxz @ scene.A), r4(dxz @ scene.N)]  # noqa: E731
out = {'at': [r4(au), r4(av), r4(y)], 'normal': dir_uv(n), 'along': dir_uv(right), 'ground': r4(ground),
       'width': round(hi - lo, 3), 'top': round(top, 3), 'rms': r4(rms), 'r': round(used, 3), 'clutter': r4(clutter)}
if as_json:
    print(json.dumps(out))
else:
    print(f'wall at {au:.2f},{av:.2f},{y:.2f}: rms {rms:.3f} m within {used:g} m, faces ({out["normal"][0]:.2f}, '
          f'{out["normal"][1]:.2f}), along ({out["along"][0]:.2f}, {out["along"][1]:.2f}); flat {hi - lo:.2f} m wide '
          f'({-lo:.2f} m to the left, {hi:.2f} m to the right), clear to {top:.2f} m; ground {ground:+.3f} m')

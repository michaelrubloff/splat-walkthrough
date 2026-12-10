"""Stairs: the floor profile along a line, and (Task 3) a check that the walker climbs and descends them like a person.

usage:
  python -I tools/stairs.py profile U0,V0 U1,V1 [--plot out.png]
      floor height along the segment (room frame) from src/generated/floor.json: each riser's position and rise, and
      each tread's depth. Exit 1 if a rise is outside 0.12-0.22 m or a tread is under 0.25 m.
"""
import json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RISE_MIN, RISE_MAX, TREAD_MIN = 0.12, 0.22, 0.25


def load_floor():
    """The floor-height map of the place being worked on (tools/scene.py --place; the first place by default)."""
    f = scene.load_floor_grid()
    h = np.array([np.nan if v is None else v for v in f['h']], dtype=float).reshape(f['nz'], f['nx'])
    return f, h


def floor_at(f, h, x, z):
    """Nearest cell, as src/floor.ts does; NaN outside or where there is no floor."""
    ix = np.floor((np.asarray(x) - f['x0']) / f['res']).astype(int)
    iz = np.floor((np.asarray(z) - f['z0']) / f['res']).astype(int)
    ok = (ix >= 0) & (ix < f['nx']) & (iz >= 0) & (iz < f['nz'])
    out = np.full(np.shape(ix), np.nan)
    out[ok] = h[iz[ok], ix[ok]]
    return out


def risers(d, y, jump=0.06, merge=0.08, side=0.08):
    """Riser positions along a sampled profile (nearest-cell floor, so edges are sharp jumps). Jumps closer than `merge`
    form one edge; its rise is the median tread level `side` meters after it minus the one before it. Edges rising less
    than `jump` are noise. Returns [(position, rise)], rise signed (+ = up along the line)."""
    step = d[1] - d[0]
    n = max(1, int(round(side / step)))
    gap = max(1, int(round(merge / step)))
    jumps = np.nonzero(np.abs(np.diff(y)) > 0.02)[0]
    out = []
    k = 0
    while k < len(jumps):
        a = b = jumps[k]
        while k + 1 < len(jumps) and jumps[k + 1] - b <= gap:
            k += 1
            b = jumps[k]
        before = np.median(y[max(0, a - n + 1):a + 1])
        after = np.median(y[b + 1:min(len(y), b + 1 + n)])
        if abs(after - before) > jump:
            out.append(((d[a] + d[b + 1]) / 2, after - before))
        k += 1
    return out


def profile(args):
    f, h = load_floor()
    (u0, v0), (u1, v1) = (map(float, a.split(',')) for a in args[:2])
    x0, z0 = scene.uv_to_xz(u0, v0)
    x1, z1 = scene.uv_to_xz(u1, v1)
    L = float(np.hypot(x1 - x0, z1 - z0))
    d = np.arange(0, L, 0.01)
    x, z = x0 + (x1 - x0) * d / L, z0 + (z1 - z0) * d / L
    y = floor_at(f, h, x, z)
    # bridge single missing cells so a hole doesn't read as a riser
    nan = np.isnan(y)
    if nan.any() and (~nan).any():
        y[nan] = np.interp(d[nan], d[~nan], y[~nan])
    R = risers(d, y)
    print(f'profile U{u0},V{v0} -> U{u1},V{v1}: {L:.2f} m, floor {y[0]:.2f} -> {y[-1]:.2f} m, {len(R)} risers')
    bad = 0
    edges = [0.0] + [p for p, _ in R] + [L]
    for k, (p, r) in enumerate(R):
        tread = edges[k + 2] - p if k + 2 < len(edges) else float('nan')
        flag = ''
        if not (RISE_MIN <= abs(r) <= RISE_MAX):
            flag += ' RISE?'
        if k + 1 < len(R) and tread < TREAD_MIN:
            flag += ' TREAD?'
        bad += bool(flag)
        print(f'  riser {k + 1:2d} at {p:6.2f} m: rise {r:+.3f} m, tread after {tread:5.2f} m{flag}')
    if R:
        rs = np.abs([r for _, r in R])
        tr = np.diff([p for p, _ in R])
        print(f'rises {rs.min():.3f}-{rs.max():.3f} m (median {np.median(rs):.3f}); '
              f'treads {tr.min() if len(tr) else float("nan"):.2f}-{tr.max() if len(tr) else float("nan"):.2f} m')
    if '--plot' in args:
        from PIL import Image, ImageDraw
        W, H = 1200, 400
        im = Image.new('RGB', (W, H), (16, 16, 20))
        dr = ImageDraw.Draw(im)
        lo, hi = np.nanmin(y) - 0.2, np.nanmax(y) + 0.2
        pts = [(W * dd / L, H - H * (yy - lo) / (hi - lo)) for dd, yy in zip(d[::3], y[::3])]
        dr.line(pts, fill=(240, 200, 80), width=2)
        for p, _ in R:
            dr.line([(W * p / L, 0), (W * p / L, H)], fill=(80, 80, 140))
        im.save(args[args.index('--plot') + 1])
    print('FAIL' if bad else 'PASS')
    return 1 if bad else 0


EDGE_MIN = 0.06       # a footfall at least this far from a riser edge
Y_TOL = 0.03          # the footfall's tread height matches the floor there
VZ_MAX = 0.6          # m/s, lens vertical speed (0.2 s smoothing)
AZ_MAX = 3.0          # m/s^2, lens vertical acceleration (0.2 s smoothing)
# m/s^2 rms vertical acceleration on stairs. Measured on the test walk: flat walking (gait bob only, what a smooth
# constant-rate descent reduces to) 0.32; a straight ramp between footfalls 0.48; STAIR_STEPPINESS 0.6 0.57; pure steps 0.75.
RHYTHM_MIN = 0.45
# gross errors only (a lens inside the steps or floating above them): looking down pivots the phone at the wrist and
# lowers the lens a few cm, so the eye-height target (1.62-1.68 m on near-level views) lives in scripts/camheight.mts
HEIGHT_BAND = (1.45, 1.80)


def smooth(a, k):
    return np.convolve(np.pad(a, k // 2, mode='edge'), np.ones(k) / k, mode='valid')


def edge_distance(f, h, px, pz, i, reach=0.3):
    """Distance, along the walked line (the body path px, pz around frame i), from the body at frame i to the nearest
    riser edge within `reach` meters either way, or inf. Measured along the route, as motion.ts plans footfalls; a
    straight tangent would cut the curve where a stepped route bends near its first step."""
    seg = np.hypot(np.diff(px), np.diff(pz))
    s = np.concatenate([[0.0], np.cumsum(seg)])
    s0 = s[i]
    lo, hi = np.searchsorted(s, s0 - reach), np.searchsorted(s, s0 + reach, side='right')
    if hi - lo < 2:
        return np.inf
    d = np.arange(max(s[lo], s0 - reach), min(s[hi - 1], s0 + reach), 0.01)
    if len(d) < 2:
        return np.inf
    y = floor_at(f, h, np.interp(d, s, px), np.interp(d, s, pz))
    j = np.nonzero(np.abs(np.diff(y)) > 0.06)[0]
    if len(j) == 0:
        return np.inf
    return float(np.min(np.abs((d[j] + d[j + 1]) / 2 - s0)))


def check(args):
    tl_path = args[0] if args else os.path.join(ROOT, 'tools', 'out', 'timeline.json')
    tl = json.load(open(tl_path))
    if tl.get('move') == 'glide':
        print('glide film: the lens rides a ramp over stairs, nothing to check')
        return 0
    f, h = load_floor()
    fps = tl['fps']
    pf = tl['perFrame']
    bx = np.array([p['bx'] for p in pf]); bz = np.array([p['bz'] for p in pf])
    ly = np.array([p['y'] for p in pf])
    floor_body = floor_at(f, h, bx, bz)
    bad = 0

    # 1. footfalls on stair legs land on treads, and carry the tread height
    stair_t = []
    n_stair = n_edge = n_y = 0
    for st in tl['steps']:
        if st.get('pivot'):
            continue
        i = min(len(pf) - 2, int(round(st['t'] * fps)))
        tx, tz = bx[i + 1] - bx[max(0, i - 1)], bz[i + 1] - bz[max(0, i - 1)]
        L = np.hypot(tx, tz)
        if L < 1e-6:
            continue
        tx, tz = tx / L, tz / L
        d = np.arange(-0.5, 0.51, 0.05)
        prof = floor_at(f, h, st['x'] + tx * d, st['z'] + tz * d)
        if np.nanmax(prof) - np.nanmin(prof) <= 0.06:
            continue
        n_stair += 1
        stair_t.append(st['t'])
        e = edge_distance(f, h, bx, bz, i)
        if e < EDGE_MIN:
            n_edge += 1
            print(f'  footfall at {st["t"]:6.2f} s is {e * 100:.0f} cm from a riser edge')
        fy = float(floor_at(f, h, st['x'], st['z']))
        if 'y' not in st or abs(st['y'] - fy) > Y_TOL:
            n_y += 1
            if n_y <= 5:
                print(f'  footfall at {st["t"]:6.2f} s: y {st.get("y", "missing")} vs floor {fy:.3f}')
    print(f'stair footfalls: {n_stair}; on a riser edge: {n_edge}; tread height wrong or missing: {n_y}')
    bad += n_edge > 0
    bad += n_y > 0

    # 2. lens vertical speed and acceleration
    k = 2 * int(round(0.1 * fps)) + 1  # odd, about 0.2 s
    ys = smooth(ly, k)
    vz = np.gradient(ys) * fps
    az = np.gradient(smooth(vz, k)) * fps
    print(f'lens vertical speed: max |{np.abs(vz).max():.2f}| m/s (limit {VZ_MAX}); '
          f'acceleration max |{np.abs(az).max():.2f}| m/s^2 (limit {AZ_MAX})')
    if np.abs(vz).max() > VZ_MAX:
        print('  FAIL: the lens rises or drops too fast'); bad += 1
    if np.abs(az).max() > AZ_MAX:
        print('  FAIL: a vertical jolt'); bad += 1

    # 3. a step rhythm on the stairs
    if stair_t:
        st = np.array(sorted(stair_t))
        frames = np.zeros(len(pf), bool)
        for a, b in zip(st[:-1], st[1:]):
            if b - a < 1.5:
                frames[int(a * fps):int(b * fps) + 1] = True
        rms = float(np.sqrt(np.mean(az[frames] ** 2))) if frames.any() else 0.0
        print(f'stairs: {frames.sum() / fps:.1f} s, vertical acceleration rms {rms:.2f} m/s^2 (want >= {RHYTHM_MIN})')
        if rms < RHYTHM_MIN:
            print('  FAIL: the lens glides down the stairs like a lift'); bad += 1

    # 4. lens height above the floor underfoot
    rel = ly - floor_body
    inband = ((rel >= HEIGHT_BAND[0]) & (rel <= HEIGHT_BAND[1])).mean()
    print(f'lens above the floor underfoot: median {np.median(rel):.2f} m, {inband * 100:.1f}% within '
          f'{HEIGHT_BAND[0]}-{HEIGHT_BAND[1]} m (want >= 98%)')
    if inband < 0.98:
        print('  FAIL: the lens is not at eye height above the floor'); bad += 1
    print('FAIL' if bad else 'PASS')
    return 1 if bad else 0


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'profile':
        sys.exit(profile(sys.argv[2:]))
    if cmd == 'check':
        sys.exit(check(sys.argv[2:]))
    print(__doc__)
    sys.exit(2)

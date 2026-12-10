"""Camera QA.
 - body clearance: distance from the walking line to obstacles 0.25-2.2 m high (walls, shelving, rail)
 - view distance (3D): march the central ray and +-19 deg (the middle 60% of the frame) at the camera's
   actual pitch through a 4 cm occupancy grid of opaque splats; splats fall apart seen from too close
 - motion: angular velocity of raw and stabilized yaw/pitch, speed, steps, pitch range
Writes tools/out/qa_path.png. usage: python -I tools/qa.py [min_view=0.6] [--clear 0.3]

A film of several places (src/places.ts): the same two measures per place. The feet are checked against the
clearance map of the place they are in (tools/plan.py --place k; without one, obstacles are taken straight from that
place's splats around the walk), and the rays carry on through an open ring into the place beyond
(tools/depthgrid.py). In such a film the tool also fails (exit 1) if the walking line comes within --clear of an
obstacle, or more than 3 frames see something nearer than min_view."""
import sys, os, json
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

_argv = sys.argv[1:]
_pos = [a for k, a in enumerate(_argv) if not a.startswith('--') and not (k > 0 and _argv[k - 1].startswith('--'))]
MINV = float(_pos[0]) if _pos else 0.6
CLEAR = float(_argv[_argv.index('--clear') + 1]) if '--clear' in _argv else 0.3
tl = json.load(open('tools/out/timeline.json'))
pf = tl['perFrame']; fps = tl['fps']


def one_place():
    c = np.load('tools/out/clearance.npz')
    clear, occ, X0, Z0, RES = c['clear'], c['occ'], float(c['X0']), float(c['Z0']), float(c['RES'])
    H, W = occ.shape

    # 3D occupancy (4 cm voxels) over the room + doorway
    w = scene.world(min_op=0.5)
    VR = 0.04
    # heights to 7.1 m (as tools/depthgrid.py YMAX): enough for a raised floor under a high ceiling; raise both for more
    gx0, gz0, gy0 = X0, Z0, -0.1
    nx, nz, ny = int(W * RES / VR), int(H * RES / VR), int(7.1 / VR)
    ix = ((w['x'] - gx0) / VR).astype(int); iz = ((w['z'] - gz0) / VR).astype(int); iy = ((w['h'] - gy0) / VR).astype(int)
    ok = (ix >= 0) & (ix < nx) & (iz >= 0) & (iz < nz) & (iy >= 0) & (iy < ny)
    cnt = np.zeros((nx, ny, nz), np.uint16)
    np.add.at(cnt, (ix[ok], iy[ok], iz[ok]), 1)
    vox = cnt >= 2

    def ray3(o, d, maxd=8.0):
        ts = np.arange(0.08, maxd, VR / 2)
        p = o[None, :] + ts[:, None] * d[None, :]
        i = ((p[:, 0] - gx0) / VR).astype(int); j = ((p[:, 1] - gy0) / VR).astype(int); k = ((p[:, 2] - gz0) / VR).astype(int)
        inb = (i >= 0) & (i < nx) & (j >= 0) & (j < ny) & (k >= 0) & (k < nz)
        hit = np.zeros(len(ts), bool)
        hit[inb] = vox[i[inb], j[inb], k[inb]]
        return ts[np.argmax(hit)] if hit.any() else maxd

    def cell(x, z):
        return int((z - Z0) / RES), int((x - X0) / RES)

    body, view = [], []
    for f in pf:
        i, j = cell(f['bx'], f['bz']); body.append(clear[i, j] if 0 <= i < H and 0 <= j < W else 0)
        o = np.array([f['x'], f['y'], f['z']])
        ds = []
        for a in np.radians([-19, -9, 0, 9, 19]):
            yw, p = f['yaw'] + a, f['pitch']
            ds.append(ray3(o, np.array([np.cos(yw) * np.cos(p), np.sin(p), np.sin(yw) * np.cos(p)])))
        view.append(min(ds))
    body, view = np.array(body), np.array(view)
    print(f'body clearance  min {body.min():.2f} m at {body.argmin()/fps:.2f}s (walking line to the nearest obstacle)')
    print(f'view distance   min {view.min():.2f} m at {view.argmin()/fps:.2f}s; frames < {MINV} m: {(view < MINV).sum()}')
    for k in np.where(view < MINV)[0][::10]:
        print(f'   t={k/fps:5.2f}s view={view[k]:.2f}')

    # path overlay on the clearance plan
    S = 3
    img = Image.open('tools/out/plan.png').convert('RGB'); dr = ImageDraw.Draw(img)
    P = lambda x, z: ((x - X0) / RES * S, (z - Z0) / RES * S)
    dr.line([P(f['x'], f['z']) for f in pf], fill=(80, 160, 255), width=3)
    for k in range(0, len(pf), fps):
        f = pf[k]; x, y = P(f['x'], f['z'])
        ex, ey = P(f['x'] + np.cos(f['yaw']) * 0.6, f['z'] + np.sin(f['yaw']) * 0.6)
        dr.line([(x, y), (ex, ey)], fill=(255, 255, 255), width=2); dr.text((x + 4, y + 4), f'{k//fps}', fill=(255, 255, 255))
    for st in tl['steps']:
        x, y = P(st['x'], st['z']); dr.ellipse([x - 2, y - 2, x + 2, y + 2], fill=(255, 0, 255))
    img.save('tools/out/qa_path.png')
    return 0


def several_places(fm):
    from scipy import ndimage
    import depthgrid, stairs
    state = [fm['perFrame'][min(k, len(fm['perFrame']) - 1)] for k in range(len(pf))]
    g = depthgrid.Grid(min_op=0.5, min_cnt=2)  # the strict grid: false hits matter for the near limit
    maps = {}

    def clearance(k):
        """(clear, X0, Z0, RES) in place k's own frame."""
        if k in maps:
            return maps[k]
        p = scene.out('clearance.npz', k)
        if os.path.exists(p):
            c = np.load(p)
            maps[k] = (c['clear'], float(c['X0']), float(c['Z0']), float(c['RES']))
            return maps[k]
        # No plan for this place: obstacles straight from its splats, around the part of the walk that is in it. A
        # 5 cm cell is an obstacle when it holds 4 or more splat centers of opacity >= 0.5 between 0.3 and 1.8 m above
        # the floor under them.
        feet = scene.to_place(k, np.array([[f['bx'], 0.0, f['bz']] for f, s in zip(pf, state) if s['body'] == k]))
        RES, M = 0.05, 4.0
        X0, Z0 = feet[:, 0].min() - M, feet[:, 2].min() - M
        W, H = int((feet[:, 0].max() + M - X0) / RES), int((feet[:, 2].max() + M - Z0) / RES)
        w = scene.world(min_op=0.5, place=k)
        fl, FH = (lambda f_: (f_, np.array([np.nan if v is None else v for v in f_['h']], dtype=float).reshape(f_['nz'], f_['nx'])))(scene.load_floor_grid(k))
        h = w['h'] - np.nan_to_num(stairs.floor_at(fl, FH, w['x'], w['z']))
        sel = (h > 0.3) & (h < 1.8)
        ix = ((w['x'][sel] - X0) / RES).astype(int); iz = ((w['z'][sel] - Z0) / RES).astype(int)
        ok = (ix >= 0) & (ix < W) & (iz >= 0) & (iz < H)
        cnt = np.bincount(iz[ok] * W + ix[ok], minlength=W * H).reshape(H, W)
        maps[k] = (ndimage.distance_transform_edt(cnt < 4) * RES, X0, Z0, RES)
        print(f'  (no clearance map for {scene.NAMES[k]}: obstacles taken from its splats; '
              f'python -I tools/plan.py --place {k} makes one)')
        return maps[k]

    body, view = np.zeros(len(pf)), np.zeros(len(pf))
    for n, (f, s) in enumerate(zip(pf, state)):
        clear, X0, Z0, RES = clearance(s['body'])
        b = scene.to_place(s['body'], np.array([f['bx'], 0.0, f['bz']]))
        i, j = int((b[2] - Z0) / RES), int((b[0] - X0) / RES)
        body[n] = clear[i, j] if 0 <= i < clear.shape[0] and 0 <= j < clear.shape[1] else 0
        o = np.array([f['x'], f['y'], f['z']])
        view[n] = min(g.ray(o, f['yaw'] + a, f['pitch'], s['place'], s['portal'], s['r'], maxd=8.0)
                      for a in np.radians([-19, -9, 0, 9, 19]))
    bad = 0
    for k, name in enumerate(scene.NAMES):
        fb = np.array([n for n, s in enumerate(state) if s['body'] == k], dtype=int)
        fv = np.array([n for n, s in enumerate(state) if s['place'] == k], dtype=int)
        if len(fb) == 0 and len(fv) == 0:
            print(f'{name}: the walk never enters it')
            continue
        kb, kv = fb[body[fb].argmin()], fv[view[fv].argmin()]
        near = int((view[fv] < MINV).sum())
        print(f'{name}: body clearance min {body[kb]:.2f} m at {kb / fps:.2f}s (limit {CLEAR}); '
              f'view distance min {view[kv]:.2f} m at {kv / fps:.2f}s; frames < {MINV} m: {near}')
        for n in fv[view[fv] < MINV][::10]:
            print(f'   t={n / fps:5.2f}s view={view[n]:.2f}')
        if body[kb] < CLEAR:
            bad += 1; print('  FAIL: the walking line passes too close to something')
        if near > 3:
            bad += 1; print('  FAIL: the lens is inside the near limit')
    return bad


fm = scene.film()
bad = one_place() if fm is None else several_places(fm)

ry = np.unwrap(np.array([f['rawYaw'] for f in pf])); vy = np.unwrap(np.array([f['yaw'] for f in pf]))
rp = np.array([f['rawPitch'] for f in pf]); vp = np.array([f['pitch'] for f in pf])
def angvel(a): return np.degrees(np.diff(a)) * fps
for name, a in [('raw yaw', ry), ('virt yaw', vy), ('raw pitch', rp), ('virt pitch', vp)]:
    wv = angvel(a); print(f'{name:10s} ang. vel: rms {np.sqrt((wv**2).mean()):5.1f} deg/s, max {np.abs(wv).max():5.1f} at {np.abs(wv).argmax()/fps:.1f}s')
print(f'virt pitch range {np.degrees(vp).min():.1f} .. {np.degrees(vp).max():.1f} deg')
sp = np.array([f['speed'] for f in pf]); print(f'speed max {sp.max():.2f} m/s, mean while moving {sp[sp>0.1].mean():.2f}')
if tl.get('move') != 'glide':
    steps = np.array([s['t'] for s in tl['steps']]); d = np.diff(steps)
    print(f'steps: {len(steps)}, interval mean {d.mean():.3f}s sd {d.std()*1000:.0f}ms')
fo = np.array([f['focus'] for f in pf])
print('focus pulls (focus distance changes by > x1.6 within 1 s):')
last = fo[0]; lt = 0
for k in range(1, len(fo)):
    if max(fo[k], last) / min(fo[k], last) > 1.6 and k - lt > fps * 0.5:
        print(f'   {k/fps:5.1f}s  {last:.2f} m -> {fo[k]:.2f} m')
        last, lt = fo[k], k
    elif k - lt > fps:
        last, lt = fo[k], k
if fm is not None:
    print('FAIL' if bad else 'PASS')
    sys.exit(1 if bad else 0)

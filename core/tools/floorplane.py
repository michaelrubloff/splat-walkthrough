"""A floor map for evenly sloping ground (a street, a ramp, a lawn): one plane fitted to the ground along a walked line.

tools/floormap.py maps stepped floors cell by cell and needs a densely captured floor. Outdoors the ground is often a
thin, noisy layer that slopes a few percent over the walk: too much to ignore (the lens would sink or float by tens
of centimetres), too little to be stairs. This fits a single plane to it and writes that as the place's floor map.

usage: python -I tools/floorplane.py U0,V0 U1,V1 [--half 3] [--margin 22] [--res 0.25] [--place <name|index>]
  U0,V0 U1,V1  the stretch to fit, as a line in the place's room frame (the walked line, end to end)
  --half       half-width of the strip of ground that is fitted, metres
  --margin     how far beyond the line the written map reaches, metres (outside it the floor is 0)
  --place      in a film of several places, the place this is (its own frame; the map goes into floors.json)

Ground = per 0.5 m cell of the strip, the most populated 4 cm layer of splats (opacity > 0.3) below 1 m; a
least-squares plane through those cells, refitted three times without the cells that are not ground (kerbs, plants).
Prints the plane, its residual and the height at both ends of the line. Heights are above the place's floor datum
(scene.json "floor"): set that so the height is 0 where it matters (a portal's end, the first stop), and run again.
"""
import os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

argv = sys.argv[1:]
pos = [a for k, a in enumerate(argv) if not a.startswith('--') and not (k > 0 and argv[k - 1].startswith('--'))]
opt = lambda name, default: float(argv[argv.index(name) + 1]) if name in argv else default
if len(pos) != 2:
    sys.exit(__doc__)
HALF, MARGIN, RES = opt('--half', 3.0), opt('--margin', 22.0), opt('--res', 0.25)
P0 = np.array(scene.uv_to_xz(*map(float, pos[0].split(','))), dtype=float)
P1 = np.array(scene.uv_to_xz(*map(float, pos[1].split(','))), dtype=float)
L = float(np.linalg.norm(P1 - P0))
along = (P1 - P0) / L
across = np.array([-along[1], along[0]])

w = scene.world(min_op=0.3)
xz = np.stack([w['x'], w['z']], 1)
rel = xz - P0
d, s = rel @ along, rel @ across
sel = (d > -1) & (d < L + 1) & (np.abs(s) < HALF) & (w['h'] < 1.0)
p = np.stack([w['x'][sel], w['z'][sel], w['h'][sel]], 1)
# ground = the most populated layer per 0.5 m cell, then a least-squares plane through the cells
key = np.floor(p[:, :2] / 0.5).astype(int)
order = np.lexsort((key[:, 1], key[:, 0]))
key, p = key[order], p[order]
brk = np.nonzero(np.any(np.diff(key, axis=0) != 0, axis=1))[0] + 1
pts = []
for seg in np.split(np.arange(len(p)), brk):
    h = p[seg, 2]
    if len(h) < 80:
        continue
    n, e = np.histogram(h, bins=np.arange(h.min() - 0.05, h.max() + 0.05, 0.04))
    k = n.argmax()
    pts.append([p[seg, 0].mean(), p[seg, 1].mean(), e[k] + 0.02])
pts = np.array(pts)
if len(pts) < 8:
    sys.exit(f'only {len(pts)} cells of ground found along the line: widen --half, or check the line and scene.json "floor"')
Amat = np.c_[pts[:, 0], pts[:, 1], np.ones(len(pts))]
for _ in range(3):  # drop cells that are not ground and refit
    coef, *_ = np.linalg.lstsq(Amat, pts[:, 2], rcond=None)
    res = pts[:, 2] - Amat @ coef
    keep = np.abs(res) < max(0.04, 2 * res.std())
    Amat, pts = Amat[keep], pts[keep]
coef, *_ = np.linalg.lstsq(Amat, pts[:, 2], rcond=None)
res = pts[:, 2] - Amat @ coef
at = lambda q: float(coef @ [q[0], q[1], 1])
slope = float(np.hypot(coef[0], coef[1]))
print(f'ground plane from {len(pts)} cells: h = {coef[0]:+.4f} x {coef[1]:+.4f} z {coef[2]:+.3f} ({slope * 100:.1f}% slope); '
      f'residual rms {res.std() * 100:.1f} cm, max {np.abs(res).max() * 100:.1f} cm')
print(f'  height above the floor datum: {at(P0):+.3f} m at the line\'s start, {at(P1):+.3f} m at its end '
      f'({(at(P1) - at(P0)) * 100:+.0f} cm over {L:.1f} m)')

x0, z0 = min(P0[0], P1[0]) - MARGIN, min(P0[1], P1[1]) - MARGIN
nx = int((max(P0[0], P1[0]) + MARGIN - x0) / RES)
nz = int((max(P0[1], P1[1]) + MARGIN - z0) / RES)
X, Z = np.meshgrid(x0 + (np.arange(nx) + 0.5) * RES, z0 + (np.arange(nz) + 0.5) * RES)
H = coef[0] * X + coef[1] * Z + coef[2]
path = scene.save_floor_grid({'res': RES, 'x0': round(float(x0), 4), 'z0': round(float(z0), 4), 'nx': nx, 'nz': nz,
                              'h': [round(float(v), 3) for v in H.ravel()]})
print(f'wrote {os.path.relpath(path, scene.ROOT)} ({scene.NAMES[scene.PLACE]}): {nx} x {nz} cells of {RES} m; '
      f'heights {H.min():+.2f} .. {H.max():+.2f} m')

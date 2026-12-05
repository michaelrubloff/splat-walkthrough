"""Fit a plane to the floor inside a box (room frame) to check level and height (Stage 1).
usage: python -I tools/floorfit.py [U0,U1,V0,V1] [--skip U0,U1,V0,V1 ...] [--json]
  box: a stretch of open floor (default: the 10th-90th percentile of the floor-height splats in U and V)
  --skip: boxes to leave out (furniture, a rug, a step), as many as needed
Prints the plane's slope along U and V (mm/m) and its height at the box corners; tilt it out with scene.json "rot"."""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

argv = sys.argv[1:]
as_json = '--json' in argv
argv = [arg for arg in argv if arg != '--json']
skips = [list(map(float, argv[k + 1].split(','))) for k in range(len(argv) - 1) if argv[k] == '--skip']
pos = [a for k, a in enumerate(argv) if a != '--skip' and (k == 0 or argv[k - 1] != '--skip')]
w = scene.world(min_op=0.5)
u, v = scene.to_uv(w['x'], w['z'])
h = w['h']
near = np.abs(h) < 0.12
if pos:
    R = list(map(float, pos[0].split(',')))
else:
    R = [float(np.percentile(u[near], 10)), float(np.percentile(u[near], 90)),
         float(np.percentile(v[near], 10)), float(np.percentile(v[near], 90))]
if not as_json:
    print(f'box U {R[0]:.2f}..{R[1]:.2f}, V {R[2]:.2f}..{R[3]:.2f}')
m = (u > R[0]) & (u < R[1]) & (v > R[2]) & (v < R[3]) & near
for s in skips:
    m &= ~((u > s[0]) & (u < s[1]) & (v > s[2]) & (v < s[3]))
uu, vv, hh = u[m], v[m], h[m]
for it in range(3):
    Amat = np.stack([uu, vv, np.ones_like(uu)], 1)
    coef, *_ = np.linalg.lstsq(Amat, hh, rcond=None)
    res = hh - Amat @ coef
    keep = np.abs(res) < 2.5 * res.std()
    if keep.sum() < 3:
        break
    uu, vv, hh = uu[keep], vv[keep], hh[keep]
if as_json:
    print(json.dumps(dict(slope_deg=float(np.degrees(np.arctan(np.hypot(*coef[:2])))),
                          rms_m=float(res.std()), samples=len(hh)), allow_nan=False))
    sys.exit(0)
print(f'floor h = {coef[0]*1000:.1f} mm/m * U + {coef[1]*1000:.1f} mm/m * V + {coef[2]*1000:.1f} mm; '
      f'rms {res.std()*1000:.1f} mm, n={len(hh)}')
for U, V in [(R[0], R[2]), (R[1], R[2]), (R[0], R[3]), (R[1], R[3]), ((R[0] + R[1]) / 2, (R[2] + R[3]) / 2)]:
    print(f'  at U{U:.1f} V{V:.1f}: {1000*(coef[0]*U + coef[1]*V + coef[2]):.0f} mm')

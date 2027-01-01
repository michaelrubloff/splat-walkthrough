"""Fit a plane to the floor inside a box (room frame) to check level and height (Stage 1).
usage: python -I tools/floorfit.py [U0,U1,V0,V1] [--skip U0,U1,V0,V1 ...]
  box: a stretch of open floor (default: the 10th-90th percentile of the floor-height splats in U and V)
  --skip: boxes to leave out (furniture, a rug, a step), as many as needed
Prints the plane's slope along U and V (mm/m) and its height at the box corners; tilt it out with scene.json "rot"."""
import os, sys
import numpy as np


def fit(uu, vv, hh):
    """Three robust least-squares passes shared by Survey and the CPU preview."""
    for it in range(3):
        Amat = np.stack([uu, vv, np.ones_like(uu)], 1)
        coef, *_ = np.linalg.lstsq(Amat, hh, rcond=None)
        res = hh - Amat @ coef
        keep = np.abs(res) < max(1e-9, 2.5 * res.std())
        uu, vv, hh = uu[keep], vv[keep], hh[keep]
    return coef, res, len(hh)


def alignment(up, floor):
    """File-space unit up and signed plane distance to the scene's XYZ convention."""
    # Near a quarter turn about X, solving for Z from two near-zero
    # components spins the plan on every refit. Fix Z instead and solve
    # row two of Rx @ Ry: (sin(x) sin(y), cos(x), -sin(x) cos(y)).
    if abs(up[2]) > .9:
        sign = -np.sign(up[2])
        rx = np.arctan2(sign*np.hypot(up[0], up[2]), up[1])
        ry = np.arctan2(sign*up[0], abs(up[2]))
        return dict(flipX=False, rot=[float(rx), float(ry), 0], floor=float(floor))
    flip = bool(up[1] < 0)
    sign = -1 if flip else 1
    rx = np.arctan2(-up[2], sign*np.hypot(up[0], up[1]))
    if flip:
        rx -= np.copysign(np.pi, rx)
    rz = np.arctan2(sign*up[0], sign*up[1])
    return dict(flipX=flip, rot=[float(rx), 0, float(rz)], floor=float(floor))


if __name__ == '__main__':
    import json
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import scene

    argv = sys.argv[1:]
    skips = [list(map(float, argv[k + 1].split(','))) for k in range(len(argv) - 1) if argv[k] == '--skip']
    pos = [a for k, a in enumerate(argv) if a != '--skip' and (k == 0 or argv[k - 1] != '--skip')]
    w = scene.world(min_op=0.5)
    u, v = scene.to_uv(w['x'], w['z'])
    h = w['h']
    near = np.abs(h) < 0.12
    if not np.any(near):
        sys.exit("No floor samples within 12 cm. Check flipX, scale and floor against the side views.")
    if pos:
        R = list(map(float, pos[0].split(',')))
    else:
        R = [float(np.percentile(u[near], 10)), float(np.percentile(u[near], 90)),
             float(np.percentile(v[near], 10)), float(np.percentile(v[near], 90))]
    print(f'box U {R[0]:.2f}..{R[1]:.2f}, V {R[2]:.2f}..{R[3]:.2f}')
    m = (u > R[0]) & (u < R[1]) & (v > R[2]) & (v < R[3]) & near
    for s in skips:
        m &= ~((u > s[0]) & (u < s[1]) & (v > s[2]) & (v < s[3]))
    uu, vv, hh = u[m], v[m], h[m]
    if len(hh) < 3:
        sys.exit("Too few floor samples in this box. Choose a wider stretch of open floor.")
    coef, res, n = fit(uu, vv, hh)
    print(f'floor h = {coef[0]*1000:.1f} mm/m * U + {coef[1]*1000:.1f} mm/m * V + {coef[2]*1000:.1f} mm; '
          f'rms {res.std()*1000:.1f} mm, n={n}')
    for U, V in [(R[0], R[2]), (R[1], R[2]), (R[0], R[3]), (R[1], R[3]), ((R[0] + R[1]) / 2, (R[2] + R[3]) / 2)]:
        print(f'  at U{U:.1f} V{V:.1f}: {1000*(coef[0]*U + coef[1]*V + coef[2]):.0f} mm')

    # The second row of the new rotation must be the desired file-space up.
    slope = coef[0]*scene.A + coef[1]*scene.N
    normal = np.array([-slope[0], 1., -slope[1]])
    length = np.linalg.norm(normal)
    up = normal @ scene.rotation() / length
    floor = (scene.CFG['floor'] + coef[2] - slope @ scene.C) / length
    print('Level in the file frame (refit walls afterwards):', json.dumps(alignment(up, floor)))

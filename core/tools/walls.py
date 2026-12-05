"""Fit wall lines (in the floor plane) near seed segments given in the room frame.
usage: python -I tools/walls.py h0,h1 U0,V0,U1,V1 [...] [--json]   (height band, then a seed segment along each wall)
Prints each wall as a world line and in room coordinates."""
import json, sys, os
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

h0, h1 = map(float, sys.argv[1].split(','))
as_json = '--json' in sys.argv
results = []
w = scene.world(min_op=0.5)
m = (w['h'] > h0) & (w['h'] < h1)
pts = np.stack([w['x'][m], w['z'][m]], 1)
for a in [s for s in sys.argv[2:] if s != '--json']:
    u0, v0, u1, v1 = map(float, a.split(','))
    p0, p1 = np.array(scene.uv_to_xz(u0, v0)), np.array(scene.uv_to_xz(u1, v1))
    L = np.linalg.norm(p1 - p0); t = (p1 - p0) / L; nrm = np.array([-t[1], t[0]])
    for it in range(5):
        rel = pts - p0
        along, off = rel @ t, rel @ nrm
        band = 0.25 if it == 0 else 0.05
        s = (along > 0) & (along < L) & (np.abs(off) < band)
        q = pts[s]
        if as_json and len(q) < 3:
            break
        c = q.mean(0)
        ev, V = np.linalg.eigh(np.cov((q - c).T))
        t = V[:, 1]; nrm = np.array([-t[1], t[0]])
        if (p1 - p0) @ t < 0: t = -t; nrm = -nrm
        p0 = c + t * ((p0 - c) @ t); p1 = c + t * ((p1 - c) @ t)
        L = np.linalg.norm(p1 - p0)
    if as_json and len(q) < 3:
        results.append(dict(seed=a, samples=len(q)))
        continue
    ang = np.degrees(np.arctan2(t[1], t[0]))
    cu, cv = scene.to_uv(c[0], c[1])
    if as_json:
        results.append(dict(seed=a, u=float(cu), v=float(cv), angle_deg=float(ang),
                            samples=len(q), rms_m=float(np.sqrt(max(0,ev[0])))))
        continue
    print(f'seed {a}: through world ({c[0]:.3f},{c[1]:.3f}) = U {cu:.3f} V {cv:.3f}; dir {ang:.2f} deg '
          f'(world), dir ({t[0]:.4f},{t[1]:.4f}); n={len(q)}, rms {np.sqrt(ev[0]):.3f} m')
if as_json:
    print(json.dumps(results))

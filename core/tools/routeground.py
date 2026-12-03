"""The ground under a line laid on the floor or the street (a `route` item of src/gfxItems.ts), sample by sample.

In each cell along the line: the most populated 4 cm layer of opaque splats, then the median height within it. It is
kept close to the ground's own shape: a kerb or a step a few centimetres proud is smoothed away by
src/generated/floor.json (a wide median filter), and a ribbon laid at that height would sink into it. Cells 0.5 m
along the line and 0.6 m across, every 0.25 m, under the line's centre and its two edges; the highest of the three is
kept, so no part of the ribbon sinks under a kerb that crosses it at a slant ([gfx-ground]). A 5-sample median and a
light Gaussian keep a kerb as a ramp about 0.5 m long.
usage: python -I tools/routeground.py U0,V0 U1,V1 [--edge 0.65] [--write] [--place <name|index>]
  --edge    half the ribbon's width plus a little, metres (default 0.65 for a 1.2 m ribbon)
  --write   store the samples in src/generated/route_ground.json; paste its from, to, step and h into the route item
"""
import json, os, sys
import numpy as np
from scipy import ndimage
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

argv = sys.argv[1:]
if len(argv) < 2 or ',' not in argv[0] or ',' not in argv[1]:
    sys.exit(__doc__)
(u0, v0), (u1, v1) = [tuple(map(float, a.split(','))) for a in argv[:2]]
L = float(np.hypot(u1 - u0, v1 - v0))
du, dv = (u1 - u0) / L, (v1 - v0) / L
w = scene.world(min_op=0.5)
uu, vv = scene.to_uv(w['x'], w['z'])
s = (uu - u0) * du + (vv - v0) * dv
d = -(uu - u0) * dv + (vv - v0) * du
S = np.arange(0, L + 1e-6, 0.25)


def profile(off):
    """The ground along a line parallel to this one, `off` metres to its side."""
    m = (s > -1) & (s < L + 1) & (np.abs(d - off) < 0.3) & (np.abs(w['h']) < 1.5)
    ss, hh = s[m], w['h'][m]
    G = np.full(len(S), np.nan)
    for k, c in enumerate(S):
        sel = np.abs(ss - c) < 0.25
        if sel.sum() >= 20:
            n, ed = np.histogram(hh[sel], bins=75, range=(-1.5, 1.5))
            c0 = ed[n.argmax()] + 0.02
            near = hh[sel][np.abs(hh[sel] - c0) < 0.04]
            G[k] = np.median(near)  # the layer's own height, finer than the 4 cm bins
    ok = ~np.isnan(G)
    if not ok.any():
        sys.exit(f'no ground found {off:+.2f} m beside the line: is it inside the scan, and within 1.5 m of the floor?')
    G = np.interp(S, S[ok], G[ok])
    raw = G.copy()
    G = ndimage.median_filter(G, size=5, mode='nearest')
    return ndimage.gaussian_filter1d(G, 1.0, mode='nearest'), raw, int((~ok).sum())


EDGE = float(argv[argv.index('--edge') + 1]) if '--edge' in argv else 0.65
prof = [profile(o) for o in (-EDGE, 0.0, EDGE)]
G = np.max([p[0] for p in prof], axis=0)
raw = prof[1][1]
print(f'line ({u0},{v0}) -> ({u1},{v1}), {L:.1f} m; centre and edges at +-{EDGE} m; '
      f'samples filled from neighbours: {[p[2] for p in prof]} of {len(S)}')
for k in range(0, len(S), 4):
    print(f'  s {S[k]:5.2f}  U {u0 + S[k] * du:6.2f} V {v0 + S[k] * dv:6.2f}  centre raw {raw[k]:+.3f}  '
          f'edges {prof[0][0][k]:+.3f} {prof[2][0][k]:+.3f}  kept {G[k]:+.3f}')
if '--write' in argv:
    out = os.path.join(scene.ROOT, 'src', 'generated', 'route_ground.json')
    json.dump({'from': {'u': u0, 'v': v0}, 'to': {'u': u1, 'v': v1}, 'step': 0.25, 'h': [round(float(x), 4) for x in G],
               'note': 'ground height (world y) every `step` metres along the line from "from" to "to" (tools/routeground.py)'},
              open(out, 'w'), indent=1)
    print('wrote', os.path.relpath(out, scene.ROOT))

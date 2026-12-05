"""Histogram of opaque splats across U (or V) inside a thin slab, by height band - to measure openings.
usage: python -I tools/slab.py U|V lo,hi  a0,a1  [step=0.05] [--json]   e.g. slab.py V 6.0,6.4 0.4,3.2
  (slab across the given axis range lo..hi; histogram along the other axis from a0 to a1)"""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

ax = sys.argv[1]
lo, hi = map(float, sys.argv[2].split(','))
a0, a1 = map(float, sys.argv[3].split(','))
step = float(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] != '--json' else 0.05
w = scene.world(min_op=0.5)
u, v = scene.to_uv(w['x'], w['z'])
h = w['h']
slab_c, along = (v, u) if ax == 'V' else (u, v)
m = (slab_c > lo) & (slab_c < hi) & (along > a0) & (along < a1)
bands = [(0.05, 0.25), (0.25, 0.8), (0.8, 1.5), (1.5, 2.2), (2.2, 3.0)]
edges = np.arange(a0, a1 + 1e-6, step)
if '--json' in sys.argv:
    counts = [np.histogram(along[m & (h > b0) & (h < b1)], bins=edges)[0] for b0, b1 in bands]
    print(json.dumps(dict(edges=edges.tolist(), counts=np.array(counts).T.tolist())))
    sys.exit(0)
print('along   ' + '  '.join(f'h{b0:.2f}-{b1:.2f}' for b0, b1 in bands))
for k in range(len(edges) - 1):
    s = m & (along >= edges[k]) & (along < edges[k + 1])
    print(f'{edges[k]:5.2f}  ' + '  '.join(f'{int(((h[s] > b0) & (h[s] < b1)).sum()):10d}' for b0, b1 in bands))

"""Quick statistics for a 3DGS PLY: bounds, axis histograms (to find up/floor), color range, scales.
usage: python -I tools/plystats.py <ply> [--json]
"""
import sys
import json
import numpy as np

ply = sys.argv[1]
with open(ply, 'rb') as f:
    hdr = bytearray()
    while True:
        line = f.readline(65536)
        if not line or len(hdr) + len(line) > 1048576:
            sys.exit('Invalid PLY header: end_header missing')
        hdr.extend(line)
        if line.strip() == b'end_header':
            break
    if b'format binary_little_endian 1.0' not in hdr:
        sys.exit('Expected a binary little-endian Gaussian splat PLY')
fields = [l.split() for l in hdr.splitlines() if l.startswith(b'property ')]
if any(len(p) != 3 or p[1] not in (b'float', b'float32') for p in fields):
    sys.exit('Expected float32 Gaussian splat properties; convert the scan to a standard 3DGS PLY.')
props = [p[-1].decode() for p in fields]
n = int([l for l in hdr.split(b'\n') if l.startswith(b'element vertex')][0].split()[2])
d = np.memmap(ply, dtype=np.float32, mode='r', offset=len(hdr), shape=(n, len(props)))
P = {p: i for i, p in enumerate(props)}
xyz = np.stack([np.array(d[:, P[k]]) for k in 'xyz'], 1)
op = 1 / (1 + np.exp(-np.array(d[:, P['opacity']])))
dc = np.stack([np.array(d[:, P[f'f_dc_{i}']]) for i in range(3)], 1)
col = 0.5 + 0.2820948 * dc
sc = np.exp(np.stack([np.array(d[:, P[f'scale_{i}']]) for i in range(3)], 1))
solid = op > 0.5
if not solid.any():
    sys.exit('No splats have opacity above 0.5; opaque-surface statistics are unavailable')
smax = sc.max(1)
if '--json' in sys.argv[2:]:
    spread = np.percentile(smax[solid], [50, 90, 99, 99.9]).tolist()
    print(json.dumps(dict(splats=n, solid=int(solid.sum()),
                          bounds={a: np.percentile(xyz[solid, i], [0.1, 99.9]).tolist()
                                  for i, a in enumerate('xyz')},
                          above_white_pct=float(100 * (col[solid] > 1).any(1).mean()),
                          max_rgb=float(col[solid].max()), scale_m=dict(zip(('p50', 'p90', 'p99', 'p999'), spread))),
                     allow_nan=False))
    sys.exit(0)
print('splats', n, 'props', len(props))
print('opacity: >0.5 %.1f%%, >0.1 %.1f%%' % (100 * (op > 0.5).mean(), 100 * (op > 0.1).mean()))
for i, a in enumerate('xyz'):
    v = xyz[solid, i]
    q = np.percentile(v, [0.1, 1, 5, 25, 50, 75, 95, 99, 99.9])
    print(a, 'pct 0.1/1/5/25/50/75/95/99/99.9:', ' '.join('%.2f' % t for t in q))
# axis histograms over the central 98% to spot floors/ceilings (sharp peaks)
for i, a in enumerate('xyz'):
    v = xyz[solid, i]
    lo, hi = np.percentile(v, [1, 99])
    h, e = np.histogram(v, bins=60, range=(lo, hi))
    peaks = np.argsort(h)[-5:][::-1]
    print(a, 'densest bins:', ', '.join('%.2f(%d)' % ((e[k] + e[k + 1]) / 2, h[k]) for k in peaks))
print('color (SH dc -> rgb) pct 0.1/1/50/99/99.9 per channel:')
for c in range(3):
    print('  ', ' '.join('%.3f' % t for t in np.percentile(col[solid, c], [0.1, 1, 50, 99, 99.9])))
print('rgb > 1.0: %.2f%%  > 1.5: %.3f%%  max %.2f' % (100 * (col[solid] > 1).any(1).mean(),
      100 * (col[solid] > 1.5).any(1).mean(), col[solid].max()))
print('rgb < 0: %.2f%%' % (100 * (col[solid] < 0).any(1).mean()))
print('max-scale pct 50/90/99/99.9 (m):', ' '.join('%.4f' % t for t in np.percentile(smax[solid], [50, 90, 99, 99.9])))
rest = [p for p in props if p.startswith('f_rest')]
if rest:
    r = np.stack([np.array(d[::20, P[p]]) for p in rest], 1)
    print('f_rest |abs| mean per band (deg1, deg2, deg3):', ' '.join('%.4f' % np.abs(r[:, s]).mean() for s in
          [np.r_[0:3, 15:18, 30:33], np.r_[3:8, 18:23, 33:38], np.r_[8:15, 23:30, 38:45]]))

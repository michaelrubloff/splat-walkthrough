"""Quick statistics for a 3DGS PLY: bounds, axis histograms (to find up/floor), colour range, scales.
usage: python -I tools/plystats.py <ply>
"""
import sys
import numpy as np

ply = sys.argv[1]
with open(ply, 'rb') as f:
    hdr = b''
    while not hdr.endswith(b'end_header\n'):
        hdr += f.read(1)
props = [l.split()[-1].decode() for l in hdr.split(b'\n') if l.startswith(b'property')]
n = int([l for l in hdr.split(b'\n') if l.startswith(b'element vertex')][0].split()[2])
d = np.memmap(ply, dtype=np.float32, mode='r', offset=len(hdr), shape=(n, len(props)))
P = {p: i for i, p in enumerate(props)}
print('splats', n, 'props', len(props))
xyz = np.stack([np.array(d[:, P[k]]) for k in 'xyz'], 1)
op = 1 / (1 + np.exp(-np.array(d[:, P['opacity']])))
dc = np.stack([np.array(d[:, P[f'f_dc_{i}']]) for i in range(3)], 1)
col = 0.5 + 0.2820948 * dc
sc = np.exp(np.stack([np.array(d[:, P[f'scale_{i}']]) for i in range(3)], 1))
print('opacity: >0.5 %.1f%%, >0.1 %.1f%%' % (100 * (op > 0.5).mean(), 100 * (op > 0.1).mean()))
solid = op > 0.5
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
print('colour (SH dc -> rgb) pct 0.1/1/50/99/99.9 per channel:')
for c in range(3):
    print('  ', ' '.join('%.3f' % t for t in np.percentile(col[solid, c], [0.1, 1, 50, 99, 99.9])))
print('rgb > 1.0: %.2f%%  > 1.5: %.3f%%  max %.2f' % (100 * (col[solid] > 1).any(1).mean(),
      100 * (col[solid] > 1.5).any(1).mean(), col[solid].max()))
print('rgb < 0: %.2f%%' % (100 * (col[solid] < 0).any(1).mean()))
smax = sc.max(1)
print('max-scale pct 50/90/99/99.9 (m):', ' '.join('%.4f' % t for t in np.percentile(smax[solid], [50, 90, 99, 99.9])))
rest = [p for p in props if p.startswith('f_rest')]
if rest:
    r = np.stack([np.array(d[::20, P[p]]) for p in rest], 1)
    print('f_rest |abs| mean per band (deg1, deg2, deg3):', ' '.join('%.4f' % np.abs(r[:, s]).mean() for s in
          [np.r_[0:3, 15:18, 30:33], np.r_[3:8, 18:23, 33:38], np.r_[8:15, 23:30, 38:45]]))

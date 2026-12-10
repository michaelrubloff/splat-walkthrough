"""Density projections of opaque splats onto the three axis planes (log density, gridlines every 1 unit).
usage: python -I tools/proj.py <ply> <out.png> [lo hi]   (clip box, same for all axes)
"""
import sys
import numpy as np
from PIL import Image, ImageDraw

ply, out = sys.argv[1], sys.argv[2]
LO, HI = (float(sys.argv[3]), float(sys.argv[4])) if len(sys.argv) > 4 else (-14.0, 18.0)
with open(ply, 'rb') as f:
    hdr = b''
    while not hdr.endswith(b'end_header\n'):
        hdr += f.read(1)
props = [l.split()[-1].decode() for l in hdr.split(b'\n') if l.startswith(b'property')]
n = int([l for l in hdr.split(b'\n') if l.startswith(b'element vertex')][0].split()[2])
d = np.memmap(ply, dtype=np.float32, mode='r', offset=len(hdr), shape=(n, len(props)))
P = {p: i for i, p in enumerate(props)}
xyz = np.stack([np.array(d[:, P[k]]) for k in 'xyz'], 1)
op = 1 / (1 + np.exp(-np.array(d[:, P['opacity']])))
xyz = xyz[(op > 0.5) & np.all((xyz > LO) & (xyz < HI), 1)]
RES = 0.04
N = int((HI - LO) / RES)
panels = []
for a, b in [(0, 1), (0, 2), (2, 1)]:
    g, _, _ = np.histogram2d(xyz[:, b], xyz[:, a], bins=N, range=[[LO, HI], [LO, HI]])
    img = np.log1p(g)
    img = (255 * img / img.max()).astype(np.uint8)
    im = Image.fromarray(img).convert('RGB')
    dr = ImageDraw.Draw(im)
    for v in range(int(np.ceil(LO)), int(HI) + 1):
        p = (v - LO) / RES
        c = (200, 60, 60) if v == 0 else (50, 50, 90)
        dr.line([(p, 0), (p, N)], fill=c); dr.line([(0, p), (N, p)], fill=c)
        if v % 2 == 0:
            dr.text((p + 2, 2), str(v), fill=(255, 255, 0)); dr.text((2, p + 2), str(v), fill=(0, 255, 255))
    dr.text((N - 160, N - 14), f"h={'xyz'[a]}  v={'xyz'[b]} (down)", fill=(255, 255, 255))
    panels.append(im)
W = sum(p.width for p in panels)
canvas = Image.new('RGB', (W, N))
x = 0
for p in panels:
    canvas.paste(p, (x, 0)); x += p.width
canvas.save(out)
print('saved', out, canvas.size)

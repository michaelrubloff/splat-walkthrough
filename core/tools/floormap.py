"""Floor-height map for a stepped floor (steps, stairs, a raised platform) -> src/generated/floor.json.

For each 5 cm cell, the floor is the lowest dense layer of opaque splats: the lowest height with at least MIN_N splats
within 3 cm above it (stray splats below the floor are skipped). Holes up to HOLE_ITERS cells wide are filled with the
median of their neighbours, which keeps step edges sharp; every remaining cell takes the nearest measured floor, so the
file has no nulls (tools/out/floor_measured.npy marks the measured cells). Heights are world y (the lowest floor = 0).
usage: python -I tools/floormap.py [MIN_N] [--place <name|index>]
  --place: in a film of several places, the place to map, in its own frame (tools/scene.py); its map goes into
  src/generated/floors.json. A place with a level floor needs no map; for evenly sloping ground see floorplane.py.
"""
import json, os, sys
import numpy as np
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES, BAND, HOLE_ITERS = 0.05, 0.03, 5
MIN_N = int(sys.argv[1]) if len(sys.argv) > 1 else 6

w = scene.world(min_op=0.4)
x, h, z = w['x'], w['h'], w['z']
keep = (h > -0.4) & (h < 4.6)
x, h, z = x[keep], h[keep], z[keep]
x0, z0 = float(np.floor(np.percentile(x, 0.2) / RES) * RES), float(np.floor(np.percentile(z, 0.2) / RES) * RES)
x1, z1 = float(np.percentile(x, 99.8)), float(np.percentile(z, 99.8))
nx, nz = int(np.ceil((x1 - x0) / RES)), int(np.ceil((z1 - z0) / RES))
ix, iz = np.floor((x - x0) / RES).astype(np.int64), np.floor((z - z0) / RES).astype(np.int64)
ok = (ix >= 0) & (ix < nx) & (iz >= 0) & (iz < nz)
cell, hh = iz[ok] * nx + ix[ok], h[ok]

key = cell * 10.0 + (hh + 1.0)  # (hh + 1) is in 0.6..5.6, so cells never overlap
order = np.argsort(key)
key, cell, hh = key[order], cell[order], hh[order]
j = np.searchsorted(key, key + BAND, side='right')
cnt = j - np.arange(len(key))
dense = cnt >= MIN_N
# first dense element of each cell: its floor is the median height of the splats in its 3 cm band
first = np.full(nx * nz, -1, dtype=np.int64)
di = np.nonzero(dense)[0]
c = cell[di]
uniq, at = np.unique(c, return_index=True)
first[uniq] = di[at]
F = np.full(nx * nz, np.nan)
has = first >= 0
mid = first[has] + cnt[first[has]] // 2
F[has] = hh[mid]
F = F.reshape(nz, nx)

filled_total = 0
for _ in range(HOLE_ITERS):
    nan = np.isnan(F)
    if not nan.any():
        break
    G = np.where(nan, np.inf, F)
    # median of the finite 3x3 neighbours, for holes with at least 4 of them
    stack = np.stack([np.roll(np.roll(G, dy, 0), dx, 1) for dy in (-1, 0, 1) for dx in (-1, 0, 1)
                      if (dy, dx) != (0, 0)])
    fin = np.isfinite(stack)
    nfin = fin.sum(0)
    srt = np.sort(np.where(fin, stack, np.inf), axis=0)
    med = np.take_along_axis(srt, np.clip((nfin - 1) // 2, 0, 7)[None], 0)[0]
    fill = nan & (nfin >= 4)
    F[fill] = med[fill]
    filled_total += int(fill.sum())

measured = np.isfinite(F)
# Object tops posing as floor: where the floor beside or under furniture, a tripod or a half-wall was never captured,
# the lowest dense layer is the object's top. A measured cell more than 0.45 m above the lowest measured floor within
# 0.35 m is such an object (stairs rise at most ~0.3 m in that distance): it takes that lower floor, BEFORE the gaps are
# filled (so no gap copies an object top), and tools/plan.py marks it as an obstacle (tools/out/floor_perched.npy).
rad = int(round(0.35 / RES))
yy, xx = np.mgrid[-rad:rad + 1, -rad:rad + 1]
lowest = ndimage.minimum_filter(np.where(measured, F, np.inf), footprint=(yy ** 2 + xx ** 2) <= rad ** 2,
                                mode='constant', cval=np.inf)
perched = measured & np.isfinite(lowest) & (F - lowest > 0.45)
# ...and wall and partition tops, whose whole neighbourhood may be top: more than 1.0 m above the lowest measured floor
# within 0.8 m (stairs drop at most ~0.6 m in that distance)
rad2 = int(round(0.8 / RES))
yy2, xx2 = np.mgrid[-rad2:rad2 + 1, -rad2:rad2 + 1]
lowest2 = ndimage.minimum_filter(np.where(measured, F, np.inf), footprint=(yy2 ** 2 + xx2 ** 2) <= rad2 ** 2,
                                 mode='constant', cval=np.inf)
walltop = measured & ~perched & np.isfinite(lowest2) & (F - lowest2 > 1.0)
lowest = np.where(walltop, lowest2, lowest)
perched |= walltop
F[perched] = lowest[perched]
np.save(scene.out('floor_perched.npy'), perched)
# Every other cell takes the nearest measured floor: a sparsely captured carpet reads as the floor around it, and a gap
# under fixed furniture reads as the level it stands on. So floorAt never falls back to 0 on a raised floor.
_, (ny_, nx_) = ndimage.distance_transform_edt(~measured, return_indices=True)
Fall = F[ny_, nx_]
# a gap cell copies a single neighbour, which can be the row below; settle each on the median of its 5x5 neighbourhood
# (measured cells keep their value), so no lone cell reads as a false riser on a walking line
med5 = ndimage.median_filter(Fall, size=5)
Fall = np.where(measured, Fall, med5)
out = {'res': RES, 'x0': round(x0, 4), 'z0': round(z0, 4), 'nx': nx, 'nz': nz,
       'h': [round(float(v), 3) for v in Fall.ravel()]}
scene.save_floor_grid(out)
np.save(scene.out('floor_measured.npy'), measured)
print(f'floor.json: {nx}x{nz} cells at {RES} m (x {x0:.2f}.., z {z0:.2f}..), '
      f'{measured.mean() * 100:.1f}% measured ({filled_total} hole cells median-filled), the rest nearest-filled, '
      f'{perched.sum()} object-top cells lowered, MIN_N {MIN_N}')

# a plan image of the map for the README and blocking
from PIL import Image
v = np.isfinite(F)
img = np.zeros((nz, nx, 3), np.uint8)
t = np.nan_to_num(np.clip(F / 4.0, 0, 1))
img[..., 0] = (255 * t).astype(np.uint8)
img[..., 1] = (255 * (1 - np.abs(t - 0.5) * 2)).astype(np.uint8)
img[..., 2] = (255 * (1 - t)).astype(np.uint8)
img[~v] = 0
Image.fromarray(img).save(scene.out('floormap.png'))

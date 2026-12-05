"""Route-planning map: floor color, obstacles, clearance contours (world x/z grid).

Writes tools/out/clearance.npz (used by qa.py, roomplan.py) and tools/out/plan.png.
Obstacles = anything 0.25-2.2 m above the floor UNDER IT (src/generated/floor.json: the level, tread or floor it stands
on), so the stepped floor itself is never an obstacle: furniture, railings, walls.
usage: python -I tools/plan.py [X0,X1,Z0,Z1] [--place <name|index>]   (default extent: the floor map's)
  --place: in a film of several places, the place to map, in its own frame; its files are tools/out/clearance_<k>.npz
  and plan_<k>.png. A place without a floor map needs the box: give the walked area, a few meters wider.
"""
import sys, os
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene
import stairs

FL, FH = stairs.load_floor()
if len(sys.argv) <= 1 and FL['nx'] == 0:
    sys.exit('no floor map for this place: give the box to map, X0,X1,Z0,Z1 (its own frame, meters)')
X0, X1, Z0, Z1 = (map(float, sys.argv[1].split(',')) if len(sys.argv) > 1 else
                  (FL['x0'], FL['x0'] + FL['nx'] * FL['res'], FL['z0'], FL['z0'] + FL['nz'] * FL['res']))
RES = 0.05
w = scene.world(min_op=0.35)
x, h, z, col = w['x'], w['h'], w['z'], w['col']
h = h - (stairs.floor_at(FL, FH, x, z) if FL['nx'] else 0.0)  # height above the floor under each splat
W, H = int((X1 - X0) / RES), int((Z1 - Z0) / RES)
inb = (x > X0) & (x < X1) & (z > Z0) & (z < Z1)
ix = ((x - X0) / RES).astype(int); iz = ((z - Z0) / RES).astype(int)
# The requested box can end in a partial cell; only complete cells exist in this grid.
inb &= (ix < W) & (iz < H)


def grid(sel):
    g = np.zeros((H, W)); np.add.at(g, (iz[sel], ix[sel]), 1); return g


tall = grid(inb & (h > 0.25) & (h < 2.2))
floor_sel = inb & (h > -0.06) & (h < 0.06)
occ = tall > 6
occ = ndimage.binary_opening(occ, iterations=1) | (tall > 25)
# Object tops that floormap.py found posing as floor (furniture, tripods, half-walls) are obstacles.
PERCHED = scene.out('floor_perched.npy')
if os.path.exists(PERCHED) and len(sys.argv) <= 1:
    perched = np.load(PERCHED)
    print(f'object tops posing as floor: {perched.sum()} cells marked as obstacles')
    occ |= perched[:H, :W]
clear = ndimage.distance_transform_edt(~occ) * RES
acc = np.zeros((H, W, 3)); cnt = np.zeros((H, W))
np.add.at(acc, (iz[floor_sel], ix[floor_sel]), col[floor_sel]); np.add.at(cnt, (iz[floor_sel], ix[floor_sel]), 1)
floorc = acc / np.maximum(cnt, 1)[..., None]
np.savez_compressed(scene.out('clearance.npz'), clear=clear, occ=occ, floorc=floorc,
                    floorcnt=cnt, X0=X0, Z0=Z0, RES=RES)

S = 3
img = (np.clip(floorc * 1.4, 0, 1) * 255).astype(np.uint8)
img[occ] = [255, 40, 40]
img[(clear > 0.28) & (clear < 0.32)] = [255, 200, 0]
img[(clear > 0.58) & (clear < 0.62)] = [0, 220, 120]
im = Image.fromarray(img).resize((W * S, H * S), Image.NEAREST)
dr = ImageDraw.Draw(im)
for gx in range(int(np.ceil(X0)), int(X1) + 1):
    px = (gx - X0) / RES * S; dr.line([(px, 0), (px, H * S)], fill=(60, 60, 90)); dr.text((px + 2, 2), str(gx), fill=(255, 255, 0))
for gz in range(int(np.ceil(Z0)), int(Z1) + 1):
    pz = (gz - Z0) / RES * S; dr.line([(0, pz), (W * S, pz)], fill=(60, 60, 90)); dr.text((2, pz + 2), str(gz), fill=(255, 255, 0))
im.save(scene.out('plan.png'))
print('saved plan', W, H)

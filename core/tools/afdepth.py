"""Autofocus track: the distance to what is at the center of the frame, for every frame ([focus]).

A phone in video mode focuses continuously on its central zone. This measures that zone (9 rays within +-1.5 deg of
the center, median hit distance in tools/depthgrid.py's occupancy grid) from the exported timeline's camera, and
writes src/generated/afdepth.json. motion.ts turns it into the focus track (filtered and racked like an autofocus).

The camera does not depend on focus, so the order is: node scripts/export-timeline.mts; python -I tools/afdepth.py;
node scripts/export-timeline.mts (now with the new focus). motion.ts only uses the file when its frame count and pose
checksum match the current motion; otherwise it falls back to focusing on each look's subject point and says so.
usage: python -I tools/afdepth.py [timeline.json] [--doorway]
For a Doorway draft, --doorway also measures the wider central area used by focuscheck.py.
When the doorway shows both rooms the zones can see very different objects. In the wider zone,
also sample between rays and take a median of actual hits so that gaps in the scan do not vote
for a distant surface. Balance the nearest and farthest supported estimates in dioptres.
"""
import sys, os, json
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import depthgrid
from depthgrid import Grid


def doorway_area(grid, frame, half_deg):
    # Every other row and column is the original 3 x 3 focuscheck grid. Keep its raw
    # median, including misses, for comparison. The extra samples cover the same angles.
    origin = np.array([frame['x'], frame['y'], frame['z']])
    state = grid.state(frame)
    hy, hp = np.radians(half_deg)
    rays = np.array([[grid.ray(origin, frame['yaw'] + a, frame['pitch'] + b, *state)
                      for b in (-hp, -hp/2, 0, hp/2, hp)] for a in (-hy, -hy/2, 0, hy/2, hy)])
    wide = float(np.median(rays[::2, ::2]))
    hits = rays[rays < depthgrid.MAXD - 0.1]
    # Require at least the original five supporting rays. Never promote an isolated speck.
    area = float(np.median(hits)) if len(hits) >= 5 else depthgrid.MAXD
    return round(wide, 3), round(area, 3), len(hits)


def balance(*zones):
    hits = [d for d in zones if d < depthgrid.MAXD - 0.1]
    if not hits:
        return depthgrid.MAXD
    # Centering the range in 1/m minimizes the worst absolute dioptre error.
    return round(2 / (1 / min(hits) + 1 / max(hits)), 3)


doorway = '--doorway' in sys.argv[1:]
args = [s for s in sys.argv[1:] if s != '--doorway']
tl = json.load(open(args[0] if args else 'tools/out/timeline.json'))
pf = tl['perFrame']
g = Grid()
depth = [round(g.center(f, half_deg=(1.5, 1.5)), 3) for f in pf]
zones = {}
if doorway:
    w, h = tl['size']
    half_deg = (5.0, 3.5) if w > h else (3.5, 5.0) if h > w else (4.2, 4.2)
    wide, area, counts = zip(*(doorway_area(g, f, half_deg) for f in pf))
    zones = {'doorway': {'narrow': depth, 'wide': wide, 'wideHalfDeg': half_deg,
                         'area': area, 'areaHits': counts}}
    depth = [balance(*row) for row in zip(depth, wide, area)]
checksum = round(sum(f['x'] + f['y'] + f['z'] for f in pf), 2)
json.dump({'fps': tl['fps'], 'frames': len(pf), 'checksum': checksum, 'depth': depth, **zones},
          open('src/generated/afdepth.json', 'w'))
d = np.array(depth)
print(f"wrote src/generated/afdepth.json: {len(pf)} frames, center depth {d.min():.2f}-{d.max():.2f} m "
      f"(median {np.median(d):.2f}), {(d >= depthgrid.MAXD - 0.1).sum()} frames with no hit, checksum {checksum}")

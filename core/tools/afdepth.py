"""Autofocus track: the distance to what is at the centre of the frame, for every frame ([focus]).

A phone in video mode focuses continuously on its central zone. This measures that zone (9 rays within +-1.5 deg of
the centre, median hit distance in tools/depthgrid.py's occupancy grid) from the exported timeline's camera, and
writes src/generated/afdepth.json. motion.ts turns it into the focus track (filtered and racked like an autofocus).

The camera does not depend on focus, so the order is: node scripts/export-timeline.mts; python -I tools/afdepth.py;
node scripts/export-timeline.mts (now with the new focus). motion.ts only uses the file when its frame count and pose
checksum match the current motion; otherwise it falls back to focusing on each look's subject point and says so.
usage: python -I tools/afdepth.py [timeline.json]
"""
import sys, os, json
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import depthgrid
from depthgrid import Grid

tl = json.load(open(sys.argv[1] if len(sys.argv) > 1 else 'tools/out/timeline.json'))
pf = tl['perFrame']
g = Grid()
depth = [round(g.centre(f, half_deg=(1.5, 1.5)), 3) for f in pf]
checksum = round(sum(f['x'] + f['y'] + f['z'] for f in pf), 2)
json.dump({'fps': tl['fps'], 'frames': len(pf), 'checksum': checksum, 'depth': depth},
          open('src/generated/afdepth.json', 'w'))
d = np.array(depth)
print(f"wrote src/generated/afdepth.json: {len(pf)} frames, centre depth {d.min():.2f}-{d.max():.2f} m "
      f"(median {np.median(d):.2f}), {(d >= depthgrid.MAXD - 0.1).sum()} frames with no hit, checksum {checksum}")

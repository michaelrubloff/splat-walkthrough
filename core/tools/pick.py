"""3D-locate what is under a pixel of a Survey frame (960x540).
Marches the pixel's ray through the splat centres and reports the first opaque surface.
usage: python -I tools/pick.py <view_index> px,py [px,py ...]
prints world (x, z), room (U, V), height above floor and distance."""
import sys, os, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

W, H = 960, 540
views = json.load(open('tools/out/survey_views.json'))
v = views[int(sys.argv[1])]
scene.select(v.get('place', 0))  # a view of another place (mkviews.py --place) is in that place's own frame
w = scene.world(min_op=0.4)
o = np.array([v['x'], v['h'], v['z']])
D = np.pi / 180
yaw, pit = v['yaw'] * D, v['pitch'] * D
f = np.array([np.cos(yaw) * np.cos(pit), np.sin(pit), np.sin(yaw) * np.cos(pit)])
r = np.cross(f, [0, 1, 0]); r /= np.linalg.norm(r)
u = np.cross(r, f)
tx = np.tan(v['hfov'] / 2 * D); ty = tx * H / W
xyz = np.stack([w['x'], w['h'], w['z']], 1)
rel = xyz - o
# keep only splats in front, within 12 m, for speed
fr = rel @ f
keep = (fr > 0.1) & (fr < 12)
rel = rel[keep]
for a in sys.argv[2:]:
    px, py = map(float, a.split(','))
    dr = f + r * ((px + 0.5) / W * 2 - 1) * tx + u * (1 - (py + 0.5) / H * 2) * ty
    dr /= np.linalg.norm(dr)
    t = rel @ dr
    perp = np.linalg.norm(rel - t[:, None] * dr, axis=1)
    m = (t > 0.2) & (perp < 0.006 + 0.004 * t)
    if not m.any():
        print(a, 'nothing'); continue
    tt = np.sort(t[m])
    k = next((i for i in range(len(tt) - 4) if tt[i + 4] - tt[i] < 0.05), 0)
    hit = o + dr * tt[k]
    U, V = scene.to_uv(hit[0], hit[2])
    print(f'{a}: dist {tt[k]:.2f} m -> x {hit[0]:.2f} z {hit[2]:.2f} | U {U:.2f} V {V:.2f} height {hit[1]:.2f}')

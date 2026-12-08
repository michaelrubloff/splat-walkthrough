"""Floor color under each footstep of the timeline (from tools/out/clearance.npz), and the times the
camera crosses the doorway. Used to set the surface classifier and the acoustic crossfade in audio.py.
usage: python -I tools/floorsurf.py"""
import os, sys, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

tl = json.load(open('tools/out/timeline.json'))
glide = tl.get('move') == 'glide'
if not glide:
    c = np.load('tools/out/clearance.npz')
    floorc, cnt, X0, Z0, RES = c['floorc'], c['floorcnt'], float(c['X0']), float(c['Z0']), float(c['RES'])


def patch(x, z, r=4):
    i, j = int((z - Z0) / RES), int((x - X0) / RES)
    p = floorc[i - r:i + r + 1, j - r:j + r + 1].reshape(-1, 3); n = cnt[i - r:i + r + 1, j - r:j + r + 1].reshape(-1)
    return p[n > 0]


print('step   t      U     V    n   luma   R    G    B')
for st in tl['steps']:
    p = patch(st['x'], st['z']); u, v = scene.to_uv(st['x'], st['z'])
    if len(p) == 0:
        print(f"{st['t']:6.2f} {u:5.2f} {v:5.2f}   0"); continue
    m = p.mean(0); y = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]
    print(f"{st['t']:6.2f} {u:5.2f} {v:5.2f} {len(p):3d}  {y:.3f}  {m[0]:.2f} {m[1]:.2f} {m[2]:.2f}{'  pivot' if st.get('pivot') else ''}")
pf = tl['perFrame']
V = np.array([scene.to_uv(f['x'], f['z'])[1] for f in pf]); T = np.array([f['t'] for f in pf])
for lim in (7.6, 6.7, 6.1, 5.6):
    k = np.argmax(V < lim)
    print(f'camera V < {lim}: t = {T[k]:.2f} s')

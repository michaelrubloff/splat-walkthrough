"""Room-aligned plan (true top-down) with subjects and, optionally, the camera path.

Room frame (src/scene.json): world (x, z) = C + U*A + V*N (scene.json's "note" says what C, A and N are).
Heights are above the floor under each splat (src/generated/floor.json), so raised levels draw like a flat floor.
Image: +U to the right, +V downward (a true view from above).
usage: python -I tools/roomplan.py <out.png> [timeline.json|-] [U0,U1,V0,V1] [hmax=1.3] [--place <name|index>]
  (default extent: the 1st-99th percentile of the capture's splats in U and V)
  --place: in a film of several places, that place's plan in its own room frame, with the part of the walk and the
  subjects that are in it.
"""
import sys, json, os
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

A, N, C = scene.A, scene.N, scene.C
to_uv = scene.to_uv
SUBJ = json.load(open('tools/subjects.json')) if os.path.exists('tools/subjects.json') else []
out = sys.argv[1]
tl = json.load(open(sys.argv[2])) if len(sys.argv) > 2 and sys.argv[2] != '-' else None
EXT = list(map(float, sys.argv[3].split(','))) if len(sys.argv) > 3 and sys.argv[3] != '-' else None
HMAX = float(sys.argv[4]) if len(sys.argv) > 4 else 1.3

w = scene.world(min_op=0.5)
u, v = to_uv(w['x'], w['z'])
h, col = w['h'], w['col']
import stairs
_f, _F = stairs.load_floor()
if _f['nx']:  # no floor map: a level floor at 0
    h = h - stairs.floor_at(_f, _F, w['x'], w['z'])
if EXT is None:
    EXT = [float(np.percentile(u, 1)), float(np.percentile(u, 99)), float(np.percentile(v, 1)), float(np.percentile(v, 99))]
(U0, U1, V0, V1), RES = EXT, 0.02
sel = (h > -0.05) & (h < HMAX) & (u > U0) & (u < U1) & (v > V0) & (v < V1)
u, v, h, col = u[sel], v[sel], h[sel], col[sel]
W, H = int(round((U1 - U0) / RES)), int(round((V1 - V0) / RES))
iu = np.clip(((u - U0) / RES).astype(int), 0, W - 1); iv = np.clip(((v - V0) / RES).astype(int), 0, H - 1)
o = np.argsort(h)
img = np.zeros((H, W, 3)); hm = np.full((H, W), -1.0)
img[iv[o], iu[o]] = col[o]; hm[iv[o], iu[o]] = h[o]
rgb = np.clip(img * 1.3 * np.clip(0.75 + 0.25 * hm / 1.2, 0.6, 1.1)[..., None], 0, 1)
rgb[hm < 0] = 0.05
if os.path.exists(scene.out('clearance.npz')):
    cl = np.load(scene.out('clearance.npz'))
    clear, CX0, CZ0, CRES = cl['clear'], float(cl['X0']), float(cl['Z0']), float(cl['RES'])
    gu, gv = np.meshgrid(U0 + (np.arange(W) + 0.5) * RES, V0 + (np.arange(H) + 0.5) * RES)
    wx, wz = C[0] + gu * A[0] + gv * N[0], C[1] + gu * A[1] + gv * N[1]
    ci = np.clip(((wz - CZ0) / CRES).astype(int), 0, clear.shape[0] - 1)
    cj = np.clip(((wx - CX0) / CRES).astype(int), 0, clear.shape[1] - 1)
    cv = clear[ci, cj]
    rgb[(cv > 0.28) & (cv < 0.32)] = [1.0, 0.8, 0.0]
    rgb[(cv > 0.58) & (cv < 0.62)] = [0.0, 0.85, 0.45]
    rgb[cv < 0.05] = rgb[cv < 0.05] * 0.5 + np.array([0.5, 0.0, 0.0])
im = Image.fromarray((rgb * 255).astype(np.uint8)).resize((W // 2 * 3, H // 2 * 3), Image.LANCZOS)
S = 1 / RES / 2 * 3  # px per meter
px = lambda uu, vv: ((uu - U0) * S, (vv - V0) * S)
dr = ImageDraw.Draw(im)
for g in np.arange(np.ceil(U0), U1 + 0.01, 1):
    dr.line([px(g, V0), px(g, V1)], fill=(60, 60, 110)); dr.text((px(g, V0)[0] + 3, 3), f'U{g:.0f}', fill=(255, 255, 0))
for g in np.arange(np.ceil(V0), V1 + 0.01, 1):
    dr.line([px(U0, g), px(U1, g)], fill=(60, 60, 110)); dr.text((3, px(U0, g)[1] + 3), f'V{g:.0f}', fill=(255, 255, 0))
FILM = scene.film(required=False)
if FILM is None and scene.PLACE:
    SUBJ = []  # the subjects are in the first place's frame, and no walk has been exported to say where this place is
if FILM is not None:
    # subjects and the camera are in the film's one world: bring them into this place's frame
    for s in SUBJ:
        q = scene.to_place(scene.PLACE, np.array([s['x'], 0.0, s['z']]))
        s['u'], s['v'] = (float(t) for t in to_uv(q[0], q[2]))
    SUBJ = [s for s in SUBJ if U0 <= s['u'] <= U1 and V0 <= s['v'] <= V1]
for s in SUBJ:
    a, b = px(s['u'], s['v'])
    dr.ellipse([a - 6, b - 6, a + 6, b + 6], outline=(0, 255, 255), width=2)
    dr.text((a + 8, b - 6), s['name'], fill=(0, 255, 255))
if tl:
    pf = tl['perFrame']
    if FILM is not None:
        # only the frames whose lens is in this place, in its frame (the timeline's frames are left as they are)
        st = FILM['perFrame']
        keep = [k for k in range(len(pf)) if st[min(k, len(st) - 1)]['place'] == scene.PLACE]
        loc = scene.to_place(scene.PLACE, np.array([[pf[k]['x'], 0.0, pf[k]['z']] for k in keep]).reshape(-1, 3))
        gaze = scene.dir_to_place(scene.PLACE, np.array([[np.cos(pf[k]['yaw']), 0.0, np.sin(pf[k]['yaw'])] for k in keep]).reshape(-1, 3))
        pf = [dict(x=float(p[0]), z=float(p[2]), yaw=float(np.arctan2(g_[2], g_[0])), t=pf[k]['t']) for k, p, g_ in zip(keep, loc, gaze)]
    pts = [px(*to_uv(f['x'], f['z'])) for f in pf]
    if len(pts) > 1:
        dr.line(pts, fill=(255, 80, 200), width=2)
    for k in range(0, len(pf), tl['fps']):  # 1 s ticks with gaze direction
        f = pf[k]; a, b = pts[k]
        gx, gz = np.cos(f['yaw']), np.sin(f['yaw'])
        gu, gv = gx * A[0] + gz * A[1], gx * N[0] + gz * N[1]
        dr.line([(a, b), (a + gu * 0.55 * S, b + gv * 0.55 * S)], fill=(255, 255, 255), width=1)
        dr.ellipse([a - 3, b - 3, a + 3, b + 3], fill=(255, 80, 200))
        dr.text((a + 4, b + 2), f"{k // tl['fps']}" if FILM is None else f"{f['t']:.0f}", fill=(255, 160, 230))
im.save(out)
print('saved', out, im.size)

"""Triangulate a feature seen at horizontal frame position u (0..1) at time t:
cast the ray in the floor plane and report the first obstacle hit."""
import sys, json, numpy as np
tl = json.load(open('tools/out/timeline.json')); pf = tl['perFrame']
c = np.load('tools/out/clearance.npz'); occ, X0, Z0, RES = c['occ'], float(c['X0']), float(c['Z0']), float(c['RES'])
HFOV = np.radians(tl.get('hfov', 64))  # the film's lens (src/blocking.ts LENS_HFOV)
for arg in sys.argv[1:]:
    t, u = map(float, arg.split(':'))
    f = pf[int(round(t * tl['fps']))]
    # world yaw: 0 = +X, 90 deg = +Z, up = +Y; a feature right of center is at a smaller yaw
    off = np.arctan((u - 0.5) * 2 * np.tan(HFOV / 2))
    yaw = f['yaw'] - off
    segs, inside = [], False
    for d in np.arange(0.3, 12, 0.025):
        x, z = f['x'] + np.cos(yaw) * d, f['z'] + np.sin(yaw) * d
        i, j = int((z - Z0) / RES), int((x - X0) / RES)
        if i < 0 or j < 0 or i >= occ.shape[0] or j >= occ.shape[1]: break
        if occ[i, j] and not inside: segs.append([d, d, x, z]); inside = True
        elif occ[i, j]: segs[-1][1] = d
        elif inside: inside = False
    print(f't={t} u={u}: cam ({f["x"]:.2f},{f["z"]:.2f}) yaw {np.degrees(yaw):.0f}: ' +
          ', '.join(f'[{a:.1f}-{b:.1f}m @({x:.2f},{z:.2f})]' for a, b, x, z in segs))

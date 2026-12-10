import sys, json, numpy as np
tl = json.load(open('tools/out/timeline.json')); pf = tl['perFrame']
c = np.load('tools/out/clearance.npz'); occ, X0, Z0, RES = c['occ'], float(c['X0']), float(c['Z0']), float(c['RES'])
ii, jj = np.nonzero(occ); ox, oz = X0 + (jj + 0.5) * RES, Z0 + (ii + 0.5) * RES
for a in sys.argv[1:]:
    f = pf[int(float(a) * tl['fps'])]
    d = np.hypot(ox - f['x'], oz - f['z']); k = d.argmin()
    rel = np.degrees(np.arctan2(oz[k] - f['z'], ox[k] - f['x']) - f['yaw'])
    rel = (rel + 180) % 360 - 180
    print(f't={a}: phone ({f["x"]:.2f},{f["z"]:.2f}) yaw {np.degrees(f["yaw"]):.0f}; nearest ({ox[k]:.2f},{oz[k]:.2f}) '
          f'{d[k]:.2f} m, {rel:+.0f} deg from view axis ({"screen-right" if rel < 0 else "screen-left"})')

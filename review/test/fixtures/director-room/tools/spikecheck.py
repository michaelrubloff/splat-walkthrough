import json, sys, numpy as np
tl = json.load(open('tools/out/timeline.json')); pf = tl['perFrame']
yaw = np.unwrap([f['yaw'] for f in pf]); pit = np.array([f['pitch'] for f in pf]); rol = np.array([f['virtRoll'] for f in pf])
pos = np.array([[f['x'], f['y'], f['z']] for f in pf])
dang = np.degrees(np.sqrt(np.diff(yaw) ** 2 + np.diff(pit) ** 2 + np.diff(rol) ** 2))
dpos = np.linalg.norm(np.diff(pos, axis=0), axis=1) * 100
for n in map(int, sys.argv[1:]):
    k = n - 1
    print(f'frame {n}: rot step ' + ' '.join(f'{v:.2f}' for v in dang[k - 2:k + 3]) + ' deg | pos step ' +
          ' '.join(f'{v:.2f}' for v in dpos[k - 2:k + 3]) + ' cm')

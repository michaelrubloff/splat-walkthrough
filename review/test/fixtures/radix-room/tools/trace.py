"""Trace camera position (room frame), speed, yaw rate, pitch and focus over a time window.
usage: python -I tools/trace.py t0 t1 [step_frames=6]"""
import sys, os, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

tl = json.load(open('tools/out/timeline.json')); pf = tl['perFrame']; fps = tl['fps']
t0, t1 = float(sys.argv[1]), float(sys.argv[2])
step = int(sys.argv[3]) if len(sys.argv) > 3 else 6
y = np.unwrap([f['yaw'] for f in pf]); w = np.degrees(np.diff(y)) * fps
p = np.degrees([f['pitch'] for f in pf])
print('looks:', [(round(k['t'], 2), round(k['dur'], 2), k['target']) for k in tl['looks'] if t0 - 4 < k['t'] < t1])
print('stops:', [s for s in tl['stops'] if t0 - 5 < s['arr'] < t1 + 5])
for k in range(int(t0 * fps), min(len(w), int(t1 * fps)), step):
    u, v = scene.to_uv(pf[k]['x'], pf[k]['z'])
    print(f"{k / fps:5.2f}s U{u:5.2f} V{v:5.2f} h{pf[k]['y']:5.2f} speed {pf[k]['speed']:.2f} "
          f"yawrate {w[k]:6.1f} pitch {p[k]:6.1f} focus {pf[k]['focus']:.2f}")

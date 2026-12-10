import json, numpy as np
tl = json.load(open('tools/out/timeline.json')); pf = tl['perFrame']
y = np.degrees(np.unwrap([f['yaw'] for f in pf])); w = np.diff(y) * 30
for k in range(0, len(w), 15):
    print(f"{k/30:5.1f}s yaw {y[k]:7.1f}  rate {w[k:k+15].mean():6.1f}  speed {pf[k]['speed']:.2f}")

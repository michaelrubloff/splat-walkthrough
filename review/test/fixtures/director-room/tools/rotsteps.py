"""Per-frame rotation steps (millidegrees) of the virtual and raw camera around a frame.
usage: python -I tools/rotsteps.py <frame> [radius=5]"""
import sys, json
import numpy as np

tl = json.load(open('tools/out/timeline.json')); pf = tl['perFrame']
n0 = int(sys.argv[1]); r = int(sys.argv[2]) if len(sys.argv) > 2 else 5
steps = {} if tl.get('move') == 'glide' else {round(s['t'] * tl['fps']): s for s in tl['steps']}
for n in range(n0 - r, n0 + r + 1):
    a, b = pf[n - 1], pf[n]
    d = lambda k: np.degrees(b[k] - a[k]) * 1000
    st = steps.get(n)
    tag = f"  STEP{' (pivot)' if st and st.get('pivot') else ''}" if st else ''
    print(f"{n} virt dyaw {d('yaw'):6.1f} dpitch {d('pitch'):6.1f} droll {d('virtRoll'):6.1f} | "
          f"raw dyaw {d('rawYaw'):6.1f} dpitch {d('rawPitch'):6.1f} droll {d('rawRoll'):6.1f} mdeg{tag}")

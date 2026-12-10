"""Focus check: is what sits in the center of the frame sharp?

For every frame: the median hit distance of 9 rays across the central part of the frame (+-5 deg across, +-3.5 deg
up/down; tools/depthgrid.py), and the blur the renderer gives a point at that distance, in 1080p pixels (Gaussian sigma):
    sigma = focal_px * D / (4 f) * max(0, |d - f| / d - band),   focal_px = 960 / tan(32 deg)
where f is the focus distance, D the entrance pupil (both from the timeline) and band the sharp zone around the focus
(src/track.ts PHONE.focusBand; 0 = a physical lens).

usage: python -I tools/focuscheck.py [timeline.json] [--band 0.0] [--px 2.0] [--min 0.4]
Prints every stretch of at least --min seconds where the center's blur exceeds --px, with what the camera was looking
at, and writes tools/out/focus_center.json and tools/out/focuscheck.png.
"""
import sys, os, json
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from depthgrid import Grid


def opt(name, default):
    return float(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else default


args = [a for i, a in enumerate(sys.argv[1:], 1) if not a.startswith('--') and not sys.argv[i - 1].startswith('--')]
tl_path = args[0] if args else 'tools/out/timeline.json'
BAND, PX, MIN_S = opt('--band', 0.0), opt('--px', 2.0), opt('--min', 0.4)

tl = json.load(open(tl_path))
pf = tl['perFrame']; fps = tl['fps']; F = len(pf)
size = tl.get('size', [1920, 1080])
w1080, h1080 = int(size[0]), int(size[1])
half_deg = (5.0, 3.5) if w1080 > h1080 else (3.5, 5.0) if h1080 > w1080 else (4.2, 4.2)
g = Grid()
depth = np.array([g.center(f, half_deg=half_deg) for f in pf])
focus = np.array([f['focus'] for f in pf])
pupil = np.array([f.get('pupilMm', 0.0) for f in pf]) / 1000
FOCAL = (w1080 / 2) / np.tan(np.radians(tl.get('hfov', 64) / 2))  # effective horizontal FOV for this shape
sigma = FOCAL * pupil / (4 * focus) * np.maximum(0, np.abs(depth - focus) / depth - BAND)
json.dump({'depth': depth.round(3).tolist(), 'sigma': sigma.round(2).tolist()}, open('tools/out/focus_center.json', 'w'))

looks = tl['looks']


def look_at(t):
    cur = [l for l in looks if l['t'] <= t]
    if not cur:
        return '-', False
    l = cur[-1]
    return l['target'], t < l['t'] + l['dur']


bad = sigma > PX
segs, i = [], 0
while i < F:
    if bad[i]:
        j = i
        while j < F and bad[j]:
            j += 1
        if (j - i) / fps >= MIN_S:
            segs.append((i, j))
        i = j
    else:
        i += 1
print(f"{tl_path} (band {BAND}): {F} frames. Center blur (sigma, 1080p px): median {np.median(sigma):.2f}, "
      f"90th pct {np.percentile(sigma, 90):.2f}, max {sigma.max():.1f}. Frames over {PX} px: {bad.sum()} ({100 * bad.mean():.0f}%)")
print(f"stretches of at least {MIN_S} s with the center over {PX} px:")
for a, b in segs:
    k = a + int(np.argmax(sigma[a:b]))
    tg, turning = look_at(k / fps)
    print(f"  {a / fps:6.2f}-{b / fps:6.2f} s  worst {sigma[k]:4.1f} px at {k / fps:6.2f} s: focused at {focus[k]:.2f} m, "
          f"center at {depth[k]:.2f} m ({'farther' if depth[k] > focus[k] else 'nearer'}), look '{tg}'{' (turning)' if turning else ''}")

try:
    import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
    t = np.arange(F) / fps
    fig, ax = plt.subplots(2, 1, figsize=(16, 6), sharex=True)
    ax[0].plot(t, depth, lw=0.8, label='center depth'); ax[0].plot(t, focus, lw=1.2, label='focus'); ax[0].set_yscale('log')
    ax[0].set_ylabel('m'); ax[0].legend(); ax[0].grid(alpha=.3)
    ax[1].plot(t, sigma, lw=0.8, color='C3'); ax[1].axhline(PX, color='k', lw=0.6, ls='--'); ax[1].set_ylabel('center blur px')
    ax[1].set_xlabel('s'); ax[1].grid(alpha=.3)
    plt.tight_layout(); plt.savefig('tools/out/focuscheck.png', dpi=70)
except Exception as e:
    print('no plot:', e)

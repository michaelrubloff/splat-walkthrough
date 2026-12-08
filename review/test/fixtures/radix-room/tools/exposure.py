"""Phone auto-exposure + auto-white-balance from the metering pass.

Center-weighted log-average metering with highlight protection, run through a
causal controller like a phone ISP: ~0.25 s latency, ~0.45 s convergence,
rate-limited. AWB is a weak, slow gray-world pull. Output: src/generated/exposure.json
"""
import json, subprocess, sys
import numpy as np

src, dst = sys.argv[1], sys.argv[2]
probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
                                   '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', src],
                                  capture_output=True, check=True).stdout)['streams'][0]
W, H = int(probe['width']), int(probe['height'])
num, _, den = probe.get('r_frame_rate', '30/1').partition('/')
FPS = float(num) / float(den or 1) if num else 30.0
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', src, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                     capture_output=True, check=True).stdout
fr = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32) / 255
lin = np.where(fr <= 0.04045, fr / 12.92, ((fr + 0.055) / 1.055) ** 2.4)
yy, xx = np.mgrid[0:H, 0:W]
wgt = np.exp(-(((xx - W / 2) / (W * 0.33)) ** 2 + ((yy - H / 2) / (H * 0.38)) ** 2))
wgt /= wgt.sum()
L = lin @ np.array([0.2126, 0.7152, 0.0722], np.float32)
logavg = np.array([(np.log2(np.maximum(l, 1e-4)) * wgt).sum() for l in L])
hl = np.array([((l > 0.9) * wgt).sum() for l in L])
rgbm = np.array([(lin[i] * wgt[..., None]).sum(axis=(0, 1)) for i in range(len(lin))])

ref = np.median(logavg)
target = -0.45 * (logavg - ref) - 0.9 * np.maximum(hl - 0.08, 0)
target = np.clip(target, -0.6, 0.6)

# AWB target: partial gray-world, normalized to green
gw = (rgbm.mean(axis=1, keepdims=True) / np.maximum(rgbm, 1e-4)) ** 0.15
gw /= gw[:, 1:2]
gw_ref = np.median(gw, axis=0)
gw = np.clip(gw / gw_ref, 0.96, 1.04)

lat, tau, rate = 7, 0.45, 1.2 / FPS
ev = np.zeros(len(target)); state = target[0]
a = 1 - np.exp(-1 / (FPS * tau))
for i in range(len(target)):
    tgt = target[max(0, i - lat)]
    step = np.clip((tgt - state) * a, -rate, rate)
    state += step; ev[i] = state
wb = np.zeros_like(gw); s = gw[0].copy(); b = 1 - np.exp(-1 / (FPS * 1.6))
for i in range(len(gw)):
    s += (gw[max(0, i - 10)] - s) * b; wb[i] = s

json.dump({'ev': [round(float(v), 4) for v in ev], 'wb': [[round(float(c), 4) for c in r] for r in wb]},
          open(dst, 'w'))
print(f'frames {len(ev)}; EV range {ev.min():+.2f}..{ev.max():+.2f}; '
      f'WB R {wb[:,0].min():.3f}..{wb[:,0].max():.3f} B {wb[:,2].min():.3f}..{wb[:,2].max():.3f}')
for k in range(0, len(ev), 45):
    print(f'  {k/FPS:5.1f}s  meter {logavg[k]-ref:+.2f}  hl {hl[k]:.2f}  ev {ev[k]:+.2f}')

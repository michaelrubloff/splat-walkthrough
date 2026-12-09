"""Plot the auto-exposure / AWB curves against the timeline beats and flag pumping.
Pumping = EV direction reversals of > 0.3 EV within 2 s.
usage: python -I tools/aeplot.py [out.png]"""
import json, sys
import numpy as np
from PIL import Image, ImageDraw

out = sys.argv[1] if len(sys.argv) > 1 else 'tools/out/ae.png'
e = json.load(open('src/generated/exposure.json'))
tl = json.load(open('tools/out/timeline.json'))
ev = np.array(e['ev']); wb = np.array(e['wb']); fps = tl['fps']
t = np.arange(len(ev)) / fps
d = np.diff(ev) * fps
print(f'EV range {ev.min():+.2f}..{ev.max():+.2f}; max rate {np.abs(d).max():.2f} EV/s')
# reversals: local extrema separated by > 0.3 EV within 2 s
ext = [0] + [i for i in range(1, len(ev) - 1) if (ev[i] - ev[i - 1]) * (ev[i + 1] - ev[i]) < 0] + [len(ev) - 1]
ext = [i for k, i in enumerate(ext) if k == 0 or abs(ev[i] - ev[ext[k - 1]]) > 0.05]
pump = []
for a, b, c in zip(ext, ext[1:], ext[2:]):
    if (c - a) / fps < 2.0 and abs(ev[b] - ev[a]) > 0.3 and abs(ev[c] - ev[b]) > 0.3:
        pump.append((a / fps, b / fps, c / fps, ev[a], ev[b], ev[c]))
print(f'pumping events (>0.3 EV there-and-back within 2 s): {len(pump)}')
for p in pump:
    print('   %.1fs %.2f -> %.1fs %.2f -> %.1fs %.2f' % (p[0], p[3], p[1], p[4], p[2], p[5]))
W, H = 1600, 360
im = Image.new('RGB', (W, H), (18, 18, 22)); dr = ImageDraw.Draw(im)
X = lambda s: 40 + (W - 60) * s / t[-1]
Y = lambda v: H / 2 - v * 220
dr.line([(40, Y(0)), (W - 20, Y(0))], fill=(80, 80, 80))
for v in (-0.6, 0.6):
    dr.line([(40, Y(v)), (W - 20, Y(v))], fill=(60, 60, 60)); dr.text((4, Y(v) - 6), f'{v:+.1f}', fill=(160, 160, 160))
for s in tl['stops']:
    dr.rectangle([X(s['arr']), 20, X(s['dep']), H - 20], outline=(70, 70, 120))
for k in tl['looks']:
    dr.line([(X(k['t']), H - 30), (X(k['t']), H - 20)], fill=(200, 200, 90))
    dr.text((X(k['t']) + 2, H - 44 - 12 * (tl['looks'].index(k) % 3)), k['target'][:9], fill=(200, 200, 90))
dr.line([(X(a), Y(b)) for a, b in zip(t, ev)], fill=(255, 140, 60), width=2)
dr.line([(X(a), Y((b - 1) * 5)) for a, b in zip(t, wb[:, 0])], fill=(255, 80, 80), width=1)
dr.line([(X(a), Y((b - 1) * 5)) for a, b in zip(t, wb[:, 2])], fill=(80, 140, 255), width=1)
for s in range(0, int(t[-1]) + 1, 5):
    dr.text((X(s), 4), f'{s}s', fill=(180, 180, 180))
dr.text((W - 330, 4), 'orange EV; red/blue WB gain x5 around 1', fill=(220, 220, 220))
im.save(out)
print('saved', out)

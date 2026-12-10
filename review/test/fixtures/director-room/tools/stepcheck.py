"""Objective checks on the synthesized footsteps (tools/out/steps_only.wav, from audio.py --stems).

Per step (first 350 ms after each heel strike):
  centroid  - spectral centroid (Hz). Soft shoes on wood heard from a phone: a few hundred Hz.
  tonal     - how far the strongest narrow peak stands above the 1/3-octave-smoothed spectrum (dB).
              A ringing "ping" (water drop / metal) shows up as a big number; a dull thud stays low.
  t30       - time for the envelope to fall 30 dB from its peak (ms).
Also writes tools/out/steps_spec.png (spectrogram of a stretch + the mean spectrum).
A film of several places joined by portals is checked by tools/stepcheck_places.py instead (this command runs it):
the same per walking surface, plus whether the floors either side of a crossing are told apart.
usage: python -I tools/stepcheck.py [t0=8] [t1=16]"""
import sys, json
import os
if os.path.exists('src/scene.json') and json.load(open('src/scene.json', encoding='utf-8')).get('places'):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import stepcheck_places
    stepcheck_places.main(sys.argv[1:])   # exits
import numpy as np
from scipy import signal
from scipy.io import wavfile
from PIL import Image, ImageDraw

tl = json.load(open('tools/out/timeline.json'))
if tl.get('move') == 'glide':
    print('glide film: no footsteps, nothing to check')
    sys.exit(0)
sr, x = wavfile.read('tools/out/steps_only.wav'); x = x.astype(np.float64) / 32768
t0 = float(sys.argv[1]) if len(sys.argv) > 1 else 8.0
t1 = float(sys.argv[2]) if len(sys.argv) > 2 else 16.0
NF = 1 << 15
f = np.fft.rfftfreq(NF, 1 / sr); band = (f > 60) & (f < 8000); sel = (f > 120) & (f < 4000)
lf = np.log2(np.maximum(f, 1))
# 1/3-octave neighborhoods for the running median ("smooth" spectrum)
idx_sel = np.where(sel)[0]
nbh = [np.where(np.abs(lf - lf[k]) < 1 / 6)[0] for k in idx_sel]

def metrics(seg):
    w = seg * np.hanning(len(seg)); S = np.abs(np.fft.rfft(w, NF))
    cen = (f[band] * S[band] ** 2).sum() / (S[band] ** 2).sum()
    Sd = 20 * np.log10(S + 1e-12)
    sm = np.array([np.median(Sd[m]) for m in nbh])
    tonal = (Sd[idx_sel] - sm).max()
    env = 20 * np.log10(np.abs(signal.hilbert(seg)) + 1e-9); env = np.convolve(env, np.ones(96) / 96, 'same')
    pk = env.argmax(); below = np.where(env[pk:] < env[pk] - 30)[0]
    t30 = (below[0] / sr * 1000) if len(below) else np.nan
    return cen, tonal, t30, S[band] ** 2

# calibration references (same 350 ms window)
r = np.random.default_rng(7); n = int(0.35 * sr); tt = np.arange(n) / sr
hpf = signal.butter(2, 90, 'highpass', fs=sr, output='sos')
thud = signal.sosfilt(signal.butter(2, 900, 'lowpass', fs=sr, output='sos'), r.normal(size=n) * np.exp(-tt / 0.02))
old = np.sin(2 * np.pi * 105 * tt) * np.exp(-tt / 0.035) * 0.9 + sum(
    a * np.sin(2 * np.pi * fr * tt) * np.exp(-tt / dc) for fr, dc, a in [(420, 0.03, 0.5), (900, 0.018, 0.35), (1900, 0.01, 0.2)]) * 0.65
for name, ref in [('ref: noise thud (no pitch)', thud), ('ref: old step (water drop)', old)]:
    c, to, t3, _ = metrics(signal.sosfilt(hpf, ref))
    print(f'{name:30s} centroid {c:5.0f} Hz  tonal {to:4.1f} dB  t30 {t3:4.0f} ms')

try:
    surfs = json.load(open('tools/out/step_surf.json'))
except OSError:
    surfs = ['?'] * len(tl['steps'])
rows = []
mean_spec = None
for st, su in zip(tl['steps'], surfs):
    i = int((st['t'] + 0.004) * sr); seg = x[i:i + int(0.35 * sr)]
    if len(seg) < int(0.35 * sr) or np.abs(seg).max() < 1e-4: continue
    cen, tonal, t30, P = metrics(seg)
    rows.append((st['t'], cen, tonal, t30, bool(st.get('pivot')), su))
    if su != 'rug': mean_spec = P if mean_spec is None else mean_spec + P
for surf in sorted(set(r[5] for r in rows)):
    a = np.array([r[1:4] for r in rows if r[5] == surf])
    print(f'{surf:5s} {len(a):3d} steps  centroid median {np.median(a[:, 0]):4.0f} Hz (p10 {np.percentile(a[:, 0], 10):.0f}, '
          f'p90 {np.percentile(a[:, 0], 90):.0f})  tonal median {np.median(a[:, 1]):4.1f} dB (max {a[:, 1].max():.1f})'
          f'  t30 median {np.nanmedian(a[:, 2]):.0f} ms')

# spectrogram of a stretch + mean spectrum
i0, i1 = int(t0 * sr), int(t1 * sr)
fs_, ts_, Z = signal.spectrogram(x[i0:i1], sr, nperseg=1024, noverlap=896)
keep = fs_ < 6000; Zd = 10 * np.log10(Z[keep] + 1e-14); Zd = np.clip((Zd - Zd.max() + 70) / 70, 0, 1)
img = (np.flipud(Zd) * 255).astype(np.uint8)
im = Image.fromarray(img).resize((1200, 400)).convert('RGB'); d = ImageDraw.Draw(im)
for hz in [250, 500, 1000, 2000, 4000]:
    y = 400 - hz / 6000 * 400; d.line([(0, y), (1200, y)], fill=(80, 80, 160)); d.text((3, y - 12), f'{hz} Hz', fill=(255, 255, 0))
fb = f[band]
ms = 10 * np.log10(mean_spec + 1e-20); ms -= ms.max()
spec = Image.new('RGB', (1200, 200)); d2 = ImageDraw.Draw(spec)
pts = [(np.log10(ff / 60) / np.log10(8000 / 60) * 1200, -v * 3) for ff, v in zip(fb[::8], ms[::8])]
d2.line(pts, fill=(0, 255, 160), width=2)
for hz in [100, 250, 500, 1000, 2000, 4000]:
    xx = np.log10(hz / 60) / np.log10(8000 / 60) * 1200; d2.line([(xx, 0), (xx, 200)], fill=(80, 80, 160)); d2.text((xx + 3, 3), f'{hz}', fill=(255, 255, 0))
out = Image.new('RGB', (1200, 600)); out.paste(im, (0, 0)); out.paste(spec, (0, 400)); out.save('tools/out/steps_spec.png')
print('saved tools/out/steps_spec.png')

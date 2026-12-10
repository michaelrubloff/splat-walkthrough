"""Checks on the footsteps of a film of several places (tools/stepcheck.py runs this for such a film), per walking
surface (tools/out/step_surf.json and the dry steps tools/out/steps_only.wav, both written by every audio.py run).

Per step (first 350 ms after each heel strike):
  centroid  - spectral centroid (Hz).
  tonal     - how far the strongest narrow peak stands above the 1/3-octave-smoothed spectrum (dB).
              A ringing "ping" (water drop / metal) shows up as a big number (the rejected step: ~50 dB); a dull
              thud stays near the noise reference printed first (~10 dB).
  t30       - time for the envelope to fall 30 dB from its peak (ms): dry and short.
Every surface must be pitchless and short ([steps-pitchless]). Where the floor changes at a crossing, the two
surfaces must also be told apart: the brighter one's centroid at least the film's SURFACE_RATIO times the duller's
(tools/audio_places.py LEVELS).
Also writes tools/out/steps_spec.png (spectrogram of a stretch across a crossing + the mean spectrum per surface).
usage: python -I tools/stepcheck.py [t0] [t1]      (default: 4 s either side of the first crossing)
"""
import json, os, sys
import numpy as np
from scipy import signal
from scipy.io import wavfile
from PIL import Image, ImageDraw


def main(argv):
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
    tl = json.load(open('tools/out/timeline.json'))
    if tl.get('move') == 'glide':
        print('glide film: no footsteps, nothing to check')
        sys.exit(0)
    sr, x = wavfile.read('tools/out/steps_only.wav'); x = x.astype(np.float64) / 32768
    meta = json.load(open('tools/out/audio_meta.json'))
    surfs = json.load(open('tools/out/step_surf.json'))
    ok = True
    if len(x) != meta['samples'] or meta.get('frames') != tl['frames'] or len(surfs) != len(tl['steps']):
        print('FAIL: tools/out/steps_only.wav or step_surf.json is stale (the timeline changed): run tools/audio.py first')
        sys.exit(1)
    crossings = [p['cross'] for p in meta['portals'] if p['cross'] is not None]
    tc = crossings[0] if crossings else tl['frames'] / tl['fps'] / 2
    t0 = float(argv[0]) if len(argv) > 0 else max(0.0, tc - 4)
    t1 = float(argv[1]) if len(argv) > 1 else min(len(x) / sr, tc + 4)
    NF = 1 << 15
    f = np.fft.rfftfreq(NF, 1 / sr); band = (f > 60) & (f < 12000); sel = (f > 120) & (f < 8000)
    lf = np.log2(np.maximum(f, 1))
    # 1/3-octave neighborhoods for the running median ("smooth" spectrum)
    idx_sel = np.where(sel)[0]
    nb = [np.where(np.abs(lf - lf[k]) < 1 / 6)[0] for k in idx_sel]

    def metrics(seg):
        S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), NF)) ** 2
        cen = (f[band] * S[band]).sum() / S[band].sum()
        Sd = 10 * np.log10(S + 1e-20)
        smooth = np.array([np.median(Sd[n]) for n in nb])
        tonal = (Sd[idx_sel] - smooth).max()
        env = np.abs(signal.hilbert(seg)); env = np.convolve(env, np.ones(96) / 96, 'same')
        pk = env.argmax(); below = np.where(env[pk:] < env[pk] * 10 ** (-30 / 20))[0]
        t30 = below[0] / sr * 1000 if len(below) else np.nan
        return cen, tonal, t30, S[band]

    # references: a pitchless noise thud and the rejected "water drop" step
    r = np.random.default_rng(7)
    n = int(0.35 * sr); tt = np.arange(n) / sr
    hpf = signal.butter(2, 110, 'highpass', fs=sr, output='sos')
    thud = signal.sosfilt(signal.butter(2, 900, 'lowpass', fs=sr, output='sos'), r.normal(size=n) * np.exp(-tt / 0.02))
    old = np.sin(2 * np.pi * 105 * tt) * np.exp(-tt / 0.035) * 0.9 + sum(
        a * np.sin(2 * np.pi * fr * tt) * np.exp(-tt / dc) for fr, dc, a in [(420, 0.03, 0.5), (900, 0.018, 0.35), (1900, 0.01, 0.2)]) * 0.65
    ref = {}
    for name, sig in [('ref: noise thud (no pitch)', thud), ('ref: old step (water drop)', old)]:
        c, to, t3, _ = metrics(signal.sosfilt(hpf, sig)); ref[name] = to
        print(f'{name:30s} centroid {c:5.0f} Hz  tonal {to:4.1f} dB  t30 {t3:4.0f} ms')
    base = ref['ref: noise thud (no pitch)']

    rows = []
    mean_spec = {}
    for st, su in zip(tl['steps'], surfs):
        i = int((st['t'] + 0.004) * sr); seg = x[i:i + int(0.35 * sr)]
        if len(seg) < int(0.35 * sr) or np.abs(seg).max() < 1e-4: continue
        cen, tonal, t30, Pw = metrics(seg)
        rows.append((st['t'], cen, tonal, t30, bool(st.get('pivot')), su))
        mean_spec[su] = Pw / Pw.max() + mean_spec.get(su, 0)
    med = {}
    for surf in sorted(set(r_[5] for r_ in rows)):
        a = np.array([r_[1:4] for r_ in rows if r_[5] == surf])
        med[surf] = np.median(a[:, 0])
        good = np.median(a[:, 1]) < base + 6 and a[:, 1].max() < 25 and np.nanmedian(a[:, 2]) < 150
        ok &= bool(good)
        print(f'{surf:8s} {len(a):3d} steps  centroid median {np.median(a[:, 0]):4.0f} Hz (p10 {np.percentile(a[:, 0], 10):.0f}, '
              f'p90 {np.percentile(a[:, 0], 90):.0f})  tonal median {np.median(a[:, 1]):4.1f} dB (max {a[:, 1].max():.1f})'
              f'  t30 median {np.nanmedian(a[:, 2]):.0f} ms   {"PASS" if good else "FAIL"}'
              f' (pitchless: tonal median < {base + 6:.0f}, max < 25 dB; short: t30 < 150 ms)')
    # the floor either side of each crossing
    need = meta['surfaceRatio']
    for c in crossings:
        before = [r_[5] for r_ in rows if r_[0] < c]; after = [r_[5] for r_ in rows if r_[0] >= c]
        if not before or not after or before[-1] == after[0]:
            continue
        lo, hi = sorted((before[-1], after[0]), key=lambda s: med[s])
        good = med[hi] >= need * med[lo]; ok &= bool(good)
        print(f'the crossing at {c:.2f} s, {before[-1]} to {after[0]}: centroid {med[before[-1]]:.0f} to {med[after[0]]:.0f} Hz   '
              f'{"PASS" if good else "FAIL"} (the two floors are told apart: {hi} at least {need:g} times {lo})')
    print('steps: PASS' if ok else 'steps: FAIL')

    # spectrogram of a stretch + mean spectrum per surface
    i0, i1 = int(t0 * sr), int(t1 * sr)
    fs_, ts_, Z = signal.spectrogram(x[i0:i1], sr, nperseg=1024, noverlap=896)
    FMAX = 9000
    keep = fs_ < FMAX; Zd = 10 * np.log10(Z[keep] + 1e-14); Zd = np.clip((Zd - Zd.max() + 70) / 70, 0, 1)
    img = (np.flipud(Zd) * 255).astype(np.uint8)
    im = Image.fromarray(img).resize((1200, 400)).convert('RGB'); d = ImageDraw.Draw(im)
    for hz in [250, 500, 1000, 2000, 4000, 8000]:
        y = 400 - hz / FMAX * 400; d.line([(0, y), (1200, y)], fill=(80, 80, 160)); d.text((3, y - 12), f'{hz} Hz', fill=(255, 255, 0))
    for c in crossings:
        if t0 < c < t1:
            xx = (c - t0) / (t1 - t0) * 1200; d.line([(xx, 0), (xx, 400)], fill=(255, 80, 80)); d.text((xx + 3, 3), 'crossing', fill=(255, 80, 80))
    fb = f[band]
    spec = Image.new('RGB', (1200, 200)); d2 = ImageDraw.Draw(spec)
    for k, (su, ms_) in enumerate(sorted(mean_spec.items())):
        colr = [(0, 255, 160), (255, 170, 60), (160, 160, 255)][k % 3]
        ms = 10 * np.log10(ms_ + 1e-20); ms -= ms.max()
        pts = [(np.log10(ff / 60) / np.log10(12000 / 60) * 1200, -v * 3) for ff, v in zip(fb[::8], ms[::8])]
        d2.line(pts, fill=colr, width=2); d2.text((1120, 6 + 14 * k), su, fill=colr)
    for hz in [100, 250, 500, 1000, 2000, 4000, 8000]:
        xx = np.log10(hz / 60) / np.log10(12000 / 60) * 1200; d2.line([(xx, 0), (xx, 200)], fill=(80, 80, 160)); d2.text((xx + 3, 3), f'{hz}', fill=(255, 255, 0))
    out = Image.new('RGB', (1200, 600)); out.paste(im, (0, 0)); out.paste(spec, (0, 400)); out.save('tools/out/steps_spec.png')
    print(f'saved tools/out/steps_spec.png ({t0:.1f}-{t1:.1f} s)')
    sys.exit(0 if ok else 1)

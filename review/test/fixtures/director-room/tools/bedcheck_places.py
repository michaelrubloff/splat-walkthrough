"""Checks on the sound of a film of several places (tools/bedcheck.py runs this for such a film).

On public/ambience.wav, or the mix: format and length; digital-silence runs; dead air per section (50 ms RMS;
nothing below -55 dBFS); a whistle scan per section (a steady narrow line standing out of the averaged spectrum above
500 Hz; lines below that are listed: a hum may be meant); and at every crossing, whether the change of place can be
heard. Where a ring snaps shut in a place with a room, how far the room's tail stands above the bed is reported (and
judged, if the film sets SNAP_TAIL_DB: a ring that shuts in front of the lens should leave one).

The crossing test ([place-sound]). The second before the lens goes through the disc against the second after, per
octave band from 88 Hz to 11 kHz, as the level between events (the median of 50 ms frames, so a footstep's tick
does not count). Among the bands within 20 dB of the loudest, the largest change must be at least the film's
CROSSING_DB (tools/audio_places.py LEVELS). On the film this was measured for: 2.4 dB in the version whose reviewer
"didn't notice any sound design change", 13.9 dB in the version that was approved.

The whistle scan's scale (the same statistic, measured): white noise 1.3 dB; steady noise through a diffuse 1.4 s
room 9 dB (the room's own fine structure, spread over many frequencies, not a line); a tone 20 dB under the noise
16 dB. It fails at 12 dB.
Writes tools/out/bed_level.png (level over time with each portal's clock marked).
"""
import json, os, sys
import numpy as np
from scipy import signal
from scipy.io import wavfile
from PIL import Image, ImageDraw

BANDS = [(88, 177), (177, 354), (354, 707), (707, 1414), (1414, 2828), (2828, 5657), (5657, 11314)]


def main(path):
    os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
    sr, x = wavfile.read(path)
    tl = json.load(open('tools/out/timeline.json'))
    pj = json.load(open('tools/out/places.json'))
    if not os.path.exists('tools/out/audio_meta.json'):
        sys.exit('FAIL: tools/out/audio_meta.json is missing: run python -I tools/audio.py first')
    meta = json.load(open('tools/out/audio_meta.json'))
    names = [p['name'] for p in pj['places']]
    fps = tl['fps']
    ok = True

    def verdict(good, msg):
        nonlocal ok
        ok &= bool(good); return ('PASS' if good else 'FAIL') + (': ' + msg if msg else '')
    if x.ndim == 1: x = x[:, None]
    full = {'int16': 32768.0, 'int32': 2147483648.0, 'uint8': 128.0}.get(str(x.dtype), 1.0)   # 24-bit reads as int32
    xf = (x.astype(np.float64) - (128 if x.dtype == np.uint8 else 0)) / full
    frames = tl['frames'] + int(round(meta.get('cardS', 0) * fps))
    want = int(round(frames * sr / fps))
    print(f'{path}: {sr} Hz, {x.dtype}, {x.shape[1]} ch, {len(x)} samples = {len(x) / sr:.5f} s; the film is {frames} frames '
          f'at {fps} fps = {want} samples   ' + verdict(len(x) == want and sr == 48000 and x.shape[1] == 2, 'exactly as long as the film, 48 kHz stereo'))
    if meta.get('frames') != tl['frames']:
        print('  ' + verdict(False, 'tools/out/audio_meta.json is of another walk: run python -I tools/audio.py again'))
    for ch in range(xf.shape[1]):
        z = (x[:, ch] == 0).astype(np.int8)
        d = np.diff(np.r_[0, z, 0]); starts, ends = np.where(d == 1)[0], np.where(d == -1)[0]
        longest = (ends - starts).max() if len(starts) else 0
        print(f'  ch{ch}: peak {20 * np.log10(np.abs(xf[:, ch]).max()):.1f} dBFS, RMS {20 * np.log10(np.sqrt((xf[:, ch] ** 2).mean())):.1f} dBFS, '
              f'longest run of digital zero: {longest} samples   ' + verdict(longest < 48, ''))
    w = int(0.05 * sr)
    m = xf.mean(1)
    e = 20 * np.log10(np.sqrt(np.maximum(signal.fftconvolve(m ** 2, np.ones(w) / w, 'valid'), 0)) + 1e-12)
    T = len(m) / sr
    portals = sorted(meta['portals'], key=lambda p: p['ignite'])
    pf = pj['perFrame']
    def where(time):
        s = pf[min(len(pf) - 1, max(0, int(round(time * fps))))]
        return names[s['place']], s['r'] > 0.02
    # sections: the stretches between the portals' moments, clear of each ignition, crossing and shut
    cuts = [0.3]
    for p in portals:
        cuts += [p['ignite'] - 0.1, p['open']]
        if p['cross'] is not None:
            cuts += [p['cross'] - 0.3, p['cross'] + 0.3]
        cuts += [p['close'] - 0.1, p['shut'] + 1.5]
    cuts.append(T - 0.4)
    sections = []
    for a, b in zip(cuts[::2], cuts[1::2]):
        if b - a >= 1.0:
            name, ring = where((a + b) / 2)
            sections.append((f'{name}, {"ring open" if ring else "no ring"}', a, b))

    # dead air: the floor (10th percentile of the 50 ms RMS) and the quietest moment of each section
    print('level per section (50 ms RMS, mono, dBFS):')
    for name, a, b in sections:
        seg = e[int(max(0, a) * sr):int(min(T, b) * sr) - w]
        if len(seg) < w: continue
        print(f'  {name:26s} {a:5.1f}-{b:5.1f} s: floor {np.percentile(seg, 10):6.1f}, median {np.median(seg):6.1f}, quietest {seg.min():6.1f}   '
              + verdict(seg.min() > -55, 'no dead air (nothing below -55)'))
    print(f'  whole film: quietest {e.min():.1f} dBFS at {e.argmin() / sr:.2f} s, loudest {e.max():.1f} at {e.argmax() / sr:.2f} s   '
          + verdict(e.min() > -55, ''))

    # each crossing, eyes closed
    def cen(seg):
        S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2; ff = np.fft.rfftfreq(len(seg), 1 / sr); b = (ff > 60) & (ff < 14000)
        return (ff[b] * S[b]).sum() / S[b].sum()
    def band_med(lo, hi, a, b):
        y = signal.sosfilt(signal.butter(4, [lo, hi], 'bandpass', fs=sr, output='sos'), m)[a:b]
        fr_ = y[:len(y) // w * w].reshape(-1, w); return 10 * np.log10(np.median((fr_ ** 2).mean(1)) + 1e-20)
    lv = lambda seg: 10 * np.log10((seg ** 2).mean() + 1e-20)
    need = meta['crossingDb']
    for p in portals:
        tc = p['cross']
        if tc is None or not (1.0 < tc < T - 1.0):
            continue
        i = int(tc * sr)
        pre, post = m[i - sr:i], m[i:i + sr]
        print(f'the crossing at {tc:.2f} s ({names[p["from"]]} -> {names[p["to"]]}): the second before {lv(pre):.1f} dBFS, centroid {cen(pre):.0f} Hz; '
              f'the second after {lv(post):.1f} dBFS, centroid {cen(post):.0f} Hz')
        rows = [(lo, hi, band_med(lo, hi, i - sr, i), band_med(lo, hi, i, i + sr)) for lo, hi in BANDS]
        print('  between events, per octave: ' + '  '.join(f'{lo}-{hi} Hz {b - a:+.1f}' for lo, hi, a, b in rows))
        top = max(max(a, b) for _, _, a, b in rows)
        lo, hi, a, b = max((r for r in rows if max(r[2], r[3]) > top - 20), key=lambda r: abs(r[3] - r[2]))
        print(f'  the largest change among the bands that carry the sound: {b - a:+.1f} dB at {lo}-{hi} Hz ({a:.1f} -> {b:.1f} dBFS)   '
              + verdict(abs(b - a) >= need, f'the change of place is heard (at least {need:g} dB in some octave)'))

    # whistle scan: a steady tone survives averaging, noise does not. Welch spectrum per section against its own
    # 1/3-octave running median.
    NP = 8192
    f = np.fft.rfftfreq(NP, 1 / sr); lf = np.log2(np.maximum(f, 1))
    hi_ = np.where((f >= 500) & (f <= 14000))[0]; lo_ = np.where((f >= 100) & (f < 500))[0]
    nb = {k: np.where(np.abs(lf - lf[k]) < 1 / 6)[0] for k in np.r_[lo_, hi_]}
    print('steady lines above the smoothed spectrum (Welch median, 8192-point; fails at 12 dB above 500 Hz):')
    for name, a, b in sections:
        seg = m[int(max(0, a) * sr):int(min(T, b) * sr)]
        if len(seg) < 4 * NP: continue
        # the median over frames, not the mean: a whistle is in every frame; a few loud ticks (one random spectrum each) are not
        _, Pw = signal.welch(seg, sr, nperseg=NP, noverlap=NP // 2, average='median')
        Pd = 10 * np.log10(Pw + 1e-20)
        prom = {k: Pd[k] - np.median(Pd[nb[k]]) for k in nb}
        kh = max(hi_, key=lambda k: prom[k]); kl = max(lo_, key=lambda k: prom[k])
        print(f'  {name:26s} above 500 Hz: {prom[kh]:4.1f} dB at {f[kh]:5.0f} Hz   ' + verdict(prom[kh] < 12, 'nothing rings or whistles')
              + f'; 100-500 Hz: {prom[kl]:4.1f} dB at {f[kl]:3.0f} Hz' + (' (a hum, if one is meant)' if prom[kl] > 6 else ''))

    # a room after a snap: how far the 1-4 kHz tail stands above the bed, and how long it takes to sink into it
    for p in portals:
        t_shut = p['shut']
        if t_shut + 2.5 >= T or where(t_shut)[0] not in meta.get('rooms', {}):
            continue
        band = signal.sosfilt(signal.butter(2, [1000, 4000], 'bandpass', fs=sr, output='sos'), m)
        eb = 10 * np.log10(np.maximum(signal.fftconvolve(band ** 2, np.ones(w) / w, 'valid'), 1e-20))
        i0 = int((t_shut + 0.06) * sr); tail = eb[i0:i0 + int(2.0 * sr)]
        bed = np.median(eb[int((t_shut + 2.0) * sr):int(min(T - 0.4, t_shut + 4.0) * sr)])
        top = tail[:int(0.05 * sr)].max()
        sunk = np.argmax(tail < bed + 3) / sr
        need_tail = meta.get('snapTailDb')
        print(f'the room after the snap at {t_shut:.2f} s (1-4 kHz, from 60 ms after it): {top - bed:.0f} dB above the bed, within 3 dB of it '
              f'after {sunk:.2f} s' + ('' if need_tail is None else '   ' + verdict(top - bed >= need_tail, f'the snap leaves a tail (at least {need_tail:g} dB)')))

    W, H = 1600, 300
    im = Image.new('RGB', (W, H), (18, 18, 22)); dr = ImageDraw.Draw(im)
    X = lambda s: 40 + (W - 60) * s / T
    Y = lambda v: 20 + (H - 40) * (-v) / 80   # 0 .. -80 dBFS
    shade = [(24, 28, 40), (18, 18, 22)]
    edges = [0.0] + [p['cross'] for p in portals if p['cross'] is not None] + [T]
    for k, (a, b) in enumerate(zip(edges[:-1], edges[1:])):
        dr.rectangle([X(a), 20, X(b), H - 20], fill=shade[(k + 1) % 2])
        dr.text((X(a) + 4, 36), where((a + b) / 2)[0], fill=(150, 150, 150))
    for v in (-10, -20, -30, -40, -50, -60, -70):
        dr.line([(40, Y(v)), (W - 20, Y(v))], fill=(50, 50, 60)); dr.text((4, Y(v) - 6), str(v), fill=(150, 150, 150))
    for s in range(0, int(T) + 1, 5):
        dr.text((X(s), H - 16), f'{s}s', fill=(170, 170, 170))
    for p in portals:
        for lab, tm in (('ignite', p['ignite']), ('open', p['open']), ('cross', p['cross']), ('close', p['close']), ('shut', p['shut'])):
            if tm is None: continue
            dr.line([(X(tm), 20), (X(tm), H - 20)], fill=(110, 110, 200)); dr.text((X(tm) + 2, 22), lab, fill=(150, 150, 230))
    step = max(1, len(e) // (W * 2))
    dr.line([(X(i / sr), Y(e[i])) for i in range(0, len(e), step)], fill=(255, 150, 70), width=1)
    steps = [] if tl.get('move') == 'glide' else tl['steps']
    for st in steps:
        dr.line([(X(st['t']), H - 26), (X(st['t']), H - 20)], fill=(120, 220, 120))
    os.makedirs('tools/out', exist_ok=True)
    im.save('tools/out/bed_level.png')
    print('saved tools/out/bed_level.png')
    print('bed: PASS' if ok else 'bed: FAIL')
    sys.exit(0 if ok else 1)

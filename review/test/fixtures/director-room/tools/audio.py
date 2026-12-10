"""Phone-mic sound bed (footsteps + room sound; no voice).

The starter's settings are an EXAMPLE space: a large carpeted room. Retune three parts for each new space, from what
the capture shows (Stage 3; [surface], [reverb], [steps-pitchless]):
  1. the walking surfaces (SURF and the per-step choice in the footsteps loop; tools/floorsurf.py gives the floor
     color under each step, to tell carpet from wood or stone),
  2. the acoustic (HALL: the room's size and hardness; two spaces get two responses and a crossfade at the doorway),
  3. the room tone (what is running in the space: air handling, a distant street, nothing).

Synthesized (no samples), driven by the timeline (tools/out/timeline.json, scripts/export-timeline.mts):
- Footsteps from the gait model's heel strikes. In the example the whole walking surface is carpet over concrete.
  Soft soles on carpet are a muffled, short thud with almost no click, so the contact response is darker and shorter
  than on stone or wood. On stairs (a step whose tread height differs from the last one's) the landing is a touch
  firmer going down and lighter going up.
- One acoustic: in the example a large room under a high, hard ceiling, with a soft floor and soft furnishings: a
  moderate, diffuse tail from the ceiling, little early slap.
- Room tone: in the example the room is empty. Steady air handling and a low rumble.
  No crowd, no murmur, no distant steps.
- The record start and stop taps through the phone body.
- The end card: no steps; the room tone holds its level under the card ([dead-air]).
- The phone mic: 110 Hz high-pass, AGC, self-noise.
Output: public/ambience.wav, 48 kHz 16-bit stereo, exactly as long as the film (the walk's frames plus the end card,
src/brand.json endCardS), so it matches tools/vo.py VIDEO_LEN.
Standing feedback (earlier scans): steps must be pitchless and organic (no "water drop", no "sandpaper").
A film of several places joined by portals: this same command, but the sound is described in tools/audio_places.py
(one sound per place, the rings' own, an exchange at each crossing) and made by tools/placesound.py.
usage: python -I tools/audio.py [--stems [--dry]]
"""
import json, os, sys
import numpy as np
from scipy import signal
from scipy.io import wavfile

# A film of several places (src/scene.json "places") has a sound per place, a sound for each ring and an exchange at
# every crossing: tools/audio_places.py says what each place sounds like, and tools/placesound.py makes it. Everything
# below this is the sound of a film of one place.
if os.path.exists('src/scene.json') and json.load(open('src/scene.json', encoding='utf-8')).get('places'):
    _here = os.path.dirname(os.path.abspath(__file__))
    for _f in ('audio_places.py', 'placesound.py'):
        if not os.path.exists(os.path.join(_here, _f)):
            sys.exit(f"FAIL: this film has several places and tools/{_f} is missing: copy it from the skill's core/tools")
    sys.path.insert(0, _here)
    import audio_places  # noqa: F401  (it makes the sound as it loads, and exits 1 if one of its checks fails)
    sys.exit(0)

SR = 48000
rng = np.random.default_rng(20261116)
tl = json.load(open('tools/out/timeline.json'))
glide = tl.get('move') == 'glide'
brand = json.load(open('src/brand.json', encoding='utf-8'))
fps = tl['fps']
WALK_FRAMES = tl['frames']
FILM_FRAMES = WALK_FRAMES + int(round(brand['endCardS'] * fps))
N = int(round(FILM_FRAMES * SR / fps))   # exactly the film's length
N_WALK = int(round(WALK_FRAMES * SR / fps))
dur = N / SR
t = np.arange(N) / SR

def db(x): return 10 ** (x / 20)
def sos_bp(lo, hi, order=2): return signal.butter(order, [lo, hi], 'bandpass', fs=SR, output='sos')
def sos_lp(f, order=2): return signal.butter(order, f, 'lowpass', fs=SR, output='sos')
def sos_hp(f, order=2): return signal.butter(order, f, 'highpass', fs=SR, output='sos')
def filt(sos, x): return signal.sosfilt(sos, x)
def pink(n, r=rng):
    w = r.normal(size=n); X = np.fft.rfft(w); f = np.fft.rfftfreq(n, 1 / SR); X[1:] /= np.sqrt(f[1:]); X[0] = 0
    p = np.fft.irfft(X, n); return p / p.std()
def brown(n, r=rng):
    b = np.cumsum(r.normal(size=n)); b = filt(sos_hp(20), b); return b / b.std()
def smoothstep(a, b, x):
    k = np.clip((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k)
def place(buf, start, sig):
    i0 = int(round(start * SR))
    if i0 >= len(buf): return
    if i0 < 0: sig = sig[-i0:]; i0 = 0
    n = min(len(sig), len(buf) - i0); buf[i0:i0 + n] += sig[:n]

# ---------------------------------------------------------------- footsteps --
# Soft soles on carpet over concrete: the pile soaks up the heel's edge, so the step is the weight going into the floor
# (a low thud) with only a trace of brightness; no modes (no "water drop"), no scuff (no "sandpaper").
SCUFF_GAIN = 0.0
RUSTLE_GAIN = 0.05   # clothing rustle with the arm swing: -26 dB
SURF = {  # contact-response shape: (lo t60, mid t60, tick t60, mid gain, tick gain, top LP)
    # first pass (lo LP 500 Hz, mid 0.55, top 2.2 kHz) measured a 100 Hz centroid: inaudible on a phone or laptop speaker
    'carpet':       (0.030, 0.013, 0.004, 1.00, 0.12, 3200),
    'carpet_stair': (0.032, 0.015, 0.005, 1.20, 0.16, 3600),  # a firmer landing on a tread's nosing
}

def force_pulse(T, sharp=1.5):
    n = max(8, int(T * SR)); x = np.sin(np.pi * (np.arange(n) + 0.5) / n) ** sharp
    return x / x.sum()

def contact_ir(surf, r):
    lo60, mid60, tick60, gmid, gtick, top = SURF[surf]
    n = int(0.12 * SR); tt = np.arange(n) / SR
    lo = filt(sos_lp(700), r.normal(size=n)) * np.exp(-6.9 * tt / lo60)
    mid = filt(sos_bp(450, 1800), r.normal(size=n)) * np.exp(-6.9 * tt / mid60) * gmid
    tick = filt(sos_hp(2000), r.normal(size=n)) * np.exp(-6.9 * tt / tick60) * gtick
    h = (lo + mid + tick) * (1 - np.exp(-tt / 0.0012))
    h = filt(sos_lp(top), h)
    return h / np.sqrt((h ** 2).sum())

def footstep(surf, strength, pivot=False):
    n = int(0.40 * SR)
    T_heel = rng.uniform(0.009, 0.014)          # the pile spreads the heel's loading
    roll = rng.uniform(0.08, 0.12) + 0.05 * (1 - strength)
    exc = np.zeros(n)
    hp = force_pulse(T_heel); exc[:len(hp)] += hp
    # the heel's edge meeting the pile: a short, soft contact that carries the step's audible body (the long heel
    # pulse alone sits below ~120 Hz, under a phone speaker's range: the first pass measured a 100 Hz centroid)
    kp = force_pulse(rng.uniform(0.0025, 0.004), 1.0); exc[:len(kp)] += kp * rng.uniform(0.55, 0.8)
    fp = force_pulse(rng.uniform(0.008, 0.012), 1.2)
    i_toe = int(roll * SR); a_toe = rng.uniform(0.3, 0.5) * (0.6 if pivot else 1.0)
    exc[i_toe:i_toe + len(fp)] += fp * a_toe
    kf = force_pulse(rng.uniform(0.003, 0.005), 1.0); exc[i_toe:i_toe + len(kf)] += kf * a_toe * rng.uniform(0.3, 0.45)
    if pivot:
        exc[:max(len(hp), len(kp))] *= 0.45
    body = signal.fftconvolve(exc, contact_ir(surf, rng))[:n]
    body /= np.abs(body).max() + 1e-9
    return filt(sos_lp(5000), body) * strength * db(rng.normal(0, 1.2))

step_surf = []
dry = np.zeros((2, N))
send = np.zeros(N)
stems = {k: np.zeros(N) for k in ('body', 'rustle', 'tone')}
steps_only = np.zeros(N)
prev_y = None
n_stair = 0
steps = [] if glide else tl['steps']
for st in steps:
    y = st.get('y', 0.0)
    stair = prev_y is not None and abs(y - prev_y) > 0.06 and not st.get('pivot')
    s = 'carpet_stair' if stair else 'carpet'
    strength = max(0.35, st['strength'])
    if stair:
        n_stair += 1
        strength *= 1.12 if y < prev_y else 0.9      # down: a firmer landing; up: lighter
    if not st.get('pivot'):
        prev_y = y
    step_surf.append(s)
    sig = footstep(s, strength, bool(st.get('pivot'))) * db(-21)
    tmp = np.zeros(N); place(tmp, st['t'] + 0.004, sig)
    stems['body'] += tmp; steps_only += tmp
    p = 0.08 * st['foot']
    dry[0] += tmp * np.sqrt(0.5 * (1 - p)); dry[1] += tmp * np.sqrt(0.5 * (1 + p))
    send += tmp
    if rng.random() < 0.3:
        rn = int(rng.uniform(0.15, 0.3) * SR); rt = np.arange(rn) / SR
        rus = filt(sos_bp(1200, 7000), rng.normal(size=rn)) * np.sin(np.pi * rt / rt[-1]) ** 2 * db(-44)
        tmp = np.zeros(N); place(tmp, st['t'] + rng.uniform(0.1, 0.3), rus)
        stems['rustle'] += tmp
        tmp *= RUSTLE_GAIN
        dry += tmp * 0.7
        send += tmp * 0.3
if glide:
    print('glide film: no footsteps in the bed')
else:
    print(f'steps: {len(steps)} ({n_stair} on stairs), all carpet')

# record start/stop taps transmitted through the phone body
record_taps = [] if glide else [(tl['taps'][1], -20), (0.03, -34)]
for tap_t, lvl in record_taps:
    n = int(0.15 * SR); tt = np.arange(n) / SR
    thud = (np.sin(2 * np.pi * 140 * tt) * np.exp(-tt / 0.02) + 0.4 * filt(sos_bp(1500, 6000), rng.normal(size=n)) * np.exp(-tt / 0.004))
    tmp = np.zeros(N); place(tmp, tap_t, thud * db(lvl))
    dry += tmp * 0.7

# ----------------------------------------------------------------- the hall --
def ir(seed, rt_lo, rt_hi, length, early, burst_lp, hi_gain):
    """Diffuse room response; early reflections are short low-passed noise bursts, never single-sample spikes."""
    r = np.random.default_rng(seed); n = int(length * SR); tt = np.arange(n) / SR
    nz = r.normal(size=n)
    lo = filt(sos_lp(800), nz) * np.exp(-6.9 * tt / rt_lo)
    hi = filt(sos_hp(800), nz) * np.exp(-6.9 * tt / rt_hi) * hi_gain
    h = (lo + hi) * (1 - np.exp(-tt / 0.02))
    for d, a in early:
        bn = int(r.uniform(0.002, 0.004) * SR)
        burst = filt(sos_lp(burst_lp), r.normal(size=bn)) * np.hanning(bn)
        i = int(d * SR); h[i:i + bn] += burst * a
    return h / np.sqrt((h ** 2).sum())

# The example room: large, under a high, hard ceiling: the ceiling returns first (10-25 ms), the far walls late and
# weak; a soft floor and furnishings keep the tail moderate and dark. Set it from the real space's size.
HALL = dict(rt_lo=0.95, rt_hi=0.55, length=1.8, burst_lp=2400, hi_gain=0.5,
            early=[(0.011, 0.55), (0.017, 0.45), (0.026, 0.35), (0.041, 0.25), (0.066, 0.18)])
WET_DB = -13.0
L = dry[0].copy(); R = dry[1].copy()
hl_, hr_ = ir(41, **HALL), ir(42, **HALL)
L += signal.fftconvolve(send, hl_)[:N] * db(WET_DB)
R += signal.fftconvolve(send, hr_)[:N] * db(WET_DB)
steps_wet = steps_only + 0.5 * signal.fftconvolve(send, hl_)[:N] * db(WET_DB)

# --------------------------------------------------------------- room tone --
def air(lp, seed):
    r = np.random.default_rng(seed)
    a = filt(sos_hp(45), filt(sos_lp(lp), pink(N, r)))
    return a / a.std()
fluct = db(0.6 * filt(sos_lp(0.15), rng.normal(size=N)) / 0.02 * 0.02)
# the room tone holds its level under the end card: a 6 dB ease-down there, stacked with the voice ducking, dipped to
# -56..-59 dBFS in an earlier mix ([dead-air]: nothing below -55)
card = np.ones(N)
for side, sd in ((0, 51), (1, 52)):
    tone = air(950, sd) * db(-56) * fluct
    rum = filt(sos_lp(130), brown(N, np.random.default_rng(sd + 20))) * db(-60)
    if glide:
        tone += signal.fftconvolve(tone + rum, (hl_, hr_)[side])[:N] * db(WET_DB)
    (L if side == 0 else R)[:] += (tone + rum) * card
    stems['tone'] += (tone + rum) * card * 0.5

# --------------------------------------------------- phone mic processing --
mix = np.vstack([L, R])
mix = signal.sosfilt(sos_hp(110), mix, axis=1)
lvl_env = np.sqrt(np.maximum(signal.sosfilt(sos_lp(3), (mix ** 2).mean(0)), 0) + 1e-12)
lvl_db = 20 * np.log10(lvl_env)
gain_db = np.clip((-30.0 - lvl_db) * 0.35, -6, 4)
gsm = np.zeros_like(gain_db); g = gain_db[0]
a_att, a_rel = 1 - np.exp(-1 / (0.03 * SR)), 1 - np.exp(-1 / (0.6 * SR))
for i in range(0, N, 48):
    tgt = gain_db[i]; a = a_att if tgt < g else a_rel; g += (tgt - g) * (1 - (1 - a) ** 48); gsm[i:i + 48] = g
mix *= db(gsm)
mix += rng.normal(size=mix.shape) * db(-70)
scale = db(-12) / np.abs(mix).max()   # carpet steps are quiet: the loudest at -12 dBFS (mixvo sets the bed's loudness)
mix *= scale
assert mix.shape[1] == N
wavfile.write('public/ambience.wav', SR, (np.clip(mix, -1, 1).T * 32767).astype(np.int16))
rms = 20 * np.log10(np.sqrt((mix ** 2).mean()))
print(f'wrote public/ambience.wav  {N} samples = {dur:.4f} s ({FILM_FRAMES} frames: walk {WALK_FRAMES} + end card)  rms {rms:.1f} dBFS')

# ----------------------------------------------------------------------- QA --
w50 = int(0.05 * SR)
def st_db(x, w_=w50):
    e = np.sqrt(np.convolve(x ** 2, np.ones(w_) / w_, 'valid')); return 20 * np.log10(e + 1e-12)
fl = st_db(mix.mean(0))
print(f'noise floor (50 ms RMS, mono): min {fl.min():.1f} dBFS at {fl.argmin() / SR:.2f} s, '
      f'10th pct {np.percentile(fl, 10):.1f}; exact-zero samples: {(np.abs((mix.T * 32767).astype(np.int16)) == 0).all(1).sum()}')
for lab, (a, b) in [('walk', (0.5, N_WALK / SR - 0.5)), ('end card', (N_WALK / SR + 1.5, dur - 0.1))]:
    seg = fl[int(a * SR):int(b * SR)]
    if glide and not seg.size:
        continue
    print(f'  {lab:8s} {a:5.1f}-{b:5.1f} s: 50 ms RMS median {np.median(seg):.1f}, min {seg.min():.1f} dBFS')
if not glide:
    pk = [20 * np.log10(np.abs(mix[:, int(s['t'] * SR):int((s['t'] + 0.25) * SR)]).max() + 1e-12) for s in steps]
    print(f'step peaks: median {np.median(pk):.1f} dBFS, loudest {max(pk):.1f}, quietest {min(pk):.1f}')
if '--stems' in sys.argv:
    s = filt(sos_hp(110), steps_only if '--dry' in sys.argv else steps_wet); s *= db(-6) / (np.abs(s).max() + 1e-9)
    wavfile.write('tools/out/steps_only.wav', SR, (s * 32767).astype(np.int16))
    json.dump(step_surf, open('tools/out/step_surf.json', 'w'))
    x = filt(sos_hp(110), stems['tone']) * scale
    wavfile.write('tools/out/stem_tone.wav', SR, (np.clip(x * db(20), -1, 1) * 32767).astype(np.int16))
    print('wrote tools/out/steps_only.wav, stem_tone.wav (+20 dB for listening)')

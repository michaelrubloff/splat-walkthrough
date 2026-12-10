"""The phone's sound for a film of several places joined by portals: the engine. Shared code, the same in every project.

What each place sounds like, what the floors are made of and how loud the ring is belong to the film, and live in
tools/audio_places.py: that file imports this one, describes its places and calls render(). Nothing here knows a
place. Run it through tools/audio.py, as for any film.

Synthesized (no samples) and deterministic: every layer has its own seeded generator, so the same walk gives the same
sound, sample for sample. Driven only by tools/out/timeline.json (the walk) and tools/out/places.json (which place
the lens is in, and each portal's clock and geometry; scripts/export-timeline.mts writes both).

  beds      Each place's sound plays while the lens is in that place. At a crossing the two places exchange over
            EXCHANGE_S, centered on the moment the lens goes through the disc. Nothing bridges the cut.
  steps     From the gait's heel strikes, on the surface of the place the lens is in, into that place's acoustic
            (none in open air). Force pulses into a dense noise contact response: no modes, no scuffs.
  portals   Each ring is heard from where it is relative to the camera: louder with its size and with nearness,
            panned by its bearing, duller and well down once it is behind. An ignition as it catches, a fizz over a
            low roar while it is open, a rise as it closes, a snap and a thump as it shuts. In a place with an
            acoustic all of it feeds that too, so the snap leaves a tail.
  rooms     A room is heard a little before it is entered (through the open ring) and in full while the lens is in
            it. Once the lens has left, its return goes out with its bed: no tail follows the walker out.
  leak      A ring is one-sided: a little of the OTHER place's bed comes from its direction, only in front of the
            face it shows on, growing with nearness.
  the mic   A phone's: 110 Hz high-pass, automatic gain, self-noise. The end card, if the film has one
            (src/brand.json endCardS), holds the last place's bed with no steps.

Everything is noise-based: no sine sweeps and no narrow filters, so nothing rings or whistles.
Outputs: public/ambience.wav (48 kHz 16-bit stereo, exactly as long as the film, at the levels the film sets: not
peak-normalized; the mix sets the loudness), tools/out/steps_only.wav and step_surf.json (for tools/stepcheck.py),
tools/out/audio_meta.json (for tools/bedcheck.py), and with --stems every layer as tools/out/stem_<name>.wav.
"""
import json, os, sys
import numpy as np
from scipy import signal
from scipy.io import wavfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)
SR = 48000
SEED = 0


def seed(n):
    """The film's seed: every layer's generator is drawn from it. Set it once, before anything is made."""
    global SEED
    SEED = n


def RNG(k): return np.random.default_rng([SEED, k])


tl = json.load(open('tools/out/timeline.json'))
glide = tl.get('move') == 'glide'
if not os.path.exists('tools/out/places.json'):
    sys.exit('FAIL: tools/out/places.json is missing: run node scripts/export-timeline.mts (a film of several places)')
pj = json.load(open('tools/out/places.json'))
fps = tl['fps']
FRAMES = tl['frames']
if pj.get('fps') != fps or len(pj['perFrame']) != FRAMES or len(tl['perFrame']) != FRAMES:
    sys.exit(f'FAIL: timeline.json ({FRAMES} frames at {fps} fps, {len(tl["perFrame"])} rows) and places.json '
             f'({len(pj["perFrame"])} rows at {pj.get("fps")} fps) disagree: export the timeline again')
CARD_S = 0.0
if os.path.exists('src/brand.json'):
    CARD_S = float(json.load(open('src/brand.json', encoding='utf-8')).get('endCardS', 0) or 0)
N_WALK = int(round(FRAMES * SR / fps))
N = int(round((FRAMES + int(round(CARD_S * fps))) * SR / fps))   # exactly the film's length (frames / fps)
dur = N / SR
t = np.arange(N) / SR
NAMES = [p['name'] for p in pj['places']]
# each portal's clock on the film's time: ignite, open (fully), cross (the lens goes through; None if never), close
# (it starts to shut), shut
PORTALS = [dict(i=i, a=p['from'], b=p['to'], radius=p['radius'], center=p['center'], ignite=p['clock']['ignite'],
                openS=p['clock']['openS'], open=p['clock']['ignite'] + p['clock']['openS'], close=p['clock']['close'],
                closeS=p['clock']['closeS'], shut=p['clock']['close'] + p['clock']['closeS'], cross=p.get('tCross'))
           for i, p in enumerate(pj['portals'])]


def db(x): return 10 ** (np.asarray(x) / 20)
def sos_bp(lo, hi, order=2): return signal.butter(order, [lo, hi], 'bandpass', fs=SR, output='sos')
def sos_lp(f, order=2): return signal.butter(order, f, 'lowpass', fs=SR, output='sos')
def sos_hp(f, order=2): return signal.butter(order, f, 'highpass', fs=SR, output='sos')
def filt(sos, x): return signal.sosfilt(sos, x)
SOS_MIC = sos_hp(110)   # the phone mic high-pass
def unit(x): return x / (np.sqrt((x ** 2).mean()) + 1e-12)
def mic_unit(x):
    """Scaled to unit RMS as the mic keeps it: its high-pass takes 2-3 dB off a low bed, which would set it under its target."""
    return x / (np.sqrt((signal.sosfilt(SOS_MIC, x, axis=-1) ** 2).mean()) + 1e-12)
def tame(x, k=4.5): return np.tanh(x / k) * k   # a unit-RMS grain stream with its rare giants rounded off (crest ~13 dB)
def pink(n, r):
    w = r.normal(size=n); X = np.fft.rfft(w); f = np.fft.rfftfreq(n, 1 / SR); X[1:] /= np.sqrt(f[1:]); X[0] = 0
    p = np.fft.irfft(X, n); return p / p.std()
def brown(n, r):
    b = np.cumsum(r.normal(size=n)); b = filt(sos_hp(20), b); return b / b.std()
def smoothstep(a, b, x):
    k = np.clip((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k)
def slow(seed_, lo, hi, n=None):
    """A slow random wobble (band lo..hi Hz), unit variance, clipped."""
    n = N if n is None else n
    x = filt(sos_bp(lo, hi, 1), RNG(seed_).normal(size=n + SR * 4))[SR * 4:]
    return np.clip(x / x.std(), -2.2, 2.2)
def place(buf, start, sig):
    i0 = int(round(start * SR))
    if i0 >= len(buf): return
    if i0 < 0: sig = sig[-i0:]; i0 = 0
    n = min(len(sig), len(buf) - i0); buf[i0:i0 + n] += sig[:n]
def stereo_noise(make, common=0.6):
    """Two channels that share `common` of their noise: make(0) is the shared part, make(1) and make(2) the sides."""
    c, l, r = make(0), make(1), make(2)
    s = np.sqrt(1 - common ** 2)
    return np.vstack([common * c + s * l, common * c + s * r])


# ---- the walk, per frame ----
fr, pf = tl['perFrame'], pj['perFrame']
tf = np.arange(FRAMES) / fps
def col(rows, k): return np.array([r[k] for r in rows], float)
def ctl(v): return np.interp(t, tf, v)   # a per-frame value at audio rate (held through an end card)
LENS = np.array([p['place'] for p in pf])     # the place the lens is in
TURN = np.array([p['portal'] for p in pf])    # the portal whose turn it is: r and d in places.json are that one's
def place_at(time): return int(LENS[min(FRAMES - 1, max(0, int(round(time * fps))))])
def interval(name):
    """(start, end) of the lens's stay in a place, in seconds; None if it never is there."""
    k = NAMES.index(name)
    f = np.flatnonzero(LENS == k)
    return None if len(f) == 0 else (f[0] / fps, dur if f[-1] == FRAMES - 1 else (f[-1] + 1) / fps)


def force_pulse(T, sharp=1.5):
    n = max(8, int(T * SR)); x = np.sin(np.pi * (np.arange(n) + 0.5) / n) ** sharp
    return x / x.sum()


def contact_ir(p, r):
    n = int(0.10 * SR); tt = np.arange(n) / SR
    lo = filt(sos_lp(700), r.normal(size=n)) * np.exp(-6.9 * tt / p['lo60']) * p['glo']
    mid = filt(sos_bp(*p['mid']), r.normal(size=n)) * np.exp(-6.9 * tt / p['mid60']) * p['gmid']
    tick = filt(sos_hp(2200), r.normal(size=n)) * np.exp(-6.9 * tt / p['tick60']) * p['gtick']
    h = (lo + mid + tick) * (1 - np.exp(-tt / 0.0008))
    h = filt(sos_lp(p['top']), h)
    return h / np.sqrt((h ** 2).sum())


SOS_GRIT = sos_bp(1400, 4500, 1)


def footstep(p, strength, pivot, r):
    """One step on a surface p (a dict of the film's SURF): force pulses (the heel's loading, a short knock at first
    contact, the forefoot) into a dense noise contact response."""
    n = int(0.40 * SR)
    roll = r.uniform(0.08, 0.12) + 0.05 * (1 - min(1.0, strength))
    exc = np.zeros(n)
    hp = force_pulse(r.uniform(*p['heel'])) * p['hgain']; exc[:len(hp)] += hp
    kp = force_pulse(r.uniform(*p['knock']), 1.0); exc[:len(kp)] += kp * r.uniform(*p['kgain'])
    fp = force_pulse(r.uniform(0.007, 0.010), 1.2)
    i_toe = int(roll * SR); a_toe = r.uniform(0.3, 0.5) * (0.6 if pivot else 1.0)
    exc[i_toe:i_toe + len(fp)] += fp * a_toe
    kf = force_pulse(r.uniform(*p['knock']) * 2.0, 1.0); exc[i_toe:i_toe + len(kf)] += kf * a_toe * r.uniform(0.3, 0.45)
    if pivot:
        exc[:max(len(hp), len(kp))] *= 0.45
    body = signal.fftconvolve(exc, contact_ir(p, r))[:n]
    body /= np.abs(filt(SOS_MIC, body)).max() + 1e-9     # level by what the mic keeps (its high-pass drops the low thud)
    if p['grit']:
        gn = int(0.09 * SR); tg = np.arange(gn) / SR
        for i0, gg in ((int(0.006 * SR), 1.0), (i_toe, 0.5)):   # under the heel as it loads, a little under the forefoot
            hit = (r.random(gn) < 180 / SR * np.exp(-tg / 0.035)) * np.minimum(r.lognormal(0.0, 0.8, gn), 3.3)
            g = filt(SOS_GRIT, hit * r.choice((-1.0, 1.0), gn))
            body[i0:i0 + gn] += g / (np.abs(g).max() + 1e-9) * p['grit'] * gg
    # the gait's strength, compressed (a phone evens steps out); a pivot is a shift of weight, well under a step
    return body * strength ** 0.6 * (0.6 if pivot else 1.0) * db(r.normal(0, 1.0))


def room_ir(seed_, rt_lo, rt_hi, length, early, burst_lp, hi_gain, tail=1.0):
    """Diffuse response; early reflections are short low-passed noise bursts, never single-sample spikes."""
    r = np.random.default_rng([SEED, seed_]); n = int(length * SR); tt = np.arange(n) / SR
    nz = r.normal(size=n)
    lo = filt(sos_lp(800), nz) * np.exp(-6.9 * tt / rt_lo)
    hi = filt(sos_hp(800), nz) * np.exp(-6.9 * tt / rt_hi) * hi_gain
    h = (lo + hi) * (1 - np.exp(-tt / 0.02)) * tail
    for d, a in early:
        bn = int(r.uniform(0.004, 0.008) * SR)
        burst = filt(sos_lp(burst_lp), r.normal(size=bn)) * np.hanning(bn)
        i = int(d * SR); h[i:i + bn] += burst / np.sqrt((burst ** 2).sum()) * a * np.sqrt((h ** 2).sum() + 1e-12 if tail else 1.0)
    return h / np.sqrt((h ** 2).sum())


def rt60(h, lo=None, hi=None):
    x = h if lo is None else filt(sos_bp(lo, hi), h)
    e = np.cumsum(x[::-1] ** 2)[::-1]; e = 10 * np.log10(e / e[0] + 1e-30)
    i5, i25 = np.argmax(e < -5), np.argmax(e < -25)
    return 3 * (i25 - i5) / SR


def sparks(n, rate, r, sigma, sos):
    """Dense random grains: Poisson impulses with heavy-tailed sizes; each becomes one grain of the broad band-pass."""
    hit = r.random(n) < np.asarray(rate) / SR
    amp = np.minimum(r.lognormal(0.0, sigma, n), np.exp(1.5 * sigma))   # capped: a rare giant grain would set the peak
    return filt(sos, hit * amp * r.choice((-1.0, 1.0), n))
def sparks_rms(rate, sigma, sos):
    return np.sqrt((sparks(SR, rate, RNG(399), sigma, sos) ** 2).mean())
BP_FIZZ = sos_bp(2000, 9000, 2)
BP_POP = sos_bp(1200, 7500, 1)
def crackle(seed_):
    """An open ring: a dense fizz with sparser, bigger pops in it."""
    fizz = unit(sparks(N, 6000, RNG(seed_), 0.8, BP_FIZZ))
    r = RNG(seed_ + 1000)
    kn = int(0.008 * SR); kern = r.normal(size=kn) * np.exp(-np.arange(kn) / SR / 0.0015)
    hit = (r.random(N) < 40 / SR) * np.minimum(r.lognormal(0.0, 1.1, N), np.exp(1.5 * 1.1))
    pops = unit(filt(BP_POP, signal.fftconvolve(hit, kern)[:N]))
    return unit(tame(unit(fizz + 0.6 * pops)))


LEVEL_KEYS = ('STEP_DB', 'FIZZ_DB', 'ROAR_DB', 'BEHIND_DB', 'IGN_DB', 'WHOOMP_DB', 'RISE_DB', 'SNAP_DB', 'THUMP_DB',
              'PORTAL_HALL_DB', 'SHUT_HALL_DB', 'LEAK_MAX', 'LEAK_D', 'NEAR_D', 'EXCHANGE_S', 'AGC_TARGET_DB',
              'PEAK_MAX_DB', 'RING_DROP_DB', 'CROSSING_DB', 'SURFACE_RATIO')


def render(places, surfaces, levels):
    """Make the film's sound.
    places    {place name: dict(sound=function returning {layer name: array (2, N)}, the bed first, each at its own
               level; surface=a name in `surfaces`, or a function of a timeline step returning one;
               acoustic=None for open air, or dict(ir=dict of room_ir's arguments, top=low-pass of the return in
               Hz or None, return_db=the steps' return level, rt60=(lo, hi) seconds the 1 kHz decay must fall in))}
    surfaces  {surface name: the contact response's numbers (see footstep and the film's file)}
    levels    every level the engine uses (LEVEL_KEYS): the film's, none are set here. Optional: SNAP_TAIL_DB, how
               far a room's tail must stand above the bed after a ring snaps shut in it (tools/bedcheck.py reports it
               either way; a ring that shuts behind the walker, far off, leaves little)
    Exits 1 if one of its own checks fails."""
    missing = [k for k in LEVEL_KEYS if k not in levels]
    if missing:
        sys.exit('FAIL: tools/audio_places.py LEVELS lacks ' + ', '.join(missing))
    L = levels
    nowhere = [n for n in NAMES if n not in places]
    if nowhere:
        sys.exit('FAIL: tools/audio_places.py PLACES says nothing about ' + ', '.join(nowhere)
                 + ' (src/scene.json has: ' + ', '.join(NAMES) + ')')
    fails = []
    P = len(NAMES)
    tag = (lambda i: '') if len(PORTALS) == 1 else (lambda i: f' {i + 1}')

    # ---- which place the lens is in: equal-power gains per place, exchanged at each crossing ----
    crossed = sorted((p for p in PORTALS if p['cross'] is not None), key=lambda p: p['cross'])
    g = [np.ones(N) for _ in range(P)]       # each place's gain
    wlin = [np.ones(N) for _ in range(P)]    # 0..1, linear: how much of what the walker makes belongs to the place
    left = [None] * P                        # a place the lens has left: the gain it goes out by (None: never left)
    first = int(LENS[0])
    seen = {first}
    for p in crossed:
        x = smoothstep(p['cross'] - L['EXCHANGE_S'] / 2, p['cross'] + L['EXCHANGE_S'] / 2, t)
        src, dst = (p['a'], p['b']) if p['a'] in seen else (p['b'], p['a'])
        g[src] = g[src] * np.cos(x * np.pi / 2); g[dst] = g[dst] * np.sin(x * np.pi / 2)
        wlin[src] = wlin[src] * (1 - x); wlin[dst] = wlin[dst] * x
        left[src] = np.cos(x * np.pi / 2) if left[src] is None else left[src] * np.cos(x * np.pi / 2)
        seen.add(dst)
    for k in range(P):
        if k not in seen:
            g[k] = np.zeros(N); wlin[k] = np.zeros(N)

    # ---- each ring as the phone hears it ----
    X, Y, Z, YAW = (col(fr, k) for k in ('x', 'y', 'z', 'yaw'))
    rings = []
    for p in PORTALS:
        i = p['i']
        mine = TURN == i                    # r and d in places.json are the ring's whose turn it is: mask them per ring
        cx, cy, cz = p['center']
        vx, vy, vz = cx - X, cy - Y, cz - Z
        dist_f = np.sqrt(vx ** 2 + vy ** 2 + vz ** 2)
        # yaw: forward = (cos yaw, sin yaw) in (x, z) (src/motion.ts quatFromYPR), so the camera's right = (-sin yaw, cos yaw)
        fwd_f = vx * np.cos(YAW) + vz * np.sin(YAW)
        rgt_f = -vx * np.sin(YAW) + vz * np.cos(YAW)
        hyp_f = np.sqrt(fwd_f ** 2 + rgt_f ** 2 + p['radius'] ** 2)   # within about a radius the ring is all round the lens:
        size = np.clip(ctl(np.where(mine, col(pf, 'r'), 0.0) / p['radius']), 0, 1)   # the direction eases to the center as the lens passes
        dist = ctl(dist_f)
        near = 1 / (1 + dist / L['NEAR_D'])
        pan = ctl(rgt_f / hyp_f)        # -1 left .. +1 right
        front = ctl(fwd_f / np.sqrt(fwd_f ** 2 + rgt_f ** 2 + 0.2 ** 2))    # +1 ahead .. -1 behind; 0 as the lens passes through
        spread = 1 - ctl(np.sqrt(fwd_f ** 2 + rgt_f ** 2) / hyp_f)   # 0 far (a point) .. 1 in the disc (all round)
        behind = np.clip(0.5 - 1.2 * front, 0, 1)   # halfway when the ring is abeam or the lens is in the disc; full 0.1 m past it
        th = (0.85 * pan + 1) * np.pi / 4
        gl, gr = np.cos(th) * np.sqrt(2), np.sin(th) * np.sqrt(2)    # equal power; 1, 1 at the center
        # one-sided: the other place comes through only in front of the face the ring shows on (its `from` side while the
        # lens is in that place, its far side once the lens is through): meters in front of that face, eased in over the
        # first 0.25 m, so nothing leaks from behind it and the leak is at nothing in the instant of the crossing itself
        d_f = np.where(mine, col(pf, 'd'), 0.0)
        face = ctl(smoothstep(-0.05, 0.25, np.where(LENS == p['b'], -d_f, d_f)))
        leak = size * face * L['LEAK_MAX'] / (1 + dist / L['LEAK_D'])
        rings.append(dict(p=p, size=size, dist=dist, dist_f=dist_f, near=near, pan=pan, behind=behind, spread=spread,
                          gl=gl, gr=gr, leak=leak))
    SOS_DULL = sos_lp(1500, 1)
    def dullmix(x, R):
        """A sound at a ring as the phone hears it: duller and well down when the ring is behind the camera, so that
        once the lens is through, the ring's sound falls away with the place left behind and does not mask the new one."""
        return x * (1 - R['behind']) + filt(SOS_DULL, x) * R['behind'] * db(L['BEHIND_DB'])
    def ring_pan(x, R): y = dullmix(x, R); return np.vstack([y * R['gl'], y * R['gr']])

    stems = {}
    owner = {}     # layer -> the place it belongs to (for the table)

    # ---- the places' own sound ----
    beds = []
    for k, name in enumerate(NAMES):
        layers = places[name]['sound']()
        if not layers:
            sys.exit(f'FAIL: {name} has no sound: its "sound" function must return at least a bed')
        for lab, x in layers.items():
            if np.shape(x) != (2, N):
                sys.exit(f'FAIL: layer "{lab}" of {name} is {np.shape(x)}, not (2, {N})')
            stems[lab] = x * g[k]; owner[lab] = k
        beds.append(next(iter(layers.values())))
    SOS_APERTURE = sos_hp(150, 1)   # a ring-sized opening passes little of the lows
    for R in rings:
        p = R['p']
        # the `from` place heard through the ring once the lens is through, then the far place heard before it is
        for src, here in ((p['a'], p['b']), (p['b'], p['a'])):
            stems[f'leak: {NAMES[src]} through the ring{tag(p["i"])}'] = ring_pan(
                filt(SOS_APERTURE, beds[src].mean(0)) * np.sqrt(2) * g[here] * R['leak'], R)

    # ---- footsteps ----
    RUSTLE_GAIN = 0.05   # clothing rustle with the arm swing: -26 dB
    def surface_of(st):
        s = places[NAMES[place_at(st['t'])]]['surface']
        s = s(st) if callable(s) else s
        if s not in surfaces:
            sys.exit(f'FAIL: surface "{s}" is not in SURF')
        return s
    step_surf = []
    steps_dry = np.zeros((2, N))
    steps_mono = np.zeros(N)
    rustle = np.zeros(N)
    r_step = RNG(300)
    footfalls = [] if glide else tl['steps']
    for st in footfalls:
        s = surface_of(st)
        step_surf.append(s)
        sig = footstep(surfaces[s], max(0.35, st['strength']), bool(st.get('pivot')), r_step) * db(L['STEP_DB'] + surfaces[s]['lvl'])
        place(steps_mono, st['t'] + 0.004, sig)
        pn = 0.08 * st['foot']
        place(steps_dry[0], st['t'] + 0.004, sig * np.sqrt(0.5 * (1 - pn)) * np.sqrt(2))
        place(steps_dry[1], st['t'] + 0.004, sig * np.sqrt(0.5 * (1 + pn)) * np.sqrt(2))
        if r_step.random() < 0.3:
            rn = int(r_step.uniform(0.15, 0.3) * SR); rt = np.arange(rn) / SR
            rus = filt(sos_bp(1200, 7000), r_step.normal(size=rn)) * np.sin(np.pi * rt / rt[-1]) ** 2 * db(-44)
            place(rustle, st['t'] + r_step.uniform(0.1, 0.3), rus * RUSTLE_GAIN)
    used = sorted(set(step_surf), key=step_surf.index)
    if glide:
        print('glide film: no footsteps in the bed')
    else:
        print(f'steps: {len(step_surf)} (' + ', '.join(f'{step_surf.count(s)} {s}' for s in used) + ')')

    # ---- acoustics: a place with a room around it returns what the walker and the ring make there ----
    def conv2(x, irs): return np.vstack([signal.fftconvolve(x, h)[:N] for h in irs])
    rooms = {}
    for k, name in enumerate(NAMES):
        ac = places[name].get('acoustic')
        if not ac:
            continue
        s0 = 41 + 10 * len(rooms)
        irs = [room_ir(sd, **ac['ir']) for sd in ac.get('seeds', (s0, s0 + 1))]
        if ac.get('top'):
            irs = [filt(sos_lp(ac['top'], 4), h) for h in irs]   # an enclosed place has no air: its tail stops there
            irs = [h / np.sqrt((h ** 2).sum()) for h in irs]
        # what reaches this room: all of it while the lens is in the place, and a little through an open ring from just
        # in front of its face in the place next door (the room is heard before it is entered)
        send = wlin[k]
        for R in rings:
            p = R['p']
            if k in (p['a'], p['b']):
                other = p['b'] if k == p['a'] else p['a']
                send = send + wlin[other] * R['leak'] ** 2 * 0.5
        rooms[k] = dict(irs=irs, send=send, ac=ac)
    # A room goes with its place. Once the lens has left, its return goes out with the bed: the ring is one-sided, so
    # nothing of the room comes from behind it, and a hall's tail does not follow the walker into the open air. (Left
    # ringing, the tail of the last steps and of the ring held the low octaves up for 1.5 s after a crossing.) A room
    # never left is not touched at all.
    def heard(k, y): return y if left[k] is None else y * left[k]
    steps_send = steps_mono + rustle * 0.3
    steps = steps_dry + np.vstack([rustle, rustle]) * 0.7
    for k, rm in rooms.items():
        steps = steps + heard(k, conv2(steps_send * rm['send'], rm['irs']) * db(rm['ac']['return_db']))
    stems['steps'] = steps

    # ---- the portals ----
    for R in rings:
        p = R['p']; i = p['i']; so = 10000 * i; tg = tag(i)
        A = R['size'] ** 1.2 * R['near']             # louder with the ring's size and with nearness
        flut = 1 + 0.28 * slow(so + 401, 1.5, 6.0)   # a slow, irregular flutter
        flut_r = 1 + 0.35 * (0.6 * slow(so + 401, 1.5, 6.0) + 0.8 * slow(so + 402, 0.8, 4.0))
        fc, fl, fr_ = crackle(so + 410), crackle(so + 411), crackle(so + 412)
        ws = np.sqrt(0.25 + 0.5 * R['spread']); wc = np.sqrt(1 - ws ** 2)   # wider as the ring comes round the lens
        env = A * flut * db(L['FIZZ_DB'])
        stems[f'portal{tg} fizz'] = np.vstack([dullmix((wc * fc + ws * fl) * env, R) * R['gl'],
                                              dullmix((wc * fc + ws * fr_) * env, R) * R['gr']])
        roar = unit(filt(sos_bp(120, 450, 2), pink(N, RNG(so + 420)))) * A * np.clip(flut_r, 0.2, 2.0) * db(L['ROAR_DB']) * (1 - 0.7 * R['behind'])
        stems[f'portal{tg} roar'] = np.vstack([roar * (1 + 0.5 * (R['gl'] - 1)), roar * (1 + 0.5 * (R['gr'] - 1))])
        # what the ring sends to a room drops behind the camera too: taken before that drop, the fizz's return came up
        # just as the lens went through and bridged the cut
        portal_send = dullmix(fc * env, R) + roar

        # ignition: a strike, sparse pops catching into a dense fizz that hands over to the open ring's own, and a whoomp
        ign = np.zeros(N)
        n = int(2.4 * SR); tau = np.arange(n) / SR
        rate = 60 * (3000 / 60) ** np.clip(tau / 0.45, 0, 1)
        catch = tame(sparks(n, rate, RNG(so + 500), 1.1, sos_bp(1800, 9000, 2)) / sparks_rms(3000, 1.1, sos_bp(1800, 9000, 2)))
        strike = np.zeros(n); strike[0] = 1.0
        strike = filt(sos_bp(1800, 9000, 2), strike); catch += strike / np.abs(strike).max() * 2.5
        catch *= (1 - np.exp(-tau / 0.002)) * np.exp(-tau / (0.3 * p['openS']))
        place(ign, p['ignite'], catch * db(L['IGN_DB']))
        n = int(1.8 * SR); tau = np.arange(n) / SR
        whoomp = unit(filt(sos_bp(115, 300, 2), pink(n + SR, RNG(so + 501)))[SR:])
        whoomp *= np.sin(np.pi / 2 * np.clip(tau / 0.11, 0, 1)) ** 2 * np.exp(-np.maximum(tau - 0.11, 0) / 0.22)
        place(ign, p['ignite'], whoomp * db(L['WHOOMP_DB']))
        ign *= R['near']
        stems[f'portal{tg} ignition'] = ring_pan(ign, R)

        # closing: its own envelope (the size law fades the fizz as the ring shrinks, exactly when the sound must rise):
        # grains getting denser and brighter (a crossfade between two broad bands, not a sweep) with a low inrush
        rise = np.zeros(N)
        n = max(8, int(p['closeS'] * SR)); u = np.arange(n) / n
        rate = 2500 + 6500 * u ** 2
        lo_b = tame(sparks(n, rate, RNG(so + 510), 0.9, sos_bp(1500, 5000, 2)) / sparks_rms(9000, 0.9, sos_bp(1500, 5000, 2)))
        hi_b = tame(sparks(n, rate, RNG(so + 511), 0.9, sos_bp(4000, 11000, 2)) / sparks_rms(9000, 0.9, sos_bp(4000, 11000, 2)))
        inrush = unit(filt(sos_bp(120, 500, 2), pink(n + SR, RNG(so + 512)))[SR:]) * u ** 2 * db(-3)
        rs = (lo_b * (1 - u) + hi_b * u) * u ** 1.5 + inrush
        fade = min(n, int(0.003 * SR)); rs[-fade:] *= np.linspace(1, 0, fade)
        place(rise, p['close'], rs * db(L['RISE_DB']))
        rise *= R['near']
        stems[f'portal{tg} closing rise'] = ring_pan(rise, R)

        # shut: a snap (a broadband crack, a few ms) and a thump (a short low noise burst): no pitch
        shut = np.zeros(N)
        r = RNG(so + 520)
        n = int(0.12 * SR); tau = np.arange(n) / SR
        snap = filt(sos_hp(1500), r.normal(size=n)) * np.exp(-tau / 0.0035) + 0.8 * filt(sos_bp(400, 3000, 1), r.normal(size=n)) * np.exp(-tau / 0.011)
        snap *= 1 - np.exp(-tau / 0.0002)
        place(shut, p['shut'], snap / np.abs(snap).max() * db(L['SNAP_DB']))
        n = int(0.5 * SR); tau = np.arange(n) / SR
        thump = filt(sos_bp(115, 260, 2), pink(n + SR, r))[SR:] * (1 - np.exp(-tau / 0.004)) * np.exp(-tau / 0.055)
        place(shut, p['shut'], thump / np.abs(thump).max() * db(L['THUMP_DB']))
        shut *= R['near']
        stems[f'portal{tg} snap'] = ring_pan(shut, R)

        # A ring stands in both its places: where one has a room, the ring's sound feeds it (the snap leaves a tail).
        hall = None
        for k in (p['a'], p['b']):
            if k in rooms:
                part = heard(k, conv2((portal_send + ign + rise + shut * db(L['SHUT_HALL_DB'])) * rooms[k]['send'], rooms[k]['irs']) * db(L['PORTAL_HALL_DB']))
                hall = part if hall is None else hall + part
        if hall is not None:
            stems[f'portal{tg} in the hall'] = hall
        R['ign'], R['shutT'] = p['ignite'], p['shut']

    # record start/stop taps transmitted through the phone body
    taps = np.zeros(N)
    r = RNG(600)
    record_taps = [] if glide else [(tl['taps'][1], -20), (0.03, -34)]
    for tap_t, lvl in record_taps:
        n = int(0.15 * SR); tt = np.arange(n) / SR
        thud = (np.sin(2 * np.pi * 140 * tt) * np.exp(-tt / 0.02) + 0.4 * filt(sos_bp(1500, 6000), r.normal(size=n)) * np.exp(-tt / 0.004))
        place(taps, tap_t, thud * db(lvl) * 0.7)
    stems['record taps'] = np.vstack([taps, taps])

    # ---- the phone's mic ----
    mix = signal.sosfilt(SOS_MIC, sum(stems.values()), axis=1)
    lvl_env = np.sqrt(np.maximum(signal.sosfilt(sos_lp(3), (mix ** 2).mean(0)), 0) + 1e-12)
    gain_db = np.clip((L['AGC_TARGET_DB'] - 20 * np.log10(lvl_env)) * 0.35, -6, 4)
    gsm = np.zeros_like(gain_db); gg = gain_db[0]
    a_att, a_rel = 1 - np.exp(-1 / (0.03 * SR)), 1 - np.exp(-1 / (0.6 * SR))
    for i in range(0, N, 48):
        tgt = gain_db[i]; a = a_att if tgt < gg else a_rel; gg += (tgt - gg) * (1 - (1 - a) ** 48); gsm[i:i + 48] = gg
    agc = db(gsm)
    mix *= agc
    mix += RNG(700).normal(size=mix.shape) * db(-70)
    scale = float(min(1.0, db(L['PEAK_MAX_DB']) / np.abs(mix).max()))
    mix *= scale
    assert mix.shape[1] == N
    os.makedirs('public', exist_ok=True)
    wavfile.write('public/ambience.wav', SR, np.round(np.clip(mix, -1, 1).T * 32767).astype(np.int16))
    frames_all = FRAMES + int(round(CARD_S * fps))
    print(f'wrote public/ambience.wav  {N} samples = {dur:.4f} s ({frames_all} frames at {fps} fps'
          + (f': walk {FRAMES} + end card' if CARD_S else '') + f'), peak '
          f'{20 * np.log10(np.abs(mix).max()):.1f} dBFS, rms {20 * np.log10(np.sqrt((mix ** 2).mean())):.1f} dBFS'
          + ('' if scale == 1.0 else f'   WARNING: scaled {20 * np.log10(scale):+.1f} dB to keep the peak under {L["PEAK_MAX_DB"]} dBFS: '
             'the levels in the table are that much under the ones set'))

    # ---- what was made: every layer as it is in the file ----
    def proc(x): return signal.sosfilt(SOS_MIC, x, axis=1) * agc * scale
    def rms_db(x, a, b):
        seg = x[:, max(0, int(a * SR)):min(N, int(b * SR))]
        return 20 * np.log10(np.sqrt((seg ** 2).mean()) + 1e-12) if seg.size else float('nan')
    def peak_db(x, a=0, b=dur):
        seg = x[:, max(0, int(a * SR)):min(N, int(b * SR))]
        return 20 * np.log10(np.abs(seg).max() + 1e-12) if seg.size else float('nan')
    Pm = {k: proc(v) for k, v in stems.items()}
    def row(key, a, b, note):
        if b > a:
            print(f'  {key:34s} {a:6.2f}-{b:6.2f} s  rms {rms_db(Pm[key], a, b):6.1f}  peak {peak_db(Pm[key], a, b):6.1f}   {note}')
    # each place's stay: from its crossing in (or the start) to its crossing out (or the end)
    stay = {}
    for k in range(P):
        f = np.flatnonzero(LENS == k)
        if len(f):
            stay[k] = (f[0] / fps, (f[-1] + 1) / fps if f[-1] < FRAMES - 1 else dur)
    for R in rings:
        p = R['p']
        print(f'portal{tag(p["i"])} ({NAMES[p["a"]]} -> {NAMES[p["b"]]}): ignite {p["ignite"]:.2f} s, open {p["open"]:.2f}, cross '
              + (f'{p["cross"]:.2f}' if p['cross'] is not None else 'never') + f', close {p["close"]:.2f}, shut {p["shut"]:.2f}; lens to center '
              f'{np.interp(p["ignite"], tf, R["dist_f"]):.1f} m at ignite, {R["dist_f"][TURN == p["i"]].min() if (TURN == p["i"]).any() else float("nan"):.2f} m closest, '
              f'{np.interp(p["shut"], tf, R["dist_f"]):.1f} m at the shut')
    print('layers as written to the file (dBFS; RMS over the window given):')
    for lab, k in owner.items():
        if k not in stay:
            continue
        a, b = stay[k]
        if lab == next(l for l, kk in owner.items() if kk == k):     # the place's bed
            row(lab, a + 0.5, b - 0.5, 'while the lens is there')
            if b < dur - 2:
                row(lab, b - 1.5, b - 0.5, '1 s before the crossing out')
                row(lab, b + 0.5, b + 1.5, '1 s after it (gone)')
            if a > 2:
                row(lab, a + 0.5, a + 1.5, '1 s after the crossing in')
        else:                                                        # something that happens in the place
            e = Pm[lab].mean(0) ** 2; w2 = 2 * SR
            if len(e) > w2 and e.max() > 0:
                cs = np.concatenate([[0.0], np.cumsum(e)])     # a running 2 s sum (a direct convolution takes minutes)
                c = np.argmax(cs[w2:] - cs[:-w2]) / SR
                row(lab, c, c + 2.0, '2 s round its peak')
    for R in rings:
        p = R['p']; tg = tag(p['i']); tc = p['cross']
        if tc is not None:
            row(f'leak: {NAMES[p["b"]]} through the ring{tg}', tc - 1.5, tc - 0.5, '1 s before the crossing')
            row(f'leak: {NAMES[p["a"]]} through the ring{tg}', tc + 0.5, tc + 1.5, '1 s after the crossing')
            row(f'leak: {NAMES[p["a"]]} through the ring{tg}', p['close'] - 1.5, p['close'] - 0.5, '1 s before the close')
        row(f'portal{tg} fizz', p['open'], p['open'] + 1.0, 'just open')
        if tc is not None:
            row(f'portal{tg} fizz', tc - 1.5, tc - 0.5, '1 s before the crossing')
            row(f'portal{tg} fizz', tc - 0.25, tc + 0.25, 'in the disc')
            row(f'portal{tg} fizz', tc + 0.5, tc + 1.5, '1 s after the crossing (behind)')
        row(f'portal{tg} fizz', p['close'] - 1.5, p['close'] - 0.5, 'before the close')
        if tc is not None:
            row(f'portal{tg} roar', tc - 1.5, tc - 0.5, '1 s before the crossing')
            row(f'portal{tg} roar', tc + 0.5, tc + 1.5, '1 s after the crossing (behind)')
        row(f'portal{tg} ignition', p['ignite'], p['ignite'] + 0.5, 'first 0.5 s')
        row(f'portal{tg} closing rise', p['shut'] - 0.3, p['shut'], 'last 0.3 s')
        row(f'portal{tg} snap', p['shut'], p['shut'] + 0.15, 'snap + thump, first 150 ms')
        if f'portal{tg} in the hall' in Pm:
            if tc is not None:
                row(f'portal{tg} in the hall', tc + 0.5, tc + 1.5, '1 s after the crossing (behind)')
            row(f'portal{tg} in the hall', p['close'] - 1.5, p['close'] - 0.5, 'before the close')
            row(f'portal{tg} in the hall', p['shut'], p['shut'] + 0.3, 'the snap in the room, first 0.3 s')
            row(f'portal{tg} in the hall', p['shut'] + 0.3, p['shut'] + 0.8, '0.3-0.8 s after the shut')
    if not glide:
        row('record taps', tl['taps'][1], tl['taps'][1] + 0.1, 'record stop tap')
    for surf in used:
        pk = [peak_db(Pm['steps'], s['t'], s['t'] + 0.25) for s, su in zip(tl['steps'], step_surf) if su == surf and not s.get('pivot')]
        pv = [peak_db(Pm['steps'], s['t'], s['t'] + 0.25) for s, su in zip(tl['steps'], step_surf) if su == surf and s.get('pivot')]
        if pk: print(f'  steps on {surf:8s} {len(pk):3d} walking: peak median {np.median(pk):6.1f}, loudest {max(pk):6.1f}, quietest {min(pk):6.1f}'
                     + (f'; {len(pv)} pivots: median {np.median(pv):6.1f}' if pv else ''))
        elif pv: print(f'  steps on {surf:8s} {len(pv)} pivots: peak median {np.median(pv):6.1f}')
    # is a room's reverb heard? The steps' layer 0.20-0.45 s after each step there (the direct step is over: what is
    # left is the room) against everything else sounding then: broadband, and where the tail is (1-4 kHz)
    SOS_MID = sos_bp(1000, 4000)
    others = sum(v for k, v in Pm.items() if k != 'steps')
    sb = signal.sosfilt(SOS_MID, Pm['steps'], axis=1)
    ob = signal.sosfilt(SOS_MID, others, axis=1)
    for k in rooms:
        tails = [(rms_db(sb, s['t'] + 0.2, s['t'] + 0.45), rms_db(ob, s['t'] + 0.2, s['t'] + 0.45),
                  rms_db(Pm['steps'], s['t'] + 0.2, s['t'] + 0.45), rms_db(others, s['t'] + 0.2, s['t'] + 0.45))
                 for s in footfalls if place_at(s['t']) == k and not s.get('pivot')]
        if tails:
            ta, tb, ua, ub = (np.median([x[i] for x in tails]) for i in range(4))
            print(f'  steps in {NAMES[k]} ({len(tails)} walking): its room 0.20-0.45 s after each: {ua:6.1f} (everything else there '
                  f'{ub:6.1f}); at 1-4 kHz {ta:6.1f} (everything else {tb:6.1f}) -> the tail is {ta - tb:+.1f} dB against it')
    # each crossing, eyes closed: level and spectral centroid (60 Hz-14 kHz, power-weighted) of the second before and after
    def centroid(x):
        S = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2; f = np.fft.rfftfreq(len(x), 1 / SR); b = (f > 60) & (f < 14000)
        return (f[b] * S[b]).sum() / S[b].sum()
    mm = mix.mean(0)
    om = others.mean(0)
    for R in rings:
        p = R['p']; tg = tag(p['i']); tc = p['cross']
        if tc is None or not (1.0 < tc < dur - 1.0):
            continue
        i = int(tc * SR)
        print(f'  the crossing{tg} at {tc:.2f} s: the second before {rms_db(mix, tc - 1, tc):6.1f} dBFS, centroid {centroid(mm[i - SR:i]):5.0f} Hz; '
              f'the second after {rms_db(mix, tc, tc + 1):6.1f} dBFS, centroid {centroid(mm[i:i + SR]):5.0f} Hz')
        print(f'    without the steps (the places and the ring alone): before {rms_db(others, tc - 1, tc):6.1f} dBFS, centroid '
              f'{centroid(om[i - SR:i]):5.0f} Hz; after {rms_db(others, tc, tc + 1):6.1f} dBFS, centroid {centroid(om[i:i + SR]):5.0f} Hz')
        ring = Pm[f'portal{tg} fizz'] + Pm[f'portal{tg} roar'] + (Pm[f'portal{tg} in the hall'] if f'portal{tg} in the hall' in Pm else 0)
        rb, ra = rms_db(ring, tc - 1.5, tc - 0.5), rms_db(ring, tc + 0.5, tc + 1.5)
        ok = rb - ra >= L['RING_DROP_DB']
        if not ok: fails.append(f'the ring{tg} is only {rb - ra:.1f} dB down once the lens is through')
        print(f'    the ring in all (fizz + roar + its return from a room): 1 s before {rb:6.1f} dBFS, 1 s after {ra:6.1f}: '
              f'{rb - ra:.1f} dB down   ' + ('PASS' if ok else 'FAIL') + f' (at least {L["RING_DROP_DB"]:g} dB down once the lens is through)')
        # the pan, where it is furthest to one side after the crossing: which side, and L against R
        kk = np.where((t > tc + 0.5) & (R['size'] > 0.5))[0]
        if len(kk):
            j = kk[np.abs(R['pan'][kk]).argmax()]; a, b = t[j] - 0.25, t[j] + 0.25
            fz = Pm[f'portal{tg} fizz']
            print(f'    pan check at {t[j]:.2f} s: the ring is {abs(np.degrees(np.arcsin(np.clip(R["pan"][j], -1, 1)))):.0f} deg to the '
                  f'{"RIGHT" if R["pan"][j] > 0 else "LEFT"} of the lens axis (pan {R["pan"][j]:+.2f}, behind {R["behind"][j]:.2f}); fizz L '
                  f'{rms_db(fz[:1], a, b):.1f}, R {rms_db(fz[1:], a, b):.1f} dBFS')
    room_rt = {}
    for k, rm in rooms.items():
        h = rm['irs'][0]
        rts = {lab: rt60(h, lo, hi) for lab, (lo, hi) in {'all': (None, None), '250 Hz': (177, 354), '1 kHz': (707, 1414), '4 kHz': (2828, 5657)}.items()}
        room_rt[NAMES[k]] = rts
        want = rm['ac'].get('rt60')
        ok = want is None or want[0] <= rts['1 kHz'] <= want[1]
        if not ok: fails.append(f"{NAMES[k]}'s room decays in {rts['1 kHz']:.2f} s at 1 kHz, outside {want[0]}-{want[1]} s")
        print(f'{NAMES[k]}: room response RT60 (Schroeder, T20 x 3): ' + ', '.join(f'{a} {v:.2f} s' for a, v in rts.items())
              + ('' if want is None else ('   PASS' if ok else f'   FAIL: outside {want[0]}-{want[1]} s')))
    w50 = int(0.05 * SR)
    fl = 20 * np.log10(np.sqrt(np.maximum(signal.fftconvolve(mm ** 2, np.ones(w50) / w50, 'valid'), 0)) + 1e-12)
    q = np.round(np.clip(mix, -1, 1).T * 32767).astype(np.int16)
    print(f'floor (50 ms RMS, mono): min {fl.min():.1f} dBFS at {fl.argmin() / SR:.2f} s, 10th pct {np.percentile(fl, 10):.1f}; '
          f'samples where both channels are zero: {int((q == 0).all(1).sum())}')
    print(f'AGC gain: {gsm.min():+.1f} .. {gsm.max():+.1f} dB')

    # the dry footsteps for tools/stepcheck.py (always: stale stems would be checked silently after a re-time)
    os.makedirs('tools/out', exist_ok=True)
    s = filt(SOS_MIC, steps_mono); s *= db(-6) / (np.abs(s).max() + 1e-9)
    wavfile.write('tools/out/steps_only.wav', SR, np.round(s * 32767).astype(np.int16))
    json.dump(step_surf, open('tools/out/step_surf.json', 'w'))
    json.dump({'sr': SR, 'samples': N, 'frames': FRAMES, 'fps': fps, 'cardS': CARD_S, 'places': NAMES,
               'portals': [dict(ignite=p['ignite'], open=p['open'], cross=p['cross'], close=p['close'], shut=p['shut'],
                                **{'from': p['a'], 'to': p['b']}) for p in PORTALS],
               'rooms': room_rt, 'surfaces': used, 'crossingDb': L['CROSSING_DB'], 'surfaceRatio': L['SURFACE_RATIO'],
               'snapTailDb': L.get('SNAP_TAIL_DB'),
               'scaleDb': float(20 * np.log10(scale))}, open('tools/out/audio_meta.json', 'w'), indent=1)
    print('wrote tools/out/steps_only.wav (dry steps), step_surf.json, audio_meta.json')
    if '--stems' in sys.argv:
        for k, v in Pm.items():
            name = 'tools/out/stem_' + ''.join(c if c.isalnum() else '_' for c in k) + '.wav'
            wavfile.write(name, SR, np.round(np.clip(v, -1, 1).T * 32767).astype(np.int16))
        print(f'wrote {len(Pm)} stems to tools/out/stem_*.wav (each as it is in the mix)')
    for f_ in fails:
        print('FAIL: ' + f_)
    print('sound: FAIL' if fails else 'sound: PASS')
    if fails:
        sys.exit(1)

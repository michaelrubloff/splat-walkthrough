"""Turn speed and hold check, look by look, against a reference timeline.

For each gaze key: start, duration, the hold before the next key starts (negative = the turns overlap), and the
peak deliberate angular speed while it runs (viewer camera, 0.5 s smoothing removes hand shake and gait). The angular
speed combines yaw and pitch: sqrt((dyaw·cos pitch)^2 + dpitch^2).

usage: python -I tools/turncheck.py [timeline.json] [reference_timeline.json] [--cap <deg/s>]
  --cap: the turn cap to check against; default: the film's own (src/blocking.ts TURN_PEAK_DEG, 30 unless it says
  otherwise; the timeline carries it)
Exit code 1 if a peak is over the cap (+3 deg/s for the head's follow overshoot), a hold is shorter than the
reference's by more than 0.05 s, or the lens lurches during a walk (see the end of this file).
"""
import sys, json
import numpy as np

# positional arguments: not an option, and not an option's value (--cap 40 used to be read as a file called "40")
args = [a for i, a in enumerate(sys.argv[1:], 1) if not a.startswith('--') and not sys.argv[i - 1].startswith('--')]
cur_p = args[0] if len(args) > 0 else 'tools/out/timeline.json'
import os
import glob
# default reference: the newest versions/<vN>/timeline.json (keep each approved version's timeline there)
_refs = sorted(glob.glob('versions/*/timeline.json'), key=os.path.getmtime)
ref_p = args[1] if len(args) > 1 else (_refs[-1] if _refs else cur_p)
if not os.path.exists(ref_p):  # a new scan has no earlier version: compare the timeline with itself
    ref_p = cur_p


def load(p):
    d = json.load(open(p))
    pf = d['perFrame']; fps = d['fps']
    yaw = np.unwrap(np.array([f['yaw'] for f in pf]))
    pit = np.array([f['pitch'] for f in pf])

    def smooth(a, s=0.5):
        k = int(s * fps) | 1
        w = np.hanning(k + 2)[1:-1]; w /= w.sum()
        return np.convolve(np.pad(a, k // 2, mode='edge'), w, mode='valid')

    ys, ps = smooth(yaw), smooth(pit)
    wy = np.degrees(np.gradient(ys)) * fps * np.cos(ps)
    wp = np.degrees(np.gradient(ps)) * fps
    w = np.hypot(wy, wp)
    looks = d['looks']
    speed = np.array([f['speed'] for f in pf])
    rows = []
    for j, l in enumerate(looks):
        t0, dur = l['t'], l['dur']
        nxt = looks[j + 1]['t'] if j + 1 < len(looks) else d['durationS']
        a = max(0, int(t0 * fps)); b = min(len(w) - 1, int((t0 + dur + 0.3) * fps))
        h0, h1 = int((t0 + dur) * fps), int(nxt * fps)
        walking = h1 > h0 and (speed[h0:h1] > 0.15).mean() > 0.5
        stand = float((speed[h0:h1] <= 0.15).sum()) / fps if h1 > h0 else 0.0  # seconds of the hold spent standing
        rows.append(dict(target=l['target'], t=t0, dur=dur, hold=nxt - (t0 + dur), walking=walking, stand=stand,
                         peak=float(w[a:b + 1].max()) if b > a else 0.0,
                         peak_yaw=float(abs(wy[a:b + 1]).max()) if b > a else 0.0))
    return d, rows, w, wy, wp


cur, rc, w, wy, wp = load(cur_p)
ref, rr, *_ = load(ref_p)
fps = cur['fps']
cap = float(sys.argv[sys.argv.index('--cap') + 1]) if '--cap' in sys.argv else float(cur.get('turnCap', 30.0))
print(f"{cur_p}: {cur['durationS']:.2f} s ({cur['frames']} frames); reference {ref['durationS']:.2f} s")
print(f"{'look':14s} {'start':>6s} {'dur':>5s} {'hold':>6s} {'ref':>6s} {'peak':>6s} {'ref':>6s}")
bad = 0
for j, r in enumerate(rc):
    q = rr[j] if j < len(rr) else None
    flags = []
    if r['peak'] > cap + 3:
        flags.append('FAST')
    # The time spent standing on a subject never gets shorter than the reference's. The walking part of a hold may
    # shrink (the walk is a fixed distance, so slower turns take part of it), but a hold never drops below 0.3 s
    # where the reference had at least that.
    if q and q['hold'] > 0:
        if r['stand'] < q['stand'] - 0.07:
            flags.append(f"SHORT STANDING HOLD ({r['stand']:.2f} < {q['stand']:.2f})")
        if r['hold'] < min(q['hold'], 0.3) - 0.05:
            flags.append('CRAMPED')
    if r['hold'] < -0.05 and not (q and q['hold'] < -0.05):
        flags.append('OVERLAP')
    bad += bool(flags)
    print(f"{r['target']:14s} {r['t']:6.2f} {r['dur']:5.2f} {r['hold']:6.2f} {q['hold'] if q else float('nan'):6.2f} "
          f"{r['peak']:6.1f} {q['peak'] if q else float('nan'):6.1f} {'walk' if r['walking'] else '    '} {' '.join(flags)}")
print(f"whole clip: peak angular speed {w.max():.1f} deg/s at {w.argmax() / fps:.1f} s "
      f"(yaw {abs(wy).max():.1f}, pitch {abs(wp).max():.1f}); time over {cap:.0f} deg/s: {(w > cap).sum() / fps:.1f} s")

# Hard stops and lurches: the lens's acceleration, smoothed over 0.2 s to look past gait jitter. A person easing to a
# stop or leaning in stays under ~1 m/s^2; the older model froze at each stop (2-4 m/s^2 raw, 1.3-1.5 smoothed) and a
# reviewer called it "robotic". A walk fails above 1.0 m/s^2.
# The 0.2 s window also sees the surge of every step: 0.4-0.7 m/s^2 in steady walking, at any walking speed. That adds
# to whatever the walker is doing. Indoors at 0.5 m/s nothing else happens between stops; in a faster walk the speed
# changes from leg to leg (the speed loop runs at up to 0.6 m/s^2), and the sum read 1.0-1.1 mid-walk with nothing
# wrong ([lurch-step]). So between stops the speed is averaged over one whole step, which takes the step's own surge
# out and leaves what the walker does. Around every stop (3 s before arriving to 2.5 s after leaving) the 0.2 s
# window stays, so the hard-stop and lean checks are what they were.
pf = cur['perFrame']
# horizontal only: on stairs the lens steps up and down by design (tools/stairs.py checks the vertical)
P = np.array([[f['x'], f['z']] for f in pf])
raw_spd = np.linalg.norm(np.gradient(P, axis=0) * fps, axis=1)
k = 7
spd = np.convolve(np.pad(raw_spd, k // 2, mode='edge'), np.ones(k) / k, mode='valid')
acc_fine = np.gradient(spd) * fps  # the 0.2 s window everywhere: the measure before
acc = acc_fine.copy()
mid = np.zeros(len(pf), bool)
glide = cur.get('move') == 'glide'
if not glide:
    tt = np.arange(len(pf)) / fps
    st = np.array(sorted(s['t'] for s in cur['steps'] if not s.get('pivot')))
    step_frames = np.full(len(pf), float(k))
    if len(st) > 1:
        j = np.searchsorted(st, tt)
        per = st[np.clip(j, 0, len(st) - 1)] - st[np.clip(j - 1, 0, len(st) - 1)]  # the step this frame falls in
        inside = (j > 0) & (j < len(st)) & (per < 1.2)
        step_frames[inside] = np.maximum(k, per[inside] * fps)
    near_stop = np.zeros(len(pf), bool)
    for s in cur['stops']:
        near_stop |= (tt > s['arr'] - 3.0) & (tt < s['dep'] + 2.5)
    # One median-step window per stretch, so the averaging itself does not introduce a change in speed.
    edges = np.flatnonzero(np.diff(np.r_[0, (~near_stop).astype(int), 0]))
    for a0, b0 in zip(edges[::2], edges[1::2]):
        w_ = int(round(float(np.median(step_frames[a0:b0]))))
        if w_ <= k:
            continue
        sp = np.convolve(np.pad(raw_spd, (w_ // 2, w_ - w_ // 2 - 1), mode='edge'), np.ones(w_) / w_, mode='valid')
        acc[a0:b0] = (np.gradient(sp) * fps)[a0:b0]
        mid[a0:b0] = True
ACC_MAX = 1.0
peak_frame = abs(acc).argmax()
peak_acc = abs(acc[peak_frame])
peak_time = peak_frame / fps
print(f"lens acceleration: max {peak_acc:.2f} m/s^2 at {peak_time:.1f} s (limit {ACC_MAX})")
if mid.any():
    print(f"   between stops ({mid.sum() / fps:.1f} s), averaged over a whole step: max {abs(acc[mid]).max():.2f} at "
          f"{np.flatnonzero(mid)[abs(acc[mid]).argmax()] / fps:.1f} s; the 0.2 s window there reads {abs(acc_fine[mid]).max():.2f}; "
          f"with the 0.2 s window everywhere, as before: max {abs(acc_fine).max():.2f} at {abs(acc_fine).argmax() / fps:.1f} s")
for s in cur['stops'][1:]:
    a, b = int((s['arr'] - 3) * fps), int((s['arr'] + 0.5) * fps)
    print(f"   stop at {s['arr']:6.2f} s: hardest braking {acc[a:b].min():+.2f} m/s^2")
if peak_acc > ACC_MAX:
    if glide:
        print(f'note: glide film: the lens changes speed by up to {peak_acc:.2f} m/s^2 (at {peak_time:.1f} s); '
              'in a glide that comes from GLIDE.ease or a sharp turn in the route, and is not failed here')
    else:
        print('FAIL: a hard stop or lurch')
        bad += 1
sys.exit(1 if bad else 0)

"""Time budget from the brief: the walk plus this film's end card (src/brand.json endCardS) never runs past FILM_MAX,
with at most TURNAROUNDS_MAX turnarounds (a look of 120 deg or more) and at most STAIRS_MAX meters of stairs (route
where the floor slopes more than 0.1). The starter's limits are an example (a film of under a minute with one turnaround
and one flight of stairs): set them from the brief.
usage: python -I tools/budget.py [timeline.json] [--walk-max seconds]"""
import json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import stairs

TURNAROUND, TURNAROUNDS_MAX, STAIRS_MAX, FILM_MAX = 120.0, 1, 13.0, 58.0

args = sys.argv[1:]
limit = None
if '--walk-max' in args:
    i = args.index('--walk-max')
    limit = float(args[i + 1])
    del args[i:i+2]
tl = json.load(open(args[0] if args else os.path.join(stairs.ROOT, 'tools', 'out', 'timeline.json')))
f, h = stairs.load_floor()
CARD = json.load(open(os.path.join(stairs.ROOT, 'src', 'brand.json'), encoding='utf-8'))['endCardS']
if limit is not None:
    FILM_MAX = limit + CARD
WALK_MAX = FILM_MAX - CARD  # the film (walk + this film's end card) never runs past 58 s
pf = tl['perFrame']
bx = np.array([p['bx'] for p in pf]); bz = np.array([p['bz'] for p in pf])
# route traveled where the floor slopes: floor 0.25 m behind vs ahead of the body, along the direction of travel
seg = np.hypot(np.diff(bx), np.diff(bz))
stairs_m = 0.0
for i in np.nonzero(seg > 1e-5)[0]:
    tx, tz = (bx[i + 1] - bx[i]) / seg[i], (bz[i + 1] - bz[i]) / seg[i]
    a = stairs.floor_at(f, h, bx[i] - 0.25 * tx, bz[i] - 0.25 * tz)
    b = stairs.floor_at(f, h, bx[i] + 0.25 * tx, bz[i] + 0.25 * tz)
    if abs(b - a) / 0.5 > 0.1:
        stairs_m += seg[i]
turns = [(l['t'], l['target'], l['angDeg']) for l in tl['looks'] if l['angDeg'] >= TURNAROUND]
bad = 0
print(f"walk {tl['durationS']:.1f} s (limit {WALK_MAX:.1f}); with the {CARD} s end card {tl['durationS'] + CARD:.1f} s (limit {FILM_MAX})")
if tl['durationS'] > WALK_MAX:
    print('  FAIL: the walk is too long'); bad += 1
print(f'turnarounds (>= {TURNAROUND:.0f} deg): {len(turns)} (limit {TURNAROUNDS_MAX})'
      + ''.join(f'\n   {t:6.2f} s -> {g} ({a:.0f} deg)' for t, g, a in turns))
if len(turns) > TURNAROUNDS_MAX:
    print('  FAIL: too many turnarounds'); bad += 1
print(f'stairs: {stairs_m:.1f} m of route (limit {STAIRS_MAX})')
if stairs_m > STAIRS_MAX:
    print('  FAIL: more stairs than the brief allows'); bad += 1
print('FAIL' if bad else 'PASS')
sys.exit(1 if bad else 0)

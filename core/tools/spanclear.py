"""Where a string of lights may hang (node scripts/gfx-add.mts runs it for --kind festoon): whether each end is on something,
what the hanging cable and its bulbs meet between the ends, and the ground under the run. The cable is the curve
src/kinds/festoonPlan.ts draws: --sag meters under the straight line at the middle.
held: the opacity of the splats within 0.15 m of each end. A pin on a wall, a column or a beam has tens; under 5 the end
holds on nothing.
hits: the stretches where splats come within 0.06 m of the cable, or within 0.15 m of the middle of the glass --drop
meters under it, from 0.25 m past each end (the end's own structure is there). Distances are meters from the first end.
floor: the highest ground under the run, one sample every 0.5 m from 0.75 m past each end: the densest thin layer 0.3 to
8 m under the cable (vclear.py's rule, for any level of a place), where that layer is level (wallat.py's test: it reaches
40 % of the cells round the sample). Where no sample has one, a level layer at the height of the string itself counts, from
0.3 m under the cable to 0.15 m over the line between the ends: the string lies on a floor. unmeasured counts the samples with none.
usage: python -I tools/spanclear.py U,V,Y U,V,Y --sag <m> [--drop <m>] [--json] [--place <name|index>]
--json prints one line: {"held": [first, second], "hits": [{"what": "cable"|"bulbs", "from", "to"}], "floor": <m or null>,
"unmeasured": <samples>, "samples": <samples>, "sag": <m>}. Writes nothing."""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

HELD_R = 0.15  # m round an end
CLEAR = {'cable': 0.06, 'bulbs': 0.15}  # m from the middle of the cable, and of the glass
ENDS = 0.25  # m past each end where its own structure is not a hit
BIN = 0.1  # m along the run
MEETS = 1.0  # opacity in one bin: a lone faint floater is not a thing in the way
JOIN = 0.3  # m: hits closer than this are one stretch
FLOOR_EVERY, FLOOR_R = 0.5, 0.35
BELOW = (0.3, 8.0)  # m under the cable where the ground may be
ONTO = 0.15  # m over the line between the ends where the floor a string lies on may be
FOOT = 0.75  # m past each end where the ground is sampled from
CELL, FLOOR_COVER = 0.1, 0.4  # wallat.py's: a floor reaches this share of the cells within FLOOR_R

a = list(sys.argv[1:])


def opt(name, default):
    if name not in a:
        return default
    i = a.index(name)
    if i + 1 >= len(a):
        sys.exit(f'{name} needs a value')
    value = a[i + 1]
    del a[i:i + 2]
    return value


def numbers(text, count, what):
    try:
        values = [float(s) for s in text.split(',')]
    except ValueError:
        values = []
    if len(values) != count or not all(np.isfinite(values)):
        sys.exit(f'{what} needs {count} comma-separated numbers, got "{text}"')
    return values


as_json = '--json' in a
a = [s for s in a if s != '--json']
sag_arg, drop_arg = opt('--sag', None), opt('--drop', None)
if len(a) != 2 or sag_arg is None:
    sys.exit(__doc__)
sag = numbers(sag_arg, 1, '--sag')[0]
drop = None if drop_arg is None else numbers(drop_arg, 1, '--drop')[0]
first, second = (np.array(numbers(s, 3, 'an end U,V,Y')) for s in a)
level = float(np.hypot(*(second - first)[:2]))
if level < 0.5 or sag < 0:
    sys.exit('the two ends need 0.5 m between them on the plan, and --sag cannot be negative')
run = float(np.linalg.norm(second - first))
along = (second - first)[:2] / level

w = scene.world(min_op=0.3)  # vclear's splats
U, V = scene.to_uv(w['x'], w['z'])
S = (U - first[0]) * along[0] + (V - first[1]) * along[1]  # meters along the plan from the first end
D = (V - first[1]) * along[0] - (U - first[0]) * along[1]  # and beside it
near = (np.abs(D) < FLOOR_R) & (S > -FLOOR_R) & (S < level + FLOOR_R)
S, D, H, OP = S[near], D[near], w['h'][near], w['op'][near]


def opacity_near(point, s):
    return round(float(OP[(S - s) ** 2 + D ** 2 + (H - point[2]) ** 2 < HELD_R ** 2].sum()), 1)


def meets(what, under):
    """The stretches where splats come within CLEAR[what] of the curve `under` meters below the cable."""
    k = S / level
    slope = ((second[2] - first[2]) - 4 * sag * (1 - 2 * k)) / level
    off = (H - (first[2] + k * (second[2] - first[2]) - 4 * sag * k * (1 - k) - under)) / np.sqrt(1 + slope ** 2)
    m = (S > ENDS) & (S < level - ENDS) & (off ** 2 + D ** 2 < CLEAR[what] ** 2)
    edges = np.arange(0.0, level + BIN, BIN)
    full = np.flatnonzero(np.histogram(S[m], bins=edges, weights=OP[m])[0] >= MEETS)
    out = []
    for i in full:
        if out and edges[i] - out[-1][1] <= JOIN:
            out[-1][1] = edges[i + 1]
        else:
            out.append([edges[i], edges[i + 1]])
    return [{'what': what, 'from': round(float(p) * run / level, 2), 'to': round(float(q) * run / level, 2)} for p, q in out]


def ground(s, lying=False):
    """The ground at a point of the run: the densest thin layer under the cable (at its own height when the string is
    `lying` on it); None where that is no level floor."""
    k = s / level
    line = first[2] + k * (second[2] - first[2])
    y = line - 4 * sag * k * (1 - k)
    lo, hi = (y - BELOW[0], line + ONTO) if lying else (y - BELOW[1], y - BELOW[0])
    m = (np.hypot(S - s, D) < FLOOR_R) & (H > lo) & (H < hi)
    if m.sum() < 50:
        return None
    h, op = H[m], OP[m]
    bins = np.arange(np.floor(lo * 20) / 20, hi + 0.05, 0.05)
    hist, _ = np.histogram(h, bins=bins, weights=op)
    if hist.max() <= 3.0:
        return None
    k = np.abs(h - (bins[np.argmax(hist)] + 0.025)) < 0.1
    cells = np.unique(np.stack([np.rint((S[m][k] - s) / CELL), np.rint(D[m][k] / CELL)], 1), axis=0)
    span = np.arange(-4, 5)
    if len(cells) < FLOOR_COVER * (np.hypot(*np.meshgrid(span, span)) * CELL < FLOOR_R).sum():
        return None
    return float(np.average(h[k], weights=op[k]))


# Not at the ends: a column's foot or a plinth there looks like a floor (0.94 m at a Chambers Street column), and nobody
# walks through what the string is fixed to.
free = level - 2 * FOOT
at = np.array([level / 2]) if free < FLOOR_EVERY else np.linspace(FOOT, level - FOOT, int(np.ceil(free / FLOOR_EVERY)) + 1)
floors = [ground(s) for s in at]
if not any(g is not None for g in floors):  # nothing under it: it may lie on the floor
    floors = [ground(s, lying=True) for s in at]
found = [g for g in floors if g is not None]
out = {'held': [opacity_near(first, 0.0), opacity_near(second, level)],
       'hits': meets('cable', 0.0) + ([] if drop is None else meets('bulbs', drop)),
       'floor': round(max(found), 3) if found else None, 'unmeasured': len(floors) - len(found), 'samples': len(floors), 'sag': sag}
if as_json:
    print(json.dumps(out))
else:
    print(f'run {run:.2f} m, sag {sag:.2f} m; the ends hold on {out["held"][0]} and {out["held"][1]} (under 5 is nothing); '
          + ('ground not captured under it' if not found else f'highest ground {out["floor"]:+.3f} m ({len(found)} of {len(floors)} samples)'))
    for hit in out['hits']:
        print(f'   {hit["what"]} meet something {hit["from"]:.2f} to {hit["to"]:.2f} m from the first end')
    if not out['hits']:
        print('   clear between the ends')

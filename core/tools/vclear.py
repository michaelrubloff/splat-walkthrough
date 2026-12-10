"""Heights at points of the room frame, for graphics that stand in the scan (src/gfxItems.ts): the ground there (the
densest thin layer below 1 m) and the underside of whatever is overhead (the first height above --above where opaque
splats become dense), from the splats within a radius. Use the ground for an item's `ground`, `base` or `post.floor`
and the underside for a dimension's `top` or a sign's `hangTo`. Measure two or three points on the same structure:
they should agree to a few centimeters before a number goes on screen ([gfx-facts]).
Each point's "opacity by height" line, for people, stops at 400 characters ("..."); --profile adds the whole of it
as JSON on the next line, "   profile: [[height, opacity], ...]" (each 0.05 m bin from 2 m up by its lower edge),
which scripts/gfx-add.mts reads to find what a sign or a board hangs from.
usage: python -I tools/vclear.py <u> <v> [<u> <v> ...] [--r 0.35] [--above 2.5] [--profile] [--place <name|index>]"""
import sys, os, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

a = list(sys.argv[1:])


def opt(name, default):
    if name in a:
        i = a.index(name)
        v = float(a[i + 1])
        del a[i:i + 2]
        return v
    return default


r, above = opt('--r', 0.35), opt('--above', 2.5)
whole = '--profile' in a
if whole:
    a.remove('--profile')
if not a or len(a) % 2:
    sys.exit(__doc__)
pts = [(float(a[i]), float(a[i + 1])) for i in range(0, len(a), 2)]
w = scene.world(min_op=0.3)
U, V = scene.to_uv(w['x'], w['z'])
bins = np.arange(-1.0, 30.0, 0.05)
lo_edge = bins[:-1]
for u, v in pts:
    m = np.hypot(U - u, V - v) < r
    h, op = w['h'][m], w['op'][m]
    if m.sum() < 50:
        print(f'UV ({u:.2f}, {v:.2f}) r {r}: only {int(m.sum())} splats here; is the point inside the scan?')
        continue
    hist, _ = np.histogram(h, bins=bins, weights=op)
    low = lo_edge < 1.0
    g = lo_edge[low][np.argmax(hist[low])] + 0.025
    k = np.abs(h - g) < 0.1
    ground = float(np.average(h[k], weights=op[k])) if k.sum() else float('nan')  # opacity-weighted, within 10 cm of the layer
    hi = lo_edge > above
    up = np.where(hi & (hist > max(3.0, 0.15 * hist[hi].max())))[0] if hist[hi].max() > 0 else []
    if len(up):
        under = float(lo_edge[up[0]])
        gap = hist[(lo_edge > ground + 0.4) & (lo_edge < under - 0.2)].sum()
        print(f'UV ({u:.2f}, {v:.2f}) r {r}: {int(m.sum())} splats; ground {ground:+.3f} m; underside overhead {under:.2f} m; '
              f'clear {under - ground:.2f} m; opacity in the gap {gap:.1f} (near 0 = nothing hangs between)')
    else:
        print(f'UV ({u:.2f}, {v:.2f}) r {r}: {int(m.sum())} splats; ground {ground:+.3f} m; nothing dense overhead above {above} m')
    prof = ' '.join(f'{lo_edge[i]:.1f}:{hist[i]:.0f}' for i in range(len(hist)) if hist[i] > 2 and lo_edge[i] > 2.0)
    print('   opacity by height above 2 m:', prof if len(prof) <= 400 else prof[:400] + ' ...')
    if whole:  # every bin from 2 m up, for a program: nothing is cut
        pairs = [[round(float(lo_edge[i]), 2), round(float(hist[i]), 1)] for i in range(len(hist))
                 if hist[i] > 0 and lo_edge[i] > 2.0 - 1e-6]  # not `bins`: the next point's histogram needs the edges
        print('   profile:', json.dumps(pairs))

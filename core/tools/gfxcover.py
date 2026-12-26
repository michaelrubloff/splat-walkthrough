"""What in the scan passes in front of each graphic that stands in it (src/gfxItems.ts), through the film.

For moments a quarter of a second apart, sight lines run from the lens to nine points of each item's face (its
corners, edge midpoints and center: tools/out/gfx_projection.json, written by `node scripts/export-gfx.mts`). The
opaque splats are counted into cells --cell meters wide; a point counts as covered when the cells its line crosses,
from half a meter past the lens to half a meter short of the item, hold more than --min opacity in all.
Being covered is not a fault: a column that passes in front is what makes a graphic sit in the place. Text that is
covered while it is meant to be read is one, and so is an item that is never clear ([gfx-depth]). This is a coarse
test: look at stills at the moments it names.
Routes and paint lie on the ground. Sight lines graze the ground and cannot distinguish it from an obstruction.
Check their coverage in stills. A ticker is tested at the same nine points of its
whole band, in view or not, so its figures are rougher still. For a string follow the sagging cable.
usage: python -I tools/gfxcover.py [--cell 0.12] [--min 3.0] [--json <path>] [--projection <path>]"""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

a = sys.argv[1:]
cell = float(a[a.index('--cell') + 1]) if '--cell' in a else 0.12
least = float(a[a.index('--min') + 1]) if '--min' in a else 3.0
json_path = None
if '--json' in a:
    i = a.index('--json') + 1
    if i == len(a) or a[i].startswith('--'):
        sys.exit('--json needs an output path')
    json_path = a[i]
src = os.path.join(scene.ROOT, 'tools', 'out', 'gfx_projection.json')
if '--projection' in a:  # one piece before it is written (scripts/gfx-add.mts: where it is read from)
    i = a.index('--projection') + 1
    if i == len(a) or a[i].startswith('--'):
        sys.exit('--projection needs a path')
    src = a[i]
if not os.path.exists(src):
    sys.exit('run `node scripts/export-gfx.mts` first: it writes tools/out/gfx_projection.json')
if len(scene.DEFS) > 1:
    sys.exit('graphics inside the scan are for a film of one capture: this film has several places')
P = json.load(open(src))
fps, cams = P['fps'], np.array(P['cam'])
allpts = np.concatenate([cams] + [np.array(face['corners'] + [face['center']])
    for it in P['items'] for face in [it, *it.get('coverageFaces', {}).values()]])
lo, hi = allpts.min(0) - 1.0, allpts.max(0) + 1.0
w = scene.world(min_op=0.4)
X = np.stack([w['x'], w['h'], w['z']], 1)  # one capture: the film's world, y = height above the floor
m = np.all((X >= lo) & (X <= hi), 1)
dims = np.ceil((hi - lo) / cell).astype(int) + 1
if dims.prod() > 3e8:
    sys.exit(f'the items and the walk span {dims * cell} m: too large for {cell} m cells; pass a larger --cell')
ijk = ((X[m] - lo) / cell).astype(int)
grid = np.bincount(np.ravel_multi_index(ijk.T, dims), weights=w['op'][m], minlength=int(dims.prod()))


def covered(cam, pt):
    """Opacity in the cells the sight line crosses, between the lens and the point."""
    d = pt - cam
    L = float(np.linalg.norm(d))
    if L < 1.2:
        return 0.0
    t = np.arange(0.5, L - 0.5, cell / 2)
    q = ((cam + np.outer(t, d / L) - lo) / cell).astype(int)
    return float(grid[np.unique(np.ravel_multi_index(q.T, dims))].sum())


step = max(1, int(round(fps / 4)))
def face_points(face):
    if 'coveragePoints' in face:
        return np.array(face['coveragePoints'])
    c = [np.array(p) for p in face['corners']]
    return c + [np.array(face['center']), (c[0] + c[1]) / 2, (c[2] + c[3]) / 2, (c[0] + c[2]) / 2, (c[1] + c[3]) / 2]


report_items = []
for it in P['items']:
    ground = it['kind'] in ('route', 'paint')
    rows = []
    if json_path is not None:
        report_items.append(dict(name=it['name'], kind=it['kind'], ground=ground, rows=rows))
    if ground:
        print()
        print(f'{it["kind"]} "{it["name"]}": not tested (it lies on the ground); look at stills along it')
        continue
    fractions = {}

    def fraction_at(f):
        if f not in fractions:
            pts = face_points(it.get('coverageFaces', {}).get(str(f), it))
            fractions[f] = float(np.mean([covered(cams[f], p) > least for p in pts]))
        return fractions[f]

    for f in range(it['done'], it['f1'], step):
        if it['inFrame'][f]:
            rows.append((f / fps, fraction_at(f)))
    if json_path is not None and 'sharpRuns' in it:
        # Probe the settled face even outside its saved times. Start a new coverage grid at each candidate
        # settle frame, just as a rerun with that t0 will. A wake can shift the grid, so test every frame there.
        clear_runs = []
        for first, end in it['sharpRuns']:
            start = None
            f = first
            while f < end:
                if fraction_at(f) == 0:
                    if start is None:
                        start = f
                    f += 1 if it.get('hasWake') else step
                else:
                    if start is not None:
                        clear_runs.append([start, f])
                    start = None
                    f += 1
            if start is not None:
                clear_runs.append([start, end])
        report_items[-1]['sharpClearRuns'] = clear_runs
    print(f'\n{it["kind"]} "{it["name"]}":')
    if not rows:
        print('  never finished and in frame (see scripts/export-gfx.mts)')
        continue
    clear = [t for t, s in rows if s == 0]
    advice = '   <-- never clear: move it or the walk'
    if it['kind'] in ('festoon', 'lantern'):
        advice = '   <-- always hidden' if all(s == 1 for _, s in rows) else '   <-- partly covered: check the stills'
    some = [(t, s) for t, s in rows if s > 0]
    print(f'  finished and in frame at {len(rows)} sampled moments; nothing in front at {len(clear)} of them'
          + (f' (first {clear[0]:.2f} s, last {clear[-1]:.2f} s)' if clear else advice))
    if some:
        worst = max(some, key=lambda x: x[1])
        print(f'  something in the scan is in front from {some[0][0]:.2f} to {some[-1][0]:.2f} s; at most '
              f'{worst[1] * 100:.0f}% of its test points covered (at {worst[0]:.2f} s). Look at stills there.')

if json_path is not None:
    with open(json_path, 'w', encoding='utf-8') as output:
        json.dump(dict(fps=fps, step=step, items=report_items), output)

    if '--projection' not in a and any('contact' in it for it in P['items']):
        import tempfile

        def write_placement(data):
            folder = os.path.dirname(src)
            tmp = tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=folder, delete=False)
            try:
                with tmp:
                    json.dump(data, tmp, allow_nan=False)
                os.replace(tmp.name, os.path.join(folder, 'gfx_placement.json'))
            finally:
                if os.path.exists(tmp.name):
                    os.unlink(tmp.name)

        try:
            import gfxplace
            rows = gfxplace.measure(P['items'], w)
            data = dict(items=rows)
            if len(rows) == 1 and 'error' in rows[0]:
                data['error'] = rows[0]['error']  # retain the single-piece error key
            write_placement(data)
        except Exception as error:
            try:
                write_placement(dict(error=str(error)))
            except OSError:
                pass  # An unwritable placement file must not change coverage or its exit code.

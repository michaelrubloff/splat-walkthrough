"""Add a place (another capture) to the film, or give a place a sky file.

A film can join several captures with portals and walk through them in one take (src/places.ts; the skill's
SKILL.md, "Films of more than one place"). This links the capture into public/ and adds its entry to src/scene.json;
nothing is copied and the capture is never written to ([ply-copy]).

usage: python -I tools/addplace.py <name> <capture.ply> [--sky <sky.ply>]    a new place
       python -I tools/addplace.py --sky <sky.ply> [--place <name|index>]   a sky for an existing place (default: the first)
  name   letters, digits, - and _: the place's name in scene.json and its file in public/ (<name>.ply)
  --sky  an environment capture that goes with the place (a sky dome); drawn with it, same transform. The camera's
         far plane ("far" in scene.json) is raised to reach it.

Then survey the new place like any capture, with --place <name> on the tools: plystats, floorfit (its "scale",
"rot" and "floor"), walls (its "room"), mkviews and the Survey render, floormap or floorplane, plan. Last, write the
portal that leads to it into scene.json "portals" and its clock into src/blocking.ts PORTAL_KEYS.
"""
import json, os, re, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

argv = sys.argv[1:]
sky = argv[argv.index('--sky') + 1] if '--sky' in argv else None
pos = [a for k, a in enumerate(argv) if not a.startswith('--') and not (k > 0 and argv[k - 1].startswith('--'))]
if not (len(pos) == 2 or (len(pos) == 0 and sky)):
    sys.exit(__doc__)
PUBLIC = os.path.join(scene.ROOT, 'public')
SCENE = os.path.join(scene.ROOT, 'src', 'scene.json')
cfg = json.load(open(SCENE))


def link(src, name):
    src = os.path.abspath(src)
    if not os.path.isfile(src):
        sys.exit(f'{src}: no such file')
    dst = os.path.join(PUBLIC, name)
    if os.path.exists(dst):
        if os.path.samefile(src, dst):
            return name
        sys.exit(f'public/{name} already exists and is another file')
    try:
        os.link(src, dst)
    except OSError as e:
        sys.exit(f"couldn't hard-link {src} into public/ (another drive?): {e}")
    return name


def reach(path):
    """How far from its origin a sky capture's splats lie, meters: the 99.9th percentile, and how near the dome
    comes (the 0.1th)."""
    off, props, n = scene.read_ply_header(path)
    d = np.memmap(path, dtype=np.float32, mode='r', offset=off, shape=(n, len(props)))
    P = {p: i for i, p in enumerate(props)}
    r = np.linalg.norm(np.stack([np.array(d[:, P[k]]) for k in 'xyz'], 1), axis=1)
    return float(np.percentile(r, 99.9)), float(np.percentile(r, 0.1))


if pos:
    name, ply = pos
    if not re.fullmatch(r'[A-Za-z0-9_-]+', name):
        sys.exit('the name may only use letters, digits, - and _')
    if name in scene.NAMES or name == 'scene':
        sys.exit(f'the film already has a place called "{name}"')
    entry = {
        'name': name,
        'file': link(ply, f'{name}.ply'),
        'ply': os.path.abspath(ply).replace('\\', '/'),
        'scale': 1.0, 'flipX': False, 'rot': [0, 0, 0], 'floor': 0,
        'room': {'C': [0, 0], 'A': [1, 0], 'N': [0, 1], 'note': 'TODO: say what C is, and where A and N point'},
    }
    cfg.setdefault('places', []).append(entry)
    cfg.setdefault('portals', [])
    target, k = entry, len(cfg['places'])
    sky_name = f'{name}_sky.ply'
else:
    k = scene.PLACE
    target = cfg if k == 0 else cfg['places'][k - 1]
    sky_name = 'scene_sky.ply' if k == 0 else f'{scene.NAMES[k]}_sky.ply'
if sky:
    target['sky'] = link(sky, sky_name)
    far, near = reach(os.path.abspath(sky))
    # What an effect puts in the sky (a night's stars) must be nearer than this, or the dome hides it. Kept in the
    # capture's own units: the survey sets the place's scale later, and scripts/fxcheck.mts applies it.
    target['skyNear'] = round(near, 1)
    print(f'the sky begins {near:.0f} capture units out ("skyNear")')
    far *= float(target.get('scale', 1.0))
    need = float(np.ceil(far * 2.5 / 1000) * 1000)
    if cfg.get('far', 200) < need:
        cfg['far'] = need
        print(f'the sky reaches {far:.0f} m: "far" set to {need:.0f}')
# short lists of numbers (rot, C, A, N, at, face) stay on one line
text = re.sub(r'\[\s*((?:-?[\d.eE+-]+,\s*)*-?[\d.eE+-]+)\s*\]', lambda m: '[' + re.sub(r'\s+', ' ', m.group(1)) + ']',
              json.dumps(cfg, indent=2))
open(SCENE, 'w', encoding='utf-8', newline='\n').write(text + '\n')
if pos:
    print(f'place {k} "{name}": public/{entry["file"]} -> {entry["ply"]} (hard link)')
    print(f'  survey it with --place {name} (its scale, rot, floor and room in src/scene.json), then add the portal that')
    print('  leads to it to "portals" and its clock to src/blocking.ts PORTAL_KEYS')
    print('  a capture more than about 200 m across: also set "extSplats": true in src/scene.json')
if sky:
    print(f'sky of {scene.NAMES[k] if not pos else name}: public/{target["sky"]} (hard link)')

"""Shared scene access for the Python tools.

src/scene.json holds the capture -> world transform and the room frame:
  world = scale * R(ply) - [0, floor, 0]   (meters, up = +Y, floor at y = 0)
  R = identity, or a 180-degree turn about X when the capture is upside down (flipX).
The raw splats are cached once in tools/out/splats.npy (opacity > 0.05), so the tools
don't re-read the 2.4 GB PLY each run.
Room frame: world (x, z) = C + u*A + v*N; u, v in meters. A x N = -up, so a plan
drawn with +U to the right and +V downward is a true view from above.

A film of several places (src/scene.json "places" and "portals"; src/places.ts). Each place is surveyed on its own,
in its own frame, exactly like a single capture. Any tool takes `--place <name|index>` to work on that place
(default: the first): this module reads the flag and takes it off sys.argv, so a tool's own arguments stay where
they were. Everything below (CFG, raw, world, the room frame) is then that place's, and its files carry its index:
out('clearance.npz') is tools/out/clearance_1.npz for place 1, the splat cache tools/out/splats_1.npy, its floor map
an entry of src/generated/floors.json. The first place keeps the plain names.
Tools that follow the walk (qa, afdepth, focuscheck) need every place in ONE world: film() reads
tools/out/places.json (written by scripts/export-timeline.mts) and to_place(k, p) takes world points into place k.
"""
import json, os, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALL = json.load(open(os.path.join(ROOT, 'src', 'scene.json')))
DEFS = [ALL] + list(ALL.get('places', []))
NAMES = [d.get('name', 'first' if k == 0 else f'place{k}') for k, d in enumerate(DEFS)]
_ROOM0 = {'C': [0, 0], 'A': [1, 0], 'N': [0, 1]}


def place_index(p):
    """A place's index from its name or number."""
    if isinstance(p, str) and not p.lstrip('-').isdigit():
        if p not in NAMES:
            sys.exit(f'src/scene.json has no place "{p}" (it has: {", ".join(NAMES)})')
        return NAMES.index(p)
    k = int(p)
    if not 0 <= k < len(DEFS):
        sys.exit(f'src/scene.json has no place {k} (it has {len(DEFS)}: {", ".join(NAMES)})')
    return k


def _argv_place():
    if '--place' not in sys.argv:
        return 0
    i = sys.argv.index('--place')
    if i + 1 >= len(sys.argv):
        sys.exit('--place needs a place name or index')
    k = place_index(sys.argv[i + 1])
    del sys.argv[i:i + 2]
    return k


def _suffix(k):
    return '' if k == 0 else f'_{k}'


def out(name, place=None):
    """A file of tools/out/ that belongs to a place: 'clearance.npz' -> .../clearance.npz, or clearance_1.npz."""
    stem, ext = os.path.splitext(name)
    return os.path.join(ROOT, 'tools', 'out', stem + _suffix(PLACE if place is None else place) + ext)


def select(place):
    """Make `place` the one this module's CFG, raw(), world() and room frame are about."""
    global PLACE, CFG, CACHE, C, A, N
    PLACE = place_index(place)
    CFG = DEFS[PLACE]
    CACHE = out('splats.npy')
    room = CFG.get('room', _ROOM0)
    C, A, N = np.array(room['C']), np.array(room['A']), np.array(room['N'])


select(_argv_place())


def read_ply_header(path):
    with open(path, 'rb') as f:
        hdr = b''
        while not hdr.endswith(b'end_header\n'):
            hdr += f.read(1)
    props = [l.split()[-1].decode() for l in hdr.split(b'\n') if l.startswith(b'property')]
    n = int([l for l in hdr.split(b'\n') if l.startswith(b'element vertex')][0].split()[2])
    return len(hdr), props, n


def raw(place=None):
    """Structured array of the raw (capture-space) splats: x y z op r g b smax."""
    k = PLACE if place is None else place_index(place)
    cfg, cache = DEFS[k], out('splats.npy', k)
    if os.path.exists(cache):
        return np.load(cache, mmap_mode='r')
    off, props, n = read_ply_header(cfg['ply'])
    d = np.memmap(cfg['ply'], dtype=np.float32, mode='r', offset=off, shape=(n, len(props)))
    P = {p: i for i, p in enumerate(props)}
    op = 1 / (1 + np.exp(-np.array(d[:, P['opacity']])))
    keep = op > 0.05
    arr = np.zeros(int(keep.sum()), dtype=[(c, 'f4') for c in ('x', 'y', 'z', 'op', 'r', 'g', 'b', 'smax')])
    for c in 'xyz':
        arr[c] = np.array(d[:, P[c]])[keep]
    arr['op'] = op[keep]
    for i, c in zip(range(3), 'rgb'):
        arr[c] = np.clip(0.5 + 0.2820948 * np.array(d[:, P[f'f_dc_{i}']])[keep], 0, 1)
    arr['smax'] = np.exp(np.max(np.stack([np.array(d[:, P[f'scale_{i}']])[keep] for i in range(3)], 1), 1))
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    np.save(cache, arr)
    return np.load(cache, mmap_mode='r')


def rotation(place=None):
    """3x3 matrix of the mesh rotation: three.js Euler 'XYZ' (M = Rx @ Ry @ Rz), plus flipX."""
    cfg = CFG if place is None else DEFS[place_index(place)]
    rx, ry, rz = cfg.get('rot', [0, 0, 0])
    if cfg.get('flipX'):
        rx += np.pi
    cx, sx, cy, sy, cz, sz = np.cos(rx), np.sin(rx), np.cos(ry), np.sin(ry), np.cos(rz), np.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rx @ Ry @ Rz


def world(min_op=0.0, place=None):
    """Splats in the place's own frame (meters, up = +Y, its floor at 0): dict x, h (height above floor), z, op, col,
    smax. For a film of one place this is the world."""
    cfg = CFG if place is None else DEFS[place_index(place)]
    r = raw(place)
    sel = np.asarray(r['op']) > min_op
    s = cfg['scale']
    p = np.stack([np.asarray(r[k])[sel] for k in 'xyz'], 1).astype(np.float64) * s
    p = p @ rotation(place).T
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    return dict(x=x, h=y - cfg['floor'], z=z, op=np.asarray(r['op'])[sel],
                col=np.stack([np.asarray(r[k])[sel] for k in 'rgb'], 1), smax=s * np.asarray(r['smax'])[sel])


def to_uv(x, z):
    return (x - C[0]) * A[0] + (z - C[1]) * A[1], (x - C[0]) * N[0] + (z - C[1]) * N[1]


def uv_to_xz(u, v):
    return C[0] + u * A[0] + v * N[0], C[1] + u * A[1] + v * N[1]


# ---- floor maps: src/generated/floor.json is the first place's; floors.json holds the others' by place index ----
_FLOOR = os.path.join(ROOT, 'src', 'generated', 'floor.json')
_FLOORS = os.path.join(ROOT, 'src', 'generated', 'floors.json')


def load_floor_grid(place=None):
    """The place's floor-height map (its own frame), or an empty one: a flat floor at 0."""
    k = PLACE if place is None else place_index(place)
    if k == 0:
        return json.load(open(_FLOOR))
    grids = json.load(open(_FLOORS)) if os.path.exists(_FLOORS) else []
    return grids[k] if k < len(grids) and grids[k] else {'res': 0.05, 'x0': 0, 'z0': 0, 'nx': 0, 'nz': 0, 'h': []}


def save_floor_grid(grid, place=None):
    """Write the place's floor-height map; returns the file written."""
    k = PLACE if place is None else place_index(place)
    os.makedirs(os.path.dirname(_FLOOR), exist_ok=True)
    if k == 0:
        json.dump(grid, open(_FLOOR, 'w'), separators=(',', ':'))
        return _FLOOR
    grids = json.load(open(_FLOORS)) if os.path.exists(_FLOORS) else []
    grids += [None] * (k + 1 - len(grids))
    grids[k] = grid
    json.dump(grids, open(_FLOORS, 'w'), separators=(',', ':'))
    return _FLOORS


# ---- the film's one world: every place unfolded into the first place's frame (src/places.ts) ----
_FILM = False


def film(required=True):
    """tools/out/places.json (scripts/export-timeline.mts), or None for a film of one place. Matrices come back as
    4x4 numpy arrays (row-major): places[k]['unfold'] takes the place's own frame to the world, ['fold'] back.
    required=False: None as well when the film has several places but no walk has been exported yet (survey tools)."""
    global _FILM
    if _FILM is False:
        p = os.path.join(ROOT, 'tools', 'out', 'places.json')
        if len(DEFS) == 1:
            _FILM = None
        elif not os.path.exists(p):
            if not required:
                return None
            sys.exit('this film has several places: run node scripts/export-timeline.mts first '
                     '(it writes tools/out/places.json)')
        else:
            _FILM = json.load(open(p))
            for pl in _FILM['places']:
                pl['unfold'] = np.array(pl['unfold']).reshape(4, 4).T  # three.js stores matrices column-major
                pl['fold'] = np.linalg.inv(pl['unfold'])
            for po in _FILM['portals']:
                po['center'], po['normal'] = np.array(po['center']), np.array(po['normal'])
    return _FILM


def to_place(k, p):
    """World points (N x 3, or one point) in place k's own frame."""
    if k == 0:
        return np.asarray(p, dtype=np.float64)
    M = film()['places'][k]['fold']
    return np.asarray(p, dtype=np.float64) @ M[:3, :3].T + M[:3, 3]


def dir_to_place(k, d):
    """A world direction in place k's own frame (the unfold is a turn about +Y and a shift)."""
    if k == 0:
        return np.asarray(d, dtype=np.float64)
    return np.asarray(d, dtype=np.float64) @ film()['places'][k]['fold'][:3, :3].T

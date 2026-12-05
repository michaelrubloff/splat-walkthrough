"""Find a walkable route through the clearance map (tools/out/clearance.npz from plan.py) between room-frame points,
keeping as far from obstacles as the space allows, and print it as waypoints for src/blocking.ts.

A* on the 5 cm grid: cells closer than MIN_CLEAR to an obstacle are forbidden; each step costs its length times
(1 + K / (clearance + 0.05)), so the route runs down the middle of aisles and doorways. The result is simplified to
waypoints about STEP meters apart (and at every bend of more than 20 degrees).
usage: python -I tools/routefind.py U,V U,V [U,V ...] [--min 0.22] [--step 1.0] [--room U0,U1,V0,V1] [--json] [--place <name|index>]
  --place: in a film of several places, route within that place (its room frame and its clearance map); write the
  result into src/blocking.ts with wpPlace(place, u, v).
"""
import heapq, json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene
import stairs

argv = sys.argv[1:]
args = [a for k, a in enumerate(argv) if not a.startswith('--') and not (k > 0 and argv[k - 1].startswith('--'))]
opt = {sys.argv[i]: float(sys.argv[i + 1]) for i in range(1, len(sys.argv) - 1) if sys.argv[i] in ('--min','--step')}
MIN_CLEAR, STEP, K = opt.get('--min', 0.22), opt.get('--step', 1.0), 0.6
pts = [tuple(map(float, a.split(','))) for a in args]

c = np.load(scene.out('clearance.npz'))
clear, X0, Z0, RES = c['clear'], float(c['X0']), float(c['Z0']), float(c['RES'])
H, W = clear.shape
if '--room' in sys.argv:
    lo_u, hi_u, lo_v, hi_v = map(float, sys.argv[sys.argv.index('--room') + 1].split(','))
    grid_i,grid_j = np.indices(clear.shape)
    U,V = scene.to_uv(X0 + (grid_j+.5)*RES,Z0 + (grid_i+.5)*RES)
    clear[(U<lo_u)|(U>hi_u)|(V<lo_v)|(V>hi_v)] = 0
f, F = stairs.load_floor()


def cell(u, v):
    x, z = scene.uv_to_xz(u, v)
    return int((z - Z0) / RES), int((x - X0) / RES)


def uv(i, j):
    x, z = X0 + (j + 0.5) * RES, Z0 + (i + 0.5) * RES
    return scene.to_uv(x, z)


def astar(a, b):
    nb = [(-1, 0, 1), (1, 0, 1), (0, -1, 1), (0, 1, 1), (-1, -1, 1.414), (-1, 1, 1.414), (1, -1, 1.414), (1, 1, 1.414)]
    g = {a: 0.0}
    prev = {}
    q = [(0.0, a)]
    while q:
        _, cur = heapq.heappop(q)
        if cur == b:
            break
        for di, dj, L in nb:
            n = (cur[0] + di, cur[1] + dj)
            if not (0 <= n[0] < H and 0 <= n[1] < W) or (clear[n] < MIN_CLEAR and n != b):
                continue
            cost = g[cur] + L * RES * (1 + K / (clear[n] + 0.05))
            if cost < g.get(n, 1e18):
                g[n] = cost
                prev[n] = cur
                heapq.heappush(q, (cost + RES * np.hypot(n[0] - b[0], n[1] - b[1]), n))
    if b not in prev and a != b:
        raise SystemExit(f'no route from {uv(*a)} to {uv(*b)} with clearance >= {MIN_CLEAR} m')
    path = [b]
    while path[-1] != a:
        path.append(prev[path[-1]])
    return path[::-1]


route = []
for a, b in zip(pts[:-1], pts[1:]):
    seg = astar(cell(*a), cell(*b))
    route += seg if not route else seg[1:]
P = np.array([uv(i, j) for i, j in route])
cl = np.array([clear[i, j] for i, j in route])
# simplify: keep a point every STEP meters, at each bend > 20 deg, and the given via points
keep = [0]
acc = 0.0
for k in range(1, len(P) - 1):
    acc += np.hypot(*(P[k] - P[k - 1]))
    d1, d2 = P[k] - P[keep[-1]], P[k + 1] - P[k]
    bend = abs(np.degrees(np.arctan2(d1[0] * d2[1] - d1[1] * d2[0], d1 @ d2))) if np.hypot(*d1) > 0.3 else 0
    if acc >= STEP or bend > 20:
        keep.append(k)
        acc = 0.0
keep.append(len(P) - 1)
length = float(np.sum(np.hypot(*np.diff(P, axis=0).T)))
if '--json' in sys.argv:
    print(json.dumps(dict(route=P[keep].round(4).tolist(),length_m=length,clearance_m=float(cl.min()))))
    sys.exit(0)
print(f'route {length:.1f} m, clearance min {cl.min():.2f} m (median {np.median(cl):.2f})')
for k in keep:
    x, z = scene.uv_to_xz(*P[k])
    y = float(stairs.floor_at(f, F, x, z))
    print(f'  {{ u: {P[k][0]:.2f}, v: {P[k][1]:.2f} }},  // floor {y:.2f}, clear {cl[k]:.2f}')

"""Depth of what the phone sees, from an occupancy grid of the splats (shared by afdepth.py, focuscheck.py, qa.py).

A voxel counts as solid when it holds the center of at least MINCNT splats of opacity >= MINOP. The defaults
(0.15, 1) see flat painted walls, which are made of few, large, flat splats. qa.py's stricter grid
(0.5, 2) lets rays pass through those walls; it suits its own job, the near limit, where false hits matter more.

A film of several places (src/places.ts): one grid per place, each in that place's own frame, built when a ray first
needs it. A ray is traced in the grid of the place the lens is in; if it reaches the open disc of that place's portal
before anything solid, from the side the disc shows on (it is one-sided), it carries on in the other place's grid
from the disc onward: the distances add, as they do for a lens. Which place and how far open the ring is come from
tools/out/places.json per frame (scripts/export-timeline.mts).
"""
import json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

VR = 0.04
# Set per space: rays reach MAXD meters and the grid holds heights up to YMAX. The starter's values suit a large room
# (30 m across, a lens up to 5.2 m above the lowest floor, a ceiling at about 6.9 m); a 10 m room needs about 14 m and 4.4 m.
# Bigger values cost memory and time (4 cm voxels). Keep src/motion.ts AF_MAX_M equal to MAXD.
MAXD = 30.0
YMAX = 7.1
# A grid of more voxels than this is built at 8 cm instead of 4 (a street tens of meters across: focus needs distance
# to a few percent, not centimeters).
MAX_VOX = 6e8


def inside_aperture(portal, offset, radius):
    """Point on the portal plane, relative to its center. Match the renderer's cut for a Doorway draft."""
    aperture = portal.get('aperture')
    if not aperture or aperture['shape'] == 'Circle':
        return np.linalg.norm(offset) <= radius
    # The portal matrix in places.json is column-major. The first two columns are right and up.
    m = portal['matrix']
    x = abs(offset @ m[:3]) / aperture['width']
    y = (offset @ m[4:7]) / aperture['height']
    shape = aperture['shape']
    if shape == 'Arch' and y > 0:
        return np.hypot(x, y) <= radius
    if shape in ('Arch', 'Rectangle'):
        return max(x, abs(y)) <= radius
    if shape == 'Custom':
        n = aperture['corners']
        return (x ** n + abs(y) ** n) ** (1 / n) <= radius
    raise ValueError(f'Unknown portal aperture {shape!r}')


class _PlaceGrid:
    """One place's occupancy grid, in its own frame."""

    def __init__(self, place, min_op, min_cnt):
        x0, z0, x1, z1 = self._extent(place)
        self.x0, self.z0, self.y0 = x0, z0, -0.1
        if scene.film() is not None:
            # sloping ground can lie below the place's floor datum
            f = scene.load_floor_grid(place)
            low = [v for v in f['h'] if v is not None]
            if low:
                self.y0 = min(-0.1, min(low) - 0.2)
        self.vr = VR
        if (x1 - x0) * (z1 - z0) * (YMAX - self.y0) / VR ** 3 > MAX_VOX:
            self.vr = 2 * VR
        vr = self.vr
        self.nx, self.nz = int((x1 - x0) / vr), int((z1 - z0) / vr)
        self.ny = int((YMAX + 0.1) / vr) if self.y0 == -0.1 else int((YMAX - self.y0) / vr)
        w = scene.world(min_op=min_op, place=place)
        ix = ((w['x'] - self.x0) / vr).astype(int); iz = ((w['z'] - self.z0) / vr).astype(int)
        iy = ((w['h'] - self.y0) / vr).astype(int)
        ok = (ix >= 0) & (ix < self.nx) & (iz >= 0) & (iz < self.nz) & (iy >= 0) & (iy < self.ny)
        if min_cnt <= 1:
            self.vox = np.zeros((self.nx, self.ny, self.nz), bool)
            self.vox[ix[ok], iy[ok], iz[ok]] = True
        else:
            cnt = np.zeros((self.nx, self.ny, self.nz), np.uint16)
            np.add.at(cnt, (ix[ok], iy[ok], iz[ok]), 1)
            self.vox = cnt >= min_cnt
        self.step = vr / 2

    @staticmethod
    def _extent(place):
        """The grid's footprint: the place's clearance map (tools/plan.py) or, without one, the part of the walk in
        this place grown by MAXD."""
        p = scene.out('clearance.npz', place)
        if os.path.exists(p):
            c = np.load(p)
            X0, Z0, RES = float(c['X0']), float(c['Z0']), float(c['RES'])
            H, W = c['occ'].shape
            return X0, Z0, X0 + W * RES, Z0 + H * RES
        tlp = os.path.join(scene.ROOT, 'tools', 'out', 'timeline.json')
        fm = scene.film()
        if not os.path.exists(tlp):
            sys.exit(f'no clearance map for place {place} and no timeline: run tools/plan.py'
                     + (f' --place {place}' if place else ''))
        pf = json.load(open(tlp))['perFrame']
        pts = np.array([[f['x'], f['y'], f['z']] for k, f in enumerate(pf)
                        if fm is None or fm['perFrame'][min(k, len(fm['perFrame']) - 1)]['place'] == place])
        if len(pts) == 0:
            # the lens is never in this place: it is only seen through a ring. Reach from the disc.
            pts = np.array([po['center'] for po in fm['portals'] if place in (po['from'], po['to'])])
        loc = scene.to_place(place, pts)
        return (loc[:, 0].min() - MAXD, loc[:, 2].min() - MAXD, loc[:, 0].max() + MAXD, loc[:, 2].max() + MAXD)

    def first(self, o, d, maxd, tmin=0.0):
        """Distance along the ray o + t d (this place's frame) to the first solid voxel beyond tmin; maxd if none."""
        ts = np.arange(0.08, maxd, self.step)
        q = o[None, :] + ts[:, None] * d[None, :]
        i = ((q[:, 0] - self.x0) / self.vr).astype(int); j = ((q[:, 1] - self.y0) / self.vr).astype(int)
        k = ((q[:, 2] - self.z0) / self.vr).astype(int)
        inb = (i >= 0) & (i < self.nx) & (j >= 0) & (j < self.ny) & (k >= 0) & (k < self.nz)
        if tmin > 0:
            inb &= ts > tmin
        hit = np.zeros(len(ts), bool)
        hit[inb] = self.vox[i[inb], j[inb], k[inb]]
        return ts[np.argmax(hit)] if hit.any() else maxd


class Grid:
    def __init__(self, min_op=0.15, min_cnt=1):
        self.min_op, self.min_cnt = min_op, min_cnt
        self.film = scene.film()
        self.grids = {}
        self.grid(0)

    def grid(self, place):
        if place not in self.grids:
            self.grids[place] = _PlaceGrid(place, self.min_op, self.min_cnt)
        return self.grids[place]

    def state(self, f):
        """(place, portal, ring radius) for a timeline frame f; a film of one place is always (0, -1, 0)."""
        if self.film is None:
            return 0, -1, 0.0
        pf = self.film['perFrame']
        s = pf[min(len(pf) - 1, int(round(f['t'] * self.film['fps'])))]
        return s['place'], s['portal'], s['r']

    def ray(self, o, yaw, pitch, place=0, portal=-1, r=0.0, maxd=MAXD):
        """Distance to the first solid thing along a ray from the world point o, for a lens in `place` with the ring
        of `portal` open to radius r."""
        d = np.array([np.cos(yaw) * np.cos(pitch), np.sin(pitch), np.sin(yaw) * np.cos(pitch)])
        near = self.grid(place).first(scene.to_place(place, o), scene.dir_to_place(place, d), maxd)
        if self.film is not None and portal >= 0:
            po = self.film['portals'][portal]
            # Render drafts use PORTAL_TIMING.openRadius. Preserve the legacy threshold for existing films.
            if not (r >= 0.012 if po.get('aperture') else r > 0.02):
                return near
            if place in (po['from'], po['to']):
                C, N = po['center'], po['normal']
                dn = d @ N
                if abs(dn) > 1e-6:
                    t = ((C - o) @ N) / dn  # where the ray meets the disc's plane
                    active = dn < 0 if place == po['from'] else dn > 0  # one-sided: only from the lens's own place
                    if active and 0 < t < near and inside_aperture(po, o + t * d - C, r):
                        other = po['to'] if place == po['from'] else po['from']
                        return self.grid(other).first(scene.to_place(other, o), scene.dir_to_place(other, d), maxd, tmin=t)
        return near

    def center(self, f, half_deg=(5.0, 3.5)):
        """Median hit distance of 9 rays: the frame center and +-half_deg across / up-down. f = a timeline frame."""
        o = np.array([f['x'], f['y'], f['z']])
        hy, hp = np.radians(half_deg[0]), np.radians(half_deg[1])
        st = self.state(f)
        return float(np.median([self.ray(o, f['yaw'] + a, f['pitch'] + b, *st) for a in (-hy, 0, hy) for b in (-hp, 0, hp)]))

"""Built snow (core/tools/snowbuild.py) on made-up scans: the ground, its cover, the snow surface and the file."""
import faulthandler
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch as mock_patch
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "core/tools"
LIMIT = 120  # seconds for one run of the tool
SH_C0 = 0.28209479
FIELDS = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()


def module(name):
    spec = importlib.util.spec_from_file_location(name, TOOLS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod  # dataclasses look their own module up
    spec.loader.exec_module(mod)
    return mod


snow = module("snowbuild")
scanin = module("scanin")


def patch(x0, x1, z0, z1, height=0.0, step=0.05, seed=0, up=1.0, **over):
    """A flat, jittered sheet of splats. height is a number or a function of x and z."""
    rng = np.random.default_rng(seed)
    x, z = (a.ravel() for a in np.meshgrid(np.arange(x0, x1, step) + step / 2, np.arange(z0, z1, step) + step / 2))
    x, z = x + rng.uniform(-step / 4, step / 4, x.size), z + rng.uniform(-step / 4, step / 4, x.size)
    h = height(x, z) if callable(height) else np.full(x.size, float(height))
    out = dict(x=x, h=h, z=z, op=np.full(x.size, 0.9), rgb=np.full((x.size, 3), 0.4), vert=np.full(x.size, 0.004),
               mid=np.full(x.size, step * 0.7), up=np.full(x.size, float(up)))
    for k, v in over.items():
        out[k] = np.broadcast_to(np.asarray(v, float), out[k].shape).copy()
    return out


def wall(side, a, b, height=4, swap=False):
    face = patch(a, b, 0, height, vert=.04, up=0)
    face["h"], face["z"] = face["z"], np.full_like(face["z"], side)
    if swap:
        face["x"], face["z"] = face["z"], face["x"]
    return face


def car(x, z):
    return [wall(z - .9, x, x + 4.5, 1.45), wall(z + .9, x, x + 4.5, 1.45),
            wall(x, z - .9, z + .9, 1.45, True), wall(x + 4.5, z - .9, z + .9, 1.45, True),
            patch(x, x + 4.5, z - .9, z + .9, 1.45)]


def column(x, z, h0, h1, radius=0.12, n=3000, seed=5):
    """The skin of a pole."""
    rng = np.random.default_rng(seed)
    a = rng.uniform(0, 2 * np.pi, n)
    out = patch(0, 1, 0, 1, step=0.5)
    out = {k: np.repeat(v[:1], n, 0) for k, v in out.items()}
    out.update(x=x + radius * np.cos(a), z=z + radius * np.sin(a), h=rng.uniform(h0, h1, n),
               up=np.zeros(n), vert=np.full(n, 0.03), mid=np.full(n, 0.03))
    return out


def join(*parts):
    return {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}


def walk(x0=-3.0, x1=3.0, z=0.0, eye=1.6, n=121):
    return np.column_stack([np.linspace(x0, x1, n), np.full(n, eye), np.full(n, z)])


def feet(x0=-3.0, x1=3.0, step=0.72):
    x = np.arange(x0, x1, step)
    return np.column_stack([x, 0.1 * (-1.0) ** np.arange(len(x))])


def at(g, field, x, z):
    return field[((np.asarray(z) - g.z0) / g.res).astype(int), ((np.asarray(x) - g.x0) / g.res).astype(int)]


class Room:
    @staticmethod
    def to_uv(x, z):
        return x, z


def open_rows(g, c):
    return [r for r in snow.region_list(g, c, Room) if r.get("openPatch")]


def built(s, route=None, reach=6.0, steps=None, **options):
    route = walk() if route is None else route
    g = snow.ground(s, route, reach)
    c = snow.cover(s, g)
    return g, c, c.blocked, snow.surface(g, c, c.blocked, steps=steps, **options)


def side_samples(grid, res, top, keep, select):
    """Sample shared faces every 4 mm or less, including the ends of each vertical segment."""
    points = []
    for axis in (0, 1):
        a, b = (slice(None, -1), slice(None)), (slice(1, None), slice(None))
        if axis:
            a, b = a[::-1], b[::-1]
        iz, ix = np.nonzero(keep[a] & keep[b] & (np.abs(top[a] - top[b]) > .01))
        x = grid.x0 + (ix + .5 + .5 * axis) * res
        z = grid.z0 + (iz + 1 - .5 * axis) * res
        use = select(x, z)
        h, end = top[a][iz, ix][use], top[b][iz, ix][use]
        count = np.ceil(np.abs(end - h) / .004).astype(int) + 1
        row = np.repeat(np.arange(len(h)), count)
        t = (np.arange(len(row)) - (np.cumsum(count) - count)[row]) / (count[row] - 1)
        y = h[row] + t * (end - h)[row]
        for offset in np.linspace(-res / 2, res / 2, int(np.ceil(res / .004)) + 1):
            points.append(np.column_stack([x[use][row] + offset * (1 - axis), y, z[use][row] + offset * axis]))
    return np.concatenate(points)


def uncovered(out, points):
    """Count samples outside every oriented two-sigma ellipsoid."""
    from scipy.spatial import cKDTree
    tree = cKDTree(out.pos)
    missed = 0
    for start in range(0, len(points), 4000):
        p = points[start:start + 4000]
        neighbors = tree.query_ball_point(p, 2 * out.wide.max())
        row = np.repeat(np.arange(len(p)), list(map(len, neighbors)))
        k = np.concatenate(neighbors).astype(int)
        d = p[row] - out.pos[k]
        depth = np.sum(d * out.normal[k], axis=1) ** 2
        radius = np.sum(d * d, axis=1) - depth
        hit = radius / out.wide[k] ** 2 + depth / out.thin[k] ** 2 <= 4
        missed += len(p) - np.unique(row[hit]).size
    return missed


class Timed(unittest.TestCase):
    """Every test here ends: a hung one prints where it stood and stops the run."""
    limit = LIMIT

    def setUp(self):
        faulthandler.dump_traceback_later(self.limit, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)


class Ground(Timed):
    def test_a_curb_on_a_sloping_street_keeps_both_levels(self):
        level = lambda x, z: 0.04 * x + np.where(z > 1, 0.15, 0.0)
        g = snow.ground(patch(-6, 6, -4, 5, level, step=0.03), walk(), 6)
        x, z = (a.ravel() for a in np.meshgrid(np.linspace(-4, 4, 60), [-2, -1, 0, 0.5, 0.8, 1.2, 1.5, 2, 3]))
        self.assertTrue(at(g, g.have, x, z).all())
        self.assertLess(np.abs(at(g, g.h, x, z) - level(x, z)).max(), 0.01)

    def test_dense_paint_stripes_leave_no_ridge(self):
        stripe = lambda x: np.floor(x / 0.5).astype(int) % 2 == 0
        road = patch(-5, 5, -3, 3, step=0.1)
        road = {k: v[~stripe(road["x"])] for k, v in road.items()}
        paint = patch(-5, 5, -3, 3, 0.008, step=0.1 / np.sqrt(6), seed=2, rgb=0.95)
        paint = {k: v[stripe(paint["x"])] for k, v in paint.items()}
        g = snow.ground(join(road, paint), walk(), 5)
        line = at(g, g.h, np.linspace(-3, 3, 120), np.zeros(120))
        self.assertLess(np.ptp(line), 0.005)

    def test_a_second_floor_is_not_joined(self):
        g = snow.ground(join(patch(-5, 5, -3, 3), patch(-5, 5, 1, 6, 5.0, seed=1)), walk(), 6)
        self.assertLess(np.abs(g.h[g.have]).max(), 0.02)
        self.assertFalse(at(g, g.have, [0.0], [5.0])[0])

    def test_needles_do_not_lift_the_ground(self):
        needles = patch(-5, 5, -3, 3, 0.09, step=0.1, seed=3, vert=0.06, up=0.1)
        g = snow.ground(join(patch(-5, 5, -3, 3), needles), walk(), 5)
        self.assertLess(np.abs(g.h[g.have]).max(), 0.005)

    def test_the_ground_is_the_surface_that_is_seen_not_the_mean_of_what_lies_under_it(self):
        buried = patch(-5, 5, -3, 3, lambda x, z: -np.random.default_rng(8).uniform(0.02, 0.1, x.size), seed=10)
        g = snow.ground(join(patch(-5, 5, -3, 3), buried), walk(), 5)
        self.assertLess(np.abs(g.h[g.have]).max(), 0.01)

    def sparse_road(self, level=0., sheet=None):
        parts = [patch(-5, 0, -3, 3),
                 patch(0, 5, -3, 3, level, step=.17, mid=.09, vert=.045),
                 patch(0, 5, -3, 3, level, step=.23, mid=.09, vert=.025, seed=3)]
        if sheet is not None:
            parts.append(patch(0, 5, -3, 3, sheet, step=.16, mid=.03, vert=.006, op=.22, seed=4))
        return join(*parts)

    def test_sparse_visible_sheet_above_a_buried_broad_layer(self):
        # Only the buried returns are opaque enough to carry the search out from the walk.
        sunk = lambda x, z: -.24 * np.clip(x / 1.5, 0, 1)
        s = self.sparse_road(sunk, -.012)
        g = snow.ground(s, walk(-3, -.5), 6)
        x = np.linspace(2, 4, 60)
        self.assertTrue(at(g, g.known, x, 0.).all())
        self.assertLess(np.max(np.abs(at(g, g.h, x, 0.))), .02)

    def assert_no_lift(self, s, level=lambda x, z: 0.):
        # Keep even the edges and the holes exactly as the original fine search found them.
        route = walk(-3, -.5)
        with mock_patch.object(snow, "_sparse_surface", return_value=None, create=True):
            original = snow.ground(s, route, 6)
        g = snow.ground(s, route, 6)
        z, x = np.nonzero(g.known)
        x, z = g.x0 + (x + .5) * g.res, g.z0 + (z + .5) * g.res
        inside = (x > 1.3) & (x < 4) & (abs(z) < 2)
        self.assertGreater(inside.sum(), 1000)
        error = g.h[g.known][inside] - level(x[inside], z[inside])
        self.assertLess(abs(np.median(error)), .005)
        np.testing.assert_array_equal(g.h, original.h)
        np.testing.assert_array_equal(g.raw, original.raw)

    def test_sparse_ramp(self):
        ramp = lambda x, z: .2 * x
        self.assert_no_lift(self.sparse_road(ramp, ramp), ramp)

    def test_sparse_stairs(self):
        stairs = lambda x, z: .17 * np.clip(np.floor((x - 1) / .3) + 1, 0, 9)
        self.assert_no_lift(self.sparse_road(stairs, stairs), stairs)

    def test_planter_above_sparse_ground(self):
        planter = patch(2, 3, -.5, .5, .28, step=.12, mid=.05, vert=.006, seed=9)
        self.assert_no_lift(join(self.sparse_road(), planter))

    def test_car_underside_above_sparse_ground(self):
        car_floor = patch(1.6, 3.4, -.9, .9, .22, step=.12, mid=.05, vert=.01, op=.6, seed=9)
        self.assert_no_lift(join(self.sparse_road(), car_floor))

    def test_scattered_faint_floaters_above_sparse_ground(self):
        specks = patch(0, 5, -3, 3, step=.6, mid=.03, vert=.01, op=.25, seed=8)
        specks["h"] = np.random.default_rng(2).uniform(.05, .33, len(specks["h"]))
        self.assert_no_lift(join(self.sparse_road(), specks))

    def test_a_small_gap_is_closed_on_the_plane_of_its_rim(self):
        s = patch(-5, 5, -3, 3, lambda x, z: 0.1 * x)
        hole = (np.abs(s["x"] - 1) < 0.2) & (np.abs(s["z"] - 1) < 0.2)
        g = snow.ground({k: v[~hole] for k, v in s.items()}, walk(), 5)
        self.assertTrue(at(g, g.filled, [1.0], [1.0])[0])
        self.assertAlmostEqual(at(g, g.h, [1.0], [1.0])[0], 0.1, delta=0.008)

    def test_a_mound_of_leaves_that_hides_the_ground_is_left_out(self):
        street = patch(-7, 7, -5, 5)
        hidden = np.hypot(street["x"] - 1, street["z"] - 3) < 1.2
        street = {k: v[~hidden] for k, v in street.items()}
        dome = lambda x, z: np.maximum(0, 1.2 - np.hypot(x - 1, z - 3)) * 0.9
        leaves = patch(-0.2, 2.2, 1.8, 4.2, dome, step=0.03, seed=9)
        leaves = {k: v[leaves["h"] > 0.02] for k, v in leaves.items()}
        g = snow.ground(join(street, leaves), walk(), 5)
        self.assertFalse(at(g, g.known, [1.0], [3.0])[0])
        self.assertLess(np.abs(g.h[g.known]).max(), 0.35)

    def test_a_ramp_is_ground_all_the_way_up(self):
        ramp = lambda x, z: np.clip(x, 0, 4) * 0.5
        route = walk()
        route[:, 1] += ramp(route[:, 0], 0)
        g = snow.ground(patch(-7, 7, -5, 5, ramp, step=0.04), route, 4)
        x = np.linspace(-2, 6, 50)
        self.assertTrue(at(g, g.known, x, np.zeros(50)).all())
        self.assertLess(np.abs(at(g, g.h, x, np.zeros(50)) - ramp(x, 0)).max(), 0.05)

    def test_a_few_broad_splats_are_still_road(self):
        s = patch(-7, 7, -5, 5)
        s = {k: v[s["x"] < 1] for k, v in s.items()}
        broad = patch(1, 6, -5, 5, step=0.2, seed=11, mid=0.08)
        g = snow.ground(join(s, broad), walk(), 4)
        self.assertGreater(at(g, g.known, np.linspace(1.5, 4.5, 40), np.ones(40)).mean(), 0.95)

    def test_no_ground_under_the_walk_is_said_plainly(self):
        with self.assertRaisesRegex(ValueError, "[Nn]o ground under the walk"):
            snow.ground(patch(20, 22, 20, 22), walk(), 5)


class Cover(Timed):
    def test_ribs_with_gaps_are_cover_and_a_stray_splat_is_not(self):
        ribs = [patch(x, x + 0.25, -3, 3, 5.0, step=0.05) for x in np.arange(-5, -0.5, 0.85)]
        stray = {k: v[:1] for k, v in patch(3, 3.1, 1, 1.1, 5.0).items()}
        s = join(patch(-5, 5, -3, 3), *ribs, stray)
        g = snow.ground(s, walk(), 5)
        c = snow.cover(s, g)
        x = np.linspace(-4, -2, 40)
        self.assertTrue(at(g, c.closed, x, np.zeros(40)).all())
        self.assertFalse(at(g, c.raw, x, np.zeros(40)).all())
        self.assertFalse(at(g, c.closed, np.linspace(2, 4, 40), np.ones(40)).any())

    def test_a_pole_blocks_snow_and_grass_does_not(self):
        rng = np.random.default_rng(4)
        grass = patch(2, 3, -1, 1, 0.0, step=0.03, seed=6, up=0.3, vert=0.03)
        grass["h"] = rng.uniform(0, 0.3, len(grass["h"]))
        s = join(patch(-5, 5, -3, 3), column(-2, 1, 0, 3), grass)
        g = snow.ground(s, walk(), 5)
        blocked = snow.standing(s, g)
        self.assertTrue(at(g, blocked, [-2.1, -1.9], [1.0, 1.0]).all())
        self.assertFalse(at(g, blocked, [-1.5, -2.5, 0.0], [1.0, 1.0, 0.0]).any())
        self.assertFalse(at(g, blocked, np.linspace(2.1, 2.9, 30), np.zeros(30)).any())

    def test_open_streets_between_facades_and_a_path_between_railings(self):
        for width, height in ((6, 8), (9, 8), (11, 8), (14, 8), (8, 1.1)):
            with self.subTest(width=width):
                side = width / 2
                street = join(patch(-10, 10, -side, side), wall(-side, -10, 10, height),
                              wall(side, -10, 10, height), patch(-2, 0, -side, 1 - side, 3))
                g, c, blocked, sf = built(street, walk(-8, 8), reach=8)
                self.assertGreater(sf.keep.sum() * g.res ** 2, width * 20 - 4)
                self.assertTrue(at(g, sf.keep, np.arange(-9, 9, .1), 0).all())

    def test_parked_cars_leave_the_lane_and_both_sidewalks_snowy(self):
        for gap, sides in ((.8, (-5,)), (.8, (-5, 5)), (2.5, (-5, 5)), (7.5, (-5, 5))):
            with self.subTest(gap=gap, sides=sides):
                parts = [patch(-12, 12, -9, 9), wall(-9, -12, 12, 8), wall(9, -12, 12, 8)]
                for z in sides:
                    for x in np.arange(-11, 7.5, 4.5 + gap):
                        parts.extend(car(x, z))
                g, c, blocked, sf = built(join(*parts), walk(-10, 10), reach=13)
                self.assertGreater(sf.keep.sum() * g.res ** 2, 400)
                for line in (-7.3, 0, 7.3):
                    self.assertTrue(at(g, sf.keep, np.arange(-11, 11, .1), line).all())

    def test_a_street_into_a_hall_with_a_door_or_a_wide_mouth(self):
        mouths = [(w, w) for w in (6, 10, 11, 12, 13, 14, 16, 20)]
        doors = [(20, d) for d in (2.4, 4, 4.5, 5, 6, 8)]
        for width, gap in [(10, 2.4)] + mouths + doors:
            with self.subTest(width=width, gap=gap):
                half = width / 2
                parts = [patch(-12, 0, -12, 12), patch(0, 26, -half, half), patch(0, 26, -half, half, 4),
                         wall(-half, 0, 26), wall(half, 0, 26), wall(26, -half, half, swap=True)]
                if gap < width:
                    parts.extend([wall(0, -half, -gap / 2, swap=True), wall(0, gap / 2, half, swap=True)])
                g, c, _, sf = built(join(*parts), walk(-10, 22), reach=13, vary=0)
                self.assertAlmostEqual(at(g, sf.depth, -6, 0), .1)
                self.assertFalse(at(g, sf.keep, np.arange(.5, 25, .1), 0).any())
                self.assertLess((sf.keep & c.closed).sum() * g.res ** 2, 2)
                self.assertGreater(sf.keep.sum() * g.res ** 2, 250)
                row = at(g, sf.depth, np.arange(-1, .5, g.res) + g.res / 2, 0)
                self.assertLess(np.abs(np.diff(row)).max(), .013)
                self.assertLess(at(g, sf.feather, -.075, 0), .1)
                self.assertGreater(np.count_nonzero((row > .005) & (row < .095)), 6)

    def test_missing_patches_of_ceiling_in_a_closed_room(self):
        ceiling = patch(-8, 8, -5, 5, 3)
        keep = (np.floor(ceiling["x"] / 4) * 7 + np.floor(ceiling["z"] / 2.5) * 3) % 10 < 6
        s = join(patch(-8, 8, -5, 5), {k: v[keep] for k, v in ceiling.items()})
        # Without the walls the same sheets look like an open deck.
        _, _, _, deck = built(s, walk(-6, 6), reach=8)
        self.assertGreater(deck.keep.sum() * snow.RES ** 2, 150)
        s = join(s, wall(-5, -8, 8), wall(5, -8, 8), wall(-8, -5, 5, swap=True), wall(8, -5, 5, swap=True))
        g, c, _, sf = built(s, walk(-6, 6), reach=8)
        self.assertGreater((~c.closed & g.known).sum() * g.res ** 2, 25)
        self.assertFalse(sf.keep.any())
        rows = open_rows(g, c)
        self.assertGreaterEqual(len(rows), 4)
        self.assertTrue(all(r["answer"] == "unsure" for r in rows))

    def test_a_closed_room_with_half_its_ceiling_missing_in_one_piece(self):
        for a, b, fraction in ((8, 5, .5), (12, 8, .5), (15, 10, .8)):
            with self.subTest(width=2 * a, depth=2 * b):
                room = join(patch(-a, a, -b, b), patch(-a, a * (2 * fraction - 1), -b, b, 3),
                            wall(-b, -a, a), wall(b, -a, a), wall(-a, -b, b, swap=True), wall(a, -b, b, swap=True))
                g, c, _, sf = built(room, walk(2 - a, a - 2), reach=b + 3)
                self.assertGreater((~c.closed & g.known).sum() * g.res ** 2, 70)
                self.assertFalse(sf.keep.any())
                row, = open_rows(g, c)
                self.assertEqual(row["answer"], "unsure")
                self.assertEqual(c.regions[at(g, c.region, -a / 2, 0) - 1]["answer"], "indoors")
                c.override = snow.areas(g, Room, [snow.rectangle(row["corners"])], [])
                corrected = snow.surface(g, c, c.blocked)
                self.assertTrue(at(g, corrected.keep, a * fraction, 0))
                self.assertFalse(at(g, corrected.keep, -a / 2, 0))

    def test_open_sky_in_random_yards_streets_and_partial_roofs(self):
        rng = np.random.default_rng(7)
        g = snow.ground(patch(-7, 7, -5, 5), walk(-6, 6), 7)
        z, x = np.ogrid[:g.shape[0], :g.shape[1]]
        x, z = g.x0 + (x + .5) * g.res, g.z0 + (z + .5) * g.res
        floor = (abs(x) < 6.8) & (abs(z) < 4.8)
        for trial in range(120):
            with self.subTest(trial=trial):
                parts = [wall(-5, -7, 7)]
                if trial % 2:
                    parts.append(wall(5, -7, 7))
                if trial % 3 == 0:
                    parts.extend([wall(-7, -5, 5, swap=True), wall(7, -5, 5, swap=True)])
                for _ in range(rng.integers(5)):
                    a = rng.uniform(-7, 2)
                    parts.append(wall(rng.uniform(-4, 4), a, a + 4.5, rng.choice([1.1, 1.45, 2.])))
                clear = floor.copy()
                for _ in range(rng.integers(4)):
                    a, b = sorted(rng.integers(-28, 29, 2) / 4)
                    d, e = sorted(rng.integers(-20, 21, 2) / 4)
                    if a < b and d < e:
                        parts.append(patch(a, b, d, e, 4))
                        clear &= (x < a - 1.1) | (x > b + 1.1) | (z < d - 1.1) | (z > e + 1.1)
                c = snow.cover(join(*parts), g)
                sf = snow.surface(g, c, c.blocked)
                # Check detected sky and the drawn layout independently, with
                # room for rib closing and the taper beside standing objects.
                sky = floor & g.known & ~c.blocked & ~c.closed
                away = snow.ndimage.distance_transform_edt(~c.blocked) * g.res > .7
                bare = (sky | (clear & g.known)) & away & ~sf.keep
                if bare.any():
                    # Check enclosure independently of the patch labels.
                    # The outside of the drawn yard can reach any unwalled
                    # side, but cannot cross a dry roof.
                    dry = np.array([False] + [r["answer"] != "outdoors" and not r.get("openPatch")
                                              for r in c.regions])[c.region]
                    boundary = z < -4.9
                    if trial % 2:
                        boundary = boundary | (z > 4.9)
                    if trial % 3 == 0:
                        boundary = boundary | (abs(x) > 6.9)
                    walls = boundary & (abs(x) <= 7) & (abs(z) <= 5)
                    inside = snow.ndimage.binary_fill_holes(walls | dry) & ~dry
                    self.assertTrue(inside[bare].all())
                    rows = open_rows(g, c)
                    for k in np.unique(c.region[bare]):
                        self.assertGreater(k, 0)
                        self.assertTrue(c.regions[k - 1].get("openPatch"))
                        self.assertTrue((snow.ndimage.binary_dilation(c.region == k) & dry).any())
                        self.assertTrue(any(r["answer"] == "unsure" and at(g, c.region, *r["marker"]) == k
                                            for r in rows))
                        self.assertFalse(sf.keep[c.region == k].any())

    def test_open_ended_eight_meter_street_with_three_roofs(self):
        street = join(patch(-22, 22, -4, 4), wall(-4, -22, 22), wall(4, -22, 22),
                      patch(-5.5, -.5, -2.5, 1.75, 3.5), patch(11.25, 15.25, -3.5, 2, 3.5),
                      patch(.75, 11, .25, 3.5, 3.5))
        g, c, blocked, sf = built(street, walk(-18, 18), reach=14)
        self.assertFalse(open_rows(g, c))
        self.assertTrue(sf.keep[g.known & ~blocked & ~c.closed].all())

    def test_half_roofed_yard_with_and_without_an_open_side(self):
        # The roof meets two walls. Closing the opposite side should change
        # the open floor's answer without changing the roof's score.
        yard = join(patch(-22, 22, -12.5, 12.5), wall(12.5, -22, 22),
                    wall(-22, -12.5, 12.5, swap=True), wall(22, -12.5, 12.5, swap=True),
                    patch(-22, 9.25, -5.25, 12.5, 3.5))
        for closed in (False, True):
            with self.subTest(closed=closed):
                s = join(yard, wall(-12.5, -22, 22)) if closed else yard
                g, c, blocked, sf = built(s, walk(-18, 18), reach=14)
                self.assertEqual(c.regions[0]["answer"], "unsure")
                if closed:
                    self.assertFalse(sf.keep.any())
                    row, = open_rows(g, c)
                    self.assertEqual(row["answer"], "unsure")
                else:
                    sky = g.known & ~blocked & ~c.closed
                    self.assertTrue(c.outside[sky].all())
                    away = snow.ndimage.distance_transform_edt(~blocked) * g.res > .7
                    self.assertTrue(sf.keep[sky & away].all())

    def test_deck_edges_ignore_cars_and_railings(self):
        road = patch(-25, 25, -12, 12)
        deck = patch(-25, 25, -8, 8, 5)
        for kind, starts in (("empty", []), ("railings", []), ("cars", np.arange(9) * 5.3 - 24),
                             ("break", [-24, -18.7, -13.4, 4, 9.3, 14.6])):
            with self.subTest(kind=kind):
                parts = [road, deck]
                for z in (-8, 8):
                    if kind == "railings":
                        parts.append(wall(z, -25, 25, 1.1))
                    for x in starts:
                        parts.extend(car(x, z))
                g, c, _, sf = built(join(*parts), walk(-20, 20), reach=14)
                self.assertGreater((c.closed & sf.keep).sum() * g.res ** 2, 760)
                region = c.regions[at(g, c.region, 0, 0) - 1]
                self.assertEqual(region["answer"], "outdoors")
                self.assertEqual(region["wallM"], 0)

    def test_no_open_edge_at_a_range_cut_and_too_little_edge(self):
        g = snow.ground(patch(-9, 9, -8, 8), walk(), 4)
        roof = np.ones(g.search.shape, bool)
        for gap in (0, 1):
            roof[16, 28] = not gap
            _, (region,) = snow.roof_regions(g, roof, np.zeros_like(roof))
            self.assertEqual(region["answer"], "unsure")
            self.assertEqual(region["openM"], gap)
            self.assertEqual(region["wallM"], 0)
            self.assertEqual(region["score"], 1 if gap else None)

    def test_hall_captured_for_only_twelve_meters(self):
        s = join(patch(-12, 0, -12, 12), patch(0, 12, -7, 7), patch(0, 12, -7, 7, 4),
                 wall(-7, 0, 12), wall(7, 0, 12))
        g, c, _, sf = built(s, walk(-10, 8), reach=14)
        self.assertIn(c.regions[at(g, c.region, 5, 0) - 1]["answer"], ("indoors", "unsure"))
        self.assertFalse(sf.keep[c.closed].any())
        self.assertTrue(at(g, sf.keep, -4, 0))

    def test_wide_mouth_seen_from_two_meters_inside_can_be_corrected(self):
        s = join(patch(-14, 0, -12, 12), patch(0, 35, -10, 10), patch(0, 35, -10, 10, 4),
                 wall(-10, 0, 35), wall(10, 0, 35))
        g, c, _, _ = built(s, walk(-12, 2), reach=10)
        class Room:
            def to_uv(x, z):
                return x, z
        region, = snow.region_list(g, c, Room)
        c.override = snow.areas(g, Room, [], [snow.rectangle(region["corners"])])
        sf = snow.surface(g, c, c.blocked)
        self.assertTrue(at(g, sf.keep, -4, 0))
        self.assertFalse(at(g, sf.keep, 4, 0))

    def test_courtyard_inside_roofed_galleries_needs_full(self):
        s = join(patch(-12, 12, -12, 12), wall(-12, -12, 12), wall(12, -12, 12),
                 wall(-12, -12, 12, swap=True), wall(12, -12, 12, swap=True),
                 patch(-12, 12, -12, -8.5, 4), patch(-12, 12, 8.5, 12, 4),
                 patch(-12, -8.5, -12, 12, 4), patch(8.5, 12, -12, 12, 4))
        g, c, _, sf = built(s, walk(-6, 6), reach=18)
        self.assertFalse(sf.keep.any())
        yard, = open_rows(g, c)
        self.assertEqual(yard["answer"], "unsure")
        c.override = snow.areas(g, Room, [snow.rectangle(yard["corners"])], [])
        corrected = snow.surface(g, c, c.blocked)
        self.assertGreater((~c.closed & corrected.keep).sum() * g.res ** 2, 280)
        self.assertFalse(at(g, corrected.keep, 10, 0))

    def test_alleys_underpasses_and_viaducts(self):
        # A near tie between tall sides and open ends needs the director.
        for length, widths in ((12, (2.5, 3.5, 6, 10)), (16, (8, 11, 14)), (17, (18,)), (20, (18,))):
            for width in widths:
                with self.subTest(length=length, width=width):
                    a, b = length / 2, width / 2
                    end = 16 if length > 16 else a
                    s = join(patch(-16, 16, -b, b), patch(-a, a, -b, b, 5),
                             wall(-b, -end, end, 6), wall(b, -end, end, 6))
                    g, c, _, sf = built(s, walk(-14, 14), reach=13)
                    answer = c.regions[at(g, c.region, 0, 0) - 1]["answer"]
                    self.assertIn(answer, ("indoors", "unsure"))
                    if length >= 17:
                        self.assertEqual(answer, "unsure")
                    self.assertFalse(at(g, sf.keep, 0, 0))
                    self.assertTrue(at(g, sf.keep, 13, 0))

    def test_shelter_with_a_back_and_optional_sides(self):
        for sides in ([], [wall(-2, 3, 4.5, 2.5, True), wall(2, 3, 4.5, 2.5, True)]):
            s = join(patch(-7, 7, -6, 6), patch(-2, 2, 3, 4.5, 2.6), wall(4.5, -2, 2, 2.5), *sides)
            g, c, _, sf = built(s, reach=7)
            if sides:
                self.assertFalse(at(g, sf.keep, 0, 4))
            else:
                self.assertTrue(at(g, sf.keep, 0, 4))
            self.assertTrue(at(g, sf.keep, 0, 2))

    def test_deck_with_missing_ground(self):
        road = patch(-20, 20, -12, 12)
        blocks = np.random.default_rng(1).random((60, 40))
        for share in (.2, .4, .6):
            have = blocks[((road["x"] + 20) // .8).astype(int), ((road["z"] + 12) // .8).astype(int)] >= share
            s = join({k: v[have] for k, v in road.items()}, patch(5, 20, -12, 12, 4))
            g, c, blocked, sf = built(s, walk(-15, 15), reach=18)
            self.assertGreater(sf.keep[g.known & ~blocked & c.closed].mean(), .85)
            self.assertFalse(sf.keep[~g.known].any())

    def test_automatic_and_override_boundaries_round_grid_steps_and_fade_inwards(self):
        g, c, _, _ = built(patch(-7, 7, -6, 6))
        z, x = np.indices(g.shape)
        c.outside = x // 5 > z // 5 + 12
        # A diagonal drawn in 25 cm steps should have a nearly straight half-depth contour.
        share = snow.exposure(c, None)
        c.closed = ~c.outside
        np.testing.assert_array_equal(share, snow.exposure(c, 0))
        rows = np.arange(50, 150)
        crossing = np.argmax(share[rows] >= .5, axis=1)
        self.assertLessEqual(np.ptp(crossing - rows), 1)
        self.assertFalse(share[~c.outside].any())
        for inside in (False, True):
            c.outside[:] = not inside
            c.closed[:] = inside
            c.soft[:] = float(inside)
            c.override = np.where(x >= 130, int(inside), -1)
            for under in (None, int(not inside)):
                row = snow.exposure(c, under)[80]
                self.assertLess(np.abs(np.diff(row)).max(), .13)
                self.assertEqual(row[110], int(not inside))
                self.assertEqual(row[150], int(inside))
                self.assertTrue(.35 < row[136 if inside else 123] < .65)

    def test_map_and_patch_corners_use_the_same_rotated_axes(self):
        class Room:
            def to_uv(x, z):
                return z + 2, -x

            def uv_to_xz(u, v):
                return -v, u - 2

        g = snow.SimpleNamespace(x0=-5, z0=-5, shape=(200, 200))
        mask = np.zeros(g.shape, bool)
        mask[120:140, 60:80] = True
        self.assertEqual(snow.patches(g, Room, mask), [dict(areaM2=1, corners="3,1:4,2")])
        panel = np.zeros((*mask.shape, 3))
        panel[mask] = 255
        labels = []
        with mock_patch.object(snow.ImageDraw.ImageDraw, "text", lambda self, xy, text, **kw: labels.append(text)):
            image = snow.room_map(g, Room, [("Depth", panel)])
        region = dict(id="R7", marker=[3.5, 1.5])
        with mock_patch.object(snow.ImageDraw.ImageDraw, "text", lambda self, xy, text, **kw: labels.append(text)):
            snow.room_map(g, Room, [("Height", panel), ("Cover", panel)], [region])
        self.assertEqual(labels.count("R7"), 1)
        self.assertIn("U5", labels)
        self.assertIn("V-5", labels)
        # U starts at -3 and V at -5. The center of the patch is (3.5, 1.5).
        self.assertEqual(image.getpixel((48 + 130, 52 + 130)), (255, 255, 255))

    def test_room_rectangles_override_shelter_and_dry_wins_for_floor_and_caps(self):
        s = join(patch(-9, 9, -7, 7), patch(-9, 9, -7, 7, 4),
                 patch(-4, 4, 1, 2, .8, step=.03))
        g, c, blocked, _ = built(s)
        class Room:
            def to_uv(x, z):
                return z + 2, -x
        c.override = snow.areas(g, Room, [snow.rectangle("5,3:1,-3")], [snow.rectangle("1,0:5,2")])
        for under in (None, 0, 1):
            sf = snow.surface(g, c, blocked, under=under, vary=0)
            np.testing.assert_allclose(at(g, sf.depth, [-1, 1, 4], 0), [0, .1, .1 if under else 0])
            top = snow.caps(s, g, c, np.ones(g.shape), under=under).pos
            self.assertTrue((top[:, 0] > 0).any())
            self.assertFalse(((top[:, 0] > -2) & (top[:, 0] < 0)).any())


class Surface(Timed):
    def test_deep_snow_at_a_drift_fits_the_films_601_groups(self):
        g, c, blocked, _ = built(patch(-4, 4, -3, 3), reach=3)
        x = g.x0 + (np.indices(g.shape)[1] + .5) * g.res
        g.h = g.raw = np.where(x >= 0, .16, 0.)
        depth = .4
        sf = snow.surface(g, c, blocked, depth=depth)
        # Prescribe maximum banking across the step. Even the lower top now
        # exceeds 600 mm where the drift has raised its support.
        sf.depth[sf.keep] = 1.5 * depth
        self.assertGreater((sf.ground + sf.depth - g.h)[sf.keep & (x < 0)].max(), .61)
        out = snow.floor_splats(g, sf, np.ones(g.shape))
        self.assertGreaterEqual(out.rise.min(), 0)
        self.assertLessEqual(out.rise.max(), .6)
        groups = np.bincount(np.floor(out.rise * 1000).astype(int))
        self.assertLessEqual(len(groups), 601)
        self.assertEqual(groups.sum(), len(out.pos))

    def test_clearance_on_both_grids_and_through_growth_and_melt(self):
        # Prescribe the measured cells directly so even a 1 m edge has known ground on both sides.
        g, c, blocked, _ = built(patch(-4, 4, -3, 3), reach=3)
        x = g.x0 + (np.indices(g.shape)[1] + .5) * g.res
        cases = {f"step {cm}": np.where(x >= 0, cm / 100, 0.) for cm in (15, 20, 30, 40, 50, 100)}
        cases.update({f"stone {cm}": np.where((x >= 0) & (x < cm / 100), .15, 0.) for cm in (25, 30)})
        cases["stairs"] = np.clip(np.floor(x / .30) + 4, 0, 8) * .16
        for name, heights in cases.items():
            g.h = g.raw = heights
            for depth in (.05, .10, .20):
                with self.subTest(name=name, depth=depth):
                    sf = snow.surface(g, c, blocked, depth=depth, vary=0, steps=feet(-2.5, 3, .6),
                                      tires=[((-3, -.75), (3, -.75))])
                    rise = sf.ground - g.h
                    self.assertGreaterEqual(rise[sf.keep].min(), 0)
                    self.assertLessEqual(rise.max(), min(.02, depth * .2) + 1e-9)
                    if name == "step 15" and depth == .10:
                        # The rise extends onto the road beyond the final rounding blur.
                        self.assertGreater(at(g, rise, -.325, 0), .012)
                    f = sf.fine
                    iz, ix = np.nonzero(f.keep)
                    ground = at(g, g.h, f.x0 + (ix + .5) * snow.FINE, f.z0 + (iz + .5) * snow.FINE)
                    self.assertTrue((f.ground[f.keep] >= ground).all())
                    self.assertTrue((f.top[f.keep] > ground).all())
                    out = snow.floor_splats(g, sf, np.ones(g.shape))
                    self.assertGreaterEqual(out.normal[:, 1].min(), 1 / 3)
                    px, y, pz = out.pos.T
                    floor = at(g, g.h, px, pz)
                    self.assertTrue((y > floor).all())
                    np.testing.assert_allclose(y - out.rise, floor, atol=1e-9)
                    for w in (.05, .1, .25, .5, 1):
                        self.assertTrue((y - (1 - w) * out.rise > floor).all())

    def test_step_side_is_covered_across_tracks_prints_and_grid_joins(self):
        g, c, blocked, _ = built(patch(-4, 4, -3, 3), reach=3)
        x = g.x0 + (np.indices(g.shape)[1] + .5) * g.res
        g.h = g.raw = np.where(x >= 0, .16, 0.)
        # A shoe center and both wheels cross the riser. Include the ends of the fine strip.
        prints = feet(-2.7, 3, .6)
        tires = [((-3, -.75), (3, -.75))]
        along = lambda x, z: (np.abs(x) < .015) & (np.abs(z) < 2.4)

        def check_sides(grid, res, top, keep, zone=None):
            ones = np.ones_like(top)
            count = 0
            for side in snow._sides(g, grid, res, keep, top, ones, ones, zone):
                x, y, z = side.pos.T
                # Fine centers may be clamped half a square into the low tread.
                # Round toward the high tread to recover the intended shared edge.
                across = side.normal[:, 0] != 0
                dx, dz = -.25 * np.sign(side.normal[:, [0, 2]].T)
                ix = np.rint((x - grid.x0) / res + dx - .5 - .5 * across).astype(int)
                iz = np.rint((z - grid.z0) / res + dz - 1 + .5 * across).astype(int)
                high = np.maximum(top[iz, ix], top[iz + ~across, ix + across])
                base = at(g, g.h, x, z)
                vertical = np.sqrt((1 - side.normal[:, 1] ** 2) * side.wide ** 2
                                   + side.normal[:, 1] ** 2 * side.thin ** 2)
                self.assertTrue((y + vertical <= high + 1e-9).all())
                self.assertTrue((y - vertical >= base - 1e-9).all())
                count += along(x, z).sum()
            return count

        for name, options in (("plain", {}), ("prints", dict(steps=prints)),
                              ("both", dict(steps=prints, tires=tires))):
            with self.subTest(name=name):
                sf = snow.surface(g, c, blocked, vary=0, **options)
                out = snow.floor_splats(g, sf, np.ones(g.shape))
                count = check_sides(g, g.res, sf.ground + sf.depth, sf.keep, sf.zone)
                points = side_samples(g, g.res, sf.ground + sf.depth, sf.keep & ~sf.zone, along)
                if sf.fine is not None:
                    f = sf.fine
                    count += check_sides(f, snow.FINE, f.top, f.keep)
                    fine = side_samples(f, snow.FINE, f.top, f.keep, along)
                    self.assertGreater(len(fine), 1000)
                    # A fine face can be 1 cm from the true edge of the measured tread.
                    edge = fine.copy()
                    edge[:, 0] = 0
                    points = np.vstack([points, fine, edge])
                self.assertGreater(len(points), 10000)
                # Five rows per 5 cm, or eight per 2 cm including the pressed edges.
                self.assertLessEqual(count / 4.8, 100 if sf.fine is None else 400)
                self.assertEqual(uncovered(out, points), 0)

    def test_an_isolated_bad_vote_does_not_raise_a_drift_on_flat_road(self):
        g, _, _, _ = built(patch(-4, 4, -3, 3), reach=3)
        g.h[70:74, 130:134] = .18
        support = snow.drift_ground(g)
        np.testing.assert_allclose(support, g.h, atol=1e-9)

    def test_low_object_keeps_its_cap_on_a_plane_ramp_clean_step_and_stairs(self):
        for height in (lambda x, z: 0 * x, lambda x, z: .22 * x, lambda x, z: np.where(x > 0, .15, 0.),
                       lambda x, z: np.floor(x / .30) * .16):
            route = walk()
            route[:, 1] += height(route[:, 0], 0)
            road = patch(-5, 5, -4, 4, height, step=.03)
            y = height(-.2, 0) + .24
            obj = patch(-.3, -.1, 1, 1.3, y, step=.02)
            scan = join(road, obj)
            g, c, _, sf = built(scan, route, reach=4)
            caps = snow.caps(scan, g, c, np.ones(g.shape), fragments=sf.fragments)
            x, top, z = caps.pos.T
            self.assertTrue(((x > -.3) & (x < -.1) & (z > 1) & (z < 1.3) & (top > y)).any())

    def test_snow_bridges_a_broken_curb_without_caps_or_exposed_road(self):
        s = patch(-6, 6, -4, 5, lambda x, z: np.where(z > 1 + .18 * x, .15, 0.), step=.03)
        x, cross = s["x"], s["z"] - 1 - .18 * s["x"]
        # Alternate clusters of bad returns on the lip, with holes between them.
        bad = (abs(cross) < .11) & (abs(x - np.round(x)) < .10)
        s["h"][bad] += np.where(np.round(x[bad]) % 2 == 0, .19, -.17)
        hole = np.hypot(x - np.floor(x) - .5, cross) < .21
        s = {k: v[~hole] for k, v in s.items()}
        g, c, _, sf = built(s, vary=0)
        z, x = np.indices(g.shape)
        x, z = g.x0 + (x + .5) * g.res, g.z0 + (z + .5) * g.res
        cross = z - 1 - .18 * x
        strip = (abs(x) < 4) & (abs(cross) < .8)
        self.assertTrue(g.filled[strip].any())
        self.assertTrue(sf.keep[strip].all())
        top = sf.ground + sf.depth
        self.assertLessEqual(top[strip].max(), .255)
        self.assertGreaterEqual(top[strip & (cross > 0)].min(), .18)
        slope = np.hypot(*np.gradient(top, g.res))
        # Covering a sharp riser with only 2 cm of drift forces a steeper lip.
        self.assertLess(slope[strip].max(), 1.7)
        self.assertLess(slope[strip & (abs(cross) > .25)].max(), .4)
        self.assertTrue((sf.ground[strip] >= g.h[strip]).all())
        np.testing.assert_allclose(top[strip & (abs(cross) > .7)],
                                   np.where(cross[strip & (abs(cross) > .7)] > 0, .25, .10), atol=.01)

        light = np.ones(g.shape)
        floor = snow.floor_splats(g, sf, light)
        x, y, z = floor.pos.T
        held = np.zeros(g.shape, bool)
        held[((z - g.z0) / g.res).astype(int), ((x - g.x0) / g.res).astype(int)] = True
        self.assertTrue(held[strip].all())
        inside = at(g, strip, x, z)
        self.assertGreater((y - np.where(z > 1 + .18 * x, .15, 0))[inside].min(), .03)
        self.assertFalse(len(snow.caps(s, g, c, light).pos))
        # The same bad returns on the opposite side of the walk must trigger the same rule.
        reverse = dict(s, x=-s["x"], z=-s["z"])
        g, c, _, sf = built(reverse, vary=0)
        self.assertLessEqual((sf.ground + sf.depth)[sf.keep].max(), .255)
        self.assertFalse(len(snow.caps(reverse, g, c, light, fragments=sf.fragments).pos))

    def test_drift_preserves_indoor_unsure_and_outdoor_masks(self):
        s = patch(-6, 6, -4, 5, lambda x, z: np.where(z > 1, .15, 0.))
        g = snow.ground(s, walk(), 6)
        c = snow.cover(s, g)
        # Put the same step through all three verdicts.
        x = g.x0 + (np.indices(g.shape)[1] + .5) * g.res
        c.region = np.where(x < -2, 1, np.where(x > 2, 2, 0))
        c.regions = [dict(answer="indoors"), dict(answer="unsure")]
        c.closed = c.region > 0
        c.outside = ~c.closed
        before = [a.copy() for a in (g.h, g.known, c.region, c.outside, c.blocked)]
        with mock_patch.object(snow, "drift_ground", lambda ground, h: ground.h):
            original = snow.surface(g, c, c.blocked, steps=feet())
        sf = snow.surface(g, c, c.blocked, steps=feet())
        self.assertGreater(np.max(abs(sf.ground - g.h)), .015)
        for expected, actual in zip(before, (g.h, g.known, c.region, c.outside, c.blocked)):
            np.testing.assert_array_equal(expected, actual)
        np.testing.assert_array_equal(sf.keep, original.keep)
        np.testing.assert_array_equal(sf.fine.keep, original.fine.keep)
        self.assertFalse(sf.keep[c.region > 0].any())

    def test_prints_are_pressed_and_the_depth_stays_within_bounds(self):
        g, c, blocked, sf = built(patch(-8, 8, -7, 7), steps=feet())
        self.assertGreater(len(sf.prints), 4)
        thick = sf.fine.top - sf.fine.ground
        # The heel's middle: the print's own center lies on the arch, which a shoe presses less.
        for x, z, dx, dz in sf.prints:
            i = lambda a, b: (int((b - sf.fine.z0) / snow.FINE), int((a - sf.fine.x0) / snow.FINE))
            floor = thick[i(x - 0.09 * dx, z - 0.09 * dz)]
            around = thick[i(x - 0.3 * dz, z + 0.3 * dx)]
            self.assertGreater(around - floor, 0.05)
        self.assertGreaterEqual(thick[sf.fine.keep].min(), 0)
        self.assertLessEqual(thick[sf.fine.keep].max(), 0.15 + 1e-9)
        self.assertGreaterEqual(sf.depth[sf.keep].min(), 0)
        self.assertLessEqual(sf.depth.max(), 0.15 + 1e-9)

    def test_the_two_grids_share_one_mask_and_one_height(self):
        s = patch(-8, 8, -7, 7, lambda x, z: np.where(z > 0.6, 0.15, 0.0), step=0.04)
        g, c, blocked, sf = built(s, steps=feet())
        f = sf.fine
        iz, ix = np.nonzero(f.keep)
        x, z = f.x0 + (ix + 0.5) * snow.FINE, f.z0 + (iz + 0.5) * snow.FINE
        self.assertTrue(at(g, sf.keep & sf.zone, x, z).all())
        # Every 5 cm square in the zone holds 2 cm splats, so none is missed at the join.
        held = np.zeros_like(sf.zone)
        held[((z - g.z0) / g.res).astype(int), ((x - g.x0) / g.res).astype(int)] = True
        np.testing.assert_array_equal(held, sf.keep & sf.zone)
        outside = snow.ndimage.distance_transform_edt(sf.zone) * g.res
        rim = at(g, outside, x, z) <= g.res * 1.5
        # Both grids sit on the same tread. Only thickness interpolates across a riser.
        step = np.abs(f.top[iz, ix] - at(g, sf.ground, x, z) - snow.sample(g, sf.depth, x, z))[rim]
        self.assertGreater(len(step), 100)
        self.assertLess(step.max(), 0.003)

    def test_deck_over_an_open_street_and_enclosed_room(self):
        road = patch(-7, 7, -6, 6)
        table = patch(-1, 0, 1, 2, 0.8, step=0.03, seed=7)
        for extent, outside in ((1.0, True), (7.0, False)):
            s = join(road, table, patch(-7, extent, -6, 6, 5, seed=2))
            g, c, blocked, sf = built(s, reach=5, vary=0)
            self.assertEqual(at(g, sf.keep, [-2], [0])[0], outside)
            self.assertEqual(len(snow.caps(s, g, c, np.ones(g.shape)).pos) > 0, outside)
            if outside:
                self.assertAlmostEqual(at(g, sf.depth, [-2], [0])[0], 0.1)
            else:
                self.assertFalse(sf.keep.any())
                self.assertTrue(snow.surface(g, c, blocked, under=1).keep.any())

    def test_shelter_thins_to_a_third_without_a_step(self):
        s = join(patch(-9, 9, -7, 7), patch(-9, 0, -7, 7, 5.0, seed=1))
        g, c, blocked, sf = built(s, reach=6, under=1 / 3, vary=0.0)
        self.assertAlmostEqual(at(g, sf.depth, [-3.0], [0.0])[0], 0.1 / 3, delta=0.002)
        self.assertAlmostEqual(at(g, sf.depth, [3.0], [0.0])[0], 0.1, delta=0.002)
        row = at(g, sf.depth, np.arange(-3, 3, g.res) + 0.01, np.zeros(120))
        self.assertLess(np.abs(np.diff(row)).max(), 0.004)

    def test_no_snow_at_all_under_a_roof_when_asked(self):
        s = join(patch(-9, 9, -7, 7), patch(-9, 0, -7, 7, 5.0, seed=1))
        table = patch(-4, -3, 1, 2, 0.8, step=0.03, seed=7)
        s = join(s, table)
        g, c, blocked, sf = built(s, reach=6, under=0.0)
        self.assertFalse(at(g, sf.keep, [-3.0], [0.0])[0])
        self.assertTrue(at(g, sf.keep, [3.0], [0.0])[0])
        self.assertEqual(len(snow.caps(s, g, c, np.ones(g.h.shape), under=0.0).pos), 0)

    def test_without_prints_only_their_strip_changes(self):
        s = patch(-8, 8, -7, 7)
        a, b = built(s, steps=feet()), built(s, steps=None)
        self.assertFalse(b[3].zone.any())
        np.testing.assert_array_equal(a[3].depth, b[3].depth)
        out = [snow.floor_splats(r[0], r[3], np.ones(r[0].h.shape)) for r in (a, b)]
        far = [o.pos[np.abs(o.pos[:, 2]) > 2.0] for o in out]
        np.testing.assert_array_equal(*far)

    def test_tire_tracks_are_pressed_to_a_centimeter_in_two_bands(self):
        g, c, blocked, sf = built(patch(-8, 8, -7, 7), tires=[((-3, 2), (3, 2))])
        f = sf.fine
        thick = np.where(f.keep, f.top - f.ground, np.nan)
        iz = lambda z: int((z - f.z0) / snow.FINE)
        ix = slice(int((-2 - f.x0) / snow.FINE), int((2 - f.x0) / snow.FINE))
        for z in (1.25, 2.75):
            self.assertLess(np.nanmedian(thick[iz(z), ix]), 0.03)
            self.assertAlmostEqual(np.nanmin(thick[iz(z), ix]), 0.01, delta=0.002)
        self.assertGreater(np.nanmedian(thick[iz(1.55), ix]), 0.07)

    def tone(self, splats, x, z, radius=0.03):
        """Mean brightness of the snow around a point."""
        near = np.hypot(splats.pos[:, 0] - x, splats.pos[:, 2] - z) < radius
        self.assertTrue(near.any(), (x, z))
        return splats.rgb[near].mean()

    def test_prints_and_tracks_are_darker_than_the_snow_beside_them(self):
        # Splats have no lighting, so a print without shade of its own cannot be seen.
        g, c, blocked, sf = built(patch(-8, 8, -7, 7), steps=feet(), tires=[((-3, 3), (3, 3))], vary=0.0)
        out = snow.floor_splats(g, sf, np.ones(g.h.shape))
        self.assertGreater(len(sf.prints), 4)
        for x, z, dx, dz in sf.prints:
            heel = self.tone(out, x - 0.09 * dx, z - 0.09 * dz)
            beside = self.tone(out, x - 0.3 * dz, z + 0.3 * dx)
            self.assertLess(heel, 0.92 * beside)
        for x in np.arange(-2, 2.1, 0.5):
            for z in (2.25, 3.75):
                ratio = self.tone(out, x, z, 0.08) / self.tone(out, x, 3.0, 0.08)
                self.assertTrue(.50 < ratio < .85, ratio)

    def test_prints_run_beside_the_walk_and_point_along_it(self):
        s = patch(-8, 8, -7, 7)
        for way in (1, -1):
            g, c, blocked, sf = built(s, steps=feet() * [way, 1], vary=0.0)
            self.assertGreater(len(sf.prints), 4)
            side = sf.prints[:, 1] * way
            self.assertGreater(side.min(), 0.3)
            self.assertLess(side.max(), 0.6)
            self.assertAlmostEqual(side.mean(), 0.45, delta=0.03)
            self.assertGreater(np.ptp(side), 0.15)  # Left and right foot.
            f = sf.fine
            pressed = np.maximum(f.flat - (f.top - f.ground), 0)
            iz, ix = np.nonzero(pressed)
            x, z = f.x0 + (ix + 0.5) * snow.FINE, f.z0 + (iz + 0.5) * snow.FINE
            toe = heel = 0
            for px, pz, _, _ in sf.prints:
                along = np.where(np.abs(z - pz) < 0.08, (x - px) * way, 9.0)
                toe += pressed[iz, ix][(along > 0.03) & (along < 0.12)].sum()
                heel += pressed[iz, ix][(along > -0.12) & (along < -0.03)].sum()
            self.assertGreater(toe, 1.15 * heel)  # A shoe is widest at the ball of the foot.

    def test_a_tire_leaves_its_tread(self):
        g, c, blocked, sf = built(patch(-8, 8, -7, 7), tires=[((-3, 2), (3, 2))], vary=0.0)
        f = sf.fine
        row = (f.top - f.ground)[int((1.25 - f.z0) / snow.FINE), int((-2 - f.x0) / snow.FINE):int((2 - f.x0) / snow.FINE)]
        self.assertGreater(np.ptp(row), 0.012)
        high = row > (row.min() + row.max()) / 2
        self.assertGreaterEqual((np.diff(high.astype(int)) == 1).sum(), 20)  # One lug every 16 cm over 4 m.

    def test_snow_runs_out_at_bare_ground_and_banks_against_a_pole(self):
        s = join(patch(-7, 7, -5, 2), column(-2, -1.5, 0, 3))
        g, c, blocked, sf = built(s, reach=4.5, vary=0.0)
        for x in np.arange(-2, 2.1, 0.5):
            column_ = int((x - g.x0) / g.res)
            last = np.flatnonzero(g.known[:, column_]).max()
            self.assertLess(sf.depth[last, column_], 0.04)
            self.assertGreater(sf.depth[last - 6, column_], 0.09)
        far = snow.ndimage.distance_transform_edt(~blocked) * g.res
        self.assertGreater(sf.depth[sf.keep & (far < 0.09)].mean(), 0.115)
        self.assertAlmostEqual(at(g, sf.depth, [1.0], [-1.0])[0], 0.1, delta=0.002)

    def test_snow_thins_out_before_the_end_of_its_range(self):
        g, c, blocked, sf = built(patch(-9, 9, -8, 8), reach=5, vary=0.0, depth=0.3)
        ring = lambda a, b: sf.depth[(g.dist > a) & (g.dist < b)]
        self.assertGreater(ring(1, 3.9).min(), 0.295)
        self.assertLess(ring(4.4, 4.6).max(), 0.2)
        self.assertLess(ring(4.9, 5).max(), 0.02)
        out = snow.floor_splats(g, sf, np.ones(g.h.shape))
        self.assertGreater(out.op.min(), 0.05)  # Fainter splats cost as much and cannot be seen.
        self.assertGreater(np.median(out.op), 0.94)

    def test_a_steep_side_is_closed_with_more_splats_on_its_plane(self):
        ramp = lambda x, z: np.clip(x, 0, 4) * 0.8
        route = walk()
        route[:, 1] += ramp(route[:, 0], 0)
        g, c, blocked, sf = built(patch(-7, 7, -5, 5, ramp, step=0.04), route, reach=4, vary=0.0)
        out = snow.floor_splats(g, sf, np.ones(g.h.shape))
        there = lambda a, b: (out.pos[:, 0] > a) & (out.pos[:, 0] < b) & (np.abs(out.pos[:, 2]) < 2)
        self.assertAlmostEqual(there(1, 3).sum() / there(-3, -1).sum(), 2, delta=0.1)
        p = out.pos[there(1, 3)]
        self.assertLess(np.abs(p[:, 1] - 0.8 * p[:, 0] - 0.1).max(), 0.03)
        spread = np.sort(p[:, 0] % 0.05)
        self.assertGreater(np.ptp(spread), 0.02)

    def test_a_cap_under_cover_is_as_thin_as_the_floor_there(self):
        tops = [patch(x, x + 1, 1, 2, 0.8, step=0.03, seed=7) for x in (-4, 3)]
        s = join(patch(-9, 9, -7, 7), patch(-9, 0, -7, 7, 5.0, seed=1), *tops)
        g = snow.ground(s, walk(), 6)
        k = snow.caps(s, g, snow.cover(s, g), np.ones(g.h.shape), under=1 / 3)
        rise = [k.pos[side, 1].max() - 0.8 for side in (k.pos[:, 0] < 0, k.pos[:, 0] > 0)]
        self.assertAlmostEqual(rise[1], 0.06, delta=0.006)
        self.assertAlmostEqual(rise[0], 0.02, delta=0.006)

    def test_only_prints_that_lie_on_snow_are_counted(self):
        # A strip of bare ground, too wide to close, runs where every print would fall.
        s = patch(-8, 8, -7, 7)
        bare = {k: v[np.abs(s["z"] - 0.45) > 0.4] for k, v in s.items()}
        g, c, blocked, sf = built(bare, steps=feet())
        self.assertGreater(len(sf.prints), 4)
        self.assertEqual(sf.pressed, 0)
        g, c, blocked, sf = built(s, steps=feet())
        self.assertEqual(sf.pressed, len(sf.prints))

    def test_a_table_top_gets_a_cap_and_its_underside_and_a_wall_do_not(self):
        top = patch(-1, 0, 1, 2, 0.8, step=0.03, seed=7)
        underside = patch(-1, 0, 1, 2, 0.74, step=0.03, seed=8)
        wall = column(2, 1.5, 0, 1.2, radius=0.3, n=9000)
        s = join(patch(-5, 5, -3, 3), top, underside, wall)
        g, c, blocked, sf = built(s, reach=5)
        k = snow.caps(s, g, c, np.ones(g.h.shape))
        self.assertGreater(len(k.pos), 100)
        self.assertTrue((k.pos[:, 1] >= 0.79).all())
        self.assertTrue(((k.pos[:, 0] > -1.15) & (k.pos[:, 0] < 0.15)).all())

    def test_shadow_retains_ground_variation_without_turning_white(self):
        s = patch(-8, 8, -7, 7)
        s["rgb"][s["x"] < 0] = 0.13
        s["rgb"][s["x"] < -4] = 0.08
        g = snow.ground(s, walk(), 6)
        dark, lit, sun = at(g, snow.daylight(g), [-5.5, -2, 4], [0, 0, 0])
        self.assertGreater(lit - dark, 0.08)
        self.assertLess(lit, 0.75 * sun)

    def test_fading_ragged_edge_over_missing_ground(self):
        s = patch(-8, 8, -8, 8)
        good = s["z"] < 6 + 0.35 * np.sin(6 * s["x"])
        g, c, blocked, sf = built({k: v[good] for k, v in s.items()}, reach=9, vary=0)
        out = snow.floor_splats(g, sf, np.ones(g.shape))
        dist = at(g, snow.ndimage.distance_transform_edt(g.known) * g.res, out.pos[:, 0], out.pos[:, 2])
        near = (out.pos[:, 2] > 5) & (dist <= 0.16)
        self.assertTrue(near.any())
        self.assertLess(out.op[near].mean(), 0.4)
        self.assertGreater(out.op[np.abs(out.pos[:, 2]) < 3].mean(), 0.9)

    def test_optional_relief_is_local_and_does_not_change_the_surface(self):
        g, _, _, sf = built(patch(-8, 8, -7, 7), tires=[((-3, 2), (3, 2))], vary=0)
        before = snow.floor_splats(g, sf, np.ones(g.shape))
        after = snow.floor_splats(g, sf, np.ones(g.shape), relief=1)
        for field in ("pos", "normal", "wide", "thin", "op", "rise"):
            np.testing.assert_array_equal(getattr(before, field), getattr(after, field))
        x, _, z = before.pos.T
        pressed = (abs(x) < 2) & (abs(z - 1.25) < .02)
        self.assertLess(after.rgb[pressed].mean(), before.rgb[pressed].mean() * .8)
        # Outside the ruts and the reach fade (which also creates a local step).
        undisturbed = (abs(x) < 2) & (z < -2) & (z > -4)
        self.assertGreater(undisturbed.sum(), 1000)
        np.testing.assert_array_equal(before.rgb[undisturbed], after.rgb[undisturbed])

    def test_tire_contrast_across_a_walking_view(self):
        g, c, blocked, sf = built(patch(-8, 8, -7, 7), tires=[((-3, 2), (3, 2))], vary=0)
        out = snow.floor_splats(g, sf, np.ones(g.shape))
        x, _, z = out.pos.T
        # Average each 2 cm strip once, so extra splats on steep banks cannot bias the result.
        def strip(z0):
            return out.rgb[(abs(x) < 2) & (abs(z - z0) < .01)].mean()
        for center in (1.25, 2.75):
            beside = strip(center + .4)
            deficit = 1 - np.mean([strip(center + d) for d in np.arange(-.08, .09, .02)]) / beside
            self.assertTrue(.20 < deficit < .4, deficit)
            for side in (-1, 1):
                self.assertLess(strip(center), strip(center + side * .08) - .05)
                self.assertLess(strip(center + side * .08), strip(center + side * .16) - .05)
            f = sf.fine
            row = f.tire[int((center + .1 - f.z0) / snow.FINE)]
            self.assertGreater(row[row > 0].std(), .06)
        self.assertGreater(out.rgb[(abs(x) < 2) & (abs(z - 2) < .05)].mean(), 1.4 * strip(1.25))

    def test_a_short_shadow_survives_in_the_middle_of_shade(self):
        s = patch(-8, 8, -7, 7, rgb=.50)
        s["rgb"][s["x"] < 0] = .28
        s["rgb"][abs(s["x"] + 3) < .22] = .21
        g = snow.ground(s, walk(), 6)
        light = snow.daylight(g)
        self.assertGreater(at(g, light, -4, 0) - at(g, light, -3, 0), .14)

    def test_a_gap_inside_the_road_does_not_make_a_wide_halo(self):
        s = patch(-12, 12, -12, 12)
        hole = np.hypot(s["x"], s["z"] - 7) < .55
        g, _, _, sf = built({k: v[~hole] for k, v in s.items()}, reach=11)
        self.assertFalse(at(g, g.known, 0, 7))
        self.assertEqual(at(g, sf.feather, .65, 7), 1)

    def test_paint_does_not_brighten_the_snow_and_shade_dims_it(self):
        s = patch(-8, 8, -7, 7)
        s["rgb"][s["x"] < 0] *= 0.4
        plain = snow.daylight(snow.ground(s, walk(), 6))
        g = snow.ground(s, walk(), 6)
        self.assertLess(at(g, plain, [-3.0], [0.0])[0], 0.75 * at(g, plain, [3.0], [0.0])[0])
        striped = {k: v.copy() for k, v in s.items()}
        striped["rgb"][(striped["x"] > 0) & (np.floor(striped["x"] / 0.4) % 2 == 0)] = 0.98
        g2 = snow.ground(striped, walk(), 6)
        self.assertLess(at(g2, snow.daylight(g2), [3.0], [0.0])[0], 1.1 * at(g, plain, [3.0], [0.0])[0])


@unittest.skipUnless(os.environ.get("SNOW_SCAN_DATA"), "set SNOW_SCAN_DATA to the two near_walk archives")
class RealWalks(Timed):
    # Keep captures out of the repo. Each npz contains **near_walk(..., 25), route and steps from read_walk.
    limit = 600

    def scan(self, name):
        with np.load(Path(os.environ["SNOW_SCAN_DATA"]) / name) as archive:
            s = dict(archive)
        route, steps = s.pop("route"), s.pop("steps")
        return s, route, steps

    def test_chambers_street(self):
        s, route, steps = self.scan("c.npz")
        self.assertEqual(len(route), 926)
        g, c, _, sf = built(s, route, 25, steps)
        self.assertFalse(sf.keep.any())
        self.assertFalse(len(snow.caps(s, g, c, np.ones(g.shape)).pos))
        rows = open_rows(g, c)
        self.assertGreater(sum(row["areaM2"] for row in rows), 40)
        self.assertTrue(all(row["answer"] == "unsure" for row in rows))

    def test_queensboro_plaza(self):
        s, route, steps = self.scan("q.npz")
        self.assertEqual(len(route), 779)
        center, along, across = np.array([9.4, 1.33]), np.array([.7034, -.7108]), np.array([.7108, .7034])
        tires = [(center - 14 * along + 5 * across, center + 10 * along + 5 * across)]
        cases = [(0, 778, 25), (0, 299, 25), (0, 399, 25), (250, 778, 25), (300, 778, 25),
                 (350, 778, 25), (450, 778, 25), (0, 778, 15), (0, 778, 20), (300, 778, 15), (300, 778, 10)]
        for start, end, reach in cases:
            with self.subTest(start=start, end=end, reach=reach):
                full = (start, end, reach) == cases[0]
                g, c, blocked, sf = built(s, route[start:end + 1], reach, steps if full else None,
                                          tires=tires if full else [])
                covered = c.closed & g.known
                self.assertGreater((sf.keep & covered).sum() / covered.sum(), .92)
                share = sf.keep[covered & ~blocked].mean()
                if full:
                    baseline = share
                self.assertAlmostEqual(share, baseline, delta=.1 * baseline)
                self.assertTrue(sf.keep[g.dist < .025].all())
                # Both the car-side patch and the near-walk hole at U -5, V 15.
                for u, v in ((-9.4, 11.4), (-5, 15)):
                    point = center + u * along + v * across
                    self.assertTrue(at(g, sf.keep, *point))
                    self.assertGreater(at(g, sf.depth, *point), .07)
                if not full:
                    continue
                z, x = np.ogrid[:g.shape[0], :g.shape[1]]
                x, z = g.x0 + (x + .5) * g.res - center[0], g.z0 + (z + .5) * g.res - center[1]
                u, v = (x * axis[0] + z * axis[1] for axis in (along, across))
                light = snow.daylight(g)
                mid = (abs(u + 3) < 2) & (abs(v - 5) < 2) & sf.keep
                self.assertGreater(light[mid].std(), .06)
                self.assertLess(abs(light[mid & (g.lum > .6)].mean() - light[mid & (g.lum <= .6)].mean()), .05)
                curb = (abs(u) < 10) & (abs(v + 7) < 3)
                self.assertLess((curb & (~sf.keep | (sf.feather < .53))).sum() * g.res ** 2, 2)
                out = snow.floor_splats(g, sf, light)
                p = out.pos[:, [0, 2]] - center
                inside = (p @ along > -6) & (p @ along < 3)
                offset, tone = p[inside] @ across - 5, out.rgb[inside].mean(1)
                def band(d):
                    return np.mean([tone[abs(offset - side * (.75 + d + a)) < .01].mean()
                                    for side in (-1, 1) for a in np.arange(-.08, .09, .02)])
                self.assertTrue(.15 < 1 - band(0) / band(.45) < .35)


class Tool(Timed):
    """The command itself, in a small made-up project."""
    limit = 9 * LIMIT  # No test here runs the tool more than eight times, and each run has a limit of its own.

    def project(self, scene=None, h=0.0, roof=False, layout=None):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        if layout:
            capture = root if layout == "beside" else root / "capture"
            capture.mkdir(exist_ok=True)
            root = root / "film"
        for d in ("tools/out", "src", "public"):
            (root / d).mkdir(parents=True)
        for name in ("snowbuild.py", "scene.py", "scanin.py"):
            shutil.copy2(TOOLS / name, root / "tools" / name)
        cfg = dict(scale=1.0, rot=[0, 0, 0], floor=0.0)
        cfg.update(scene or {})
        scan = capture / "scan.ply" if layout else root / "public/scene.ply"
        cfg["ply"] = scan.as_posix()
        (root / "src/scene.json").write_text(json.dumps(cfg), encoding="utf-8")
        turn = self.turn(cfg)
        s = patch(-7, 7, -6, 6, h, step=0.05)
        if roof:
            s = join(s, patch(-7, 7 if roof == "all" else 0, -6, 6, 5.0, step=0.05, seed=1))
        if roof == "room":
            s = join(s, wall(-4, -5, 5), wall(4, -5, 5), wall(-5, -4, 4, swap=True),
                     wall(5, -4, 4, swap=True), patch(2, 3, 1, 2, .8, step=.03))
        world = np.column_stack([s["x"], s["h"] + cfg["floor"], s["z"]])
        rows = np.zeros((len(world), 14), "<f4")
        rows[:, :3] = world @ turn / cfg["scale"]
        rows[:, 3:6] = (s["rgb"] - 0.5) / SH_C0
        rows[:, 6] = np.log(9)
        rows[:, 7:10] = np.log(np.array([0.035, 0.004, 0.035]) / cfg["scale"])
        quat = snow.Rotation.from_matrix(turn.T).as_quat()
        rows[:, 10:] = quat[[3, 0, 1, 2]]
        head = "ply\nformat binary_little_endian 1.0\nelement vertex %d\n%send_header\n" % (
            len(rows), "".join(f"property float {f}\n" for f in FIELDS))
        scan.write_bytes(head.encode() + rows.tobytes())
        if layout:
            (root / "public/scene.ply").hardlink_to(scan)
        frames = [dict(x=x, y=y, z=z) for x, y, z in walk()]
        (root / "tools/out/timeline.json").write_text(json.dumps(dict(
            perFrame=frames, steps=[dict(x=x, z=z) for x, z in feet()])), encoding="utf-8")
        return root

    @staticmethod
    def turn(cfg):
        rx, ry, rz = cfg["rot"]
        return snow.Rotation.from_euler("XYZ", [rx + (np.pi if cfg.get("flipX") else 0), ry, rz]).as_matrix()

    def run_tool(self, root, *args):
        return subprocess.run([sys.executable, "-I", str(root / "tools/snowbuild.py"), "--range", "5", *args],
                              capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=LIMIT)

    def rows(self, path):
        raw = path.read_bytes()
        at_ = raw.index(b"end_header\n") + 11
        return np.frombuffer(raw[at_:], "<f4").reshape(-1, 14)

    def test_every_transform_gives_the_same_snow_in_meters(self):
        seen = []
        for cfg in ({}, dict(rot=[-np.pi / 2, 0, 0], floor=-1.69), dict(flipX=True, rot=[0.02, 0, -0.01], floor=-5.2),
                    dict(flipX=True, scale=0.5, floor=0.3)):
            root = self.project(cfg)
            done = self.run_tool(root)
            self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            path = root / "tools/out/snow/snow.ply"
            self.assertEqual(scanin.check_plain(path, check_payload=True), len(self.rows(path)))
            full = json.loads((root / "src/scene.json").read_text(encoding="utf-8"))
            p = self.rows(path)[:, :3].astype(float) * full["scale"] @ self.turn(full).T - [0, full["floor"], 0]
            r = self.rows(path)
            turned = snow.Rotation.from_quat(r[:, [11, 12, 13, 10]]).as_matrix()
            thin = np.einsum("ij,nj->ni", self.turn(full), turned[:, :, 2])  # the third axis is the thin one
            self.assertGreater(np.median(np.abs(thin[:, 1])), 0.98)
            self.assertAlmostEqual(np.exp(r[:, 7:10]).min() * full["scale"], 0.004, places=4)
            seen.append(p)
        for p in seen[1:]:
            self.assertEqual(len(p), len(seen[0]))
            self.assertLess(np.abs(p - seen[0]).max(), 0.001)

    def test_a_run_repeats_reports_and_leaves_the_scan_alone(self):
        root = self.project()
        scan = root / "public/scene.ply"
        before = hashlib.sha256(scan.read_bytes()).hexdigest(), scan.stat().st_mtime_ns
        listing = lambda: sorted(p.relative_to(root).as_posix() for p in root.rglob("*")
                                 if p.is_file() and "__pycache__" not in p.parts)
        had = listing()
        results = []
        for _ in range(2):
            done = self.run_tool(root)
            self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            results.append((root / "tools/out/snow/snow.ply").read_bytes())
        self.assertTrue(results[0] == results[1], "Repeated builds must produce byte-identical PLYs")
        self.assertEqual(before, (hashlib.sha256(scan.read_bytes()).hexdigest(), scan.stat().st_mtime_ns))
        self.assertEqual(sorted(set(listing()) - set(had)),
                         ["tools/out/snow/map.png", "tools/out/snow/report.json", "tools/out/snow/snow.ply"])
        report = json.loads((root / "tools/out/snow/report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["splats"], len(self.rows(root / "tools/out/snow/snow.ply")))
        self.assertGreater(report["prints"], 4)
        self.assertGreater(report["rings"][0]["known"], 0.95)
        self.assertIn("digest", report["scan"])

    def test_the_output_explains_a_mixed_walk_and_its_overrides(self):
        root = self.project(roof=True)
        done = self.run_tool(root, "--dry=-4,-3:0,3", "--full=-2,-1:2,1", "--dry=100,100:120,120")
        self.assertIn("--dry=100,100:120,120 touches no ground", done.stderr)
        self.assertEqual(done.returncode, 0, done.stderr)
        for words in ("Snow on", "judged indoors", "Under cover", "open and covered", "--full", "--dry", "--under"):
            self.assertIn(words, done.stdout)
        report = json.loads((root / "tools/out/snow/report.json").read_bytes())
        region, = report["decision"]["regions"]
        self.assertEqual(region["id"], "R1")
        self.assertEqual(region["answer"], "outdoors")
        self.assertEqual(region["score"], 1)
        self.assertIn("R1 outdoors, score 100.0% open", done.stdout)
        self.assertIn("--dry=" + region["corners"], done.stdout)
        self.assertGreater(report["decision"]["coveredBareM2"], 20)
        self.assertGreater(report["decision"]["coveredSnowM2"], 5)
        for key, flag in (("coveredSnow", "--dry="), ("coveredBare", "--full=")):
            patches = report["decision"][key]
            self.assertTrue(1 <= len(patches) <= 3)
            self.assertEqual(patches, sorted(patches, key=lambda p: -p["areaM2"]))
            for patch in patches:
                snow.rectangle(patch["corners"])
                self.assertIn(flag + patch["corners"], done.stdout)

    def test_unsure_warning_and_printed_full_rectangle(self):
        root = self.project(roof="all")
        done = self.run_tool(root)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertRegex(done.stdout, r"(?m)^Unsure about .* dry by default\.$")
        report = root / "tools/out/snow/report.json"
        initial = json.loads(report.read_bytes())
        self.assertEqual(initial["splats"], 0)
        row, = initial["decision"]["regions"]
        self.assertIsNone(row["score"])
        self.assertIn("R1 unsure, score unknown", done.stdout)
        flag = "--full=" + row["corners"]
        self.assertIn(flag, done.stdout)
        done = self.run_tool(root, flag)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertGreater(json.loads(report.read_bytes())["floorM2"], 100)

    def test_enclosed_open_patch_has_a_label_and_a_working_full_rectangle(self):
        root = self.project(roof="room")
        done = self.run_tool(root)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("open patches inside an interior were left bare: a courtyard needs --full, "
                      "a gap in the scanned ceiling does not", done.stdout.splitlines())
        report = root / "tools/out/snow/report.json"
        before = json.loads(report.read_bytes())
        yard, = [r for r in before["decision"]["regions"] if r.get("openPatch")]
        self.assertEqual(yard["answer"], "unsure")
        self.assertIn(yard["id"] + " unsure, open patch", done.stdout)
        flag = "--full=" + yard["corners"]
        self.assertIn(flag, done.stdout)
        self.assertGreater(before["floorM2"], 15)  # The street outside stays snowy.
        self.assertEqual(before["capSplats"], 0)
        done = self.run_tool(root, flag)
        self.assertEqual(done.returncode, 0, done.stderr)
        after = json.loads(report.read_bytes())
        self.assertGreater(after["floorM2"], before["floorM2"] + 30)
        self.assertGreater(after["capSplats"], 0)

    def test_default_build_and_install_beside_the_scan_and_elsewhere(self):
        for layout in ("beside", "elsewhere"):
            with self.subTest(layout=layout):
                root = self.project(layout=layout)
                scene = root / "src/scene.json"
                scan = Path(json.loads(scene.read_bytes())["ply"])
                before = scan.read_bytes()
                built = root / "tools/out/snow/snow.ply"
                link = root / "public/snow.ply"
                done = self.run_tool(root)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertNotIn("extSplats", done.stderr)
                self.assertTrue(built.is_file())
                self.assertFalse(link.exists())
                done = self.run_tool(root, "--install")
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertTrue(link.samefile(built))
                self.assertEqual(json.loads(scene.read_bytes())["added"], ["snow.ply"])
                self.assertEqual(scan.read_bytes(), before)

    def test_capture_folder_and_its_other_files_stay_off_limits(self):
        root = self.project(layout="beside")
        scan = root.parent / "scan.ply"
        before = scan.read_bytes()
        for bad in (scan.parent, scan, scan.parent / "loose"):
            with self.subTest(bad=bad):
                done = self.run_tool(root, "--out", str(bad))
                self.assertNotEqual(done.returncode, 0)
                self.assertIn("--out <folder inside the project>", done.stderr)
        self.assertEqual(scan.read_bytes(), before)
        self.assertFalse((scan.parent / "loose").exists())
        done = self.run_tool(root, "--out", str(root / "custom"))
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue((root / "custom/snow.ply").is_file())

    def test_a_linked_scan_protects_both_folders(self):
        root = self.project(layout="beside")
        link = root / "linked/scan.ply"
        link.parent.mkdir()
        try:
            link.symlink_to(root.parent / "scan.ply")
        except OSError as exc:
            self.skipTest(f"Cannot make a symbolic link: {exc}")
        with mock_patch.object(snow, "ROOT", root):
            for bad in (link, link.parent, root.parent):
                with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "--out <folder inside the project>"):
                    snow.out_folder(bad, link)

    def test_install_treats_null_as_no_added_files(self):
        root = self.project(dict(added=None))
        done = self.run_tool(root, "--install")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(json.loads((root / "src/scene.json").read_bytes())["added"], ["snow.ply"])

    def test_install_links_and_refreshes_only_its_own_snow(self):
        root = self.project(dict(added=["extra.ply"], sky="sky.ply"))
        scene, public = root / "src/scene.json", root / "public"
        original = json.loads(scene.read_bytes())
        target = public / "snow.ply"
        before = (public / "scene.ply").read_bytes()
        (public / "sky.ply").write_bytes(b"sky")
        for depth in ("0.1", "0.2"):
            done = self.run_tool(root, "--install", "--depth", depth)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(target.samefile(root / "tools/out/snow/snow.ply"))
            self.assertEqual(json.loads(scene.read_bytes()), dict(original, added=["extra.ply", "snow.ply"]))
            key = snow.walk_key(*snow.read_walk(root / "tools/out/timeline.json"))
            self.assertIn(f"comment snow_walk {key}".encode(), target.read_bytes()[:256])
            bins = target.read_bytes().split(b"comment snow_mm ")[1].splitlines()[0]
            counts = np.fromstring(bins, dtype=int, sep=" ")
            rises = np.repeat(np.arange(len(counts)), counts) / 1000
            rows = self.rows(target)
            self.assertAlmostEqual(np.median(rises), float(depth), delta=0.02)
            np.testing.assert_allclose(rows[:, 1], rises, atol=0.001)
            self.assertTrue((rows[:, 1] >= rises - 1e-7).all())
            asset = root / "hyperframes/assets/snow.ply"
            if depth == "0.1":
                asset.parent.mkdir(parents=True)
                asset.hardlink_to(target)
            else:
                self.assertFalse(asset.samefile(target))
                self.assertAlmostEqual(np.median(self.rows(asset)[:, 1]), 0.1, delta=0.02)
        self.assertEqual((public / "scene.ply").read_bytes(), before)
        self.assertEqual((public / "sky.ply").read_bytes(), b"sky")
        target.unlink()
        target.write_bytes(b"mine")
        self.assertNotEqual(self.run_tool(root, "--install").returncode, 0)
        self.assertEqual(target.read_bytes(), b"mine")

    def test_after_cleanup_install_explains_how_to_replace_the_public_link(self):
        root = self.project()
        self.assertEqual(self.run_tool(root, "--install").returncode, 0)
        folder = root / "tools/out/snow"
        link = root / "public/snow.ply"
        (root / "kit.ply").hardlink_to(link)
        for cleaned in (False, True):
            if cleaned:
                folder.rename(root / "old")
            done = self.run_tool(root, "--install")
            self.assertNotEqual(done.returncode, 0)
            self.assertIn("delete public/snow.ply", done.stderr)
            self.assertIn("rerun --install", done.stderr)
            self.assertTrue(link.samefile(root / "kit.ply"))

    def test_it_refuses_unsafe_places_and_a_film_of_several(self):
        root = self.project()
        for bad in ("public", "public/snow", "src", "."):
            done = self.run_tool(root, "--out", str(root / bad))
            self.assertNotEqual(done.returncode, 0, bad)
            self.assertNotIn("Traceback", done.stderr)
        out = root / "tools/out/snow"
        out.mkdir()
        shared = root / "shared.ply"
        shared.write_bytes(b"keep me")
        os.link(shared, out / "snow.ply")
        done = self.run_tool(root)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("hard link", done.stderr)
        self.assertEqual(shared.read_bytes(), b"keep me")
        (out / "snow.ply").unlink()
        cfg = json.loads((root / "src/scene.json").read_text(encoding="utf-8"))
        cfg["places"] = [dict(name="second", ply=cfg["ply"], scale=1.0, floor=0.0)]
        (root / "src/scene.json").write_text(json.dumps(cfg), encoding="utf-8")
        done = self.run_tool(root)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("one place", done.stderr)

    def test_files_that_are_not_its_own_are_kept(self):
        root = self.project()
        out = root / "tools/out/mine"
        out.mkdir()
        theirs = {"report.json": [b'{"sales": 12}', b"[]", b"\xff\x00 not JSON", b'{"splats": 5, "options": {}}'],
                  "map.png": [b"a picture"], "snow.ply": [b"a scan"]}
        for name, contents in theirs.items():
            for content in contents:
                (out / name).write_bytes(content)
                with self.subTest(name=name, content=content):
                    with self.assertRaisesRegex(ValueError, "not made by this tool"):
                        snow.claim(out)
                    self.assertEqual((out / name).read_bytes(), content)
            (out / name).unlink()
        (out / "report.json").write_bytes(theirs["report.json"][0])
        (out / "map.png").write_bytes(b"a picture")
        done = self.run_tool(root, "--out", str(out))
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("not made by this tool", done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual({p.name: p.read_bytes() for p in out.iterdir()},
                         {"report.json": theirs["report.json"][0], "map.png": b"a picture"})

    def test_it_stays_out_of_tools_and_of_other_projects(self):
        root, other = self.project(), self.project()
        (root / "tools/out/snow").mkdir()
        scan = root / "public/scene.ply"
        root_was, snow.ROOT = snow.ROOT, root
        self.addCleanup(setattr, snow, "ROOT", root_was)
        for bad in (root / "tools", root / "tools/snow", other, other / "public", other / "public/a/b", other / "src",
                    other / "src/snow", other / "tools"):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "--out"):
                snow.out_folder(bad, scan)
        (other / "src/scene.json").unlink()
        (other / "package.json").write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "--out"):
            snow.out_folder(other / "public/snow", scan)
        # A folder that is only named src or public belongs to no project.
        plain = tempfile.TemporaryDirectory()
        self.addCleanup(plain.cleanup)
        free = Path(plain.name).resolve() / "src/snow"
        for good in (free, root / "tools/out/snow", root / "tools/out/snow-full", other / "tools/out/snow"):
            with self.subTest(good=good):
                self.assertEqual(snow.out_folder(good, scan), good)
        done = self.run_tool(root, "--out", str(root / "tools"))
        self.assertNotEqual(done.returncode, 0)
        self.assertNotIn("Traceback", done.stderr)
        self.assertFalse((root / "tools/snow.ply").exists())

    def test_a_walk_file_of_the_wrong_shape_is_said_plainly(self):
        root = self.project()
        path = root / "tools/out/timeline.json"
        good = json.loads(path.read_text(encoding="utf-8"))
        for bad in ([], None, 3, {}, {"perFrame": None}, {"perFrame": [1, 2]}, {"perFrame": []},
                    {"perFrame": [{"x": 0, "y": None, "z": 0}] * 3}, dict(good, steps=[1, 2, 3, 4, 5]),
                    dict(good, steps=7), dict(good, steps=[{"x": None, "z": 0}] * 5)):
            path.write_text(json.dumps(bad), encoding="utf-8")
            with self.subTest(bad=str(bad)[:60]), self.assertRaisesRegex(ValueError, "export-timeline"):
                snow.read_walk(path)
        path.write_text("[]", encoding="utf-8")
        done = self.run_tool(root)
        self.assertNotEqual(done.returncode, 0)
        self.assertNotIn("Traceback", done.stderr)
        self.assertIn("export-timeline", done.stderr)
        for steps in (None, []):  # A film without steps has a walk and no prints.
            path.write_text(json.dumps(dict(good, steps=steps)), encoding="utf-8")
            self.assertEqual(len(snow.read_walk(path)[1]), 0)

    def test_tires_are_given_in_the_room_frame(self):
        # The room is a quarter turn round and off the origin: u runs along z, and v against x.
        root = self.project(dict(room=dict(C=[0.5, 0.25], A=[0, 1], N=[-1, 0])))
        done = self.run_tool(root, "--prints", "none", "--tires=-3,2:1,2")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        p = self.rows(root / "tools/out/snow/snow.ply")[:, :3]
        top = lambda x, z: np.median(p[(np.abs(p[:, 0] - x) < 0.06) & (np.abs(p[:, 2] - z) < 0.3), 1])
        for x in (-0.75, -2.25):  # The middle line is x = 0.5 - 2, from z = -2.75 to 1.25.
            self.assertLess(top(x, -1.5), 0.03)
            self.assertLess(top(x, 0.6), 0.03)
            self.assertGreater(top(x, 2.5), 0.06)
        self.assertGreater(top(-1.5, -1.0), 0.06)
        self.assertGreater(top(1.5, -1.0), 0.06)

    def test_snow_is_no_whiter_than_the_white_the_survey_measured(self):
        root = self.project()
        color = lambda: 0.5 + SH_C0 * self.rows(root / "tools/out/snow/snow.ply")[:, 3:6]
        self.assertEqual(self.run_tool(root).returncode, 0)
        self.assertGreater(color().max(), 0.8)
        white = [0.62, 0.6, 0.55]
        (root / "src/place.json").write_text(json.dumps({"measured": {"white": {"rgb": white}}}), encoding="utf-8")
        self.assertEqual(self.run_tool(root).returncode, 0)
        np.testing.assert_allclose(color().max(0), white, atol=0.001)

    def test_a_scan_that_changes_during_the_run_stops_it(self):
        root = self.project()
        code = """
import importlib.util, pathlib, sys
root = pathlib.Path(sys.argv.pop(1))
spec = importlib.util.spec_from_file_location("snowbuild", root / "tools/snowbuild.py")
tool = sys.modules["snowbuild"] = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
ground = tool.ground
def changed(*a):
    scan = root / "public/scene.ply"
    data = bytearray(scan.read_bytes())
    data[-1] ^= 1
    scan.write_bytes(data)
    return ground(*a)
tool.ground = changed
tool.main()
"""
        done = subprocess.run([sys.executable, "-I", "-c", code, str(root), "--range", "5"], capture_output=True,
                              text=True, encoding="utf-8", errors="replace", timeout=LIMIT)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("scan changed", done.stderr)
        self.assertFalse((root / "tools/out/snow").exists())

    def test_the_default_hides_the_scan_under_cover_and_thin_snow_warns(self):
        root = self.project(roof=True)
        report = lambda: json.loads((root / "tools/out/snow/report.json").read_text(encoding="utf-8"))
        done = self.run_tool(root)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIsNone(report()["options"]["under"])
        self.assertGreater(report()["decision"]["coveredSnowM2"], 40)
        self.assertNotIn("shows through", done.stderr)
        done = self.run_tool(root, "--under", "0.33")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("shows through", done.stderr)
        done = self.run_tool(root, "--under", "0")  # None at all cannot look thin.
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertNotIn("shows through", done.stderr)

    def test_too_many_splats_stop_with_nothing_left_behind(self):
        root = self.project()
        done = self.run_tool(root, "--limit", "1000")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("--range", done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual(list((root / "tools/out").rglob("*.p*")), [])


if __name__ == "__main__":
    unittest.main()

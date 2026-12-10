import importlib.util
import json
import math
import shutil
import subprocess
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[2]
SCENE_PY = ROOT / "core/tools/scene.py"
WALLAT_PY = ROOT / "core/tools/wallat.py"
FIXTURE_WALLAT_PY = ROOT / "review/test/fixtures/radix-room/tools/wallat.py"  # the review fixture's copy
SH_C0 = 0.2820948

PROPS = (
    "x", "y", "z",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
)

# A room frame turned 30 degrees from the world axes (A x N = -up, as scene.py requires), so the test reads the
# expected directions through scene.uv_to_xz instead of assuming u = x and v = z.
TURN = math.radians(30)
ROOM = {"C": [0.7, -0.4], "A": [math.cos(TURN), math.sin(TURN)], "N": [-math.sin(TURN), math.cos(TURN)]}
FLOOR = 0.02
STEP = 0.04


def write_ply(path, xyz, opacity=0.9):
    xyz = np.asarray(xyz, dtype=np.float32)
    n = len(xyz)
    data = np.zeros((n, len(PROPS)), dtype=np.float32)
    data[:, 0:3] = xyz
    data[:, 3:6] = (0.6 - 0.5) / SH_C0
    data[:, 6] = math.log(opacity / (1.0 - opacity))
    data[:, 7:10] = np.array([-4.0, -4.0, -4.0], dtype=np.float32)
    data[:, 10] = 1.0
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {n}\n"
        + "".join(f"property float {p}\n" for p in PROPS)
        + "end_header\n"
    ).encode("ascii")
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(header)
        f.write(data.tobytes())


def lattice(a0, a1, b0, b1, step=STEP):
    a, b = np.meshgrid(np.arange(a0, a1 + 1e-9, step), np.arange(b0, b1 + 1e-9, step))
    return a.ravel(), b.ravel()


class WallAtTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.proj = Path(temp.name)
        (self.proj / "tools").mkdir()
        (self.proj / "src").mkdir()
        shutil.copy2(SCENE_PY, self.proj / "tools/scene.py")
        self.assertTrue(WALLAT_PY.exists(), f"missing {WALLAT_PY}")
        shutil.copy2(WALLAT_PY, self.proj / "tools/wallat.py")
        cfg = {"ply": "public/scene.ply", "scale": 1.0, "flipX": False, "rot": [0.0, 0.0, 0.0], "floor": 0.0,
               "room": ROOM}
        (self.proj / "src/scene.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
        # The project's own scene.py, so the room frame is read exactly as the tool reads it.
        spec = importlib.util.spec_from_file_location(f"scene_{id(self)}", self.proj / "tools/scene.py")
        self.scene = importlib.util.module_from_spec(spec)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", ResourceWarning)  # scene.py reads scene.json without closing it
            spec.loader.exec_module(self.scene)
        self.rng = np.random.default_rng(7)

    def splats(self, u, v, h, noise=0.01):
        x, z = self.scene.uv_to_xz(np.asarray(u, float), np.asarray(v, float))
        xyz = np.column_stack([x, np.asarray(h, float), z])
        return xyz + self.rng.normal(0.0, noise, xyz.shape)

    def wall(self, u0, u1, top, door=None, bottom=0.0):
        """A wall in the plane v = 0 from u0 to u1, `bottom` to `top`; door = (u0, u1, height) cut out of it."""
        u, h = lattice(u0, u1, bottom, top)
        if door:
            keep = ~((u > door[0]) & (u < door[1]) & (h < door[2]))
            u, h = u[keep], h[keep]
        return self.splats(u, np.zeros_like(u), h)

    def floor(self, level=FLOOR, v0=0.1, v1=3.0):
        """A floor at `level` from v0 to v1 (in front of the wall at v = 0 by default)."""
        u, v = lattice(-2.5, 3.5, v0, v1)
        return self.splats(u, v, np.full_like(u, level))

    def write_scene(self, *parts):
        write_ply(self.proj / "public/scene.ply", np.vstack(parts))
        shutil.rmtree(self.proj / "tools/out", ignore_errors=True)  # scene.py caches the splats there

    def wallat(self, *args):
        return subprocess.run([sys.executable, "-I", "tools/wallat.py", *args], cwd=self.proj,
                              capture_output=True, text=True, timeout=60)

    def fit(self, *args):
        result = self.wallat(*args, "--json")
        self.assertEqual(result.returncode, 0, f"stderr:\n{result.stderr}\nstdout:\n{result.stdout}")
        lines = result.stdout.strip().splitlines()
        self.assertEqual(len(lines), 1, result.stdout)
        return json.loads(lines[0])

    def expected_along(self, normal_uv):
        """The viewer's right when facing a wall whose normal is normal_uv, worked out in the world: the viewer looks
        along -normal, up is +Y, right = forward x up (three.js: a camera looking down -Z has +X on its right)."""
        origin = np.array(self.scene.uv_to_xz(0.0, 0.0))
        n_world = np.array(self.scene.uv_to_xz(*normal_uv)) - origin
        forward = np.array([-n_world[0], 0.0, -n_world[1]])
        right = np.cross(forward, [0.0, 1.0, 0.0])
        return np.array(self.scene.to_uv(origin[0] + right[0], origin[1] + right[2]))

    def test_wall_plane_fits_and_faces_the_walker(self):
        self.write_scene(self.wall(-1.5, 1.5, 3.0), self.floor(), self.floor(v0=-3.0, v1=-0.1))
        fit = self.fit("0.2,0.03,1.5", "--toward", "0.3,2.5")
        self.assertEqual(set(fit), {"at", "normal", "along", "ground", "width", "top", "rms", "r", "clutter"})
        self.assertLess(abs(fit["clutter"]), 0.01)  # nothing stands in front of this wall
        self.assertEqual(fit["r"], 0.5)
        self.assertLess(fit["rms"], 0.02)
        self.assertAlmostEqual(fit["width"], 3.0, delta=0.1)
        self.assertAlmostEqual(fit["top"], 3.0, delta=0.1)
        self.assertAlmostEqual(fit["ground"], FLOOR, delta=0.01)
        at, normal, along = np.array(fit["at"]), np.array(fit["normal"]), np.array(fit["along"])
        # The clicked point snapped onto the wall at v = 0, at the clicked height: onto the visible front of its splats
        # (0.01 m noise puts their 95th percentile about 0.016 m out on the walker's side).
        np.testing.assert_allclose(at[[0, 2]], [0.2, 1.5], atol=0.015)
        self.assertTrue(0.005 < at[1] < 0.025, at)
        np.testing.assert_allclose(normal, [0.0, 1.0], atol=0.02)
        self.assertGreater(normal @ (np.array([0.3, 2.5]) - at[:2]), 0)
        self.assertAlmostEqual(float(np.hypot(*normal)), 1.0, delta=1e-3)
        np.testing.assert_allclose(along, self.expected_along(normal), atol=0.02)

        behind = self.fit("0.2,0.03,1.5", "--toward", "0.3,-2.5")
        np.testing.assert_allclose(behind["normal"], [0.0, -1.0], atol=0.02)
        np.testing.assert_allclose(behind["along"], self.expected_along(np.array(behind["normal"])), atol=0.02)
        np.testing.assert_allclose(behind["along"], -along, atol=0.02)
        self.assertAlmostEqual(behind["ground"], FLOOR, delta=0.01)
        self.assertTrue(-0.025 < behind["at"][1] < -0.005, behind["at"])  # the front seen from that side

    def test_ground_is_the_floor_below_the_point_on_an_upper_level(self):
        # A wall standing on an upper floor at 4.3 m, the lower level's floor at 0 below it; nothing behind the wall.
        self.write_scene(self.wall(-1.5, 1.5, 7.3, bottom=4.3), self.floor(level=4.3), self.floor(level=0.0))
        fit = self.fit("0.2,0.0,5.5", "--toward", "0.3,2.5")
        self.assertAlmostEqual(fit["ground"], 4.3, delta=0.05)
        result = self.wallat("0.2,0.0,5.5", "--toward", "0.3,-2.5", "--json")
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr.strip().splitlines()[-1], "no wall at 0.20,0.00,5.50: no floor within 8 m below")

    def test_ground_under_a_sign_high_on_a_facade_is_the_street(self):
        # A facade 8 m tall over a street at 0: a point 5.5 m up still finds the street.
        self.write_scene(self.wall(-1.5, 1.5, 8.0), self.floor(level=0.0))
        fit = self.fit("0.2,0.0,5.5", "--toward", "0.3,2.5")
        self.assertAlmostEqual(fit["ground"], 0.0, delta=0.05)
        self.assertAlmostEqual(fit["top"], 8.0, delta=0.1)

    def test_a_pillar_face_is_fitted_again_within_a_quarter_meter(self):
        # A pillar 0.9 m wide: its front face at v = 0 and two side faces going back. Within 0.5 m the fit takes in the
        # sides (rms above 0.04 m); within 0.25 m it sees the front face alone.
        step = 0.03
        u, h = lattice(-0.45, 0.45, 0.0, 3.0, step)
        front = self.splats(u, np.zeros_like(u), h)
        v, h = lattice(-0.9, 0.0, 0.0, 3.0, step)
        sides = [self.splats(np.full_like(v, side), v, h) for side in (-0.45, 0.45)]
        self.write_scene(front, *sides, self.floor())
        result = self.wallat("0,0,1.5", "--toward", "0.3,2.5", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stderr, r"rms 0\.0\d+ m within 0\.5 m is above 0\.04 m")
        fit = json.loads(result.stdout)
        self.assertEqual(fit["r"], 0.25)
        self.assertLess(fit["rms"], 0.02)
        self.assertAlmostEqual(fit["width"], 0.9, delta=0.1)
        np.testing.assert_allclose(fit["normal"], [0.0, 1.0], atol=0.02)
        # Asked for a quarter meter at once, it fits there without a retry.
        quiet = self.wallat("0,0,1.5", "--toward", "0.3,2.5", "--r", "0.25", "--json")
        self.assertEqual(quiet.returncode, 0, quiet.stderr)
        self.assertEqual(quiet.stderr, "")
        self.assertEqual(json.loads(quiet.stdout)["r"], 0.25)

    def column(self, radius, noise=0.01):
        """A round column 3 m tall whose front (toward +v) touches v = 0 at u = 0; splats about 2 cm apart."""
        a, h = np.meshgrid(np.arange(0.0, 2 * math.pi, 0.02 / radius), np.arange(0.0, 3.0, 0.02))
        a, h = a.ravel(), h.ravel()
        return self.splats(radius * np.cos(a), radius * np.sin(a) - radius, h, noise)

    def test_a_round_column_is_measured_from_its_visible_front(self):
        # A column 0.3 m in radius passes within a quarter meter, but its fitted plane cuts the curve about 0.035 m
        # behind the front. `at` is put on the front the camera sees, so a piece's standoff is measured from there.
        self.write_scene(self.column(0.3), self.floor())
        fit = self.fit("0,0,1.5", "--toward", "0.3,2.5")
        self.assertEqual(fit["r"], 0.25)
        self.assertGreater(fit["rms"], 0.02)  # the curve is still in the plane fit's residual
        np.testing.assert_allclose(fit["at"], [0.0, 0.0, 1.5], atol=0.01)

    def test_a_round_post_is_refused_within_both_radii(self):
        # A round post 0.3 m across is curved within a quarter meter too: refused with both fits' rms.
        self.write_scene(self.column(0.15), self.floor())
        result = self.wallat("0,0,1.5", "--toward", "0.3,2.5", "--json")
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertRegex(result.stderr.strip().splitlines()[-1],
                         r"^no wall at 0\.00,0\.00,1\.50: rms above 0\.04 m \(0\.\d{3} m at r 0\.5, 0\.\d{3} m at r 0\.25\)$")

    def pipe(self, off, height=1.4, radius=0.02):
        """A pipe 2 * radius thick running along the wall, `off` in front of it at `height`: four splats round it every
        STEP, about the wall's own density."""
        u, a = np.meshgrid(np.arange(-1.5, 1.5 + 1e-9, STEP), np.arange(0.0, 2 * math.pi, math.pi / 2))
        u, a = u.ravel(), a.ravel()
        return self.splats(u, off + radius * np.cos(a), height + radius * np.sin(a))

    def test_a_pipe_in_front_of_the_wall_leaves_at_on_the_wall_and_warns(self):
        # Before, `at` was the front of every splat in the band, so a pipe 0.2 to 0.4 m out pulled it 0.2 to 0.43 m off
        # the wall (the final review's check): a piece hung in the air. Now it is the front of the splats the fit kept.
        for off in (0.2, 0.3, 0.4):
            with self.subTest(off=off):
                self.write_scene(self.wall(-1.5, 1.5, 3.0), self.pipe(off), self.floor())
                result = self.wallat("0.2,0.03,1.5", "--toward", "0.3,2.5", "--json")
                self.assertEqual(result.returncode, 0, result.stderr)
                fit = json.loads(result.stdout)
                self.assertLess(abs(fit["at"][1]), 0.05, fit)  # the wall's plane is v = 0
                self.assertLess(fit["rms"], 0.02)
                self.assertAlmostEqual(fit["ground"], FLOOR, delta=0.01)
                self.assertAlmostEqual(fit["clutter"], off, delta=0.05)  # how far the pipe would have pulled it
                self.assertRegex(result.stderr, r"wallat: splats stand 0\.\d\d m in front of the wall within 0\.5 m "
                                 r"of the point \(a pipe, a lamp, a sign\?\); `at` is on the wall itself")
        self.write_scene(self.wall(-1.5, 1.5, 3.0), self.floor())
        quiet = self.wallat("0.2,0.03,1.5", "--toward", "0.3,2.5", "--json")
        self.assertEqual(quiet.returncode, 0, quiet.stderr)
        self.assertEqual(quiet.stderr, "")

    TAKEN = (r"wallat: the splats taken for the wall stand 0\.\d\d m in front of its fitted plane within 0\.5 m of the "
             r"point \(a rough wall, a curved one such as a column, or a conduit, a ledge or a frame close to it\); "
             r"`at` is on their front")

    def test_a_rough_wall_or_a_broad_column_is_warned_in_words_true_of_them(self):
        # The kept splats' front stands off their plane by about 1.6 times the rms on a wall that is only rough: one
        # accepted at an rms of 0.031 to 0.04 m is warned, and so is a broad column fitted within 0.5 m. The warning
        # guessed "a conduit, a ledge or a frame", which is wrong there; its words now name each case.
        u, h = lattice(-1.5, 1.5, 0.0, 3.0)
        rough = self.splats(u, np.zeros_like(u), h, noise=0.035)
        cases = (("rough wall", rough, "0.2,0.03,1.5"), ("column 1.2 m in radius", self.column(1.2, 0.022), "0,0,1.5"))
        for name, scene, point in cases:
            with self.subTest(name):
                self.write_scene(scene, self.floor())
                result = self.wallat(point, "--toward", "0.3,2.5", "--json")
                self.assertEqual(result.returncode, 0, result.stderr)
                fit = json.loads(result.stdout)
                self.assertEqual(fit["r"], 0.5)
                self.assertTrue(0.031 < fit["rms"] < 0.04, fit)
                self.assertRegex(result.stderr, self.TAKEN)
                self.assertNotIn("close to the wall?", result.stderr)

    def test_a_conduit_close_to_the_wall_is_taken_for_it_and_warned(self):
        # A conduit within the trim (0.15 m) of the wall is kept with the wall's own splats, so the fit cannot tell it
        # from the wall: `clutter` reads 0, and `at` goes to its front. Before, nothing said so. Now wallat warns when
        # the front of the splats it kept stands more than 0.05 m off the plane fitted to them.
        for off in (0.06, 0.08):
            with self.subTest(off=off):
                self.write_scene(self.wall(-1.5, 1.5, 3.0), self.pipe(off), self.floor())
                result = self.wallat("0.2,0.03,1.5", "--toward", "0.3,2.5", "--json")
                self.assertEqual(result.returncode, 0, result.stderr)
                fit = json.loads(result.stdout)
                self.assertGreater(fit["at"][1], off - 0.02, fit)  # on the conduit's front, not the wall's (v = 0)
                self.assertLess(abs(fit["clutter"]), 0.01, fit)  # what the clutter warning reads: nothing
                self.assertRegex(result.stderr, self.TAKEN)
                self.assertNotIn("in front of the wall", result.stderr)
        # 0.1 m out, decided: a conduit as dense as the wall makes the band too rough for a plane, and it is refused
        # with its rms; a sparser one (a quarter of the splats) is taken for the wall, `at` on its front, and warned.
        self.write_scene(self.wall(-1.5, 1.5, 3.0), self.pipe(0.1), self.floor())
        dense = self.wallat("0.2,0.03,1.5", "--toward", "0.3,2.5", "--json")
        self.assertEqual(dense.returncode, 2, dense.stderr)
        self.assertRegex(dense.stderr.strip().splitlines()[-1], r"^no wall at 0\.20,0\.03,1\.50: rms above 0\.04 m")
        self.write_scene(self.wall(-1.5, 1.5, 3.0), self.pipe(0.1)[::4], self.floor())
        sparse = self.wallat("0.2,0.03,1.5", "--toward", "0.3,2.5", "--json")
        self.assertEqual(sparse.returncode, 0, sparse.stderr)
        self.assertGreater(json.loads(sparse.stdout)["at"][1], 0.05, sparse.stdout)
        self.assertRegex(sparse.stderr, self.TAKEN)

    def test_splats_behind_the_wall_are_said_to_stand_behind_it(self):
        # A surface 0.26 m behind the wall (dropped by the trim) and a sparse conduit 0.11 m in front of it (kept): the
        # front of all the band's splats is 0.07 m further back than the kept ones', so `clutter` is negative. It was
        # printed as "splats stand -0.07 m in front of the wall"; it says where they stand now.
        u, h = lattice(-1.5, 1.5, 0.0, 3.0, 0.06)
        back = self.splats(u, np.full_like(u, -0.26), h)
        self.write_scene(self.wall(-1.5, 1.5, 3.0), back, self.pipe(0.11)[::4], self.floor())
        result = self.wallat("0.2,0.03,1.5", "--toward", "0.3,2.5", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        fit = json.loads(result.stdout)
        self.assertLess(fit["clutter"], -0.05, fit)
        self.assertRegex(result.stderr, r"wallat: splats stand behind the wall within 0\.5 m of the point \(a recess, "
                         r"a window, the far side of a thin wall\?\); counted with it, they would put `at` 0\.0\d m "
                         r"further back")
        self.assertRegex(result.stderr, self.TAKEN)  # and the conduit it kept is named too
        self.assertNotIn("in front of the wall", result.stderr)
        self.assertNotRegex(result.stderr, r"-\d")  # no negative distance is printed

    def test_doorway_cuts_the_flat_run(self):
        # The doorway is 1 m wide and its near edge 0.5 m from the point; without it the wall runs 4.5 m.
        self.write_scene(self.wall(-1.5, 3.0, 3.0, door=(0.7, 1.7, 2.1)), self.floor())
        fit = self.fit("0.2,0.0,1.5", "--toward", "0.3,2.5")
        self.assertAlmostEqual(fit["width"], 0.7 - -1.5, delta=0.1)
        self.assertAlmostEqual(fit["top"], 3.0, delta=0.1)

    def test_no_wall_in_empty_space_or_on_the_floor(self):
        self.write_scene(self.wall(-1.5, 1.5, 3.0), self.floor())
        cases = (("0,2,1.5", "no wall at 0.00,2.00,1.50: fewer than 150 splats within 0.5 m in the band"),
                 (f"0,2,{FLOOR}", "no wall at 0.00,2.00,0.02: more than 20 degrees from vertical"))
        for point, reason in cases:
            with self.subTest(point=point):
                result = self.wallat(point, "--toward", "0.3,2.5", "--json")
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertTrue(result.stderr.strip().startswith(reason), result.stderr)


class WallAtCopyTests(unittest.TestCase):
    def test_the_review_fixture_carries_the_same_wallat(self):
        # A plain read of two files: nothing here can wait, so it needs no timeout of its own.
        self.assertTrue(FIXTURE_WALLAT_PY.exists(), f"missing {FIXTURE_WALLAT_PY}")
        self.assertEqual(FIXTURE_WALLAT_PY.read_bytes(), WALLAT_PY.read_bytes(),
                         "the review fixture's tools/wallat.py differs from core/tools/wallat.py: copy it over")


if __name__ == "__main__":
    unittest.main()

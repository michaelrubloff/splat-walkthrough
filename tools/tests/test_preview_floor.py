"""Exercise the same isolated CPU worker Review starts, including PLY sampling."""
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np


WORKER = Path(__file__).resolve().parents[1] / "preview_floor.py"


def room(path, rx=0., rz=0., floor=0., kind="room", n=6000):
    rng = np.random.default_rng(100)
    x, y, z = rng.uniform([-4, 0, -3], [4, 3, 3], (n, 3)).T
    if kind != "cloud":
        y[:n//3] = rng.normal(0, .009, n//3)
        x[n//3:n//2] = 4
        z[n//2:2*n//3] = -3
        if kind == "split":
            y[-n//3:] = rng.normal(2.7, .009, len(y[-n//3:]))
        if kind in ("low", "empty", "sparse"):
            # The ceiling is both closer to the starter and sampled
            # more densely. Only the contents distinguish the ends.
            y[:] = rng.normal(2.4, .008, n)
            base = n//25 if kind == "sparse" else n//5
            y[:base] = rng.normal(0, .008, base)
            y[base:base+n//5] = rng.uniform(0, 2.4, n//5)
            x[base:base+n//5] = rng.choice([-4, 4], n//5)
            if kind != "empty":
                objects = slice(-n//5, None)
                x[objects] = rng.choice([-2, 2], n//5) + rng.uniform(-.8, .8, n//5)
                z[objects] = rng.uniform(-1.8, 1.8, n//5)
                y[objects] = rng.uniform(.1, .95, n//5)
        if kind == "terrace":
            # Two close horizontal surfaces. Only the wider sample
            # includes the structures that establish which way is up.
            y[:n//2] = rng.normal(0, .008, n//2)
            y[n//2:] = rng.normal(.55, .008, n//2)
            x[-n//5:] += 20
            y[-n//5:] = rng.uniform(.6, 6, n//5)
        if kind == "levels":
            # A denser upper floor with substantial structure on both sides.
            x[:], z[:] = rng.uniform(-6, 6, (2, n))
            y[:] = rng.uniform(0, 7, n)
            y[:n//5] = rng.normal(0, .008, n//5)
            y[n//5:3*n//5] = rng.normal(3, .008, 2*n//5)
        if kind == "wall":
            x[n//3:] = 4
        if kind == "corner":
            x[:] = rng.uniform(-1.5, 1.5, n)
            x[n//3:2*n//3] = 1.5
            z[:] = rng.uniform(-1.5, 1.5, n)
        if kind == "street":
            x[:], z[:] = rng.uniform(-7, 7, (2, n))
            y[:] = rng.uniform(0, 6, n)
            y[:n//2] = rng.normal(0, .012, n//2) + .015*x[:n//2] + .16*(z[:n//2] > 4)
            y[n//2:3*n//4] = 6
            z[n//2:3*n//4] *= .4
        if kind == "local":
            # A small planar patch with much more distant uneven ground.
            x[n//5:] += 30
            y[n//5:] = rng.uniform(-2, 8, n-n//5)
            y[:n//5] = rng.uniform(0, 5, n//5)
            y[:n//10] = rng.normal(0, .01, n//10) - .02*z[:n//10]
    cx, sx, cz, sz = np.cos(rx), np.sin(rx), np.cos(rz), np.sin(rz)
    rotation = np.array([[cz, -sz, 0], [cx*sz, cx*cz, -sx], [sx*sz, sx*cz, cx]])
    xyz = np.column_stack([x, y+floor, z]) @ rotation
    with path.open("wb") as f:
        f.write(f"ply\nformat binary_little_endian 1.0\nelement vertex {n}\n".encode())
        for key in ("x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2", "f_dc_0", "f_dc_1", "f_dc_2"):
            f.write(f"property float {key}\n".encode())
        f.write(b"end_header\n")
        np.column_stack([xyz, np.ones(n), np.zeros((n, 6))]).astype("<f4").tofile(f)
    return rotation[1]


class PreviewFloor(unittest.TestCase):
    def run_room(self, **kwargs):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "public/scene.ply"
            path.parent.mkdir()
            up = room(path, **kwargs)
            before = path.read_bytes()
            output = subprocess.check_output([sys.executable, "-I", "-B", str(WORKER), "1"],
                                             cwd=tmp, timeout=12)
            self.assertEqual(list(Path(tmp).iterdir()), [path.parent])
            self.assertEqual(list(path.parent.iterdir()), [path])
            self.assertEqual(path.read_bytes(), before)
            return json.loads(output), up

    def test_alignment(self):
        for rx, rz, floor in [(0, 0, 0), (np.pi, 0, 0), (.17, -.11, 0), (0, 0, 5.2),
                              (np.pi-.09, .12, -5.2), (-np.pi/2, 0, -1), (np.pi/2, 0, 1),
                              (0, np.pi/2, 2), (0, -np.pi/2, -2)]:
            with self.subTest(rx=rx, rz=rz, floor=floor):
                result, up = self.run_room(rx=rx, rz=rz, floor=floor)
                x, y, z = result["rot"]
                x += np.pi*result["flipX"]
                a, b = np.sin(x)*np.sin(y), np.cos(x)
                got = [a*np.cos(z)+b*np.sin(z), b*np.cos(z)-a*np.sin(z), -np.sin(x)*np.cos(y)]
                self.assertGreater(np.dot(up, got), np.cos(np.deg2rad(.25)))
                self.assertAlmostEqual(result["floor"], floor, delta=.02)

    def test_parallel_levels_and_dense_wall(self):
        for kind in ("split", "levels", "wall"):
            with self.subTest(kind=kind):
                result, _ = self.run_room(kind=kind, rx=np.pi)
                self.assertTrue(result["flipX"])
                self.assertAlmostEqual(result["floor"], 0, delta=.02)

    def test_clutter_beats_denser_ceiling(self):
        for kind in ("low", "sparse"):
            for rx in (0, np.pi):
                with self.subTest(kind=kind, rx=rx):
                    result, _ = self.run_room(kind=kind, rx=rx, floor=-1.7)
                    self.assertEqual(result["flipX"], rx == np.pi)
                    np.testing.assert_allclose(result["rot"], [0, 0, 0], atol=.005)
                    self.assertAlmostEqual(result["floor"], -1.7, delta=.02)

    def test_empty_room_has_no_up(self):
        for rx in (0, np.pi):
            with self.subTest(rx=rx):
                result, _ = self.run_room(kind="empty", rx=rx, floor=-1.7)
                self.assertEqual(result, {"reason": "unclear_up"})

    def test_undersampled_opposite_surface_vetoes_ceiling(self):
        result, _ = self.run_room(kind="sparse", rx=.19, rz=.21, floor=-1.7, n=1800)
        self.assertEqual(result, {"reason": "unclear_up"})

    def test_sparse_local_grade(self):
        result, _ = self.run_room(kind="local", floor=-1.)
        np.testing.assert_allclose(result["rot"], [-.02, 0, 0], atol=.005)
        self.assertAlmostEqual(result["floor"], -1., delta=.02)

    def test_tilted_terrace_needs_wider_context(self):
        result, _ = self.run_room(kind="terrace", rx=.21, rz=-.18, floor=-1.2)
        np.testing.assert_allclose(result["rot"], [.21, 0, -.18], atol=.005)
        self.assertAlmostEqual(result["floor"], -1.2, delta=.02)

    def test_sloping_street_with_curb_and_deck(self):
        result, _ = self.run_room(kind="street", rx=-np.pi/2, floor=-1)
        np.testing.assert_allclose(result["rot"], [-np.pi/2, .015, 0], atol=.01)
        self.assertAlmostEqual(result["floor"], -1, delta=.03)

    def test_declines(self):
        for args, reason in [(dict(kind="cloud"), "no_plane"), (dict(rx=.9), "no_plane"),
                             (dict(kind="corner"), "conflicting_planes")]:
            with self.subTest(args=args):
                self.assertEqual(self.run_room(**args)[0], {"reason": reason})

    def test_large_sample(self):
        result, _ = self.run_room(rx=np.pi, floor=5.2, n=120000)
        self.assertTrue(result["flipX"])
        self.assertAlmostEqual(result["floor"], 5.2, delta=.02)

    def test_survey_command_corrects_a_flipped_nonzero_room_frame(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for directory in ("tools", "src", "public"):
                (root / directory).mkdir()
            for name in ("floorfit.py", "scene.py", "walls.py"):
                shutil.copyfile(WORKER.parents[1] / "core/tools" / name, root / "tools" / name)
            room(root / "public/scene.ply", np.pi+.012, -.008, 5.2)
            cfg = dict(ply="public/scene.ply", scale=1, floor=5.19, flipX=True, rot=[0, 0, 0],
                       room=dict(C=[.2, .3], A=[0, 1], N=[-1, 0]))

            def survey():
                (root / "src/scene.json").write_bytes(json.dumps(cfg).encode())
                out = subprocess.check_output([sys.executable, "-I", "-B", "tools/floorfit.py"],
                                              cwd=root, env={**os.environ, "SPLAT_CACHE": str(root/"cache")},
                                              timeout=12)
                return json.loads(out.splitlines()[-1].split(b": ", 1)[1])

            pose = survey()
            self.assertTrue(pose["flipX"])
            np.testing.assert_allclose(pose["rot"], [.012, 0, -.008], atol=.001)
            self.assertAlmostEqual(pose["floor"], 5.2, delta=.002)
            cfg.update(pose)
            np.testing.assert_allclose(survey()["rot"], pose["rot"], atol=.001)

            # A slightly tilted Z-up floor must not spin the plan between fits.
            room(root / "public/scene.ply", -np.pi/2+.012, .45, 1.)
            cfg.update(flipX=False, rot=[-np.pi/2, 0, 0], floor=1.)
            pose = survey()
            np.testing.assert_allclose(pose["rot"], [-np.pi/2+.011, -.005, 0], atol=.001)
            cfg.update(pose)
            np.testing.assert_allclose(survey()["rot"], pose["rot"], atol=.001)

            # In an untilted Z-up room, the generated wall runs along V = -3.
            room(root / "public/scene.ply", -np.pi/2)
            cfg.update(rot=[-np.pi/2, 0, 0], floor=0, room=dict(C=[0, 0], A=[1, 0], N=[0, 1]))
            (root / "src/scene.json").write_bytes(json.dumps(cfg).encode())
            wall = subprocess.check_output([sys.executable, "-I", "-B", "tools/walls.py", "0.4,2", "-2,-3,2,-3"],
                                           cwd=root, env={**os.environ, "SPLAT_CACHE": str(root/"cache")},
                                           timeout=12)
            self.assertRegex(wall, rb"V -3\.00\d.*n=[1-9]\d+")

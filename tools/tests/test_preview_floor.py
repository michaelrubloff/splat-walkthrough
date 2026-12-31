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
            output = subprocess.check_output([sys.executable, "-I", "-B", str(WORKER), "1"],
                                             cwd=tmp, timeout=12)
            self.assertEqual(list(Path(tmp).iterdir()), [path.parent])
            return json.loads(output), up

    def test_alignment(self):
        for rx, rz, floor in [(0, 0, 0), (np.pi, 0, 0), (.17, -.11, 0), (0, 0, 5.2),
                              (np.pi-.09, .12, -5.2)]:
            with self.subTest(rx=rx, rz=rz, floor=floor):
                result, up = self.run_room(rx=rx, rz=rz, floor=floor)
                x, y, z = result["rot"]
                x += np.pi*result["flipX"]
                self.assertEqual(y, 0)
                got = [np.cos(x)*np.sin(z), np.cos(x)*np.cos(z), -np.sin(x)]
                self.assertGreater(np.dot(up, got), np.cos(np.deg2rad(.25)))
                self.assertAlmostEqual(result["floor"], floor, delta=.02)

    def test_declines(self):
        for args in [dict(kind="cloud"), dict(kind="split"), dict(rx=.9)]:
            with self.subTest(args=args):
                self.assertIsNone(self.run_room(**args)[0])

    def test_large_sample(self):
        result, _ = self.run_room(rx=np.pi, floor=5.2, n=120000)
        self.assertTrue(result["flipX"])
        self.assertAlmostEqual(result["floor"], 5.2, delta=.02)

    def test_survey_command_corrects_a_flipped_nonzero_room_frame(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for directory in ("tools", "src", "public"):
                (root / directory).mkdir()
            for name in ("floorfit.py", "scene.py"):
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

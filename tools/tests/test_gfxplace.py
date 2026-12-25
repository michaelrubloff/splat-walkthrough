"""End-to-end measurements on generated PLYs. Every measurement runs under a process timeout."""
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np

from test_wallat import lattice, write_ply


TOOLS = Path(__file__).resolve().parents[2] / "core/tools"


def plane(direction, center=(0, 0, 0), size=1, step=0.03):
    normal = np.array(direction)
    tangent = np.cross(normal, [0, 1, 0] if not normal[1] else [1, 0, 0])
    u, v = lattice(-size, size, -size, size, step)
    return center + np.outer(u, tangent) + np.outer(v, np.cross(normal, tangent))


def piece(mode, direction, *points, **extra):
    return dict(mode=mode, dir=direction, points=[dict(label=k, at=p) for k, p in points], **extra)


class PlacementTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.out = self.root / "tools/out"
        self.out.mkdir(parents=True)
        self.path = self.out / "gfx_placement.json"
        (self.root / "src").mkdir()
        for tool in ("scene.py", "gfxcover.py", "gfxplace.py"):
            if (TOOLS / tool).exists():
                shutil.copy2(TOOLS / tool, self.root / "tools")
        cfg = dict(ply="public/scene.ply", scale=1, flipX=False, rot=[0, 0, 0], floor=0,
                   room=dict(C=[0, 0], A=[1, 0], N=[0, 1]))
        (self.root / "src/scene.json").write_text(json.dumps(cfg), encoding="utf-8")

    def cover(self, xyz, *contacts, options=("--json", "cover.json")):
        write_ply(self.root / "public/scene.ply", xyz)
        items = [dict(name=str(i), kind="board", center=[0, 0, 0], corners=[[x, y, 0] for x in (-1, 1)
                      for y in (1, -1)], done=0, f1=1, inFrame=[1], **({} if c is None else {"contact": c}))
                 for i, c in enumerate(contacts)]
        (self.out / "gfx_projection.json").write_text(json.dumps(dict(items=items, fps=30, cam=[[0, 0, 4]])),
                                                     encoding="utf-8")
        result = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", *options], timeout=15,
                                cwd=self.root, capture_output=True, env=dict(os.environ, SPLAT_CACHE=str(self.root / "cache")))
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout, (self.root / "cover.json").read_bytes() if "--json" in options else None

    def measure(self, xyz, *contacts):
        self.cover(xyz, *contacts)
        return json.loads(self.path.read_bytes())["items"]

    def test_signed_wall_turned_wall_floor_and_ceiling(self):
        surfaces = [("wall", [0, 0, -1]), ("wall", [0.5, 0, -math.sqrt(3)/2]),
                    ("lie", [0, -1, 0]), ("hang", [0, 1, 0])]
        points, contacts = [], []
        for i, (mode, d) in enumerate(surfaces):
            origin = np.array([4*i, 0, 0])
            points.append(plane(d, origin))
            for gap in (0.1, 0, -0.1):
                contacts.append(piece(mode, d, ("middle", (origin - gap*np.array(d)).tolist())))
        for result, gap in zip(self.measure(np.vstack(points), *contacts), [0.1, 0, -0.1]*4, strict=True):
            self.assertAlmostEqual(result["gap"], gap, delta=0.01)
            self.assertEqual(result["limit"], 0.03)

    def test_tilt_missing_corner_sparse_and_retry(self):
        d = [0, 0, -1]
        tilted = piece("wall", d, ("middle", [0, 0, 0.01]), ("top left", [-0.5, 0.5, 0.09]),
                       ("bottom right", [0.5, -0.5, -0.07]), ("past edge", [1.5, 0, 0]))
        sparse = piece("wall", d, ("middle", [3, 0, 0]))
        retry = piece("wall", d, ("middle", [5, 0, 0.1]))
        xyz = np.vstack([plane(d), plane(d, [3, 0, 0], step=0.25), plane(d, [5, 0, 0], step=0.08)])
        wall, empty, wider = self.measure(xyz, tilted, sparse, retry)
        self.assertEqual(wall["worst"]["label"], "top left")
        self.assertAlmostEqual(wall["gap"], 0.01, places=5)
        self.assertIsNone(wall["points"][-1]["gap"])
        self.assertIsNone(empty["gap"])
        self.assertGreaterEqual(wider["points"][0]["n"], 12)
        self.assertAlmostEqual(wider["gap"], 0.1, places=5)

    def test_pipe_and_plate_distance(self):
        d = [0, 0, -1]
        xyz = np.vstack([plane(d), plane(d, [0, 0, 0.2], size=0.04, step=0.018)])
        wall = piece("wall", d, ("middle", [0, 0, 0.01]))
        label = piece("pin", d, ("anchor", [0.4, 0, 0]), behind=dict(at=[0.4, 0, 0.84], dir=d))
        board, pin = self.measure(xyz, wall, label)
        self.assertAlmostEqual(board["gap"], 0.01, places=5)
        self.assertAlmostEqual(board["points"][0]["inFront"], 0.19, places=5)
        self.assertAlmostEqual(pin["behind"], 0.84, places=5)

    def test_thin_deck_and_worst_support(self):
        d = [0, -1, 0]
        xyz = np.vstack([plane(d), plane(d, [0, -0.04, 0])])
        top, bottom = self.measure(xyz, piece("stand", d, ("middle", [0, 0.01, 0]), ("left", [0.5, 0.08, 0])),
                                   piece("hang", [0, 1, 0], ("rod", [0, -0.06, 0])))
        self.assertAlmostEqual(top["gap"], 0.08, places=5)
        self.assertAlmostEqual(bottom["gap"], 0.02, places=5)
        self.assertAlmostEqual(top["limit"], 0.04, delta=0.001)

    def test_both_slab_faces_and_pipe_below_ceiling(self):
        up = [0, 1, 0]
        # Exact planes, so distances have no surface noise or thickness bias.
        cases = [(0.30, 0.20), (0.15, 0.13), (0.15, 0.01)]
        xyz, contacts = [], []
        for i, (spacing, depth) in enumerate(cases):
            x = i * 4
            xyz.append(plane(up, [x, spacing, 0]))
            xyz.append(plane(up, [x, 0, 0], size=0.06 if i == 2 else 1))
            contacts.append(piece("hang", up, ("rod", [x, depth, 0])))
        rows = self.measure(np.vstack(xyz), *contacts)
        for row, (spacing, depth) in zip(rows, cases, strict=True):
            with self.subTest(depth=depth):
                np.testing.assert_allclose(row["points"][0]["surfaces"], [-depth, spacing - depth], atol=1e-6)

    def test_haze_chained_to_wall_and_clean_front(self):
        d = [0, 0, -1]
        rng = np.random.default_rng(17)
        xyz, contacts, expected = [], [], []
        for i, count in enumerate([0, 60, 125, 250]):
            x = i * 2
            # 125 extra splats in 1125 total is about 11%. No depth break separates them.
            z = rng.normal(0, 0.008, 1000) if not count else np.zeros(1000)
            expected.append(0.01 - np.percentile(z, 95))
            depth = np.concatenate([z, np.linspace(0.02, 0.45, count)])
            xy = rng.uniform(-0.06, 0.06, (len(depth), 2))
            xyz.append(np.column_stack([xy[:, 0] + x, xy[:, 1], depth]))
            contacts.append(piece("wall", d, ("middle", [x, 0, 0.01])))
        for i, row in enumerate(self.measure(np.vstack(xyz), *contacts)):
            with self.subTest(wall=i):
                self.assertAlmostEqual(row["gap"], expected[i], delta=0.005)

    def test_one_bad_contact_preserves_other_measurements(self):
        d = [0, 0, -1]
        wall = piece("wall", d, ("middle", [0, 0, 0.06]))
        first, bad, last = self.measure(plane(d), wall, {"error": "label: undefined pin direction"}, wall)
        self.assertEqual(bad, {"name": "1", "error": "label: undefined pin direction"})
        for row in (first, last):
            self.assertAlmostEqual(row["gap"], 0.06)

    def test_cover_bytes_probe_and_error(self):
        d = [0, 0, -1]
        xyz = plane(d)
        contact = piece("wall", d, ("middle", [0, 0, 0]))
        original = self.cover(xyz, None)
        self.assertFalse(self.path.exists())
        self.cover(xyz, contact, options=())
        self.assertFalse(self.path.exists())
        self.cover(xyz, contact, options=("--json", "cover.json", "--projection", "tools/out/gfx_projection.json"))
        self.assertFalse(self.path.exists())
        self.assertEqual(self.cover(xyz, contact), original)
        self.assertIn("items", json.loads(self.path.read_bytes()))
        self.assertEqual(self.cover(xyz, {"mode": "wall"}), original)
        self.assertIn("error", json.loads(self.path.read_bytes()))

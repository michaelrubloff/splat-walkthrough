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

    def board(self, x, half, gap=0.01, height=0.2765, turn=0.0):
        """A flat back `half` m each side of x, facing +z, `gap` in front of z = 0 at its middle."""
        def at(u, v):
            return [x + u*math.cos(turn), v, gap + u*math.sin(turn)]
        d = [math.sin(turn), 0, -math.cos(turn)]
        return piece("wall", d, ("middle", at(0, 0)), ("top left", at(-half, height)), ("top right", at(half, height)),
                     ("bottom left", at(-half, -height)), ("bottom right", at(half, -height)))

    def test_board_wider_than_its_pillar(self):
        # The measured cases: a 2.00 m board and a 1.30 m neon on a 0.97 m pillar that is not centered behind them.
        def pillar(x):
            u, v = lattice(-0.72, 0.25, -1, 1, 0.025)
            return np.column_stack([x + u, v, np.zeros_like(u)])
        # Past the pillar's right edge, within reach of the neon's corners, stand other surfaces.
        u, v = lattice(0.35, 0.9, -1, 1, 0.025)
        behind = np.column_stack([4 + u, v, np.where(v > 0, -0.32, -0.41)])
        whole, neon, turned, flush = self.measure(np.vstack([pillar(0), pillar(4), behind]),
            self.board(0, 1.0), self.board(4, 0.65, height=0.18), self.board(0, 0.65, turn=math.radians(-4.4)),
            self.board(-0.235, 0.45))
        self.assertAlmostEqual(whole["overhang"]["left"], 0.28, delta=0.03)
        self.assertAlmostEqual(whole["overhang"]["right"], 0.75, delta=0.03)
        self.assertAlmostEqual(whole["backed"], 0.485, delta=0.03)
        self.assertAlmostEqual(neon["overhang"]["right"], 0.40, delta=0.03)
        self.assertNotIn("left", neon["overhang"])
        self.assertAlmostEqual(neon["gap"], 0.01, delta=0.005)
        self.assertEqual([p["label"] for p in neon["points"] if "beyond" in p], ["top right", "bottom right"])
        self.assertAlmostEqual(neon["worst"]["gap"], 0.01, delta=0.005)
        # A panel turned a little off the wall still has it behind its left end: that is a gap, not overhang.
        self.assertEqual(list(turned["overhang"]), ["right"])
        self.assertAlmostEqual(turned["backedGap"][0], 0.01 - 0.25*math.sin(math.radians(4.4)), delta=0.01)
        self.assertAlmostEqual(turned["backedGap"][1], 0.01 + 0.65*math.sin(math.radians(4.4)), delta=0.01)
        self.assertNotIn("overhang", flush)
        self.assertAlmostEqual(flush["gap"], 0.01, delta=0.005)

    def test_overhang_above_a_beam_and_over_a_groove(self):
        u, v = lattice(-1, 1, -0.10, 0.10, 0.025)
        beam = np.column_stack([u, v, np.zeros_like(u)])
        u, v = lattice(-1, 1, -1, 1, 0.025)
        grooved = np.column_stack([5 + u, v, np.where(np.abs(u - 0.3) < 0.1, -0.2, 0)])
        tall, wall = self.measure(np.vstack([beam, grooved]), self.board(0, 0.6), self.board(5, 0.8))
        self.assertEqual(sorted(tall["overhang"]), ["bottom", "top"])
        self.assertAlmostEqual(tall["backed"], 0.36, delta=0.06)
        self.assertNotIn("overhang", wall)

    def test_rods_past_a_deck_edge(self):
        up = [0, 1, 0]
        u, v = lattice(-0.4, 0.4, -0.5, 0.5, 0.025)
        deck = np.column_stack([u, np.zeros_like(u), v])
        board = piece("hang", up, ("left rod", [-1.18, -0.01, 0]), ("middle rod", [0, -0.01, 0]),
                      ("right rod", [0.48, -0.01, 0]))
        near_edge = piece("hang", up, ("left rod", [-0.38, -0.01, 0]), ("right rod", [0.38, -0.01, 0]))
        hung, held = self.measure(deck, board, near_edge)
        self.assertIsNone(hung["points"][0]["gap"])
        self.assertAlmostEqual(hung["points"][1]["gap"], 0.01, delta=0.003)
        # 8 cm past a densely captured edge the probe still finds the deck beside the line.
        self.assertIsNone(hung["points"][2]["gap"])
        self.assertTrue(hung["points"][2]["beside"])
        for p in held["points"]:
            self.assertAlmostEqual(p["gap"], 0.01, delta=0.003)

    def test_pin_on_a_round_column(self):
        # The tiled column: radius 0.50 m, 4 mm of noise. The pin comes down at 26 degrees off square, 0.02 m into the tile.
        rng = np.random.default_rng(5)
        angle, y = rng.uniform(-1, 1, 6000), rng.uniform(-0.8, 0.8, 6000)
        radius = 0.50 + rng.normal(0, 0.004, 6000)
        xyz = np.column_stack([radius*np.sin(angle), y, radius*np.cos(angle)])
        slant = math.radians(26.3)
        d = [0, -math.sin(slant), -math.cos(slant)]
        touching, floating, sunk = self.measure(xyz, *[piece("pin", d, ("anchor", [0, 0, 0.50 + g])) for g in (-0.015, 0.10, -0.10)])
        self.assertAlmostEqual(touching["gap"], -0.02, delta=0.008)
        self.assertLess(abs(touching["gap"]), touching["limit"])
        self.assertEqual(touching["by"], "normal")
        self.assertAlmostEqual(floating["gap"], 0.10, delta=0.012)
        self.assertAlmostEqual(floating["along"], 0.10/math.cos(slant), delta=0.012)
        self.assertAlmostEqual(sunk["gap"], -0.10, delta=0.02)

    def test_sparse_steel_far_off_square(self):
        # The steel column: 1000 splats a square meter, the pin 52 degrees off square and 0.12 m in front of it.
        rng = np.random.default_rng(9)
        count = 1000*4
        xyz = np.column_stack([rng.uniform(-1, 1, (count, 2)), rng.normal(0, 0.005, count)])
        slant = math.radians(52)
        pin = piece("pin", [math.sin(slant), 0, -math.cos(slant)], ("anchor", [-0.15, 0, 0.12]))
        row, = self.measure(xyz, pin)
        self.assertAlmostEqual(row["gap"], 0.12, delta=0.015)
        self.assertAlmostEqual(row["along"], 0.12/math.cos(slant), delta=0.015)
        self.assertTrue(row["sparse"])
        low, high = row["range"]
        self.assertLessEqual(low, row["gap"])
        self.assertGreater(high, 0.115)

    def test_too_few_splats_for_a_plane_uses_the_line(self):
        up = [0, 1, 0]
        u, v = lattice(-1, 1, -1, 1, 0.06)
        row, = self.measure(np.column_stack([u, np.zeros_like(u), v]), piece("hang", up, ("rod", [0, -0.02, 0])))
        self.assertEqual(row["by"], "ray")
        self.assertTrue(row["sparse"])
        self.assertAlmostEqual(row["gap"], 0.02, places=5)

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

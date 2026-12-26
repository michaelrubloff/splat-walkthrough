"""Measurements and the placement sheet on generated scans. Every measurement runs under a process timeout."""
import faulthandler
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
from PIL import Image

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
        result = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", *options], timeout=60,
                                cwd=self.root, capture_output=True, env=dict(os.environ, SPLAT_CACHE=str(self.root / "cache")))
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout, (self.root / "cover.json").read_bytes() if "--json" in options else None

    def measure(self, xyz, *contacts):
        self.cover(xyz, *contacts)
        return json.loads(self.path.read_bytes())["items"]

    def test_cover_follows_the_cable_and_uses_the_lantern_body(self):
        # A small obstacle hides the middle of the lantern but leaves the sagging cable clear.
        self.cover(plane([0, 0, -1], [0, 0, 2], size=0.09, step=0.01), None, None)
        path = self.out / "gfx_projection.json"
        data = json.loads(path.read_bytes())
        string, lamp = data["items"]
        string.update(kind="festoon", coveragePoints=[[x, x*x - 1, 0] for x in np.linspace(-1, 1, 9)])
        lamp["kind"] = "lantern"
        path.write_text(json.dumps(data), encoding="utf-8")
        result = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", "--json", "cover.json"],
                                cwd=self.root, capture_output=True, timeout=60, check=True,
                                env=dict(os.environ, SPLAT_CACHE=str(self.root / "cache")))
        a, b = json.loads((self.root / "cover.json").read_bytes())["items"]
        self.assertEqual(a["rows"], [[0, 0]])
        self.assertAlmostEqual(b["rows"][0][1], 1/9)
        self.assertIn(b"partly covered", result.stdout)
        self.assertNotIn(b"move it", result.stdout)

    def test_bolts_face_different_supports_and_lantern_checks_its_fixing(self):
        string = piece("pin", [-1, 0, 0], ("first bolt", [-1, 2, 0]), ("second bolt", [1, 2, 0]))
        string["points"][1]["dir"] = [1, 0, 0]
        wall = piece("wall", [-1, 0, 0], ("bracket", [-1, 2, 0]))
        hung = piece("hang", [0, 1, 0], ("ceiling fixing", [0, 3, 0]))
        xyz = np.vstack([plane([1, 0, 0], [x, 2, 0], size=0.4) for x in (-1, 1.1)]
                        + [plane([0, 1, 0], [0, 3, 0], size=0.4)])
        ends, bracket, fixing = self.measure(xyz, string, wall, hung)
        self.assertEqual(ends["worst"]["label"], "second bolt")
        self.assertAlmostEqual(ends["gap"], 0.1, places=5)
        for reading in (bracket, fixing):
            self.assertAlmostEqual(reading["gap"], 0, places=5)
            self.assertNotIn("overhang", reading)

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


def wall_board(gap=0.06, **extra):
    """A 0.5 m board that faces +z in front of a wall at z = 0, and the film's picture data for it."""
    corners = [[-0.25, 1.25, gap], [0.25, 1.25, gap], [-0.25, 0.75, gap], [0.25, 0.75, gap]]
    order = [0, 1, 3, 2, 0]
    sides = [np.linspace(corners[i], corners[j], 17) for i, j in zip(order, order[1:])]
    pixels = [np.column_stack([960 + 800*s[:, 0], 540 - 800*(s[:, 1] - 1)]).tolist() for s in sides]
    return dict(dict(name="board", kind="board", mode="wall", frame=7, dir=[0, 0, -1], facing=[0, 0, 1], lens=[0, 1, 4],
                     gap=gap, limit=0.03, worst=dict(label="middle", gap=gap), points=[dict(label="middle", gap=gap)],
                     contacts=[dict(label="middle", at=[0, 1, gap], pixel=[960, 540])], face=corners,
                     outline=pixels, world=[s.tolist() for s in sides], endBlurShare=0.031), **extra)


def splats(xyz, color=(0.2, 0.4, 0.9)):
    xyz = np.asarray(xyz, dtype=float)
    return dict(x=xyz[:, 0], h=xyz[:, 1], z=xyz[:, 2], op=np.full(len(xyz), 0.9), col=np.tile(color, (len(xyz), 1)))


class PlacementSheetTests(unittest.TestCase):
    def setUp(self):
        faulthandler.dump_traceback_later(60, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        sys.path.insert(0, str(TOOLS))
        self.addCleanup(sys.path.remove, str(TOOLS))
        import gfxplace
        self.tool = gfxplace
        self.wall = splats(plane([0, 0, -1], center=(0, 1, 0), size=1))

    def still(self, frame=7, size=(1920, 1080), color=(180, 20, 20)):
        path = self.root / f"{frame}.png"
        Image.new("RGB", size, color).save(path)
        return path

    def sheets(self, *items, size=(1920, 1080), world=None, images=None):
        images = {it["frame"]: self.still(it["frame"], size) for it in items} if images is None else images
        return self.tool.sheets(dict(size=list(size), items=list(items)), images, world or self.wall)

    @staticmethod
    def near(image, color, tolerance=12):
        return (np.abs(np.asarray(image, dtype=int) - color) <= tolerance).all(axis=2)

    def test_dressing_shows_the_fixing_and_the_bolt_that_missed(self):
        string = wall_board(kind="festoon", mode="pin", face=None, points=[
            dict(label="first bolt", gap=0), dict(label="second bolt", gap=None)],
            contacts=[dict(label="first bolt", at=[1, 1, 0], pixel=None),
                      dict(label="second bolt", at=[0, 1, 0], dir=[1, 0, 0], pixel=[960, 540])])
        lamp = wall_board(kind="lantern")
        self.assertEqual(self.tool.shown_point(string)["label"], "second bolt")
        self.assertIn("cable at rest", self.tool.caption(string))
        self.assertIn("lantern at rest", self.tool.caption(lamp))
        (sheet,), messages = self.sheets(string, lamp)
        self.assertEqual(messages, [])
        self.assertTrue(self.near(sheet, self.tool.MISSING).any())

    def test_three_columns_with_an_outline_only_on_the_first(self):
        (sheet,), messages = self.sheets(wall_board())
        self.assertEqual(messages, [])
        self.assertEqual(sheet.width, 1600)
        red = self.near(sheet, (180, 20, 20))
        self.assertTrue(red[150, 4] and red[150, 520] and red[150, 540] and red[150, 1060])
        self.assertFalse(red[:, 528:536].any() or red[:, 1064:].any())
        line = self.near(sheet, self.tool.LINE)
        self.assertTrue(line[:297, :528].any())
        self.assertFalse(line[:297, 528:1064].any())
        self.assertTrue(line[:297, 1072:].any())  # the piece in the side cut
        blue = self.near(sheet, (51, 102, 230), 3)
        self.assertTrue(blue[:297, 1072:].any())  # the wall in its own color
        self.assertFalse(blue[:, :1064].any())

    def test_dashes_only_over_what_the_scan_covers(self):
        item = wall_board()
        points = np.concatenate([np.array(line) for line in item["world"]])
        self.assertFalse(self.tool.hidden(self.wall, item["lens"], points).any())
        # A dense post halfway to the board's right side.
        post = np.random.default_rng(1).uniform([0.08, 0.5, 2.0], [0.2, 1.5, 2.1], (4000, 3))
        world = {k: np.concatenate([self.wall[k], splats(post)[k]]) for k in self.wall}
        hidden = self.tool.hidden(world, item["lens"], points)
        self.assertTrue(hidden[points[:, 0] > 0.2].all())
        self.assertFalse(hidden[points[:, 0] < 0.05].any())
        (clear,), _ = self.sheets(item)
        (sheet,), _ = self.sheets(item, world=world)

        def drawn(image, x):  # the share of a side of the outline that is drawn
            column = self.near(image.crop((x - 3, 100, x + 4, 197)), self.tool.LINE, 40).any(axis=1)
            return column.mean()
        left, right = round((960 - 200) * 0.275), round((960 + 200) * 0.275)
        self.assertGreater(drawn(clear, right), 0.95)
        self.assertGreater(drawn(sheet, left), 0.95)
        self.assertTrue(0.3 < drawn(sheet, right) < 0.8, drawn(sheet, right))

    def test_ground_pieces_are_never_dashed(self):
        # As in gfxcover.py: a grazing sight line cannot tell the ground itself from something in front of it.
        post = np.random.default_rng(1).uniform([0.08, 0.5, 2.0], [0.2, 1.5, 2.1], (4000, 3))
        world = {k: np.concatenate([self.wall[k], splats(post)[k]]) for k in self.wall}
        for kind in ("paint", "route"):
            with self.subTest(kind=kind):
                item = wall_board(name=kind, kind=kind, mode="lie", dir=[0, -1, 0])
                del item["face"], item["facing"]
                self.assertTrue(self.tool.hidden(world, item["lens"], np.concatenate(item["world"])).any())
                (clear,), _ = self.sheets(item)
                (sheet,), messages = self.sheets(item, world=world)
                self.assertEqual(messages, [])
                frame = (0, 0, 528, 297)
                self.assertEqual(sheet.crop(frame).tobytes(), clear.crop(frame).tobytes())

    def test_the_foot_of_a_standing_piece_is_not_dashed_by_its_own_ground(self):
        ground = splats(plane([0, -1, 0], center=(0, 0.55, 1), size=2))
        item = wall_board(mode="stand", dir=[0, -1, 0])
        item["contacts"][0]["at"] = [0, 0.55, 0.06]
        for corner in item["face"][2:]:
            corner[1] = 0.55
        low = [(np.array(line) - [0, 0.2, 0]).tolist() for line in item["world"]]  # its bottom edge is on the ground
        item["world"] = low
        self.assertTrue(self.tool.hidden(ground, item["lens"], low[2]).any())
        blocker = np.random.default_rng(1).uniform([0.08, 0.5, 2.0], [0.2, 1.5, 2.1], (4000, 3))
        blocked = {k: np.concatenate([ground[k], splats(blocker)[k]]) for k in ground}
        frame = (0, 0, 528, 297)
        (clear,), _ = self.sheets(item)
        (sheet,), _ = self.sheets(item, world=ground)
        self.assertEqual(sheet.crop(frame).tobytes(), clear.crop(frame).tobytes())
        with mock.patch.object(self.tool, "_stroke", wraps=self.tool._stroke) as stroke:
            (behind,), _ = self.sheets(item, world=blocked)
        self.assertNotEqual(behind.crop(frame).tobytes(), clear.crop(frame).tobytes())
        # The blocker hides the whole right side: all of it is dashed but the lowest 0.12 m.
        right = np.array(low[1])
        middles = (right[:-1] + right[1:]) / 2
        self.assertTrue(self.tool.hidden(blocked, item["lens"], middles).all())
        dashed = stroke.call_args_list[0].args[2][1]
        self.assertEqual(dashed.tolist(), (middles[:, 1] - 0.55 > 0.12).tolist())

    def test_hidden_agrees_with_gfxcover(self):
        rng = np.random.default_rng(2)
        cloud = rng.uniform([-1, 0, 1], [1, 2, 3], (3000, 3))
        world, lens = splats(cloud), np.array([0., 1, 4])
        points = rng.uniform([-1, 0, -0.1], [1, 2, 0.1], (200, 3))
        # gfxcover.py's covered(), with a grid over the same box.
        lo = np.minimum(points.min(0), lens) - 1
        hi = np.maximum(points.max(0), lens) + 1
        dims = np.ceil((hi - lo) / 0.12).astype(int) + 1
        grid = np.bincount(np.ravel_multi_index(((cloud - lo) / 0.12).astype(int).T, dims), weights=world["op"],
                           minlength=int(dims.prod()))
        expected = []
        for p in points:
            d = p - lens
            length = np.linalg.norm(d)
            t = np.arange(0.5, length - 0.5, 0.06)
            q = ((lens + np.outer(t, d / length) - lo) / 0.12).astype(int)
            expected.append(grid[np.unique(np.ravel_multi_index(q.T, dims))].sum() > 3)
        self.assertTrue(any(expected) and not all(expected))
        self.assertEqual(self.tool.hidden(world, lens, points).tolist(), expected)

    def test_crop_stays_inside_the_frame_and_under_three_times(self):
        for box in ([0, 0, 40, 30], [1900, 1060, 1920, 1080], [900, 500, 902, 501], [0, 0, 1920, 1080], [300, 200, 900, 260]):
            with self.subTest(box=box):
                x0, y0, x1, y1 = self.tool.crop_box(box, (1920, 1080), (528, 297))
                self.assertTrue(0 <= x0 <= box[0] and 0 <= y0 <= box[1] and box[2] <= x1 <= 1920 and box[3] <= y1 <= 1080)
                self.assertLessEqual(min(528 / (x1 - x0), 297 / (y1 - y0)), 3)
        self.assertEqual(self.tool.crop_box([800, 400, 1200, 800], (1920, 1080), (528, 297)), (466, 300, 1533, 900))

    def test_a_still_of_another_size_than_the_film(self):
        item = wall_board()
        (small,), _ = self.sheets(item)
        doubled = dict(item, outline=(2 * np.array(item["outline"])).tolist(),
                       contacts=[dict(item["contacts"][0], pixel=[1920, 1080])])
        (large,), _ = self.sheets(doubled, size=(3840, 2160), images={7: self.still()})
        self.assertEqual(small.tobytes(), large.tobytes())

    def test_a_portrait_film(self):
        item = wall_board()
        item["outline"] = (np.array(item["outline"]) - [420, -420]).tolist()
        (sheet,), messages = self.sheets(item, size=(1080, 1920))
        self.assertEqual(messages, [])
        red = np.argwhere(self.near(sheet, (180, 20, 20))[:, :528])
        height, width = np.ptp(red, axis=0) + 1
        self.assertAlmostEqual(width / height, 1080 / 1920, delta=0.01)

    def test_five_pieces_make_two_sheets(self):
        items = [wall_board(name=f"board{i}", frame=i) for i in range(5)]
        (first, second), _ = self.sheets(*items)
        self.assertEqual(first.height, 4 * second.height)

    def test_the_bar_in_the_side_cut_is_as_long_as_the_gap(self):
        per_meter = 528 / 1.5
        for gap in (0.06, 0.2, -0.05):
            with self.subTest(gap=gap):
                (sheet,), _ = self.sheets(wall_board(gap))
                bar = np.argwhere(self.near(sheet.crop((1072, 0, 1600, 297)), self.tool.BAR, 5))
                self.assertAlmostEqual(np.ptp(bar[:, 1]) + 1, abs(gap) * per_meter, delta=3)
        # A rod under a ceiling: the bar stands upright.
        rod = wall_board(0.3, mode="hang", dir=[0, 1, 0], worst=dict(label="rod", gap=0.3), points=[dict(label="rod", gap=0.3)],
                         contacts=[dict(label="rod", at=[0, 1.7, 0.3], pixel=None)])
        ceiling = splats(plane([0, 1, 0], center=(0, 2, 0)))
        (sheet,), _ = self.sheets(rod, world=ceiling)
        bar = np.argwhere(self.near(sheet.crop((1072, 0, 1600, 297)), self.tool.BAR, 5))
        self.assertAlmostEqual(np.ptp(bar[:, 0]) + 1, 0.3 * per_meter, delta=3)

    def cut(self, item, world):
        """Masks of the side cut: the bar, the piece, and the test wall's blue."""
        (sheet,), messages = self.sheets(item, world=world)
        self.assertEqual(messages, [])
        cell = sheet.crop((1072, 0, 1600, 297))
        return self.near(cell, self.tool.BAR, 5), self.near(cell, self.tool.LINE), self.near(cell, (51, 102, 230), 3)

    @staticmethod
    def columns(mask):
        found = np.flatnonzero(mask.any(axis=0))
        return found.min(), found.max()

    def test_the_bar_runs_from_the_back_of_the_piece_to_the_wall(self):
        for gap in (0.2, -0.2):  # in air, the wall is ahead of the piece (right); sunk, behind it (left)
            with self.subTest(gap=gap):
                item = wall_board(gap)
                for corner in item["face"]:  # the face stands 0.1 m in front of the back, where the gap starts
                    corner[2] += 0.1
                bar, piece, wall = self.cut(item, self.wall)
                self.assertTrue(piece.any() and wall.any())
                ends = self.columns(bar)
                start, end = ends if gap > 0 else ends[::-1]
                for name, mask, x in (("piece", piece, start), ("wall", wall, end)):
                    for column in self.columns(mask):
                        self.assertAlmostEqual(column, x, delta=3, msg=name)

    def test_the_cut_is_square_to_a_slanted_surface(self):
        per_meter, gap, a = 528 / 1.5, 0.2, math.radians(25)
        for name, normal in (("turned", [math.sin(a), 0, -math.cos(a)]), ("leaning", [0, math.sin(a), -math.cos(a)])):
            with self.subTest(name):
                at = np.array([0, 1, 0]) - gap * np.array(normal)
                item = wall_board(gap, points=[dict(label="middle", gap=gap, normal=normal)],
                                  contacts=[dict(label="middle", at=at.tolist(), pixel=None)])
                bar, _, wall = self.cut(item, splats(plane(normal, center=(0, 1, 0))))
                left, right = self.columns(bar)
                if name == "turned":  # the wall is one upright line at the bar's far end, not a smear
                    self.assertAlmostEqual(right - left + 1, gap * per_meter, delta=3)
                    for column in self.columns(wall):
                        self.assertAlmostEqual(column, right, delta=3)
                else:  # the bar climbs with the normal, and ends on the leaning wall
                    x = 264 + per_meter * gap * math.cos(a) / 2
                    y = 148.5 - per_meter * gap * math.sin(a) / 2
                    around = np.s_[round(y) - 3:round(y) + 4, round(x) - 3:round(x) + 4]
                    self.assertTrue(bar[around].any())
                    self.assertTrue(wall[round(y) - 20:round(y) + 21, round(x) - 14:round(x) + 15].any())

    def test_the_cut_leaves_out_splats_off_its_plane(self):
        yellow = (0.9, 0.9, 0.1)
        for x, shown in ((0.1, True), (-0.1, True), (0.2, False), (-0.2, False)):
            with self.subTest(x=x):
                extra = splats([[x, 1.2, 0.3]], yellow)
                (sheet,), _ = self.sheets(wall_board(), world={k: np.concatenate([self.wall[k], extra[k]]) for k in self.wall})
                self.assertEqual(self.near(sheet, (230, 230, 26), 3)[:297, 1072:].any(), shown)

    def test_a_rod_and_a_post_are_drawn_upright(self):
        per_meter = 528 / 1.5
        # The face is 0.2 m in front of the rod or post, and 0.2 m short of the surface.
        for mode, y, up, face in (("hang", 1.7, 1, (1.5, 1.2)), ("stand", 0, -1, (0.5, 0.2))):
            with self.subTest(mode=mode):
                corners = [[x, h, 0.2] for h in face for x in (-0.25, 0.25)]
                item = wall_board(0.1, mode=mode, dir=[0, up, 0], face=corners, points=[dict(label="foot", gap=0.1)],
                                  worst=dict(label="foot", gap=0.1), contacts=[dict(label="foot", at=[0, y, 0], pixel=None)])
                _, piece, _ = self.cut(item, splats(plane([0, up, 0], center=(0, y + 0.1 * up, 0))))
                rows = [round(148.5 - per_meter * (h - (y + 0.05 * up))) for h in (y - 0.03 * up, y - 0.17 * up)]
                rod = piece[min(rows):max(rows)]
                self.assertTrue(rod.any(axis=1).all())
                for column in self.columns(rod):  # the piece faces left, so its rod is in the middle and its face 70 px left
                    self.assertAlmostEqual(column, 264, delta=3)

    def test_the_cut_is_at_the_rod_that_reaches_nothing(self):
        contacts = [dict(label=k, at=[x, 1.7, 0], pixel=None) for k, x in (("left rod", -0.2), ("right rod", 0.2))]
        item = wall_board(mode="hang", dir=[0, 1, 0], contacts=contacts, worst=dict(label="left rod", gap=0.01),
                          points=[dict(label="left rod", gap=0.01), dict(label="right rod", gap=None)])
        self.assertEqual(self.tool.shown_point(item)["label"], "right rod")
        (sheet,), _ = self.sheets(item)
        self.assertFalse(self.near(sheet.crop((1072, 0, 1600, 297)), self.tool.BAR, 5).any())
        self.assertIn("no surface at right rod", self.tool.caption(item))

    def test_caption(self):
        self.assertEqual(self.tool.caption(wall_board()),
                         "board   frame 7   gap +0.06 m at middle (limit 0.03 m)   blur at its softest end 3.1 % of the capitals")
        self.assertIn("gap 0.00 m at middle", self.tool.caption(wall_board(-0.004)))
        self.assertIn("overhangs 0.40 m right", self.tool.caption(wall_board(overhang=dict(right=0.4))))
        self.assertIn("surface uncertain", self.tool.caption(
            wall_board(points=[dict(label="middle", gap=0.06, surfaces=[-0.2, 0.06])])))
        self.assertIn("outline approximate", self.tool.caption(wall_board(kind="title", approximate=True)))
        self.assertIn("not its backing", self.tool.caption(wall_board(kind="neon")))
        free = dict(name="arrow", kind="arrow", mode="free", frame=1, points=[], gap=None)
        self.assertEqual(self.tool.caption(free), "arrow   frame 1   free standing, no gap to measure")

    def test_a_piece_that_cannot_be_drawn_leaves_the_others(self):
        good, bad = wall_board(), wall_board(name="bad", contacts=[])
        lost = wall_board(name="lost", frame=8)
        sheets, messages = self.sheets(good, bad, lost, images={7: self.still()})
        self.assertEqual(sheets[0].tobytes(), self.sheets(good)[0][0].tobytes())
        self.assertEqual(len(messages), 2)
        self.assertRegex(messages[0], "^placement sheet leaves out bad: ")
        self.assertEqual(messages[1], "placement sheet leaves out lost: no still of frame 8 with graphics")

    def test_free_ground_and_edge_on_pieces_draw(self):
        ground = [wall_board(name=k, kind=k, mode="lie", dir=[0, -1, 0]) for k in ("paint", "route")]
        for item in ground:
            del item["face"], item["facing"]
        arrow = wall_board(name="arrow", kind="arrow", mode="free", dir=None, points=[], contacts=[])
        arrow["gap"] = None
        for key in ("face", "facing", "worst", "limit"):
            del arrow[key]
        blade = wall_board(name="blade", kind="blade")
        blade["face"] = [[0, 1.25, 0.6], [0, 1.25, 0.1], [0, 0.75, 0.6], [0, 0.75, 0.1]]
        sheets, messages = self.sheets(*ground, arrow, blade)
        self.assertEqual((len(sheets), messages), (1, []))

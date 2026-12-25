import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_wallat import ROOM, ROOT, SCENE_PY, lattice, write_ply

SPANCLEAR_PY = ROOT / "core/tools/spanclear.py"
FLOOR = 0.04


class SpanClearTests(unittest.TestCase):
    """Two columns 6 m apart, a beam across the middle and a floor whose far half was not captured."""

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.proj = Path(temp.name) / "a project with a space"
        (cls.proj / "tools").mkdir(parents=True)
        (cls.proj / "src").mkdir()
        shutil.copy2(SCENE_PY, cls.proj / "tools/scene.py")
        shutil.copy2(SPANCLEAR_PY, cls.proj / "tools/spanclear.py")
        cls.env = dict(os.environ, SPLAT_CACHE=str(Path(temp.name) / "cache"), PYTHONDONTWRITEBYTECODE="1")
        cfg = {"ply": "public/scene.ply", "scale": 1.0, "flipX": False, "rot": [0.0, 0.0, 0.0], "floor": 0.0, "room": ROOM}
        (cls.proj / "src/scene.json").write_text(json.dumps(cfg), encoding="utf-8")
        rng = np.random.default_rng(3)
        parts = []

        def add(u, v, h):
            u, v = np.asarray(u, float), np.asarray(v, float)
            (cx, cz), (ax, az), (nx, nz) = ROOM["C"], ROOM["A"], ROOM["N"]
            xyz = np.column_stack([cx + u * ax + v * nx, np.asarray(h, float), cz + u * az + v * nz])
            parts.append(xyz + rng.normal(0.0, 0.005, xyz.shape))

        for u in (-0.1, 6.1):  # the columns' faces toward each other are at u = 0 and u = 6
            for side in (-0.1, 0.1):
                v, h = lattice(-0.1, 0.1, 0.0, 4.0)
                add(np.full_like(v, u + side), v, h)
        v, h = lattice(-1.0, 1.0, 2.9, 3.1)  # the beam: its face at u = 3, from 2.9 to 3.1 m
        add(np.full_like(v, 3.0), v, h)
        for v0 in (-0.2, 0.2):  # a box round the first column's foot, its top 0.9 m up: no floor
            u, h = lattice(-0.3, 0.35, 0.0, 0.9)
            add(u, np.full_like(u, v0), h)
        u, v = lattice(-0.3, 0.35, -0.2, 0.2, 0.02)
        add(u, v, np.full_like(u, 0.9))
        u, v = lattice(-1.0, 3.0, -1.0, 1.0)
        add(u, v, np.full_like(u, FLOOR))
        u, v = lattice(0.0, 4.0, 3.0, 5.0)  # beside them, a floor under a soffit
        add(u, v, np.full_like(u, FLOOR))
        add(u, v, np.full_like(u, 3.05))
        write_ply(cls.proj / "public/scene.ply", np.vstack(parts))

    def files(self):
        return {str(p.relative_to(self.proj)): (p.stat().st_size, p.stat().st_mtime_ns) for p in self.proj.rglob("*")
                if p.is_file() and "__pycache__" not in p.parts}

    def run_tool(self, *args):
        return subprocess.run([sys.executable, "-I", "tools/spanclear.py", *args], cwd=self.proj, env=self.env,
                              capture_output=True, text=True, timeout=60)

    def span(self, *args):
        result = self.run_tool(*args, "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.strip().splitlines()
        self.assertEqual(len(lines), 1, result.stdout)
        return json.loads(lines[0])

    def test_a_clear_span_holds_at_both_ends_and_finds_the_floor(self):
        before = self.files()
        fit = self.span("0,0,3.6", "6,0,3.6", "--sag", "0.2", "--drop", "0.1")
        self.assertEqual(set(fit), {"held", "hits", "floor", "unmeasured", "samples", "sag"})
        self.assertGreater(min(fit["held"]), 5)
        self.assertEqual(fit["hits"], [])
        self.assertAlmostEqual(fit["floor"], FLOOR, delta=0.05)
        self.assertGreater(fit["unmeasured"], fit["samples"] * 0.3)
        self.assertLess(fit["unmeasured"], fit["samples"] * 0.7)
        self.assertEqual(self.files(), before)  # it writes nothing in the project

    def test_the_ground_is_the_level_the_string_is_on(self):
        # hung 5 m over the same floor it is still found, and 9 m over it there is none within reach
        self.assertAlmostEqual(self.span("0,0,5", "6,0,5", "--sag", "0.2")["floor"], FLOOR, delta=0.05)
        self.assertIsNone(self.span("0,0,9", "6,0,9", "--sag", "0.2")["floor"])

    def test_low_pins_still_find_the_ground(self):
        # pinned at head height, at the knee and on the floor itself: the ground is there, and never "not captured"
        for y in (1.4, 0.6, FLOOR):
            with self.subTest(y=y):
                fit = self.span(f"0,0,{y}", f"6,0,{y}", "--sag", "0.3")
                self.assertGreater(min(fit["held"]), 5)
                self.assertIsNotNone(fit["floor"])
                self.assertAlmostEqual(fit["floor"], FLOOR, delta=0.05)

    def test_a_beam_at_the_cables_own_height_is_not_the_ground(self):
        # a soffit just over the cable, with the floor captured under it
        fit = self.span("0,4,3.0", "4,4,3.0", "--sag", "0.05")
        self.assertAlmostEqual(fit["floor"], FLOOR, delta=0.05)

    def test_a_pin_off_the_column_is_not_held(self):
        fit = self.span("0.3,0,3.6", "6,0,3.6", "--sag", "0.2")
        self.assertLess(fit["held"][0], 5)
        self.assertGreater(fit["held"][1], 5)

    def test_the_beam_is_a_hit_where_it_stands(self):
        cable = self.span("0,0,3.4", "6,0,3.4", "--sag", "0.4")  # its middle is at 3.0
        self.assertEqual([hit["what"] for hit in cable["hits"]], ["cable"])
        self.assertAlmostEqual((cable["hits"][0]["from"] + cable["hits"][0]["to"]) / 2, 3.0, delta=0.1)
        bulbs = self.span("0,0,3.8", "6,0,3.8", "--sag", "0.4", "--drop", "0.3")  # the cable clears it, the glass does not
        self.assertEqual([hit["what"] for hit in bulbs["hits"]], ["bulbs"])
        self.assertAlmostEqual((bulbs["hits"][0]["from"] + bulbs["hits"][0]["to"]) / 2, 3.0, delta=0.1)
        # on a slope the distance is along the run from the first end, whichever that is
        slope = self.span("6,0,2.2", "0,0,3.8", "--sag", "0")
        self.assertAlmostEqual((slope["hits"][0]["from"] + slope["hits"][0]["to"]) / 2, math.hypot(6, 1.6) / 2, delta=0.1)

    def test_bad_arguments_and_nothing_under_it(self):
        self.assertIsNone(self.span("6,0,3", "9,0,3", "--sag", "0.2")["floor"])
        for args, message in [(("0,0,3", "6,0,3"), "usage"), (("0,0", "6,0,3", "--sag", "0.2"), "an end U,V,Y needs 3"),
                              (("0,0,3", "0.1,0,3", "--sag", "0.2"), "0.5 m between them"), (("0,0,3", "6,0,3", "--sag", "nan"), "--sag needs 1")]:
            result = self.run_tool(*args)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(message, result.stderr)
        self.assertIn("clear between the ends", self.run_tool("0,0,3.6", "6,0,3.6", "--sag", "0.2").stdout)


if __name__ == "__main__":
    unittest.main()

"""tools/vclear.py: the opacity-by-height profile above a point, whole, for gfx-add (scripts/gfx-add.mts reads it)."""
import importlib.util
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_wallat import ROOM, write_ply  # noqa: E402  (the same synthetic scan writer)

ROOT = Path(__file__).resolve().parents[2]
SCENE_PY = ROOT / "core/tools/scene.py"
VCLEAR_PY = ROOT / "core/tools/vclear.py"
DECK = 5.5  # a deck high over the point, above a long run of thin layers (cables, signs, steel)


class VclearProfileTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.proj = Path(temp.name)
        self.env = dict(os.environ, SPLAT_CACHE=str(self.proj / "cache"))
        (self.proj / "tools").mkdir()
        (self.proj / "src").mkdir()
        shutil.copy2(SCENE_PY, self.proj / "tools/scene.py")
        shutil.copy2(VCLEAR_PY, self.proj / "tools/vclear.py")
        cfg = {"ply": "public/scene.ply", "scale": 1.0, "flipX": False, "rot": [0.0, 0.0, 0.0], "floor": 0.0, "room": ROOM}
        (self.proj / "src/scene.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
        spec = importlib.util.spec_from_file_location(f"scene_{id(self)}", self.proj / "tools/scene.py")
        scene = importlib.util.module_from_spec(spec)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", ResourceWarning)
            spec.loader.exec_module(scene)
        self.scene = scene
        rng = np.random.default_rng(3)

        def disk(n, h, radius=0.3, noise=0.002):
            r, a = radius * np.sqrt(rng.random(n)), rng.random(n) * 2 * math.pi
            u, v = r * np.cos(a), r * np.sin(a)
            x, z = scene.uv_to_xz(u, v)
            return np.column_stack([x, np.full(n, h) + rng.normal(0, noise, n), z])

        parts = [disk(900, 0.0)]  # the floor
        # thin layers every 5 cm from 2 m to 5.4 m, each light: they fill more than the 400 characters a person's line shows
        parts += [disk(30, 2.025 + 0.05 * k) for k in range(68)]
        parts += [disk(900, DECK + 0.025)]  # the deck: dense
        write_ply(self.proj / "public/scene.ply", np.vstack(parts))

    def vclear(self, *args, at=("0", "0")):
        result = subprocess.run([sys.executable, "-I", "tools/vclear.py", *at, *args], cwd=self.proj, env=self.env,
                                capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.splitlines()

    def test_nearest_captured_underside_within_ten_meters(self):
        def patch(u_min, u_max, y):
            u, v = np.meshgrid(np.arange(u_min, u_max, 0.025), np.arange(-0.6, 0.61, 0.025))
            x, z = self.scene.uv_to_xz(u.ravel(), v.ravel())
            return np.column_stack([x, np.full_like(x, y), z])

        # A few nearer floaters and a high roof, then a beam and a second, farther ceiling.
        floor = patch(-14, 4, -0.1)
        x, z = self.scene.uv_to_xz(np.array([-0.2, -0.21, -0.22]), np.array([0, -0.01, 0.01]))
        floaters = np.column_stack([x, np.full_like(x, 4.72), z])
        write_ply(self.proj / "public/scene.ply", np.vstack([floor, floaters, patch(0.4, 0.8, 7.52),
                                                             patch(-2, -0.9, 4.72), patch(2, 3, 3.52)]))

        def nearest(u, reach):
            lines = self.vclear(str(u), "0.25", str(u), "-0.25", "--nearby", str(reach), at=(str(u), "0"))
            return json.loads(lines[0])

        self.assertEqual(nearest(0, 6), {"u": -1, "v": 0, "y": 4.7})
        self.assertEqual(nearest(0, 4), {"u": 2.1, "v": 0, "y": 3.5})
        self.assertIsNone(nearest(-13, 6))

    def test_the_line_for_people_is_cut_and_says_so(self):
        lines = self.vclear()
        self.assertIn(f"underside overhead {DECK:.2f} m", lines[0])
        line = next(line for line in lines if "opacity by height above 2 m:" in line)
        self.assertTrue(line.endswith(" ..."), line[-40:])
        self.assertNotIn(f"{DECK:.1f}:", line, "the deck is past the cut")
        self.assertFalse(any(line.startswith("   profile:") for line in lines), "the whole profile only when asked")

    def test_profile_lists_every_height_with_its_opacity(self):
        lines = self.vclear("--profile")
        profile = [line for line in lines if line.startswith("   profile: ")]
        self.assertEqual(len(profile), 1)
        bins = json.loads(profile[0][len("   profile: "):])
        heights = [h for h, _ in bins]
        self.assertEqual(heights, sorted(heights))
        self.assertTrue(all(h >= 2.0 for h in heights))
        self.assertGreaterEqual(len(bins), 68, "every thin layer")
        deck = max(bins, key=lambda b: b[1])
        self.assertAlmostEqual(deck[0], DECK, delta=0.051)
        self.assertGreater(deck[1], 10 * max(op for h, op in bins if h < 5.4))
        # the profile line follows its point's line, so a reader pairs them
        self.assertTrue(lines[lines.index(profile[0]) - 1].startswith("   opacity by height"))

    def test_profile_for_several_points_as_gfx_add_asks(self):
        # gfx-add measures three points with --profile; the profile must not replace the histogram's edges
        lines = self.vclear("0.05", "0", "0", "0.05", "--profile")
        firsts = [line for line in lines if line.startswith("UV ")]
        self.assertEqual(len(firsts), 3, lines)
        for line in firsts:
            self.assertIn(f"underside overhead {DECK:.2f} m", line)
        profiles = [json.loads(line[len("   profile: "):]) for line in lines if line.startswith("   profile: ")]
        self.assertEqual(len(profiles), 3)
        for bins in profiles:
            self.assertAlmostEqual(max(bins, key=lambda b: b[1])[0], DECK, delta=0.051)


class VclearCopyTests(unittest.TestCase):
    def test_the_review_fixture_copy_matches(self):
        fixture = ROOT / "review/test/fixtures/radix-room/tools/vclear.py"
        self.assertEqual(VCLEAR_PY.read_bytes(), fixture.read_bytes(), "change both copies of vclear.py")


if __name__ == "__main__":
    unittest.main()

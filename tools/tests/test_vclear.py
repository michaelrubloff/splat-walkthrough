"""tools/vclear.py: the opacity-by-height profile above a point, whole, for gfx-add (scripts/gfx-add.mts reads it)."""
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

    def vclear(self, *args):
        result = subprocess.run([sys.executable, "-I", "tools/vclear.py", "0", "0", *args], cwd=self.proj,
                                capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.splitlines()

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


if __name__ == "__main__":
    unittest.main()

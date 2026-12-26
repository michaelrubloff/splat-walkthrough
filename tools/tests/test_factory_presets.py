"""The output presets: sizes, covered bands, and a source beside every number."""
import hashlib
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "factory"))
import presets
import safe
import store


class PresetTests(unittest.TestCase):
    def test_sizes_and_shapes_are_the_engines(self):
        self.assertEqual({k: presets.size(p) for k, p in presets.PRESETS.items()},
                         {"reel": (1080, 1920), "feed45": (1080, 1350), "feed11": (1080, 1080)})
        shapes = re.search(r"export type Shape = (.+);", (ROOT / "core/src/shape.ts").read_text(encoding="utf-8"))[1]
        for preset in presets.PRESETS.values():
            self.assertIn(f'"{preset["shape"]}"', shapes)
            self.assertLessEqual(presets.size(preset)[0], presets.LIMITS["maxWidth"])

    def test_covered_bands_round_up_and_leave_a_clear_box(self):
        self.assertEqual(presets.safe_rect(presets.get("reel")), {"top": 269, "bottom": 672, "left": 65, "right": 65})
        for preset in presets.PRESETS.values():
            (width, height), rect = presets.size(preset), presets.safe_rect(preset)
            self.assertGreater(width - rect["left"] - rect["right"], width / 2)
            self.assertGreater(height - rect["top"] - rect["bottom"], height / 3)

    def test_every_number_names_its_source_and_unverified_ones_say_so(self):
        names = [presets.LIMITS["source"]]
        for preset in presets.PRESETS.values():
            names += [preset["safe"]["source"], *(c["source"] for c in preset["coverCrops"])]
        for name in names:
            source = presets.SOURCES[name]
            self.assertEqual(source["verified"], bool(source["url"] and source["read"]), name)
        self.assertIn("UNVERIFIED", presets.describe(presets.get("feed45")).splitlines()[1])
        self.assertNotIn("UNVERIFIED", presets.describe(presets.get("reel")).splitlines()[1])

    def test_crops_are_centered(self):
        self.assertEqual(presets.crop_box([1, 1], 1080, 1920), (0, 420, 1080, 1500))
        self.assertEqual(presets.crop_box([3, 4], 1080, 1920), (0, 240, 1080, 1680))
        self.assertEqual(presets.crop_box([3, 4], 1080, 1080), (135, 0, 945, 1080))

    def test_an_unknown_preset_is_refused_on_one_line(self):
        with self.assertRaisesRegex(store.FactoryError, r'^no preset "a\\nb"'):
            presets.get("a\nb")


class SafePictureTests(unittest.TestCase):
    def test_the_overlay_is_a_new_file_and_the_still_is_unchanged(self):
        from PIL import Image
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        still, out = Path(temp.name) / "still.png", Path(temp.name) / "safe.png"
        Image.new("RGB", (1080, 1920), (0, 0, 255)).save(still)
        before = hashlib.sha256(still.read_bytes()).digest()
        safe.draw("reel", still, out)
        with Image.open(out) as image:
            self.assertEqual(image.size, (1080, 1920))
            self.assertNotEqual(image.getpixel((540, 268)), (0, 0, 255))
            self.assertEqual(image.getpixel((540, 269)), (0, 0, 255))
            self.assertEqual(image.getpixel((540, 1247)), (0, 0, 255))
            self.assertNotEqual(image.getpixel((540, 1248)), (0, 0, 255))
        for bad in (("reel", still, still), ("reel", still, out), ("feed11", still, out.with_name("new.png"))):
            with self.assertRaises(store.FactoryError):
                safe.draw(*bad)
        self.assertEqual(hashlib.sha256(still.read_bytes()).digest(), before)


if __name__ == "__main__":
    unittest.main()

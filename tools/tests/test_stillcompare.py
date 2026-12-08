import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image


SCRIPT = Path(__file__).resolve().parents[2] / "core/tools/stillcompare.py"


class StillCompareTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.a = self.folder / "a.png"
        self.b = self.folder / "b.png"
        self.image = Image.new("RGB", (8, 8), (32, 32, 32))
        self.image.save(self.a)

    def compare(self, *args):
        return subprocess.run([sys.executable, "-I", SCRIPT, self.a, self.b, *args],
                              capture_output=True, text=True, timeout=8)

    def metrics(self, *args):
        result = self.compare(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(result.stdout.splitlines()), 1)
        return json.loads(result.stdout)

    def test_equal_pngs(self):
        self.image.save(self.b)
        self.assertEqual(self.metrics(), dict(width=8, height=8, mean=0.0, p99=0.0,
                                              over8=0.0, identical=True))

    def test_one_changed_pixel(self):
        self.image.putpixel((2, 1), (12, 32, 32))
        self.image.save(self.b)
        diff = self.folder / "diff.png"
        metrics = self.metrics("--diff", diff)
        self.assertFalse(metrics["identical"])
        self.assertEqual(metrics["over8"], 1 / 64)
        self.assertAlmostEqual(metrics["mean"], 20 / (3 * 64))
        self.assertAlmostEqual(metrics["p99"], 7.4)
        with Image.open(diff) as img:
            self.assertEqual(img.mode, "L")
            self.assertEqual(img.getpixel((2, 1)), 160)
            self.assertEqual(img.getpixel((0, 0)), 0)

    def test_alpha_counts_for_equality(self):
        self.image.convert("RGBA").save(self.a)
        self.image.putalpha(0)
        self.image.save(self.b)
        metrics = self.metrics()
        self.assertFalse(metrics["identical"])
        self.assertEqual(metrics["mean"], 0)

    def test_threshold_and_diff_clipping(self):
        self.image.putpixel((0, 0), (32, 40, 32))
        self.image.putpixel((1, 0), (32, 32, 255))
        self.image.save(self.b)
        diff = self.folder / "diff.png"
        self.assertEqual(self.metrics("--diff", diff)["over8"], 1 / 64)
        with Image.open(diff) as img:
            self.assertEqual(img.getpixel((0, 0)), 64)
            self.assertEqual(img.getpixel((1, 0)), 255)

    def test_jpeg(self):
        self.image.save(self.a, format="JPEG")
        self.image.save(self.b, format="JPEG")
        self.assertTrue(self.metrics()["identical"])

    def test_size_and_read_errors(self):
        for size in (None, (4, 8)):
            with self.subTest(size=size):
                if size:
                    self.image.resize(size).save(self.b)
                result = self.compare()
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertEqual(len(result.stderr.splitlines()), 1)
                self.assertIn("sizes differ" if size else self.b.name, result.stderr)

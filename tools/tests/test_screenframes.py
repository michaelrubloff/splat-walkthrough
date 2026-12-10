import faulthandler
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "core/tools"
TOOL = TOOLS / "screenframes.py"


def linear(rgb8):
    """sRGB-encoded 8-bit values as linear 0..1 (IEC 61966-2-1)."""
    c = np.asarray(rgb8, dtype=np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


# The Windows CI runner has no ffmpeg (CI installs it on the Linux leg only), as for test_vidqa_ref.py.
@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg and ffprobe")
class ScreenFramesTests(unittest.TestCase):
    """tools/screenframes.py on its own test pattern: testsrc2 with a 16-bit bar strip that encodes the frame number."""

    @classmethod
    def setUpClass(cls):
        faulthandler.dump_traceback_later(180, exit=True)
        try:
            cls.temp = tempfile.TemporaryDirectory()
            cls.proj = Path(cls.temp.name)
            (cls.proj / "tools").mkdir()
            for name in ("screenframes.py", "ff.py"):
                shutil.copy2(TOOLS / name, cls.proj / "tools" / name)
            r = cls.run_tool("--test-clip", "clip.mp4", "--seconds", "2", "--fps", "30")
            if r.returncode != 0:
                raise AssertionError(f"--test-clip failed:\n{r.stderr}\n{r.stdout}")
            r = cls.run_tool("clip.mp4", "--name", "pattern", "--fps", "30", "--size", "320")
            if r.returncode != 0:
                raise AssertionError(f"extraction failed:\n{r.stderr}\n{r.stdout}")
        finally:
            faulthandler.cancel_dump_traceback_later()
        sys.path.insert(0, str(TOOLS))
        import screenframes
        cls.tool = screenframes

    @classmethod
    def tearDownClass(cls):
        sys.path.remove(str(TOOLS))
        cls.temp.cleanup()

    @classmethod
    def run_tool(cls, *args):
        return subprocess.run([sys.executable, "-I", "tools/screenframes.py", *args], cwd=cls.proj,
                              capture_output=True, text=True, timeout=120)

    def setUp(self):
        faulthandler.dump_traceback_later(120, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)

    def folder(self, name):
        return self.proj / "public/screens" / name

    def manifest(self, name):
        return json.loads((self.folder(name) / "manifest.json").read_text(encoding="utf-8"))

    def frame(self, name, k):
        with Image.open(self.folder(name) / f"{k:05d}.jpg") as im:
            return np.asarray(im.convert("RGB"))

    def test_the_test_clip_is_ten_seconds_by_default_at_its_rate(self):
        clip = self.proj / "clip.mp4"
        probe = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries",
                                "stream=nb_read_frames,r_frame_rate,width,height", "-of", "json", str(clip)],
                               capture_output=True, text=True, timeout=60)
        stream = json.loads(probe.stdout)["streams"][0]
        self.assertEqual((stream["width"], stream["height"]), (1280, 720))
        self.assertEqual(stream["r_frame_rate"], "30/1")
        self.assertEqual(int(stream["nb_read_frames"]), 60)

    def test_every_frame_and_the_manifest(self):
        files = sorted(p.name for p in self.folder("pattern").iterdir())
        self.assertEqual(files, [f"{k:05d}.jpg" for k in range(60)] + ["manifest.json"])
        m = self.manifest("pattern")
        self.assertEqual(set(m), {"fps", "count", "w", "h", "avg"})
        self.assertEqual((m["fps"], m["count"], m["w"], m["h"]), (30, 60, 320, 180))
        self.assertEqual(len(m["avg"]), 60)
        self.assertTrue(all(len(c) == 3 for c in m["avg"]))
        for k in (0, 59):
            self.assertEqual(self.frame("pattern", k).shape, (180, 320, 3))

    def test_direct_extraction_protects_footage_before_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copytree(self.proj / "tools", root / "tools")
            Image.new("RGB", (2, 2)).save(root / "picture.png")

            def run(*args):
                return subprocess.run([sys.executable, "-I", "tools/screenframes.py", "picture.png", *args],
                                      cwd=root, capture_output=True, text=True, timeout=30)

            ignore = root / ".gitignore"
            self.assertEqual(run("--probe").returncode, 0)
            self.assertFalse(ignore.exists())
            ignore.mkdir()  # the rule cannot be written
            args = ("--name", "picture", "--fps", "30")
            self.assertNotEqual(run(*args).returncode, 0)
            self.assertFalse((root / "public").exists())
            ignore.rmdir()
            legacy = b"/public/scan/\r\n/tools/out/"
            ignore.write_bytes(legacy)
            for first in (True, False):
                result = run(*args)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual("Added /public/screens/ to .gitignore" in result.stdout, first)
                self.assertEqual(ignore.read_bytes(), legacy + b"\r\n/public/screens/\r\n")
                self.assertTrue((root / "public/screens/picture/00000.jpg").is_file())

    def test_frame_k_of_the_folder_is_frame_k_of_the_clip(self):
        for k in (0, 1, 2, 29, 30, 58, 59):
            self.assertEqual(self.tool.bars(self.frame("pattern", k)), k, f"frame {k}")

    def test_avg_is_the_frames_mean_linear_color(self):
        avg = self.manifest("pattern")["avg"]
        for k in (0, 41):
            mean = linear(self.frame("pattern", k)).reshape(-1, 3).mean(axis=0)
            self.assertLessEqual(np.abs(mean - np.asarray(avg[k])).max(), 1 / 255, f"frame {k}")
        # the pattern moves, so the means differ from frame to frame
        self.assertNotEqual(avg[0], avg[41])

    def test_in_out_and_a_film_rate_below_the_clips(self):
        r = self.run_tool("clip.mp4", "--name", "part", "--fps", "15", "--in", "0.5", "--out", "1.5", "--size", "320")
        self.assertEqual(r.returncode, 0, r.stderr)
        m = self.manifest("part")
        self.assertEqual((m["fps"], m["count"]), (15, 15))
        for j in (0, 1, 7, 14):
            self.assertEqual(self.tool.bars(self.frame("part", j)), 15 + 2 * j, f"frame {j}")

    def test_never_enlarged_and_the_longer_side_limited(self):
        r = self.run_tool("clip.mp4", "--name", "big", "--fps", "30", "--out", "0.2", "--size", "4096")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual((self.manifest("big")["w"], self.manifest("big")["h"]), (1280, 720))
        r = self.run_tool("clip.mp4", "--name", "small", "--fps", "30", "--out", "0.2", "--size", "500")
        self.assertEqual(r.returncode, 0, r.stderr)
        m = self.manifest("small")
        self.assertEqual((m["w"], m["h"], m["count"]), (500, 282, 6))

    def test_a_new_extraction_replaces_the_folder(self):
        for out, count in (("2", 60), ("1", 30)):
            r = self.run_tool("clip.mp4", "--name", "again", "--fps", "30", "--out", out, "--size", "160")
            self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.manifest("again")["count"], 30)
        self.assertEqual(len(list(self.folder("again").glob("*.jpg"))), 30)
        self.assertEqual(sorted(p.name for p in (self.proj / "public/screens").iterdir() if p.name.startswith(".")), [])

    def test_refusals(self):
        for args, words in (
            (("clip.mp4", "--name", "../up", "--fps", "30"), "--name"),
            (("clip.mp4", "--name", "x", "--fps", "0"), "--fps"),
            (("clip.mp4", "--name", "x", "--fps", "30", "--in", "1", "--out", "1"), "--out"),
            (("clip.mp4", "--name", "x", "--fps", "30", "--in", "5"), "no frames"),
            (("missing.mp4", "--name", "x", "--fps", "30"), "missing.mp4"),
            (("clip.mp4", "--name", "x"), "--fps"),
        ):
            r = self.run_tool(*args)
            self.assertNotEqual(r.returncode, 0, args)
            self.assertIn(words, r.stderr, args)
        self.assertFalse(self.folder("x").exists())

    def test_a_single_image_is_a_one_frame_clip(self):
        picture = np.zeros((600, 800, 3), np.uint8)
        picture[:, :400] = (200, 40, 10)
        picture[:, 400:] = (20, 90, 230)
        Image.fromarray(picture).save(self.proj / "still.png")
        r = self.run_tool("still.png", "--name", "still", "--fps", "30")
        self.assertEqual(r.returncode, 0, r.stderr)
        m = self.manifest("still")
        self.assertEqual((m["fps"], m["count"], m["w"], m["h"]), (30, 1, 800, 600))
        self.assertEqual(sorted(p.name for p in self.folder("still").iterdir()), ["00000.jpg", "manifest.json"])
        np.testing.assert_allclose(m["avg"][0], linear(self.frame("still", 0)).reshape(-1, 3).mean(0), atol=1 / 255)
        # a phone photo stands the way its camera says (EXIF orientation 6: turned a quarter clockwise)
        exif = Image.Exif()
        exif[0x0112] = 6
        Image.fromarray(np.zeros((200, 400, 3), np.uint8)).save(self.proj / "turned.jpg", exif=exif)
        self.assertEqual(self.run_tool("turned.jpg", "--name", "turned", "--fps", "24").returncode, 0)
        m = self.manifest("turned")
        self.assertEqual((m["fps"], m["count"], m["w"], m["h"]), (24, 1, 200, 400))

    def test_a_phone_clip_shot_upright_keeps_its_shape(self):
        r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-display_rotation", "90", "-i", "clip.mp4", "-t", "0.5", "-c", "copy",
                            "upright.mp4"], cwd=self.proj, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        r = self.run_tool("upright.mp4", "--name", "upright", "--fps", "30", "--size", "320")
        self.assertEqual(r.returncode, 0, r.stderr)
        m = self.manifest("upright")
        self.assertEqual((m["w"], m["h"]), (180, 320), "a 1280x720 clip turned 90 degrees plays as 720x1280")
        frame = self.frame("upright", 0)
        self.assertEqual(frame.shape[:2], (320, 180))
        # the bar strip ran along the clip's bottom: turned upright it runs down one side, not squashed across
        self.assertIsNone(self.tool.bars(frame))

    def test_probe_says_the_frame_size_and_writes_nothing(self):
        Image.fromarray(np.zeros((300, 2000, 3), np.uint8)).save(self.proj / "wide.png")
        for clip, size in (("clip.mp4", (1024, 576)), ("wide.png", (1024, 154))):
            r = self.run_tool(clip, "--probe")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(json.loads(r.stdout.strip().splitlines()[-1]), {"w": size[0], "h": size[1]})
        self.assertFalse(self.folder("wide").exists())

    def test_bars_refuses_a_picture_without_a_strip(self):
        self.assertIsNone(self.tool.bars(np.full((180, 320, 3), 128, np.uint8)))
        self.assertIsNone(self.tool.strip_value(np.zeros((20, 320, 3), np.uint8)))


if __name__ == "__main__":
    unittest.main()

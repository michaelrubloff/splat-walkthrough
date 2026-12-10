import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


VIDQA = Path(__file__).resolve().parents[1] / "vidqa.py"


def clip(path, *inputs_and_filter):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs_and_filter, "-c:v", "libx264", "-qp", "0", str(path)],
                   check=True)


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg and ffprobe")
class VidqaRefLengthTests(unittest.TestCase):
    """A fix that changes the film's length: --ref must FAIL on the frame count and compare the frames both films
    have, not crash on a dip past the reference's last frame (psnr repeats the shorter film's last frame)."""

    def run_vidqa(self, video, ref):
        return subprocess.run([sys.executable, "-I", str(VIDQA), str(video), "--ref", str(ref), "--no-audio-ok",
                               "--no-dupes"], capture_output=True, text=True, timeout=120)

    def test_a_longer_or_shorter_film_fails_on_its_length_without_a_traceback(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            src = ["-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=2"]
            clip(root / "v1.mp4", *src)
            # v2 = v1 and then 15 red frames: its only dips lie past the end of v1
            clip(root / "v2.mp4", *src, "-f", "lavfi", "-i", "color=c=red:size=160x90:rate=30:duration=0.5",
                 "-filter_complex", "[0:v][1:v]concat=n=2:v=1[o]", "-map", "[o]")
            for video, ref in (("v2.mp4", "v1.mp4"), ("v1.mp4", "v2.mp4")):
                with self.subTest(video=video, ref=ref):
                    r = self.run_vidqa(root / video, root / ref)
                    out = r.stdout + r.stderr
                    self.assertNotIn("Traceback", out)
                    self.assertNotEqual(r.returncode, 0)
                    self.assertIn("frame count", out)
                    self.assertIn("60 frames (the first, which both films have)", out)
                    self.assertRegex(out, r"PASS  ref .*60 identical")


if __name__ == "__main__":
    unittest.main()

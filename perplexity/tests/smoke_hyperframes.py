"""Run with the tools venv: python -I perplexity/tests/smoke_hyperframes.py."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[2]


def write_test_wall(path):
    """A colored wall facing the starter camera, in binary Gaussian-splat PLY format."""
    fields = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()
    width, height = 48, 32
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {width * height}"]
    header.extend(f"property float {field}" for field in fields)
    with path.open("xb") as stream:
        stream.write(("\n".join([*header, "end_header", ""])).encode("ascii"))
        for row in range(height):
            for col in range(width):
                stream.write(struct.pack("<14f", 4, row / 10, (col - width / 2) / 10,
                                         row / height, col / width, 0, 5, -2.5, -2.5, -2.5,
                                         1, 0, 0, 0))


class HyperFramesSmokeTest(unittest.TestCase):
    def test_new_project_renders_two_seconds(self):
        python = [sys.executable, "-I"]
        with tempfile.TemporaryDirectory(dir=REPO / "perplexity", prefix="smoke-") as folder:
            parent = Path(folder)
            env = dict(os.environ, SPLAT_ENGINES=str(parent / "engines"), SPLAT_CACHE=str(parent / "cache"))
            scan = parent / "wall.ply"
            write_test_wall(scan)
            project = parent / "t1"
            subprocess.run([*python, "tools/new_scan.py", "--name", "t1", "--ply", scan,
                            "--engine", "hyperframes", "--parent", parent, "--install"],
                           cwd=REPO, check=True, env=env)
            subprocess.run([*python, REPO / "tools/preflight.py", project], cwd=project, check=True, env=env)
            video = project / "out/preview.mp4"
            subprocess.run([*python, "tools/hf_render.py", "--res", "preview", "--mode", "meter",
                            "--crf", "20", "--frames", "0-59", "--out", video], cwd=project, check=True, env=env)
            info = subprocess.check_output([
                "ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries",
                "stream=width,height,nb_read_frames,duration", "-of", "json", video,
            ], cwd=project)
            stream, = json.loads(info)["streams"]
            self.assertEqual((stream["width"], stream["height"]), (640, 360))
            self.assertEqual(int(stream["nb_read_frames"]), 60)
            self.assertAlmostEqual(float(stream["duration"]), 2.0, places=3)


if __name__ == "__main__":
    unittest.main()

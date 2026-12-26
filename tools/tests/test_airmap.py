"""All scans, cache files and output stay inside a temporary project."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image


class AirMapTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        for folder in ["src", "public", "tools/out"]:
            (root / folder).mkdir(parents=True)
        for tool in ["scene", "vclear", "airmap"]:
            shutil.copy(Path(__file__).resolve().parents[2] / "core/tools" / (tool + ".py"), root / "tools")
        self.cfg = dict(ply="public/scene.ply", scale=1, floor=0)
        self.rows = []

    def run_tool(self, name, *args):
        return subprocess.run([sys.executable, "-I", "tools/" + name + ".py", *args], cwd=self.root,
                              capture_output=True, text=True, timeout=25,
                              env=dict(os.environ, SPLAT_CACHE=str(self.root / "cache")))

    def layer(self, x, z, y, count=12):
        self.rows.extend([[x / 4 + .125, y, z / 4 + .125, 5, 0, .3, .6, -1, -1, -1]] * count)

    def generate(self, route, sky=False):
        props = "x y z opacity f_dc_0 f_dc_1 f_dc_2 scale_0 scale_1 scale_2".split()

        def ply(file, rows):
            header = "ply\nformat binary_little_endian 1.0\nelement vertex %d\n" % len(rows)
            header += "".join("property float %s\n" % p for p in props) + "end_header\n"
            (self.root / "public" / file).write_bytes(header.encode() + np.array(rows, "<f4").tobytes())
        ply("scene.ply", self.rows)
        if sky:
            self.cfg["sky"] = "sky.ply"
            ply("sky.ply", [[100, 5, 0, 5, 2, 2, 2, -1, -1, -1]])
        (self.root / "src/scene.json").write_text(json.dumps(self.cfg))
        frames = [dict(pos=[x / 4 + .125, y, z / 4 + .125]) for x, z, y in route]
        track = dict(frameCount=len(frames), checksum=12.5, frames=frames)
        (self.root / "tools/out/track.json").write_text(json.dumps(track))
        result = self.run_tool("airmap")
        self.assertEqual(result.returncode, 0, result.stderr)
        with Image.open(self.root / "tools/out/airmap.png") as image:
            image.verify()
        self.map = json.loads((self.root / "public/air.json").read_bytes())

    def at(self, field, x, z):
        m = self.map
        return m[field][(z - round(m['z0'] * 4)) * m['nx'] + x - round(m['x0'] * 4)]

    def test_deck_hole_stray_and_vclear(self):
        for x in range(52):
            for z in range(30):
                self.layer(x, z, .02)
                if x < 29 and not (9 < x < 19 and 9 < z < 19):
                    self.layer(x, z, 3.32)
                    self.layer(x, z, 3.72)
        self.layer(48, 5, 7, 1)
        self.generate([(3, 5, 1.6), (48, 5, 1.6)])
        self.assertIsNone(self.at("under", 48, 5))
        self.assertIsNone(self.at("under", 14, 14))
        self.assertGreater(self.at("open", 14, 14), self.at("open", 3, 5))
        self.assertGreater(self.at("open", 48, 5), .95)
        self.assertTrue(0 < self.at("open", 28, 6) < 1)
        self.assertAlmostEqual(self.map["walkOpen"], .5, delta=.1)
        self.assertAlmostEqual(self.at("top", 5, 5), 3.72, delta=.05)
        points = [3, 4, 5, 6, 7]
        result = self.run_tool("vclear", *[str(v) for x in points for v in (x / 4 + .125, 1.375)])
        self.assertEqual(result.returncode, 0, result.stderr)
        for field, label in [("ground", "ground"), ("under", "underside overhead")]:
            values = [float(n) for n in re.findall(label + r" ([+\d.]+) m", result.stdout)]
            self.assertEqual(len(values), 5)
            self.assertAlmostEqual(np.median(values), np.median([self.at(field, x, 5) for x in points]), delta=.05)

    def test_stair_ground_propagates_above_lower_floor(self):
        for x in range(30):
            self.layer(x, 0, 0)
            if x > 0:
                self.layer(x, 0, min(x * .2, 4.4))
        self.generate([(0, 0, 1.6), (22, 0, 6)], sky=True)
        self.assertAlmostEqual(self.at("ground", 28, 0), 4.4, delta=.05)
        self.assertAlmostEqual(self.at("ground", 14, 0), 2.8, delta=.05)
        self.assertAlmostEqual(max(self.map["airOpen"]), .75, delta=.01)

    def test_crossing_equal_distance_uses_route_order(self):
        for x in range(5):
            self.layer(x, 0, 0)
            self.layer(x, 0, 4.4)
        for first, other in [(1.6, 6), (6, 1.6)]:
            self.generate([(2, 0, first), (2, 0, other)])
            self.assertAlmostEqual(self.at("ground", 2, 0), first - 1.6, delta=.05)

"""Depth rays and shaped apertures, independent of the scene on disk."""
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np


def load_grid():
    file = Path(__file__).resolve().parents[2] / 'core/tools/depthgrid.py'
    spec = importlib.util.spec_from_file_location('doorway_grid', file)
    grid = importlib.util.module_from_spec(spec)
    scene = SimpleNamespace(to_place=lambda _, p: p, dir_to_place=lambda _, d: d)
    with patch.dict(sys.modules, scene=scene), patch.object(sys, 'path', sys.path.copy()):
        spec.loader.exec_module(grid)
    return grid


class ApertureTests(unittest.TestCase):
    def setUp(self):
        self.depth = load_grid()
        # Rotated. +Z of the world points to the portal's left.
        self.portal = dict(matrix=[0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 2, 3, 1],
                           center=np.array([1., 2., 3.]), normal=np.array([1., 0., 0.]), to=1)
        self.portal['from'] = 0

    def inside(self, shape, y=.75, z=1.5, corners=4):
        self.portal['aperture'] = dict(shape=shape, width=2, height=1, corners=corners)
        return self.depth.inside_aperture(self.portal, np.array([0., y, z]), 1.)

    def test_original_disc_and_turned_apertures(self):
        self.assertTrue(self.depth.inside_aperture(self.portal, np.array([0., .8, .6]), 1.))
        self.assertFalse(self.inside('Circle'))
        self.assertTrue(self.inside('Rectangle'))
        self.assertFalse(self.inside('Rectangle', y=1.1))
        self.assertFalse(self.inside('Arch'))
        self.assertTrue(self.inside('Arch', y=-.75))
        self.assertTrue(self.inside('Custom'))
        self.assertFalse(self.inside('Custom', corners=1))
        with self.assertRaises(ValueError):
            self.inside('Other')

    def test_only_advance_to_other_grid_through_the_open_part(self):
        g = self.depth.Grid.__new__(self.depth.Grid)
        g.film = dict(portals=[self.portal])
        g.grid = lambda k: SimpleNamespace(first=lambda *args, **kwargs: 5 + k)
        self.portal['aperture'] = dict(shape='Arch', width=2, height=1)
        self.assertEqual(g.ray(np.array([2., 2.75, 4.5]), np.pi, 0., 0, 0, 1.), 5)
        self.assertEqual(g.ray(np.array([2., 1.25, 4.5]), np.pi, 0., 0, 0, 1.), 6)
        self.assertEqual(g.ray(np.array([2., 1.25, 4.5]), np.pi, 0., 0, 0, .5), 5)
        self.assertEqual(g.ray(np.array([0., 1.25, 4.5]), 0., 0., 1, 0, 1.), 5)

    def test_render_drafts_open_at_twelve_mm_only(self):
        g = self.depth.Grid.__new__(self.depth.Grid)
        g.film = dict(portals=[self.portal])
        g.grid = lambda k: SimpleNamespace(first=lambda *args, **kwargs: 5 + k)
        ray = lambda r: g.ray(np.array([2., 2., 3.]), np.pi, 0., 0, 0, r)
        self.assertEqual(ray(.012), 5)
        self.assertEqual(ray(.021), 6)
        self.portal['aperture'] = dict(shape='Circle')
        self.assertEqual(ray(.01199), 5)
        self.assertEqual(ray(.012), 6)

    def test_two_zone_focus_is_opt_in_and_skips_missing_hits(self):
        script = Path(__file__).resolve().parents[2] / 'core/tools/afdepth.py'
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            shutil.copyfile(script, root / script.name)
            (root / 'src/generated').mkdir(parents=True)
            (root / 'depthgrid.py').write_text(
                'MAXD = 30.0\nclass Grid:\n'
                '    def center(self, f, half_deg):\n'
                '        assert half_deg == (1.5, 1.5)\n'
                '        return f["a"]\n'
                '    def state(self, f): return (f,)\n'
                '    def ray(self, origin, yaw, pitch, f):\n'
                '        from math import degrees\n'
                '        assert tuple(origin) == (0, 1, 0)\n'
                '        y, p = round(degrees(yaw)/1.75, 8), round(degrees(pitch)/2.5, 8)\n'
                '        assert y in range(-2, 3) and p in range(-2, 3)\n'
                '        if not (y%2 or p%2): return f["b"]\n'
                '        f["remaining"] -= 1\n'
                '        return f["extra"] if f["remaining"] >= 0 else 30\n', encoding='utf8')
            frames = [dict(a=a, b=b, extra=b, remaining=16, x=0, y=1, z=0, yaw=0, pitch=0)
                      for a, b in [(2, 6), (30, 8), (2, 30), (30, 30)]]
            (root / 'poses.json').write_text(json.dumps(dict(
                fps=30, size=[1080, 1920], perFrame=frames)), encoding='utf8')
            def measure(*args):
                subprocess.run([sys.executable, '-I', '-B', script.name, 'poses.json', *args],
                               cwd=root, capture_output=True, check=True)
                return json.loads((root / 'src/generated/afdepth.json').read_bytes())
            self.assertEqual(measure(), dict(fps=30, frames=4, checksum=4, depth=[2, 30, 2, 30]))
            result = measure('--doorway')
            self.assertEqual(result['depth'], [3, 8, 2, 30])
            self.assertEqual(result['doorway']['wide'], [6, 8, 30, 30])
            self.assertEqual(result['doorway']['areaHits'], [25, 25, 0, 0])
            # Extra area hits can recover a missing pair. Four rays alone are insufficient.
            # When all estimates differ, hold the midpoint of the extreme dioptres.
            for f, (count, distance) in zip(frames, [(16, 1), (16, 4), (4, 1), (5, 7)]):
                f.update(remaining=count, extra=distance)
            (root / 'poses.json').write_text(json.dumps(dict(
                fps=30, size=[1080, 1920], perFrame=frames)), encoding='utf8')
            result = measure('--doorway')
            self.assertEqual(result['doorway']['wide'], [6, 8, 30, 30])
            self.assertEqual(result['doorway']['areaHits'], [25, 25, 4, 5])
            self.assertEqual(result['doorway']['area'], [1, 4, 30, 7])
            self.assertEqual(result['depth'], [1.714, 5.333, 2, 7])


if __name__ == '__main__':
    unittest.main()

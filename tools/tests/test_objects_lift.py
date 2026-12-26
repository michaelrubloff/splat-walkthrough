"""Small room-space silhouettes with known occlusion and voting."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

CASE_TIMEOUT = 90  # Seconds per isolated case, including a cold scipy import.
CHILD = __name__ == "__main__" and "--child" in sys.argv


class TimedCase(unittest.TestCase):
    def setUp(self):
        if not CHILD:  # Parent owns cleanup even when a child times out.
            tmp = self.enterContext(tempfile.TemporaryDirectory())
            self.enterContext(patch.dict(os.environ, SPLAT_CACHE=tmp, SPLAT_ENGINES=tmp))
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "core/tools"))
        self.addCleanup(sys.path.pop, 0)

    def _callTestMethod(self, method):
        if CHILD:
            return super()._callTestMethod(method)
        case = f"{type(self).__name__}.{method.__name__}"
        try:
            result = subprocess.run([sys.executable, "-I", "-B", __file__, "--child", case], timeout=CASE_TIMEOUT,
                                    capture_output=True, text=True)
        except subprocess.TimeoutExpired:
            self.fail(f"{case} exceeded {CASE_TIMEOUT} seconds")
        self.assertEqual(result.returncode, 0, result.stdout+result.stderr)


def plane(u=0, v=0):
    return np.array([[u, v+y/40, 1+z/40] for y in range(-8, 9) for z in range(-8, 9)])


def picture(view, left=86, right=114):
    return dict(view=view, label="sign", score=.8,
                runs=np.array([[y*200+left, right-left] for y in range(86, 114)], np.int32))


class Lift(TimedCase):
    def lift(self, points, masks, sides=(0,), depth=2, radius=None):
        import objects_lift
        views = [dict(eye=[-2*np.cos(t), -2*np.sin(t), 1], yaw=a, pitch=0, hfov=90)
                 for a, t in zip(sides, np.radians(sides))]
        return objects_lift.lift(points, np.ones(len(points)), np.zeros(len(points)) if radius is None else radius,
                                 views, lambda n: np.full((200, 200), depth, np.float32), masks, [])

    def test_box_on_floor(self):
        walls = np.vstack([plane(-.2), plane(.2)])
        box = np.vstack([walls, walls[:, [1, 0, 2]]])
        floor = plane()[:, [1, 2, 0]] - [0, 1, 0]
        obj, = self.lift(np.vstack([box, floor]), [picture(i) for i in range(4)], (0, 90, 180, 270), 1.8)
        self.assertEqual(len(obj["points"]), len(box))
        self.assertEqual(len(obj["masks"]), 4)

    def test_flush_and_hidden(self):
        obj, = self.lift(np.vstack([plane(), plane(v=.55), plane(.8)]), [picture(0)])
        self.assertEqual(len(obj["points"]), len(plane()))
        self.assertEqual(obj["points"][:, 0].max(), 0)

    def test_equal_neighbors_shuffle(self):
        p = np.vstack([plane(v=-.5), plane(v=.5)])
        masks = [picture(0, 62, 88), picture(0, 112, 138)]
        a, b = self.lift(p, masks)
        c, d = self.lift(np.random.default_rng(3).permutation(p), masks)
        np.testing.assert_array_equal(a["points"], c["points"])
        np.testing.assert_array_equal(b["points"], d["points"])
        self.assertLess(a["points"][:, 1].max(), b["points"][:, 1].min())

    def test_wrong_fifth(self):
        p = np.vstack([plane(), plane(v=.36)])
        obj, = self.lift(p, [picture(i) for i in range(4)] + [picture(4, 86, 132)], (0,)*5)
        self.assertEqual(len(obj["masks"]), 5)
        self.assertLess(obj["points"][:, 1].max(), .3)

    def test_large_rim(self):
        p = np.vstack([plane(), [0, .4, 1]])
        for radius, count in [(0, len(p)-1), (.14, len(p))]:
            obj, = self.lift(p, [picture(0, 86, 128)], radius=np.full(len(p), radius))
            self.assertEqual(len(obj["points"]), count)

    def test_range(self):
        self.assertFalse(self.lift(plane(15), [picture(0)], depth=17))

    def test_thin_neighbors_in_same_coarse_cells(self):
        p = np.array([[0, v, h] for v in (.01, .09) for h in np.linspace(.8, 1.2, 41)])
        objects = self.lift(p, [picture(0, 99, 102), picture(0, 103, 106)])
        self.assertEqual(len(objects), 2)


if __name__ == "__main__":
    if CHILD:
        sys.argv.remove("--child")
    unittest.main()

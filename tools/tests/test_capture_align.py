"""core/tools/capture_align.py on made-up rooms: the right place is aligned, and each wrong one is caught by a named check."""
import faulthandler
import functools
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core/tools"))
import capture_align as align  # noqa: E402
import capture_poses as poses  # noqa: E402
from capture_align import Fit, Scan  # noqa: E402

FISH = poses.Camera(1, "THIN_PRISM_FISHEYE", 960, 960,
                    (270.0, 271.0, 480.0, 482.0, 0.03, -0.008, 0.001, -0.001, 0.001, -0.0002, 0.002, -0.001))
FISH2 = FISH._replace(id=2, params=(268.0, 268.5, 478.0, 481.0) + FISH.params[4:])
ROOM = [((0, 0, 0), (9, 6, 3))]
# uneven columns, benches and a beam: nothing repeats
BOXES = [((1.2, 1.0, 0), (1.6, 1.5, 3)), ((4.1, 4.2, 0), (4.8, 4.7, 3)), ((7.0, 1.4, 0), (7.3, 1.9, 3)),
         ((2.4, 4.6, 0), (3.6, 5.2, 0.5)), ((5.5, 0.3, 0), (6.6, 0.8, 0.9)), ((7.6, 4.0, 0), (8.5, 4.4, 1.7)),
         ((0.2, 2.8, 0), (0.6, 4.3, 1.1)), ((3.0, 2.0, 2.6), (5.2, 2.4, 3))]


def faces(lo, hi):
    lo, hi = np.array(lo, float), np.array(hi, float)
    for axis in range(3):
        for end in (lo, hi):
            corner, side = lo.copy(), hi - lo
            corner[axis], side[axis] = end[axis], 0
            yield corner, side


def surface(boxes, per_m2, rng, noise=0.003):
    out = []
    for lo, hi in boxes:
        for corner, side in faces(lo, hi):
            area = float(np.prod(side[side > 0]))
            out.append(corner + rng.random((rng.poisson(area * per_m2), 3)) * side)
    out = np.concatenate(out)
    return out + rng.normal(0, noise, out.shape)


def clear(eye, xyz, boxes):
    """Which points a camera at `eye` sees past the boxes."""
    ok = np.ones(len(xyz), bool)
    way = xyz - eye
    with np.errstate(divide="ignore", invalid="ignore"):
        for lo, hi in boxes:
            a, b = (np.array(lo) - eye) / way, (np.array(hi) - eye) / way
            enter, leave = np.minimum(a, b).max(1), np.maximum(a, b).min(1)
            ok &= ~((enter < leave) & (leave > 0) & (enter < 0.985))
    return ok


def quaternion(turn):
    """[w, x, y, z] of a rotation matrix."""
    k = np.array([[turn[0, 0] - turn[1, 1] - turn[2, 2], 0, 0, 0],
                  [turn[1, 0] + turn[0, 1], turn[1, 1] - turn[0, 0] - turn[2, 2], 0, 0],
                  [turn[2, 0] + turn[0, 2], turn[2, 1] + turn[1, 2], turn[2, 2] - turn[0, 0] - turn[1, 1], 0],
                  [turn[2, 1] - turn[1, 2], turn[0, 2] - turn[2, 0], turn[1, 0] - turn[0, 1], np.trace(turn)]])
    x, y, z, w = np.linalg.eigh(k)[1][:, -1]
    return np.array([w, x, y, z])


def pose(eye, heading, roll=0.0, pitch=0.0):
    """COLMAP's world-to-camera (quaternion, t) in a Z-up world; roll turns the photo on its side."""
    f = np.array([np.cos(heading) * np.cos(pitch), np.sin(heading) * np.cos(pitch), np.sin(pitch)])
    right = np.cross(f, [0, 0, 1])
    right /= np.linalg.norm(right)
    down = np.cross(f, right)
    c, s = np.cos(roll), np.sin(roll)
    to_camera = np.stack([c * right + s * down, c * down - s * right, f])
    return quaternion(to_camera), -to_camera @ np.array(eye, float)


def capture(sparse, eyes, boxes, rng, cameras=(FISH, FISH2)):
    """A model whose sightings are exact, but for half a pixel of noise."""
    images, seen = [], np.zeros(len(sparse), int)
    for k, eye in enumerate(eyes):
        for camera in cameras:
            quat, t = pose(eye, 0.7 * k + (np.pi if camera.id == 2 else 0), roll=1.5)
            i = poses.Image(len(images) + 1, f"cam{camera.id}/{k:03d}.jpg", camera.id, quat, t, None, None)
            xy, ok = poses.project(camera, poses.to_camera(i, sparse))
            rows = np.flatnonzero(ok & clear(np.array(eye), sparse, boxes))
            rows = rows[rng.random(len(rows)) < 0.5]
            seen[rows] += 1
            images.append(i._replace(xy=xy[rows] + rng.normal(0, 0.5, (len(rows), 2)), point_ids=rows + 1))
    points = poses.Points(np.arange(1, len(sparse) + 1), sparse, np.zeros((len(sparse), 3), np.uint8), seen)
    return poses.Model({c.id: c for c in cameras}, images, points, "", [])


EYES = [(1.0 + 0.62 * k, 2.6 + 0.9 * np.sin(k), 1.5 + 0.1 * (k % 3)) for k in range(12)]


@functools.lru_cache(maxsize=1)
def room():
    rng = np.random.default_rng(4)
    solid = surface(ROOM + BOXES, 600, rng)
    return capture(surface(ROOM + BOXES, 40, rng), EYES, BOXES, rng), Scan(solid)


def moved(model, scan, by):
    """The capture and its scan, both moved by `by`."""
    images = [i._replace(t=i.t - poses.matrix(i.quat) @ by) for i in model.images]
    return model._replace(images=images, points=model.points._replace(xyz=model.points.xyz + by)), Scan(scan.solid + by)


def turned(axis, degrees):
    """A turn about the middle of the room."""
    turn, middle = align._about(axis, degrees), np.array([4.5, 3, 1.5])
    return Fit(1.0, turn, middle - turn @ middle)


def scaled(k):
    return Fit(k, np.eye(3), np.array([4.5, 3, 1.5]) * (1 - k))


def failed(report):
    return {name for name, c in report["checks"].items() if c["result"] == "fail"}


class AlignTests(unittest.TestCase):
    def setUp(self):
        faulthandler.dump_traceback_later(300, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)

    def check(self, fit, model=None, scan=None):
        own, its = room()
        return align.check(model or own, scan or its, fit)[0]

    def test_the_right_place_is_aligned_twice_the_same(self):
        report = self.check(align.IDENTITY)
        self.assertEqual((report["state"], failed(report)), ("aligned", set()), report)
        self.assertEqual(json.dumps(report), json.dumps(self.check(align.IDENTITY)))
        self.assertEqual(set(report["checks"]), set(align.LIMITS))

    def test_ten_times_the_size(self):
        model, scan = room()
        big = model._replace(points=model.points._replace(xyz=model.points.xyz * 10),
                             images=[i._replace(t=i.t * 10) for i in model.images])
        report = self.check(align.IDENTITY, big, Scan(scan.solid * 10))
        self.assertEqual(report["state"], "aligned", report)

    def test_small_errors_are_caught_by_the_refit(self):
        cases = {f"shift {axis}": Fit(1.0, np.eye(3), np.eye(3)[axis] * 0.1) for axis in range(3)}
        cases.update({f"turn {axis}": turned(axis, 1) for axis in range(3)})
        cases.update({"scale 0.98": scaled(0.98), "scale 1.02": scaled(1.02)})
        for name, fit in cases.items():
            with self.subTest(name):
                xyz, _ = align.sample_points(room()[0].points)
                (good, said), _ = align._refit(xyz, room()[1], fit, align.size_of(xyz))
                self.assertFalse(good, said)
                self.assertTrue(said["settled"], said)
                if name.startswith("shift"):  # and it says how far
                    self.assertAlmostEqual(said["move"], 0.1, delta=0.01)
        report = self.check(cases["shift 0"])
        self.assertEqual(report["state"], "failed", report)
        self.assertIn("refit", failed(report), report)

    def test_a_right_angle_turn_and_a_mirror(self):
        model, scan = room()
        report = self.check(Fit(1.0, align._about(2, 90), np.zeros(3)))
        self.assertEqual(report["state"], "failed")
        self.assertLessEqual({"distance", "views"}, failed(report))
        # a scan exported turned: the turn is found, and the capture is aligned through it
        turn = align.TURNS[9]
        there = Scan(scan.solid @ turn.T)
        fit, name, scores = align.best_turn(model, there)
        self.assertEqual((name, len(scores)), ("turn", 24))
        np.testing.assert_array_equal(fit.turn, turn)
        self.assertEqual(self.check(fit, scan=there)["state"], "aligned")
        # a mirrored scan has no right place
        there = Scan(scan.solid * [-1, 1, 1])
        report = self.check(align.best_turn(model, there)[0], scan=there)
        self.assertEqual(report["state"], "failed")
        self.assertTrue(report["checks"]["distance"]["looksMirrored"])

    def test_a_place_that_looks_the_same_after_a_turn(self):
        # With the origin at its middle the room's walls fall on each other after a half turn. The wrong turns and a
        # mirrored scan pass refit, repeat and views too, so none of these may be called aligned, nor the right one wrong.
        model, scan = moved(*room(), np.array([-4.5, -3, -1.5]))
        report = self.check(align.IDENTITY, model, scan)
        self.assertEqual((report["state"], failed(report)), ("ambiguous", {"distance"}), report)
        self.assertTrue(report["checks"]["distance"]["alike"])
        self.assertEqual(align.best_turn(model, scan)[1], "identity")
        for name, fit, there in (("half turn", Fit(1.0, align._about(2, 180), np.zeros(3)), scan),
                                 ("mirrored", align.IDENTITY, Scan(scan.solid * [-1, 1, 1]))):
            with self.subTest(name):
                self.assertEqual(self.check(fit, model, there)["state"], "ambiguous")
        # a real error is still an error there
        report = self.check(Fit(1.0, np.eye(3), np.array([0.1, 0, 0])), model, scan)
        self.assertEqual(report["state"], "failed", report)
        self.assertEqual(self.check(Fit(1.0, align._about(2, 90), np.zeros(3)), model, scan)["state"], "failed")

    def test_the_distance_rule(self):
        # (own place, best other turn, best mirrored turn) -> (passes, another way fits about as well)
        for scores, wanted in (((1, 9, 9), (True, False)), ((1, 3, 1), (True, False)), ((1, 2.9, 9), (False, True)),
                               ((1, 0.9, 9), (False, True)), ((1, 0.5, 9), (False, False)),
                               ((1, 9, 0.9), (False, True)), ((1, 9, 0.5), (False, False)),
                               ((4, 40, 40), (False, False)), ((4, 5, 40), (False, False))):
            own, turn, mirror = (s * 0.001 for s in scores)
            with self.subTest(scores), patch.object(align, "turn_scores", lambda *_: (
                    [own] + [turn] * 23, [mirror] * 24)):
                good, said = align._distance(None, None, align.IDENTITY, 1.0)
                self.assertEqual((good, said["alike"]), wanted)
                self.assertEqual(said["looksMirrored"], mirror < own)

    def test_a_turn_is_taken_only_when_it_is_clearly_closer(self):
        model, scan = room()
        for other, name in ((0.9, "identity"), (0.5, "turn")):
            with patch.object(align, "turn_scores", lambda *_: ([1.0, other] + [2.0] * 22, [])):
                self.assertEqual(align.best_turn(model, scan)[1], name)

    def test_the_refit_looks_no_further_than_half_a_meter(self):
        rng = np.random.default_rng(6)
        wall = rng.random((4000, 3)) * [10, 5, 0]
        off = wall[:1000] + [0, 0, 0.2]
        self.assertTrue(align.refit(off, Scan(wall, 1.0), align.IDENTITY, 11)[1])  # 0.2 m off
        self.assertFalse(align.refit(off, Scan(wall, 5.0), align.IDENTITY, 11)[1])  # the same numbers, now 1 m off

    def test_a_tenth_of_the_scale_pulled_onto_one_wall(self):
        # every point is near a splat, so the distance to the scan says nothing
        report = self.check(Fit(0.1, np.eye(3), np.array([4, 0.0, 1.2])))
        self.assertEqual(report["state"], "failed", report)
        self.assertIn("views", failed(report))

    def test_places_that_do_not_hold_the_poses(self):
        rng = np.random.default_rng(5)
        floor = [((2, 1, -0.001), (14, 7, 0))]
        hall = [((0, 0, 0), (60, 4, 3))]
        columns = [((2.0 + 3 * k, 1.8, 0), (2.4 + 3 * k, 2.2, 3)) for k in range(20)]
        middle = [(24 + 1.1 * k, 1.0 + 0.1 * (k % 4), 1.5) for k in range(12)]
        for name, boxes, inside, eyes, caught in (
                ("floor", floor, [], [(3 + 0.8 * k, 3 + 0.2 * (k % 5), 1.6) for k in range(12)], "nudge"),
                ("corridor", hall, [], middle, "nudge"),
                ("columns", hall + columns, columns, middle, "repeat")):
            solid = surface(boxes, 300 if name != "floor" else 3000, rng)
            sparse = surface(boxes, 40, rng)
            if name != "floor":  # neither the capture nor the scan reaches an end
                solid = solid[(solid[:, 0] > 0.5) & (solid[:, 0] < 59.5)]
                sparse = sparse[(sparse[:, 0] > 21) & (sparse[:, 0] < 39)]
            report = self.check(align.IDENTITY, capture(sparse, eyes, inside, rng), Scan(solid))
            with self.subTest(name):
                self.assertEqual(report["state"], "ambiguous", report)
                self.assertIn(caught, failed(report))

    def test_two_poses_swapped(self):
        model, _ = room()
        # Sightings moved with the poses: only the names changed hands, and no check here opens a photo.
        a, b = model.images[0], model.images[14]
        images = list(model.images)
        images[0], images[14] = a._replace(name=b.name), b._replace(name=a.name)
        self.assertEqual(self.check(align.IDENTITY, model._replace(images=images))["state"], "aligned")
        # Every pose handed to the next photo, whose sightings stay: parsing and views both see it.
        ring = model.images[2:] + model.images[:2]
        images = [i._replace(quat=j.quat, t=j.t) for i, j in zip(model.images, ring)]
        report = self.check(align.IDENTITY, model._replace(images=images))
        self.assertLessEqual({"parsing", "views"}, failed(report))

    def test_a_lens_without_its_distortion(self):
        model, _ = room()
        plain = {k: c._replace(params=c.params[:4] + (0.0,) * 8) for k, c in model.cameras.items()}
        self.assertIn("parsing", failed(self.check(align.IDENTITY, model._replace(cameras=plain))))

    def test_no_sparse_points(self):
        model, _ = room()
        few = poses.Points(*(v[:50] for v in model.points))
        for points in (None, few):
            report = self.check(align.IDENTITY, model._replace(points=points))
            self.assertEqual(report["state"], "unchecked")
            self.assertEqual({n for n, c in report["checks"].items() if c["result"] == "not possible"},
                             set(align.LIMITS) - {"cameras"})
            self.assertEqual(align.best_turn(model._replace(points=points), room()[1])[1], "identity")

    def test_which_points_are_used(self):
        points = room()[0].points
        self.assertEqual(align.sample_points(points)[1], 3)
        some = points._replace(sightings=np.where(np.arange(len(points.ids)) < 300, 3, 2))
        xyz, least = align.sample_points(some)
        self.assertEqual((len(xyz), least), (len(points.ids), 2))  # too few seen 3 times
        self.assertEqual(align.sample_points(points._replace(sightings=points.sightings * 0 + 1)), (None, 0))
        many = poses.Points(np.arange(30000), np.random.default_rng(0).random((30000, 3)), None, np.full(30000, 3))
        first = align.sample_points(many)[0]
        self.assertEqual(len(first), align.SAMPLE)
        np.testing.assert_array_equal(first, align.sample_points(many)[0])

    def test_cameras_outside_and_close(self):
        model, _ = room()
        images = [i._replace(t=i.t + 40) if k < 3 else i for k, i in enumerate(model.images)]
        self.assertIn("cameras", failed(self.check(align.IDENTITY, model._replace(images=images))))
        quat, t = pose((8.9, 3, 1.5), 3.1)
        images = [model.images[0]._replace(quat=quat, t=t)] + model.images[1:]
        cameras = self.check(align.IDENTITY, model._replace(images=images))["checks"]["cameras"]
        self.assertEqual((cameras["result"], cameras["near"][0]), ("pass", model.images[0].name))

    def test_spread_takes_every_camera_and_repeats_itself(self):
        model, _ = room()
        chosen = align.spread(model.images, 8)
        self.assertEqual(chosen, align.spread(model.images, 8))
        self.assertEqual([model.images[k].camera for k in chosen], [1, 2] * 4)
        self.assertEqual(len(set(chosen)), 8)
        self.assertEqual(len(align.spread(model.images, 99)), len(model.images))
        self.assertEqual(align.spread(model.images, 3, allowed=[5]), [5])


if __name__ == "__main__":
    unittest.main()

"""core/tools/capture_poses.py: COLMAP models as binary and text, what is refused, and the lens formulas."""
import faulthandler
import math
import struct
import sys
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core/tools"))
import capture_poses as poses  # noqa: E402
from capture_poses import Camera, CaptureError, project  # noqa: E402

IDS = {name: k for k, (name, _) in poses.LENSES.items()}


def write_bin(folder, cameras, images, points=None):
    """A COLMAP model as binary files. images: Image tuples; points: rows of (id, xyz, rgb, [(image, index)])."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    out = struct.pack("<Q", len(cameras))
    for c in cameras:
        out += struct.pack(f"<iiQQ{len(c.params)}d", c.id, IDS.get(c.model, c.model), c.width, c.height, *c.params)
    (folder / "cameras.bin").write_bytes(out)
    out = [struct.pack("<Q", len(images))]
    for i in images:
        out.append(struct.pack("<i7di", i.id, *i.quat, *i.t, i.camera))
        out.append((i.name if isinstance(i.name, bytes) else i.name.encode()) + b"\0" + struct.pack("<Q", len(i.xy)))
        out += [struct.pack("<ddq", *xy, p) for xy, p in zip(i.xy, i.point_ids)]
    (folder / "images.bin").write_bytes(b"".join(out))
    if points is not None:
        out = [struct.pack("<Q", len(points))]
        for pid, xyz, rgb, track in points:
            out.append(struct.pack("<Q3d3BdQ", pid, *xyz, *rgb, 0.0, len(track)))
            out += [struct.pack("<ii", *t) for t in track]
        (folder / "points3D.bin").write_bytes(b"".join(out))
    return folder


def write_txt(folder, cameras, images, points=None):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    say = lambda values: " ".join(repr(float(v)) for v in values)
    (folder / "cameras.txt").write_bytes(("# Camera list\n" + "".join(
        f"{c.id} {c.model} {c.width} {c.height} {say(c.params)}\n" for c in cameras)).encode())
    (folder / "images.txt").write_bytes(("# Image list\n" + "".join(
        f"{i.id} {say(i.quat)} {say(i.t)} {i.camera} {i.name}\n"
        + " ".join(f"{say(xy)} {p}" for xy, p in zip(i.xy, i.point_ids)) + "\n" for i in images)).encode())
    if points is not None:
        (folder / "points3D.txt").write_bytes("".join(
            f"{pid} {say(xyz)} {' '.join(map(str, rgb))} 0.0 {' '.join(f'{a} {b}' for a, b in track)}\n"
            for pid, xyz, rgb, track in points).encode())
    return folder


def image(iid, name, camera=1, quat=(1, 0, 0, 0), t=(0, 0, 0), xy=(), ids=()):
    return poses.Image(iid, name, camera, quat, t, list(xy), list(ids))


CAMERAS = [Camera(1, "PINHOLE", 640, 480, (500.0, 501.0, 320.0, 240.0)),
           Camera(7, "THIN_PRISM_FISHEYE", 800, 800, tuple(float(v) / 7 for v in range(1, 13)))]
IMAGES = [image(3, "cam0/00001.jpg", 1, (0.5, 0.5, -0.5, 0.5), (1.25, -2, 3), [(10.5, 20.25), (30, 40)], [5, -1]),
          image(4, "cam1/00001.jpg", 7),
          image(9, "Ge\u00e4nderte Fotos/\u99c5 2.jpg", 7, (0, 0, 2, 0), (0, 0.1, 0), [(1, 2)], [6])]
POINTS = [(5, (1, 2, 3), (10, 20, 30), [(3, 0), (4, 1), (9, 0)]), (6, (-1, 0.5, 1e-3), (0, 0, 255), [(9, 0)]),
          (8, (0, 0, 0), (1, 1, 1), [])]


class Timed(unittest.TestCase):
    def setUp(self):
        faulthandler.dump_traceback_later(120, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)


class Folder(Timed):
    def setUp(self):
        super().setUp()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()

    def refuses(self, folder, part):
        with self.assertRaises(CaptureError) as caught:
            poses.read_model(folder)
        self.assertIn(part, str(caught.exception))
        self.assertNotIn("\n", str(caught.exception))


class ReadTests(Folder):
    def test_binary_and_text_read_the_same(self):
        models = [poses.read_model(write(self.folder / write.__name__, CAMERAS, IMAGES, POINTS))
                  for write in (write_bin, write_txt)]
        for m in models:
            self.assertEqual(m.cameras, {c.id: c for c in CAMERAS})
            self.assertEqual([(i.id, i.name, i.camera) for i in m.images], [(i.id, i.name, i.camera) for i in IMAGES])
            np.testing.assert_array_equal(m.images[0].xy, [[10.5, 20.25], [30, 40]])
            np.testing.assert_array_equal(m.images[0].point_ids, [5, -1])
            self.assertEqual(m.images[1].xy.shape, (0, 2))  # an image without sightings
            np.testing.assert_array_equal(m.images[2].quat, [0, 0, 1, 0])  # made a unit quaternion
            np.testing.assert_array_equal(m.points.ids, [5, 6, 8])
            np.testing.assert_array_equal(m.points.xyz, [p[1] for p in POINTS])
            np.testing.assert_array_equal(m.points.rgb, [p[2] for p in POINTS])
            np.testing.assert_array_equal(m.points.sightings, [3, 1, 0])
            self.assertEqual(m.notes, [])

    def test_missing_points_and_files_that_are_not_the_model(self):
        folder = write_bin(self.folder, CAMERAS, IMAGES)
        (folder / "rigs.txt").write_text("not read")
        self.assertIsNone(poses.read_model(folder).points)
        (folder / "images.bin").unlink()
        self.refuses(folder, "no images.bin")

    def test_binary_wins_over_text_and_a_mix_is_refused(self):
        write_txt(self.folder, CAMERAS[:1], IMAGES[:1], POINTS)
        write_bin(self.folder, CAMERAS, IMAGES, POINTS)
        model = poses.read_model(self.folder)
        self.assertEqual(len(model.images), 3)
        self.assertIn(".bin files were read", model.notes[0])
        (self.folder / "points3D.bin").unlink()
        self.refuses(self.folder, "mixes")
        (self.folder / "images.bin").unlink()
        self.refuses(self.folder, "mixes")

    def test_no_model(self):
        self.refuses(self.folder, "no COLMAP model")
        self.refuses(self.folder / "absent", "does not exist")

    def test_a_file_cut_off_anywhere_or_with_bytes_left_over(self):
        write_bin(self.folder, CAMERAS, IMAGES, POINTS)
        for name in ("cameras.bin", "images.bin", "points3D.bin"):
            path = self.folder / name
            whole = path.read_bytes()
            for size in range(0, len(whole), 5):
                path.write_bytes(whole[:size])
                with self.subTest(name=name, size=size), self.assertRaises(CaptureError):
                    poses.read_model(self.folder)
            path.write_bytes(whole + b"\0")
            self.refuses(self.folder, "left over")
            path.write_bytes(whole)
        poses.read_model(self.folder)

    def test_a_huge_count_fails_at_once(self):
        write_bin(self.folder, CAMERAS, IMAGES, POINTS)
        start = time.perf_counter()
        for name in ("cameras.bin", "images.bin", "points3D.bin"):
            path = self.folder / name
            whole = path.read_bytes()
            for count in (2**40, 2**64 - 1):
                path.write_bytes(struct.pack("<Q", count) + whole[8:])
                self.refuses(self.folder, "cut off")
            path.write_bytes(whole)
        path = self.folder / "points3D.bin"  # the count inside an entry
        path.write_bytes(whole[:8 + 43] + struct.pack("<Q", 2**61) + whole[8 + 51:])
        self.refuses(self.folder, "cut off")
        self.assertLess(time.perf_counter() - start, 10)

    def test_unknown_lenses_are_refused_by_name_or_number(self):
        for model, said in ((6, "FULL_OPENCV"), (7, "FOV"), (99, "number 99")):
            self.refuses(write_bin(self.folder / f"b{model}", [Camera(1, model, 9, 9, (1.0,) * 12)], IMAGES), said)
        self.refuses(write_txt(self.folder / "t", [Camera(1, "FOV", 9, 9, (1.0,) * 5)], IMAGES), "FOV")

    def test_names_that_could_leave_the_photo_folder(self):
        for k, name in enumerate(("../a.jpg", "a/../../b.jpg", "a\\..\\..\\b.jpg", "/a.jpg", "\\\\host\\a.jpg",
                                  "C:/a.jpg", "c:a.jpg", "a\nb.jpg", "a\x1b[2J.jpg", "", b"\xff\xfe.jpg")):
            with self.subTest(name=name):
                self.refuses(write_bin(self.folder / str(k), CAMERAS, [image(1, name)]), "name")

    def test_contents_that_cannot_be_right(self):
        nan = float("nan")
        cases = {
            "two images have the name": [image(1, "a.jpg"), image(2, "a.jpg")],
            "two images have the number": [image(1, "a.jpg"), image(1, "b.jpg")],
            "names camera 55": [image(1, "a.jpg", 55)],
            "zero quaternion": [image(1, "a.jpg", quat=(0, 0, 0, 0))],
            "not finite": [image(1, "a.jpg", t=(0, nan, 0))],
            "no images": [],
        }
        for said, images in cases.items():
            for write in (write_bin, write_txt):
                with self.subTest(said=said, write=write.__name__):
                    self.refuses(write(self.folder / f"{len(said)}{write.__name__}", CAMERAS, images), said)
        for k, (said, cameras) in enumerate({
                "not finite": [Camera(1, "PINHOLE", 9, 9, (1.0, 1.0, nan, 1.0))],
                "photo size": [Camera(1, "PINHOLE", 0, 9, (1.0, 1.0, 1.0, 1.0))],
                "focal length": [Camera(1, "PINHOLE", 9, 9, (1.0, -1.0, 1.0, 1.0))],
                "two cameras": [CAMERAS[0], CAMERAS[0]]}.items()):
            self.refuses(write_bin(self.folder / f"c{k}", cameras, IMAGES[:1]), said)
        self.refuses(write_bin(self.folder / "p", CAMERAS, IMAGES, [(1, (nan, 0, 0), (0, 0, 0), [])]), "not finite")

    def test_damaged_text(self):
        for k, (name, text) in enumerate((("cameras.txt", "1 PINHOLE 640 480 500 500 320\n"),
                                          ("cameras.txt", "1 PINHOLE 640 480 500 500 320 many\n"),
                                          ("images.txt", "1 1 0 0 0 0 0 0 1 a.jpg\n1.0 2.0\n"),
                                          ("images.txt", "1 1 0 0 0 0 0 0 1\n\n"),
                                          ("images.txt", "1 1 0 0 0 0 0 0 1 a.jpg\n1 2 99999999999999999999\n"),
                                          ("points3D.txt", "1 0 0\n"))):
            folder = write_txt(self.folder / str(k), CAMERAS, IMAGES, POINTS)
            (folder / name).write_text(text)
            with self.subTest(text=text):
                self.refuses(folder, "damaged")

    def test_the_digest_follows_the_bytes(self):
        write_bin(self.folder, CAMERAS, IMAGES, POINTS)
        first = poses.read_model(self.folder).digest
        self.assertEqual(poses.read_model(self.folder).digest, first)
        path = self.folder / "points3D.bin"
        whole = path.read_bytes()
        path.write_bytes(whole[:40] + b"\7" + whole[41:])  # one color value
        self.assertNotEqual(poses.read_model(self.folder).digest, first)


# Five points per lens and their pixels, worked out by a separate script from COLMAP's published model definitions.
SPOTS = [(0.4, -0.3, 2.0), (-1.1, 0.7, 1.5), (0.05, 0.9, 1.0), (-0.6, -0.8, 1.2), (0.9, 0.2, 3.0)]
PIXELS = {
    "SIMPLE_PINHOLE": ((900, 1000, 1000), [
        (1180.0000000, 865.0000000), (340.0000000, 1420.0000000), (1045.0000000, 1810.0000000),
        (550.0000000, 400.0000000), (1270.0000000, 1060.0000000)]),
    "PINHOLE": ((900, 910, 1000, 990), [
        (1180.0000000, 853.5000000), (340.0000000, 1414.6666667), (1045.0000000, 1809.0000000),
        (550.0000000, 383.3333333), (1270.0000000, 1050.6666667)]),
    "SIMPLE_RADIAL": ((900, 1000, 1000, -0.05), [
        (1179.4375000, 865.4218750), (364.9333333, 1404.1333333), (1043.1718750, 1777.0937500),
        (565.6250000, 420.8333333), (1268.7250000, 1059.7166667)]),
    "RADIAL": ((900, 1000, 1000, -0.05, 0.01), [
        (1179.4445312, 865.4166016), (361.1656296, 1406.5309630), (1043.4689453, 1782.4410156),
        (563.4548611, 417.9398148), (1268.7490833, 1059.7220185)]),
    "OPENCV": ((900, 910, 1000, 990, -0.05, 0.01, 0.002, -0.003), [
        (1178.9517813, 854.2806805), (354.9896296, 1405.0843292), (1041.4236953, 1785.3162547),
        (561.4298611, 402.5341461), (1268.0800833, 1050.4644632)]),
    "OPENCV_FISHEYE": ((700, 710, 1000, 990, 0.03, -0.01, 0.002, -0.0004), [
        (1137.4301671, 885.4549086), (571.9370779, 1266.2951588), (1028.8695292, 1517.0751190),
        (704.6053262, 590.5138697), (1204.2675097, 1036.0412482)]),
    "SIMPLE_RADIAL_FISHEYE": ((700, 1000, 1000, 0.02), [
        (1137.3527169, 896.9854623), (573.0947396, 1271.6669839), (1028.7908104, 1518.2345863),
        (705.3932086, 607.1909448), (1204.1022096, 1045.3560466)]),
    "RADIAL_FISHEYE": ((700, 1000, 1000, 0.02, -0.005), [
        (1137.3502463, 896.9873152), (573.6486495, 1271.3144958), (1028.7495657, 1517.4921825),
        (705.7330885, 607.6441180), (1204.0941590, 1045.3542576)]),
    "THIN_PRISM_FISHEYE": ((700, 710, 1000, 990, 0.03, -0.01, 0.001, -0.002, 0.002, -0.0004, 0.003, -0.004), [
        (1137.3243015, 885.4395689), (570.9503984, 1266.0727644), (1029.2833187, 1516.6060417),
        (704.7810149, 589.2664800), (1204.1188937, 1035.8043726)]),
}


def lens(name, params=None):
    return Camera(1, name, 2000, 2000, tuple(map(float, PIXELS[name][0] if params is None else params)))


def off_axis(degrees):
    a = math.radians(degrees)
    return [math.sin(a) * 0.6, math.sin(a) * 0.8, math.cos(a)]


class LensTests(Timed):
    def test_every_lens_against_numbers_worked_out_separately(self):
        self.assertEqual(set(PIXELS), set(poses.COUNT))
        for name, (_, pixels) in PIXELS.items():
            xy, ok = project(lens(name), SPOTS)
            with self.subTest(name=name):
                self.assertTrue(ok.all())
                np.testing.assert_allclose(xy, pixels, rtol=0, atol=1e-6)

    def test_every_parameter_counts(self):
        for name, (params, pixels) in PIXELS.items():
            for k in range(len(params)):
                changed = [0 if i == k else v for i, v in enumerate(params)]
                if k == 0 or (k == 1 and poses._split(lens(name))[1] == params[1]):
                    changed[k] = params[k] * 1.001  # a focal length cannot be 0
                xy, _ = project(lens(name, changed), SPOTS, inside=False)
                with self.subTest(name=name, parameter=k):
                    self.assertGreater(np.abs(xy - pixels).max(), 0.01)

    def test_past_ninety_degrees(self):
        fish = lens("THIN_PRISM_FISHEYE")
        xy, ok = project(fish, [off_axis(d) for d in (89, 91, 100)], inside=False)
        self.assertTrue(ok.all())
        np.testing.assert_allclose(xy, [(1672.0088576, 1891.3883681), (1686.6280872, 1910.8217414),
                                        (1749.3093905, 1993.9796846)], rtol=0, atol=1e-6)
        self.assertFalse(project(lens("PINHOLE"), [off_axis(91), [0, 0, 0], [0, 0, -1]], inside=False)[1].any())

    def test_the_axis_and_the_photo_edges(self):
        for name in PIXELS:
            camera = lens(name)
            xy, ok = project(camera, [[0, 0, 3.0], [0, 0, 0]])
            with self.subTest(name=name):
                self.assertEqual(ok.tolist(), [True, False])
                np.testing.assert_allclose(xy[0], poses._split(camera)[2:4], atol=1e-9)
        wide = [[2.0, 0, 1.0]]
        self.assertFalse(project(lens("SIMPLE_PINHOLE"), wide)[1][0])
        self.assertTrue(project(lens("SIMPLE_PINHOLE"), wide, inside=False)[1][0])

    def test_a_lens_that_folds_back_is_cut_there(self):
        # angle * (1 + k * angle^2) turns at sqrt(-1 / (3 k)); the plain family does the same in tan(angle)
        limit = math.radians(80)
        k = -1 / (3 * limit**2)
        camera = lens("SIMPLE_RADIAL_FISHEYE", (100, 1000, 1000, k))
        self.assertAlmostEqual(math.degrees(poses.lens_limit(camera)), 80, delta=0.03)
        self.assertEqual(project(camera, [off_axis(d) for d in (79.9, 80.1, 120)])[1].tolist(), [True, False, False])
        k = -1 / (3 * math.tan(math.radians(40))**2)
        camera = lens("SIMPLE_RADIAL", (100, 1000, 1000, k))
        self.assertEqual(project(camera, [off_axis(d) for d in (39.9, 40.1)])[1].tolist(), [True, False])
        self.assertGreater(math.degrees(poses.lens_limit(lens("SIMPLE_PINHOLE"))), 89.9)

    def test_zero_terms_equal_the_plain_lens(self):
        plain, _ = project(lens("PINHOLE"), SPOTS)
        np.testing.assert_allclose(project(lens("OPENCV", (900, 910, 1000, 990, 0, 0, 0, 0)), SPOTS)[0], plain)
        plain, _ = project(lens("SIMPLE_PINHOLE"), SPOTS)
        for name, zeros in (("SIMPLE_RADIAL", 1), ("RADIAL", 2)):
            np.testing.assert_allclose(project(lens(name, (900, 1000, 1000) + (0,) * zeros), SPOTS)[0], plain)
        f4 = lens("OPENCV_FISHEYE", (700, 710, 1000, 990, 0.03, -0.01, 0, 0))
        thin = lens("THIN_PRISM_FISHEYE", (700, 710, 1000, 990, 0.03, -0.01, 0, 0, 0, 0, 0, 0))
        np.testing.assert_allclose(project(f4, SPOTS)[0], project(thin, SPOTS)[0])
        r = [math.atan2(math.hypot(x, y), z) for x, y, z in SPOTS]
        equal = [(1000 + 700 * a * x / math.hypot(x, y), 1000 + 700 * a * y / math.hypot(x, y))
                 for a, (x, y, z) in zip(r, SPOTS)]
        for name, zeros in (("SIMPLE_RADIAL_FISHEYE", 1), ("RADIAL_FISHEYE", 2)):
            np.testing.assert_allclose(project(lens(name, (700, 1000, 1000) + (0,) * zeros), SPOTS)[0], equal)

    def test_the_camera_stands_where_colmap_says(self):
        turn = image(1, "a", quat=np.array([math.cos(0.3), 0, 0, math.sin(0.3)]), t=np.array([1.0, 2, 3]))
        c = poses.centre(turn)
        np.testing.assert_allclose(poses.to_camera(turn, [c]), [[0, 0, 0]], atol=1e-12)
        ahead = c + poses.to_world(turn) @ [0, 0, 1]
        np.testing.assert_allclose(poses.to_camera(turn, [ahead]), [[0, 0, 1]], atol=1e-12)
        # a quarter turn about z takes world x to camera y
        np.testing.assert_allclose(poses.matrix([math.sqrt(0.5), 0, 0, math.sqrt(0.5)]) @ [1, 0, 0], [0, 1, 0], atol=1e-12)


if __name__ == "__main__":
    unittest.main()

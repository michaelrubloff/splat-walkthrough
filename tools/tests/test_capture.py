"""core/tools/capture.py on a made-up project: add, check and pairs, what they leave alone, and the camera arithmetic."""
import contextlib
import faulthandler
import hashlib
import importlib.util
import io
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image as Picture

from test_capture_align import align, pose, poses, quaternion, room
from test_capture_poses import write_bin, write_txt
from test_placesheet import ROOT, write_ply

TOOLS = ("capture.py", "capture_align.py", "capture_poses.py", "scene.py", "scanin.py")
PLAIN = {"scale": 1.0, "flipX": False, "rot": [-math.pi / 2, 0, 0], "floor": 0,
         "room": {"C": [0, 0], "A": [1, 0], "N": [0, 1]}}


def rows(model):
    """A model's points in the form write_bin takes; only the number of sightings matters, not which."""
    p = model.points
    return [(int(i), xyz, (0, 0, 0), [(0, 0)] * int(n)) for i, xyz, n in zip(p.ids, p.xyz, p.sightings)]


def state_of(folder):
    """Bytes and times of everything in a folder."""
    return {p.relative_to(folder).as_posix(): (p.stat().st_mtime_ns, p.read_bytes() if p.is_file() else None)
            for p in Path(folder).rglob("*")}


class Project(unittest.TestCase):
    def setUp(self):
        faulthandler.dump_traceback_later(400, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve() / "a film & \u99c5"
        self.project, self.photos, self.model = (self.folder / n for n in ("project", "photos \u00e4", "sparse 0"))
        (self.project / "tools").mkdir(parents=True)
        for name in TOOLS:
            shutil.copyfile(ROOT / "core/tools" / name, self.project / "tools" / name)
        self.ply = self.project / "public" / "scene.ply"

    def scan(self, solid, **scene):
        self.ply.parent.mkdir(exist_ok=True)
        (self.project / "src").mkdir(exist_ok=True)
        write_ply(self.ply, np.zeros((len(solid), 3)), 4.0, xyz=solid)
        self.scene(**scene)

    def scene(self, **values):
        (self.project / "src/scene.json").write_text(json.dumps({**PLAIN, "ply": self.ply.as_posix(), **values}))

    def take(self, names, size=(96, 96)):
        for name in names:
            path = self.photos / name
            path.parent.mkdir(parents=True, exist_ok=True)
            Picture.new("RGB", size).save(path)

    def run_tool(self, *args, code=0):
        """The project's own copy of the tool, in this process: a new one takes seconds to load scipy each time."""
        out, args = io.StringIO(), [str(a) for a in args]
        others = {k: v for k, v in sys.modules.items() if k != "scene"}
        with (patch.dict(sys.modules, others, clear=True), patch.object(sys, "path", list(sys.path)),
              patch.object(sys, "argv", ["capture.py", *args]),
              patch.dict(os.environ, SPLAT_CACHE=str(self.folder / "cache")),
              contextlib.redirect_stdout(out), contextlib.redirect_stderr(out)):
            spec = importlib.util.spec_from_file_location("project_capture", self.project / "tools/capture.py")
            tool = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(tool)
            done = tool.main(args)
        self.assertEqual(done, code, out.getvalue())
        return out.getvalue()

    def launch(self, *args, code=0):
        """The command as a user runs it."""
        done = subprocess.run([sys.executable, "-I", "tools/capture.py", *map(str, args)], cwd=self.project,
                              capture_output=True, timeout=180,
                              env={**os.environ, "SPLAT_CACHE": str(self.folder / "cache"), "PYTHONUTF8": "1"})
        out = (done.stdout + done.stderr).decode()
        self.assertEqual(done.returncode, code, out)
        return out

    def record(self):
        return json.loads((self.project / "capture/capture.json").read_bytes())

    def pairs(self):
        return json.loads((self.project / "tools/out/capture/pairs.json").read_bytes())


class RoomTests(Project):
    """The whole made-up room, whose photos and scan line up."""

    def setUp(self):
        super().setUp()
        self.made, scan = room()
        self.scan(scan.solid)
        write_bin(self.model, list(self.made.cameras.values()), self.made.images, rows(self.made))
        self.take([i.name for i in self.made.images])

    def test_add_check_and_pairs(self):
        self.take(["cam1/extra.jpg"])
        (self.photos / self.made.images[3].name).unlink()
        kept = [state_of(p) for p in (self.photos, self.model, self.ply.parent, self.project / "src")]
        out = self.launch("add", self.model, "--photos", self.photos)
        self.assertIn("23 of 24 posed photos found", out)
        self.assertIn(f"1 posed photos are missing: {self.made.images[3].name}", out)
        self.assertIn("1 photos have no pose: cam1/extra.jpg", out)
        self.assertIn("aligned", out.splitlines()[-1])
        self.assertNotIn("dropped", out)
        record = self.record()
        self.assertEqual(record["check"]["state"], "aligned")
        self.assertEqual(record["ply"], {"size": self.ply.stat().st_size,
                                          "digest": hashlib.sha256(self.ply.read_bytes()).hexdigest()})
        self.assertEqual(record["poseToPly"], {"scale": 1.0, "quat": [0, 0, 0, 1], "t": [0, 0, 0], "from": "identity"})
        self.assertEqual(set(record["check"]["checks"]), set(align.LIMITS))
        for name, check in record["check"]["checks"].items():
            self.assertEqual((check["result"], check["limits"]), ("pass", json.loads(json.dumps(
                {k: round(v, 6) for k, v in align.LIMITS[name].items()}))), name)

        # leveling the floor again does not touch how the capture lies on the PLY
        self.scene(floor=0.3)
        kept[3] = state_of(self.project / "src")
        out = self.run_tool("pairs", "--views", 5)
        first = (self.project / "tools/out/capture/pairs.json").read_bytes()
        pairs = self.pairs()
        self.assertEqual((pairs["alignment"], len(pairs["pairs"])), ("aligned", 5))
        self.assertEqual(pairs["scene"]["floor"], 0.3)
        self.assertEqual(pairs["poseToPly"], record["poseToPly"])
        self.assertEqual(pairs["lens"], {"hFov": 80, "width": 1600, "height": 1200})
        self.assertEqual({p["camera"] for p in pairs["pairs"]}, {1, 2})
        for p in pairs["pairs"]:
            self.assertIs(p["postApproved"], False)
            self.assertGreaterEqual(p["nearest"], 0.25)
            self.assertGreaterEqual(p["covered"], 0.98)
            self.assertEqual(p["photoSize"], [96, 96])
            self.assertTrue((self.photos / p["photo"]).is_file())
            self.assertIn(p["id"], out)
        self.assertNotIn(self.folder.as_posix(), first.decode())
        self.launch("pairs", "--views", 5)
        self.assertEqual((self.project / "tools/out/capture/pairs.json").read_bytes(), first)
        self.assertEqual([state_of(p) for p in (self.photos, self.model, self.ply.parent, self.project / "src")], kept)
        self.assertEqual(list(self.project.rglob("*.part")), [])

    def test_a_shift_is_reported_and_applied_only_when_asked(self):
        moved = [i._replace(t=i.t - poses.matrix(i.quat) @ [0.1, 0, 0]) for i in self.made.images]
        shifted = self.made._replace(images=moved, points=self.made.points._replace(
            xyz=self.made.points.xyz + [0.1, 0, 0]))
        write_bin(self.model, list(shifted.cameras.values()), shifted.images, rows(shifted))
        out = self.run_tool("add", self.model, "--photos", self.photos, code=1)
        self.assertRegex(out, r"refit +fail +wants to move (9\.\d|10\.\d) cm")
        self.assertEqual((self.record()["check"]["state"], self.record()["poseToPly"]["t"]), ("failed", [0, 0, 0]))
        self.assertIn("no pairs written", self.run_tool("pairs", code=1))
        self.assertFalse((self.project / "tools/out/capture").exists())
        self.run_tool("add", self.model, "--photos", self.photos, "--accept-refit")
        record = self.record()
        self.assertEqual((record["check"]["state"], record["poseToPly"]["from"]), ("aligned", "refit"))
        self.assertAlmostEqual(record["poseToPly"]["t"][0], -0.1, delta=0.02)
        # the views made with the correction do not outlive it
        self.run_tool("pairs", "--views", 1)
        self.assertEqual((self.pairs()["alignment"], self.pairs()["poseToPly"]), ("aligned", record["poseToPly"]))
        out = self.run_tool("add", self.model, "--photos", self.photos, code=1)
        self.assertIn("the refit accepted earlier is dropped", out)
        self.assertIn("failed", out.splitlines()[-1])
        self.assertEqual((self.record()["poseToPly"]["from"], self.pairs()["alignment"]), ("identity", "unchecked"))

    def test_a_changed_scan_or_pose_file(self):
        self.run_tool("add", self.model, "--photos", self.photos)
        self.run_tool("pairs", "--views", 1)
        before = self.pairs()
        self.run_tool("check")
        self.assertEqual(self.pairs(), before)  # nothing changed, so the views stay good
        write_ply(self.ply, np.zeros((143000, 3)), 4.0, xyz=room()[1].solid[:143000])
        out = self.run_tool("pairs", code=1)
        self.assertIn("the scan changed", out)
        self.assertEqual(self.record()["check"]["state"], "unchecked")
        self.assertIn("pairs.json is out of date", out)
        self.assertEqual(self.pairs(), {**before, "alignment": "unchecked"})
        out = self.run_tool("check")
        self.assertIn("the scan changed", out)
        self.assertEqual(self.record()["check"]["state"], "aligned")
        path = self.model / "points3D.bin"
        data = path.read_bytes()
        path.write_bytes(data[:40] + b"\7" + data[41:])  # one color value
        self.assertIn("the pose files changed", self.run_tool("pairs", "--unchecked"))
        self.assertEqual((self.record()["check"]["state"], self.pairs()["alignment"]), ("unchecked", "unchecked"))

    def test_recheck_replaces_legacy_large_scan_digest_and_retires_pairs(self):
        solid = room()[1].solid
        pad = np.zeros((20000, 3))
        write_ply(self.ply, np.zeros((len(solid) + len(pad), 3)), np.r_[np.ones(len(solid)), np.zeros(len(pad))],
                  xyz=np.vstack((solid, pad)))
        payload = self.ply.read_bytes()
        edge = 4 * 1024 * 1024
        self.assertGreater(len(payload), 2 * edge)
        self.run_tool("add", self.model, "--photos", self.photos)
        self.run_tool("pairs", "--views", 1)
        original = self.record()
        self.assertEqual(original["ply"]["digest"], hashlib.sha256(payload).hexdigest())
        for file in ("capture/capture.json", "tools/out/capture/pairs.json"):
            path = self.project / file
            data = json.loads(path.read_bytes())
            data["ply"]["digest"] = hashlib.sha256(payload[:edge] + payload[-edge:]).hexdigest()
            path.write_text(json.dumps(data))
        self.assertIn("the scan changed", self.run_tool("check"))
        self.assertEqual(self.record()["ply"], original["ply"])
        self.assertEqual(self.record()["poseToPly"], original["poseToPly"])
        self.assertEqual(self.pairs()["alignment"], "unchecked")
        self.run_tool("pairs", "--views", 1)
        self.assertEqual(self.pairs()["alignment"], "aligned")


CAMERA = poses.Camera(1, "THIN_PRISM_FISHEYE", 3840, 3840, (1054.0, 1055.0, 1921.0, 1918.0, 0.03, -0.008, 0.001, -0.001,
                                                            0.001, -0.0002, 0.002, -0.001))


def unit(axis, angle):
    axis = np.array(axis, float) / np.linalg.norm(axis)
    return np.array([*(axis * math.sin(angle / 2)), math.cos(angle / 2)])  # x y z w


def turn_of(q):
    x, y, z, w = q
    return poses.matrix([w, x, y, z])


def scene_turn(rot, flip):
    """Rx Ry Rz as src/scene.json means it, written out here apart from tools/scene.py."""
    a, b, c = rot[0] + (math.pi if flip else 0), rot[1], rot[2]
    rx = [[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]]
    ry = [[math.cos(b), 0, math.sin(b)], [0, 1, 0], [-math.sin(b), 0, math.cos(b)]]
    rz = [[math.cos(c), -math.sin(c), 0], [math.sin(c), math.cos(c), 0], [0, 0, 1]]
    return np.array(rx) @ ry @ rz


class Shots(Project):
    """A thin cloud of splats and a photo or two: no alignment is possible, so the record is written by hand."""

    def setUp(self):
        super().setUp()
        self.far = np.random.default_rng(1).uniform(-30, 30, (1500, 3))
        self.far = self.far[np.linalg.norm(self.far - [1, 2, 1.5], axis=1) > 2]

    def place(self, images, scale=1.0, quat=(0, 0, 0, 1), t=(0, 0, 0), camera=CAMERA, **scene):
        self.scan(self.far, **scene)
        write_bin(self.model, [camera], images)
        self.take([i.name for i in images])
        # a first run without sparse points writes a true record to change
        self.run_tool("add", self.model, "--photos", self.photos, code=1)
        record = self.record()
        self.assertEqual(record["check"]["state"], "unchecked")
        record["check"]["state"] = "aligned"
        record["poseToPly"] = {"scale": scale, "quat": list(quat), "t": list(t), "from": "refit"}
        (self.project / "capture/capture.json").write_text(json.dumps(record))

    def shot(self, name="a.jpg", iid=1, **how):
        quat, t = pose((1.0, 2.0, 1.5), 0.6, **how)
        return poses.Image(iid, name, 1, quat, t, [], [])


class PairTests(Shots):
    def test_a_point_lands_on_the_same_photo_pixel_both_ways(self):
        cases = {
            "as it is": {},
            "leveled": dict(rot=[-math.pi / 2, 0, 0]),
            "flipped": dict(flipX=True, rot=[0.02, 0.3, -0.05]),
            "everything": dict(scale=1.7, quat=unit((1, 2, 3), 0.9), t=(4.0, -2.0, 0.7), rot=[-1.5, 0.2, 0.1], floor=-0.45),
        }
        offsets = np.array([[0, 0, 4.0], [1.5, 0.4, 3], [-1.0, -0.9, 2.5], [0.3, 1.2, 5]])
        for name, how in cases.items():
            size = 2.5 if name == "everything" else 1.0
            fit = {k: how[k] for k in ("scale", "quat", "t") if k in how}
            scene = {k: v for k, v in how.items() if k not in fit}
            image = self.shot(roll=1.5, pitch=0.2)  # a photo on its side
            self.place([image], **fit)
            self.scene(**{"rot": [0, 0, 0], **scene, "scale": size})
            self.run_tool("pairs", "--ids", "a")
            (pair,) = self.pairs()["pairs"]
            # points in front of the camera, in the capture's own frame
            turn = poses.matrix(image.quat)
            points = (offsets - image.t) @ turn
            direct, ok = poses.project(CAMERA, offsets)
            self.assertTrue(ok.all())
            # the same points in the film's world, by the formula of the design
            s, q, t = fit.get("scale", 1.0), turn_of(fit.get("quat", (0, 0, 0, 1))), np.array(fit.get("t", (0, 0, 0)))
            world = size * (s * points @ q.T + t) @ scene_turn(scene.get("rot", [0, 0, 0]), scene.get("flipX")).T
            world = world - [0, scene.get("floor", 0), 0]
            # through the render's plain lens to a pixel of the view
            seen = (world - pair["render"]["pos"]) @ turn_of(pair["render"]["quat"])
            self.assertTrue((seen[:, 2] < 0).all())
            focal = 800 / math.tan(math.radians(40))
            x, y = 800 - focal * seen[:, 0] / seen[:, 2], 600 + focal * seen[:, 1] / seen[:, 2]
            # and from that pixel through cutToPhoto and the photo's own lens
            rays = np.stack([(x - 800) / focal, (y - 600) / focal, np.ones(len(x))], 1)
            back, _ = poses.project(CAMERA, rays @ turn_of(pair["cutToPhoto"]).T)
            with self.subTest(name):
                np.testing.assert_allclose(back, direct, rtol=0, atol=0.01)
                self.assertGreater(np.ptp(np.stack([x, y], 1), axis=0).min(), 100)

    def test_the_nearest_splat_is_told_in_meters(self):
        self.place([self.shot()])
        self.scene(scale=2.5)
        self.run_tool("pairs", "--ids", "a")
        (pair,) = self.pairs()["pairs"]
        self.assertAlmostEqual(pair["nearest"], 2.5 * np.linalg.norm(self.far - [1, 2, 1.5], axis=1).min(), delta=1e-4)

    def test_a_rotation_tag_goes_with_its_pair(self):
        self.place([self.shot("a.jpg", 1), self.shot("b.jpg", 2)])
        tag = Picture.Exif()
        tag[274] = 6
        Picture.new("RGB", (96, 96)).save(self.photos / "b.jpg", exif=tag)
        out = self.run_tool("pairs", "--ids", "a,b")
        self.assertEqual([p["rotationTag"] for p in self.pairs()["pairs"]], [1, 6])
        self.assertEqual([("rotation tag" in line) for line in out.splitlines() if line.startswith("  ")], [False, True])

    def test_old_views_are_marked_even_when_no_new_ones_can_be_made(self):
        self.place([self.shot()])
        self.run_tool("pairs", "--ids", "a")
        path = self.project / "capture/capture.json"
        path.write_text(json.dumps({**self.record(), "ply": {"size": 1, "digest": "other"}}))
        self.run_tool("pairs", "--unchecked", "--ids", "zzz", code=2)
        self.assertEqual(self.pairs()["alignment"], "unchecked")
        # a file this tool did not write, or cannot read, is left alone
        for text in ("[]", "{", '{"alignment": "aligned"}', "[" * 100000,
                     '{"format": "splat-walkthrough-capture-pairs", "alignment": "aligned", "x": NaN}'):
            (self.project / "tools/out/capture/pairs.json").write_text(text)
            self.run_tool("pairs", code=1)
            self.assertEqual((self.project / "tools/out/capture/pairs.json").read_text(), text)

    def test_a_photo_on_its_side_gives_a_level_view(self):
        self.place([self.shot(roll=math.pi / 2, pitch=0.3)])
        out = self.run_tool("pairs", "--ids", "a")
        (pair,) = self.pairs()["pairs"]
        turn = turn_of(pair["render"]["quat"])
        self.assertAlmostEqual(turn[1, 0], 0, places=5)  # the picture's right is level
        self.assertGreater(turn[1, 1], 0.9)  # and its up points up
        np.testing.assert_allclose(pair["render"]["pos"], [1, 1.5, -2], atol=1e-6)
        self.assertRegex(out, r"u 1\.00  v -2\.00  height 1\.50 m  heading -34")  # 0.6 rad, seen from above

    def test_straight_up_keeps_the_roll(self):
        # COLMAP's own axes: it looks along the capture's +Z, which is up here
        self.place([poses.Image(1, "a.jpg", 1, quaternion(np.eye(3)), np.array([0.0, 0, -1]), [], [])])
        self.assertIn("own roll is kept", self.run_tool("pairs", "--ids", "a"))
        (pair,) = self.pairs()["pairs"]
        np.testing.assert_allclose(turn_of(pair["render"]["quat"])[:, 2], [0, -1, 0], atol=1e-6)
        np.testing.assert_allclose(pair["cutToPhoto"], [0, 0, 0, 1], atol=1e-6)

    def test_close_and_uncovered_photos_are_passed_over(self):
        plain = poses.Camera(1, "PINHOLE", 400, 300, (400.0, 400.0, 200.0, 150.0))  # 53 degrees wide
        self.place([self.shot("a.jpg", 1)])
        for name in ("a.jpg", "b.jpg"):
            self.take([name], (400, 300))
        near, clear_ = self.shot("a.jpg", 1), self.shot("b.jpg", 2)
        near = near._replace(t=-poses.matrix(near.quat) @ self.far[0])
        write_bin(self.model, [plain], [near, clear_])
        self.assertIn("covers its view", self.run_tool("pairs", "--unchecked", code=1))
        self.assertIn("only 1 photos", self.run_tool("pairs", "--unchecked", "--hfov", 45))
        self.assertEqual([p["id"] for p in self.pairs()["pairs"]], ["b"])
        out = self.run_tool("pairs", "--unchecked", "--ids", "a,b")
        self.assertIn("WARNING: very close to the scan", out)
        self.assertIn("WARNING: the photo does not cover the view", out)
        self.assertIn("no photo has the id", self.run_tool("pairs", "--unchecked", "--ids", "zzz", code=2))

    def test_ids(self):
        names = ["cam0/1.jpg", "cam0-1.jpg", "cam0-1-2.jpg", "CAM0/1.jpg", "\u99c5/\u99c5.jpg", "a b&c.jpg"]
        import capture  # test_capture_align put core/tools on the path
        ids = capture.make_ids(names)
        self.assertEqual(ids, capture.make_ids(reversed(names)))
        self.assertEqual(len({i.casefold() for i in ids.values()}), len(names))
        for made in ids.values():
            self.assertRegex(made, r"\A[A-Za-z0-9_-]+\Z")
        self.assertEqual(ids["a b&c.jpg"], "a-b-c")


class InputTests(Shots):
    """What cannot be read stops with one sentence and writes nothing."""

    def refuses(self, part, *args):
        out = self.run_tool(*(args or ("add", self.model, "--photos", self.photos)), code=2)
        self.assertIn(part, out)
        self.assertEqual(len(out.strip().splitlines()), 1, out)

    def test_inputs(self):
        self.scan(self.far)
        self.refuses("no capture yet", "check")
        self.refuses("no capture yet", "pairs")
        self.refuses("does not exist")
        write_txt(self.model, [CAMERA], [self.shot()])
        self.refuses("photo folder does not exist")
        self.photos.mkdir()
        self.refuses("none of the 1 posed photos")
        self.take(["a.jpg"], (96, 80))
        self.refuses("another shape than their lens: a.jpg")
        self.take(["a.jpg"])
        write_bin(self.model.with_name("bad"), [CAMERA], [self.shot("../photos \u00e4/a.jpg")])
        self.refuses("not a plain path", "add", self.model.with_name("bad"), "--photos", self.photos)
        self.scene(places=[{"name": "two"}], portals=[])
        self.refuses("several places")
        self.scene(scale=0)
        self.refuses("scale")
        for rot in (None, [0, 0], [0, 0, "1"], [0, 0, True], [0, 0, math.nan], [0, 0, 10 ** 400], 5, {"x": 0}):
            self.scene(rot=rot)
            self.refuses('"rot"')
        self.scene(floor=10 ** 400)
        self.refuses("floor")
        self.scene(room={"C": [0], "A": [1, 0], "N": [0, 1]})
        self.refuses('"room"')
        self.scene(ply=str(self.folder / "gone.ply"))
        self.refuses("cannot be read")
        self.scene()
        for contents in (self.ply.read_bytes()[:-1], b"ply\n"):
            self.ply.write_bytes(contents)
            self.assertIn("not a splat PLY", self.run_tool("add", self.model, "--photos", self.photos, code=2))
        self.assertFalse((self.project / "capture").exists())

    def test_a_broken_record(self):
        self.place([self.shot()])
        path = self.project / "capture/capture.json"
        good = json.loads(path.read_bytes())
        for text in ("{", "[]", "{}", json.dumps({**good, "version": 2}), json.dumps({**good, "poses": 5}),
                     json.dumps({**good, "poseToPly": {**good["poseToPly"], "scale": -1}}),
                     json.dumps({**good, "poseToPly": {**good["poseToPly"], "quat": [0, 0, 0, 0]}}), "[" * 100000):
            path.write_text(text)
            for command in ("check", "pairs"):
                with self.subTest(text=text[:40], command=command):
                    self.refuses("capture/capture.json", command)
            self.assertEqual(path.read_text(), text)

    def test_a_rotation_tag_and_a_damaged_photo(self):
        images = [self.shot(n, k) for k, n in enumerate(("a.jpg", "b.jpg", "c.jpg"), 1)]
        self.scan(self.far)
        write_txt(self.model, [CAMERA], images)
        self.take(["a.jpg", "b.jpg"])
        tag = Picture.Exif()
        tag[274] = 6
        Picture.new("RGB", (96, 96)).save(self.photos / "b.jpg", exif=tag)
        (self.photos / "c.jpg").write_bytes(b"not a picture")
        out = self.run_tool("add", self.model, "--photos", self.photos, code=1)
        self.assertIn("1 photos cannot be read: c.jpg", out)
        self.assertIn("1 photos carry a rotation tag, which is not applied: b.jpg", out)
        self.assertIn("no sparse points", out)
        self.assertEqual(self.record()["check"]["state"], "unchecked")


if __name__ == "__main__":
    unittest.main()

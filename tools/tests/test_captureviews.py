"""Capture comparison in synthetic projects. No photograph, renderer or network dependency."""
import contextlib
import faulthandler
import importlib.util
import io
import json
import math
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

from test_capture import ROOT, Shots, state_of
from test_capture_align import poses
from test_placesheet import PROPS
import captureviews as views

IDENTITY = [0, 0, 0, 1]
LENS = {"hFov": 90, "width": 160, "height": 120}


def chart(seed, size=(400, 300)):
    im = Image.new("RGB", size, "#28384e")
    rng = np.random.default_rng(seed)
    draw = ImageDraw.Draw(im)
    for j in range(20):
        x, y = rng.integers((0, 0), (size[0] - 50, size[1] - 50))
        draw.rectangle((x, y, x + 27, y + 40), fill=("#edbe63", "#72c0ba", "#e9eeed")[j % 3])
    return im


class CutTests(unittest.TestCase):
    def test_planar_checkerboard_has_straight_edges_to_one_pixel_for_every_model(self):
        # Make the photo independently. Invert a radial distortion by Newton steps, then map the
        # known bearing back to the chart. No call to the forward projection in this reference.
        y, x = (np.indices((400, 400), dtype=float) + 0.5 - 200) / 175
        distorted = np.hypot(x, y)
        for name, n in poses.COUNT.items():
            with self.subTest(model=name):
                focal = [175] if name.startswith("SIMPLE") or name.startswith("RADIAL") else [175, 175]
                params = [*focal, 200, 200]
                r = distorted.copy()
                if n > len(params):
                    params.append(0.012)
                    for _ in range(5):
                        r -= (r + 0.012*r**3 - distorted) / (1 + 0.036*r**2)
                if name.endswith("_FISHEYE"):
                    r = np.tan(np.minimum(r, 1.51))
                u, v = x*r/distorted, y*r/distorted
                pattern = (np.floor(u*4) + np.floor(v*4)) % 2
                camera = poses.Camera(1, name, 400, 400, tuple(params + [0]*(n-len(params))))
                out, valid = views.cut(Image.fromarray((255*pattern).astype("uint8")), camera, IDENTITY, LENS)
                self.assertTrue(valid.all())
                rows, cols = np.indices((120, 160))
                expected = ((cols-80)//20 + (rows-60)//20) % 2
                away = (cols % 20 > 0) & (cols % 20 < 19) & (rows % 20 > 0) & (rows % 20 < 19)
                np.testing.assert_array_equal((np.asarray(out)[:, :, 0] >= 128)[away], expected[away])

    def test_stored_pixels_scale_roll_and_cut_centre(self):
        camera = poses.Camera(1, "PINHOLE", 240, 320, (160, 160, 120, 160))
        photo = chart(1).resize((160, 120))
        turned = photo.transpose(Image.Transpose.ROTATE_270)
        out, valid = views.cut(turned, camera, [0, 0, math.sqrt(0.5), math.sqrt(0.5)], LENS)
        self.assertTrue(valid.all())
        np.testing.assert_array_equal(out, photo)

    def test_outside_and_masked_pixels_are_neutral(self):
        camera = poses.Camera(1, "SIMPLE_PINHOLE", 120, 120, (80, 60, 60))
        keep = np.ones((120, 120), bool)
        keep[30:90, 20:100] = False
        im = Image.new("RGB", (120, 120), "white")
        out, valid = views.cut(im, camera, IDENTITY, LENS, keep)
        self.assertTrue(valid[10, 60])
        self.assertFalse(valid[10, 10])
        self.assertFalse(valid[60, 80])
        np.testing.assert_array_equal(np.asarray(out)[~valid], views.GREY)

    def test_mask_requires_binary_pixels_and_explicit_keep_color(self):
        with tempfile.TemporaryDirectory() as folder:
            row = {"photo": "one.jpg", "photoSize": [2, 2]}
            path = Path(folder) / "one.png"
            with self.assertRaises(views.CaptureError):
                views.sheet("views-test", folder, None)
            with self.assertRaises(views.CaptureError):
                views.mask_paths(folder, [row])
            Image.new("L", (2, 2), 127).save(path)
            (resolved,) = views.mask_paths(folder, [row])
            with self.assertRaises(views.CaptureError):
                views.keep_mask(resolved, row, "black")
            Image.new("L", (2, 2), 0).save(path)
            self.assertTrue(views.keep_mask(resolved, row, "black").all())
            self.assertFalse(views.keep_mask(resolved, row, "white").any())

    def test_transparent_photo_content_is_never_visible(self):
        camera = poses.Camera(1, "SIMPLE_PINHOLE", 160, 120, (80, 80, 60))
        photo = Image.new("RGBA", (160, 120), (255, 8, 8, 0))
        out, valid = views.cut(photo, camera, IDENTITY, LENS)
        self.assertFalse(valid.any())
        np.testing.assert_array_equal(out, views.GREY)

    def test_downsampling_averages_fine_details(self):
        array = np.tile(np.array([0, 255, 0, 255], np.uint8), (480, 160))
        camera = poses.Camera(1, "SIMPLE_PINHOLE", 640, 480, (320, 320, 240))
        out, valid = views.cut(Image.fromarray(array), camera, IDENTITY, LENS)
        self.assertTrue(valid.all())
        np.testing.assert_allclose(out, 127.5, atol=0.5)


def reference_pose(i):
    return {"id": str(i), "render": {"pos": [i, 0, -i], "quat": IDENTITY}}


class EdgeTests(unittest.TestCase):
    @staticmethod
    def score(amount=8, shift=0, shuffle=0, flat=False, same=False):
        images = [Image.new("RGB", (400, 300), "grey") if flat else chart(0 if same else i) for i in range(amount)]
        valid = np.ones((300, 400), bool)
        photos = [views.detail(im, valid) for im in images]
        scans = [views.detail(Image.fromarray(np.roll(np.asarray(im)//2, shift, axis=1)), valid)
                 for im in images[shuffle:]+images[:shuffle]]
        rows = [reference_pose(i) for i in range(amount)]
        return views.compare(rows, photos, scans), rows

    def test_correct_brightness_changed_and_shift_boundary(self):
        # The score grid is 400 px wide. Four pixels is still within one percent.
        report, rows = self.score(shift=4)
        self.assertEqual((report["wins"], report["status"]), (8, "within limits"))
        self.assertAlmostEqual(report["medianShift"], 0.01)
        for row in rows:
            self.assertEqual(len({c["id"] for c in row["controls"].values()} | {row["id"]}), 4)
        self.assertEqual(self.score(shift=5)[0]["status"], "failed")

    def test_shuffled_and_tied_controls_do_not_pass(self):
        for result in (self.score(shuffle=1), self.score(same=True)):
            self.assertEqual(result[0]["status"], "failed")

    def test_empty_and_short_cannot_pass(self):
        for result in (self.score(flat=True), self.score(3), self.score(7)):
            self.assertEqual(result[0]["status"], "incomplete")

    def test_softest_tenth_is_reported_but_excluded(self):
        report, rows = self.score(amount=10)
        self.assertEqual(report["of"], 9)
        self.assertEqual(sum(r["result"] == "softest tenth" for r in rows), 1)


def example_track(scene):
    return {"format": "splat-walkthrough-track", "version": 1, "scene": scene, "fps": 30, "frameCount": 90,
            "frames": [{"frame": i} for i in range(90)], "qTab": {"count": 16}, "fx": {"items": [{"kind": "snow"}]},
            "camera": {"supersample": 1.3, "k1": 0.035, "exposure": 0.1, "hFov": 65},
            "film": {"places": [{"files": ["scene.ply", "sky.ply", "snow.ply"], "added": ["snow.ply"]}], "portals": []},
            "background": {"sky": {}}, "shape": "9:16", "size": [1080, 1920]}


class TrackTests(unittest.TestCase):
    def test_plain_removes_additions_and_film_keeps_them_at_one_clock(self):
        scene = {"floor": 0, "flipX": False, "scale": 1, "rot": [0, 0, 0]}
        base = example_track(scene)
        rows = [reference_pose(i) for i in range(4)]
        pairs = {"scene": scene, "pairs": rows, "lens": LENS}
        plain = views.make_track(base, pairs, None)
        film = views.make_track(base, pairs, 1.2)
        self.assertEqual(base, example_track(scene))
        self.assertEqual(plain["film"]["places"][0]["files"], ["scene.ply", "sky.ply"])
        self.assertNotIn("background", plain)
        self.assertNotIn("fx", plain)
        for key in ("fx", "film", "background"):
            self.assertEqual(film[key], base[key])
        for track, frame in ((plain, 0), (film, 36)):
            self.assertEqual(track["camera"]["supersample"], 1.3)
            self.assertEqual(track["camera"]["hFov"], 90)
            self.assertEqual(track["camera"]["k1"], 0)
            self.assertEqual(track["frameCount"], 4)
            for shot, row in zip(track["frames"], rows, strict=True):
                for k in ("pos", "quat"):
                    self.assertEqual(shot[k], row["render"][k])
                self.assertEqual((shot["t"], shot["frame"]), (frame / 30, frame))
                self.assertEqual((shot["qTab"], shot["pupilMm"]), (IDENTITY * 16, 0))
        for t in (-1, 3, float("nan")):
            with self.assertRaises(views.CaptureError):
                views.make_track(base, pairs, t)

    def test_numbers_must_be_consecutive(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            files = ["1.png", "f1.png", "f4.png", "f2.png", "extra.png"]
            for i, j in ((0, 1), (0, 2), (2, 4), (0, 3)):
                a, b = folder / files[i], folder / files[j]
                a.touch()
                b.touch()
                if j == 3:
                    self.assertEqual(views.frames(folder, 2), [a.resolve(), b.resolve()])
                else:
                    with self.assertRaises(views.CaptureError):
                        views.frames(folder, 2)
                a.unlink()
                b.unlink()

    def test_render_folder_accepts_batch_alias_but_rejects_escape(self):
        faulthandler.dump_traceback_later(15, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        batch, outside = root / "batch", root / "outside"
        folder = batch / "plain"
        folder.mkdir(parents=True)
        frame = folder / "1.png"
        frame.touch()
        self.assertEqual(views.frames(folder / ".." / "plain", 1), [frame.resolve()])

        outside.mkdir()
        (outside / "1.png").touch()
        link = batch / "film"
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(outside), str(link))
        else:
            link.symlink_to(outside, target_is_directory=True)
        for path in (outside, link):
            with self.subTest(path=path), self.assertRaisesRegex(views.CaptureError, "inside this batch"):
                views.frames(path, 1, batch=batch)


class ProjectTests(Shots):
    """Use capture.py's tiny posed fixture. Its alignment is synthetic. No verdict is written back."""

    def setUp(self):
        super().setUp()
        camera = poses.Camera(1, "PINHOLE", 400, 400, (200, 200, 200, 200))
        self.place([self.shot("a.png")], camera=camera)
        self.capture = self.project / "tools/out/capture"
        self.tag = Image.Exif()
        self.tag[274] = 6
        self.photo = chart(4, (400, 400))
        self.photo.save(self.photos / "a.png", exif=self.tag)
        self.run_tool("pairs", "--ids", "a", "--hfov", 90)
        self.source = self.capture / "pairs.json"
        self.manifest = self.pairs()
        for name in ("captureviews", "gfxstills", "render_process", "ff"):
            shutil.copyfile(ROOT / f"core/tools/{name}.py", self.project / f"tools/{name}.py")
        (self.project / "tools/hf_render.py").touch()

    def run_views(self, *args, code=0):
        def fake_export(command, root, _log):
            self.assertEqual(command[:3], ["node", "scripts/export-track.mts", "--out"])
            self.assertEqual(root, self.project)
            Path(command[-1]).write_text(json.dumps(example_track(self.manifest["scene"])))

        out = io.StringIO()
        others = {k: v for k, v in sys.modules.items() if k not in ("scene", "capture", "gfxstills", "ff")}
        with (patch.dict(sys.modules, others, clear=True), patch.object(sys, "path", list(sys.path)),
              patch.object(sys, "argv", ["captureviews.py", *args]),
              patch.dict(os.environ, SPLAT_CACHE=str(self.folder / "cache")),
              contextlib.redirect_stdout(out), contextlib.redirect_stderr(out)):
            spec = importlib.util.spec_from_file_location("project_views", self.project / "tools/captureviews.py")
            tool = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(tool)
            with patch("gfxstills.run", side_effect=fake_export):
                done = tool.main(args)
        self.assertEqual(done, code, out.getvalue())
        return out.getvalue()

    def test_full_size_sheet_unchanged_inputs_and_shared_masks(self):
        protected = (self.photos, self.model, self.project / "public", self.project / "capture", self.project / "src")
        before = list(map(state_of, protected))
        output = self.run_views("tracks", "--time", "1.2")
        self.assertIn("--width 1600 --height 1200 --mode meter", output)
        self.assertIn("noGfx=true", output)
        (batch,) = self.capture.glob("views-*")
        scan = self.photo.crop((0, 50, 400, 350)).resize((1600, 1200), Image.Resampling.BILINEAR)
        for key in ("plain", "film"):
            (batch / key).mkdir()
            scan.save(batch / key / "f004.png")
        mask = Image.new("L", (400, 400), 255)
        ImageDraw.Draw(mask).rectangle((100, 100, 300, 300), fill=0)
        masks = self.folder / "masks"
        masks.mkdir()
        mask.save(masks / "a.png")
        args = ["sheet", batch.name, "--masks", str(masks), "--keep", "white"]
        self.assertIn("UNCHECKED", self.run_views(*args, code=1))
        sheets = batch / "sheets"
        report = json.loads((sheets / "sheet.json").read_bytes())
        self.assertIs(report["checked"], False)
        self.assertEqual(report["picture"]["status"], "incomplete")
        self.assertEqual(report["time"], 1.2)
        row = report["rows"][0]
        self.assertIs(row["postApproved"], False)
        self.assertEqual(set(row["files"]), {"photo", "plain", "film", "check"})
        for file in row["files"].values():
            with Image.open(sheets / file) as im:
                self.assertEqual(im.getpixel((800, 600)), (128, 128, 128))
                self.assertEqual(im.size, (1600, 1200))
                self.assertFalse(im.getexif())
        with Image.open(sheets / row["files"]["photo"]) as photo:
            # A rotation tag was present. The cut must still use stored pixels.
            np.testing.assert_allclose(np.array(photo)[80:190, 20:1580].astype(float),
                                       np.array(scan)[80:190, 20:1580], atol=1)
        with Image.open(sheets / "sheet.jpg") as page:
            self.assertEqual(page.width, 1600)
        old = state_of(sheets)
        self.run_views(*args, code=2)
        self.assertEqual(state_of(sheets), old)
        self.assertEqual(list(map(state_of, protected)), before)

    def test_malformed_and_stale_pairs_refused_before_export(self):
        pair = self.manifest["pairs"][0]
        for change in ({"scene": {}}, {"ply": {}}, {"poseToPly": {}}, {"poses": {}}, {"alignment": "unchecked"},
                       {"pairs": [pair, pair]}, {"pairs": [{**pair, "photo": "../other.png"}]},
                       {"pairs": [{**pair, "render": {}}]}, {"pairs": [{**pair, "postApproved": True}]}):
            self.source.write_text(json.dumps({**self.manifest, **change}))
            self.run_views("tracks", code=2)
        self.source.write_text(json.dumps(self.manifest))
        self.scene(floor=1.0)
        self.run_views("tracks", code=2)
        self.scene()
        poses_file = self.model / "cameras.bin"
        original = poses_file.read_bytes()
        poses_file.write_bytes(original[:-8] + bytes(8))
        self.run_views("tracks", code=2)
        poses_file.write_bytes(original)
        with self.ply.open("ab") as scan:
            scan.write(b"changed")
        self.run_views("tracks", code=2)
        self.assertEqual(list(self.capture.glob("views-*")), [])

    def test_changed_photo_track_or_bad_render_refused_and_no_sheet(self):
        self.run_views("tracks")
        (batch,) = self.capture.glob("views-*")
        (batch / "plain").mkdir()
        self.photo.save(batch / "plain/f1.png")
        self.assertIn("1600 x 1200", self.run_views("sheet", batch.name, code=2))
        path = self.photos / "a.png"
        data = path.read_bytes()
        chart(6, (400, 400)).save(path, exif=self.tag)
        self.assertIn("changed", self.run_views("sheet", batch.name, code=2))
        path.write_bytes(data)
        (batch / "plain.json").write_text("{}")
        self.assertIn("tracks changed", self.run_views("sheet", batch.name, code=2))
        self.run_views("sheet", "../views-x", code=2)
        self.assertFalse((batch / "sheets").exists())

    def test_shared_mask_path_refused_before_staging_sheets(self):
        self.place([self.shot("cam/a.jpg", 1), self.shot("cam/a.png", 2)])
        self.run_tool("pairs", "--ids", "cam-a,cam-a-2")
        self.run_views("tracks")
        (batch,) = self.capture.glob("views-*")
        (batch / "plain").mkdir()
        for index in range(2):
            Image.new("RGB", (1600, 1200)).save(batch / f"plain/{index}.png")
        masks = self.folder / "masks"
        (masks / "cam").mkdir(parents=True)
        Image.new("L", (96, 96), 255).save(masks / "cam/a.png")
        with patch("tempfile.TemporaryDirectory", side_effect=AssertionError("started staging private sheets")):
            out = self.run_views("sheet", batch.name, "--masks", str(masks), "--keep", "white", code=2)
        self.assertIn("same mask", out)
        self.assertFalse((batch / "sheets").exists())

    def test_different_public_scan_with_identical_size_and_end_blocks_fails(self):
        # A second file can be stale even if the aligned file has not changed.
        self.far = np.tile(self.far, (112, 1))
        self.place([self.shot("a.png")])
        self.run_tool("pairs", "--ids", "a")
        size = self.ply.stat().st_size
        self.assertGreater(size, 8 * 1024 * 1024)
        linked = self.folder / "linked.ply"
        linked.hardlink_to(self.ply)
        self.scene(ply=linked.as_posix())
        self.run_views("tracks")
        linked.unlink()
        separate = self.folder / "separate.ply"
        shutil.copyfile(self.ply, separate)
        self.scene(ply=separate.as_posix())
        self.run_views("tracks")
        with self.ply.open("r+b") as scan:
            scan.seek(size // 2)
            byte = scan.read(1)
            scan.seek(size // 2)
            scan.write(bytes([byte[0] ^ 1]))
        self.assertEqual(self.ply.stat().st_size, size)
        self.assertIn("public/scene.ply differs", self.run_views("tracks", code=2))
        self.assertEqual(len(list(self.capture.glob("views-*"))), 2)

    def test_hard_link_middle_edit_invalidates_tracks_sheets_and_cached_distances(self):
        self.far = np.tile(self.far, (112, 1))
        self.place([self.shot("a.png")])
        linked = self.folder / "linked.ply"
        linked.hardlink_to(self.ply)
        self.scene(ply=linked.as_posix())
        self.run_tool("pairs", "--ids", "a")
        self.assertGreater(self.pairs()["pairs"][0]["nearest"], 2)
        self.run_views("tracks")
        (batch,) = self.capture.glob("views-*")
        before = linked.stat()
        offset = before.st_size - (len(self.far) // 2) * 4 * len(PROPS)
        self.assertGreater(min(offset, before.st_size - offset - 12), 4 * 1024 * 1024)
        with self.ply.open("r+b") as scan:
            scan.seek(offset)
            scan.write(np.array([1, 2, 1.5], "<f4").tobytes())  # onto the photo's camera centre
        os.utime(linked, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(linked.stat().st_size, before.st_size)
        old = state_of(self.capture)
        for args in (("tracks",), ("sheet", batch.name)):
            self.assertIn("run capture.py check and pairs", self.run_views(*args, code=2))
        self.assertEqual(state_of(self.capture), old)
        self.assertIn("the scan changed", self.run_tool("pairs", code=1))
        self.assertEqual(self.pairs()["alignment"], "unchecked")
        self.run_tool("pairs", "--ids", "a", "--unchecked")
        self.assertEqual(self.pairs()["pairs"][0]["nearest"], 0)
        self.assertEqual(self.pairs()["alignment"], "unchecked")


if __name__ == "__main__":
    unittest.main()

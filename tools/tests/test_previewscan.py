"""core/tools/previewscan.py: the reduced copy looks like its scan, says what it is, and never touches the source."""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from bounded import Bounded

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "core/tools"), str(ROOT / "tools")]
import deps  # noqa: E402
import previewscan as ps  # noqa: E402
import scanin  # noqa: E402

BASE = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()


def logit(a):
    return np.log(a / (1 - a))


def splats(n, sh=0, seed=1, size=0.02, spread=1.0):
    """A random cloud with every standard column, as a dict of columns."""
    rng = np.random.default_rng(seed)
    c = {p: rng.uniform(-spread, spread, n) for p in "xyz"}
    c |= {f"f_dc_{k}": rng.normal(size=n) for k in range(3)}
    c |= {f"f_rest_{k}": rng.normal(size=n) for k in range(3 * ((sh + 1) ** 2 - 1))}
    c["opacity"] = logit(rng.uniform(0.05, 0.95, n))
    c |= {f"scale_{k}": np.log(size * rng.uniform(0.3, 1, n)) for k in range(3)}
    c |= {f"rot_{k}": rng.normal(size=n) for k in range(4)}
    return c


def write_ply(path, columns, names=None):
    names = names or list(columns)
    rows = np.stack([np.asarray(columns[n], "<f4") for n in names], 1)
    head = f"ply\nformat binary_little_endian 1.0\nelement vertex {len(rows)}\n"
    head += "".join(f"property float {n}\n" for n in names) + "end_header\n"
    path.write_bytes(head.encode() + rows.tobytes())


def read_ply(path):
    rows = ps.Rows(path)
    (_, data), = rows.blocks(list(rows.column), max(rows.count, 1))
    return {name: data[:, i].astype(np.float64) for name, i in rows.column.items()}


def covariance(c, i=slice(None)):
    turn = ps.rotations(np.stack([c[f"rot_{k}"][i] for k in range(4)], 1))
    a = turn * np.exp(np.stack([c[f"scale_{k}"][i] for k in range(3)], 1))[:, None, :]
    return a @ a.transpose(0, 2, 1)


def weights(c):
    s = np.sort(np.exp(np.stack([c[f"scale_{k}"] for k in range(3)], 1)), axis=1)
    return ps.alpha_of(c["opacity"]) * s[:, 1] * s[:, 2]


class Case(Bounded):
    def setUp(self):
        super().setUp()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "film"
        (self.root / "public").mkdir(parents=True)
        (self.root / "src").mkdir()
        self.scene({})
        self.scan = self.root / "public/scene.ply"
        self.folder = self.root / "review/out/preview-scans"
        self.copy = self.folder / "scene.ply"

    def scene(self, data):
        (self.root / "src/scene.json").write_text(json.dumps(data), encoding="utf-8")

    def run_tool(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ps.main([str(a) for a in args], self.root)
        return code, out.getvalue(), err.getvalue()

    def reduce(self, columns, target, sh=0, **kw):
        source, result = self.root / "in.ply", self.root / "out.ply"
        write_ply(source, columns)
        with result.open("wb") as f:
            facts = ps.reduce_scan(ps.Rows(source), target, sh, f, say=lambda _: None, **kw)
        return facts, read_ply(result)


class Merge(Case):
    def test_two_equal_splats_become_their_mean_and_joint_shape(self):
        c = {n: np.zeros(2) for n in BASE}
        c["x"] = np.array([0.99, 1.01])
        c["f_dc_0"] = np.array([0.2, 0.6])
        c["opacity"][:] = logit(0.1)
        c["rot_0"][:] = 1
        for k, s in enumerate((0.05, 0.05, 0.001)):
            c[f"scale_{k}"][:] = np.log(s)
        facts, got = self.reduce(c, 1)
        self.assertEqual((facts["splats"], facts["merged"], facts["raised"]), (1, 1, 0))
        np.testing.assert_allclose([got[p][0] for p in "xyz"], [1, 0, 0], atol=1e-6)
        self.assertAlmostEqual(got["f_dc_0"][0], 0.4, places=5)
        np.testing.assert_allclose(covariance(got)[0], np.diag([0.05 ** 2 + 0.01 ** 2, 0.05 ** 2, 1e-6]), atol=1e-8)
        np.testing.assert_allclose(weights(got), weights(c).sum(), rtol=1e-4)

    def test_weight_decides_between_unequal_splats(self):
        c = {n: np.zeros(2) for n in BASE}
        c["x"], c["f_dc_1"] = np.array([0, 0.01]), np.array([1.0, 0.0])
        c["opacity"], c["rot_0"] = logit(np.array([0.3, 0.1])), np.ones(2)
        for k in range(3):
            c[f"scale_{k}"][:] = np.log(0.02)
        _, got = self.reduce(c, 1)
        self.assertAlmostEqual(got["f_dc_1"][0], 0.75, places=5)
        self.assertAlmostEqual(got["x"][0], 0.0025, places=6)

    def flat_patch(self, turn):
        rng = np.random.default_rng(3)
        n = 100
        at = np.c_[rng.uniform(-0.1, 0.1, (n, 2)), np.zeros(n)] @ turn.T
        q = ps.quaternions(turn[None])[0]
        c = {p: at[:, k] for k, p in enumerate("xyz")}
        c |= {f"f_dc_{k}": np.full(n, 0.5) for k in range(3)} | {"opacity": np.full(n, logit(0.05))}
        c |= {f"scale_{k}": np.full(n, np.log(s)) for k, s in enumerate((0.02, 0.02, 0.0005))}
        return c | {f"rot_{k}": np.full(n, q[k]) for k in range(4)}

    def test_a_flat_patch_stays_flat_and_faces_the_same_way(self):
        turned = ps.rotations(np.array([[0.8, 0.3, -0.4, 0.2]]))[0]
        for turn in (np.eye(3), turned):
            _, got = self.reduce(self.flat_patch(turn), 1)
            values, axes = np.linalg.eigh(covariance(got)[0])
            self.assertAlmostEqual(np.sqrt(values[0]), 0.0005, places=5)
            self.assertGreater(np.sqrt(values[1]), 0.05)
            self.assertGreater(abs(axes[:, 0] @ turn[:, 2]), 0.9999)
            self.assertAlmostEqual(got["f_dc_0"][0], 0.5, places=5)

    def test_quaternions_undo_rotations_for_every_largest_component(self):
        rng = np.random.default_rng(4)
        q = np.r_[np.eye(4), rng.normal(size=(200, 4))]
        m = ps.rotations(q)
        np.testing.assert_allclose(np.linalg.det(m), 1, atol=1e-12)
        np.testing.assert_allclose(ps.rotations(ps.quaternions(m)), m, atol=1e-10)

    def test_opacity_over_one_widens_the_splat_and_keeps_its_area_and_thinness(self):
        for a in (0.5, 1, 1.2, 1.5625, 4):
            before = np.array([[0.001, 0.02, 0.03]])
            opacity, scales = ps.solid_core(np.array([a]), before)
            self.assertEqual(scales[0, 0], 0.001)
            self.assertEqual(opacity[0], min(a, 1))
            # the area of min(1, a exp(-r^2 / 2)) over that of exp(-r^2 / 2)
            solid = a if a <= 1 else 1 + np.log(min(a, 1.5625))
            np.testing.assert_allclose(opacity[0] * scales[0, 1] * scales[0, 2], solid * 0.02 * 0.03)
        self.assertLessEqual(scales[0, 1] / 0.02, 1.21)

    def test_solid_and_clear_splats_leave_no_infinity(self):
        c = splats(400, size=0.2)
        c["opacity"][:200], c["opacity"][200:300] = np.inf, -np.inf
        c["scale_2"][::3] = -np.inf
        facts, got = self.reduce(c, 100)
        self.assertGreater(facts["raised"], 0)
        self.assertEqual(facts["splats"], len(got["x"]))
        for name, column in got.items():
            self.assertTrue(np.isfinite(column).all(), name)

    def test_large_and_lone_splats_come_through_in_file_order(self):
        c = splats(300, seed=5, size=0.001, spread=0.01)
        far = {"x": 50.0, "y": 0, "z": 0}
        for i, (at, size) in {7: (0, 40.0), 150: (1, 0.001), 290: (-1, 0.001)}.items():
            c["scale_1"][i] = np.log(size)
            for p, v in far.items():
                c[p][i] = v * at
        order = list(reversed(BASE)) + ["nx", "extra"]
        source, result = self.root / "in.ply", self.root / "out.ply"
        write_ply(source, c | {"nx": np.ones(300), "extra": np.ones(300)}, order)
        with result.open("wb") as f:
            facts = ps.reduce_scan(ps.Rows(source), 20, 0, f, say=lambda _: None)
        got = read_ply(result)
        self.assertEqual(sorted(got), sorted(BASE))
        self.assertGreaterEqual(facts["splats"] - facts["merged"], 3)
        rows = np.stack([got[n] for n in BASE], 1)[facts["merged"]:]
        want = np.stack([c[n].astype(np.float32) for n in BASE], 1)
        at = [int(np.flatnonzero((want == row).all(1))[0]) for row in rows]
        self.assertEqual(at, sorted(at))
        self.assertLessEqual({7, 150, 290}, set(at))

    def test_color_degrees_and_total_weight(self):
        for have in range(4):
            c = splats(2000, sh=have, size=0.004)
            c["opacity"][:] = logit(0.02)  # so that no merged splat needs more than 1
            for want in range(have + 1):
                facts, got = self.reduce(c, 500, sh=want)
                self.assertEqual(facts["raised"], 0)
                self.assertEqual(sum(n.startswith("f_rest") for n in got), 3 * ((want + 1) ** 2 - 1))
                np.testing.assert_allclose(weights(got).sum(), weights(c).sum(), rtol=1e-4)
                size, full = (want + 1) ** 2 - 1, (have + 1) ** 2 - 1
                for channel in range(3 if want else 0):  # weighted sums show that no coefficient changed place
                    a = (weights(got) * got[f"f_rest_{channel * size}"]).sum()
                    b = (weights(c) * c[f"f_rest_{channel * full}"]).sum()
                    self.assertAlmostEqual(a, b, delta=1e-4 * weights(c).sum())

    def test_count_is_close_to_the_target_and_block_size_does_not_matter(self):
        c = splats(30_000, sh=1, seed=8)
        for target in (1000, 9000):
            facts, whole = self.reduce(c, target, sh=1)
            self.assertLessEqual(facts["splats"], target)
            self.assertGreaterEqual(facts["splats"], 0.75 * target)
            _, parts = self.reduce(c, target, sh=1, block=777)
            for name in whole:
                np.testing.assert_allclose(parts[name], whole[name], rtol=1e-4, atol=1e-4, err_msg=name)

    def test_all_splats_in_one_spot(self):
        c = splats(500)
        for p in "xyz":
            c[p][:] = 3
        facts, got = self.reduce(c, 100)
        self.assertLessEqual(facts["splats"], 100)
        np.testing.assert_allclose(got["x"], 3)

    def test_stray_splats_far_away_do_not_coarsen_the_cells(self):
        c = splats(5000, seed=9)
        near = self.reduce(c, 1000)[0]["cell"]
        c["x"][:3] = 1e12, -1e12, 1e30
        facts, got = self.reduce(c, 1000)
        self.assertLess(facts["cell"], near * 1.1)
        self.assertEqual((np.abs(got["x"]) > 1e11).sum(), 3)

    def test_splats_that_are_not_numbers_are_left_out(self):
        c = splats(2000)
        c["y"][5], c["f_dc_1"][6], c["rot_2"][7], c["x"][8] = np.nan, np.nan, np.nan, np.inf
        facts, got = self.reduce(c, 1000)
        self.assertGreater(facts["splats"], 750)
        self.assertTrue(all(np.isfinite(v).all() for v in got.values()))
        c["x"][:] = np.nan
        with self.assertRaisesRegex(ps.PreviewError, "no splat with finite values"):
            self.reduce(c, 1000)


class Tool(Case):
    def setUp(self):
        super().setUp()
        write_ply(self.scan, splats(3000, sh=1))

    def record(self):
        return json.loads(self.copy.with_name("scene.ply.json").read_bytes())

    def leftovers(self):
        return [p.name for p in self.folder.iterdir() if p.name.startswith(".")] if self.folder.exists() else []

    def test_writes_a_copy_and_record_and_leaves_the_source_alone(self):
        other = self.root / "another-name.ply"
        os.link(self.scan, other)
        data, info = self.scan.read_bytes(), self.scan.stat()
        code, out, err = self.run_tool("--splats", 1000)
        self.assertEqual((code, err), (0, ""), out)
        after = self.scan.stat()
        self.assertEqual((after.st_size, after.st_mtime_ns, after.st_nlink), (info.st_size, info.st_mtime_ns, 2))
        self.assertEqual(self.scan.read_bytes(), data)
        record = self.record()
        self.assertEqual(set(record), set("format version purpose source splats sourceSplats sh cell merged raised limit "
                                          "bytes method".split()))
        self.assertEqual((record["purpose"], record["sourceSplats"], record["sh"]), ("preview only, never a film", 3000, 1))
        self.assertEqual(set(record["source"]), {"name", "size", "mtimeNs", "digest"})
        self.assertNotIn(self.root.parent.name, json.dumps(record))
        self.assertEqual(scanin.check_plain(self.copy, check_payload=True), record["splats"])
        # core/test/plyStream.test.mts reads a scan with this same header.
        rest = "".join(f"property float f_rest_{k}\n" for k in range(9))
        self.assertEqual(self.copy.read_bytes().split(b"end_header\n")[0].decode(),
                         "ply\nformat binary_little_endian 1.0\n"
                         "comment splat-walkthrough preview copy, not for final renders\n"
                         f"element vertex {record['splats']}\n" + "".join(f"property float {n}\n" for n in BASE[:6]) + rest
                         + "".join(f"property float {n}\n" for n in BASE[6:]))
        self.assertEqual(self.leftovers(), [])

    def test_the_survey_tools_can_read_it(self):
        self.run_tool("--splats", 1000)
        shutil.copytree(ROOT / "core/tools", self.root / "tools", ignore=shutil.ignore_patterns("[!s]*", "splat-*"))
        spec = importlib.util.spec_from_file_location("scene_of_test", self.root / "tools/scene.py")
        scene = importlib.util.module_from_spec(spec)
        with mock.patch.object(sys, "argv", ["scene"]):
            spec.loader.exec_module(scene)
        _, names, count = scene.read_ply_header(self.copy)
        self.assertEqual((len(names), count), (23, self.record()["splats"]))

    def test_a_current_copy_is_reused_and_a_stale_or_damaged_one_is_made_again(self):
        self.assertIn("no copy", self.run_tool("--check")[1])
        self.run_tool("--splats", 1000)
        note = self.copy.with_name("scene.ply.json")

        def built(*args):
            before = self.copy.stat().st_ino, self.copy.stat().st_mtime_ns
            code, out, err = self.run_tool("--splats", 1000, *args)
            self.assertEqual((code, err), (0, ""))
            return (self.copy.stat().st_ino, self.copy.stat().st_mtime_ns) != before
        self.assertFalse(built())
        self.assertIn("current", self.run_tool("--check")[1])
        self.assertTrue(built("--force"))
        self.assertTrue(built("--sh", 0))
        self.assertTrue(built())
        for text in ("", note.read_text().replace('"bytes": ', '"bytes": 1'),
                     note.read_text().replace('"splats": ', '"splats": "x", "y": ')):
            note.write_text(text, encoding="utf-8")
            self.assertIn("out of date", self.run_tool("--check")[1], text[:40])
            self.assertTrue(built())
        with self.copy.open("r+b") as f:
            f.truncate(self.copy.stat().st_size - 4)
        self.assertTrue(built())

        info = self.scan.stat()
        os.utime(self.scan, ns=(info.st_atime_ns, info.st_mtime_ns + 10 ** 9))
        self.assertIn("out of date", self.run_tool("--check")[1])
        self.assertTrue(built())
        info = self.scan.stat()
        write_ply(self.scan, splats(3000, sh=1, seed=2))
        os.utime(self.scan, ns=(info.st_atime_ns, info.st_mtime_ns))
        self.assertTrue(built(), "same size and time, other content")
        write_ply(self.scan, splats(3100, sh=1))
        self.assertTrue(built())

    def test_a_small_scan_gets_a_message_and_no_folder(self):
        code, out, err = self.run_tool("--splats", 2001)
        self.assertEqual((code, err), (0, ""))
        self.assertIn("too few", out)
        self.assertFalse((self.root / "review").exists())

    def test_added_files_are_left_out_of_the_copy_and_its_record(self):
        self.scene({"added": ["snow.ply"], "places": [{"file": "second.ply", "added": ["extra.ply"]}]})
        write_ply(self.root / "public/snow.ply", splats(3000))
        code, out, err = self.run_tool("--splats", 1000, "--place", "0")
        self.assertEqual((code, err), (0, ""), out)
        self.assertRegex(out, r"added files .*snow.ply.*not reduced.*left out of the copy's record")
        self.assertNotIn("extra.ply", out)
        self.assertFalse((self.folder / "snow.ply").exists())
        self.assertNotIn("snow.ply", json.dumps(self.record()))

    def test_every_place_and_only_the_big_sky(self):
        for name, n in (("big hall.ply", 2500), ("scene_sky.ply", 300), ("hall_sky.ply", 2000)):
            write_ply(self.root / "public" / name, splats(n))
        self.scene({"sky": "scene_sky.ply", "places": [{"name": "hall", "file": "big hall.ply", "sky": "hall_sky.ply"}]})
        self.assertEqual(self.run_tool("--splats", 1000)[0], 0)
        self.assertEqual({p.name for p in self.folder.glob("*.ply")}, {"scene.ply", "big hall.ply", "hall_sky.ply"})
        shutil.rmtree(self.folder)
        for place in ("hall", "1"):
            self.assertEqual(self.run_tool("--splats", 1000, "--place", place)[0], 0)
            self.assertEqual({p.name for p in self.folder.glob("*.ply")}, {"big hall.ply", "hall_sky.ply"})
        self.assertIn('no place "attic"', self.run_tool("--place", "attic")[2])

    def test_a_scan_name_cannot_leave_public(self):
        for name in ("../secret.ply", "a/b.ply", "C:\\x.ply", "..", 7):
            self.scene({"places": [{"name": "hall", "file": name}]})
            code, _, err = self.run_tool("--splats", 1000)
            self.assertEqual(code, 1)
            self.assertIn("not a file in public/", err)

    def test_a_foreign_file_with_the_same_name_is_not_replaced(self):
        self.folder.mkdir(parents=True)
        self.copy.write_bytes(self.scan.read_bytes())
        code, _, err = self.run_tool("--splats", 1000, "--force")
        self.assertEqual(code, 1)
        self.assertIn("not made by this tool", err)
        self.assertEqual(self.copy.read_bytes(), self.scan.read_bytes())

    def test_a_record_that_is_not_this_tools_is_not_replaced(self):
        self.run_tool("--splats", 1000)
        note = self.copy.with_name("scene.ply.json")
        for copied in (True, False):
            for text in ('{"my": "note"}', '{"format": "spz"}', "[1]", "null", "words", "[" * 100_000):
                note.write_text(text, encoding="utf-8")
                before = self.copy.read_bytes() if copied else None
                code, _, err = self.run_tool("--splats", 1000, "--force")
                self.assertEqual(code, 1, text[:40])
                self.assertIn("scene.ply.json was not made by this tool", err)
                self.assertEqual(note.read_text(encoding="utf-8"), text)
                self.assertEqual(self.copy.read_bytes() if self.copy.exists() else None, before)
            self.copy.unlink(missing_ok=True)

    def test_a_linked_folder_is_refused(self):
        elsewhere = self.root.parent / "elsewhere"
        for name in ("review", "review/out", "review/out/preview-scans"):
            for target in (elsewhere, self.root / "inside"):
                (target / "out/preview-scans").mkdir(parents=True)
                link = self.root / name
                link.parent.mkdir(parents=True, exist_ok=True)
                deps.make_link(target, link)
                code, _, err = self.run_tool("--splats", 1000)
                deps.remove_link(link)
                self.assertEqual(code, 1, name)
                self.assertIn("link", err)
                self.assertEqual([p for p in target.rglob("*") if p.is_file()], [], name)
                shutil.rmtree(target)

    def test_a_project_reached_through_a_link_works(self):
        link = self.root.parent / "link"
        deps.make_link(self.root, link)
        self.addCleanup(deps.remove_link, link)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ps.main(["--splats", "1000"], link), 0)
        self.assertTrue(self.copy.exists())

    def test_a_copy_is_never_a_source(self):
        self.run_tool("--splats", 1000)
        os.replace(self.copy, self.scan)
        shutil.rmtree(self.folder)
        for args in (("--splats", 100), ("--splats", 5000), ("--check",)):
            code, out, err = self.run_tool(*args)
            self.assertEqual((code, out), (1, ""), args)
            self.assertIn("reduced preview copy", err)
        self.assertFalse(self.folder.exists())

    def test_a_stop_between_the_two_files_leaves_no_trusted_copy(self):
        self.run_tool("--splats", 1000)
        real = os.replace

        def replace(source, target):
            if str(target).endswith(".json"):
                raise OSError(5, "stopped here")
            real(source, target)
        with mock.patch.object(ps.os, "replace", replace):
            self.assertEqual(self.run_tool("--splats", 1000, "--force")[0], 1)
        self.assertEqual([p.name for p in self.folder.iterdir()], ["scene.ply"], "the old record is gone too")
        self.assertIn("out of date", self.run_tool("--check")[1])

    def test_an_old_part_of_a_killed_run_is_removed(self):
        self.run_tool("--splats", 1000)
        old, new, held = (self.folder / f".preview.part-{c * 32}.ply" for c in "abc")
        note = old.with_name(old.name + ".json")
        other = self.folder / ".preview.part-mine.ply"
        for path in (old, new, held, note, other):
            path.write_bytes(b"x")
            if path != new:
                os.utime(path, (time.time() - 2 * 86400,) * 2)
        with held.open("rb"):
            self.run_tool("--check")
            self.assertTrue(old.exists(), "--check changes nothing")
            self.assertIn("current", self.run_tool("--splats", 1000)[1])
        self.assertEqual(sorted(p.name for p in self.folder.iterdir() if p.name.startswith(".")),
                         sorted(p.name for p in (new, held, other)))

    def test_full_disk_interrupt_and_a_changing_scan_leave_nothing_half_written(self):
        mine = self.folder / f".preview.part-{'0' * 32}.ply"
        self.folder.mkdir(parents=True)
        mine.write_bytes(b"another run's")
        with mock.patch.object(ps.scanin.shutil, "disk_usage", return_value=mock.Mock(free=10)):
            code, _, err = self.run_tool("--splats", 1000)
        self.assertEqual(code, 1)
        self.assertIn("Not enough disk space", err)
        real = ps.reduce_scan

        def failing(error):
            def reduce(*args, **kw):
                real(*args, **kw)
                raise error
            return mock.patch.object(ps, "reduce_scan", reduce)
        with failing(KeyboardInterrupt()):
            self.assertEqual(self.run_tool("--splats", 1000)[0], 130)
        with failing(OSError(28, "No space left on device")):
            self.assertIn("No space left", self.run_tool("--splats", 1000)[2])

        def changing(*args, **kw):
            os.utime(self.scan, ns=(1, 1))
            return real(*args, **kw)
        with mock.patch.object(ps, "reduce_scan", changing):
            self.assertIn("changed while it was read", self.run_tool("--splats", 1000)[2])
        self.assertEqual([p.name for p in self.folder.iterdir()], [mine.name])

    def test_a_cut_off_or_missing_scan_is_a_message(self):
        data = self.scan.read_bytes()
        self.scan.write_bytes(data[:-100])
        self.assertIn("cut off", self.run_tool("--splats", 1000)[2])
        self.scan.unlink()
        code, _, err = self.run_tool("--splats", 1000)
        self.assertEqual(code, 1)
        self.assertIn("scene.ply", err)


if __name__ == "__main__":
    unittest.main()

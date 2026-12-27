"""The Python tools' capture cache, including the contract with the skill's cleaner."""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

import numpy as np

from test_clean import ROOT, clean, deps, run
from test_placesheet import PROPS, write_ply
import new_scan


def project(folder, *captures):
    (folder / "tools").mkdir(parents=True)
    (folder / "src").mkdir()
    cfg = {"ply": str(captures[0]), "places": [{"ply": str(p)} for p in captures[1:]]}
    (folder / "src/scene.json").write_text(json.dumps(cfg), encoding="utf-8")
    script = folder / "tools/scene.py"
    shutil.copyfile(ROOT / "core/tools/scene.py", script)
    spec = importlib.util.spec_from_file_location("project_scene", script)
    scene = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(scene)
    return scene


def original_decode(ply):
    """The old raw() calculation for the fixed column order in test_placesheet.write_ply."""
    body = ply.read_bytes().split(b"end_header\n", 1)[1]
    d = np.frombuffer(body, np.float32).reshape(-1, len(PROPS))
    op = 1 / (1 + np.exp(-np.array(d[:, 6])))
    keep = op > 0.05
    arr = np.zeros(int(keep.sum()), dtype=[(c, 'f4') for c in ('x', 'y', 'z', 'op', 'r', 'g', 'b', 'smax')])
    for i, c in enumerate('xyz'):
        arr[c] = np.array(d[:, i])[keep]
    arr['op'] = op[keep]
    for i, c in enumerate('rgb'):
        arr[c] = np.clip(0.5 + 0.2820948 * np.array(d[:, 3 + i])[keep], 0, 1)
    arr['smax'] = np.exp(np.max(np.stack([np.array(d[:, 7 + i])[keep] for i in range(3)], 1), 1))
    return arr


class CaptureCacheTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.cache = self.folder / "cache"
        env = mock.patch.dict(os.environ, SPLAT_CACHE=str(self.cache))
        env.start()
        self.addCleanup(env.stop)
        self.ply = self.folder / "scan.ply"
        self.write_capture(1)
        self.first = self.folder / "first"
        self.scene = project(self.first, self.ply)

    def write_capture(self, x):
        write_ply(self.ply, [[1.2, 0.4, -0.1], [0.1, 0.2, 0.3], [0.7, 0.8, 0.9]], [0.99, 0.01, 0.06],
                  xyz=[[x, 2, 3], [4, 5, 6], [-4.25, 0, 2.5]], scales=[[-3, -4, -5], [0, 0, 0], [-1, -2, 0.5]])

    def read(self, scene, place=None, ply=None):
        arr = scene.raw(place)
        try:
            self.assertIsInstance(arr, np.memmap)
            self.assertFalse(arr.flags.writeable)
            expected = original_decode(ply or self.ply)
            self.assertEqual((arr.dtype, arr.shape), (expected.dtype, expected.shape))
            self.assertEqual(arr.tobytes(), expected.tobytes())
            return Path(arr.filename).parent
        finally:
            if isinstance(arr, np.memmap):
                arr._mmap.close()

    def test_object_tools_name_the_files_they_leave_out(self):
        self.scene.DEFS[0]["added"] = ["snow.ply"]
        with contextlib.redirect_stderr(io.StringIO()) as messages:
            self.read(self.scene)
            self.read(self.scene)
        self.assertEqual(messages.getvalue().count("leave out snow.ply"), 1)

    def test_equal_arrays_shared_across_projects_copies_and_places(self):
        copy = self.folder / "copy.ply"
        shutil.copyfile(self.ply, copy)
        other = self.folder / "other.ply"
        write_ply(other, [[0.2, 0.3, 0.4]], 0.9)
        second = project(self.folder / "second", other, copy)
        legacy = self.first / "tools/out/splats.npy"
        legacy.parent.mkdir()
        legacy.write_bytes(b"unverified")
        entry = self.read(self.scene)
        self.assertTrue(os.path.samefile(entry.parent, self.cache))
        self.assertEqual(legacy.read_bytes(), b"unverified")
        manifest = entry / "manifest.json"
        info = json.loads(manifest.read_bytes())
        self.assertEqual((info["size"], info["digest"]), new_scan.ply_fingerprint(copy))
        now = info["last_used_ns"] + 5000000
        with mock.patch.object(second, "_decode", side_effect=AssertionError("decoded twice")), \
                mock.patch.object(second.time, "time_ns", return_value=now):
            self.assertEqual(self.read(second, 1), entry)
        updated = json.loads(manifest.read_bytes())
        self.assertEqual(updated, dict(info, last_used_ns=now))
        self.assertEqual(list(self.cache.iterdir()), [entry])
        self.assertNotEqual(self.read(second, 0, other), entry)
        self.assertFalse((self.folder / "second/tools/out/splats_1.npy").exists())

    def test_same_size_replacement_with_same_time_and_schema_change(self):
        entry = self.read(self.scene)
        before = self.ply.stat()
        self.write_capture(9)
        os.utime(self.ply, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(before.st_size, self.ply.stat().st_size)
        second = self.read(self.scene)
        self.assertNotEqual(second, entry)
        self.scene.SCHEMA += 1
        self.assertNotEqual(self.read(self.scene), second)

    def test_sample_matches_new_scan_for_small_and_large_files(self):
        for size in (4, 5, 8, 9, 50):
            self.ply.write_bytes(bytes(range(size)))
            key = self.scene.capture_key(self.ply, chunk=4)
            self.assertEqual((key["size"], key["digest"]), new_scan.ply_fingerprint(self.ply, 4))

    def test_two_writers_publish_one_whole_entry(self):
        barrier = threading.Barrier(2)
        publish = self.scene._publish

        def together(*args):
            if args[0].parent == self.cache:
                barrier.wait(timeout=5)
            publish(*args)

        with mock.patch.object(self.scene, "_publish", together), ThreadPoolExecutor(2) as pool:
            entries = list(pool.map(self.read, [self.scene, self.scene]))
        self.assertEqual(entries[0], entries[1])
        self.assertEqual(list(self.cache.iterdir()), entries[:1])
        self.assertEqual(set(os.listdir(entries[0])), {"manifest.json", "splats.npy"})
        self.assertEqual(self.read(self.scene), entries[0])

    def test_reader_briefly_holds_manifest_on_windows(self):
        entry = self.read(self.scene)
        replace = os.replace
        attempts = []

        def busy(temp, target):
            attempts.append(target)
            if len(attempts) == 1:
                raise PermissionError("another reader has this file open")
            replace(temp, target)

        with mock.patch.object(os, "replace", busy):
            self.assertEqual(self.read(self.scene), entry)
        self.assertEqual(attempts, [entry / "manifest.json"] * 2)

    def test_corrupt_or_mismatched_entries_are_not_used(self):
        entry = self.read(self.scene)
        data = entry / "splats.npy"
        manifest = entry / "manifest.json"
        saved = manifest.read_bytes()
        with contextlib.redirect_stderr(io.StringIO()):
            manifest.write_bytes(b"{}")
            self.assertNotEqual(self.read(self.scene), entry)
            manifest.write_bytes(saved)
            data.write_bytes(b"truncated")
            self.assertNotEqual(self.read(self.scene), entry)
            np.save(data, np.zeros(2, dtype=np.float32))
            self.assertNotEqual(self.read(self.scene), entry)

    def test_full_cache_falls_back_once_and_local_reuse_is_keyed(self):
        save = np.save

        def full(path, *args, **kwargs):
            if self.cache in path.parents:
                raise OSError("disk full")
            save(path, *args, **kwargs)

        err = io.StringIO()
        with mock.patch.object(np, "save", full), contextlib.redirect_stderr(err):
            entry = self.read(self.scene)
        self.assertEqual(entry.parent, self.first / "tools/out")
        self.assertEqual(len(err.getvalue().splitlines()), 1)
        self.assertIn("disk full", err.getvalue())
        self.assertEqual(list(self.cache.iterdir()), [])
        self.cache.rmdir()
        self.cache.write_bytes(b"unavailable")
        with contextlib.redirect_stderr(io.StringIO()):
            with mock.patch.object(self.scene, "_decode", side_effect=AssertionError("decoded twice")):
                self.assertEqual(self.read(self.scene), entry)
            self.write_capture(7)
            self.assertNotEqual(self.read(self.scene), entry)
        rows, _ = clean.plan(self.first, ["caches"])
        self.assertEqual(len([r for r in rows if "manifest" in r]), 2)
        failures = []
        for row in rows:
            clean.apply_row(self.first, row, failures)
        self.assertEqual(failures, [])
        self.assertFalse(entry.exists())

    def test_both_locations_full_still_returns_read_only_data(self):
        with mock.patch.object(np, "save", side_effect=OSError("disk full")), \
                contextlib.redirect_stderr(io.StringIO()):
            arr = self.scene.raw()
        self.assertFalse(arr.flags.writeable)
        self.assertEqual(arr.tobytes(), original_decode(self.ply).tobytes())

    def test_shared_clean_uses_last_open_and_defaults_to_dry_run(self):
        old = self.read(self.scene)
        manifest = old / "manifest.json"
        info = json.loads(manifest.read_bytes())
        then = info["made_ns"] - 40 * clean.DAY_NS
        manifest.write_text(json.dumps(dict(info, made_ns=then, last_used_ns=then)), encoding="utf-8")
        self.write_capture(8)
        fresh = self.read(self.scene)
        args = ["--shared-caches", "--older-than", "30"]
        code, out, err = run(*args, "--json")
        self.assertEqual(code, 0, err)
        report = json.loads(out)
        self.assertIn("--shared-caches --older-than 30 --apply", report["command"])
        row, = report["projects"][0]["rows"]
        self.assertEqual(row["paths"], [old.name])
        self.assertTrue(old.is_dir())
        self.assertEqual(run(*args, "--apply")[0], 0)
        self.assertFalse(old.exists())
        self.assertTrue(fresh.is_dir())

    def test_shared_clean_skips_impostors_links_and_extra_files(self):
        entry = self.read(self.scene)
        manifest = entry / "manifest.json"
        info = json.loads(manifest.read_bytes())
        for value in [b"corrupt", b"{}", b"null", *[json.dumps(dict(info, **{k: v})).encode() for k, v in
                      (("made_by", "other"), ("schema", True), ("size", 123), ("digest", "f" * 64),
                       ("rows", -1), ("made_ns", "now"), ("last_used_ns", 0))]]:
            manifest.write_bytes(value)
            self.assertEqual(run("--shared-caches", "--apply")[0], 0)
            self.assertTrue((entry / "splats.npy").exists())
        manifest.unlink()
        self.assertEqual(run("--shared-caches", "--apply")[0], 0)
        self.assertTrue(entry.exists())
        manifest.write_text(json.dumps(info), encoding="utf-8")
        note = entry / "notes.txt"
        note.write_text("keep", encoding="utf-8")
        self.assertEqual(run("--shared-caches", "--apply")[0], 0)
        self.assertTrue(note.is_file())
        note.unlink()
        outside = self.folder / entry.name
        entry.rename(outside)
        self.assertIsNone(clean.splat_manifest(self.cache, outside))
        deps.make_link(outside, entry)
        self.assertEqual(run("--shared-caches", "--apply")[0], 0)
        self.assertTrue(deps.is_link(entry))
        self.assertTrue((outside / "splats.npy").is_file())
        alias = self.folder / "alias"
        deps.make_link(self.folder, alias)
        with mock.patch.dict(os.environ, SPLAT_CACHE=str(alias)):
            self.assertEqual(run("--shared-caches", "--apply")[0], 2)
        self.assertTrue(outside.exists())

    def test_shared_clean_rechecks_before_deleting(self):
        entry = self.read(self.scene)
        rows, _ = clean.plan(self.cache, ["shared-caches"])
        with mock.patch.object(self.scene.time, "time_ns", return_value=rows[0]["manifest"]["made_ns"] + 10**9):
            self.read(self.scene)
        failures = []
        clean.apply_row(self.cache, rows[0], failures)
        self.assertEqual(len(failures), 1)
        self.assertTrue(entry.exists())
        twin = self.folder / "twin"
        os.link(entry / "manifest.json", twin)
        self.assertEqual(run("--shared-caches", "--apply")[0], 0)
        self.assertTrue(entry.exists())

    def test_shared_clean_skips_links_in_an_entry(self):
        entry = self.read(self.scene)
        other = self.folder / "other"
        other.mkdir()
        (other / "notes").write_bytes(b"keep")
        for name in ("splats.npy", "manifest.json"):
            target = entry / name
            target.rename(self.folder / name)
            deps.make_link(other, target)
            self.assertEqual(run("--shared-caches", "--apply")[0], 0)
            self.assertTrue(deps.is_link(target))
            deps.remove_link(target)
            (self.folder / name).rename(target)
        self.assertEqual((other / "notes").read_bytes(), b"keep")

    def test_fixture_scenes_match_core(self):
        for room in ("director-room", "radix-room"):
            fixture = ROOT / "review/test/fixtures" / room / "tools/scene.py"
            self.assertEqual(fixture.read_bytes(), (ROOT / "core/tools/scene.py").read_bytes())


if __name__ == "__main__":
    unittest.main()

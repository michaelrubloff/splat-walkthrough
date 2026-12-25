"""The posted-scans list refuses everything that the owner has not listed."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "factory"))
import scans
import store
from store import FactoryError


class PostedScansTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.home = self.folder / "home"
        self.list = self.home / "posted-scans.json"
        env = mock.patch.dict(os.environ, SPLAT_FACTORY=str(self.home))
        env.start()
        self.addCleanup(env.stop)

    def film(self, name, layout=None, **files):
        project = self.folder / name
        (project / "src").mkdir(parents=True)
        (project / "public").mkdir()
        (project / "src/scene.json").write_text(json.dumps(layout or {}), encoding="utf-8")
        for key, content in files.items():
            (project / "public" / (key + ".ply")).write_bytes(content)
        return project

    def allow(self, project, scan="queensboro"):
        return scans.allow(self.home, project, scan, "Queensboro Plaza", "post this one")

    def check(self, project, scan="queensboro"):
        scans.check_posted(self.home, scans.fingerprints(self.home, project), scan)

    def test_only_a_listed_scan_passes_whatever_its_name(self):
        project = self.film("a", scene=b"queensboro")
        with self.assertRaisesRegex(FactoryError, "not on the posted-scans list"):
            self.check(project)
        before = sorted((str(p), p.stat().st_mtime_ns) for p in project.rglob("*"))
        self.allow(project)
        self.assertEqual(sorted((str(p), p.stat().st_mtime_ns) for p in project.rglob("*")), before)
        self.check(project)
        renamed = self.folder / "renamed"
        shutil.copytree(project, renamed)
        self.check(renamed)
        with self.assertRaisesRegex(FactoryError, "not a file of the posted scan chambers"):
            self.check(renamed, "chambers")
        (renamed / "public/scene.ply").write_bytes(b"queensborO")
        with self.assertRaisesRegex(FactoryError, "not on the posted-scans list"):
            self.check(renamed)
        with self.assertRaisesRegex(FactoryError, "already"):
            self.allow(project)
        scans.remove(self.home, "queensboro")
        with self.assertRaisesRegex(FactoryError, "not on the posted-scans list"):
            self.check(project)

    def test_a_change_in_the_middle_of_a_large_scan_is_another_scan(self):
        size = 9 * 2 ** 20  # more than the two 4 MiB ends that tools/new_scan.py reads
        clean = self.film("clean", scene=bytes(size))
        changed = bytearray(size)
        changed[size // 2] = 1
        original = self.film("original", scene=bytes(changed))
        self.allow(clean)
        self.check(clean)
        with self.assertRaisesRegex(FactoryError, "not on the posted-scans list"):
            self.check(original)

    def test_an_unchanged_scan_is_read_once(self):
        project = self.film("a", scene=b"queensboro")
        self.allow(project)
        linked = self.film("linked")
        os.link(project / "public/scene.ply", linked / "public/scene.ply")
        with mock.patch.object(scans, "_sha256", side_effect=AssertionError("read again")):
            self.check(project)
            self.check(linked)
        scene = project / "public/scene.ply"
        was = scene.stat().st_mtime_ns
        scene.write_bytes(b"queensborO")
        os.utime(scene, ns=(was + 10 ** 9, was + 10 ** 9))
        with self.assertRaisesRegex(FactoryError, "not on the posted-scans list"):
            self.check(project)

    def test_a_broken_or_locked_record_of_hashes_only_costs_time(self):
        project = self.film("a", scene=b"queensboro")
        self.allow(project)
        for content in ("{", "[]", "{}", '{"files": {"x": 1}}', '{"files": []}'):
            (self.home / "scan-hashes.json").write_text(content, encoding="utf-8")
            with self.subTest(content):
                self.check(project)
        (self.home / "scan-hashes.json").unlink()
        with mock.patch.object(scans.store, "lock", side_effect=FactoryError("in use")):
            self.check(project)

    def test_listing_a_scan_reads_it_whatever_was_recorded(self):
        project = self.film("a", scene=b"queensboro")
        scans.fingerprints(self.home, project)
        with mock.patch.object(scans, "_sha256", wraps=scans._sha256) as read:
            self.allow(project)
        self.assertEqual(read.call_count, 1)

    def test_every_place_and_sky_needs_listing(self):
        plain = self.film("plain", scene=b"one")
        self.allow(plain)
        for scene in ({"sky": "sky.ply"}, {"places": [{"file": "sky.ply"}]}, {"places": [{"file": "scene.ply", "sky": "sky.ply"}]}):
            project = self.film("film" + str(len(list(self.folder.iterdir()))), scene, scene=b"one", sky=b"two")
            with self.assertRaisesRegex(FactoryError, "sky.ply is not on"):
                self.check(project)
        (project / "public/sky.ply").unlink()
        with self.assertRaisesRegex(FactoryError, "missing"):
            self.check(project)
        (project / "src/scene.json").write_text('{"sky": "../../x.ply"}', encoding="utf-8")
        with self.assertRaisesRegex(FactoryError, "plain file name"):
            self.check(project)

    def test_a_list_that_cannot_be_trusted_refuses(self):
        project = self.film("a", scene=b"one")
        self.allow(project)
        good = json.loads(self.list.read_text(encoding="utf-8"))
        bad = ["{", "[]", "{}", json.dumps(good | {"version": 2}), json.dumps(good | {"extra": 1}),
               json.dumps(good | {"scans": []}), json.dumps(good).replace('"size": 3', '"size": NaN'),
               json.dumps(good).replace('"size": 3', '"size": 1e999'), json.dumps(good).replace("Queensboro Plaza", "a\\nb"),
               json.dumps(good | {"scans": [good["scans"][0] | {"id": "../up"}]}), "[" * 100000]
        for content in bad:
            with self.subTest(content[:80]):
                self.list.write_text(content, encoding="utf-8")
                with self.assertRaises(FactoryError) as caught:
                    self.check(project)
                self.assertNotIn("\n", str(caught.exception))
        self.list.write_text(json.dumps(good), encoding="utf-8")
        self.check(project)

    def test_the_home_is_never_inside_the_skill(self):
        for inside in (ROOT, ROOT / "factory/home"):
            with mock.patch.dict(os.environ, SPLAT_FACTORY=str(inside)), self.assertRaisesRegex(FactoryError, "inside the skill"):
                store.home()
        self.assertEqual(store.home(), self.home)

    def test_two_writers_both_end_up_in_one_valid_list(self):
        projects = [self.film(f"p{i}", scene=b"scan %d" % i) for i in range(8)]
        with ThreadPoolExecutor(8) as pool:
            list(pool.map(lambda i: self.allow(projects[i], f"scan-{i}"), range(8)))
        self.assertEqual(sorted(s["id"] for s in scans.read_list(self.home)), [f"scan-{i}" for i in range(8)])
        self.assertEqual(sorted(p.name for p in self.home.iterdir()), ["posted-scans.json", "scan-hashes.json"])


if __name__ == "__main__":
    unittest.main()

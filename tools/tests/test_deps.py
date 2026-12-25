import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import deps  # noqa: E402
import new_scan  # noqa: E402


def package(name, version="1.0.0"):
    return json.dumps({"name": name, "version": "1.0.0", "dependencies": {
        "remotion": version, "@sparkjsdev/radix": "file:vendor/radix/radix.tgz"}}, indent=2) + "\n"


def lock(name, version="1.0.0"):
    return json.dumps({"name": name, "lockfileVersion": 3, "packages": {
        "": {"name": name, "dependencies": {"remotion": version}},
        "node_modules/remotion": {"version": version},
    }}, indent=2) + "\n"


def make_project(folder, name, version="1.0.0", vendor=b"tarball"):
    project = Path(folder) / name
    (project / "vendor" / "radix").mkdir(parents=True)
    (project / "package.json").write_bytes(package(name, version).encode())
    (project / "package-lock.json").write_bytes(lock(name, version).encode())
    (project / "vendor" / "radix" / "radix.tgz").write_bytes(vendor)
    return project


class FakeNpm:
    """Stands in for `npm ci`: writes the node_modules a real one would, and counts its runs."""

    def __init__(self, fail=False):
        self.runs, self.fail = [], fail

    def __call__(self, folder, say=print):
        self.runs.append(Path(folder))
        if self.fail:
            raise deps.DepsError("npm ci failed")
        nm = Path(folder) / "node_modules"
        newer = '"remotion": "2.0.0"' in (Path(folder) / "package.json").read_text(encoding="utf-8")
        for sub in ("remotion", ".bin", ".remotion/chrome-headless-shell", ".cache/npm-own"):
            (nm / sub).mkdir(parents=True, exist_ok=True)
        (nm / "remotion" / "index.js").write_text("module.exports = 1;\n", encoding="utf-8")
        if newer:  # version 2 drops the scoped package and renames the command
            (nm / ".bin" / "remotion2").write_text("#!/bin/sh\n", encoding="utf-8")
        else:
            (nm / "@scope" / "b").mkdir(parents=True)
            (nm / "@scope" / "b" / "index.js").write_text("module.exports = 2;\n", encoding="utf-8")
            (nm / ".bin" / "remotion").write_text("#!/bin/sh\n", encoding="utf-8")
        (nm / ".remotion" / "chrome-headless-shell" / "chrome").write_bytes(b"c" * 1000)
        (nm / ".package-lock.json").write_text("{}\n", encoding="utf-8")


def no_browser(folder, say=print):
    pass


def quiet(*_args):
    pass


class DepsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()  # the long form of a short Windows name (RUNNER~1)
        self.store = self.folder / "store"
        self.npm = FakeNpm()

    def install(self, project, **kwargs):
        kwargs.setdefault("npm", self.npm)
        return deps.install(project, self.store, browser=no_browser, say=quiet, **kwargs)

    def test_key_ignores_the_project_name_and_follows_what_npm_reads(self):
        a, b = make_project(self.folder, "kitchen"), make_project(self.folder, "hallway")
        self.assertEqual(deps.install_key(a), deps.install_key(b))
        self.assertEqual(deps.engine_of(a), "remotion")
        self.assertNotEqual(deps.install_key(a), deps.install_key(make_project(self.folder, "newer", "2.0.0")))
        self.assertNotEqual(deps.install_key(a), deps.install_key(make_project(self.folder, "patched", vendor=b"x")))
        crlf = make_project(self.folder, "crlf")
        for name in ("package.json", "package-lock.json"):
            (crlf / name).write_bytes((crlf / name).read_bytes().replace(b"\n", b"\r\n"))
        self.assertEqual(deps.install_key(a), deps.install_key(crlf))
        (a / ".puppeteerrc.cjs").write_text("module.exports = {};\n", encoding="utf-8")
        self.assertNotEqual(deps.install_key(a), deps.install_key(b))

    def test_key_needs_a_lockfile(self):
        a = make_project(self.folder, "kitchen")
        (a / "package-lock.json").unlink()
        with self.assertRaisesRegex(deps.DepsError, "package-lock.json"):
            deps.install_key(a)

    def test_two_projects_share_one_install(self):
        a, b = make_project(self.folder, "kitchen"), make_project(self.folder, "hallway")
        self.assertEqual(self.install(a), "linked")
        self.assertEqual(self.install(b), "linked")
        self.assertEqual(len(self.npm.runs), 1)
        installs = [p for p in self.store.iterdir()]
        self.assertEqual(len(installs), 1)
        self.assertTrue(installs[0].name.startswith("remotion-"))
        self.assertTrue(deps.is_complete(installs[0]))
        # the install is made from the project's files with the name taken out, and holds the vendor folder
        self.assertEqual(json.loads((installs[0] / "package.json").read_text())["name"], deps.NEUTRAL_NAME)
        self.assertEqual((installs[0] / "vendor/radix/radix.tgz").read_bytes(), b"tarball")
        for project in (a, b):
            nm = project / "node_modules"
            self.assertFalse(deps.is_link(nm))
            for name in ("remotion", "@scope/b", ".remotion"):
                self.assertTrue(deps.is_link(nm / name), name)
            for name in ("@scope", ".bin"):  # real folders: npm writes through a link to a folder of packages
                self.assertTrue((nm / name).is_dir() and not deps.is_link(nm / name), name)
            self.assertEqual((nm / ".bin" / "remotion").read_text(), "#!/bin/sh\n")
            self.assertEqual((nm / "remotion" / "index.js").read_text(), "module.exports = 1;\n")
            self.assertEqual((nm / "@scope" / "b" / "index.js").read_text(), "module.exports = 2;\n")
            self.assertFalse((nm / ".cache").exists())  # the project's own, made by its first render
            self.assertFalse((nm / ".package-lock.json").exists())
            self.assertEqual(deps.shared_install(project), installs[0])
        self.assertEqual(sorted(deps.live_users(installs[0])), sorted([str(a.resolve()), str(b.resolve())]))
        self.assertLess(deps._folder_bytes(a / "node_modules"), 1000)  # the marker and the command shims

    def test_what_a_project_writes_in_node_modules_stays_its_own(self):
        a, b = make_project(self.folder, "kitchen"), make_project(self.folder, "hallway")
        self.install(a)
        self.install(b)
        cache = a / "node_modules" / ".cache" / "webpack"
        cache.mkdir(parents=True)
        (cache / "bundle.pack").write_bytes(b"a")
        self.assertFalse((b / "node_modules" / ".cache" / "webpack").exists())
        install = deps.shared_install(a)
        self.assertFalse((install / "node_modules" / ".cache" / "webpack").exists())
        # installing again repairs links and keeps the project's cache
        self.assertEqual(self.install(a), "kept")
        self.assertTrue((cache / "bundle.pack").is_file())

    def test_install_again_repairs_a_missing_link(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        deps.remove_link(a / "node_modules" / "remotion")
        deps.remove_link(a / "node_modules" / "@scope" / "b")
        shutil.rmtree(a / "node_modules" / ".bin")
        self.assertEqual(self.install(a), "linked")
        self.assertTrue((a / "node_modules" / "remotion" / "index.js").is_file())
        self.assertTrue((a / "node_modules" / "@scope" / "b" / "index.js").is_file())
        self.assertTrue((a / "node_modules" / ".bin" / "remotion").is_file())
        self.assertEqual(len(self.npm.runs), 1)

    def test_removing_a_project_never_touches_the_install(self):
        a, b, c = (make_project(self.folder, n) for n in ("kitchen", "hallway", "stairs"))
        for project in (a, b, c):
            self.install(project)
        install = deps.shared_install(a)
        before = sorted(p.relative_to(install).as_posix() for p in install.rglob("*"))
        self.assertEqual(deps.remove_node_modules(a), "links")
        self.assertFalse((a / "node_modules").exists())
        shutil.rmtree(b)  # a project deleted whole
        self.assertFalse(b.exists())
        # a project whose marker was lost is removed as a folder, and its links still go as links
        (c / "node_modules" / deps.SHARED).unlink()
        self.assertEqual(deps.remove_node_modules(c), "folder")
        self.assertEqual(sorted(p.relative_to(install).as_posix() for p in install.rglob("*")), before)
        self.assertEqual(deps.remove_node_modules(a), None)

    def test_a_project_with_its_own_folder_is_left_alone_unless_replaced(self):
        a = make_project(self.folder, "kitchen")
        self.assertEqual(self.install(a, local=True), "local")
        self.assertEqual(self.npm.runs, [a.resolve()])
        self.assertFalse(deps.is_link(a / "node_modules" / "remotion"))
        with self.assertRaisesRegex(deps.DepsError, "--replace"):
            self.install(a)
        self.assertFalse(self.store.exists())
        self.assertEqual(self.install(a, replace=True), "linked")
        self.assertTrue(deps.is_link(a / "node_modules" / "remotion"))
        self.assertFalse((a / "node_modules" / ".cache").exists())  # the old folder went whole

    def test_local_replaces_links_with_the_projects_own_packages(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        install = deps.shared_install(a)
        self.assertEqual(self.install(a, local=True), "local")
        self.assertFalse(deps.is_link(a / "node_modules" / "remotion"))
        self.assertIsNone(deps.shared_install(a))
        self.assertTrue((install / "node_modules" / "remotion" / "index.js").is_file())
        self.assertEqual(deps.live_users(install), [])

    def test_a_hand_made_whole_folder_link_is_replaced(self):
        a, b = make_project(self.folder, "kitchen"), make_project(self.folder, "hallway")
        self.install(a)
        install = deps.shared_install(a)
        deps.make_link(install / "node_modules", b / "node_modules")
        self.assertIn("by hand", deps.describe(b, self.store))
        self.assertEqual(self.install(b), "linked")
        self.assertFalse(deps.is_link(b / "node_modules"))
        self.assertTrue((install / "node_modules" / "remotion" / "index.js").is_file())

    def test_a_failed_install_leaves_nothing_behind(self):
        a = make_project(self.folder, "kitchen")
        with self.assertRaisesRegex(deps.DepsError, "npm ci failed"):
            self.install(a, npm=FakeNpm(fail=True))
        self.assertEqual(list(self.store.iterdir()), [])
        self.assertFalse((a / "node_modules").exists())
        self.assertEqual(self.install(a), "linked")

    def test_an_unfinished_install_folder_is_reported(self):
        a = make_project(self.folder, "kitchen")
        left = deps.install_folder(a, self.store)
        (left / "node_modules").mkdir(parents=True)
        with self.assertRaisesRegex(deps.DepsError, "not made by this tool"):
            self.install(a)
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])  # not this tool's: left alone
        (left / deps.OWNER).write_text("{}\n", encoding="utf-8")
        with self.assertRaisesRegex(deps.DepsError, "not a finished install.*prune"):
            self.install(a)
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [left])
        self.assertEqual(self.install(a), "linked")

    def test_an_updated_engine_gets_its_own_install_and_prune_removes_the_old(self):
        a, b = make_project(self.folder, "kitchen"), make_project(self.folder, "hallway")
        self.install(a)
        self.install(b)
        old = deps.shared_install(a)
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        for project in (a, b):  # tools/engine_sync.py brings new package files
            (project / "package.json").write_bytes(package(project.name, "2.0.0").encode())
            (project / "package-lock.json").write_bytes(lock(project.name, "2.0.0").encode())
        self.assertIn("not the install its package files ask for", deps.describe(a, self.store))
        (a / "node_modules" / ".cache" / "webpack").mkdir(parents=True)
        self.assertEqual(self.install(a), "linked")
        self.assertTrue((a / "node_modules" / ".cache" / "webpack").is_dir())  # the project's cache stays
        new = deps.shared_install(a)
        self.assertNotEqual(old, new)
        self.assertEqual(len(self.npm.runs), 2)
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])  # hallway still uses the old one
        self.assertEqual(self.install(b), "linked")
        self.assertEqual(deps.prune(self.store, apply=False, say=quiet), [old])
        self.assertTrue(old.is_dir())
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [old])
        self.assertFalse(old.exists())
        self.assertTrue((a / "node_modules" / "remotion" / "index.js").is_file())
        self.assertIn(f"shared: {new}", deps.describe(a, self.store))
        # what the new engine no longer has is gone from the project: the scope, its link, the old command
        self.assertFalse(os.path.lexists(a / "node_modules" / "@scope"))
        self.assertEqual(sorted(p.name for p in (a / "node_modules" / ".bin").iterdir()), ["remotion2"])
        self.assertEqual(self.install(a), "kept")

    def test_prune_keeps_a_running_install_and_removes_a_stale_one(self):
        self.store.mkdir()
        part = self.store / "remotion-0123456789abcdef.part-1"
        part.mkdir()
        (part / deps.OWNER).write_text("{}\n", encoding="utf-8")
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        later = time.time() + deps.STALE_PART_SECONDS + 60
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet, now=later), [part])
        self.assertFalse(part.exists())

    def test_killing_the_lock_holder_releases_the_store(self):
        self.store.mkdir()
        code = ("import sys, time, pathlib\n"
                "sys.path.insert(0, sys.argv[1])\n"
                "import deps\n"
                "with deps.store_lock(pathlib.Path(sys.argv[2])):\n"
                "    pathlib.Path(sys.argv[3]).touch()\n"
                "    time.sleep(30)")
        ready = self.folder / "ready"
        with subprocess.Popen([sys.executable, "-I", "-c", code, ROOT / "tools", self.store, ready]) as child:
            try:
                deadline = time.monotonic() + 8
                while not ready.exists() and child.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(ready.exists())
                with mock.patch.object(deps, "LOCK_TIMEOUT", 0.05):
                    with self.assertRaisesRegex(deps.DepsError, "timed out.*lock"):
                        deps.prune(self.store, apply=True, say=quiet)
            finally:
                child.kill()
                child.wait(timeout=5)
        with deps.store_lock(self.store, timeout=2):
            pass
        self.assertEqual(list(self.store.iterdir()), [])

    def test_prune_cannot_enter_during_publication_or_reuse(self):
        project = make_project(self.folder, "first")
        link = deps.link_project
        attempts = []

        def interleave(target, project):
            self.assertTrue(deps.is_complete(target))
            self.assertFalse(deps.live_users(target))
            with self.assertRaisesRegex(deps.DepsError, "timed out.*lock"):
                deps.prune(self.store, apply=True, say=quiet)
            attempts.append(target)
            return link(target, project)

        with mock.patch.object(deps, "link_project", interleave), mock.patch.object(deps, "LOCK_TIMEOUT", 0):
            self.install(project)
            deps.remove_node_modules(project)
            self.install(project)
        self.assertEqual(attempts, [deps.shared_install(project)] * 2)
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])

    def test_other_installs_and_prune_can_run_during_npm(self):
        first = make_project(self.folder, "first")
        second = make_project(self.folder, "second", "2.0.0")
        twin = make_project(self.folder, "twin")

        def interleave(part, say):
            later = time.time() + 2 * deps.STALE_PART_SECONDS
            self.assertEqual(deps.prune(self.store, apply=True, now=later, say=quiet), [])
            self.assertTrue(part.exists())
            self.install(second)
            self.install(twin)
            self.npm(part, say)

        with mock.patch.object(deps, "LOCK_TIMEOUT", 0):
            self.install(first, npm=interleave)
        self.assertEqual(deps.shared_install(first), deps.shared_install(twin))
        self.assertNotEqual(deps.shared_install(first), deps.shared_install(second))
        self.assertEqual(len(list(self.store.iterdir())), 2)
        self.assertEqual(len(deps.live_users(deps.shared_install(first))), 2)

    def test_prune_rechecks_ownership_and_excludes_install_until_done(self):
        project = make_project(self.folder, "first")
        self.install(project)
        target = deps.shared_install(project)
        deps.remove_node_modules(project)

        def interleave(line):
            if "delete " in line:
                with self.assertRaisesRegex(deps.DepsError, "timed out.*lock"):
                    self.install(project)
                (target / deps.MARKER).unlink()
                (target / deps.OWNER).unlink()
                deps.make_link(project, target / deps.OWNER)

        with mock.patch.object(deps, "LOCK_TIMEOUT", 0):
            self.assertEqual(deps.prune(self.store, apply=True, say=interleave), [])
        self.assertTrue(deps.is_link(target / deps.OWNER))
        self.assertTrue((project / "package.json").is_file())

    def test_describe(self):
        a = make_project(self.folder, "kitchen")
        self.assertIn("none", deps.describe(a, self.store))
        self.install(a)
        install = deps.shared_install(a)
        shutil.rmtree(install)
        self.assertIn("lead nowhere", deps.describe(a, self.store))
        self.install(a)  # and install puts it back: the links lead to the same place, which is there again
        self.assertEqual(len(self.npm.runs), 2)
        self.assertTrue((a / "node_modules" / "remotion" / "index.js").is_file())

    # --- what an independent review of the first version found ([shared-engine]) ---

    def test_prune_touches_only_folders_with_an_installs_name(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        deps.remove_node_modules(a)  # so the real install is unused
        install = next(p for p in self.store.iterdir())
        stray = make_project(self.store, "my-scan-project")
        (stray / "src").mkdir()
        (stray / "src" / "motion.ts").write_text("export {};\n", encoding="utf-8")
        notes = self.store / "notes.part-of-2025"
        notes.mkdir()
        named = self.store / "remotion-fedcba9876543210"  # an install's name, but nothing says this tool made it
        (named / "public").mkdir(parents=True)
        (named / "public" / "scene.ply").write_bytes(b"ply")
        old_part = self.store / "remotion-fedcba9876543210.part-1"
        (old_part / "films").mkdir(parents=True)
        elsewhere = self.folder / "elsewhere" / "remotion-0123456789abcdef"
        (elsewhere / "node_modules").mkdir(parents=True)
        (elsewhere / "keep.txt").write_text("x", encoding="utf-8")
        deps.make_link(elsewhere, self.store / "remotion-0123456789abcdef")  # a link with an install's name
        later = time.time() + 10 * deps.STALE_PART_SECONDS
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet, now=later), [install])
        self.assertTrue((stray / "src" / "motion.ts").is_file())
        self.assertTrue(notes.is_dir())
        self.assertTrue((named / "public" / "scene.ply").is_file())
        self.assertTrue((old_part / "films").is_dir())
        self.assertTrue((elsewhere / "keep.txt").is_file())
        self.assertTrue(deps.is_link(self.store / "remotion-0123456789abcdef"))

    def test_packages_npm_put_in_a_linked_project_are_never_deleted_without_replace(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        nm = a / "node_modules"
        # what `npm install` does in a linked project: real copies instead of links, the marker left behind
        deps.remove_link(nm / "remotion")
        (nm / "remotion").mkdir()
        (nm / "remotion" / "index.js").write_text("patched\n", encoding="utf-8")
        (nm / "my-extra").mkdir()
        (nm / "my-extra" / "index.js").write_text("mine\n", encoding="utf-8")
        self.assertEqual(deps.own_packages(a), ["my-extra", "remotion"])
        self.assertIn("its own packages (npm replaced the links it had)", deps.describe(a, self.store))
        with self.assertRaisesRegex(deps.DepsError, "--replace"):
            self.install(a)
        (a / "package-lock.json").write_bytes(lock("kitchen", "2.0.0").encode())  # and after an engine update
        with self.assertRaisesRegex(deps.DepsError, "--replace"):
            self.install(a)
        with self.assertRaisesRegex(deps.DepsError, "packages of its own"):
            deps.link_project(deps.shared_install(a), a)
        self.assertEqual((nm / "remotion" / "index.js").read_text(), "patched\n")
        self.assertEqual((nm / "my-extra" / "index.js").read_text(), "mine\n")
        self.assertEqual(self.install(a, replace=True), "linked")
        self.assertTrue(deps.is_link(nm / "remotion"))
        self.assertFalse((nm / "my-extra").exists())

    def test_one_own_scoped_package_counts_too(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        deps.remove_link(a / "node_modules" / "@scope" / "b")
        (a / "node_modules" / "@scope" / "b").mkdir()
        self.assertEqual(deps.own_packages(a), ["@scope/b"])
        with self.assertRaisesRegex(deps.DepsError, "--replace"):
            self.install(a)

    def test_prune_knows_the_store_by_any_spelling(self):
        a, b = make_project(self.folder, "kitchen"), make_project(self.folder, "hallway")
        before = os.getcwd()
        os.chdir(self.folder)
        try:  # a relative store at install time
            deps.install(a, Path("store"), npm=self.npm, browser=no_browser, say=quiet)
        finally:
            os.chdir(before)
        alias = self.folder / "alias"
        deps.make_link(self.store, alias)  # and the store reached through a link
        deps.install(b, alias, npm=self.npm, browser=no_browser, say=quiet)
        self.assertEqual(len(self.npm.runs), 1)
        self.assertTrue(deps.shared_install(a).is_absolute())
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        self.assertEqual(deps.prune(alias, apply=True, say=quiet), [])
        self.assertTrue((a / "node_modules" / "remotion" / "index.js").is_file())
        self.assertIn("shared:", deps.describe(b, self.store))

    def test_a_project_on_a_drive_that_is_away_keeps_its_install(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        install = deps.shared_install(a)
        deps.remove_node_modules(a)
        missing = next((f"{c}:\\films\\kitchen" for c in "QRSTUVW" if not os.path.exists(f"{c}:\\")), None)
        if not deps.WINDOWS or not missing:
            self.skipTest("needs a drive letter that is not in use")
        (install / deps.USERS).write_text(missing + "\n", encoding="utf-8")
        self.assertEqual(deps.users(install), ([], [missing], []))
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        (install / deps.USERS).write_text(str(a.resolve()) + "\n", encoding="utf-8")
        self.assertEqual(deps.users(install), ([], [], [str(a.resolve())]))
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [install])

    def test_a_prune_that_stops_part_way_does_not_leave_a_finished_install(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        install = deps.shared_install(a)
        deps.remove_node_modules(a)
        with mock.patch.object(deps, "_rmtree", side_effect=PermissionError("in use")):
            self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        self.assertTrue(install.is_dir())
        self.assertFalse(deps.is_complete(install))
        with self.assertRaisesRegex(deps.DepsError, "not a finished install"):
            self.install(a)
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [install])
        self.assertEqual(self.install(a), "linked")

    def test_a_link_step_that_stops_part_way_is_finished_by_the_next_run(self):
        a = make_project(self.folder, "kitchen")
        real, calls = deps.make_link, []

        def fails_on_second(target, link):
            calls.append(link)
            if len(calls) == 2:
                raise OSError("no links on this volume")
            real(target, link)

        with mock.patch.object(deps, "make_link", fails_on_second):
            with self.assertRaises(OSError):
                self.install(a)
        self.assertIsNotNone(deps.shared_install(a))
        self.assertEqual(deps.own_packages(a), [])
        self.assertEqual(self.install(a), "linked")
        self.assertTrue((a / "node_modules" / "remotion" / "index.js").is_file())
        self.assertTrue((a / "node_modules" / "@scope" / "b" / "index.js").is_file())

    def test_a_staging_folder_left_by_a_killed_run_does_not_block_the_next(self):
        a = make_project(self.folder, "kitchen")
        final = deps.install_folder(a, self.store)
        for leftover in (f"{final.name}.part-{os.getpid()}", f"{final.name}.part-abc123"):
            (self.store / leftover).mkdir(parents=True)
        self.assertEqual(self.install(a), "linked")
        self.assertTrue(deps.is_complete(final))

    def test_the_command_shims_follow_the_install(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        shim = a / "node_modules" / ".bin" / "remotion"
        shim.write_text("stale\n", encoding="utf-8")
        self.install(a)
        self.assertEqual(shim.read_text(), "#!/bin/sh\n")

    # --- what a second evaluation found ---

    def test_a_project_on_a_volume_that_is_not_mounted_keeps_its_install(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        install = deps.shared_install(a)
        deps.remove_node_modules(a)
        volume = self.folder / "Volumes" / "External"  # not there: as an unplugged disk on a Mac
        (install / deps.USERS).write_text(f"{volume / 'films' / 'kitchen'}\t{volume}\n", encoding="utf-8")
        self.assertEqual(deps.users(install), ([], [str(volume / "films" / "kitchen")], []))
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        self.assertTrue(deps.is_complete(install))

    def test_a_project_whose_marker_cannot_be_read_keeps_its_install(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        install = deps.shared_install(a)
        mark = a / "node_modules" / deps.SHARED
        mark.unlink()
        mark.mkdir()  # reading it now fails with an OSError that is not "no such file"
        self.assertEqual(deps.users(install)[1], [str(a.resolve())])
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])

    def test_the_store_in_another_case_is_the_same_store(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        shouted = Path(str(self.store).upper())
        if not (shouted.exists() and os.path.samefile(shouted, self.store)):
            self.skipTest("this volume tells case apart")
        self.assertEqual(deps.prune(shouted, apply=True, say=quiet), [])
        self.assertEqual(deps.install(a, shouted, npm=self.npm, browser=no_browser, say=quiet), "kept")
        self.assertEqual(len(self.npm.runs), 1)

    def test_replace_puts_the_projects_packages_back_when_linking_fails(self):
        a = make_project(self.folder, "kitchen")
        self.install(a, local=True)
        (a / "node_modules" / "remotion" / "index.js").write_text("patched\n", encoding="utf-8")
        with mock.patch.object(deps, "make_link", side_effect=OSError("no links on this volume")):
            with self.assertRaises(OSError):
                self.install(a, replace=True)
        self.assertEqual((a / "node_modules" / "remotion" / "index.js").read_text(), "patched\n")
        self.assertIsNone(deps.shared_install(a))
        self.assertEqual([p.name for p in a.iterdir() if p.name.startswith("node_modules")], ["node_modules"])
        self.assertEqual(self.install(a, replace=True), "linked")
        self.assertEqual([p.name for p in a.iterdir() if p.name.startswith("node_modules")], ["node_modules"])

    def test_the_store_and_a_project_must_be_apart(self):
        a = make_project(self.folder, "kitchen")
        self.install(a, local=True)
        for store in (a / "node_modules" / "store", a / "store", self.folder):
            with self.assertRaisesRegex(deps.DepsError, "must be apart"):
                deps.install(a, store, replace=True, npm=self.npm, browser=no_browser, say=quiet)
        self.assertTrue((a / "node_modules" / "remotion" / "index.js").is_file())

    def test_the_marker_is_written_as_a_new_file_not_through_what_is_there(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        victim = self.folder / "victim.txt"
        victim.write_text("keep me\n", encoding="utf-8")
        mark = a / "node_modules" / deps.SHARED
        mark.unlink()
        os.link(victim, mark)  # a second name for the victim where the marker goes
        self.install(a)
        self.assertEqual(victim.read_text(encoding="utf-8"), "keep me\n")
        self.assertIsNotNone(deps.shared_install(a))

    def test_an_installs_size_is_measured_once(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        install = deps.shared_install(a)
        recorded = json.loads((install / deps.MARKER).read_text())["bytes"]
        self.assertGreater(recorded, 1000)
        with mock.patch.object(deps, "_folder_bytes", side_effect=AssertionError("walked the install")):
            self.assertEqual(deps.install_bytes(install), recorded)
            self.assertEqual([row[2] for row in deps.store_rows(self.store)], [recorded])
            deps.prune(self.store, apply=False, say=quiet)

    def test_prune_reports_what_it_could_not_delete(self):
        a = make_project(self.folder, "kitchen")
        self.install(a)
        deps.remove_node_modules(a)
        failed = []
        with mock.patch.object(deps, "_rmtree", side_effect=PermissionError("in use")):
            deps.prune(self.store, apply=True, say=quiet, failed=failed)
        self.assertEqual(len(failed), 1)

    def test_default_store(self):
        local = self.folder / "projects.local.md"
        with mock.patch.dict(os.environ):
            os.environ.pop("SPLAT_ENGINES", None)
            self.assertEqual(deps.default_store(local), Path.home() / "splat-engines")
            local.write_text("venv: /x\nengines: " + str(self.folder / "e") + "\n", encoding="utf-8")
            self.assertEqual(deps.default_store(local), self.folder / "e")
            os.environ["SPLAT_ENGINES"] = str(self.folder / "env")
            self.assertEqual(deps.default_store(local), self.folder / "env")
            self.assertEqual(deps.store_path(), (self.folder / "env").resolve())
            self.assertEqual(deps.store_path(Path("~") / "x"), (Path.home() / "x").resolve())


class NewScanInstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()  # the long form of a short Windows name (RUNNER~1)
        self.ply = self.folder / "scan.ply"
        self.ply.write_bytes(b"ply\nformat ascii 1.0\nelement vertex 0\nend_header\n")
        self.npm = FakeNpm()
        patches = [mock.patch.object(deps, "run_npm_ci", self.npm), mock.patch.object(deps, "fetch_browser", no_browser),
                   mock.patch.dict(os.environ, {"SPLAT_ENGINES": str(self.folder / "store")}),
                   mock.patch("builtins.print")]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def make(self, name, *extra):
        new_scan.main(["--name", name, "--ply", str(self.ply), "--tts-venv", os.devnull, *extra])
        return self.folder / name

    def test_install_shares_the_engine_between_projects(self):
        a, b = self.make("kitchen", "--install"), self.make("hallway", "--install")
        self.assertEqual(len(self.npm.runs), 1)
        self.assertEqual(deps.shared_install(a), deps.shared_install(b))
        self.assertTrue(deps.is_link(a / "node_modules" / "remotion"))
        self.assertEqual(os.stat(a / "public" / "scene.ply").st_nlink, 3)

    def test_install_local_gives_the_project_its_own_packages(self):
        a = self.make("kitchen", "--install-local")
        self.assertEqual(self.npm.runs, [a.resolve()])
        self.assertFalse(deps.is_link(a / "node_modules" / "remotion"))
        self.assertFalse((self.folder / "store").exists())

    def test_without_install_there_is_no_node_modules(self):
        a = self.make("kitchen")
        self.assertFalse((a / "node_modules").exists())
        self.assertEqual(self.npm.runs, [])

    def test_a_failed_install_keeps_the_project_and_says_how_to_retry(self):
        self.npm.fail = True
        with self.assertRaises(SystemExit) as stopped:
            self.make("kitchen", "--install")
        self.assertIn("deps.py", str(stopped.exception))
        self.assertTrue((self.folder / "kitchen" / "src" / "motion.ts").is_file())


if __name__ == "__main__":
    unittest.main()

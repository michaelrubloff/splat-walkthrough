import json
import os
import shutil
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
    return json.dumps({"name": name, "version": "1.0.0", "dependencies": {"remotion": version}}, indent=2) + "\n"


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
        for sub in ("remotion", "@scope/b", ".bin", ".remotion/chrome-headless-shell", ".cache/npm-own"):
            (nm / sub).mkdir(parents=True, exist_ok=True)
        (nm / "remotion" / "index.js").write_text("module.exports = 1;\n", encoding="utf-8")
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
        self.folder = Path(temp.name)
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
        deps.install_folder(a, self.store).mkdir(parents=True)
        with self.assertRaisesRegex(deps.DepsError, "did not finish"):
            self.install(a)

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
        self.assertEqual(self.install(a), "linked")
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

    def test_prune_keeps_a_running_install_and_removes_a_stale_one(self):
        self.store.mkdir()
        part = self.store / "remotion-0123456789abcdef.part-1"
        part.mkdir()
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet), [])
        later = time.time() + deps.STALE_PART_SECONDS + 60
        self.assertEqual(deps.prune(self.store, apply=True, say=quiet, now=later), [part])
        self.assertFalse(part.exists())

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

    def test_default_store(self):
        local = self.folder / "projects.local.md"
        with mock.patch.dict(os.environ):
            os.environ.pop("SPLAT_ENGINES", None)
            self.assertEqual(deps.default_store(local), Path.home() / "splat-engines")
            local.write_text("venv: /x\nengines: " + str(self.folder / "e") + "\n", encoding="utf-8")
            self.assertEqual(deps.default_store(local), self.folder / "e")
            os.environ["SPLAT_ENGINES"] = str(self.folder / "env")
            self.assertEqual(deps.default_store(local), self.folder / "env")


class NewScanInstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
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

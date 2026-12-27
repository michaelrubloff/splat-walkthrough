import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class ProjectTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.ply = self.folder / "scan.ply"
        self.ply.write_bytes(b"ply\nformat ascii 1.0\nelement vertex 0\nend_header\n")

    def run_tool(self, name, *args, check=True):
        result = subprocess.run([sys.executable, "-I", ROOT / "tools" / name, *args],
                                text=True, capture_output=True, timeout=8)
        if check:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def make_project(self, engine):
        name = engine.capitalize()
        self.run_tool("new_scan.py", "--name", name, "--engine", engine, "--ply", self.ply)
        return self.folder / name

    def run_code(self, code, *args):
        result = subprocess.run([sys.executable, "-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); " + code,
                                 ROOT / "tools", *args], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def key(self, project):
        return self.run_code("import deps; print(deps.install_key(sys.argv[2]))", project).strip()

    def test_sync_retires_only_the_unmodified_engine_archive(self):
        project = self.make_project("remotion")
        fresh = self.key(project)
        current, = (project / "vendor/radix").glob("*.tgz")
        old = current.with_name("sparkjsdev-radix-0.0.1-f8a3c62.tgz")
        current.rename(old)
        for filename in ("package.json", "package-lock.json"):
            path = project / filename
            path.write_bytes(path.read_bytes().replace(current.name.encode(), old.name.encode()))
        # Stand in for the bytes of the retired release without shipping a second archive.
        sync = """import engine_sync, hashlib
from pathlib import Path
engine_sync.RETIRED_VENDOR = {"vendor/radix/" + sys.argv[3]: hashlib.sha256(b"old build").hexdigest()}
engine_sync.sync(Path(sys.argv[2]).resolve(), sys.argv[4] == "preview")
"""
        old.write_bytes(b"old build")
        user = old.with_name("sparkjsdev-radix-9.9.9-abcdef0.tgz")
        user.write_bytes(b"private")
        preview = self.run_code(sync, project, old.name, "preview")
        self.assertIn(old.name, preview)
        self.assertEqual(old.read_bytes(), b"old build")
        self.assertFalse(current.exists())
        self.run_code(sync, project, old.name, "apply")
        self.assertFalse(old.exists())
        self.assertEqual(user.read_bytes(), b"private")
        self.assertEqual(self.key(project), fresh)
        old.write_bytes(b"my edited copy")
        self.assertIn("0 files changed", self.run_code(sync, project, old.name, "apply"))
        self.assertEqual(old.read_bytes(), b"my edited copy")

    def test_engine_key_ignores_unrelated_vendor_files_but_tracks_the_pinned_archive(self):
        project = self.make_project("hyperframes")
        fresh = self.key(project)
        archive, = (project / "vendor/radix").glob("*.tgz")
        archive.with_name("private.tgz").write_bytes(b"keep")
        archive.with_name("my-notes.txt").write_bytes(b"keep")
        self.assertEqual(self.key(project), fresh)
        archive.write_bytes(b"changed")
        self.assertNotEqual(self.key(project), fresh)

    def test_new_scan_copies_vendor(self):
        for engine in ("remotion", "hyperframes"):
            with self.subTest(engine=engine):
                project = self.make_project(engine)
                package = json.loads((project / "package.json").read_bytes())
                self.assertNotIn("@sparkjsdev/spark", package["dependencies"])
                lock = json.loads((project / "package-lock.json").read_bytes())
                self.assertNotIn("@sparkjsdev/spark", lock["packages"][""]["dependencies"])
                self.assertNotIn("node_modules/@sparkjsdev/spark", lock["packages"])
                dep = package["dependencies"]["@sparkjsdev/radix"]
                self.assertTrue(dep.startswith("file:vendor/radix/") and dep.endswith(".tgz"))
                tarball = dep.removeprefix("file:")
                source = ROOT / "adapters" / engine
                self.assertEqual((project / tarball).read_bytes(), (source / tarball).read_bytes())
                self.assertTrue((project / "vendor/radix/NOTICE.md").is_file())

    def test_projects_get_the_bundled_fonts(self):
        fonts = {path.relative_to(ROOT / "core").as_posix(): path.read_bytes()
                 for path in (ROOT / "core/src/fonts").iterdir()}
        self.assertEqual(sum(name.endswith(".woff2") for name in fonts), 4)
        self.assertEqual(sum("/OFL-" in name for name in fonts), 2)
        code = ("from project_files import starter_entries; "
                "print('\\n'.join(path.as_posix() for path in starter_entries(sys.argv[2])))")
        self.assertLessEqual(fonts.keys(), set(self.run_code(code, ROOT / "core").splitlines()))
        for engine in ("remotion", "hyperframes", "playcanvas"):
            with self.subTest(engine=engine):
                project = self.make_project(engine)
                for name, content in fonts.items():
                    self.assertEqual((project / name).read_bytes(), content, name)
                    (project / name).unlink()  # as in a project made before the fonts were bundled
                (project / "src/fonts").rmdir()
                changed = self.run_tool("engine_sync.py", project).stdout.splitlines()
                self.assertEqual(set(changed[:-1]), set(fonts))
                for name, content in fonts.items():
                    self.assertEqual((project / name).read_bytes(), content, name)

    def test_sync_and_dry_run(self):
        project = self.make_project("remotion")
        phone = project / "src/phone.ts"
        original = phone.read_bytes()
        edited = original + b"\n// Local edit.\n"
        phone.write_bytes(edited)
        protected = ["src/blocking.ts", "src/generated/survey.json", "tools/audio_places.py",
                     "public/scene.ply", "README.md", "STATE.md"]
        for path in protected:
            (project / path).write_bytes(b"Keep this edit.\n")
        tarball, = (project / "vendor/radix").glob("*.tgz")
        tarball.unlink()
        stamp = (project / "tsconfig.json").stat().st_mtime_ns
        preview = self.run_tool("engine_sync.py", project, "--dry-run").stdout.splitlines()
        # the two files, the count, then the install prompt: a vendor file is part of what an engine is made from
        self.assertEqual(set(preview[:2]), {"src/phone.ts", tarball.relative_to(project).as_posix()})
        self.assertIn("2", preview[2])
        self.assertIn("deps.py", preview[3])
        self.assertEqual(phone.read_bytes(), edited)
        self.assertFalse(tarball.exists())
        output = self.run_tool("engine_sync.py", project).stdout.splitlines()
        self.assertEqual(output[:3], [preview[0], preview[1], "2 files changed."])
        self.assertIn("deps.py", output[3])
        self.assertEqual(phone.read_bytes(), original)
        self.assertTrue(tarball.is_file())
        for path in protected:
            self.assertEqual((project / path).read_bytes(), b"Keep this edit.\n")
        second = self.run_tool("engine_sync.py", project).stdout.splitlines()
        self.assertEqual(len(second), 1)
        self.assertIn("0", second[0])
        self.assertEqual((project / "tsconfig.json").stat().st_mtime_ns, stamp)

    def test_sync_keeps_focus_range_but_updates_motion(self):
        project = self.make_project("remotion")
        motion, grid = project / "src/motion.ts", project / "tools/depthgrid.py"
        expected = motion.read_bytes().replace(b"const AF_MAX_M = 30;", b"const AF_MAX_M = 75.5;")
        local = b"// const AF_MAX_M = 10;\n" + expected.replace(b"AF_MAX_M = 75.5", b"AF_MAX_M=75.5")
        motion.write_bytes(local)
        depth = grid.read_bytes().replace(b"MAXD = 30.0", b"MAXD = 75.50  # street")
        grid.write_bytes(depth)
        for args in (["--dry-run"], []):
            report = self.run_tool("engine_sync.py", project, *args).stdout
            self.assertIn("Kept src/motion.ts AF_MAX_M = 75.5", report)
            self.assertNotIn("Warning", report)
            self.assertEqual(motion.read_bytes(), local if args else expected)
            self.assertEqual(grid.read_bytes(), depth)
        self.assertIn("0 files changed", self.run_tool("engine_sync.py", project).stdout)

    def test_sync_warns_about_mismatched_focus_even_when_nothing_changes(self):
        project = self.make_project("hyperframes")
        grid = project / "tools/depthgrid.py"
        grid.write_bytes(grid.read_bytes().replace(b"MAXD = 30.0", b"MAXD = 90"))
        motion = project / "src/motion.ts"
        for value in (b"30", b"60"):
            local = motion.read_bytes().replace(b"AF_MAX_M = 30;", b"AF_MAX_M = " + value + b";")
            motion.write_bytes(local)
            report = self.run_tool("engine_sync.py", project).stdout
            self.assertIn("0 files changed", report)
            self.assertIn(f"Warning: src/motion.ts AF_MAX_M = {value.decode()} and tools/depthgrid.py MAXD = 90", report)
            self.assertEqual(motion.read_bytes(), local)

    def test_sync_reads_focus_numbers_outside_comments(self):
        project = self.make_project("remotion")
        motion = project / "src/motion.ts"
        starter = motion.read_bytes()
        grid = project / "tools/depthgrid.py"
        depth = grid.read_bytes()
        for line, number, reach in [
            (b"export const AF_MAX_M: number = 75 /* street */;", b"75", b"75.0"),
            (b"let AF_MAX_M = 1_00; // long walk", b"1_00", b"100"),
            (b"const AF_MAX_M = 75 /* street */;", b"75", b"75"),
            (b"const AF_MAX_M = 1_00;", b"1_00", b"100"),
            (b"// const AF_MAX_M = 8;\r\n/*\r\nconst AF_MAX_M = 10;\r\n*/\r\nconst AF_MAX_M = 75;", b"75", b"75"),
        ]:
            with self.subTest(line=line):
                motion.write_bytes(line + b"\r\n")
                grid.write_bytes(depth.replace(b"MAXD = 30.0", b"MAXD = " + reach))
                report = self.run_tool("engine_sync.py", project).stdout
                self.assertIn("Kept src/motion.ts AF_MAX_M = " + number.decode(), report)
                self.assertNotIn("Warning", report)
                self.assertEqual(motion.read_bytes(), starter.replace(b"AF_MAX_M = 30;", b"AF_MAX_M = " + number + b";"))

    def test_sync_keeps_a_focus_expression_verbatim_and_updates_the_rest(self):
        project = self.make_project("playcanvas")
        motion = project / "src/motion.ts"
        starter = motion.read_bytes()
        line = b"  const AF_MAX_M: number = 30 * 2;  // custom range\r\n"
        local = b"// old engine\r\n" + line
        motion.write_bytes(local)
        expected = b"".join(line if b"const AF_MAX_M" in row else row for row in starter.splitlines(True))
        for args in (["--dry-run"], []):
            report = self.run_tool("engine_sync.py", project, *args).stdout
            self.assertRegex(report, r"Kept .*AF_MAX_M.*verbatim")
            self.assertNotIn("disagree", report)
            self.assertEqual(motion.read_bytes(), local if args else expected)
        self.assertIn("0 files changed", self.run_tool("engine_sync.py", project).stdout)

    def test_refused_sync_leaves_earlier_files_untouched(self):
        project = self.make_project("remotion")
        manifest = project / "package.json"
        old = manifest.read_bytes() + b"\n"
        manifest.write_bytes(old)
        script = project / "scripts/fxcheck.mts"
        script.write_bytes(b"old script")
        # A broken starter must be detected before installing even its package.json.
        starter = self.folder / "starter"
        (starter / "core/src").mkdir(parents=True)
        (starter / "core/scripts").mkdir()
        (starter / "core/package.json").write_bytes(b"{}")
        (starter / "core/scripts/fxcheck.mts").write_bytes(b"new script")
        (starter / "core/src/motion.ts").write_bytes(b"// missing setting\n")
        report = self.run_code("""import engine_sync
from pathlib import Path
engine_sync.ROOT = Path(sys.argv[3])
try:
    engine_sync.sync(Path(sys.argv[2]).resolve(), False)
except ValueError as exc:
    print(exc)
""", project, starter)
        self.assertIn("Cannot find AF_MAX_M", report)
        self.assertEqual(manifest.read_bytes(), old)
        self.assertEqual(script.read_bytes(), b"old script")

    def test_sync_detects_a_blocked_destination_before_writing(self):
        manifest = self.folder / "package.json"
        original = b'{"dependencies": {"remotion": "*"}}'
        manifest.write_bytes(original)
        (self.folder / "scripts").write_bytes(b"file in place of a directory")
        for args in (["--dry-run"], []):
            with self.subTest(args=args):
                result = self.run_tool("engine_sync.py", self.folder, *args, check=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("scripts", result.stderr)
                self.assertEqual(manifest.read_bytes(), original)
                self.assertFalse((self.folder / "package-lock.json").exists())

    def test_sync_preserves_graphics_and_adds_missing_place_sheet(self):
        project = self.make_project("remotion")
        items = project / "src/gfxItems.ts"
        place = project / "src/place.json"
        starter = items.read_bytes()
        sentinel = b"    // gfx-add: new entries go above this line"
        self.assertEqual(starter.count(sentinel), 1)
        authored = starter.replace(sentinel, b'    { ...EXAMPLE[0], name: "stationSign" },')
        self.assertNotEqual(authored, starter)
        items.write_bytes(authored)
        place.unlink(missing_ok=True)
        output = self.run_tool("engine_sync.py", project).stdout
        self.assertIn("Add this line inside items: [ in src/gfxItems.ts:\n"
                      "    // gfx-add: new entries go above this line\nthen rerun\n", output)
        self.assertEqual(items.read_bytes(), authored)
        self.assertEqual(json.loads(place.read_bytes()), {"name": "", "measured": None})

        local_sheet = b'{ "name": "Station", "measured": null }\r\n'
        place.write_bytes(local_sheet)
        items.unlink()
        self.run_tool("engine_sync.py", project)
        self.assertEqual(place.read_bytes(), local_sheet)
        self.assertEqual(items.read_bytes(), (ROOT / "core/src/gfxItems.ts").read_bytes())

    def test_upgrade_keeps_original_graphics_type_safe_and_explains_new_fields(self):
        project = self.make_project("remotion")
        items = project / "src/gfxItems.ts"
        original = (ROOT / "review/test/fixtures/radix-room/src/gfxItems.ts").read_bytes()
        items.write_bytes(original)
        output = self.run_tool("engine_sync.py", project).stdout
        self.assertEqual(items.read_bytes(), original)
        for field in ("project:", "theme:", "place:"):
            self.assertIn(field, output)
        modules = ROOT / "review/node_modules"
        config = {"compilerOptions": {"strict": True, "noEmit": True, "target": "ES2023", "module": "ESNext",
                  "moduleResolution": "bundler", "allowImportingTsExtensions": True, "resolveJsonModule": True,
                  "skipLibCheck": True, "paths": {"three": [(modules / "@types/three/index.d.ts").as_posix()]}},
                  "files": ["src/gfxItems.ts"]}
        (project / "tsconfig.gfx.json").write_text(json.dumps(config), encoding="utf-8")
        result = subprocess.run(["node", modules / "typescript/bin/tsc", "-p", "tsconfig.gfx.json"],
                                cwd=project, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_adapter_fallback_and_package_names(self):
        project = self.make_project("playcanvas")
        (project / "ENGINE.md").unlink()
        manifest = project / "package.json"
        data = json.loads(manifest.read_bytes())
        data.update(name="custom-film", version="0.0.0")
        manifest.write_text(json.dumps(data), encoding="utf-8")
        output = self.run_tool("engine_sync.py", project).stdout.splitlines()
        self.assertIn("npm install", output[-1])
        self.assertEqual(json.loads(manifest.read_bytes())["name"], "custom-film")
        lock = json.loads((project / "package-lock.json").read_bytes())
        self.assertEqual(lock["name"], "custom-film")
        self.assertEqual(lock["packages"][""]["name"], "custom-film")
        self.assertTrue((project / "ENGINE.md").read_text(encoding="utf-8").startswith("# Engine: PlayCanvas"))

    def ignored(self, project, path):
        """Whether git ignores `path` in the project (made a repository here; the path need not exist)."""
        if not (project / ".git").is_dir():
            subprocess.run(["git", "init", "-q"], cwd=project, check=True, capture_output=True, timeout=30)
        result = subprocess.run(["git", "check-ignore", "-q", "--no-index", path], cwd=project,
                                capture_output=True, text=True, timeout=30)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        return result.returncode == 0

    # A screen's frames are the user's own footage (tools/screenframes.py): never committed, in any engine.
    SCREEN_FILES = ("public/screens/clip/00000.jpg", "public/screens/clip/manifest.json",
                    "public/screens/.clip.partial/00000.jpg")

    def test_a_new_project_ignores_screen_footage(self):
        for engine in ("remotion", "hyperframes", "playcanvas"):
            with self.subTest(engine=engine):
                project = self.make_project(engine)
                for path in self.SCREEN_FILES:
                    self.assertTrue(self.ignored(project, path), f"{engine}: {path} is not ignored")
                for path in ("src/gfxItems.ts", "src/blocking.ts", "tools/screenframes.py", "src/screens/x.ts"):
                    self.assertFalse(self.ignored(project, path), f"{engine}: {path} is ignored")

    def test_sync_brings_the_screen_footage_ignore(self):
        project = self.make_project("hyperframes")
        gitignore = project / ".gitignore"
        before = "\n".join(line for line in gitignore.read_text(encoding="utf-8").splitlines() if "screens" not in line)
        gitignore.write_text(before + "\n", encoding="utf-8")
        self.assertFalse(self.ignored(project, self.SCREEN_FILES[0]))
        self.assertIn(".gitignore", self.run_tool("engine_sync.py", project).stdout.splitlines())
        for path in self.SCREEN_FILES:
            self.assertTrue(self.ignored(project, path), path)

    def test_a_project_ignores_logos(self):
        """A figure's logo is the user's own picture (gfx-add --logo): never committed, in a new project or an updated one."""
        logo = "public/logos/note1-gather.png"
        for engine in ("remotion", "hyperframes", "playcanvas"):
            with self.subTest(engine=engine):
                self.assertTrue(self.ignored(self.make_project(engine), logo))
        project = self.folder / "Remotion"
        gitignore = project / ".gitignore"
        gitignore.write_text("\n".join(line for line in gitignore.read_text(encoding="utf-8").splitlines() if "logos" not in line) + "\n",
                             encoding="utf-8")
        self.assertFalse(self.ignored(project, logo))
        self.run_tool("engine_sync.py", project)
        self.assertTrue(self.ignored(project, logo))

    def test_unknown_adapter(self):
        result = self.run_tool("engine_sync.py", self.folder, check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("adapter", result.stderr.lower())
        self.assertEqual(list(self.folder.iterdir()), [self.ply])

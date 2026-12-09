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
        self.assertEqual(set(preview[:-1]), {"src/phone.ts", tarball.relative_to(project).as_posix()})
        self.assertIn("2", preview[-1])
        self.assertEqual(phone.read_bytes(), edited)
        self.assertFalse(tarball.exists())
        output = self.run_tool("engine_sync.py", project).stdout.splitlines()
        self.assertEqual(output[:-1], preview[:-1])
        self.assertEqual(phone.read_bytes(), original)
        self.assertTrue(tarball.is_file())
        for path in protected:
            self.assertEqual((project / path).read_bytes(), b"Keep this edit.\n")
        second = self.run_tool("engine_sync.py", project).stdout.splitlines()
        self.assertEqual(len(second), 1)
        self.assertIn("0", second[0])
        self.assertEqual((project / "tsconfig.json").stat().st_mtime_ns, stamp)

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

    def test_unknown_adapter(self):
        result = self.run_tool("engine_sync.py", self.folder, check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("adapter", result.stderr.lower())
        self.assertEqual(list(self.folder.iterdir()), [self.ply])

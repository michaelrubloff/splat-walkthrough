import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import new_scan  # noqa: E402


PLY_A = b"ply\nformat ascii 1.0\nelement vertex 0\ncomment scan-a\nend_header\n"
PLY_B_DIFF_SIZE = b"ply\nformat ascii 1.0\nelement vertex 1\ncomment scan-b-longer\nend_header\n0 0 0\n"
PLY_B_SAME_SIZE = b"ply\nformat ascii 1.0\nelement vertex 0\ncomment scan-b\nend_header\n"


class NewScanHelperTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def test_same_ply_compares_size_and_content(self):
        a = self.folder / "a.ply"
        a_copy = self.folder / "a_copy.ply"
        b_same_size = self.folder / "b_same_size.ply"
        b_diff_size = self.folder / "b_diff_size.ply"
        a.write_bytes(PLY_A)
        a_copy.write_bytes(PLY_A)
        b_same_size.write_bytes(PLY_B_SAME_SIZE)
        b_diff_size.write_bytes(PLY_B_DIFF_SIZE)

        self.assertTrue(new_scan.same_ply(a, a))
        self.assertTrue(new_scan.same_ply(a, a_copy))
        self.assertFalse(new_scan.same_ply(a, b_same_size))
        self.assertFalse(new_scan.same_ply(a, b_diff_size))
        self.assertFalse(new_scan.same_ply(a, self.folder / "missing.ply"))

    def test_same_ply_head_and_tail_sampling_for_large_files(self):
        base = b"HEAD" * 8 + b"M" * 64 + b"TAIL" * 8
        diff_head = b"XXXX" + base[4:]
        diff_tail = base[:-4] + b"YYYY"
        f1 = self.folder / "large1.ply"
        f2 = self.folder / "large2.ply"
        f3 = self.folder / "large_head.ply"
        f4 = self.folder / "large_tail.ply"
        f1.write_bytes(base)
        f2.write_bytes(base)
        f3.write_bytes(diff_head)
        f4.write_bytes(diff_tail)

        self.assertTrue(new_scan.same_ply(f1, f2, chunk_bytes=16))
        self.assertFalse(new_scan.same_ply(f1, f3, chunk_bytes=16))
        self.assertFalse(new_scan.same_ply(f1, f4, chunk_bytes=16))

    def test_preserve_scene_json_updates_ply_only_when_needed(self):
        ply_a = self.folder / "scan_a.ply"
        ply_copy = self.folder / "scan_a_copy.ply"
        ply_a.write_bytes(PLY_A)
        ply_copy.write_bytes(PLY_A)

        src_scene = self.folder / "src_scene.json"
        dest_same = self.folder / "dest_same.json"
        dest_copy = self.folder / "dest_copy.json"
        raw = json.dumps({
            "ply": new_scan.fwd(str(ply_a)),
            "scale": 1.35,
            "flipX": True,
            "rot": [0.01, -0.02, 0.03],
            "floor": -0.42,
            "room": {"C": [1.5, -2.0], "A": [0, 1], "N": [-1, 0], "note": "entry wall"},
        }, indent=2) + "\n"
        src_scene.write_text(raw, encoding="utf-8")

        new_scan.preserve_scene_json(str(src_scene), str(dest_same), str(ply_a))
        self.assertEqual(dest_same.read_text(encoding="utf-8"), raw)

        new_scan.preserve_scene_json(str(src_scene), str(dest_copy), str(ply_copy))
        updated = json.loads(dest_copy.read_text(encoding="utf-8"))
        self.assertEqual(updated["ply"], new_scan.fwd(str(ply_copy)))
        self.assertEqual(updated["scale"], 1.35)
        self.assertEqual(updated["flipX"], True)
        self.assertEqual(updated["rot"], [0.01, -0.02, 0.03])
        self.assertEqual(updated["floor"], -0.42)
        self.assertEqual(updated["room"]["note"], "entry wall")


class NewScanFromTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.ply_a = self.folder / "scan_a.ply"
        self.ply_a.write_bytes(PLY_A)

    def run_new_scan(self, *args):
        result = subprocess.run(
            [sys.executable, "-I", ROOT / "tools" / "new_scan.py", *args],
            text=True,
            capture_output=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def test_generated_project_typechecks(self):
        review = ROOT / "review"
        tsc = review / "node_modules/typescript/bin/tsc"
        if not tsc.is_file():
            self.skipTest("install review dependencies to type-check a generated project")
        # HyperFrames and review share the packages needed by tsc. A child project resolves those directly.
        with tempfile.TemporaryDirectory(dir=review) as temp:
            ply = Path(temp) / "scan.ply"
            ply.write_bytes(PLY_A)
            self.run_new_scan("--name", "Typecheck", "--engine", "hyperframes", "--ply", ply)
            result = subprocess.run(["node", tsc, "--noEmit"], cwd=ply.parent / "Typecheck",
                                    text=True, capture_output=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            # A film made before RANDOM_DRAWS gets this motion.ts from tools/engine_sync.py with its own blocking.ts.
            blocking = ply.parent / "Typecheck" / "src" / "blocking.ts"
            text = blocking.read_text(encoding="utf-8")
            older = "".join(line for line in text.splitlines(keepends=True) if "RANDOM_DRAWS" not in line)
            self.assertNotEqual(older, text)
            blocking.write_text(older, encoding="utf-8")
            result = subprocess.run(["node", tsc, "--noEmit"], cwd=ply.parent / "Typecheck",
                                    text=True, capture_output=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_generated_playcanvas_project_typechecks(self):
        adapter = ROOT / "adapters" / "playcanvas"
        tsc = adapter / "node_modules/typescript/bin/tsc"
        if not tsc.is_file():
            self.skipTest("install the PlayCanvas adapter's dependencies to type-check a PlayCanvas project")
        # A child folder of the adapter resolves the adapter's node_modules (playcanvas, three, @types/node).
        with tempfile.TemporaryDirectory(dir=adapter) as temp:
            ply = Path(temp) / "scan.ply"
            ply.write_bytes(PLY_A)
            self.run_new_scan("--name", "Typecheck", "--engine", "playcanvas", "--ply", ply)
            result = subprocess.run(["node", tsc, "--noEmit"], cwd=ply.parent / "Typecheck",
                                    text=True, capture_output=True, timeout=120)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_readme_sends_lessons_where_the_retro_says(self):
        # stages/6-retro.md step 1 decides where a lesson goes (lessons/my-lessons.md unless the copy is the
        # maintainer's); the README must not send it to the shipped lessons.md
        self.run_new_scan("--name", "Lessons", "--engine", "remotion", "--ply", self.ply_a)
        readme = (self.folder / "Lessons" / "README.md").read_text(encoding="utf-8")
        self.assertIn("`stages/6-retro.md` step 1", readme)
        self.assertNotRegex(readme, r"(?<![\w/-])lessons\.md")

    def make_calibrated_source(self):
        self.run_new_scan("--name", "Source", "--engine", "remotion", "--ply", self.ply_a)
        src = self.folder / "Source"
        scene = {
            "ply": new_scan.fwd(str(self.ply_a)),
            "scale": 1.24,
            "flipX": True,
            "rot": [0.012, 0.0, -0.008],
            "floor": -0.35,
            "room": {"C": [1.0, 2.0], "A": [0, 1], "N": [-1, 0], "note": "calibrated"},
        }
        (src / "src/scene.json").write_text(json.dumps(scene, indent=2) + "\n", encoding="utf-8")
        generated = {
            "afdepth.json": json.dumps({"fps": 30, "frames": 3, "checksum": 12.34, "depth": [2.5, 2.6, 2.7]}),
            "floor.json": json.dumps({"res": 0.05, "x0": -1.0, "z0": -1.0, "nx": 2, "nz": 1, "h": [0.0, 0.18]}),
            "floors.json": json.dumps([None, {"res": 0.05, "x0": 0, "z0": 0, "nx": 1, "nz": 1, "h": [0.2]}]),
            "exposure.json": json.dumps({"ev": [0.1, 0.05, 0.0], "wb": [[1.01, 1.0, 0.99]] * 3}),
            "survey.json": json.dumps([{"x": 1.0, "z": 2.0, "h": 1.5, "yaw": 45.0, "pitch": -6.0, "hfov": 84.0}]),
        }
        for filename, content in generated.items():
            (src / "src/generated" / filename).write_text(content, encoding="utf-8")
        return src, scene, generated

    def test_from_same_scan_keeps_calibration_and_generated(self):
        src, scene, generated = self.make_calibrated_source()
        result = self.run_new_scan("--name", "SameScan", "--from", src, "--ply", self.ply_a)
        dest = self.folder / "SameScan"

        self.assertNotIn("WARNING:", result.stdout)
        self.assertIn("same scan as 'Source'", result.stdout)
        self.assertEqual(json.loads((dest / "src/scene.json").read_text(encoding="utf-8")), scene)
        for filename, content in generated.items():
            self.assertEqual((dest / "src/generated" / filename).read_text(encoding="utf-8"), content)
        self.assertIn("# SameScan:", (dest / "README.md").read_text(encoding="utf-8"))
        self.assertIn("# SameScan:", (dest / "STATE.md").read_text(encoding="utf-8"))

    def test_from_copied_identical_scan_keeps_calibration_and_updates_ply_path(self):
        src, scene, generated = self.make_calibrated_source()
        ply_copy = self.folder / "scan_a_copy.ply"
        ply_copy.write_bytes(PLY_A)

        result = self.run_new_scan("--name", "SameContent", "--from", src, "--ply", ply_copy)
        dest = self.folder / "SameContent"

        self.assertNotIn("WARNING:", result.stdout)
        copied_scene = json.loads((dest / "src/scene.json").read_text(encoding="utf-8"))
        expected_scene = dict(scene, ply=new_scan.fwd(str(ply_copy)))
        self.assertEqual(copied_scene, expected_scene)
        for filename, content in generated.items():
            self.assertEqual((dest / "src/generated" / filename).read_text(encoding="utf-8"), content)

    def test_from_different_scan_writes_placeholders_and_warns(self):
        src, _, _ = self.make_calibrated_source()
        cases = [
            ("DiffSize", "scan_b_size.ply", PLY_B_DIFF_SIZE),
            ("DiffBytes", "scan_b_bytes.ply", PLY_B_SAME_SIZE),
        ]
        for project_name, ply_name, payload in cases:
            with self.subTest(case=project_name):
                ply_b = self.folder / ply_name
                ply_b.write_bytes(payload)
                result = self.run_new_scan("--name", project_name, "--from", src, "--ply", ply_b)
                dest = self.folder / project_name

                self.assertIn("WARNING:", result.stdout)
                self.assertIn("src/scene.json", result.stdout)
                self.assertIn("afdepth.json", result.stdout)

                dest_scene = json.loads((dest / "src/scene.json").read_text(encoding="utf-8"))
                self.assertIn("TODO", dest_scene)
                self.assertEqual(dest_scene["ply"], new_scan.fwd(str(ply_b)))
                self.assertEqual(dest_scene["scale"], 1.0)
                self.assertEqual(dest_scene["flipX"], False)
                self.assertEqual(dest_scene["rot"], [0, 0, 0])
                self.assertEqual(dest_scene["floor"], 0)

                for filename, placeholder in new_scan.GENERATED_PLACEHOLDERS.items():
                    self.assertEqual((dest / "src/generated" / filename).read_text(encoding="utf-8"), placeholder)


if __name__ == "__main__":
    unittest.main()

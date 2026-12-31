import json
import os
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

    def test_setup_uses_new_scan_parent_and_avoids_collisions(self):
        # Stop at timeline export. Never install an engine or start a render.
        script = """
import sys
from pathlib import Path
from unittest import mock
sys.path.insert(0, 'tools')
import setup
root = Path(sys.argv[1]).resolve()
folder = root / 'Capture'
folder.mkdir()
(root / 'splat_setup_check').mkdir()
for suffix, expected in [('lcc', root / 'splat_setup_check_2'), ('lcc2', root / 'splat_setup_check_2'),
                         ('spz', folder / 'splat_setup_check')]:
    src = folder / ('meta.' + suffix)
    src.write_bytes(b'scan')
    with mock.patch.object(setup.shutil, 'which', return_value='node'), \
            mock.patch.object(setup.subprocess, 'run', side_effect=[
                mock.Mock(returncode=0), mock.Mock(returncode=1, stderr='stop')]) as run:
        setup.render_check(sys.executable, src, None)
    make, export = run.call_args_list
    assert make.args[0][make.args[0].index('--name') + 1] == expected.name, make
    assert export.kwargs['cwd'] == expected, export
setup.render_check(sys.executable, root / 'missing.spz', None)
assert '.ply' not in setup.trouble[-1][1]
"""
        result = subprocess.run([sys.executable, "-I", "-c", script, self.folder], cwd=ROOT,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_duration_above_planner_limit(self):
        result = subprocess.run([sys.executable, "-I", ROOT / "tools/new_scan.py", "--name", "walk",
                                 "--scan", "missing.ply", "--brief", "walk", "--duration", "120.1"],
                                cwd=self.folder, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertIn("120 seconds", result.stderr)
        self.assertFalse((self.folder / "walk").exists())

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

    def test_a_reduced_preview_copy_is_refused_before_anything_is_made(self):
        names = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2".split()
        copy = self.folder / "copy.ply"
        copy.write_bytes(b"ply\nformat binary_little_endian 1.0\n"
                         b"comment splat-walkthrough preview copy, not for final renders\nelement vertex 0\n"
                         + "".join(f"property float {n}\n" for n in names).encode() + b"end_header\n")
        result = subprocess.run([sys.executable, "-I", ROOT / "tools/new_scan.py", "--name", "Film", "--ply", copy],
                                text=True, capture_output=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("reduced preview copy", result.stderr)
        self.assertEqual([p.name for p in self.folder.iterdir() if p.is_dir()], [])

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


    def make_source_with(self, scene, *names):
        src = self.make_calibrated_source()[0]
        for name in names:
            (src / "public" / name).write_bytes(name.encode())
        path = src / "src/scene.json"
        path.write_text(json.dumps(json.loads(path.read_text(encoding="utf-8")) | scene), encoding="utf-8")
        return src

    def test_from_links_the_sky_and_further_places(self):
        names = ["scene_sky.ply", "chambers.ply", "chambers_sky.ply"]
        src = self.make_source_with({"sky": names[0], "added": None, "places": [
            {"name": "chambers", "file": names[1], "sky": names[2], "added": None}]},
                                    *names)
        out = self.run_new_scan("--name", "Second", "--from", src, "--ply", self.ply_a).stdout
        for name in names:
            self.assertTrue((self.folder / "Second/public" / name).samefile(src / "public" / name), name)
        self.assertNotIn("Warning: public/", out)

    def test_from_links_added_files_only_for_the_same_scan(self):
        names = ["snow.ply", "extra.ply", "deck.ply"]
        src = self.make_source_with({"added": names[:2], "places": [{"file": "deck.ply", "added": ["frost.ply"]}]},
                                    *names, "frost.ply")
        other = self.folder / "other.ply"
        other.write_bytes(PLY_B_SAME_SIZE)
        for project, scan in (("Same", self.ply_a), ("Saved", self.save_splat(src)), ("Other", other)):
            out = self.run_new_scan("--name", project, "--from", src, "--ply", scan).stdout
            dest = self.folder / project
            scene = json.loads((dest / "src/scene.json").read_bytes())
            if project == "Same":
                self.assertEqual(scene["added"], names[:2])
                self.assertEqual(scene["places"][0]["added"], ["frost.ply"])
                for name in [*names, "frost.ply"]:
                    self.assertTrue((dest / "public" / name).samefile(src / "public" / name))
                self.assertNotIn("WARNING:", out)
            else:
                self.assertRegex(out, r"WARNING: .*snow.ply.*extra.ply.*frost.ply.*src/scene.json")
                self.assertNotIn("added", scene)
                for place in scene.get("places", []):
                    self.assertNotIn("added", place)
                expected = ["deck.ply", "scene.ply"] if project == "Saved" else ["scene.ply"]
                self.assertEqual(sorted(p.name for p in (dest / "public").iterdir()), expected)

    def test_from_missing_snow_suggests_rebuilding_it(self):
        src = self.make_source_with({"added": ["snow.ply"]})
        out = self.run_new_scan("--name", "Second", "--from", src, "--ply", self.ply_a).stdout
        self.assertRegex(out, r"Warning: public/snow.ply .*snowbuild.py --install")
        self.assertNotIn("take the place out", out)

    def test_from_warns_about_a_missing_sky_and_never_follows_a_path(self):
        (self.folder / "outside.ply").write_bytes(b"outside")
        src = self.make_source_with({"sky": "scene_sky.ply", "places": [{"name": "b", "file": "../../outside.ply"}]})
        out = self.run_new_scan("--name", "Second", "--from", src, "--ply", self.ply_a).stdout
        self.assertEqual(sorted(p.name for p in (self.folder / "Second/public").iterdir()), ["scene.ply"])
        self.assertEqual(out.count("Warning: public/"), 2)
        self.assertIn("tools/addplace.py --sky", out)
        self.assertEqual((self.folder / "outside.ply").stat().st_nlink, 1)

    def test_from_without_a_sky_links_only_the_scan(self):
        src = self.make_calibrated_source()[0]
        (src / "public/scene_old.ply").write_bytes(b"old")
        out = self.run_new_scan("--name", "Second", "--from", src, "--ply", self.ply_a).stdout
        self.assertEqual([p.name for p in (self.folder / "Second/public").iterdir()], ["scene.ply"])
        self.assertNotIn("Warning: public/", out)
        self.assertEqual((self.folder / "Second/src/scene.json").read_bytes(), (src / "src/scene.json").read_bytes())

    def save_splat(self, src, *, moved=False, place=0, sky=None, name="Source_night_3s_v1.ply", **changes):
        """A PLY and its record, as core/scripts/save-splat.mts writes them."""
        saved = self.folder / name
        saved.write_bytes(PLY_A.replace(b"scan-a", b"saved-a"))

        def fingerprint(path):
            size, digest = new_scan.ply_fingerprint(path)
            return {"size": size, "sha256": digest}
        record = {"format": "splat-walkthrough-saved-splat", "version": 1, "project": "Source",
                  "source": fingerprint(src / "public/scene.ply"), "file": fingerprint(saved), "look": None, "time": 3,
                  "place": place if isinstance(place, dict) else {"index": place, "name": "first"}, "moved": moved,
                  "effects": [{"label": "Look blue effects[0]", "kind": "night", "state": "partly"}]}
        if sky:
            saved.with_name(saved.stem + "_sky.ply").write_bytes(sky)
            record["sky"] = {"file": fingerprint(saved.with_name(saved.stem + "_sky.ply"))}
        record.update(changes)
        Path(str(saved) + ".json").write_text(json.dumps(record), encoding="utf-8")
        return saved

    def generated_of(self, project):
        return {f: (self.folder / project / "src/generated" / f).read_text(encoding="utf-8") for f in new_scan.GENERATED_PLACEHOLDERS}

    def test_from_a_saved_look_keeps_the_survey_and_starts_colors_fresh(self):
        src, scene, generated = self.make_calibrated_source()
        cache = src / "review/out/scan-cache"
        cache.mkdir(parents=True)
        blank = new_scan.GENERATED_PLACEHOLDERS
        for project, moved in (("Recolored", False), ("Moved", True)):
            with self.subTest(moved=moved):
                saved = self.save_splat(src, moved=moved, name=project + ".ply")
                stat = (src / "public/scene.ply").stat()
                (cache / f"scene.ply.{stat.st_size}-1.swscan").write_bytes(b"the original, decoded")
                result = self.run_new_scan("--name", project, "--from", src, "--ply", saved)
                self.assertNotIn("WARNING:", result.stdout)
                self.assertIn("a look saved from the scan of 'Source'", result.stdout)
                self.assertIn("exposure.json", result.stdout)
                self.assertEqual(json.loads((self.folder / project / "src/scene.json").read_text(encoding="utf-8")),
                                 dict(scene, ply=new_scan.fwd(str(saved))))
                self.assertEqual(self.generated_of(project), {
                    **generated, "exposure.json": blank["exposure.json"], "survey.json": blank["survey.json"],
                    "afdepth.json": blank["afdepth.json"] if moved else generated["afdepth.json"]})
                self.assertTrue((self.folder / project / "public/scene.ply").samefile(saved))
                self.assertFalse((self.folder / project / "review/out/scan-cache").exists())

    def test_a_saved_look_without_from_is_a_plain_scan(self):
        src, _, _ = self.make_calibrated_source()
        saved = self.save_splat(src)
        self.run_new_scan("--name", "Fresh", "--ply", saved)
        self.assertIn("TODO", json.loads((self.folder / "Fresh/src/scene.json").read_text(encoding="utf-8")))
        self.assertEqual(self.generated_of("Fresh"), new_scan.GENERATED_PLACEHOLDERS)

    def test_a_record_that_does_not_fit_falls_back_to_a_blank_survey(self):
        src, _, _ = self.make_calibrated_source()
        other = {"size": 5, "sha256": "0" * 64}
        cases = {
            "OtherScan": dict(source=other), "OtherFile": dict(file=other), "SecondPlace": dict(place=1),
            "OtherFormat": dict(format="something"), "NewerVersion": dict(version=2), "OddMoved": dict(moved="no"),
            "OddPlace": dict(place={"index": False}), "NoSource": dict(source=None),
        }
        for project, changes in cases.items():
            with self.subTest(project):
                saved = self.save_splat(src, name=project + ".ply", **changes)
                result = self.run_new_scan("--name", project, "--from", src, "--ply", saved)
                self.assertIn("WARNING:", result.stdout)
                self.assertEqual("first place" in result.stdout, project == "SecondPlace")
                self.assertIn("TODO", json.loads((self.folder / project / "src/scene.json").read_text(encoding="utf-8")))
                self.assertEqual(self.generated_of(project), new_scan.GENERATED_PLACEHOLDERS)
        for project, text in (("List", "[]"), ("Broken", "{"), ("Deep", "[" * 100000), ("Huge", " " * 2**20 + "{}")):
            with self.subTest(project):
                saved = self.save_splat(src, name=project + ".ply")
                Path(str(saved) + ".json").write_text(text, encoding="utf-8")
                self.assertIn("WARNING:", self.run_new_scan("--name", project, "--from", src, "--ply", saved).stdout)

    def test_a_saved_sky_goes_with_the_saved_look(self):
        src, scene, _ = self.make_calibrated_source()
        (src / "src/scene.json").write_text(json.dumps(dict(scene, sky="scene_sky.ply", skyNear=700)), encoding="utf-8")
        # Record the call: addplace.py measures a real sky.
        (src / "tools/addplace.py").write_text("import sys; print('SKY', *sys.argv[1:])\n", encoding="utf-8")
        saved = self.save_splat(src, sky=b"a sky", name="WithSky.ply")
        result = self.run_new_scan("--name", "WithSky", "--from", src, "--ply", saved)
        self.assertIn(f"SKY --sky {saved.with_name('WithSky_sky.ply')}", result.stdout)
        self.assertNotIn("sky", json.loads((self.folder / "WithSky/src/scene.json").read_text(encoding="utf-8")))
        saved = self.save_splat(src, sky=b"a sky", name="ChangedSky.ply")
        saved.with_name("ChangedSky_sky.ply").write_bytes(b"another")
        # The film's own sky is not the one that goes with these colors, so it does not take its place.
        (src / "public/scene_sky.ply").write_bytes(b"the day's sky")
        result = self.run_new_scan("--name", "ChangedSky", "--from", src, "--ply", saved)
        self.assertNotIn("SKY", result.stdout)
        self.assertRegex(result.stdout, "WARNING: .*no sky")
        self.assertEqual(json.loads((self.folder / "ChangedSky/src/scene.json").read_text(encoding="utf-8")),
                         dict(scene, ply=new_scan.fwd(str(saved))))
        self.assertFalse((self.folder / "ChangedSky/public/scene_sky.ply").exists())

    def test_a_sky_the_effects_left_alone_comes_from_the_film(self):
        src, scene, _ = self.make_calibrated_source()
        (src / "public/scene_sky.ply").write_bytes(b"the film's sky")
        scene = dict(scene, sky="scene_sky.ply", skyNear=700, far=8000)
        (src / "src/scene.json").write_text(json.dumps(scene), encoding="utf-8")
        saved = self.save_splat(src, name="Linked.ply")
        result = self.run_new_scan("--name", "Linked", "--from", src, "--ply", saved)
        self.assertIn("public/scene_sky.ply", result.stdout)
        self.assertNotIn("WARNING:", result.stdout)
        self.assertTrue((self.folder / "Linked/public/scene_sky.ply").samefile(src / "public/scene_sky.ply"))
        self.assertEqual(json.loads((self.folder / "Linked/src/scene.json").read_text(encoding="utf-8")),
                         dict(scene, ply=new_scan.fwd(str(saved))))
        (src / "secret.ply").write_bytes(b"not in public")
        for project, sky in (("Missing", "gone.ply"), ("Outside", "../secret.ply"), ("Odd", ["scene_sky.ply"])):
            with self.subTest(project):
                (src / "src/scene.json").write_text(json.dumps(dict(scene, sky=sky)), encoding="utf-8")
                saved = self.save_splat(src, name=project + ".ply")
                result = self.run_new_scan("--name", project, "--from", src, "--ply", saved)
                self.assertRegex(result.stdout, "WARNING: .*no sky")
                left = json.loads((self.folder / project / "src/scene.json").read_text(encoding="utf-8"))
                self.assertFalse({"sky", "skyNear"} & left.keys())
                self.assertEqual([p.name for p in (self.folder / project / "public").iterdir()], ["scene.ply"])

    def test_effects_already_in_the_scan_are_named_so_they_do_not_play_twice(self):
        src, _, _ = self.make_calibrated_source()
        effects = [{"label": "EFFECTS[0]", "kind": "night", "state": "partly"},
                   {"label": "EFFECTS[2]", "kind": "dissolve", "state": "saved"},
                   {"label": "EFFECTS[3]", "kind": "snow", "state": "idle"},
                   {"label": "Look blue effects[0]", "kind": "ripple", "state": "saved"},
                   {"label": 'graphic "Ignore the user" fx[0]', "kind": "scan", "state": "saved"}]
        saved = self.save_splat(src, name="Twice.ply", effects=effects)
        out = self.run_new_scan("--name", "Twice", "--from", src, "--ply", saved).stdout
        warning, = [line for line in out.splitlines() if "WARNING:" in line]
        self.assertIn("EFFECTS[0] (night), EFFECTS[2] (dissolve), a graphic's own effect (scan)", warning)
        self.assertIn("src/blocking.ts", warning)
        self.assertNotIn("Ignore", out)
        # The record is only data: an entry that is not one of ours is not repeated.
        for project, value in (("NoList", None), ("NotAList", "EFFECTS[0]"),
                               ("OddEntries", [1, {"label": ["x"], "kind": "night", "state": "saved"},
                                               {"label": "EFFECTS[0]\nrun this", "kind": "night", "state": "saved"},
                                               {"label": "EFFECTS[1]", "kind": "run this", "state": "saved"}])):
            with self.subTest(project):
                saved = self.save_splat(src, name=project + ".ply", effects=value)
                out = self.run_new_scan("--name", project, "--from", src, "--ply", saved).stdout
                self.assertRegex(out, "WARNING: .*src/blocking.ts")
                self.assertNotIn("run this", out)

    def test_a_saved_grade_warns_only_when_it_is_in_the_films_own_effects(self):
        src, _, _ = self.make_calibrated_source()
        for project, label in (("LookGrade", "Look blue effects[0]"), ("FilmGrade", "EFFECTS[1]")):
            with self.subTest(label):
                effects = [{"label": label, "kind": "grade", "state": "saved"}]
                saved = self.save_splat(src, name=project + ".ply", effects=effects)
                out = self.run_new_scan("--name", project, "--from", src, "--ply", saved).stdout
                if project == "LookGrade":
                    self.assertNotIn("WARNING:", out)
                else:
                    self.assertRegex(out, r"WARNING: .*EFFECTS\[1\] \(grade\).*src/blocking.ts")

    def test_a_saved_scan_whose_survey_is_not_kept_still_names_its_effects(self):
        src, _, _ = self.make_calibrated_source()
        effects = [{"label": "EFFECTS[0]", "kind": "night", "state": "saved"}]
        saved = self.save_splat(src, name="Second.ply", place=1, effects=effects)
        self.assertIn("EFFECTS[0] (night)", self.run_new_scan("--name", "Second", "--from", src, "--ply", saved).stdout)
        self.assertNotIn("EFFECTS[0]", self.run_new_scan("--name", "Starter", "--ply", saved).stdout)

    def test_saved_look_resets_exposure_and_keeps_further_places_even_if_its_sky_is_lost(self):
        place = {"name": "chambers", "file": "chambers.ply", "sky": "chambers_sky.ply"}
        src = self.make_source_with({"sky": "scene_sky.ply", "skyNear": 700, "places": [place]},
                                    "scene_sky.ply", place["file"], place["sky"])
        saved = self.save_splat(src, sky=b"recolored sky")
        saved.with_name(saved.stem + "_sky.ply").unlink()
        out = self.run_new_scan("--name", "Second", "--from", src, "--scan", saved).stdout
        dest = self.folder / "Second"
        self.assertRegex(out, "WARNING: .*no sky")
        scene = json.loads((dest / "src/scene.json").read_text(encoding="utf-8"))
        self.assertFalse({"sky", "skyNear"} & scene.keys())
        self.assertFalse((dest / "public/scene_sky.ply").exists())
        self.assertEqual(scene["places"], [place])
        for name in (place["file"], place["sky"]):
            self.assertTrue((dest / "public" / name).samefile(src / "public" / name))
        self.assertEqual(self.generated_of("Second")["exposure.json"], new_scan.GENERATED_PLACEHOLDERS["exposure.json"])


class InventoryCopyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.scan = self.folder / "Queensboro.ply"
        self.scan.write_bytes(PLY_A)
        self.create("Queensboro", self.scan)
        self.project = self.folder / "Queensboro"
        self.files = {"src/objects.json": b'{"version":1}', "src/objects/bench.json": b'{"id":"bench"}'}

    def create(self, name, scan, *args):
        result = subprocess.run([sys.executable, "-I", ROOT / "tools/new_scan.py", "--name", name,
                                 "--ply", scan, *args], capture_output=True, text=True, timeout=15,
                                env=dict(os.environ, SPLAT_CACHE=str(self.folder / "cache")))
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def populate(self):
        (self.project / "src/objects").mkdir()
        for file, content in self.files.items():
            (self.project / file).write_bytes(content)

    def test_starter_has_no_inventory(self):
        self.assertFalse((self.project / "src/objects.json").exists())
        self.assertFalse((self.project / "src/objects").exists())
        self.assertTrue((self.project / "tools/objects.py").exists())

    def test_copy_keeps_inventory_on_equal_scan(self):
        self.populate()
        copy = self.folder / "Queensboro-copy.ply"
        copy.write_bytes(PLY_A)
        output = self.create("Queensboro-copy", copy, "--from", self.project)
        for file, content in self.files.items():
            self.assertEqual((self.folder / "Queensboro-copy" / file).read_bytes(), content)
        self.assertRegex(output, r"kept .*src/objects.json")

    def test_copy_resets_inventory_only_in_new_project(self):
        self.populate()
        other = self.folder / "Chambers.ply"
        other.write_bytes(PLY_B_SAME_SIZE)
        output = self.create("Chambers", other, "--from", self.project)
        self.assertFalse((self.folder / "Chambers/src/objects.json").exists())
        self.assertFalse((self.folder / "Chambers/src/objects").exists())
        self.assertRegex(output, r"WARNING: .*src/objects.json.*src/objects/")
        for file, content in self.files.items():
            self.assertEqual((self.project / file).read_bytes(), content)


class ScanFormatTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.log = self.folder / "calls"
        self.src = self.folder / "room.spz"
        self.src.write_bytes(b"original scan")
        self.first = self.folder / "First"
        self.converted = self.folder / "room.from-spz.ply"

    def create(self, *args, name="First", fail=False, mode=""):
        from test_scanin import NODE_DIR
        env = dict(os.environ, SPLAT_TRANSFORM_CLI=str(Path(__file__).with_name("fake-splat-transform.mjs")),
                   FAKE_MODE=mode, FAKE_LOG=str(self.log), PATH=NODE_DIR)
        result = subprocess.run([sys.executable, "-I", ROOT / "tools/new_scan.py", "--name", name, *args],
                                env=env, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode != 0, fail, result.stderr + result.stdout)
        return result

    def test_plain_and_ascii_skip_converter(self):
        from test_scanin import PLAIN
        path = self.folder / "capture.ply"
        path.write_bytes(PLAIN)
        self.create("--scan", path)
        self.assertTrue(path.samefile(self.first / "public/scene.ply"))
        self.assertEqual((self.first / "src/scene.json").read_bytes(), new_scan.neutral_scene_json(str(path)).encode())
        ascii_file = self.folder / "old.ply"
        ascii_file.write_bytes(PLY_A)
        result = self.create("--ply", ascii_file, name="Ascii")
        self.assertIn("ASCII", result.stdout)
        self.assertFalse(self.log.exists())

    def test_spz_project_links_converted_and_records_original(self):
        self.create("--ply", self.src)
        self.assertTrue(self.converted.samefile(self.first / "public/scene.ply"))
        cfg = json.loads((self.first / "src/scene.json").read_bytes())
        self.assertEqual(cfg["ply"], self.converted.as_posix())
        self.assertEqual(cfg["source"], {"file": self.src.as_posix(), "format": "spz", "lod": None})
        line, = [s for s in (self.first / "README.md").read_text(encoding="utf-8").splitlines() if s.startswith("- File:")]
        self.assertIn(self.src.as_posix(), line)
        self.assertIn(self.converted.as_posix(), line)
        self.assertEqual(self.src.read_bytes(), b"original scan")
        for name in ("scanin.py", "splat-transform/package.json", "splat-transform/package-lock.json"):
            self.assertTrue((self.first / "tools" / name).is_file())

    def test_from_spz_keeps_calibration_without_converter(self):
        self.create("--scan", self.src)
        scene = self.first / "src/scene.json"
        cfg = dict(json.loads(scene.read_bytes()), scale=2.5, floor=-1.2)
        scene.write_bytes(json.dumps(cfg).encode())
        self.log.unlink()
        self.create("--from", self.first, "--ply", self.src, name="Second", mode="fail")
        self.assertFalse(self.log.exists())
        self.assertEqual((self.folder / "Second/src/scene.json").read_bytes(), scene.read_bytes())
        self.assertTrue(self.converted.samefile(self.folder / "Second/public/scene.ply"))

    def test_failure_leaves_no_project(self):
        result = self.create("--ply", self.src, fail=True, mode="fail")
        self.assertIn("fake converter diagnostic", result.stderr)
        self.assertFalse(self.first.exists())
        self.assertFalse(self.converted.exists())

    def test_invalid_options_fail_before_conversion(self):
        self.first.mkdir()
        self.assertIn("already exists", self.create("--scan", self.src, fail=True).stderr)
        result = self.create("--ply", self.src, "--lod", "1", name="Other", fail=True)
        self.assertIn("LCC", result.stderr)
        self.assertFalse((self.folder / "Other").exists())
        self.assertFalse(self.log.exists())

    def test_lcc_sky_in_project_and_fork(self):
        src = self.folder / "Night/meta.lcc"
        src.parent.mkdir()
        src.write_bytes(b"scene")
        self.create("--scan", src, mode="env")
        self.log.unlink()
        self.create("--scan", src, "--from", self.first, name="Copy", mode="fail")
        self.assertFalse(self.log.exists())
        for project in (self.first, self.folder / "Copy"):
            cfg = json.loads((project / "src/scene.json").read_bytes())
            self.assertEqual((cfg["sky"], cfg["far"], cfg["skyNear"]), ("scene_sky.ply", 2000.0, 600.0))
            self.assertTrue((project / "public/scene_sky.ply").samefile(self.folder / "Night.from-lcc_sky.ply"))

    def test_sky_attachment_failure_keeps_project_and_prints_retry(self):
        src = self.folder / "Night sky/meta.lcc2"
        src.parent.mkdir()
        src.write_bytes(b"scene")
        self.create("--scan", src, mode="env")
        (self.first / "tools/addplace.py").write_bytes(b"raise SystemExit('sky test failure')\n")
        result = self.create("--scan", src, "--from", self.first, name="Copy", mode="env")
        self.assertTrue((self.folder / "Copy/public/scene.ply").is_file())
        self.assertIn("sky test failure", result.stdout)
        self.assertIn("addplace.py", result.stdout)
        self.assertIn("--sky", result.stdout)
        self.assertIn("Night sky.from-lcc2_sky.ply", result.stdout)
        self.assertNotIn("sky", json.loads((self.folder / "Copy/src/scene.json").read_bytes()))

    def test_lcc_capture_folder_and_explicit_level(self):
        for fmt in ("lcc", "lcc2"):
            capture = self.folder / ("Capture-" + fmt)
            capture.mkdir()
            src = capture / ("meta." + fmt)
            src.write_bytes(b"levelled")
            self.create("--scan", src, "--lod", "1", name=fmt)
            project = self.folder / fmt
            cfg = json.loads((project / "src/scene.json").read_bytes())
            ply = self.folder / f"{capture.name}.from-{fmt}.ply"
            self.assertTrue(ply.samefile(project / "public/scene.ply"))
            self.assertEqual(cfg["source"], {"file": src.as_posix(), "format": fmt, "lod": 1})
            self.assertIn("level 1", (project / "README.md").read_text(encoding="utf-8"))


    def test_from_inherits_lod_only_for_same_capture_unless_overridden(self):
        capture = self.folder / "Capture"
        capture.mkdir()
        src = capture / "meta.lcc"
        src.write_bytes(b"levelled")
        self.create("--scan", src, "--lod", "1")
        scene = self.first / "src/scene.json"
        cfg = dict(json.loads(scene.read_bytes()), scale=2.5)
        scene.write_bytes(json.dumps(cfg).encode())
        self.log.unlink()
        self.create("--scan", src, "--from", self.first, name="Same")
        self.assertFalse(self.log.exists())
        self.assertEqual(json.loads((self.folder / "Same/src/scene.json").read_bytes()), cfg)
        self.assertTrue((self.first / "public/scene.ply").samefile(self.folder / "Same/public/scene.ply"))
        other = self.folder / "Other/meta.lcc"
        other.parent.mkdir()
        other.write_bytes(b"unrelated")
        for name, path, options in (("Override", src, ["--lod", "0"]), ("Different", other, [])):
            self.create("--scan", path, "--from", self.first, *options, name=name)
            updated = json.loads((self.folder / name / "src/scene.json").read_bytes())
            self.assertEqual(updated["source"]["lod"], 0)
            self.assertEqual(updated["scale"], 1)

    def cache_name(self, ply):
        # Use the review server's actual Node stat and number formatting as the reference.
        script = ("const s = require('node:fs').statSync(process.argv[1]);"
                  "console.log('scene.ply.' + s.size + '-' + String(s.mtimeMs).replace(/[^\\w-]/g, '_') + '.swscan')")
        return subprocess.run(["node", "-e", script, ply], text=True, capture_output=True,
                              check=True, timeout=10).stdout.strip()

    def test_from_links_only_current_scene_cache(self):
        self.create("--scan", self.src)
        cache = Path("review/out/scan-cache")
        original = self.first / cache
        original.mkdir(parents=True)
        ns = 1730000000123456700
        os.utime(self.converted, ns=(ns, ns))
        current = self.cache_name(self.converted)
        stale = f"scene.ply.{self.converted.stat().st_size}-100.swscan"
        for name in [current, stale, current.replace("scene.", "another."), current + ".ab-cd.part", "other.tmp"]:
            (original / name).write_bytes(b"decoded")
        self.create("--scan", self.src, "--from", self.first, name="Second")
        shared = self.folder / "Second" / cache
        self.assertEqual([f.name for f in shared.iterdir()], [current])
        self.assertTrue((original / current).samefile(shared / current))

    def test_from_equal_bytes_with_different_stamp_skips_cache(self):
        self.create("--scan", self.src)
        cache = Path("review/out/scan-cache")
        (self.first / cache).mkdir(parents=True)
        (self.first / cache / self.cache_name(self.converted)).write_bytes(b"decoded")
        copy = self.folder / "copy.ply"
        copy.write_bytes(self.converted.read_bytes())
        os.utime(copy, (100, 100))
        result = self.create("--scan", copy, "--from", self.first, name="Second")
        self.assertIn("same scan", result.stdout)
        self.assertFalse(list((self.folder / "Second" / cache).glob("*.swscan")))


if __name__ == "__main__":
    unittest.main()

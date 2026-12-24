import json
import math
import os
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_scanin import FAKE, HEADER, NODE_DIR, PLAIN, ROOT


class AddPlaceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.project = self.folder / "film"
        self.public = self.project / "public"
        self.scene = self.project / "src/scene.json"
        self.log = self.folder / "calls"
        self.capture = self.folder / "room.ply"
        self.capture.write_bytes(PLAIN)
        self.sky = self.folder / "clouds.ply"
        self.sky.write_bytes(HEADER.encode() + struct.pack("<fff44x", 300, 400, 0) * 2)
        for folder in (self.public, self.scene.parent, self.project / "tools"):
            folder.mkdir(parents=True)
        for name in ("addplace.py", "scene.py", "scanin.py"):
            shutil.copyfile(ROOT / "core/tools" / name, self.project / "tools" / name)
        self.scene.write_bytes(b'{"name":"one","scale":2.0}\n')

    def add(self, *args, mode="", fail=False, setup=None):
        env = dict(os.environ, SPLAT_TRANSFORM_CLI=str(FAKE), FAKE_MODE=mode, FAKE_LOG=str(self.log), PATH=NODE_DIR)
        entry = ["tools/addplace.py"]
        if setup:
            prefix = "import sys, os, json, shutil; sys.path.insert(0, 'tools'); import addplace as app\n"
            entry = ["-c", prefix + setup + "\napp.main()"]
        result = subprocess.run([sys.executable, "-I", *entry, *args], cwd=self.project,
                                capture_output=True, text=True, env=env, timeout=12)
        self.assertEqual(result.returncode != 0, fail, result.stdout + result.stderr)
        return result

    def test_plain_place_and_sky_preserve_schema_and_replace_scene(self):
        old = self.folder / "before.json"
        os.link(self.scene, old)
        self.add("room", self.capture, "--sky", self.sky)
        self.assertEqual(old.read_bytes(), b'{"name":"one","scale":2.0}\n')
        self.assertFalse(self.log.exists())
        self.assertTrue(self.capture.samefile(self.public / "room.ply"))
        self.assertTrue(self.sky.samefile(self.public / "room_sky.ply"))
        self.assertEqual(json.loads(self.scene.read_bytes()), {
            "name": "one", "scale": 2.0, "far": 2000.0, "portals": [], "places": [{
                "name": "room", "file": "room.ply", "ply": self.capture.as_posix(), "scale": 1.0,
                "flipX": False, "rot": [0, 0, 0], "floor": 0,
                "room": {"C": [0, 0], "A": [1, 0], "N": [0, 1], "note": "TODO: say what C is, and where A and N point"},
                "sky": "room_sky.ply", "skyNear": 500.0}]})

    def test_converter_store_from_original_skill_and_environment(self):
        skill = self.folder / "skill"
        skill.mkdir()
        (skill / "projects.local.md").write_text("Engines: ~/shared store\n", encoding="utf-8")
        original = self.folder / "original"
        original.mkdir()
        (original / ".forked_from").write_text(str(skill / "core") + "\n", encoding="utf-8")
        (self.project / ".forked_from").write_text(str(original) + "\n", encoding="utf-8")
        setup = """
prepare = app.scanin.prepare
def observe(*args, **kw):
    print('store=', kw.get('store'))
    return prepare(*args, **kw)
app.scanin.prepare = observe
"""
        for name, command, expected in [
            ("first", "os.environ.pop('SPLAT_ENGINES', None)", "~/shared store"),
            ("other", "os.environ['SPLAT_ENGINES'] = 'env-store'", "env-store"),
        ]:
            result = self.add(name, self.capture, "--sky", self.sky, setup=setup + command)
            self.assertEqual(result.stdout.count(f"store= {Path(expected)}"), 2, result.stdout)

    def test_invalid_arguments_do_not_start_converter(self):
        src = self.folder / "scan.spz"
        src.write_bytes(b"scan")
        for args in [("one", src), ("scene", src), ("--sky", src, "--place", "unknown"),
                     ("--sky", src, "--place", "8"), ("two", src, "--sky", self.folder / "missing.ply"),
                     ("two", src, "--lod", "-1"), ("two", src, "--place", "one")]:
            with self.subTest(args=args):
                self.add(*args, fail=True)
                self.assertFalse(self.log.exists())
                self.assertEqual(list(self.public.iterdir()), [])

    def test_scene_edit_and_name_collision_during_conversion(self):
        src = self.folder / "hall.spz"
        src.write_bytes(b"scan")
        setup = """
prepare = app.scanin.prepare
def edit(*args, **kwargs):
    result = prepare(*args, **kwargs)
    cfg = json.loads(app.SCENE.read_bytes())
    cfg.update(theme='night', places=[{'name': 'claimed'}])
    app.SCENE.write_bytes(json.dumps(cfg).encode())
    return result
app.scanin.prepare = edit
"""
        self.add("hall", src, setup=setup)
        cfg = json.loads(self.scene.read_bytes())
        self.assertEqual(cfg["theme"], "night")
        self.assertEqual([p["name"] for p in cfg["places"]], ["claimed", "hall"])
        self.scene.write_bytes(b"{}")
        self.add("claimed", self.capture, "--sky", self.sky, setup=setup, fail=True)
        self.assertFalse((self.public / "claimed.ply").exists())
        self.assertEqual(json.loads(self.scene.read_bytes())["places"], [{"name": "claimed"}])

    def test_radius_2000_matches_float32_far_plane(self):
        angles = (i * math.tau / 7 for i in range(7))
        points = b"".join(struct.pack("<fff44x", 2000 * math.cos(a), 2000 * math.sin(a), 0) for a in angles)
        self.sky.write_bytes(HEADER.replace("vertex 2", "vertex 7").encode() + points)
        self.add("room", self.capture, "--sky", self.sky)
        cfg = json.loads(self.scene.read_bytes())
        self.assertEqual(cfg["far"], 5000)
        self.assertEqual(cfg["places"][0]["skyNear"], 2000)

    def test_relative_inputs_are_normalized(self):
        src = self.folder / "hall.spz"
        src.write_bytes(b"scan")
        self.add("room", "../room.ply")
        self.add("hall", "../hall.spz", "--sky", "../clouds.ply")
        room, hall = json.loads(self.scene.read_bytes())["places"]
        self.assertEqual(room["ply"], self.capture.as_posix())
        self.assertEqual(hall["source"]["file"], src.as_posix())
        record = json.loads((self.folder / "hall.from-spz.ply.json").read_bytes())
        self.assertEqual(record["file"], src.as_posix())

    def test_scene_replacement_preserves_mode(self):
        self.scene.chmod(0o640)
        before = stat.S_IMODE(self.scene.stat().st_mode)
        # NTFS cannot represent Unix group bits. Check the mode copy there too.
        setup = """
copymode = shutil.copymode
def observe(src, dst, **kwargs):
    assert app.SCENE.samefile(src) and not app.SCENE.samefile(dst)
    print('copying scene mode')
    return copymode(src, dst, **kwargs)
shutil.copymode = observe
"""
        result = self.add("room", self.capture, setup=setup)
        self.assertIn("copying scene mode", result.stdout)
        self.assertEqual(stat.S_IMODE(self.scene.stat().st_mode), before)

    def test_rollback_after_failed_link_and_replace(self):
        before = self.scene.read_bytes()
        for operation in ("link", "replace"):
            with self.subTest(operation=operation):
                setup = """
original = os.link
def refuse(src, dst, *args, **kwargs):
    if not (app.PUBLIC / 'room.ply').exists():
        return original(src, dst, *args, **kwargs)
    raise PermissionError('injected failure after link')
""" + f"os.{operation} = refuse"
                result = self.add("room", self.capture, "--sky", self.sky, setup=setup, fail=True)
                self.assertIn("injected failure after link", result.stderr)
                self.assertEqual(list(self.public.iterdir()), [])
                self.assertEqual(list(self.scene.parent.iterdir()), [self.scene])
                self.assertEqual(self.scene.read_bytes(), before)
                self.assertEqual(self.capture.read_bytes(), PLAIN)

    def test_explicit_sky_skips_environment_export(self):
        src = self.folder / "Valley/meta.lcc"
        src.parent.mkdir()
        src.write_bytes(b"capture")
        self.add("room", src, "--sky", self.sky, mode="fail-export")
        self.assertTrue(self.sky.samefile(self.public / "room_sky.ply"))
        self.assertNotIn("-g", self.log.read_text(encoding="utf-8"))
        self.add("embedded", src, mode="env")
        self.assertTrue((self.public / "embedded.ply").samefile(self.public / "room.ply"))
        self.assertTrue((self.public / "embedded_sky.ply").is_file())

    def test_spz_place(self):
        src = self.folder / "hall.spz"
        src.write_bytes(b"scan")
        self.add("hall", src)
        place, = json.loads(self.scene.read_bytes())["places"]
        converted = self.folder / "hall.from-spz.ply"
        self.assertEqual(place["ply"], converted.as_posix())
        self.assertEqual(place["source"], {"file": src.as_posix(), "format": "spz", "lod": None})
        self.assertTrue(converted.samefile(self.public / "hall.ply"))
        self.assertEqual(src.read_bytes(), b"scan")

    def test_sog_sky_for_existing_place(self):
        self.add("room", self.capture)
        src = self.folder / "sky.sog"
        src.write_bytes(b"sog")
        self.add("--place", "room", "--sky", src)
        cfg = json.loads(self.scene.read_bytes())
        self.assertNotIn("sky", cfg)
        self.assertEqual(cfg["places"][0]["sky"], "room_sky.ply")
        self.assertIn("skyNear", cfg["places"][0])
        self.assertTrue((self.folder / "sky.from-sog.ply").samefile(self.public / "room_sky.ply"))

    def test_failed_conversion_leaves_project_unchanged(self):
        broken = self.folder / "broken.spz"
        broken.write_bytes(b"scan")
        before = self.scene.read_bytes()
        for args in [("room", broken), ("room", self.capture, "--sky", broken)]:
            result = self.add(*args, mode="fail", fail=True)
            self.assertIn("fake converter diagnostic", result.stderr)
            self.assertEqual(list(self.public.iterdir()), [])
            self.assertEqual(self.scene.read_bytes(), before)
            self.assertEqual(list(self.scene.parent.iterdir()), [self.scene])

    def test_bad_sky_or_link_conflict_leaves_no_place(self):
        before = self.scene.read_bytes()
        invalid = self.folder / "bad.ply"
        invalid.write_bytes(b"ply\nformat ascii 1.0\nelement vertex 0\nend_header\n")
        self.add("room", self.capture, "--sky", invalid, fail=True)
        self.assertEqual(list(self.public.iterdir()), [])
        existing = self.public / "room_sky.ply"
        existing.write_bytes(b"keep")
        self.add("room", self.capture, "--sky", self.sky, fail=True)
        self.assertEqual(list(self.public.iterdir()), [existing])
        self.assertEqual(existing.read_bytes(), b"keep")
        self.assertEqual(self.scene.read_bytes(), before)

    def test_lcc_environment_and_explicit_sky(self):
        src = self.folder / "Valley/meta.lcc2"
        src.parent.mkdir()
        src.write_bytes(b"capture")
        self.add("valley", src, "--lod", "1", mode="env")
        cfg = json.loads(self.scene.read_bytes())
        place, = cfg["places"]
        self.assertEqual(place["source"]["lod"], 1)
        self.assertEqual(place["sky"], "valley_sky.ply")
        self.assertEqual((place["skyNear"], cfg["far"]), (600.0, 2000.0))
        self.assertTrue((self.folder / "Valley.from-lcc2_sky.ply").samefile(self.public / place["sky"]))
        self.add("custom", src, "--lod", "1", "--sky", self.sky, mode="env")
        self.assertTrue(self.sky.samefile(self.public / "custom_sky.ply"))

    def test_sky_conflict_precedes_read_only_place_link(self):
        existing = self.public / "room_sky.ply"
        existing.write_bytes(b"keep")
        self.addCleanup(self.capture.chmod, stat.S_IREAD | stat.S_IWRITE)
        self.capture.chmod(stat.S_IREAD)
        before = self.capture.stat().st_mode
        self.add("room", self.capture, "--sky", self.sky, fail=True)
        self.assertEqual(list(self.public.iterdir()), [existing])
        self.assertEqual(self.capture.stat().st_mode, before)

    def test_clean_protects_lcc_captures(self):
        script = ("import clean, sys; from pathlib import Path; "
                  "p = Path(sys.argv[1]); assert clean.is_only_scan(p, p.stat())")
        for suffix in (".LCC", ".lcc2"):
            path = self.folder / ("meta" + suffix)
            path.write_bytes(b"capture")
            subprocess.run([sys.executable, "-c", script, path], cwd=ROOT / "tools", check=True,
                           capture_output=True, timeout=10)

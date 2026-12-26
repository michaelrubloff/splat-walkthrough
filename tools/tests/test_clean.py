import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import clean  # noqa: E402
import deps  # noqa: E402

HEX = "0123456789abcdef" * 2


def write(path, data=b"x"):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())
    return path


def make_project(folder, name="kitchen", engine="remotion"):
    """A project as tools/new_scan.py and the stages leave it: what may go and what must stay."""
    capture = write(Path(folder) / f"{name}-capture.ply", b"ply\n" + b"s" * 4000)
    p = Path(folder) / name
    write(p / "package.json", json.dumps({"name": name, "dependencies": {engine: "1.0.0"}}))
    write(p / "package-lock.json", "{}")
    write(p / "src" / "motion.ts", "export {};\n")
    write(p / "src" / "generated" / "survey.json", "[]")
    write(p / ".forked_from", "core\n")
    write(p / "README.md", "# readme\n")
    write(p / "STATE.md", "# state\n")
    write(p / "scripts" / "export-track.mts", "//\n")
    write(p / "tools" / "scene.py", "#\n")
    (p / "public").mkdir()
    os.link(capture, p / "public" / "scene.ply")
    write(p / "public" / "vo.wav", b"v" * 100)
    for i in range(25):  # a screen's frames: the user's own footage
        write(p / "public" / "screens" / "clip" / f"{i:04d}.png", b"f" * 10)
    write(p / "tts" / "out" / "line_01.wav", b"w" * 100)
    write(p / "versions" / "v1" / "timeline.json", "{}")
    for name_ in ("timeline.json", "track.json", "places.json", "survey-review.json", "gfx/tiles.json",
                  "hf_render.log", "pc_render.log", "pc_frames.sha256", "steps_only.wav", "patches/patch_1_2.npz",
                  "clearance.npz", "survey_views.json"):
        write(p / "tools" / "out" / name_, "{}")
    for i in range(30):  # survey views (npx remotion render Survey tools/out/sv --sequence; out/survey before)
        write(p / "tools" / "out" / "sv" / f"element-{i:02d}.png", b"s" * 10)
        write(p / "out" / "survey" / f"element-{i:02d}.jpeg", b"s" * 10)
    for i in range(25):  # numbered images at the top of tools/out are not a sequence
        write(p / "tools" / "out" / f"sheet_{i}.png", b"t" * 10)
    write(p / "out" / f"{name}_master_v1.mp4", b"m" * 1000)
    write(p / "out" / f"{name}_v1_share.mp4", b"m" * 100)
    write(p / "out" / f"{name}_vo.srt", "1\n")
    write(p / "out" / "f120.png", b"still")
    for i in range(5):
        write(p / "out" / "few" / f"f{i}.png", b"p" * 10)
    write(p / "review" / "out" / "film.json", "{}")
    write(p / "review" / "out" / "history" / "steps.jsonl", "{}\n")
    write(p / "review" / "notes.json", "[]")
    return p


def add_regenerable(p):
    """What each category may remove, keyed by the category."""
    made = {
        "caches": [write(p / "tools" / "out" / "splats.npy", b"n" * 500),
                   write(p / "tools" / "out" / "splats_1.npy", b"n" * 500),
                   write(p / "review" / "out" / "scan-cache" / "scene.ply.4000-123_4.swscan", b"c" * 300),
                   write(p / "review" / "out" / "scan-cache" / "scene.ply.4000-123_4.swscan.ab-12.part", b"c"),
                   write(p / "tools" / "__pycache__" / "scene.cpython-312.pyc", b"y" * 20)],
        "drafts": [write(p / "tools" / "out" / "pv.mp4", b"d" * 200), write(p / "tools" / "out" / "pv.png"),
                   write(p / "tools" / "out" / "meter.mp4", b"d" * 50),
                   write(p / "tools" / "out" / "start_v1.mp4", b"d" * 50),
                   write(p / "tools" / "out" / f"fixplan-{HEX}" / "before.mp4", b"d" * 50),
                   write(p / "tools" / "out" / "shotqa" / "kitchen_master_v1_sheet.png"),
                   write(p / "tools" / "out" / "shotqa" / "kitchen_master_v1_t003.500.png"),
                   write(p / "tools" / "out" / "gfx" / "gfxstills_ab12cd" / "set-0" / "element-0.png"),
                   write(p / "review" / "out" / "preview_v1.mp4", b"d" * 50)],
        "frames": [write(p / "out" / "final" / f"element-{i:03d}.png", b"F" * 100) for i in range(25)],
    }
    write(p / "out" / "final" / "notes.txt", "kept with the folder")
    write(p / "tools" / "out" / "shotqa" / "notes.txt", "not a shotqa image")
    return made


def files(folder):
    """Every file and link under folder, without following links, with its bytes (links: their own name only)."""
    out = {}
    for path, dirs, names in os.walk(folder):
        for name in list(dirs):
            if deps.is_link(os.path.join(path, name)):
                out[Path(path, name).relative_to(folder).as_posix()] = "link"
                dirs.remove(name)
        for name in names:
            out[Path(path, name).relative_to(folder).as_posix()] = Path(path, name).read_bytes()
    return out


def run(*args):
    """main() with its output: (exit code, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            code = clean.main([str(a) for a in args])
        except SystemExit as stop:
            code = stop.code
    return code, out.getvalue(), err.getvalue()


class CleanTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.project = make_project(self.folder)

    def own_node_modules(self):
        nm = self.project / "node_modules"
        write(nm / "remotion" / "index.js", b"r" * 700)
        write(nm / ".remotion" / "chrome-headless-shell" / "chrome", b"c" * 900)
        write(nm / ".cache" / "webpack" / "bundle.pack", b"b" * 400)
        return nm

    def test_preview_copies_go_and_every_other_scan_in_their_folder_stays(self):
        folder = self.project / "review/out/preview-scans"
        mark = "comment splat-walkthrough preview copy, not for final renders\n"

        def scan(name, mark=mark, record=True, **changes):
            data = f"ply\nformat binary_little_endian 1.0\n{mark}element vertex 1\nend_header\n".encode()
            path = write(folder / name, data)
            if record:
                write(folder / (name + ".json"), json.dumps(
                    {"format": "splat-walkthrough-preview-scan", "bytes": len(data)} | changes))
            return path
        mine = [scan("scene.ply"), scan("big hall.ply")]
        linked = scan("linked.ply")
        os.link(linked, self.folder / "second-name.ply")
        kept = [linked, scan("own.ply", mark=""), scan("no-record.ply", record=False), scan("other-size.ply", bytes=7),
                scan("other-format.ply", format="x"), write(folder / "notes.txt", "mine")]
        before = files(self.project)
        code, out, _ = run(self.project, "--caches")
        self.assertEqual((code, files(self.project)), (0, before))
        self.assertIn("review/out/preview-scans/ (reduced copies", out)
        code, out, err = run(self.project, "--caches", "--older-than", 1, "--apply")
        self.assertTrue(all(p.exists() for p in mine), "made today")
        code, out, err = run(self.project, "--caches", "--apply", "--json")
        self.assertEqual(code, 0, err)
        row, = [r for r in json.loads(out)["projects"][0]["rows"] if "preview-scans" in r["what"]]
        self.assertEqual((row["items"], row["freed"]), (2, row["bytes"]))
        for path in mine:
            self.assertFalse(path.exists() or path.with_name(path.name + ".json").exists())
        self.assertTrue(all(p.exists() for p in kept))

    def test_a_preview_folder_that_is_a_link_is_not_searched(self):
        tool = (ROOT / "core/tools/scanin.py").read_text(encoding="utf-8")
        self.assertIn(f"PREVIEW_MARK = b{json.dumps(clean.PREVIEW_MARK.decode())}  #", tool, "both name one mark")
        real = self.folder / "elsewhere"
        data = b"ply\n" + clean.PREVIEW_MARK + b"element vertex 0\nend_header\n"
        write(real / "scene.ply", data)
        write(real / "scene.ply.json", json.dumps({"format": "splat-walkthrough-preview-scan", "bytes": len(data)}))
        (self.project / "review/out").mkdir(parents=True, exist_ok=True)
        deps.make_link(real, self.project / "review/out/preview-scans")
        self.assertEqual(run(self.project, "--caches", "--apply")[0], 0)
        self.assertTrue((real / "scene.ply").exists())

    def shared_node_modules(self):
        install = self.folder / "store" / "remotion-0123456789abcdef"
        write(install / "node_modules" / "remotion" / "index.js", b"r" * 700)
        write(install / "node_modules" / ".remotion" / "chrome", b"c" * 900)
        nm = self.project / "node_modules"
        nm.mkdir()
        for name in ("remotion", ".remotion"):
            deps.make_link(install / "node_modules" / name, nm / name)
        write(nm / deps.SHARED, json.dumps({"install": str(install)}))
        write(nm / ".cache" / "webpack" / "bundle.pack", b"b" * 400)
        return install

    def test_nothing_is_deleted_without_apply(self):
        self.own_node_modules()
        add_regenerable(self.project)
        before = files(self.folder)
        for args in ([], ["--all"], ["--deps", "--frames"], ["--json"], ["--caches", "--drafts", "--json"]):
            with self.subTest(args=args):
                code, out, _ = run(self.project, *args)
                self.assertEqual(code, 0)
                self.assertEqual(files(self.folder), before)
        code, out, _ = run(self.project)
        for category in clean.CATEGORIES:  # no category: what each holds
            self.assertIn(f"  {category}", out)
        self.assertIn("Nothing was deleted", out)
        self.assertIn("--all --apply", out)
        code, out, _ = run(self.project, "--frames", "--drafts")
        self.assertIn("--frames --drafts --apply", out)
        self.assertNotIn("  caches", out)

    def test_apply_needs_a_category(self):
        add_regenerable(self.project)
        before = files(self.folder)
        code, _, err = run(self.project, "--apply")
        self.assertEqual(code, 2)
        self.assertIn("--apply", err)
        self.assertEqual(files(self.folder), before)

    def test_apply_all_removes_only_what_is_known_to_be_made_again(self):
        self.own_node_modules()
        made = add_regenerable(self.project)
        before = files(self.project)
        code, out, err = run(self.project, "--all", "--apply")
        self.assertEqual(code, 0, out + err)
        after = files(self.project)
        removed = {k for k in before if k not in after}
        expected = {p.relative_to(self.project).as_posix() for paths in made.values() for p in paths}
        expected |= {k for k in before if k.startswith("node_modules/")}
        self.assertEqual(removed, expected)
        for k in after:  # what stayed is unchanged
            self.assertEqual(after[k], before[k], k)
        for gone in ("node_modules", "hyperframes", "tools/out/" + f"fixplan-{HEX}", "tools/__pycache__"):
            self.assertFalse((self.project / gone).exists(), gone)
        self.assertTrue((self.project / "out" / "final" / "notes.txt").is_file())
        self.assertEqual(os.stat(self.project / "public" / "scene.ply").st_nlink, 2)
        self.assertIn("freed", out)

    def test_each_category_alone(self):
        for category in ("frames", "caches", "drafts"):
            with self.subTest(category=category):
                project = make_project(self.folder, f"p_{category}")
                made = add_regenerable(project)
                before = files(project)
                code, out, err = run(project, f"--{category}", "--apply")
                self.assertEqual(code, 0, out + err)
                after = files(project)
                removed = {k for k in before if k not in after}
                self.assertEqual(removed, {p.relative_to(project).as_posix() for p in made[category]})

    def test_the_capture_views_go_and_the_capture_record_stays(self):
        plain = run(self.project, "--json")[1]
        made = write(self.project / "tools" / "out" / "capture" / "pairs.json", "{}")
        self.assertEqual(clean.plan(self.project, ["drafts"])[0], [])  # not this tool's folder without the tool
        made.unlink()
        made.parent.rmdir()
        write(self.project / "tools" / "capture.py", "#\n")
        record = write(self.project / "capture" / "capture.json", "{}")
        self.assertEqual(run(self.project, "--json")[1], plain)
        write(made, "{}")
        before = files(self.project)
        code, out, err = run(self.project, "--drafts", "--apply")
        self.assertEqual(code, 0, out + err)
        self.assertEqual(set(before) - set(files(self.project)), {"tools/out/capture/pairs.json"})
        self.assertFalse(made.parent.exists())
        self.assertTrue(record.is_file())

    def test_clean_keeps_other_films_linked_scan_cache_readable(self):
        capture = self.project / "public/scene.ply"
        capture.write_bytes(b"ply\nformat ascii 1.0\nelement vertex 0\nend_header\n")
        os.utime(capture, (1700000000, 1700000000))
        cache = Path(f"review/out/scan-cache/scene.ply.{capture.stat().st_size}-1700000000000.swscan")
        original = write(self.project / cache, b"decoded")
        subprocess.run([sys.executable, "-I", ROOT / "tools/new_scan.py", "--name", "copy",
                        "--parent", self.folder, "--from", self.project, "--ply", capture],
                       capture_output=True, check=True, timeout=15)
        shared = self.folder / "copy" / cache
        self.assertTrue(original.samefile(shared))
        subprocess.run([sys.executable, "-I", ROOT / "tools/clean.py", self.project, "--caches", "--apply"],
                       capture_output=True, check=True, timeout=15)
        self.assertFalse(original.exists())
        self.assertEqual(shared.read_bytes(), b"decoded")

    def test_the_scan_and_public_are_untouched(self):
        self.own_node_modules()
        add_regenerable(self.project)
        # a HyperFrames composition holds a hard link to the scan: it frees nothing and the scan stays
        write(self.project / "scripts" / "hf-build.mts", "//\n")
        write(self.project / "hyperframes" / "index.html", "<!doctype html>")
        (self.project / "hyperframes" / "assets").mkdir()
        os.link(self.project / "public" / "scene.ply", self.project / "hyperframes" / "assets" / "scene.ply")
        public = files(self.project / "public")
        rows, _ = clean.plan(self.project, ["caches"])
        hf, = [r for r in rows if r["what"].startswith("hyperframes/")]
        self.assertEqual(hf["linked"], 1)
        self.assertEqual(hf["bytes"], len("<!doctype html>"))
        code, out, err = run(self.project, "--all", "--apply")
        self.assertEqual(code, 0, out + err)
        self.assertEqual(files(self.project / "public"), public)
        self.assertEqual(os.stat(self.project / "public" / "scene.ply").st_nlink, 2)
        self.assertFalse((self.project / "hyperframes").exists())
        self.assertFalse(clean.deletable(self.project, self.project / "public" / "scene.ply"))
        self.assertFalse(clean.deletable(self.project, self.project / "public" / "screens"))

    def test_a_scan_with_no_other_link_is_never_deleted(self):
        write(self.project / "scripts" / "hf-build.mts", "//\n")
        only = write(self.project / "hyperframes" / "assets" / "other.ply", b"ply\n" + b"o" * 100)
        write(self.project / "hyperframes" / "assets" / "app.js", b"a" * 10)
        rows, _ = clean.plan(self.project, ["caches"])
        hf, = [r for r in rows if r["what"].startswith("hyperframes/")]
        self.assertEqual(hf["scans"], [only])
        self.assertEqual(hf["bytes"], 10)
        code, out, err = run(self.project, "--caches", "--apply")
        self.assertEqual(code, 0, out + err)
        self.assertTrue(only.is_file())
        self.assertFalse((self.project / "hyperframes" / "assets" / "app.js").exists())

    def test_a_shared_node_modules_loses_only_its_links(self):
        install = self.shared_node_modules()
        store = files(install)
        rows, _ = clean.plan(self.project, ["deps"])
        row, = rows
        self.assertIn("shared install", row["what"])
        self.assertLess(row["bytes"], 600)  # its own cache and marker, not the install's packages
        code, out, err = run(self.project, "--deps", "--apply")
        self.assertEqual(code, 0, out + err)
        self.assertFalse(os.path.lexists(self.project / "node_modules"))
        self.assertEqual(files(install), store)

    def test_caches_keep_node_modules_but_not_its_cache(self):
        self.own_node_modules()
        code, out, err = run(self.project, "--caches", "--apply")
        self.assertEqual(code, 0, out + err)
        self.assertTrue((self.project / "node_modules" / "remotion" / "index.js").is_file())
        self.assertTrue((self.project / "node_modules" / ".remotion" / "chrome-headless-shell" / "chrome").is_file())
        self.assertFalse((self.project / "node_modules" / ".cache").exists())
        # with --deps the cache goes with node_modules and is not counted twice
        self.own_node_modules()
        rows, _ = clean.plan(self.project, clean.CATEGORIES)
        self.assertEqual([r["category"] for r in rows if r["what"].startswith("node_modules")], ["deps"])

    def test_age_uses_the_newest_file_in_each_cache_and_keeps_the_filter_in_the_command(self):
        stale = self.own_node_modules() / ".cache"
        active = make_project(self.folder, "active") / "node_modules/.cache"
        new = write(active / "webpack/deep/new.pack")
        old = write(active / "webpack/deep/old.pack")
        loose = write(self.project / "tools/out/splats.npy")
        fresh = write(self.project / "tools/out/splats_1.npy")
        now = time.time()
        for path in (stale / "webpack/bundle.pack", active, new.parent, old, loose):
            os.utime(path, (now, now - 31 * 86400))
        args = ["--under", self.folder, "--caches", "--older-than", 30]
        code, out, err = run(*args, "--json")
        self.assertEqual(code, 0, err)
        report = json.loads(out)
        self.assertIn("--caches --older-than 30 --apply", report["command"])
        paths = [p for proj in report["projects"] for row in proj["rows"] for p in row["paths"]]
        self.assertCountEqual(paths, ["node_modules/.cache", "tools/out/splats.npy"])
        self.assertEqual(report["bytes"], 401)
        self.assertTrue(stale.exists() and loose.exists())
        self.assertEqual(run(*args, "--apply")[0], 0)
        self.assertFalse(stale.exists() or loose.exists())
        self.assertTrue(new.exists() and old.exists() and fresh.exists())

    def test_age_refuses_mixed_or_unfiltered_deletion(self):
        self.own_node_modules()
        before = files(self.folder)
        for flags in ([], ["--all"], ["--deps"], ["--caches", "--drafts"], ["--frames"], ["--shared-caches"]):
            self.assertEqual(run(self.project, *flags, "--older-than", 30, "--apply")[0], 2)
        self.assertEqual(run(self.project, "--caches", "--older-than", -1, "--apply")[0], 2)
        self.assertEqual(files(self.folder), before)

    def test_age_skips_links_and_unreadable_or_changed_items(self):
        cache = self.own_node_modules() / ".cache"
        outside = write(self.folder / "outside/data")
        deps.make_link(outside.parent, cache / "link")
        self.assertEqual(run(self.project, "--caches", "--older-than", 0, "--apply")[0], 0)
        self.assertTrue(outside.is_file() and deps.is_link(cache / "link"))
        deps.remove_link(cache / "link")
        with mock.patch.object(Path, "iterdir", side_effect=PermissionError("denied")):
            self.assertFalse(clean.old_enough(cache, time.time_ns()))
        old = time.time() - 10 * 86400
        os.utime(cache / "webpack/bundle.pack", (old, old))
        rows, _ = clean.plan(self.project, ["caches"], time.time_ns() - clean.DAY_NS)
        new = write(cache / "webpack/new")
        failures = []
        clean.apply_row(self.project, rows[0], failures)
        self.assertTrue(failures)
        self.assertTrue(new.is_file())

    def test_age_requires_a_project_and_never_follows_a_project_link(self):
        other = self.folder / "unmarked"
        cache = write(other / "node_modules/.cache/bundle.pack")
        alias = self.folder / "alias"
        deps.make_link(self.project, alias)
        mine = self.own_node_modules() / ".cache"
        args = ["--caches", "--older-than", 0, "--apply"]
        self.assertEqual(run(other, *args)[0], 2)
        self.assertEqual(run(alias, *args)[0], 2)
        parent = self.folder / "via"
        deps.make_link(self.folder, parent)
        # a link further up the path is the user's layout (a home folder on another disk): the real project is
        # the one reported, and the link itself is never what gets cleaned
        code, out, _ = run(parent / self.project.name, "--caches", "--older-than", 0)
        self.assertEqual(code, 0)
        self.assertNotIn("/via/", out.splitlines()[0].replace("\\", "/"))
        deps.remove_link(parent)
        rows, _ = clean.plan(self.project, ["caches"], time.time_ns())
        (self.project / "src/motion.ts").unlink()
        failures = []
        clean.apply_row(self.project, rows[0], failures)
        self.assertTrue(failures)
        self.assertTrue(cache.is_file() and mine.is_dir())

    def test_nothing_is_deleted_through_a_link(self):
        outside = self.folder / "elsewhere"
        for i in range(25):
            write(outside / "frames" / f"element-{i:03d}.png", b"o")
        write(outside / "shotqa" / "film_sheet.png")
        write(outside / "page" / "app.js")
        write(outside / "cache" / "bundle.pack")
        write(outside / "venv" / "Lib" / "__pycache__" / "x.pyc")
        write(outside / "venv" / "pyvenv.cfg", "home = x\n")
        write(self.project / "scripts" / "pc-render.mts", "//\n")
        write(self.project / "node_modules" / "remotion" / "index.js")
        deps.make_link(outside / "frames", self.project / "out" / "linked")
        deps.make_link(outside / "shotqa", self.project / "tools" / "out" / "shotqa")
        deps.make_link(outside / "page", self.project / "tools" / "out" / "playcanvas")
        deps.make_link(outside / "cache", self.project / "node_modules" / ".cache")
        deps.make_link(outside / "venv", self.project / ".venv-tts")
        before = files(outside)
        code, out, err = run(self.project, "--all", "--apply")
        self.assertEqual(code, 0, out + err)
        self.assertEqual(files(outside), before)
        self.assertTrue(deps.is_link(self.project / ".venv-tts"))  # never offered, never removed
        self.assertTrue(deps.is_link(self.project / "out" / "linked"))  # not a sequence of the project's own
        self.assertTrue(deps.is_link(self.project / "tools" / "out" / "shotqa"))  # its folder is a link: not read
        self.assertFalse(os.path.lexists(self.project / "tools" / "out" / "playcanvas"))  # removed as a link

    def test_deletable_stays_inside_the_project(self):
        outside = self.folder / "elsewhere"
        write(outside / "a.png")
        deps.make_link(outside, self.project / "tools" / "out" / "through")
        p = self.project
        self.assertTrue(clean.deletable(p, p / "tools" / "out" / "pv.mp4"))
        self.assertTrue(clean.deletable(p, p / "tools" / "out" / "through"))  # the link itself, as a link
        self.assertFalse(clean.deletable(p, p / "tools" / "out" / "through" / "a.png"))
        self.assertFalse(clean.deletable(p, p))
        self.assertFalse(clean.deletable(p, p / ".." / "elsewhere" / "a.png"))
        self.assertFalse(clean.deletable(p, outside / "a.png"))
        for never in ("src/motion.ts", "versions/v1/timeline.json", "tts/out/line_01.wav", ".venv-tts"):
            self.assertFalse(clean.deletable(p, p / never), never)

    def test_lstat_link_agrees_with_deps(self):
        target = write(self.folder / "t" / "f.txt")
        deps.make_link(target.parent, self.folder / "link")
        for path in (target, target.parent, self.folder / "link", self.project / "public" / "scene.ply"):
            self.assertEqual(clean.lstat_link(path)[1], deps.is_link(path), path)

    def test_refuses_what_is_not_a_project(self):
        plain = self.folder / "plain"
        write(plain / "package.json", "{}")
        for folder, words in ((plain, "src/motion.ts"), (self.folder / "missing", "no such folder"),
                              (ROOT, "skill folder"), (ROOT / "core", "inside the skill folder"),
                              (ROOT / "review" / "test" / "fixtures" / "radix-room", "skill folder")):
            with self.subTest(folder=folder):
                before = files(self.folder)
                code, _, err = run(folder, "--all", "--apply")
                self.assertEqual(code, 2)
                self.assertIn(words, err)
                self.assertEqual(files(self.folder), before)
        fixture = make_project(self.folder / "copy" / "review" / "test" / "fixtures", "room")
        code, _, err = run(fixture, "--all")
        self.assertEqual(code, 2)
        self.assertIn("fixtures", err)

    def test_under_finds_projects_and_skips_what_it_must(self):
        top = self.folder / "work"
        a = make_project(top, "a")
        b = make_project(top / "films" / "2026", "b")
        nested = make_project(a / "proof", "nested")
        make_project(top / "node_modules", "dep")
        make_project(top / "x" / "review" / "test" / "fixtures", "fixture")
        make_project(a / "public", "inside_public")
        make_project(a / "out", "inside_out")
        hidden = make_project(self.folder / "behind_a_link", "c")
        deps.make_link(hidden.parent, top / "linked")
        skill = top / "skill"
        write(skill / "SKILL.md", "#")
        write(skill / "core" / "src" / "motion.ts", "//")
        make_project(skill / "examples", "in_skill")
        self.assertEqual(clean.find_projects(top), sorted([a, b, nested], key=lambda x: os.path.normcase(str(x))))
        code, out, err = run("--under", top)
        self.assertEqual(code, 0, err)
        self.assertIn("3 projects", out)
        self.assertIn("--under", out)

    def test_a_failure_is_reported_and_the_rest_still_goes(self):
        made = add_regenerable(self.project)
        locked = made["drafts"][0]
        real = clean.delete_file

        def refuse(path):
            if Path(path) == locked:
                raise PermissionError(13, "in use")
            real(path)

        with mock.patch.object(clean, "delete_file", refuse):
            code, out, err = run(self.project, "--drafts", "--apply")
        self.assertEqual(code, 1)
        self.assertIn("could not delete 1", out)
        self.assertIn("pv.mp4", out)
        self.assertTrue(locked.is_file())
        self.assertFalse(made["drafts"][1].exists())

    # --- what a second evaluation found ---

    def test_a_scan_with_no_other_copy_inside_node_modules_stops_deps(self):
        self.own_node_modules()
        only = write(self.project / "node_modules" / ".cache" / "original.ply", b"ply\n" + b"o" * 300)
        before = files(self.project)
        code, out, _ = run(self.project, "--deps", "--apply")
        self.assertEqual(code, 1)
        self.assertIn("move it out first", out)
        self.assertTrue(only.is_file())
        self.assertEqual(files(self.project), before)
        code, out, _ = run(self.project, "--all", "--apply")
        self.assertEqual(code, 1)
        self.assertTrue(only.is_file())
        self.assertTrue((self.project / "node_modules" / "remotion").is_dir())

    def test_only_a_real_sequence_counts_as_frames(self):
        photos = [f"lobby_{i}.jpg" for i in range(1, 9)] + [f"staircase{i}.png" for i in range(1, 9)] + \
                 [f"approved_v{i}.png" for i in range(1, 9)]
        self.assertEqual(clean.sequences(photos), [])
        render = [f"f{i:05d}.png" for i in range(40)]
        tenth = [f"element-{i:04d}.jpeg" for i in range(0, 300, 10)]
        self.assertEqual(sorted(clean.sequences(render + photos + tenth)), sorted(render + tenth))
        self.assertEqual(clean.sequences([f"f{i:05d}.png" for i in range(19)]), [])
        scattered = [f"still_{n:04d}.png" for n in (3, 17, 40, 41, 90, 200, 201, 350, 351, 352, 500, 610, 611, 700,
                                                    815, 816, 900, 1200, 1500, 1501, 1800, 2400)]
        self.assertEqual(clean.sequences(scattered), [])
        folder = self.project / "out" / "reference"
        for name in photos + render:
            write(folder / name, b"i" * 10)
        code, _, _ = run(self.project, "--frames", "--apply")
        self.assertEqual(code, 0)
        self.assertEqual(sorted(e.name for e in folder.iterdir()), sorted(photos))

    def test_a_file_with_several_names_is_counted_once_when_all_of_them_go(self):
        a = write(self.project / "tools" / "out" / "splats.npy", b"n" * 5000)
        os.link(a, self.project / "tools" / "out" / "splats_1.npy")
        m = clean.measure([a, self.project / "tools" / "out" / "splats_1.npy"])
        self.assertEqual((m["bytes"], m["linked"]), (5000, 0))
        m = clean.measure([a])  # the other name stays: nothing is freed
        self.assertEqual((m["bytes"], m["linked"]), (0, 1))

    def test_a_failed_delete_never_changes_a_file_with_another_name(self):
        kept = write(self.folder / "kept-elsewhere.bin", b"k" * 10)
        twin = self.project / "tools" / "out" / "pv.mp4"
        twin.parent.mkdir(parents=True, exist_ok=True)
        os.link(kept, twin)
        mode = os.stat(kept).st_mode
        with mock.patch.object(clean.os, "unlink", side_effect=PermissionError("denied")), \
                mock.patch.object(clean.os, "chmod") as chmod:
            with self.assertRaises(PermissionError):
                clean.delete_file(twin)
        chmod.assert_not_called()
        self.assertEqual(os.stat(kept).st_mode, mode)

    def test_under_refuses_a_link_and_a_folder_inside_a_skill(self):
        alias = self.folder / "alias"
        deps.make_link(self.folder, alias)
        code, _, out = run("--under", alias)
        self.assertEqual(code, 2)
        self.assertIn("is a link", out)
        skill = self.folder / "skill"
        write(skill / "SKILL.md", "#\n")
        write(skill / "core" / "src" / "motion.ts", "export {};\n")
        write(skill / "core" / "package.json", "{}")
        code, _, out = run("--under", skill / "core")
        self.assertEqual(code, 2)
        self.assertIn("inside the skill folder", out)

    def test_only_the_chosen_categories_are_looked_at(self):
        add_regenerable(self.project)
        self.own_node_modules()
        with mock.patch.object(clean, "frame_rows", side_effect=AssertionError("walked the renders")), \
                mock.patch.object(clean, "pycache_row", side_effect=AssertionError("looked for __pycache__")):
            rows, kept = clean.plan(self.project, ["deps"])
        self.assertEqual([r["category"] for r in rows], ["deps"])
        self.assertEqual(kept, [])
        with mock.patch.object(clean, "deps_row", side_effect=AssertionError("looked at node_modules")):
            rows, _ = clean.plan(self.project, ["drafts"])
        self.assertEqual({r["category"] for r in rows}, {"drafts"})

    def test_the_printed_command_is_safe_to_paste(self):
        if clean.WINDOWS:
            self.assertEqual(clean.quoted("C:/films/A&B"), '"C:/films/A&B"')
            self.assertEqual(clean.quoted("C:/films/kitchen"), "C:/films/kitchen")
        else:
            self.assertEqual(clean.quoted("/films/A&B"), "'/films/A&B'")
            self.assertEqual(clean.quoted("/films/kitchen"), "/films/kitchen")

    def test_json_report(self):
        self.own_node_modules()
        add_regenerable(self.project)
        write(self.project / "out" / "big_master_v2.mp4", b"m" * 10)
        with mock.patch.object(clean, "KEPT_MIN_BYTES", 1):
            code, out, err = run(self.project, "--json")
        self.assertEqual(code, 0, err)
        report = json.loads(out)
        self.assertFalse(report["applied"])
        self.assertEqual(report["categories"], list(clean.CATEGORIES))
        project, = report["projects"]
        cats = {r["category"] for r in project["rows"]}
        self.assertEqual(cats, set(clean.CATEGORIES))
        frames, = [r for r in project["rows"] if r["category"] == "frames"]
        self.assertEqual(frames["paths"], ["out/final"])
        self.assertEqual(frames["items"], 25)
        self.assertEqual(frames["bytes"], 2500)
        self.assertTrue(all(r["recreated_by"] for r in project["rows"]))
        kept = {k["path"]: k["why"] for k in project["kept"]}
        self.assertIn("never removed", kept["out/big_master_v2.mp4"])
        self.assertIn("survey views", kept["tools/out/sv"])
        self.assertIn("survey views", kept["out/survey"])
        self.assertIn("not known", kept["tools/out/patches"])
        sizes = {k["path"]: k["bytes"] for k in project["kept"]}
        self.assertEqual(sizes["out/final"], len("kept with the folder"))  # what the frames leave
        self.assertNotIn("tools/out/splats.npy", sizes)  # a row's, even when its category is not chosen
        self.assertEqual(report["bytes"], sum(r["bytes"] for r in project["rows"]))
        self.assertIn("--all --apply", report["command"])


if __name__ == "__main__":
    unittest.main()

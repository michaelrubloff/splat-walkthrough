import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import gpulock  # noqa: E402
import parity  # noqa: E402
from paritylib import actions, compare, jobs, kit  # noqa: E402

PLY = b"ply\nformat ascii 1.0\nelement vertex 0\nend_header\n"
FILM = {"name": "plain", "kind": "plain", "base": "chambers", "adapters": ["hyperframes"], "backends": ["webgpu"],
        "frames": [0, 5], "exercises": "the camera"}

WINDOW_KEYS = dict.fromkeys(("engineKey", "compileKey", "viewKey", "sceneKey", "fxKey", "walkKey"), "1")


class Folder(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(parity.remove, self.folder)  # it waits for a stopped process to let go of its files

    def scans(self):
        found = {}
        for name in ("queensboro", "queensboro-sky", "chambers"):
            found[name] = self.folder / f"{name}.ply"
            found[name].write_bytes(PLY + name.encode())
        return found


class ManifestTests(Folder):
    def test_shipped_films(self):
        films = kit.read_manifest(kit.FILMS / "films.json")
        kinds = {"plain", "no-background-line", "flat-background", "sky-background", "night", "snow", "pattern",
                 "classic-graphics", "fitted-graphics", "look"}
        for base in ("queensboro", "chambers"):
            self.assertEqual({f["kind"] for f in films if f["base"] == base}, kinds | ({"built-snow"} if base == "queensboro" else set()))
        self.assertEqual([f["kind"] for f in films if f["base"] == "doorway"], ["doorway"])
        self.assertTrue(all(set(f["adapters"]) == set(kit.ADAPTERS) for f in films))
        self.assertEqual(len({f["kind"] for f in kit.select(films, quick=True)}), 3)

    def test_bad_films_are_refused(self):
        for change, message in (({"name": "Bad Name"}, "lower-case"), ({"frames": []}, "rising order"),
                                ({"frames": [5, 0]}, "rising order"), ({"frames": [True]}, "rising order"),
                                ({"adapters": ["other"]}, "adapters must list"), ({"backends": []}, "backends must list"),
                                ({"black": [1]}, "black must list"), ({"black": 0}, "black must list"),
                                ({"base": "x"}, "base must be"), ({"colour": 1}, "unknown colour")):
            with self.subTest(change), self.assertRaisesRegex(kit.KitError, message):
                kit.check_film({**FILM, **change})
        with self.assertRaisesRegex(kit.KitError, "missing frames"):
            kit.check_film({k: v for k, v in FILM.items() if k != "frames"})

    def test_bad_manifests_are_refused(self):
        file = self.folder / "manifest.json"
        with self.assertRaisesRegex(kit.KitError, "cannot read"):
            kit.read_manifest(file)
        for text, message in (("{", "cannot read"), ('{"version": 2, "films": []}', "version 1"),
                              (json.dumps({"version": 1, "films": [FILM, FILM]}), "more than once")):
            file.write_text(text, encoding="utf-8")
            with self.subTest(text[:20]), self.assertRaisesRegex(kit.KitError, message):
                kit.read_manifest(file)

    def test_selection_never_passes_with_nothing(self):
        self.assertEqual(kit.select([FILM], names=["plain"]), [FILM])
        for options in ({"names": ["x"]}, {"kinds": ["x"]}, {"quick": True}):
            with self.subTest(options), self.assertRaises(kit.KitError):
                kit.select([FILM], **options)
        with self.assertRaisesRegex(parity.ParityError, "nothing to run"):
            parity.plan([FILM], ["window"], ["hyperframes"], ["webgpu"])

    def test_plan(self):
        films = [{**FILM, "adapters": ["hyperframes", "remotion"], "window": True}, {**FILM, "name": "other"}]
        units = parity.plan(films, ["frames", "window"], ["remotion"], ["webgpu", "webgl2"])
        self.assertEqual([(u["check"], u["film"], u["engine"], u["backend"]) for u in units],
                         [("frames", "plain", "remotion", "webgpu"), ("window", "plain", "review window", "webgpu")])


class KitTests(Folder):
    def test_build(self):
        scans, out = self.scans(), self.folder / "kit"
        films = kit.build(out, scans)
        self.assertEqual(kit.read_manifest(out / "manifest.json"), films)
        for film in films:
            with self.subTest(film["name"]):
                folder = out / "films" / film["name"]
                text = (folder / "src/blocking.ts").read_text(encoding="utf-8")
                self.assertEqual("BACKGROUND:" in text, "background" in film)
                self.assertEqual('target: "high"' in text, bool(film.get("lookUp")))
                self.assertNotIn("//UP", text)
                scene = json.loads((folder / "src/scene.json").read_text(encoding="utf-8"))
                self.assertEqual("sky" in scene, (folder / "public/scene_sky.ply").exists())
                self.assertEqual("sky" in scene, bool(film.get("sky")))
                self.assertEqual((folder / "src/looks/parity.json").exists(), "look" in film)
                first = scans[kit.BASES[film["base"]][0]]
                self.assertTrue(os.path.samefile(folder / "public/scene.ply", first))
        self.assertTrue(os.path.samefile(out / "films/doorway/public/second.ply", scans["chambers"]))
        with self.assertRaisesRegex(kit.KitError, "already holds a kit"):
            kit.build(out, scans)

    def test_optional_snow_is_linked_and_only_its_film_needs_it(self):
        scans = self.scans()
        self.assertFalse(any(f.get("added") for f in kit.build(self.folder / "base", scans)))
        snow = self.folder / "built.ply"
        snow.write_bytes(PLY)
        out = self.folder / "snow"
        films = kit.build(out, {**scans, "snow.ply": snow})
        film, = kit.select(films, kinds=["built-snow"])
        self.assertTrue(film["window"])
        project = out / "films" / film["name"]
        self.assertTrue((project / "public/snow.ply").samefile(snow))
        self.assertEqual(json.loads((project / "src/scene.json").read_bytes())["added"], ["snow.ply"])
        for bad in ("snow.ply", ["../snow.ply"], ["scene.ply"], ["a.ply", "A.ply"]):
            with self.assertRaisesRegex(kit.KitError, "added"):
                kit.check_film({**film, "added": bad})

    def test_a_kit_without_a_sky_scan(self):
        scans = {**self.scans(), "queensboro-sky": None}
        kit.build(self.folder / "kit", scans)
        scene = json.loads((self.folder / "kit/films/plain-queensboro/src/scene.json").read_text(encoding="utf-8"))
        self.assertNotIn("sky", scene)

    def test_missing_scan(self):
        with self.assertRaisesRegex(kit.KitError, "no such file"):
            kit.build(self.folder / "kit", {"queensboro": self.folder / "none.ply", "chambers": None})

    def test_offline_window_preparation_never_installs(self):
        kit.build(self.folder / "kit", self.scans())
        film = self.folder / "kit/films/plain-chambers"
        project = self.folder / "project"
        with mock.patch.object(parity.deps, "run_npm_ci", side_effect=AssertionError("unexpected install")), \
                mock.patch.object(parity.deps, "store_path", return_value=self.folder/"absent"):
            parity.make_project(film, ROOT, "hyperframes", project, offline=True, review_only=True)
            self.assertTrue((project / "public/scene.ply").samefile(film / "public/scene.ply"))
            self.assertFalse((project / "node_modules").exists())
            with self.assertRaisesRegex(parity.ParityError, "missing matching engine"):
                parity.make_project(film, ROOT, "hyperframes", self.folder/"second", offline=True)
            own, other = self.folder / "own", self.folder / "other"
            (own / "node_modules").mkdir(parents=True)
            kit.write(own / "package-lock.json", "{}")
            kit.write(other / "review/package-lock.json", '{"different":true}')
            with self.assertRaisesRegex(parity.ParityError, "lockfile"):
                parity.ready_review(other, True, own, offline=True)

    def test_project_gets_this_checkouts_engine_and_no_other_files(self):
        kit.build(self.folder / "kit", self.scans())
        film = self.folder / "kit/films/night-chambers"
        real = parity.run_tool
        with mock.patch.object(parity, "run_tool", side_effect=lambda c, cwd=None: "" if "install" in c else real(c, cwd)):
            for adapter in kit.ADAPTERS:
                project = self.folder / adapter
                parity.make_project(film, ROOT, adapter, project)
                self.assertEqual((project / "src/phone.ts").read_bytes(), (ROOT / "core/src/phone.ts").read_bytes())
                self.assertEqual((project / "src/blocking.ts").read_bytes(), (film / "src/blocking.ts").read_bytes())
                self.assertEqual((project / "src/gfxItems.ts").read_bytes(), (film / "src/gfxItems.ts").read_bytes())
                package = json.loads((project / "package.json").read_text(encoding="utf-8"))
                self.assertEqual((package["name"], adapter in package["dependencies"]), ("parity-check", True))
        scan = self.folder / "chambers.ply"
        parity.remove(self.folder / "remotion")
        self.assertEqual(scan.read_bytes(), PLY + b"chambers")


class CompareTests(Folder):
    def picture(self, name, change=None, size=(640, 360)):
        pixels = np.full((size[1], size[0], 3), 100, np.uint8)
        if change:
            x, y, value = change
            pixels[y, x, 1] = value
        Image.fromarray(pixels).save(self.folder / name)
        return self.folder / name

    def test_identical(self):
        a, b = self.picture("a.png"), self.picture("b.png")
        self.assertEqual(compare.compare(a, b), {"status": "identical", "max": 0, "mean": 0.0})

    def test_one_pixel_off(self):
        a, b = self.picture("a.png"), self.picture("b.png", (600, 20, 101))
        crop = self.folder / "crops/x.png"
        row = compare.compare(a, b, crop)
        self.assertEqual((row["status"], row["max"]), ("different", 1))
        self.assertAlmostEqual(row["mean"], 1 / (640 * 360 * 3))
        self.assertAlmostEqual(row["share"], 1 / (640 * 360))
        with Image.open(crop) as sheet:
            self.assertEqual(sheet.size, (3 * 480 + 16, 270))
            shown = np.asarray(sheet)[:, 2 * 488:]
        self.assertEqual((np.count_nonzero(shown.any(axis=2)), shown.max()), (1, 255))  # in the crop, and made visible

    def test_different_size(self):
        row = compare.compare(self.picture("a.png"), self.picture("b.png", size=(320, 360)), self.folder / "crop.png")
        self.assertEqual((row["status"], row["note"]), ("different", "sizes differ: 640x360 and 320x360"))
        self.assertFalse((self.folder / "crop.png").exists())

    def test_equal_pixels_in_different_files(self):
        a = self.picture("a.png")
        with Image.open(a) as image:
            image.save(self.folder / "b.png", compress_level=0)
        row = compare.compare(a, self.folder / "b.png")
        self.assertEqual((row["status"], row["max"], row["note"]), ("different", 0, "equal pixels, different files"))

    def test_missing_picture_is_a_failure(self):
        row = compare.compare(self.picture("a.png"), self.folder / "b.png")
        self.assertEqual((row["status"], row["error"]), ("failed", "no picture b.png"))

    def test_two_pictures_that_show_nothing_are_a_failure(self):
        for name, value in (("a.png", 0), ("b.png", 0), ("c.png", 1)):
            pixels = np.zeros((36, 64, 3), np.uint8)
            pixels[3, 4, 2] = value
            Image.fromarray(pixels).save(self.folder / name)
        a, b, c = (self.folder / name for name in ("a.png", "b.png", "c.png"))
        black = {"status": "failed", "error": "both pictures are all black, so they show nothing of the film"}
        self.assertEqual(compare.compare(a, b), black)
        with Image.open(a) as image:
            image.save(b, compress_level=0)
        self.assertNotEqual(a.read_bytes(), b.read_bytes())
        self.assertEqual(compare.compare(a, b), black)
        self.assertEqual(compare.compare(a, b, black=True)["status"], "different")  # equal pixels, different files
        self.assertEqual(compare.compare(a, a, black=True),
                         {"status": "identical", "max": 0, "mean": 0.0, "note": "all black, as the film says"})
        self.assertEqual(compare.compare(a, c, black=True)["status"], "different")
        self.assertNotIn("note", compare.compare(c, c, black=True))
        self.assertEqual(compare.compare(a, c)["status"], "different")  # one black side is a difference
        self.assertEqual(compare.compare(c, c)["status"], "identical")  # one lit pixel is a picture
        for path in (a, b):
            path.write_bytes(b"")
        self.assertEqual(compare.compare(a, b), {"status": "failed", "error": "empty picture file a.png, b.png"})

    def test_small_pictures_are_cropped_to_their_size(self):
        a, b = self.picture("a.png", size=(40, 30)), self.picture("b.png", (39, 29, 0), size=(40, 30))
        compare.compare(a, b, self.folder / "crop.png")
        with Image.open(self.folder / "crop.png") as sheet:
            self.assertEqual(sheet.size, (3 * 40 + 16, 30))

    def test_keys_and_times(self):
        self.assertEqual(compare.compare_keys(WINDOW_KEYS, {**WINDOW_KEYS, "new": 2}), {"status": "identical"})
        self.assertEqual(compare.compare_keys(WINDOW_KEYS, {**WINDOW_KEYS, "fxKey": "2"})["note"], "changed: fxKey")
        self.assertEqual(compare.compare_keys({**WINDOW_KEYS, "walkKey": None}, WINDOW_KEYS),
                         {"status": "different", "note": "changed: walkKey"})
        old = {**WINDOW_KEYS, "walkKey": None}  # as a version before that key
        self.assertEqual(compare.compare_keys(old, old), {"status": "identical", "note": "not compared: walkKey"})
        self.assertEqual(compare.compare_keys(old, {**old, "engineKey": "2"}),
                         {"status": "different", "note": "changed: engineKey; not compared: walkKey"})
        for key in ("engineKey", "viewKey", "sceneKey", "fxKey"):
            lost = {**old, key: None}
            self.assertEqual(compare.compare_keys(lost, {**lost, "compileKey": "2"}), {
                "status": "failed", "error": f"missing on both sides: {key}; changed: compileKey; not compared: walkKey"})
        self.assertEqual(compare.compare_keys({}, {})["status"], "failed")
        busy, calm = [30.0] * 5, [10.0] * 5
        self.assertEqual(compare.compare_times([calm, busy], [busy, calm], 10)["status"], "identical")
        self.assertEqual(compare.compare_times([calm, calm], [[12.0] * 5] * 2, 10)["status"], "different")

    def test_report_and_exit_code(self):
        base = {"check": "frames", "film": "plain", "engine": "remotion", "backend": "webgpu", "frame": 5}
        same = {**base, "status": "identical", "max": 0, "mean": 0.0}
        off = {**base, "status": "different", "max": 3, "mean": 0.25, "share": 0.5, "crop": "crops/x.png"}
        failed = {**base, "status": "failed", "error": "base: a | b\nc"}
        info = {"base": "main", "branch": "new", "gpu": "none", "seconds": 90}
        for rows, code, title in (([same], 0, "all identical"), ([same, off], 1, "DIFFERENT"),
                                  ([same, off, failed], 2, "NOT COMPLETE"), ([], 2, "NOT COMPLETE")):
            compare.write_report(self.folder, info, rows)
            text = (self.folder / "report.md").read_text(encoding="utf-8")
            data = json.loads((self.folder / "results.json").read_text(encoding="utf-8"))
            self.assertEqual((data["exitCode"], data["results"]), (code, rows))
            self.assertIn(f"**{title}**", text)
            self.assertEqual(sum(line.startswith("| frames") for line in text.splitlines()), len(rows))
        self.assertIn("**not slower**", compare.markdown(info, [{**base, "check": "time", "status": "identical", "note": "1 ms"}]))
        compare.write_report(self.folder, info, [off, failed])
        text = (self.folder / "report.md").read_text(encoding="utf-8")
        self.assertIn("max 3, mean 0.2500, 50.00% of pixels; [crop](crops/x.png)", text)
        self.assertIn("**FAILED**: base: a / b c", text)

    def test_unmade_comparisons_override_matches_and_differences_even_without_a_stop(self):
        unit = {"check": "frames", "film": "plain", "engine": "remotion", "backend": "webgpu"}
        missing = {**unit, "engine": "hyperframes"}
        run = {"base": "main", "branch": "new", "gpu": "none", "seconds": 1, "notCompared": [missing]}
        for status in ("identical", "different"):
            rows = [{**unit, "frame": 5, "status": status}]
            compare.write_report(self.folder, run, rows)
            result = json.loads((self.folder / "results.json").read_text(encoding="utf-8"))
            self.assertEqual((result["exitCode"], result["results"]), (2, rows))
            self.assertIn("**NOT COMPLETE**", (self.folder / "report.md").read_text(encoding="utf-8"))

    def test_window_needs_its_keys_row_and_time_needs_only_one_measurement(self):
        film = {**FILM, "window": True}
        units = parity.plan([film], ["frames", "window", "time"], ["remotion"], ["webgpu", "webgl2"])
        # The film supports only HyperFrames over WebGPU. No unsupported unit should be expected.
        window, timing = units
        args = mock.Mock(kit=self.folder, base="a", branch="b", quick=False, checks=["frames", "window", "time"],
                         backends=["webgpu", "webgl2"])
        run = parity.Run(args, [film], units, self.folder)
        run.found[id(window)] = [{**window, "frame": f, "status": "identical"} for f in film["frames"]]
        run.found[id(timing)] = [{**timing, "status": "identical", "note": "1 ms"}]
        self.assertEqual([u["check"] for u in run.save()["notCompared"]], ["window"])
        old = {**WINDOW_KEYS, "compileKey": None, "walkKey": None}
        run.found[id(window)].append({**window, "check": "keys", **compare.compare_keys(old, old)})
        self.assertEqual(run.save()["notCompared"], [])
        self.assertIn("**all identical**", (self.folder / "report.md").read_text(encoding="utf-8"))
        run.found[id(timing)] = []
        self.assertEqual([u["check"] for u in run.save()["notCompared"]], ["time"])


class ActionTests(Folder):
    def test_gpu_line(self):
        line = "[Browser] [splat] gpu: webgpu, software=false, adapter=x\n"
        actions.check_gpu(line * 2, "webgpu")
        for text, message in (("", "never reported"), (line, "expected webgl2"),
                              (line.replace("false", "true"), "hardware")):
            with self.subTest(message), self.assertRaisesRegex(RuntimeError, message):
                actions.check_gpu(text, "webgl2" if message == "expected webgl2" else "webgpu")

    def test_hyperframes_queue(self):
        log = self.folder / "hf.log"
        self.assertFalse(actions.hyperframes_queued(log))
        waiting = "Checking browser...\n  Waiting for another render to finish (pid 1). Renders run one at a time.\n  Lock: x\n"
        log.write_text(waiting, encoding="utf-8")
        self.assertTrue(actions.hyperframes_queued(log))
        log.write_text(waiting + "[Browser] ready\n  Capturing frame 1/3\n", encoding="utf-8")
        self.assertFalse(actions.hyperframes_queued(log))

    def test_pictures_are_matched_in_number_order(self):
        made = self.folder / "made"
        made.mkdir()
        for n in (10, 9, 8):
            (made / f"element-{n}.png").write_text(str(n), encoding="utf-8")
        actions.collect(made, [0, 80, 174], self.folder / "out")
        self.assertEqual([(self.folder / f"out/{f}.png").read_text(encoding="utf-8") for f in (0, 80, 174)], ["8", "9", "10"])
        with self.assertRaisesRegex(RuntimeError, "expected 2 pictures, got 0"):
            actions.collect(made, [1, 2], self.folder / "out")


class JobTests(Folder):
    """Every job here is a real detached process with a short limit of its own."""

    def start(self, *code, timeout=30):
        return jobs.start(self.folder / "job", "commands", timeout=timeout,
                          commands=[[sys.executable, "-c", part] for part in code])

    def sleeper(self):
        """Code that records its process id and then outlives any test."""
        self.child = self.folder / "child"
        return (f"import os, pathlib, time; p = pathlib.Path({str(self.child)!r}); q = p.with_suffix('.new'); "
                "q.write_text(str(os.getpid())); q.replace(p); time.sleep(120)")

    def child_pid(self):
        self.until(self.child.exists)
        return int(self.child.read_text())

    def until(self, test, seconds=20):
        deadline = time.monotonic() + seconds
        while not test():
            self.assertLess(time.monotonic(), deadline, "waited too long")
            time.sleep(0.05)

    def assert_ended(self, *pids):
        self.until(lambda: all(gpulock.process_start(pid) is None for pid in pids))

    def test_done_and_detached(self):
        job = self.start("print('first')", "print('second')")
        end = job.wait()
        self.assertEqual(end["state"], "done", job.log.read_text(encoding="utf-8"))
        self.assertIn("second", job.log.read_text(encoding="utf-8"))
        self.assertNotEqual(end["pid"], os.getpid())
        self.assert_ended(end["pid"])

    def test_failure_stops_the_job(self):
        end = self.start("import sys; sys.exit(3)", self.sleeper()).wait()
        self.assertEqual(end["state"], "failed")
        self.assertIn("exit code 3", end["error"])
        self.assertFalse(self.child.exists())

    def test_timeout_ends_everything_it_started(self):
        job = self.start(self.sleeper(), timeout=3)
        child = self.child_pid()
        end = job.wait()
        self.assertEqual(end["state"], "timeout")
        self.assert_ended(end["pid"], child)

    def test_waiting_for_a_turn_is_not_working_time(self):
        code = ("import sys, time; sys.path.insert(0, sys.argv[1]); from paritylib import actions, jobs\n"
                "def wait(job):\n    job.queued = lambda: True; time.sleep(3); job.queued = lambda: False\n"
                "actions.ACTIONS['wait'] = wait; jobs.work(sys.argv[2], 0)")
        spec = {"action": "wait", "timeout": 2, "patience": 60, "status": str(self.folder / "status.json"),
                "cancel": str(self.folder / "cancel"), "owner": [os.getpid(), gpulock.process_start(os.getpid())]}
        for patience, state in ((60, "done"), (1, "timeout")):
            jobs.write_json(self.folder / "spec.json", {**spec, "patience": patience})
            subprocess.run([sys.executable, "-c", code, str(ROOT / "tools"), str(self.folder / "spec.json")], timeout=30,
                           stdout=subprocess.DEVNULL)
            self.assertEqual(jobs.read_json(self.folder / "status.json")["state"], state)

    def test_cancel(self):
        job = self.start(self.sleeper())
        child = self.child_pid()
        end = job.cancel()
        self.assertEqual(end["state"], "canceled")
        self.assert_ended(end["pid"], child)

    def test_a_job_does_not_outlive_the_check(self):
        script = ("import sys, time; sys.path.insert(0, sys.argv[1]); from paritylib import jobs\n"
                  "jobs.start(sys.argv[2], 'commands', timeout=60, commands=[[sys.executable, '-c', sys.argv[3]]])\n"
                  "time.sleep(60)")
        check = subprocess.Popen([sys.executable, "-c", script, str(ROOT / "tools"), str(self.folder / "job"), self.sleeper()])
        self.addCleanup(check.wait, 10)
        self.addCleanup(check.kill)
        child = self.child_pid()
        check.kill()
        check.wait(timeout=10)
        self.assert_ended(child)
        self.until(lambda: (jobs.read_json(self.folder / "job/status.json") or {}).get("state") == "abandoned")

    def test_a_job_killed_from_outside_is_noticed(self):
        job = self.start(self.sleeper())
        child = self.child_pid()
        os.kill(job.poll()["pid"], 9)
        self.assertEqual(job.wait()["state"], "died")
        if sys.platform == "win32":  # the job object ends the rest; elsewhere nothing can after a hard kill
            self.assert_ended(child)
        else:
            os.kill(child, 9)


class StatusFileTests(Folder):
    """A status file is read here while its job replaces it."""

    def handle(self):
        (self.folder / "job").mkdir()
        return jobs.Handle(self.folder / "job")

    def running(self, **changes):
        return {"pid": os.getpid(), "processStart": gpulock.process_start(os.getpid()), "state": "running", **changes}

    def test_a_reader_never_takes_a_replaced_file_for_an_end(self):
        job = self.handle()
        code = ("import os, sys, time; sys.path.insert(0, sys.argv[1]); import gpulock; from paritylib import jobs\n"
                "me = {'pid': os.getpid(), 'processStart': gpulock.process_start(os.getpid())}\n"
                "end = time.monotonic() + 4\n"
                "while time.monotonic() < end:\n    jobs.write_json(sys.argv[2], {**me, 'state': 'running', 'pad': 'x' * 20000})\n"
                "jobs.write_json(sys.argv[2], {**me, 'state': 'done', 'result': 7})")
        writer = subprocess.Popen([sys.executable, "-c", code, str(ROOT / "tools"), str(job.status)])
        self.addCleanup(writer.wait, 10)
        self.addCleanup(writer.kill)
        deadline = time.monotonic() + 20
        while not job.poll():
            self.assertLess(time.monotonic(), deadline)
        end = job.wait(poll_s=0)
        self.assertEqual((end.get("state"), end.get("result")), ("done", 7))
        self.assertEqual(writer.wait(timeout=10), 0)

    def test_an_unreadable_status_keeps_the_last_record(self):
        job = self.handle()
        jobs.write_json(job.status, self.running())
        self.assertEqual(job.poll()["state"], "running")
        with mock.patch.object(gpulock, "PATIENCE", 0.1), mock.patch("builtins.print"):
            for damage in (lambda: job.status.write_text('{"pid"', encoding="utf-8"), job.status.unlink):
                damage()
                self.assertEqual(job.poll()["state"], "running")

    def test_an_ended_job_whose_record_cannot_be_read_is_named(self):
        job = self.handle()
        jobs.write_json(job.status, self.running(processStart="an earlier process"))
        with mock.patch.object(gpulock, "PATIENCE", 0.1), mock.patch("builtins.print"), mock.patch.object(jobs, "read_json", side_effect=[
                self.running(processStart="an earlier process")] + [PermissionError("in use")] * 9):
            end = job.wait(poll_s=0)
        self.assertEqual(end["state"], "died")
        self.assertIn("could not be read", end["error"])

    def test_a_late_read_finds_the_file(self):
        path = self.folder / "a.json"
        path.write_text('{"half', encoding="utf-8")
        timer = threading.Timer(0.3, lambda: jobs.write_json(path, {"whole": 1}))
        timer.start()
        self.addCleanup(timer.join, 5)
        self.assertEqual(jobs.read_json(path), {"whole": 1})
        self.assertIsNone(jobs.read_json(self.folder / "none.json"))

    def test_a_job_that_cannot_write_its_end_still_ends(self):
        code = ("import os, sys; sys.path.insert(0, sys.argv[1]); from paritylib import jobs\n"
                "real = jobs.write_json\n"
                "def write(path, data):\n    if data['state'] != 'running':\n        raise PermissionError('in use')\n    real(path, data)\n"
                "jobs.write_json = write; jobs.work(sys.argv[2], 0)")
        jobs.write_json(self.folder / "spec.json", {
            "action": "commands", "commands": [[sys.executable, "-c", "import time; time.sleep(60)"]], "timeout": 1, "patience": 30, "status": str(self.folder / "status.json"),
            "cancel": str(self.folder / "cancel"), "owner": [os.getpid(), gpulock.process_start(os.getpid())]})
        # it is stopped by the watching thread, while the main one is still in the command
        r = subprocess.run([sys.executable, "-c", code, str(ROOT / "tools"), str(self.folder / "spec.json")], timeout=20,
                           capture_output=True)
        self.assertNotEqual(r.returncode, 0)


class RunTests(Folder):
    """The whole command with the engines replaced by a small program that writes pictures."""

    def setUp(self):
        super().setUp()
        self.kit = self.folder / "kit"
        kit.build(self.kit, self.scans())
        self.out = self.folder / "out"
        env = mock.patch.dict(os.environ, {"SPLAT_GPU_LOCK": str(self.folder / "gpu/lock.json")})
        env.start()
        self.addCleanup(env.stop)

    def check(self, *args, branch_pixel=100, fail=False, hang=False, no_browser=0,
              message="Timed out after 25000 ms while trying to connect to the browser!", unit=None):
        """Run the command with fake renders: the branch's pictures hold `branch_pixel` in one place."""
        def fake_start(folder, action, *, timeout, patience, **spec):
            pixel = branch_pixel if f"{os.sep}branch{os.sep}" in spec["project"] else 100
            code = ("import sys, time; from pathlib import Path; from PIL import Image\n"
                    "out, pixel, frames = Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3].split(',')\n"
                    "out.mkdir(parents=True)\n"
                    "for f in frames:\n    im = Image.new('RGB', (64, 36), (100, 100, 100)); im.putpixel((3, 4), (pixel, 100, 100)); im.save(out / (f + '.png'))\n")
            code += "sys.exit(4)" if fail else "time.sleep(120)" if hang else ""
            self.renders += 1
            if self.renders <= no_browser:
                code = f"import sys; print({message!r}); sys.exit(1)"
            if unit:
                unit(self.renders)
            return real(folder, "commands", timeout=timeout, commands=[
                [sys.executable, "-c", code, spec["out"], str(pixel), ",".join(map(str, spec["frames"]))]])
        real, self.renders = jobs.start, 0
        with mock.patch.object(jobs, "start", side_effect=fake_start), \
                mock.patch.object(parity, "make_project", side_effect=lambda film, root, adapter, project: project.mkdir(parents=True)), \
                mock.patch.object(parity, "gpu_load", return_value="none"), mock.patch("builtins.print"):
            code = parity.main(["run", "--base", str(ROOT), "--branch", str(ROOT), "--kit", str(self.kit), "--out", str(self.out),
                                "--checks", "frames", "--adapters", "remotion", "--timeout", "60", *args])
        self.assertEqual(list((self.kit / "work").glob("[0-9]*")), [])
        self.assertFalse((self.folder / "gpu/lock.json").exists())
        return code

    def results(self):
        return self.record()["results"]

    def record(self):
        return json.loads((self.out / "results.json").read_text(encoding="utf-8"))

    def report(self):
        return (self.out / "report.md").read_text(encoding="utf-8")

    def test_identical(self):
        self.assertEqual(self.check("--quick"), 0)
        self.assertEqual([row["status"] for row in self.results()], ["identical"] * 9)
        self.assertFalse((self.out / "frames").exists())

    def test_command_requires_each_planned_comparison_and_every_named_frame(self):
        def execute(run):
            first, second = run.units
            for unit in (first, second):
                frames = run.films[unit["film"]]["frames"]
                if unit is second:
                    if mode == "absent":
                        continue
                    if mode == "duplicate":
                        frames = frames[:-1] + [frames[0]]
                    if mode == "empty":
                        frames = []
                run.found[id(unit)] = [{**unit, "frame": f, "status": "identical"} for f in frames]

        for mode, code in (("absent", 2), ("empty", 2), ("duplicate", 2), ("complete", 0)):
            with self.subTest(mode), mock.patch.object(parity.Run, "execute", execute):
                shutil.rmtree(self.out, ignore_errors=True)
                self.assertEqual(self.check("--films", "plain-chambers,plain-queensboro"), code)
                record = self.record()
                self.assertEqual(record["exitCode"], code)
                self.assertEqual(len(record["notCompared"]), int(code == 2))
                self.assertNotIn("stopped", record)
                self.assertIn("**NOT COMPLETE**" if code else "**all identical**", self.report())
                if mode == "duplicate":
                    self.assertIn("missing frame", self.report())

    def test_a_difference_is_reported_with_its_pictures(self):
        self.assertEqual(self.check("--films", "plain-chambers", branch_pixel=101), 1)
        row = self.results()[0]
        self.assertEqual((row["status"], row["max"]), ("different", 1))
        self.assertTrue((self.out / row["crop"]).is_file())
        self.assertEqual(len(list((self.out / "frames").rglob("*.png"))), 6)

    def test_a_failed_render_is_not_a_pass(self):
        self.assertEqual(self.check("--films", "plain-chambers", fail=True), 2)
        self.assertIn("exit code 4", self.results()[0]["error"])
        self.assertTrue(list((self.out / "logs").iterdir()))

    def test_a_browser_that_did_not_start_is_tried_once_more(self):
        self.assertEqual(self.check("--films", "plain-chambers", "--parallel", "1", no_browser=1), 0)
        self.assertEqual(self.renders, 3)
        self.assertEqual([(retry["side"], retry["film"]) for retry in self.record()["retries"]], [("base", "plain-chambers")])
        self.assertTrue((self.out / self.record()["retries"][0]["log"]).is_file())
        self.assertIn("1 retried", self.report())
        self.assertIn("| identical; retried: base |", self.report())
        shutil.rmtree(self.out)
        self.assertEqual(self.check("--films", "plain-chambers", "--parallel", "1", no_browser=9), 2)
        self.assertEqual(self.renders, 4)
        self.assertRegex(self.report(), r"\*\*FAILED\*\*.*retried: base, branch \|")

    def test_only_a_start_up_failure_is_tried_again(self):
        started = "[splat] gpu: webgpu, software=false\n"
        for message, renders in (("Error: listen EADDRINUSE: address already in use 127.0.0.1:3000", 3),
                                 ("port 4700 is in use: pass --port with another number", 3),
                                 ("Failed to launch the browser process!", 3),
                                 (parity.jobs.NOT_STARTED + ": DevTools connection failed", 3),
                                 (started + "Failed to launch the browser process!", 2),
                                 ("The page crashed", 2)):
            with self.subTest(message):
                shutil.rmtree(self.out, ignore_errors=True)
                code = self.check("--films", "plain-chambers", "--parallel", "1", no_browser=1, message=message)
                self.assertEqual((self.renders, code), (renders, 0 if renders == 3 else 2))

    def test_a_difference_is_not_tried_again(self):
        self.assertEqual(self.check("--films", "plain-chambers", branch_pixel=101), 1)
        self.assertEqual((self.renders, self.record()["retries"]), (2, []))

    def test_an_unexpected_error_costs_only_its_own_comparison(self):
        def broken(render):
            if render == 1:
                raise KeyError("state")
        self.assertEqual(self.check("--films", "plain-chambers,plain-queensboro", "--parallel", "1", unit=broken), 2)
        self.assertEqual(sorted({row["status"] for row in self.results()}), ["failed", "identical"])
        self.assertIn("KeyError: 'state'", self.report())

    def test_a_run_that_stops_still_reports_what_it_compared(self):
        compared = compare.compare
        for error, code in ((RuntimeError("the disk went away"), 2), (KeyboardInterrupt(), None)):
            with self.subTest(error):
                shutil.rmtree(self.out, ignore_errors=True)
                calls = []

                def then_stop(*args, **options):
                    calls.append(args)
                    return compared(*args, **options)

                def sleep(seconds):  # the main thread's wait: stop there, once the first film is compared
                    real_sleep(seconds)
                    if seconds == 0.2 and self.rows_on_disk():
                        raise error
                real_sleep = time.sleep
                with mock.patch.object(compare, "compare", side_effect=then_stop), mock.patch.object(parity.time, "sleep", side_effect=sleep), \
                        mock.patch("traceback.print_exc"):
                    run = lambda: self.check("--kinds", "plain,night,snow", "--parallel", "1")
                    if code is None:
                        self.assertRaises(KeyboardInterrupt, run)
                    else:
                        self.assertEqual(run(), code)
                record, report = self.record(), self.report()
                self.assertEqual(record["exitCode"], 2)
                self.assertIn("identical", {row["status"] for row in record["results"]})
                self.assertTrue(record["notCompared"])
                self.assertIn("**NOT COMPLETE**", report)
                self.assertIn(str(error) or "KeyboardInterrupt", report)

    def rows_on_disk(self):
        return (self.out / "results.json").is_file() and len(self.record()["results"]) >= 3

    def test_a_run_that_cannot_start_says_so_in_a_report(self):
        with mock.patch.object(parity.Run, "prepare", side_effect=parity.ParityError("no install")):
            self.assertEqual(self.check("--films", "plain-chambers"), 2)
        self.assertIn("no install", self.report())
        self.assertEqual((self.record()["exitCode"], len(self.record()["notCompared"])), (2, 1))

    def test_a_run_ended_before_its_first_comparison_leaves_a_report(self):
        claim, seen = parity.claim_work, []

        def claimed(root):  # the run's first step: what is on disk now is what a kill would leave
            seen.append((self.report(), self.record()))
            return claim(root)
        with mock.patch.object(parity, "claim_work", side_effect=claimed):
            self.assertEqual(self.check("--films", "plain-chambers"), 0)
        [(report, record)] = seen
        self.assertIn("**NOT COMPLETE**", report)
        self.assertIn("ended from outside", report)
        self.assertEqual((record["exitCode"], record["results"], len(record["notCompared"])), (2, [], 1))
        self.assertIn("**all identical**", self.report())

    def test_only_a_frame_that_the_film_names_may_be_black(self):
        file = self.kit / "manifest.json"
        data = json.loads(file.read_text(encoding="utf-8"))
        film = next(film for film in data["films"] if film["name"] == "plain-chambers")

        def start(folder, action, **spec):
            for frame in spec["frames"]:
                kit.write(Path(spec["out"]) / "made", "")
                Image.new("RGB", (64, 36), (0, 0, 0) if frame == 0 else (100, 100, 100)).save(Path(spec["out"]) / f"{frame}.png")
            end = {"state": "done", "pid": 1, "result": None}
            return mock.Mock(**{"wait.return_value": end, "cancel.return_value": end})
        for black, code, first in (([], 2, "failed"), ([0], 0, "identical"), ([80], 2, "failed")):
            film["black"] = black
            file.write_text(json.dumps(data), encoding="utf-8")
            shutil.rmtree(self.out, ignore_errors=True)
            with self.subTest(black), mock.patch.object(jobs, "start", side_effect=start), mock.patch("builtins.print"), \
                    mock.patch.object(parity, "make_project"), mock.patch.object(parity, "gpu_load", return_value="none"):
                self.assertEqual(parity.main(["run", "--base", str(ROOT), "--branch", str(ROOT), "--kit", str(self.kit), "--out", str(self.out),
                                              "--films", "plain-chambers", "--checks", "frames", "--adapters", "remotion"]), code)
                self.assertEqual([row["status"] for row in self.results()], [first, "identical", "identical"])
                self.assertEqual("| identical; all black, as the film says |" in self.report(), code == 0)

    def test_two_versions_without_a_later_key_are_still_compared(self):
        def start(folder, action, **spec):
            for frame in spec["frames"]:
                kit.write(Path(spec["out"]) / "made", "")
                Image.new("RGB", (64, 36), (100, 100, 100)).save(Path(spec["out"]) / f"{frame}.png")
            keys = {**WINDOW_KEYS, "walkKey": None, "engineKey": engines[Path(spec["out"]).name]}
            end = {"state": "done", "pid": 1, "result": {"keys": keys, "frameMs": []}}
            return mock.Mock(**{"wait.return_value": end, "cancel.return_value": end})
        for engines, code, said in (({"base": "a", "branch": "a"}, 0, "| identical; not compared: walkKey |"),
                                    ({"base": "a", "branch": "b"}, 1, "| **different**; changed: engineKey; not compared: walkKey |")):
            shutil.rmtree(self.out, ignore_errors=True)
            with self.subTest(code), mock.patch.object(jobs, "start", side_effect=start), mock.patch("builtins.print"), \
                    mock.patch.object(parity, "ROOT", self.folder / "own"), mock.patch.object(parity, "ready_review"), \
                    mock.patch.object(parity, "make_project"), mock.patch.object(parity, "gpu_load", return_value="none"):
                (self.folder / "own/review/node_modules").mkdir(parents=True, exist_ok=True)
                self.assertEqual(parity.main(["run", "--base", str(ROOT), "--branch", str(ROOT), "--kit", str(self.kit), "--out",
                                              str(self.out), "--films", "plain-chambers", "--checks", "window"]), code)
                self.assertIn(said, self.report())

    def test_each_side_is_built_and_served_from_its_own_checkout(self):
        sides = {side: self.folder / f"{side}-checkout" for side in parity.SIDES}
        for root in sides.values():
            kit.write(root / "tools/engine_sync.py", "")
            for folder in ("core", "review/node_modules"):
                (root / folder).mkdir(parents=True)
        side_of = lambda path: Path(path).relative_to(self.kit / "work").parts[1]
        built, served, real = [], [], parity.run_tool

        def tool(command, cwd=None):
            if command[0] == "git":
                return real(command, cwd)
            built.append((side_of(command[-1]), Path(command[2])))
            return ""

        def start(folder, action, **spec):
            Path(spec["out"]).mkdir(parents=True, exist_ok=True)
            for frame in spec["frames"]:
                Image.new("RGB", (64, 36), (100, 100, 100)).save(Path(spec["out"]) / f"{frame}.png")
            if action == "window":
                served.append((side_of(spec["project"]), Path(spec["out"]).name, Path(spec["review"])))
            end = {"state": "done", "pid": 1, "result": {"keys": WINDOW_KEYS, "frameMs": [1.0]}}
            return mock.Mock(**{"wait.return_value": end, "cancel.return_value": end})
        with mock.patch.object(parity, "run_tool", side_effect=tool), mock.patch.object(jobs, "start", side_effect=start), \
                mock.patch.object(parity, "ROOT", sides["base"]), mock.patch.object(parity, "gpu_load", return_value="none"), \
                mock.patch("builtins.print"):
            code = parity.main(["run", "--base", str(sides["base"]), "--branch", str(sides["branch"]), "--kit", str(self.kit),
                                "--out", str(self.out), "--films", "plain-chambers", "--checks", "frames,window,time"])
        self.assertEqual(code, 0, self.report())
        self.assertEqual(set(built), {(side, root / "tools" / name) for side, root in sides.items() for name in ("engine_sync.py", "deps.py")})
        self.assertEqual(set(served), {(side, side, root / "review") for side, root in sides.items()})

    def test_a_hung_render_times_out(self):
        self.assertEqual(self.check("--films", "plain-chambers", "--timeout", "2", hang=True), 2)
        self.assertIn("stopped after 2 s", self.results()[0]["error"])

    def test_a_busy_gpu(self):
        lock = self.folder / "gpu/lock.json"
        with gpulock.hold("another job"), mock.patch.object(gpulock, "release", side_effect=gpulock.release):
            with mock.patch.object(parity, "make_project"), mock.patch("builtins.print"):
                code = parity.main(["run", "--base", str(ROOT), "--branch", str(ROOT), "--kit", str(self.kit),
                                    "--out", str(self.out), "--wait", "0", "--checks", "frames"])
            self.assertTrue(lock.exists())
        self.assertEqual(code, 75)

    def test_wrong_arguments(self):
        for args, message in ((["--films", "none"], "no film"), (["--base", "no-such-ref"], "neither a checkout")):
            with self.subTest(args), mock.patch("builtins.print") as said:
                command = ["run", "--base", str(ROOT), "--branch", str(ROOT), "--kit", str(self.kit), "--out",
                           str(self.folder / args[1]), "--checks", "frames", *args]
                self.assertEqual(parity.main(command), 2)
                self.assertIn(message, " ".join(str(c.args[0]) for c in said.call_args_list))


@unittest.skipUnless(shutil.which("git"), "needs git")
class SideTests(Folder):
    def git(self, *args):
        subprocess.run(["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                       check=True, capture_output=True, timeout=30)

    def setUp(self):
        super().setUp()
        self.repo = self.folder / "repo"
        for name in ("tools/engine_sync.py", "core/a.txt"):
            kit.write(self.repo / name, "one\n")
        self.git("init", "-q")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "First")
        kit.write(self.repo / "core/a.txt", "two\n")
        self.addCleanup(self.make_writable)  # git's own files are read-only, and Windows does not delete such files

    def make_writable(self):
        for path in (self.repo / ".git").rglob("*"):
            path.chmod(0o700)

    def test_a_ref_is_exported_and_a_folder_is_used_as_it_is(self):
        root, label = parity.resolve_side("HEAD", self.folder / "base", self.repo)
        self.assertEqual((root / "core/a.txt").read_bytes(), b"one\n")
        self.assertIn("First", label)
        root, label = parity.resolve_side(str(self.repo), self.folder / "branch", self.repo)
        self.assertEqual(root, self.repo)
        self.assertIn("uncommitted changes", label)

    def test_a_branch_behind_its_base_is_said(self):
        self.git("branch", "feature")
        self.assertEqual(parity.behind("HEAD", "feature", self.repo), "")
        self.git("commit", "-q", "-a", "-m", "Second")
        note = parity.behind("HEAD", "feature", self.repo)
        self.assertIn("lacks 1 commit of its base", note)
        self.assertEqual(parity.behind(str(self.repo), "feature", self.repo), "")
        info = {"base": "a", "branch": "b", "gpu": "c", "seconds": 1, "note": note}
        self.assertIn(f"- GPU at the start: c\n\n**{note}**\n\n| Check |", compare.markdown(info, []))


class WorkFolderTests(Folder):
    def test_temporary_folders_of_ended_runs_are_deleted(self):
        root = self.folder / "temp"
        mine = parity.claim_temp(root)
        for name in ("1234567-5", f"{os.getpid()}-5"):
            (root / name / "profile").mkdir(parents=True)
        (mine / "profile").mkdir()
        self.assertEqual(parity.claim_temp(root), mine)
        self.assertEqual([path.name for path in root.iterdir()], [mine.name])
        self.assertTrue((mine / "profile").is_dir())

    def test_review_packages(self):
        own, root = self.folder / "own", self.folder / "exported"
        for review in (own, root / "review"):
            kit.write(review / "package-lock.json", "{}\n")
        kit.write(own / "node_modules/a/index.js", "1")
        with self.assertRaisesRegex(parity.ParityError, "run npm ci"):
            parity.ready_review(root, False, own)
        self.assertFalse((root / "review/node_modules").exists())
        parity.ready_review(root, True, own)
        self.assertTrue((root / "review/node_modules/a/index.js").is_file())
        parity.remove(root)
        self.assertTrue((own / "node_modules/a/index.js").is_file())

    def test_work_folders_are_reused_but_never_shared(self):
        root = self.folder / "work"
        first = parity.claim_work(root)
        self.assertEqual((first.name, parity.claim_work(root).name), ("1", "2"))
        jobs.write_json(first / "owner.json", {"pid": os.getpid(), "processStart": "an earlier process"})
        (first / "left").mkdir()
        self.assertEqual(parity.claim_work(root), first)
        self.assertFalse((first / "left").exists())

    def test_a_work_folder_whose_owner_cannot_be_read_is_left_alone(self):
        root = self.folder / "work"
        first = parity.claim_work(root)
        with mock.patch.object(jobs, "read_json", side_effect=[PermissionError("in use"), None]):
            self.assertEqual(parity.claim_work(root).name, "2")
        self.assertTrue(first.is_dir())


if __name__ == "__main__":
    unittest.main()

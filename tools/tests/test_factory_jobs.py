"""A queued job is frozen: nothing done to the shot, the film or the look later changes what it renders."""
import json
import os
import shutil
import unittest
from unittest import mock

from factory_helpers import FactoryCase, NIGHT, SNOW, deps, factory, freeze, scans, shots, snapshot
import clips
import jobs
from store import FactoryError


class JobTests(FactoryCase):
    def setUp(self):
        super().setUp()
        self.shot = self.ready()

    def make(self, clip="clip", looks=(NIGHT, SNOW), template="look-reveal"):
        paths = []
        for look in looks:
            path = self.folder / (look["id"] + ".json")
            path.write_text(json.dumps(look), encoding="utf-8")
            paths.append(str(path))
        clips.make(self.home, clip, template, "queensboro/crossing", paths, ["reel"])

    def jobs(self):
        root = jobs.folder_of(self.home)
        return sorted(p.name for p in root.iterdir()) if root.is_dir() else []

    def test_jobs_render_the_approved_camera_whatever_happens_later(self):
        self.make()
        before = snapshot(self.shot)
        added = jobs.add(self.home, "clip")
        self.assertEqual([name for name, _ in added], ["clip-night-reel", "clip-snow-reel"])
        self.assertEqual(self.jobs(), ["clip-night-reel", "clip-snow-reel"])
        self.assertEqual(snapshot(self.shot), before)

        look = clips.look_bytes(NIGHT)
        (self.shot / "project/src/looks").mkdir()
        (self.shot / "project/src/looks/night.json").write_bytes(look)
        timing = clips.look_flags("beat", 2.5)
        direct = shots.export_track(self.shot / "project", "--look", "night", *timing)
        folder = jobs.folder_of(self.home) / "clip-night-reel"
        self.assertEqual(shots.export_track(folder / "project", "--look", "night", *timing), direct)
        self.assertEqual(json.loads(direct)["fx"]["items"][0]["t0"], 2.5)

        (self.shot / "project/src/blocking.ts").write_text("broken", encoding="utf-8")
        (self.shot / "project/public/scene.ply").unlink()
        self.assertEqual(shots.export_track(folder / "project", "--look", "night", *timing), direct)
        job = jobs.read_job(folder)
        self.assertEqual((job["status"], job["when"], job["moment"], job["files"][0]["splats"]), ("queued", "beat", 2.5, 64))
        self.assertIn(str(folder / "project"), deps.live_users(deps.shared_install(folder / "project")))

    def test_adding_twice_gives_two_jobs_and_a_dry_run_none(self):
        self.make(looks=(), template="plain")
        self.assertEqual([n for n, _ in jobs.add(self.home, "clip", dry_run=True)], ["clip-plain-reel"])
        self.assertEqual(self.jobs(), [])
        jobs.add(self.home, "clip")
        jobs.add(self.home, "clip")
        self.assertEqual(self.jobs(), ["clip-plain-reel", "clip-plain-reel-2"])
        self.assertTrue((self.source / "public/scene.ply").is_file())

    def test_one_bad_look_adds_no_job(self):
        self.make()
        path = self.home / "clips/clip.json"
        recipe = json.loads(path.read_text(encoding="utf-8"))
        recipe["looks"][1]["effects"][0]["grow"] = "never"
        path.write_text(json.dumps(recipe), encoding="utf-8")
        with self.assertRaisesRegex(FactoryError, "export-look.mts failed"):
            jobs.add(self.home, "clip")
        self.assertEqual(self.jobs(), [])

    def test_a_failed_rename_takes_the_first_job_back(self):
        self.make()
        real = jobs.store.replace
        def fail_second(source, target):
            if getattr(target, "name", "") == "clip-snow-reel":
                raise OSError("no")
            return real(source, target)
        with mock.patch.object(jobs.store, "replace", fail_second), self.assertRaises(OSError):
            jobs.add(self.home, "clip")
        self.assertEqual(self.jobs(), [])

    def test_refusals_add_no_job(self):
        self.make(looks=(), template="plain")
        camera = self.shot / "camera.json"
        good = camera.read_text(encoding="utf-8")
        data = json.loads(good)
        data["frames"][10][0] += 0.01
        camera.write_text(json.dumps(data), encoding="utf-8")
        with self.assertRaisesRegex(FactoryError, "not the approved one from frame 10"):
            jobs.add(self.home, "clip")
        camera.write_text(good, encoding="utf-8")

        shutil.rmtree(self.base / "none", ignore_errors=True)
        with mock.patch.dict(os.environ, SPLAT_ENGINES=str(self.base / "none")), \
                mock.patch.object(deps, "run_npm_ci", side_effect=AssertionError("npm was called")), \
                self.assertRaisesRegex(FactoryError, "never downloads"):
            jobs.add(self.home, "clip")

        scans.remove(self.home, "queensboro")
        with self.assertRaisesRegex(FactoryError, "not on the posted-scans list"):
            jobs.add(self.home, "clip")
        self.assertEqual(self.jobs(), [])

    def test_a_shot_edited_after_approval_adds_no_job(self):
        self.make(looks=(), template="plain")
        project = self.shot / "project"
        blocking = project / "src/blocking.ts"
        with open(blocking, "a", encoding="utf-8") as out:
            out.write("\n// the same camera, and still not what was approved\n")
        with self.assertRaisesRegex(FactoryError, "changed after it was added.*src/blocking.ts"):
            jobs.add(self.home, "clip")
        blocking.write_bytes((self.source / "src/blocking.ts").read_bytes())
        for name in ("src/generated/extra.json", "public/extra.png", "src/looks/looks.json"):
            path = project / name
            path.parent.mkdir(exist_ok=True)
            path.write_text("{}", encoding="utf-8")
            with self.subTest(name), self.assertRaisesRegex(FactoryError, "changed after it was added.*" + name):
                jobs.add(self.home, "clip")
            path.unlink()
        focus = project / "src/generated/afdepth.json"
        kept = focus.read_bytes()
        focus.unlink()
        with self.assertRaisesRegex(FactoryError, "changed after it was added.*afdepth.json"):
            jobs.add(self.home, "clip")
        focus.write_bytes(kept)
        self.assertEqual(self.jobs(), [])
        # What a render of the shot itself leaves behind is not a change.
        for name in ("tools/out/track.json", "hyperframes/index.html", "tools/__pycache__/ff.cpython-312.pyc"):
            (project / name).parent.mkdir(exist_ok=True)
            (project / name).write_text("{}", encoding="utf-8")
        self.assertEqual(len(jobs.add(self.home, "clip")), 1)

        (self.shot / "source.json").unlink()
        with self.assertRaisesRegex(FactoryError, "source.json"):
            jobs.add(self.home, "clip")

    def test_the_track_must_have_the_presets_frame_rate(self):
        self.make(looks=(), template="plain")
        with mock.patch.dict(jobs.presets.PRESETS["reel"], fps=60), self.assertRaisesRegex(FactoryError, "30 fps.*reel.*60"):
            jobs.add(self.home, "clip")
        self.assertEqual(self.jobs(), [])

    def test_a_job_file_holds_only_known_fields(self):
        self.make(looks=(), template="plain")
        jobs.add(self.home, "clip")
        folder = jobs.folder_of(self.home) / "clip-plain-reel"
        good = json.loads((folder / "job.json").read_text(encoding="utf-8"))
        for change in ({"command": ["x"]}, {"version": 2}, {"id": "other"}, {"status": "checking"}, {"pid": -1}, {"frames": True},
                       {"when": "beat"}, {"look": {"id": "../x", "hash": "0"}}, {"preset": "story"}, {"shape": "1:1"}):
            (folder / "job.json").write_text(json.dumps(good | change), encoding="utf-8")
            with self.subTest(change), self.assertRaises(FactoryError):
                jobs.read_job(folder)


class CommandLineTests(FactoryCase):
    def run_ok(self, *args):
        result = factory(*args)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def test_from_a_scan_to_a_queued_job(self):
        refused = factory("scans", "allow", self.source, "--id", "queensboro", "--name", "Queensboro Plaza")
        self.assertIn("--owner-said", refused.stderr)
        self.run_ok("scans", "allow", self.source, "--id", "queensboro", "--name", "Queensboro Plaza", "--owner-said", "post it")
        self.assertIn("queensboro: Queensboro Plaza", self.run_ok("scans", "list"))
        refused = factory("shot", "add", self.source, "--scan", "queensboro", "--id", "crossing", "--beat", 2, "--cover", 5)
        self.assertIn("--people", refused.stderr)
        self.run_ok("shot", "add", self.source, "--scan", "queensboro", "--id", "crossing", "--beat", 2, "--cover", 5, "--people", "clear")
        refused = factory("make", "--template", "plain", "--shot", "queensboro/crossing", "--preset", "reel", "--id", "walk")
        self.assertEqual((refused.returncode, len(refused.stderr.strip().splitlines())), (1, 1), refused.stderr)
        self.run_ok("shot", "approve", "queensboro/crossing/9x16", "--owner-said", "yes")
        self.run_ok("make", "--template", "plain", "--shot", "queensboro/crossing", "--preset", "reel", "--id", "walk")
        self.assertIn("would add walk-plain-reel", self.run_ok("queue", "add", "walk", "--dry-run"))
        self.run_ok("queue", "add", "walk")
        self.assertIn("walk-plain-reel: queued, no estimate yet", self.run_ok("queue", "status"))
        self.run_ok("queue", "cancel", "walk-plain-reel")
        self.assertEqual(json.loads(self.run_ok("queue", "status", "--json"))["jobs"][0]["status"], "canceled")
        self.run_ok("queue", "retry", "walk-plain-reel")
        self.assertIn("walk-plain-reel: queued", self.run_ok("queue", "status"))


if __name__ == "__main__":
    unittest.main()

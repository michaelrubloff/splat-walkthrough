"""An approved shot is a frozen copy: nothing done to the film later can reach it."""
import copy
import json
import os
import unittest
from pathlib import Path
from unittest import mock

from factory_helpers import FactoryCase, deps, freeze, scans, shots, snapshot, write_ply
from store import FactoryError


class RefusalTests(FactoryCase):
    """The film's own scripts are replaced here: each case changes what they report."""

    def refused(self, pattern, track=None, project=None, **changes):
        data = json.dumps(self.track | (track or {})).encode()
        with mock.patch.object(shots, "export_track", return_value=data), mock.patch.object(freeze, "run_node"), \
                self.assertRaisesRegex(FactoryError, pattern) as caught:
            self.add(project, **changes)
        self.assertNotIn("\n", str(caught.exception))
        self.assertFalse(list(self.home.rglob("shot.json")))

    def test_the_track_must_suit_a_preset(self):
        self.refused("no preset uses 16:9", {"shape": "16:9"})
        self.refused("lasts 2 s", {"frameCount": 60})
        self.refused("120 fps.*30", {"fps": 120, "frameCount": 1200})
        self.refused("effects of its own", {"fx": {"items": [{"kind": "snow"}]}})
        self.refused("--beat 99 is outside", beat=99)
        self.refused("--cover -1 is outside", cover=-1)
        self.refused("not an id", shot="../up")

    def test_exposure_belongs_to_one_walk(self):
        project = self.film()
        path = project / "src/generated/exposure.json"
        for ev, wb in ((779, 779), (0, 779), (239, 0)):
            path.write_text(json.dumps({"ev": [0.1] * ev, "wb": [[1, 1, 1]] * wb}), encoding="utf-8")
            self.refused("exposure.json is for a walk of", project=project)
        frames = self.track["frameCount"]
        path.write_text(json.dumps({"ev": [0.1] * frames, "wb": []}), encoding="utf-8")
        self.assertEqual(shots._exposure(project, frames), "metered")
        path.unlink()
        self.assertEqual(shots._exposure(project, frames), "fixed")

    def test_the_project_must_be_a_current_hyperframes_one(self):
        project = self.film()
        for name, pattern in (("scripts/lookFiles.mts", "engine_sync.py"), ("scripts/hf-build.mts", "not a HyperFrames")):
            (project / name).unlink()
            self.refused(pattern, project=project)

    def test_failed_checks_refuse(self):
        def run(_project, script, *_args):
            if script == failing:
                raise FactoryError(f"scripts/{script}.mts failed: FAIL")
        for failing in ("fxcheck", "glidecheck"):
            with mock.patch.object(shots, "export_track", return_value=json.dumps(self.track).encode()), \
                    mock.patch.object(freeze, "run_node", run), self.assertRaisesRegex(FactoryError, failing):
                self.add()

    def test_the_camera_comparison_has_a_tolerance(self):
        camera = shots.camera_of(self.track)
        shots.check_camera(camera, self.track)
        near = copy.deepcopy(self.track)
        near["frames"][5]["pos"][0] += 0.0001
        near["frames"][6]["quat"] = [-v for v in near["frames"][6]["quat"]]
        shots.check_camera(camera, near)
        for change in (lambda t: t["frames"][5]["pos"].__setitem__(0, t["frames"][5]["pos"][0] + 0.01),
                       lambda t: t["frames"][5].update(focus=t["frames"][5]["focus"] + 0.01),
                       lambda t: t["frames"][5].update(pupilMm=t["frames"][5]["pupilMm"] + 0.1),
                       lambda t: t["frames"][5]["quat"].__setitem__(1, t["frames"][5]["quat"][1] + 0.01),
                       lambda t: t["frames"].pop(), lambda t: t.update(shape="4:5"), lambda t: t["camera"].update(hFov=70)):
            far = copy.deepcopy(self.track)
            change(far)
            with self.assertRaisesRegex(FactoryError, "not the approved one"):
                shots.check_camera(camera, far)


class ShotTests(FactoryCase):
    def test_a_shot_links_and_fingerprints_installed_snow(self):
        project = self.film()
        scene = project / "src/scene.json"
        scene.write_text(json.dumps(json.loads(scene.read_bytes()) | {"added": ["snow.ply"]}), encoding="utf-8")
        snow = project / "public/snow.ply"
        write_ply(snow, seed=1)
        folder, data, _ = self.add(project)
        self.assertTrue((folder / "project/public/snow.ply").samefile(snow))
        self.assertEqual([f["name"] for f in data["files"]], ["scene.ply", "snow.ply"])
        before = scans.fingerprints(self.home, project)
        self.assertEqual(data["files"][1]["hash"], before[1]["hash"])
        snow.unlink()
        write_ply(snow, seed=2)
        self.assertNotEqual(scans.fingerprints(self.home, project)[1]["hash"], before[1]["hash"])

    def test_a_shot_is_frozen_and_the_film_is_only_read(self):
        project = self.film()
        (project / "public/ambience.wav").write_bytes(b"sound one")
        (project / "public/old.ply").write_bytes(b"not named by the film")
        before = snapshot(project)
        folder, data, said = self.add(project)
        self.assertEqual(snapshot(project), before)
        self.assertEqual((data["shape"], data["frames"], data["exposure"], data["approved"]),
                         ("9:16", self.track["frameCount"], "fixed", None))
        self.assertIn("never metered", said[0])
        frozen = folder / "project"
        self.assertTrue((frozen / "public/scene.ply").samefile(project / "public/scene.ply"))
        self.assertFalse((frozen / "public/ambience.wav").samefile(project / "public/ambience.wav"))
        self.assertFalse((frozen / "public/old.ply").exists())
        for name in ("src/blocking.ts", "public/ambience.wav"):
            was = (frozen / name).read_bytes()
            with open(project / name, "ab") as out:
                out.write(b"\n// a later edit")
            self.assertEqual((frozen / name).read_bytes(), was)
        shots.check_camera(shots.read_camera(folder), json.loads(shots.export_track(frozen, "--require-autofocus")))
        install = deps.shared_install(frozen)
        self.assertIn(str(frozen), deps.live_users(install))

        with self.assertRaisesRegex(FactoryError, "not approved in 9:16"):
            shots.approved(self.home, "queensboro", "crossing", "9:16")
        with self.assertRaisesRegex(FactoryError, "expected text"):
            shots.approve(self.home, "queensboro/crossing/9x16", " ")
        shots.approve(self.home, "queensboro/crossing/9x16", "yes")
        shots.approved(self.home, "queensboro", "crossing", "9:16")
        with self.assertRaisesRegex(FactoryError, "no shot queensboro/crossing in 4:5"):
            shots.approved(self.home, "queensboro", "crossing", "4:5")
        with self.assertRaisesRegex(FactoryError, "never overwritten"):
            self.add()

    def test_a_shot_edited_before_approval_is_not_approved(self):
        folder, _, _ = self.add()
        with open(folder / "project/src/blocking.ts", "a", encoding="utf-8") as out:
            out.write("\n// later\n")
        with self.assertRaisesRegex(FactoryError, "changed after it was added.*src/blocking.ts"):
            shots.approve(self.home, "queensboro/crossing/9x16", "yes")
        self.assertIsNone(shots.read_shot(folder)["approved"])

    def test_a_walk_with_stale_focus_is_refused_with_the_commands(self):
        project = self.film()
        (project / "src/generated/afdepth.json").write_text('{"fps":30,"frames":779,"checksum":1,"depth":[]}', encoding="utf-8")
        with self.assertRaisesRegex(FactoryError, "autofocus.*afdepth.py"):
            self.add(project)

    def test_a_script_that_fails_says_why_on_one_line(self):
        project = self.film()
        with open(project / "src/blocking.ts", "a", encoding="utf-8") as out:
            out.write('\nimport "./generated/gone.json" with { type: "json" };\n')
        with self.assertRaisesRegex(FactoryError, r"export-track.mts failed: Error \[ERR_MODULE_NOT_FOUND\].*gone.json"):
            self.add(project)

    def test_an_interrupted_copy_leaves_no_shot(self):
        real = freeze.shutil.copy2
        def stop(source, target):
            if Path(source).name == "motion.ts":
                raise KeyboardInterrupt
            return real(source, target)
        with mock.patch.object(freeze.shutil, "copy2", stop), self.assertRaises(KeyboardInterrupt):
            self.add()
        self.assertEqual([p.name for p in self.home.rglob("*") if p.is_file()], ["scan-hashes.json"])
        self.assertEqual(list(shots.listing(self.home)), [])
        self.assertTrue((self.source / "public/scene.ply").is_file())

    def test_a_link_in_the_project_is_refused(self):
        project = self.film()
        (self.folder / "elsewhere").mkdir()
        for place in ("public/screens", "src/kinds/more"):
            deps.make_link(self.folder / "elsewhere", project / place)
            with self.assertRaisesRegex(FactoryError, "is a link"):
                freeze.project_file_list(project)
            deps.remove_link(project / place)
        freeze.project_file_list(project)

    def test_a_pending_shot_steps_aside(self):
        self.add(beat=1)
        _, data, _ = self.add(beat=2)
        self.assertEqual(data["beat"], 2)
        self.assertEqual(len(list(shots.listing(self.home))), 1)
        self.assertEqual(len(list((self.home / "shots/queensboro/crossing").iterdir())), 2)


if __name__ == "__main__":
    unittest.main()

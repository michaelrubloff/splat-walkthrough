import copy
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[2] / "core/tools"


def load(name):
    spec = importlib.util.spec_from_file_location(name, TOOLS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class EfficiencyTests(unittest.TestCase):
    def test_survey_coverage_requires_inspection_and_invalidates_changed_calibration(self):
        tool = load("survey_status")
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "src/generated").mkdir(parents=True)
            (root / "public").mkdir()
            capture = root / "public/scene.ply"
            capture.write_text("capture one")
            scene = root / "src/scene.json"
            scene.write_text('{"scale":1}')
            (root / "src/generated/survey.json").write_text('[{"yaw":0},{"yaw":90}]')
            initial = tool.inventory(root)
            self.assertEqual(initial["survey"]["unreviewed"], [0, 1])
            self.assertFalse((root / "tools/out").exists())
            tool.inventory(root, [0], "clear")
            marked = tool.inventory(root, [1], "uncertain", "Possible person at doorway")
            self.assertFalse(marked["survey"]["inspection_complete"])
            self.assertEqual(marked["survey"]["uncertain"], [1])
            found = tool.inventory(root, [1], "found", "Person at U2 V3; permission pending")
            self.assertTrue(found["survey"]["inspection_complete"])
            self.assertIn(1, found["survey"]["people_found"])
            scene.write_text('{"scale":2}')
            invalid = tool.inventory(root)["survey"]
            self.assertEqual(invalid["unreviewed"], [0, 1])
            self.assertTrue(invalid["previous_coverage_invalidated"])
            tool.inventory(root, [0, 1], "clear")
            capture.write_text("a different capture")
            self.assertFalse(tool.inventory(root)["survey"]["inspection_complete"])
            tool.inventory(root, [0, 1], "clear")
            capture.rename(root / "public/old.ply")
            capture.write_text("a different capture")
            self.assertTrue(tool.inventory(root)["survey"]["previous_coverage_invalidated"])
            with self.assertRaises(ValueError):
                tool.inventory(root, [2], "clear")
            lock = root / "tools/out/survey-review.lock"
            lock.write_text("another writer")
            with self.assertRaisesRegex(ValueError, "another writer"):
                tool.inventory(root, [0], "clear")
            self.assertEqual(lock.read_text(), "another writer")

    def test_fix_plan_limits_comparison_and_preserves_audio_check(self):
        tool = load("fixplan")
        before = {"frames": 300, "fps": 30, "steps": [1, 2], "perFrame": [{"x": i} for i in range(300)]}
        full = tool.plan(before, before, "v1.mp4", "v2.mp4", "3-5")
        self.assertEqual(full["mode"], "full")
        self.assertEqual(full["commands"], [[sys.executable, "-I", "tools/shotqa.py", "v2.mp4", "--",
                                            "--ref", "v1.mp4", "--expect", "3-5", "--psnr-min", "40", "--no-audio-ok"]])
        self.assertTrue(any("audio required" in check for check in full["required"]))
        after = copy.deepcopy(before)
        after["frames"] = 330
        after["perFrame"] += [{"x": 0}] * 30
        after["perFrame"][150]["x"] = -10
        prefix = tool.plan(before, after, "v1.mp4", "v2.mp4", "4-7")
        self.assertEqual(prefix["mode"], "prefix")
        self.assertEqual(prefix["prefix_frames"], 90)  # expected non-camera edits start earlier
        self.assertIn("--no-audio-ok", prefix["commands"][-2])
        self.assertEqual(prefix["commands"][-1][3:], ["v2.mp4", "--", "--no-audio-ok"])
        for cmd in prefix["commands"]:
            if cmd[0] == "ffmpeg":
                self.assertIn("-n", cmd)
                self.assertNotIn(cmd[-1], ("v1.mp4", "v2.mp4"))
        again = tool.plan(before, after, "tools/out/fixplan-after.mp4", "tools/out/fixplan-before.mp4", "4-7")
        self.assertNotEqual(prefix["commands"][1][-1], again["commands"][1][-1])
        short = tool.plan(before, after, "v1", "v2", "1.1-7")
        self.assertEqual(short["prefix_frames"], 3)
        self.assertTrue(any("vidqa.py" in check and "--no-audio-ok" in check for check in short["required"]))
        self.assertEqual([cmd[3] for cmd in short["commands"] if "tools/shotqa.py" in cmd], ["v2"])
        after["steps"].append(3)
        self.assertEqual(tool.plan(before, after, "v1", "v2", "4-7", legacy=True)["mode"], "manual")
        manual = tool.plan(before, after, "v1", "v2", "0-7")
        self.assertEqual(manual["mode"], "manual")
        self.assertEqual(manual["commands"][0][3:], ["v2", "--", "--no-audio-ok"])
        after["fps"] = 60
        self.assertEqual(tool.plan(before, after, "v1", "v2", "4-7")["mode"], "manual")
        for bad in ("nan-3", "-1-3", "4-3", "3", "inf-4"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                tool.plan(before, before, "v1", "v2", bad)

    def test_profile_separates_first_frame_and_keeps_last_graphics_aggregate(self):
        tool = load("profile_report")
        lines = ['[splat] profile-frame ' + json.dumps({"frame": i, "renderMs": t, "intervalMs": None if not i else t + 20})
                 for i, t in enumerate((1000, 10, 20))]
        lines += ['gfx-profile ' + json.dumps({"stage": "update", "piece": "sign", "count": count}) for count in (1, 300)]
        report = tool.summarize("\n".join(lines))
        self.assertEqual(report["first_frame"]["renderMs"], 1000)
        self.assertEqual(report["warm_frames_ms"]["renderMs"]["max"], 20)
        self.assertEqual(report["warm_frames_ms"]["renderMs"]["median"], 15)
        self.assertEqual(report["graphics_timings"][0]["count"], 300)

    def test_profile_cannot_replace_render_inputs_or_outputs_on_exit(self):
        tool = load("render_profile")
        with patch.object(tool.atexit, "register") as register:
            for path in ("film.mp4", "track.json", "engine.log", "profile.json.tmp"):
                with self.assertRaisesRegex(ValueError, "--profile"):
                    tool.RenderProfile("profile.json" if path.endswith(".tmp") else path, "test", protected=[path])
            register.assert_not_called()

    def test_failed_stage_still_records_time_and_failure(self):
        tool = load("render_profile")
        with tempfile.TemporaryDirectory() as d, patch.object(tool.atexit, "register"):
            path = Path(d) / "profile.json"
            profile = tool.RenderProfile(path, "test")
            with self.assertRaises(RuntimeError), profile.stage("capture"):
                raise RuntimeError("failed")
            profile.write()
            data = json.loads(path.read_text())
            self.assertFalse(data["success"])
            self.assertGreaterEqual(data["stages_seconds"]["capture"], 0)


if __name__ == "__main__":
    unittest.main()

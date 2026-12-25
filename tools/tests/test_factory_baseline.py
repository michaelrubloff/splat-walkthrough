"""The baseline's stages, its record of a failure, and its reference walk. Nothing is rendered."""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from factory_helpers import FactoryCase, ROOT, shots, freeze
import baseline


class BaselineTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.project = self.folder / "film"
        for name in ("src", "public", "scripts", "out"):
            (self.project / name).mkdir(parents=True)
        (self.project / "src/scene.json").write_text("{}", encoding="utf-8")
        (self.project / "public/scene.ply").write_bytes(b"ply\nelement vertex 12\nend_header\n")
        (self.project / "scripts/hf-build.mts").touch()

    def test_the_stages_in_order_use_tools_that_exist(self):
        plan = baseline.stages()
        self.assertEqual([name for name, _ in plan], ["focus and checks", "draft", "metering", "master", "checks", "sound", "cover"])
        for _, commands in plan:
            for command in commands:
                script = next((c for c in command if c.startswith(("tools/", "scripts/")) and c.endswith((".py", ".mts"))), None)
                if script:
                    self.assertTrue((ROOT / "core" / script).is_file() or (ROOT / "adapters/hyperframes" / script).is_file(), script)

    def test_a_failing_stage_stops_the_run_and_keeps_the_record(self):
        def say(text, code=0): return [sys.executable, "-I", "-c", f"print({text!r}); raise SystemExit({code})"]
        out = self.folder / "run-1.json"
        plan = [("draft", [say("tools/out/pv.mp4: 360 frames, 360x640, meter, 5 s (0.01 s per frame, 1 worker(s)), hardware GPU, webgpu (Test)")]),
                ("master", [say("bad", 3), say("never")]), ("cover", [say("never")])]
        with contextlib.redirect_stdout(io.StringIO()):
            baseline.measure(self.project, out, plan)
        record = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual((record["finished"], record["frames"], record["gpu"], record["splats"]), (False, 360, "webgpu (Test)", 12))
        self.assertEqual([[c["exit"] for c in s["commands"]] for s in record["stages"]], [[0], [3]])
        self.assertNotIn("never", out.with_suffix(".log").read_text(encoding="utf-8").replace("'never'", ""))

    def test_a_dry_run_runs_nothing(self):
        said = io.StringIO()
        with mock.patch.object(baseline, "measure", side_effect=AssertionError), contextlib.redirect_stdout(said):
            baseline.main([str(self.project), "--out", str(self.folder / "x.json"), "--dry-run"])
        self.assertIn("master: ", said.getvalue())
        self.assertFalse((self.folder / "x.json").exists())


class ReferenceWalkTests(FactoryCase):
    def test_the_reference_walk_is_a_twelve_second_vertical_glide(self):
        project = self.film()
        (project / "src/blocking.ts").write_bytes((ROOT / "factory/baseline/queensboro.blocking.ts").read_bytes())
        track = json.loads(shots.export_track(project))
        self.assertEqual((track["shape"], track["frameCount"]), ("9:16", 360))
        self.assertIn("PASS", freeze.run_node(project, "glidecheck"))


if __name__ == "__main__":
    unittest.main()

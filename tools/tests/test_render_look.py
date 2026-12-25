"""Run the command with a recording executor in a fresh project. Never launch an engine."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
DRIVER = """
import json, sys
from pathlib import Path
sys.path.insert(0, "tools")
import render_look as tool

def record(cmd):
    with open("calls", "a", encoding="utf-8") as f:
        f.write(json.dumps(cmd) + "\\n")
    if "tools/exposure.py" in cmd:
        Path(cmd[-1]).write_text('{"ev":[1]}')
    if "scripts/export-track.mts" in cmd:
        Path(cmd[cmd.index("--out")+1]).write_text("{}")
    for arg in cmd:
        if arg.startswith("--props="):
            with open("props", "a") as f:
                f.write(Path(arg.split("=", 1)[1]).read_text() + "\\n")
        if arg.endswith(".mp4") and "tools/exposure.py" not in cmd:
            Path(arg).touch()

def resolve(source, flags):
    with open("calls", "a") as f:
        f.write(json.dumps(["resolve",source,*flags]) + "\\n")
    return json.loads(Path("resolved").read_text())

tool.main(sys.argv[1:], run=record, resolve=resolve)
"""


class RenderLookTests(unittest.TestCase):
    """The recording executor replaces the renders. Exit status is checked with real child processes."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "Queensboro"
        (self.root / "tools").mkdir(parents=True)
        (self.root / "scripts").mkdir()
        for name in ("ff.py", "prio.py", "render_look.py"):
            shutil.copy(ROOT / "core/tools" / name, self.root / "tools")
        self.exposure = self.root / "src/generated/exposure.json"
        self.exposure.parent.mkdir(parents=True)
        self.exposure.write_bytes(b'{"ev":[0]}')
        self.result = dict(id="blue", engines=["remotion", "hyperframes", "playcanvas"],
                           needsMetering=False, background=None, fx={"items": []}, report=[])
        self.marker = self.root / "remotion.config.ts"
        self.marker.touch()

    def invoke(self, *args, ok=True):
        (self.root / "resolved").write_text(json.dumps({"look": self.result, "key": self.key}))
        log = self.root / "calls"
        log.unlink(missing_ok=True)
        p = subprocess.run([sys.executable, "-I", "-c", DRIVER, *args], cwd=self.root, timeout=10,
                           capture_output=True, text=True)
        self.assertEqual(p.returncode == 0, ok, p.stdout + p.stderr)
        self.stdout = p.stdout
        self.assertEqual(self.exposure.read_bytes(), b'{"ev":[0]}')
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    key = "walk-1"

    def test_engine_commands_and_choices(self):
        for marker, tool in (("remotion.config.ts", "remotion"), ("scripts/hf-build.mts", "hf_render"),
                             ("scripts/pc-render.mts", "pc_render")):
            self.marker.unlink()
            self.marker = self.root / marker
            self.marker.touch()
            for choice, comp in (("preview", "Preview"), ("final", "Walkthrough"), ("4k", "Walkthrough4K")):
                calls = self.invoke("blue", "--choice", choice, "--at", "beat", "--moment", "beat=4")
                self.assertEqual(calls[0][2:], ["--at", "beat", "--moment", "beat=4"])
                self.assertIn(tool, " ".join(calls[-1]))
                if tool == "remotion":
                    self.assertIn(comp, calls[-1])
                    self.assertTrue(any(a.startswith("--props=") for a in calls[-1]))
                else:
                    self.assertIn("--track", calls[-1])
                    self.assertEqual(calls[1][1:4], ["scripts/export-track.mts", "--look", "blue"])
                    if choice != "final":
                        self.assertIn("4K" if choice == "4k" else choice, calls[-1])
                self.assertFalse(any("tools/exposure.py" in c for c in calls))

    def test_versions_dry_run_and_engine_refusal(self):
        self.assertEqual(self.invoke("blue", "--dry-run"), [])
        self.assertIn("Walkthrough", self.stdout)
        self.assertFalse((self.root / "out").exists())
        self.result["engines"] = ["hyperframes"]
        self.assertEqual(len(self.invoke("blue", ok=False)), 1)
        self.result["engines"] = ["remotion"]
        for name in ("blue", "blue", "white"):
            self.result["id"] = name
            self.invoke(name)
        self.invoke("white", "--choice", "4k")
        self.assertEqual(sorted(p.name for p in (self.root / "out").iterdir()),
                         ["Queensboro_blue_master_v1.mp4", "Queensboro_blue_master_v2.mp4",
                          "Queensboro_white_master_v1.mp4", "Queensboro_white_v1_master_4k.mp4"])
        self.invoke("white", "--out", "out/Queensboro_white_master_v1.mp4", ok=False)
        self.invoke("white", "--out", str(self.exposure), ok=False)

    def test_meter_cache_and_props(self):
        self.result.update(needsMetering=True, background={"color": [0, 0, 1]})
        for key, count in (("walk-1", 1), ("walk-1", 0), ("walk-2", 1)):
            self.key = key
            calls = self.invoke("blue", "--held")
            self.assertEqual(sum("tools/exposure.py" in c for c in calls), count)
            props = [json.loads(line) for line in (self.root / "props").read_text().splitlines()]
            if count:
                self.assertTrue(props[-2]["debug"]["noFx"])
            self.assertEqual(props[-1]["look"]["exposure"], {"ev": [1]})
            self.assertFalse(props[-1]["withAudio"])
            self.assertTrue((self.root / "tools/out/looks/blue.exposure.json").is_file())

    def test_track_meter_gets_no_fx_and_final_gets_cached_exposure(self):
        self.marker.unlink()
        (self.root / "scripts/hf-build.mts").touch()
        self.result["needsMetering"] = True
        calls = self.invoke("blue", "--moment", "beat=4")
        self.assertIn("noFx=true", calls[2])
        self.assertIn("--exposure", calls[-2])
        self.assertIn("--track", calls[-1])
        self.assertEqual(calls[0][2:], ["--at", "beat", "--moment", "beat=4"])

    def test_changed_cache_contents_are_not_reused(self):
        self.result["needsMetering"] = True
        self.invoke("blue")
        (self.root / "tools/out/looks/blue.exposure.json").write_text('{"ev":[20]}')
        calls = self.invoke("blue")
        self.assertEqual(sum("tools/exposure.py" in c for c in calls), 1)

    def test_the_render_writes_its_output_in_place_and_marks_each_pass(self):
        # The window removes a canceled render's half-written file by this path, and restarts its count at each mark.
        self.result["needsMetering"] = True
        calls = self.invoke("blue", "--out", "out/blue.mp4")
        self.assertEqual(Path(calls[-1][calls[-1].index("Walkthrough") + 1]), Path("out/blue.mp4"))
        lines = self.stdout.splitlines()
        self.assertLess(lines.index("look: metering"), lines.index("look: rendering"))
        self.assertEqual([p.name for p in (self.root / "out").iterdir()], ["blue.mp4"])
        self.result["needsMetering"] = False
        self.invoke("blue", "--out", "out/plain.mp4")
        self.assertNotIn("look: metering", self.stdout.splitlines())

    def test_work_folders_left_by_a_killed_render_are_cleared_after_a_day(self):
        cache = self.root / "tools/out/looks"
        for name in (".work-old", ".work-new", "mine"):
            (cache / name).mkdir(parents=True)
        for name in (".work-old", "mine"):
            os.utime(cache / name, (1, 1))
        self.invoke("blue")
        self.assertEqual(sorted(p.name for p in cache.iterdir() if p.is_dir()), [".work-new", "mine"])

    def test_a_failed_child_keeps_its_exit_status_and_its_last_lines(self):
        code = "import sys; print('the page stopped', flush=True); sys.exit(7)"
        driver = ("import sys; sys.path.insert(0, 'tools'); import render_look; "
                  "render_look.execute([sys.executable, '-c', sys.argv[1]])")
        p = subprocess.run([sys.executable, "-I", "-c", driver, code], cwd=self.root, timeout=10,
                           capture_output=True, text=True)
        self.assertEqual(p.returncode, 7)
        self.assertIn("the page stopped", p.stdout)
        self.assertIn("exit 7", p.stderr)

    def test_a_source_that_is_not_an_id_or_named_file_is_refused_before_anything_runs(self):
        for bad in ("../blue", "blue.json.json", "Blue", "blue night", "blue\n", "--inspect", "a;b", "none.json/..", ""):
            with self.subTest(bad):
                self.assertEqual(self.invoke(bad, ok=False), [])

    def test_the_fit_report_is_printed_once_per_export(self):
        self.result["report"] = ["Start at 4 s."]
        self.invoke("blue")
        self.assertIn("Start at 4 s.", self.stdout)
        self.marker.unlink()
        (self.root / "scripts/hf-build.mts").touch()
        self.invoke("blue")
        self.assertNotIn("Start at 4 s.", self.stdout)  # export-track prints it

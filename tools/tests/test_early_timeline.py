"""First-prompt project creation with a real hard link and no installs or browser processes."""

import hashlib
import io
import json
import shlex
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import new_scan  # noqa: E402
import walk_progress  # noqa: E402


class EarlyTimelineTest(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory())) / "O'Brien & Co"
        self.skill = folder / "test skill"
        self.project = folder / "kitchen"
        self.scan = folder / "morning light.ply"
        src = self.skill / "core" / "src"
        src.mkdir(parents=True)
        (src / "motion.ts").touch()
        (src / "blocking.ts").write_text('export const SHAPE = "16:9";\n', encoding="utf-8")
        adapter = self.skill / "adapters" / "remotion"
        adapter.mkdir(parents=True)
        (adapter / "package.json").write_text('{"name": "starter"}', encoding="utf-8")
        fields = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2".split()
        header = "ply\nformat binary_little_endian 1.0\nelement vertex 1\n"
        header += "".join(f"property float {name}\n" for name in fields) + "end_header\n"
        self.capture = header.encode("ascii") + bytes(4 * len(fields))
        self.scan.write_bytes(self.capture)
        self.enterContext(mock.patch.object(new_scan, "__file__", str(self.skill / "tools" / "new_scan.py")))
        self.enterContext(mock.patch.object(new_scan.deps, "default_store", return_value=folder / "engines"))
        self.install = self.enterContext(mock.patch.object(new_scan.deps, "install"))
        self.launch = self.enterContext(mock.patch.object(new_scan.subprocess, "run"))
        self.out = self.enterContext(redirect_stdout(io.StringIO()))
        self.err = self.enterContext(redirect_stderr(io.StringIO()))
        self.command = ["node", str(self.skill / "review" / "review.mts"), "timeline", str(self.project)]

    def create(self, *options):
        new_scan.main(["--name", self.project.name, "--scan", str(self.scan), *options])

    def assert_project_ready(self):
        self.assertTrue((self.project / "public" / "scene.ply").samefile(self.scan))
        self.assertEqual(self.scan.read_bytes(), self.capture)
        for name in ("README.md", "STATE.md", "src/scene.json", "src/motion.ts", "package.json"):
            self.assertTrue((self.project / name).is_file(), name)

    def test_walkthrough_launches_once_after_install_before_preflight(self):
        def open_review(command, **kwargs):
            self.install.assert_called_once_with(str(self.project), local=False)
            self.assert_project_ready()
            self.assertIn("timeline: 1", (self.project / ".forked_from").read_text(encoding="utf-8").splitlines())
            self.assertIn('"9:16"', (self.project / "src/blocking.ts").read_text(encoding="utf-8"))
            self.assertEqual(command, self.command)
            self.assertFalse(kwargs.get("shell"))
            self.assertGreater(kwargs["timeout"], 0)
            self.assertNotIn("preflight.py", self.out.getvalue())
            return subprocess.CompletedProcess(command, 0)

        self.launch.side_effect = open_review
        self.create("--shape", "9:16", "--install", "--timeline")
        self.launch.assert_called_once()
        self.assertIn("preflight.py", self.out.getvalue())
        self.assertEqual(self.err.getvalue(), "")

    def test_unattended_install_stays_headless(self):
        self.create("--install")
        self.install.assert_called_once()
        self.launch.assert_not_called()
        self.assert_project_ready()
        self.assertFalse((self.project / "walk-brief.json").exists())
        self.assertNotIn("timeline: 1", (self.project / ".forked_from").read_text(encoding="utf-8").splitlines())

    def test_brief_and_explicit_choices_reach_timeline_as_data(self):
        text = 'From “entrance” to balcony.\n</script> $(echo test)'

        def open_review(*args, **kwargs):
            brief = json.loads((self.project / "walk-brief.json").read_bytes())
            blocking = (self.project / "src/blocking.ts").read_bytes()
            self.assertEqual(brief, dict(brief=text, duration=15.5, shape="4:5", start="entrance", end="balcony",
                                         subject="windows", reveal="panel",
                                         starterHash=hashlib.sha256(blocking).hexdigest()))
            self.assertNotIn(text.encode(), blocking)
            self.assertIn(b'"4:5"', blocking)
            return subprocess.CompletedProcess(self.command, 0)

        self.launch.side_effect = open_review
        self.create("--brief", text, "--duration", "15.5", "--shape", "4:5", "--start", "entrance",
                    "--end", "balcony", "--subject", "windows", "--reveal", "panel", "--timeline")
        self.launch.assert_called_once()
        self.assert_project_ready()
        previous = (self.project / "walk-brief.json").read_bytes()
        with self.assertRaisesRegex(SystemExit, "already exists"):
            self.create("--brief", "new")
        self.assertEqual(previous, (self.project / "walk-brief.json").read_bytes())

    def test_fork_never_carries_anchors_or_starter_stamp(self):
        self.create("--brief", "Walk", "--start", "door", "--end", "window")
        self.assertNotIn("shape", json.loads((self.project / "walk-brief.json").read_bytes()))
        new_scan.main(["--name", "second", "--scan", str(self.scan), "--from", str(self.project),
                       "--brief", "Another walk"])
        self.assertEqual(json.loads((self.project.parent / "second/walk-brief.json").read_bytes()),
                         {"brief": "Another walk"})
        self.launch.assert_not_called()

    def test_invalid_intent_cannot_leave_a_partial_project(self):
        for args in (["--duration", "1"], ["--brief", " "], ["--brief", "x", "--start", ""],
                     *[["--brief", "x", "--duration", s] for s in ("0", "-1", "inf", "NaN")]):
            with self.subTest(args=args), self.assertRaises(SystemExit):
                self.create(*args)
            self.assertFalse(self.project.exists())
        self.launch.assert_not_called()

    def test_install_failure_stops_before_launch_and_keeps_the_project(self):
        self.install.side_effect = new_scan.deps.DepsError("engine unavailable")
        with self.assertRaisesRegex(SystemExit, "engine unavailable"):
            self.create("--install", "--timeline")
        self.launch.assert_not_called()
        self.assert_project_ready()

    def test_missing_review_prints_setup_and_retry_without_recreating(self):
        self.launch.return_value = subprocess.CompletedProcess(self.command, 1)
        self.create("--install", "--timeline")
        self.launch.assert_called_once()
        self.assert_project_ready()
        warning = self.err.getvalue()
        self.assertIn("exit 1", warning)
        self.assertNotIn("new_scan.py", warning)
        setup = [sys.executable, "-I", str(self.skill / "tools" / "setup.py"), "--review"]
        for command in (setup, self.command):
            self.assertIn(new_scan.retry_command(command), warning)
        self.assertIn("preflight.py", self.out.getvalue())

    def test_timeout_keeps_link_and_retries_without_reinstalling_review(self):
        (self.skill / "review" / "node_modules").mkdir(parents=True)
        self.launch.side_effect = subprocess.TimeoutExpired(self.command, 105)
        self.create("--install", "--timeline")
        self.launch.assert_called_once()
        self.assert_project_ready()
        self.assertNotIn("--review", self.err.getvalue())
        self.assertIn(new_scan.retry_command(self.command), self.err.getvalue())

    def test_retry_quotes_spaces_apostrophes_and_ampersands(self):
        with mock.patch.object(new_scan, "WINDOWS", False):
            self.assertEqual(shlex.split(new_scan.retry_command(self.command)), self.command)
        with mock.patch.object(new_scan, "WINDOWS", True):
            command = new_scan.retry_command(self.command)
            self.assertTrue(command.startswith("& 'node' '"))
            self.assertIn("O''Brien & Co", command)
            self.assertIn("review.mts' 'timeline' '", command)
            self.assertTrue(command.endswith("kitchen'"))


class WalkProgressTest(unittest.TestCase):
    def setUp(self):
        self.project = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.state = {"projectDir": str(self.project), "api": 1, "pid": 55, "port": 12345, "startedAt": "now"}
        path = self.project / "review/out/window.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(self.state), encoding="utf-8")
        self.connection = self.enterContext(mock.patch.object(walk_progress.http.client, "HTTPConnection"))
        self.client = self.connection.return_value

    def replies(self, *records):
        self.client.getresponse.side_effect = [
            mock.Mock(status=200, read=mock.Mock(return_value=json.dumps(record).encode())) for record in records
        ]

    def test_only_plan_current_idle_project(self):
        self.replies(self.state, {"canPlan": True, "version": "123", "route": {"state": "idle"}}, {"ok": True})
        self.assertEqual(walk_progress.progress(self.project, True), {"ok": True})
        self.connection.assert_called_once_with("127.0.0.1", 12345, timeout=12)
        self.assertFalse(self.client.auto_open)
        writes = [c.args for c in self.client.request.call_args_list if c.args[0] == "POST"]
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][1], "/api/walk")
        self.assertEqual(json.loads(writes[0][2]), {"action": "plan", "version": "123"})
        self.client.close.assert_called_once()

    def test_wrong_window_never_gets_progress_request(self):
        for field, value in (("projectDir", str(self.project.parent)), ("port", 1), ("pid", 2), ("startedAt", "old")):
            self.replies({**self.state, field: value})
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "identity"):
                walk_progress.progress(self.project, True)
        self.assertEqual([c.args[1] for c in self.client.request.call_args_list], ["/api/v1/hello"] * 4)

    def test_duplicate_planning_and_unresolved_landmarks_do_not_post(self):
        for state in ("proposal", "planning", "validating", "ready", "edited", "idle"):
            self.replies(self.state, {"canPlan": state != "idle", "version": "123", "route": {"state": state}})
            with self.subTest(state=state), self.assertRaises(ValueError):
                walk_progress.progress(self.project, True)
        self.assertTrue(all(c.args[0] == "GET" for c in self.client.request.call_args_list))


if __name__ == "__main__":
    unittest.main()

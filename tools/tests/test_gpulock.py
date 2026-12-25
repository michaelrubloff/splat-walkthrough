import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import gpulock  # noqa: E402


class GpuLockTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name).resolve() / "gpu/lock.json"

    def record(self, **changes):
        self.path.parent.mkdir(exist_ok=True)
        data = {"name": "other", "pid": os.getpid(), "processStart": gpulock.process_start(os.getpid()),
                "since": "now", "host": "here", "token": "theirs", **changes}
        self.path.write_text(json.dumps(data), encoding="utf-8")

    def ended_process(self):
        child = subprocess.Popen([sys.executable, "-c", "pass"])
        child.wait(timeout=20)
        return child.pid

    def test_hold_and_release(self):
        with gpulock.hold("mine", path=self.path) as record:
            self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), record)
            self.assertEqual(gpulock.holder(self.path)["pid"], os.getpid())
            with self.assertRaisesRegex(gpulock.LockBusy, f"mine .process {os.getpid()} "):
                with gpulock.hold("second", path=self.path):
                    self.fail("two holders")
        self.assertFalse(self.path.exists())

    def test_released_after_an_error(self):
        with self.assertRaises(ZeroDivisionError), gpulock.hold("mine", path=self.path):
            1 / 0
        self.assertFalse(self.path.exists())

    def test_stale_locks_are_replaced(self):
        for changes in ({"pid": self.ended_process()}, {"processStart": "another process with this number"}, {"pid": "x"}):
            with self.subTest(changes):
                self.record(**changes)
                self.assertIsNone(gpulock.holder(self.path))
                with gpulock.hold("mine", path=self.path) as record:
                    self.assertEqual(gpulock.read(self.path)["token"], record["token"])

    def test_damaged_lock_is_replaced(self):
        self.path.parent.mkdir()
        self.path.write_text("{", encoding="utf-8")
        with gpulock.hold("mine", path=self.path):
            pass

    def test_never_releases_another_holders_lock(self):
        with gpulock.hold("mine", path=self.path):
            self.record()
        self.assertEqual(gpulock.read(self.path)["token"], "theirs")

    def test_waits_for_the_holder(self):
        self.record()
        said = []
        timer = threading.Timer(0.3, lambda: gpulock.patiently(self.path.unlink))
        timer.start()
        self.addCleanup(timer.join, 5)
        with gpulock.hold("mine", 20, path=self.path, say=said.append, poll_s=0.05):
            self.assertEqual(gpulock.read(self.path)["name"], "mine")
        self.assertEqual(len(said), 1)

    def test_only_one_of_several_processes_holds_it(self):
        self.record(pid=self.ended_process())
        script = ("import sys, time; sys.path.insert(0, sys.argv[1]); import gpulock; from pathlib import Path\n"
                  "with gpulock.hold('x', 40, path=sys.argv[2], poll_s=0.02):\n"
                  "    inside = Path(sys.argv[2]).with_name('inside'); inside.mkdir(); time.sleep(0.05); inside.rmdir()")
        children = [subprocess.Popen([sys.executable, "-c", script, str(ROOT / "tools"), str(self.path)]) for _ in range(4)]
        try:
            self.assertEqual([child.wait(timeout=50) for child in children], [0] * 4)
        finally:
            for child in children:
                child.kill()

    def test_a_lock_that_cannot_be_read_is_never_replaced(self):
        self.record()
        before = self.path.read_bytes()
        with mock.patch.object(gpulock, "PATIENCE", 0.1), mock.patch.object(Path, "read_text", side_effect=PermissionError("in use")), \
                self.assertRaises(PermissionError):
            gpulock.try_take(self.path, "mine")
        self.assertEqual(self.path.read_bytes(), before)

    def test_taken_and_released_while_others_read(self):
        # Each reader pauses between reads: three that never pause keep the file open the whole time on a machine with
        # few cores, and Windows then refuses to delete it for longer than PATIENCE.
        script = ("import sys, time\nwhile True:\n    try:\n        open(sys.argv[1]).read()\n    except OSError:\n        pass\n"
                  "    time.sleep(0.001)")
        readers = [subprocess.Popen([sys.executable, "-c", script, str(self.path)]) for _ in range(3)]
        try:
            for _ in range(150):
                with gpulock.hold("mine", 5, path=self.path):
                    pass
                self.assertFalse(self.path.exists())
        finally:
            for reader in readers:
                reader.kill()
                reader.wait()

    def test_command_line(self):
        env = {**os.environ, "SPLAT_GPU_LOCK": str(self.path)}

        def tool(*args):
            return subprocess.run([sys.executable, "-I", str(ROOT / "tools/gpulock.py"), *args], env=env, text=True,
                                  capture_output=True, timeout=30)
        self.assertEqual(tool("status").stdout.strip(), "free")
        code = "import sys, pathlib; sys.exit(7 if pathlib.Path(sys.argv[1]).exists() else 1)"
        self.assertEqual(tool("run", "--", sys.executable, "-c", code, str(self.path)).returncode, 7)
        self.record()
        self.assertIn("held by other", tool("status").stdout)
        busy = tool("run", "--wait", "0", "--", sys.executable, "-c", "pass")
        self.assertEqual((busy.returncode, "in use by other" in busy.stderr), (75, True))


if __name__ == "__main__":
    unittest.main()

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

    def test_skip_linked_lock_before_resolving(self):
        with mock.patch.dict(os.environ, SPLAT_GPU_LOCK=str(self.path)), mock.patch.object(gpulock.deps, "is_link", return_value=True):
            with self.assertRaisesRegex(gpulock.LockBusy, "regular"):
                gpulock.lock_path()
            self.assertFalse(self.path.exists())

    def test_orphan_launcher_still_holds_gpu(self):
        self.record(pid=self.ended_process(), child=os.getpid(), childStart=gpulock.process_start(os.getpid()))
        self.assertIsNone(gpulock.try_take(self.path, "next"))
        self.record(pid=self.ended_process(), child=os.getpid(), childStart="old")
        with gpulock.hold("next", path=self.path):
            self.assertEqual(gpulock.holder(self.path)["name"], "next")

    def test_release_leaves_a_live_render_reserved(self):
        with mock.patch.dict(os.environ, SPLAT_GPU_LOCK=str(self.path)):
            with gpulock.reserve("launcher", ".", min_free_mib=0) as record:
                gpulock.track_child(record, os.getpid())
            live = gpulock.holder()
            self.assertEqual(live["pid"], os.getpid())
            self.assertNotIn("child", live)
            self.assertIsNone(gpulock.try_take(self.path, "second"))

    def test_cancel_while_waiting_leaves_no_lock(self):
        def cancel(message):
            raise KeyboardInterrupt()
        with mock.patch.dict(os.environ, SPLAT_GPU_LOCK=str(self.path)), mock.patch.object(gpulock, "free_mib", return_value=(0, 1024)):
            with self.assertRaises(KeyboardInterrupt), gpulock.reserve("test", ".", cancel, wait_s=1, min_free_mib=1):
                self.fail()
            self.assertFalse(self.path.exists())

    def test_memory_wait_releases_the_lock_and_rechecks(self):
        reasons = []
        def waiting(why):
            reasons.append(why)
            self.assertIsNone(gpulock.holder())
        with mock.patch.dict(os.environ, SPLAT_GPU_LOCK=str(self.path)), \
                mock.patch.object(gpulock, "free_mib", side_effect=[(400, 2048), (1500, 2048)]):
            with gpulock.reserve("worker", self.path.parent, waiting, wait_s=3,
                                 min_free_mib=1024, poll_s=.01) as record:
                self.assertEqual(record["freeMiB"], 1500)
                self.assertEqual(gpulock.holder()["token"], record["token"])
            self.assertEqual(len(reasons), 1)
            self.assertIn("400 MiB", reasons[0])
            self.assertFalse(self.path.exists())

    def test_explicit_minimum_needs_telemetry(self):
        with mock.patch.dict(os.environ, SPLAT_GPU_LOCK=str(self.path)), mock.patch.object(gpulock, "free_mib", return_value=(None, None)):
            with self.assertRaisesRegex(gpulock.LockBusy, "cannot verify"), gpulock.reserve("test", ".", min_free_mib=1):
                self.fail()
            self.assertFalse(self.path.exists())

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

    def test_review_memory_warning_and_reservation(self):
        env = {**os.environ, "SPLAT_GPU_LOCK": str(self.path)}
        env.pop("SPLAT_GPU_MIN_FREE_MIB", None)
        project = self.path.parent.parent
        (project / "public").mkdir()
        (project / "public/scene.ply").write_bytes(bytes(2**19))

        def run(free, warn=True):
            code = ("import sys; sys.path.insert(0, sys.argv.pop(1)); import gpulock; "
                    f"gpulock.free_mib = lambda: ({free}, 2048); sys.exit(gpulock.main())")
            return subprocess.run([sys.executable, "-I", "-B", "-c", code, str(ROOT / "tools"),
                                   "run", "--wait", "0", "--project", str(project),
                                   *(["--warn-low-memory"] if warn else []), "--new-output", str(project / "out.mp4"),
                                   "--", sys.executable, "-I", "-c", "print('started')"],
                                  capture_output=True, text=True, env=env, timeout=15)

        self.assertEqual(run(400, warn=False).returncode, 75)
        env["SPLAT_GPU_MIN_FREE_MIB"] = ""
        low = run(400)
        self.assertEqual(low.returncode, 0, low.stderr)
        self.assertEqual(low.stdout.count("[gpulock] warning"), 1)
        self.assertRegex(low.stdout, r"Low graphics memory.*400 MiB free.*1,025 MiB")
        normal = "[gpulock] output reserved\nstarted\n"
        self.assertTrue(low.stdout.endswith(normal))
        for free in (None, 1025):
            result = run(free)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, normal, ""))

        env["SPLAT_GPU_MIN_FREE_MIB"] = "500"
        for free in (400, None):
            denied = run(free)
            self.assertEqual((denied.returncode, denied.stdout), (75, ""))
            self.assertIn("SPLAT_GPU_MIN_FREE_MIB", denied.stderr)
        env["SPLAT_GPU_MIN_FREE_MIB"] = "0"
        self.assertEqual(run(0).stdout, normal)
        self.assertFalse(self.path.exists())
        del env["SPLAT_GPU_MIN_FREE_MIB"]
        self.record()
        busy = run(400)
        self.assertEqual((busy.returncode, busy.stdout), (75, ""))
        self.assertIn("GPU is in use by other", busy.stderr)
        self.assertEqual(gpulock.holder(self.path)["token"], "theirs")

    def test_impossible_floor_and_tracking_failure(self):
        code = """
import sys
from unittest import mock
sys.path.insert(0, sys.argv.pop(1))
import gpulock
with mock.patch.object(gpulock.shutil, 'which', return_value='smi'), mock.patch.object(
        gpulock.subprocess, 'run', return_value=mock.Mock(returncode=0, stdout=b'400, 512')):
    try:
        with gpulock.reserve('test', '.', min_free_mib=1024, wait_s=60):
            raise AssertionError('accepted impossible floor')
    except gpulock.LockBusy as e:
        assert '512 MiB total' in str(e), e
with mock.patch.object(gpulock, 'track_child', side_effect=gpulock.LockBusy('changed')):
    sys.exit(gpulock.main(['run','--wait','0','--',sys.executable,'-I','-c','raise SystemExit(37)']))
"""
        result = subprocess.run([sys.executable, "-I", "-B", "-c", code, ROOT / "tools"],
                                env={**os.environ, "SPLAT_GPU_LOCK": str(self.path)}, timeout=15,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 37, result.stderr)
        self.assertIn("warning", result.stderr)
        self.assertFalse(self.path.exists())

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

"""tools/prio.py: a render keeps the computer awake, and is otherwise the same command."""
import _thread
import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from unittest import mock

PRIO = Path(__file__).resolve().parents[2] / "core/tools/prio.py"
spec = importlib.util.spec_from_file_location("prio_under_test", PRIO)
prio = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prio)


class Bounded(unittest.TestCase):
    def setUp(self):
        timer = threading.Timer(60, _thread.interrupt_main)
        timer.daemon = True
        timer.start()
        self.addCleanup(timer.cancel)


class KeepAwake(Bounded):
    def test_macos_starts_caffeinate_for_the_render(self):
        calls = []
        prio.keep_awake(4321, "darwin", lambda args, **kw: calls.append((args, kw)))
        (args, kw), = calls
        self.assertEqual(args, ["/usr/bin/caffeinate", "-i", "-w", "4321"])
        # The helper must not hold the render's output pipes open, or read its input.
        self.assertEqual(kw, dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))

    def test_a_missing_or_failing_helper_does_not_stop_the_render(self):
        for error in (FileNotFoundError("no caffeinate"), PermissionError("denied")):
            prio.keep_awake(1, "darwin", mock.Mock(side_effect=error))

    def test_other_systems_start_no_helper(self):
        for platform in ("linux", "win32"):
            start = mock.Mock()
            prio.keep_awake(1, platform, start)
            start.assert_not_called()

    def test_run_passes_its_own_child(self):
        with mock.patch.object(prio, "keep_awake") as keep:
            done = prio.run([sys.executable, "-c", "import os; print(os.getpid())"], stdout=subprocess.PIPE, text=True)
        (pid, platform), _ = keep.call_args
        self.assertEqual(platform, sys.platform)
        self.assertIsInstance(pid, int)
        if os.name != "nt":  # a Windows venv's python is a launcher with a child of its own
            self.assertEqual(int(done.stdout), pid)


class Run(Bounded):
    def test_exit_code_and_output_are_the_commands(self):
        code = "import sys; print('out'); print('err', file=sys.stderr); sys.exit(7)"
        done = prio.run([sys.executable, "-c", code], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (7, "out\n", "err\n"))
        line = subprocess.run([sys.executable, "-I", str(PRIO), "--", sys.executable, "-c", code],
                              capture_output=True, text=True, timeout=60)
        self.assertEqual((line.returncode, line.stdout, line.stderr), (7, "out\n", "err\n"))


@unittest.skipUnless(os.name == "nt", "Windows' execution state")
class WindowsAwake(Bounded):
    def setUp(self):
        super().setUp()
        patch = mock.patch.object(prio, "_execution_state")
        self.state = patch.start()
        self.addCleanup(patch.stop)

    def check_once_each(self):
        self.assertEqual([c.args[0] for c in self.state.call_args_list], [0x80000001, 0x80000000])

    def test_set_once_and_cleared_once(self):
        prio.run([sys.executable, "-c", "import time; time.sleep(1.2)"])
        self.check_once_each()

    def test_a_command_that_does_not_start_leaves_nothing_set(self):
        with self.assertRaises(OSError):
            prio.run(["no-such-program-for-prio"])
        self.assertEqual(self.state.call_count, 0)

    def test_cleared_when_interrupted(self):
        started = []
        real = subprocess.Popen

        def popen(*args, **kw):
            child = real(*args, **kw)
            started.append(child)
            child.communicate = mock.Mock(side_effect=KeyboardInterrupt)
            return child
        with mock.patch.object(prio.subprocess, "Popen", popen), self.assertRaises(KeyboardInterrupt):
            prio.run([sys.executable, "-c", "import time; time.sleep(30)"])
        started[0].kill()
        started[0].wait(10)
        self.check_once_each()

    def test_a_refusal_does_not_stop_the_render(self):
        self.state.side_effect = OSError("refused")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(prio.run([sys.executable, "-c", ""]).returncode, 0)
        self.assertEqual(err.getvalue(), "")


if __name__ == "__main__":
    unittest.main()

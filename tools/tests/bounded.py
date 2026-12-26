"""A time limit for a test that also works while the test waits for a program it started."""
import _thread
import subprocess
import threading
import unittest
from unittest import mock


class Bounded(unittest.TestCase):
    """After LIMIT seconds: stop the programs this test started and fail it. On Windows an interrupt does not reach a
    test that waits for a child, so only the child's end does. A test without a running child is interrupted."""
    LIMIT = 60

    def setUp(self):
        self._children, self._late = [], False
        real = subprocess.Popen

        def start(*args, **kw):
            child = real(*args, **kw)
            self._children.append(child)
            return child
        patch = mock.patch.object(subprocess, "Popen", start)
        patch.start()
        self.addCleanup(self._in_time)
        self.addCleanup(patch.stop)
        timer = threading.Timer(self.LIMIT, self._stop)
        timer.daemon = True
        timer.start()
        self.addCleanup(timer.cancel)

    def _stop(self):
        self._late = True
        running = [child for child in self._children if child.poll() is None]
        for child in running:
            child.kill()
        if not running:
            _thread.interrupt_main()

    def _in_time(self):
        self.assertFalse(self._late, f"took more than {self.LIMIT} s")

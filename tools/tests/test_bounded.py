"""bounded.py: a test that hangs is stopped, also while it waits for a program."""
import subprocess
import sys
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
HANG = """
import sys, time, unittest
sys.path[:0] = sys.argv[1:3]
import prio
from bounded import Bounded

class Hang(Bounded):
    LIMIT = 1
    def test_child(self):
        prio.run([sys.executable, "-c", "import time; time.sleep(30)"])
    def test_loop(self):
        while True:
            time.sleep(0.01)

unittest.main(argv=["x", "Hang." + sys.argv[3]])
"""


class BoundedTests(unittest.TestCase):
    def hang(self, name):
        start = time.monotonic()
        done = subprocess.run([sys.executable, "-I", "-c", HANG, str(HERE),
                               str(HERE.parents[1] / "core/tools"), name], capture_output=True, text=True, timeout=60)
        self.assertNotEqual(done.returncode, 0)
        self.assertLess(time.monotonic() - start, 20)
        return done.stderr

    def test_a_wait_for_a_child_ends_and_fails(self):
        self.assertIn("took more than 1 s", self.hang("test_child"))

    def test_a_loop_is_interrupted(self):
        self.assertIn("KeyboardInterrupt", self.hang("test_loop"))


if __name__ == "__main__":
    unittest.main()

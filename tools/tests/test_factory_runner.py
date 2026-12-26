"""The queue's bookkeeping, with a fake render in each job's own project. No engine and no GPU."""
import contextlib
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
FACTORY = ROOT / "factory"
sys.path.insert(0, str(FACTORY))
import store
from store import FactoryError
import jobs
import launch
import runner
import scans

# tools/plan.json: what each attempt does. "wait" ends when tools/go appears, or after a minute.
FAKE = '''
import json, os, re, sys, time
from pathlib import Path
args = sys.argv[1:]
out = Path(args[args.index("--out") + 1])
attempt = int(re.search(r"_a(\\d+)\\.partial\\.mp4$", out.name)[1])
Path("tools/pid").write_text(str(os.getpid()))
with open("tools/calls", "a") as log:
    log.write(json.dumps([Path(sys.argv[0]).as_posix(), *args, os.environ.get("HYPERFRAMES_RENDER_DETACHED")]) + "\\n")
plan = json.loads(Path("tools/plan.json").read_text())
do = plan[min(attempt, len(plan)) - 1]
out.write_bytes(b"half")
print("frame 1", flush=True)
if do == "wait":
    until = time.monotonic() + 60
    while not Path("tools/go").exists() and time.monotonic() < until:
        time.sleep(0.05)
if do == "fail":
    print("the page stopped: \\x1b[31mno GPU", flush=True)
    sys.exit(7)
out.write_bytes(b"" if do == "empty" else b"video")
'''
DRIVER = f'''
import sys
sys.path.insert(0, {str(FACTORY)!r})
import runner
runner.MIN_FREE_GIB = 0
runner.POLL_S = 0.05
runner.main()
'''


def wait_for(check, seconds=40):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        found = check()
        if found:
            return found
        time.sleep(0.05)
    raise AssertionError("waited too long")


class RunnerCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve() / "home"
        (self.home / "queue/jobs").mkdir(parents=True)
        self.script = self.home / "driver.py"
        self.script.write_text(DRIVER, encoding="utf-8")
        for name, value in (("POLL_S", 0.02), ("MIN_FREE_GIB", 0)):
            patch = mock.patch.object(runner, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def job(self, name, *plan, look=None, when=None, moment=None, listed=True, scan=b"queensboro", **changes):
        folder = jobs.folder_of(self.home) / name
        for sub in ("src", "public", "tools"):
            (folder / "project" / sub).mkdir(parents=True)
        project = folder / "project"
        (project / "src/scene.json").write_text("{}", encoding="utf-8")
        (project / "public/scene.ply").write_bytes(scan)
        for tool in ("hf_render.py", "render_look.py"):
            (project / "tools" / tool).write_text(FAKE, encoding="utf-8")
        (project / "tools/plan.json").write_text(json.dumps(plan or ["ok"]), encoding="utf-8")
        if listed and not scans.read_list(self.home):
            scans.allow(self.home, project, "queensboro", "Queensboro Plaza", "post it")
        files = [f | {"splats": 1000} for f in scans.fingerprints(self.home, project)]
        data = {"format": "splat-walkthrough-job", "version": 1, **dict.fromkeys(jobs.FIELDS), "id": name, "clip": "clip",
                "scan": "queensboro", "shot": "crossing", "shape": "9:16", "preset": "reel", "template": "plain", "frames": 300,
                "look": look and {"id": look, "hash": "0" * 64}, "when": when, "moment": moment, "files": files,
                "skillVersion": "v1", "status": "queued", "attempts": 0, "addedAt": jobs.now()} | changes
        jobs.write_job(folder, data)
        return folder

    def read(self, folder):
        return jobs.read_job(folder)

    def calls(self, folder):
        path = folder / "project/tools/calls"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def run_queue(self):
        said = io.StringIO()
        with contextlib.redirect_stdout(said):
            why = runner.Runner(self.home).run()
        self.said = said.getvalue()
        return why


class QueueTests(RunnerCase):
    def test_a_render_that_works(self):
        folder = self.job("one")
        self.assertEqual(self.run_queue(), "nothing is queued")
        job = self.read(folder)
        self.assertEqual((job["status"], job["attempts"], job["output"], job["error"], job["pid"]),
                         ("done", 1, "video/one_a1.mp4", None, None))
        self.assertEqual((folder / job["output"]).read_bytes(), b"video")
        self.assertEqual(len(list((folder / "video").iterdir())), 1)
        self.assertEqual(self.run_queue(), "nothing is queued")
        self.assertEqual(len(self.calls(folder)), 1)

    def test_the_exact_command_and_environment(self):
        plain = self.job("plain")
        beat = self.job("beat", look="night", when="beat", moment=2.5)
        held = self.job("held", look="night", when="held")
        self.run_queue()
        def out(folder): return str(folder / "video" / (folder.name + "_a1.partial.mp4"))
        self.assertEqual(self.calls(plain), [["tools/hf_render.py", "--out", out(plain), "--res", "1080p", "1"]])
        self.assertEqual(self.calls(beat), [["tools/render_look.py", "night", "--choice", "final", "--at", "beat", "--moment",
                                             "beat=2.5", "--out", out(beat), "1"]])
        self.assertEqual(self.calls(held), [["tools/render_look.py", "night", "--choice", "final", "--held", "--out", out(held), "1"]])

    def test_a_failure_is_tried_once_more(self):
        folder, empty = self.job("once", "fail", "ok"), self.job("empty", "empty")
        self.run_queue()
        job = self.read(folder)
        self.assertEqual((job["status"], job["attempts"], job["output"]), ("done", 2, "video/once_a2.mp4"))
        self.assertTrue((folder / "video/once_a1.partial.mp4").exists())
        job = self.read(empty)
        self.assertEqual((job["status"], job["attempts"]), ("failed", 2))
        self.assertIn("without a video", job["error"])

    def test_three_failures_in_a_row_stop_the_queue(self):
        folders = [self.job(f"bad-{i}", "fail") for i in range(3)] + [self.job("good")]
        self.assertEqual(self.run_queue(), "3 jobs in a row failed")
        job = self.read(folders[0])
        self.assertEqual((job["status"], job["attempts"]), ("failed", 2))
        self.assertTrue(job["error"].startswith("exit 7\n"))
        self.assertIn("no GPU", job["error"])
        self.assertNotIn("\x1b", job["error"])
        self.assertEqual(self.read(folders[3])["status"], "queued")

    def test_the_time_limit_ends_the_render(self):
        folder = self.job("slow", "wait")
        with mock.patch.object(runner, "MAX_JOB_MINUTES", 1 / 60), mock.patch.object(runner, "MAX_TRIES", 1):
            self.run_queue()
        self.assertEqual(self.read(folder)["status"], "failed")
        self.assertIn("took longer", self.read(folder)["error"])
        self.assertIsNone(launch.process_stamp(int((folder / "project/tools/pid").read_text())))

    def test_stop_cancel_and_retry(self):
        first, second = self.job("first"), self.job("second")
        runner.ask(self.home, "first", "cancel")
        self.assertEqual(runner.shown_status(first, self.read(first), False), "canceled")
        self.run_queue()
        self.assertEqual([self.read(f)["status"] for f in (first, second)], ["canceled", "done"])
        for job, what in (("second", "cancel"), ("second", "retry"), ("first", "cancel"), ("other", "retry"), ("../x", "retry")):
            with self.assertRaises(FactoryError):
                runner.ask(self.home, job, what)
        runner.ask(self.home, "first", "retry")
        runner.mark(self.home / "queue", "stop")
        self.assertEqual(self.run_queue(), "stopped as asked")
        self.assertEqual(self.run_queue(), "nothing is queued")
        self.assertEqual(self.read(first)["status"], "done")

    def test_a_scan_taken_off_the_list_or_changed_is_not_rendered(self):
        folders = [self.job(f"gone-{i}") for i in range(4)]
        scans.remove(self.home, "queensboro")
        self.assertEqual(self.run_queue(), "nothing is queued")
        for folder in folders:
            self.assertEqual(self.read(folder)["status"], "failed")
            self.assertIn("not on the posted-scans list", self.read(folder)["error"])
            self.assertEqual(self.calls(folder), [])
        folder = self.job("changed")
        (folder / "project/public/scene.ply").write_bytes(b"chambers")
        scans.allow(self.home, folder / "project", "chambers", "Chambers Street", "post it")
        self.run_queue()
        self.assertIn("not a file of the posted scan", self.read(folder)["error"])

    def test_low_disk_space_starts_nothing(self):
        folder = self.job("one")
        with mock.patch.object(runner, "MIN_FREE_GIB", 10 ** 9):
            self.assertIn("GiB free", self.run_queue())
        self.assertEqual((self.read(folder)["status"], self.calls(folder)), ("queued", []))

    def test_a_job_file_with_a_command_is_never_run(self):
        folder, good = self.job("bad", command=["x"]), self.job("good")
        self.assertEqual(self.run_queue(), "nothing is queued")
        self.assertEqual((self.calls(folder), self.read(good)["status"]), ([], "done"))
        self.assertIn("skipped bad", self.said)

    def test_what_an_earlier_runner_left_running(self):
        stamp = launch.process_stamp(os.getpid())
        live = self.job("live", status="running", pid=os.getpid(), pidStarted=stamp)
        waiting = self.job("waiting")
        self.assertIn(f"live is still being rendered by process {os.getpid()}", self.run_queue())
        self.assertEqual([self.read(f)["status"] for f in (live, waiting)], ["running", "queued"])
        # The same process id with another start time is another program.
        jobs.write_job(live, self.read(live) | {"pidStarted": stamp + "0"})
        self.assertEqual(self.run_queue(), "nothing is queued")
        self.assertEqual([self.read(f)["status"] for f in (live, waiting)], ["interrupted", "done"])
        self.assertEqual(self.calls(live), [])
        unknown, waiting = self.job("unknown", status="running"), self.job("waiting-2")
        self.assertIn("may still be alive", self.run_queue())
        self.assertEqual([self.read(f)["status"] for f in (unknown, waiting)], ["interrupted", "queued"])

    def test_the_estimate_is_the_median_of_matching_jobs(self):
        folder = self.job("one")
        self.assertIsNone(runner.estimate(self.home, self.read(folder)))
        self.run_queue()
        rows = [json.loads(line) for line in (self.home / "queue/history.jsonl").read_text(encoding="utf-8").splitlines()]
        self.assertEqual((len(rows), rows[0]["preset"], rows[0]["splats"], rows[0]["look"]), (1, "reel", 1000, None))
        history = [rows[0] | {"seconds": s} for s in (30, 60, 600)] + [rows[0] | {"seconds": 1, "look": "night"}]
        text = "not json\n[]\n" + "".join(json.dumps(row) + "\n" for row in history)
        (self.home / "queue/history.jsonl").write_text(text, encoding="utf-8")
        self.assertEqual(runner.estimate(self.home, self.read(folder) | {"frames": 600}), 120)


class ProcessTests(RunnerCase):
    """Real processes: the launcher, the lock, and a runner that dies."""

    def setUp(self):
        super().setUp()
        self.addCleanup(self.end_everything)

    def end_everything(self):
        for folder in jobs.folder_of(self.home).iterdir():
            (folder / "project/tools/go").touch()
        beat = launch.read_beat(self.home)
        if beat and beat["alive"]:
            with contextlib.suppress(AssertionError):
                wait_for(lambda: not launch.is_alive(beat["pid"], beat["started"]), 20)
            if launch.is_alive(beat["pid"], beat["started"]):
                os.kill(beat["pid"], signal.SIGTERM)
        for path in jobs.folder_of(self.home).glob("*/project/tools/pid"):
            wait_for(lambda path=path: not launch.process_stamp(int(path.read_text())), 20)

    def start(self):
        return launch.start(self.home, self.script, say=lambda *_: None)

    def ended(self, pid):
        """The message of this runner once it has ended."""
        beat = wait_for(lambda: (b := launch.read_beat(self.home)) and b["pid"] == pid and not b["alive"] and b)
        return beat["message"]

    def running(self, folder):
        def check():
            with contextlib.suppress(FactoryError):
                job = self.read(folder)
                return job["status"] == "running" and job["pid"] and (folder / "project/tools/pid").exists() and job
        return wait_for(check)

    def start_and_leave(self):
        """Start the queue from a parent that exits at once, as a closed terminal or an ended agent does. Its output is
        piped: a runner that held on to the pipe would block this call."""
        code = f"import sys; sys.path.insert(0, {str(FACTORY)!r}); import launch; from pathlib import Path; " \
               "print(launch.start(Path(sys.argv[1]), sys.argv[2]))"
        result = subprocess.run([sys.executable, "-I", "-c", code, str(self.home), str(self.script)],
                                capture_output=True, text=True, timeout=90)
        self.assertEqual(result.returncode, 0, result.stderr)
        return int(result.stdout.splitlines()[-1])

    def test_a_render_outlives_the_program_that_started_the_queue(self):
        folder = self.job("one", "wait")
        pid = self.start_and_leave()
        self.running(folder)
        (folder / "project/tools/go").touch()
        self.assertEqual(self.ended(pid), "nothing is queued")
        self.assertEqual(self.read(folder)["status"], "done")

    def test_a_second_runner_names_the_first_and_leaves(self):
        folder = self.job("one", "wait")
        pid = self.start_and_leave()
        self.running(folder)
        with self.assertRaisesRegex(FactoryError, f"runner {pid} is working already"):
            self.start()
        self.assertEqual(len(self.calls(folder)), 1)

    def test_cancel_ends_a_running_render(self):
        folder, after = self.job("one", "wait"), self.job("two")
        pid = self.start_and_leave()
        render = self.running(folder)
        runner.ask(self.home, "one", "cancel")
        self.assertEqual(self.ended(pid), "nothing is queued")
        self.assertEqual([self.read(f)["status"] for f in (folder, after)], ["canceled", "done"])
        self.assertFalse(launch.is_alive(render["pid"], render["pidStarted"]))
        self.assertFalse((folder / "video/one_a1.mp4").exists())

    def test_a_killed_runner_never_leads_to_two_renders(self):
        folder, waiting = self.job("one", "wait"), self.job("two")
        first = self.start_and_leave()
        render = self.running(folder)
        os.kill(first, signal.SIGTERM)
        wait_for(lambda: launch.process_stamp(first) is None)
        self.assertEqual(runner.shown_status(folder, self.read(folder), False), "running")
        self.assertTrue(launch.is_alive(render["pid"], render["pidStarted"]))

        # start() returns at the first heartbeat, and this process is the launcher the runner waits for.
        with mock.patch.object(launch, "process_stamp", side_effect=lambda pid, real=launch.process_stamp:
                               None if pid == os.getpid() else real(pid)):
            second = self.start()
            self.assertIn("still being rendered", self.ended(second))
            self.assertEqual(self.calls(waiting), [])
            (folder / "project/tools/go").touch()
            wait_for(lambda: not launch.is_alive(render["pid"], render["pidStarted"]))
            self.assertEqual(runner.shown_status(folder, self.read(folder), False), "interrupted")
            third = self.start()
            self.assertEqual(self.ended(third), "nothing is queued")
            self.assertEqual([self.read(f)["status"] for f in (folder, waiting)], ["interrupted", "done"])
            self.assertEqual(len(self.calls(folder)), 1)
            runner.ask(self.home, "one", "retry")
            self.ended(self.start())
        self.assertEqual((self.read(folder)["status"], self.read(folder)["output"]), ("done", "video/one_a2.mp4"))


if __name__ == "__main__":
    unittest.main()

"""The queue's one worker. factory.py queue start starts it detached; it renders queued jobs one at a time, records what
happened, and ends when nothing is left. It alone changes a job.json. Commands reach it as marker files."""
import argparse
import datetime
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import store
from store import FactoryError
import jobs
import launch
import scans

MIN_FREE_GIB = 20
MAX_JOB_MINUTES = 45
MAX_TRIES = 2
MAX_FAILED_IN_A_ROW = 3
POLL_S = 0.5
BEAT_S = 5
LAUNCHER_WAIT_S = 60


# ---- commands, which any process may give ----

def mark(folder, name):
    (folder / name).write_text(jobs.now() + "\n", encoding="utf-8")


def unmark(folder, name):
    (folder / name).unlink(missing_ok=True)


def marked(folder, name):
    return (folder / name).exists()


def shown_status(folder, job, working):
    """The status with what the runner has not recorded yet: a command, or its own end. working: a runner is alive."""
    status = job["status"]
    if status == "running" and not working and not launch.is_alive(job["pid"], job["pidStarted"]):
        status = "interrupted"
    if marked(folder, "cancel") and status in ("queued", "interrupted"):
        return "canceled"
    if marked(folder, "retry") and status in ("failed", "canceled", "interrupted"):
        return "queued"
    return status


def ask(home, job_id, what):
    folder = jobs.folder_of(home) / store.ident(job_id, "job")
    if not folder.is_dir():
        raise FactoryError(f"no job {job_id}")
    beat = launch.read_beat(home)
    status = shown_status(folder, jobs.read_job(folder), bool(beat and beat["alive"]))
    allowed = {"cancel": ("queued", "running", "interrupted"), "retry": ("failed", "canceled", "interrupted")}[what]
    if status not in allowed:
        raise FactoryError(f"{job_id} is {status}, so there is nothing to {what}")
    unmark(folder, "retry" if what == "cancel" else "cancel")
    mark(folder, what)


# ---- one job ----

def command(folder, job, out):
    """Built here from checked fields. A job file cannot add to it."""
    python = [sys.executable, "-I"]
    if not job["look"]:
        return [*python, "tools/hf_render.py", "--out", str(out), "--res", "1080p"]
    when = ["--held"] if job["when"] == "held" else ["--at", "beat", "--moment", f"beat={job['moment']}"]
    return [*python, "tools/render_look.py", job["look"]["id"], "--choice", "final", *when, "--out", str(out)]


def render_env():
    # HyperFrames ends a render when any ancestor process exits, unless this is set.
    return dict(os.environ, HYPERFRAMES_RENDER_DETACHED="1")


def last_lines(log, at, count=20):
    with open(log, "rb") as said:
        said.seek(at)
        lines = said.read().decode("utf-8", "replace").splitlines()
    return re.sub(r"[^\n\x20-\x7e\xa0-\uffff]", "", "\n".join(lines[-count:]))[-4000:]


class Runner:
    def __init__(self, home, token=""):
        self.home, self.token = home, token
        self.queue = home / "queue"
        self.pid, self.stamp = os.getpid(), launch.process_stamp(os.getpid())

    def beat(self, state, job=None, message=None):
        self.beaten = time.monotonic()
        store.write_json(self.queue / "runner.json", {
            "format": "splat-walkthrough-runner", "version": 1, "token": self.token, "pid": self.pid, "started": self.stamp,
            "beatAt": jobs.now(), "state": state, "job": job, "message": message})

    def settle(self):
        """Jobs that an earlier runner left running. Never render beside a render that may still be alive."""
        unclear = []
        for folder, job, _ in jobs.load(self.home):
            if not job or job["status"] != "running":
                continue
            if launch.is_alive(job["pid"], job["pidStarted"]):
                return (f"{job['id']} is still being rendered by process {job['pid']}, which an earlier runner started. "
                        "Start the queue again when it has ended")
            if job["pid"] is None:
                unclear.append(job["id"])
            self.finish(folder, job, "interrupted", "the runner ended during this render")
        if unclear:
            return (f"{', '.join(unclear)}: the runner ended as this render started, so it may still be alive. Check that no "
                    "render is running, then start the queue again")

    def finish(self, folder, job, status, error=None):
        job.update(status=status, error=error, finishedAt=jobs.now(), pid=None, pidStarted=None)
        jobs.write_job(folder, job)
        print(f"{job['finishedAt']} {job['id']}: {status}" + (f" ({error.splitlines()[-1][:300]})" if error else ""))

    def read_markers(self, folder, job):
        if marked(folder, "retry"):
            if job["status"] in ("failed", "canceled", "interrupted"):
                job.update(status="queued", error=None, finishedAt=None)
                jobs.write_job(folder, job)
            unmark(folder, "retry")
        if marked(folder, "cancel"):
            if job["status"] in ("queued", "interrupted"):
                self.finish(folder, job, "canceled")
            unmark(folder, "cancel")

    def next_job(self):
        for folder, job, problem in jobs.load(self.home):
            if problem:
                if folder.name not in self.skipped:
                    print(f"skipped {folder.name}: {problem}")
                    self.skipped.add(folder.name)
                continue
            self.read_markers(folder, job)
            if job["status"] == "queued":
                return folder, job

    def attempt(self, folder, job):
        """One render. Returns None when it worked, else why not."""
        video = folder / "video"
        video.mkdir(exist_ok=True)
        job.update(status="running", attempts=job["attempts"] + 1, startedAt=jobs.now(), finishedAt=None, pid=None, pidStarted=None)
        jobs.write_job(folder, job)
        out = video / f"{job['id']}_a{job['attempts']}.partial.mp4"
        log = folder / "log.txt"
        started, why = time.monotonic(), None
        with open(log, "ab") as said:
            said.write(f"--- attempt {job['attempts']}, {job['startedAt']}\n".encode())
            said.flush()
            at = said.tell()
            render = subprocess.Popen(command(folder, job, out), cwd=folder / "project", env=render_env(),
                                      stdin=subprocess.DEVNULL, stdout=said, stderr=subprocess.STDOUT, **launch.own_group())
        try:
            job.update(pid=render.pid, pidStarted=launch.process_stamp(render.pid))
            jobs.write_job(folder, job)
            while render.poll() is None:
                if marked(folder, "cancel"):
                    why = "canceled"
                elif time.monotonic() - started > MAX_JOB_MINUTES * 60:
                    why = f"the render took longer than {MAX_JOB_MINUTES:g} minutes"
                if why:
                    launch.end_tree(render)
                    break
                if time.monotonic() - self.beaten > BEAT_S:
                    self.beat("working", job["id"])
                time.sleep(POLL_S)
        except Exception:
            launch.end_tree(render)  # an error here must not leave a render that nobody watches
            raise
        if why:
            return why
        if render.returncode:
            return f"exit {render.returncode}\n{last_lines(log, at)}"
        if not out.is_file() or not out.stat().st_size:
            return f"the render ended without a video\n{last_lines(log, at)}"
        final = out.with_name(out.name.replace(".partial", ""))
        store.replace(out, final)
        job.update(output=f"video/{final.name}", renderSeconds=round(time.monotonic() - started, 1))

    def work(self, folder, job):
        """Render one job. Returns its status."""
        project = folder / "project"
        try:
            files = scans.fingerprints(self.home, project)
            scans.check_posted(self.home, files, job["scan"])
            if files != [{k: f[k] for k in ("name", "size", "hash")} for f in job["files"]]:
                raise FactoryError("the scan files are not the ones this job was made with")
        except FactoryError as exc:
            self.finish(folder, job, "failed", str(exc))
            return "refused"
        for _ in range(MAX_TRIES):
            why = self.attempt(folder, job)
            if why is None:
                self.finish(folder, job, "done")
                with open(self.queue / "history.jsonl", "a", encoding="utf-8", newline="\n") as out:
                    out.write(json.dumps({"at": job["finishedAt"], "job": job["id"], "seconds": job["renderSeconds"], **facts(job)}) + "\n")
                return "done"
            if why == "canceled":
                self.finish(folder, job, "canceled")
                unmark(folder, "cancel")
                return "canceled"
        self.finish(folder, job, "failed", why)
        return "failed"

    def run(self):
        """Render until nothing is queued. Returns why it ended."""
        self.skipped, failed = set(), 0
        problem = self.settle()
        if problem:
            return problem
        while True:
            if marked(self.queue, "stop"):
                unmark(self.queue, "stop")
                return "stopped as asked"
            found = self.next_job()
            if not found:
                return "nothing is queued"
            free = shutil.disk_usage(self.home).free / 2 ** 30
            if free < MIN_FREE_GIB:
                return f"only {free:.1f} GiB free, and the queue needs {MIN_FREE_GIB}"
            folder, job = found
            self.beat("working", job["id"])
            launch.keep_awake()
            status = self.work(folder, job)
            # A scan taken off the list says nothing about the machine, so it does not count.
            failed = failed + 1 if status == "failed" else 0 if status == "done" else failed
            if failed == MAX_FAILED_IN_A_ROW:
                return f"{failed} jobs in a row failed"


# ---- estimates ----

def facts(job):
    counts = [f["splats"] for f in job["files"]]
    return {"preset": job["preset"], "frames": job["frames"], "splats": None if None in counts else sum(counts),
            "look": job["look"] and job["look"]["id"], "version": job["skillVersion"]}


def estimate(home, job):
    """Seconds, from the median of finished jobs of the same preset, look and splats. None without one."""
    path, wanted, rates = home / "queue/history.jsonl", facts(job), []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines() if path.is_file() else []:
        try:
            row = json.loads(line)
            if all(row[key] == wanted[key] for key in ("preset", "look", "splats")):
                rates.append(float(row["seconds"]) / float(row["frames"]))
        except (ValueError, KeyError, TypeError, ZeroDivisionError):
            continue
    return round(statistics.median(rates) * job["frames"]) if rates else None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--home", type=Path, required=True)
    parser.add_argument("--token", default="")
    parser.add_argument("--launcher", type=json.loads)
    args = parser.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", line_buffering=True, errors="backslashreplace")
    try:
        with store.lock(args.home / "queue", timeout=0):
            runner = Runner(args.home, args.token)
            unmark(runner.queue, "stop")  # an old one: this start was asked for after it
            print(f"{jobs.now()} runner {runner.pid} started")
            runner.beat("waiting")
            # Render only once nobody above can take this process along.
            deadline = time.monotonic() + LAUNCHER_WAIT_S
            while args.launcher and launch.is_alive(*args.launcher) and time.monotonic() < deadline:
                time.sleep(0.1)
            try:
                why = runner.run()
            except Exception as exc:
                runner.beat("ended", message=f"an error stopped the queue: {type(exc).__name__}: {str(exc)[:300]}")
                raise
            print(f"{jobs.now()} runner {runner.pid} ended: {why}")
            runner.beat("ended", message=why)
    except FactoryError as exc:
        beat = launch.read_beat(args.home)
        sys.exit(f"runner {beat['pid']} is working already" if beat and beat["alive"] else str(exc))


if __name__ == "__main__":
    main()

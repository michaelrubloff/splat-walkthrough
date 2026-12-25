"""Detached jobs for the render check: each is started by a launcher that exits at once, so no terminal or agent above
it can end it (HyperFrames cancels a render when any process above it exits), and is tracked by its process id.

A job cannot be left behind. It ends itself, with everything it started, when its time is up, when it is canceled and
when the process that asked for it is gone. On Windows a job object does this even if the job itself is killed.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import gpulock

WINDOWS = sys.platform == "win32"
NOT_STARTED = "[parity] the review window or its browser did not start"  # review/scripts/parity-window.mts prints it
START_FAILURES = re.compile("|".join((
    re.escape(NOT_STARTED), "while trying to connect to the browser", "Failed to launch the browser process",
    "waiting for the WS endpoint URL", "EADDRINUSE", r"\bport \d+ is in use")))
_job_handle = None  # Windows ends every process in the job when this handle closes


def write_json(path, data):
    write_text(path, json.dumps(data, indent=2))


def write_text(path, text):
    """Replace a file in one step, so that a reader finds the old text or the new and never a part."""
    path = Path(path)
    pending = path.with_name(path.name + f".{os.getpid()}.tmp")
    pending.write_text(text, encoding="utf-8", newline="\n")
    try:
        gpulock.patiently(lambda: os.replace(pending, path))
    except BaseException:
        pending.unlink(missing_ok=True)
        raise


def read_json(path):
    """The file's data, or None when there is no such file. A file that is locked or half written is tried again; if it
    stays so, that is an error and not None, because "could not read" says nothing about the process that writes it."""
    try:
        return gpulock.patiently(lambda: json.loads(Path(path).read_text(encoding="utf-8")), (PermissionError, ValueError))
    except FileNotFoundError:
        return None


def start_failure(log):
    """The line of a failed job's log that says its browser or server did not start, or None. Once a page has named its
    GPU it did start, and what failed after that is never taken for this."""
    if re.search(r"\[(splat|review)\] gpu:", log):
        return None
    line = next((line for line in log.splitlines() if not line.startswith("$ ") and START_FAILURES.search(line)), None)
    return line and " ".join(re.sub(r"\x1b\[[\d;]*m", "", line).split())


def contain():
    """Put this process, and so all it starts, in one unit that ends together."""
    global _job_handle
    if not WINDOWS:
        return
    import ctypes
    from ctypes import wintypes

    class Basic(ctypes.Structure):
        _fields_ = [("a", ctypes.c_int64), ("b", ctypes.c_int64), ("LimitFlags", wintypes.DWORD), ("c", ctypes.c_size_t),
                    ("d", ctypes.c_size_t), ("e", wintypes.DWORD), ("f", ctypes.c_size_t), ("g", wintypes.DWORD),
                    ("h", wintypes.DWORD)]

    class Extended(ctypes.Structure):
        _fields_ = [("basic", Basic), ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = k.GetCurrentProcess.restype = wintypes.HANDLE
    k.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    k.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    limits = Extended()
    limits.basic.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    handle = k.CreateJobObjectW(None, None)
    if not (handle and k.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits))
            and k.AssignProcessToJobObject(handle, k.GetCurrentProcess())):
        raise OSError(f"cannot contain the job (Windows error {ctypes.get_last_error()})")
    _job_handle = handle


def descendants(root):
    """Process ids below `root` (macOS and Linux). Chrome leaves its parent's group, so a group is not enough."""
    children = {}
    listing = subprocess.run(["ps", "-eo", "pid=,ppid="], capture_output=True, text=True).stdout
    for line in listing.splitlines():
        pid, parent = map(int, line.split())
        children.setdefault(parent, []).append(pid)
    found, todo = [], [root]
    while todo:
        for pid in children.get(todo.pop(), []):
            found.append(pid)
            todo.append(pid)
    return found


def end_children():
    if WINDOWS:
        return  # leaving this process closes the job object
    import signal
    for _ in range(3):  # a child may start another while the list is read
        pids = descendants(os.getpid())
        for pid in pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass


class Job:
    """What an action gets: its spec, and a way to run programs with their output in the job's log."""

    def __init__(self, spec):
        self.spec = spec
        self.env = {**os.environ, "HYPERFRAMES_RENDER_DETACHED": "1", **spec.get("env", {})}
        self.queued = lambda: False  # an action sets this to say when it only waits for its turn

    def start(self, command, cwd=None, stdout=None):
        import shutil
        command = [str(part) for part in command]
        command[0] = shutil.which(command[0], path=self.env.get("PATH")) or command[0]
        print("$ " + subprocess.list2cmdline(command), flush=True)
        return subprocess.Popen(command, cwd=cwd, env=self.env, stdin=subprocess.DEVNULL, stdout=stdout or sys.stdout,
                                stderr=subprocess.STDOUT)

    def run(self, command, cwd=None):
        code = self.start(command, cwd).wait()
        if code:
            raise RuntimeError(f"{Path(str(command[0])).name} {' '.join(map(str, command[1:4]))} ended with exit code {code}")


def run_commands(job):
    for command in job.spec["commands"]:
        job.run(command, job.spec.get("cwd"))


def launch(spec_file):
    """Start the job and return at once, so that nothing above this launcher is above the job."""
    spec = json.loads(gpulock.patiently(lambda: Path(spec_file).read_text(encoding="utf-8")))
    flags = {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS else {
        "start_new_session": True}
    with open(spec["log"], "ab") as log:
        subprocess.Popen([sys.executable, "-I", str(Path(__file__).resolve()), "work", str(spec_file), str(os.getpid())],
                         stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, **flags)


def work(spec_file, launcher):
    spec = json.loads(gpulock.patiently(lambda: Path(spec_file).read_text(encoding="utf-8")))
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace", line_buffering=True)
    contain()
    job = Job(spec)
    me = {"pid": os.getpid(), "processStart": gpulock.process_start(os.getpid())}
    started = time.monotonic()
    waited = 0.0
    once = threading.Lock()

    def finish(state, **more):
        once.acquire()  # the first ending wins; this process does not outlive it
        code = 1
        try:
            end_children()
            write_json(spec["status"], {**me, "state": state, "seconds": round(time.monotonic() - started - waited, 1),
                                        "waited": round(waited, 1), **more})
            code = 0 if state == "done" else 1
        except BaseException:
            traceback.print_exc()
        finally:  # also when the record could not be written: the reader sees that this process is gone
            sys.stdout.flush()
            os._exit(code)

    def watch():
        nonlocal waited
        pid, start = spec["owner"]
        last = started
        while True:
            now = time.monotonic()
            waited, last = waited + (now - last if job.queued() else 0), now
            if now - started - waited > spec["timeout"]:
                finish("timeout", error=f"stopped after {spec['timeout']:g} s")
            if waited > spec["patience"]:
                finish("timeout", error=f"stopped after {waited:.0f} s of waiting for other renders")
            if Path(spec["cancel"]).exists():
                finish("canceled", error="canceled")
            if not gpulock.same_process(pid, start):
                finish("abandoned", error="the check that started this job is gone")
            time.sleep(0.25)

    write_json(spec["status"], {**me, "state": "running"})
    threading.Thread(target=watch, daemon=True).start()
    while gpulock.process_start(launcher) is not None and time.monotonic() - started < 10:
        time.sleep(0.05)
    try:
        if spec["action"] == "commands":
            result = run_commands(job)
        else:
            from paritylib import actions
            result = actions.ACTIONS[spec["action"]](job)
    except BaseException as exc:
        traceback.print_exc()
        finish("failed", error=str(exc) or type(exc).__name__)
    finish("done", result=result)


class Handle:
    def __init__(self, folder):
        self.status, self.cancel_file, self.log = folder / "status.json", folder / "cancel", folder / "log.txt"
        self.last = {}  # the newest record that could be read

    def poll(self):
        """The job's last record, {} before the first. A record that cannot be read now does not end a job: only its own
        last record does, or that its process is gone. A job that vanished without a last record is reported as died."""
        self.last = self.read() or self.last
        if self.last.get("state") == "running" and not gpulock.same_process(self.last["pid"], self.last["processStart"]):
            now = self.read()  # it may have ended between the two reads
            self.last = now or self.last
            if self.last["state"] == "running":
                why = "the job's process was ended from outside" if now else "the job ended and its last record could not be read"
                self.last = {**self.last, "state": "died", "error": why}
        return self.last

    def read(self):
        try:
            return read_json(self.status)
        except (OSError, ValueError) as exc:
            print(f"{self.status} cannot be read now: {exc}", file=sys.stderr)
            return None

    def wait(self, poll_s=0.25):
        while (now := self.poll()).get("state", "running") == "running":
            time.sleep(poll_s)
        return now

    def cancel(self):
        self.cancel_file.touch()
        return self.wait()


def start(folder, action, *, timeout, patience=3600, **spec):
    """Start one detached job whose records go to `folder`, and return its Handle once it is running. `timeout` is its
    working time in seconds, `patience` how long it may wait for its turn beside that."""
    folder = Path(folder).resolve()
    folder.mkdir(parents=True)
    job = Handle(folder)
    write_json(folder / "spec.json", {
        **spec, "action": action, "timeout": timeout, "patience": patience, "status": str(job.status), "cancel": str(job.cancel_file),
        "log": str(job.log), "owner": [os.getpid(), gpulock.process_start(os.getpid())]})
    subprocess.run([sys.executable, "-I", str(Path(__file__).resolve()), "launch", str(folder / "spec.json")],
                   stdin=subprocess.DEVNULL, check=True, timeout=30)
    deadline = time.monotonic() + 30
    while not job.poll():
        if time.monotonic() > deadline:
            raise RuntimeError(f"the job did not start; see {job.log}")
        time.sleep(0.05)
    return job


if __name__ == "__main__":
    if sys.argv[1] == "launch":
        launch(sys.argv[2])
    else:
        work(sys.argv[2], int(sys.argv[3]))

"""Start the queue's runner so that it outlives the shell, terminal or agent that started it. Also: is that process
still the one we started, and end it with everything it started."""
import json
import os
import signal
import subprocess
import sys
import time
import uuid
from pathlib import Path

import store
from store import FactoryError

WINDOWS = sys.platform == "win32"
RUNNER = Path(__file__).with_name("runner.py")
FIRST_BEAT_S = 60


def process_stamp(pid):
    """When this process started, as text, or None when it has ended. A reused id has another stamp."""
    if WINDOWS:
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x101000, False, pid)  # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return None
        try:
            times = [wintypes.FILETIME() for _ in range(4)]
            # Its exit code is set before its files are closed. The handle is signaled after.
            if kernel.WaitForSingleObject(handle, 0) != 0x102:  # WAIT_TIMEOUT: it still runs
                return None
            if not kernel.GetProcessTimes(handle, *map(ctypes.byref, times)):
                return None
            return str(times[0].dwHighDateTime << 32 | times[0].dwLowDateTime)
        finally:
            kernel.CloseHandle(handle)
    if Path("/proc/self/stat").exists():
        try:
            # The name, in parentheses, may hold spaces. State is the first field after it, the start time the 20th.
            rest = Path(f"/proc/{pid}/stat").read_text(errors="replace").rpartition(")")[2].split()
            boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        except OSError:
            return None
        return None if rest[0] in "ZX" else f"{boot} {rest[19]}"
    found = subprocess.run(["ps", "-o", "stat=,lstart=", "-p", str(pid)], capture_output=True, text=True).stdout.split(None, 1)
    return found[1].strip() if len(found) == 2 and not found[0].startswith("Z") else None


def is_alive(pid, stamp):
    return pid is not None and stamp is not None and process_stamp(pid) == stamp


def own_group():
    """Popen options for a process that its parent's console or signals do not reach."""
    if WINDOWS:
        return {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
    return {"start_new_session": True}


def end_tree(process):
    """End a process this one started with own_group(), and everything below it."""
    if process.poll() is not None:
        return
    if WINDOWS:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, timeout=60)
    else:
        for number in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(process.pid, number)
                process.wait(10)
                break
            except ProcessLookupError:
                break
            except subprocess.TimeoutExpired:
                pass
    try:
        process.wait(30)
    except subprocess.TimeoutExpired as exc:
        raise FactoryError(f"the render, process {process.pid}, could not be ended") from exc


def keep_awake():
    """Keep Windows from sleeping while this thread lives. It changes no setting."""
    if WINDOWS:
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED


def read_beat(home):
    """The runner's last note about itself, with `alive`, or None."""
    path = home / "queue/runner.json"
    if not path.is_file():
        return None
    try:
        beat = store.header(store.read_json(path), path, "runner", ("token", "pid", "started", "beatAt", "state", "job", "message"))
        store.number(beat["pid"], f"{path}: pid", 1, 2 ** 32, whole=True)
    except FactoryError:
        return None
    return beat | {"alive": is_alive(beat["pid"], beat["started"])}


def start(home, script=RUNNER, say=print):
    """Start the runner detached. Returns its process id once it has written its first heartbeat."""
    queue = home / "queue"
    queue.mkdir(parents=True, exist_ok=True)
    token = uuid.uuid4().hex
    me = os.getpid()
    command = [sys.executable, "-I", str(script), "--home", str(home), "--token", token,
               "--launcher", json.dumps([me, process_stamp(me)])]
    log = queue / "runner.log"
    with open(log, "ab") as out:
        at = out.tell()
        options = dict(cwd=home, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, close_fds=True, **own_group())
        if WINDOWS:
            try:  # out of the job object that some terminals and agents end their children with
                child = subprocess.Popen(command, **options | {
                    "creationflags": options["creationflags"] | subprocess.CREATE_BREAKAWAY_FROM_JOB})
            except PermissionError:
                say("note: Windows did not let the queue leave this program's process group. Closing this program may stop it")
                child = subprocess.Popen(command, **options)
        else:
            child = subprocess.Popen(command, **options)
    deadline = time.monotonic() + FIRST_BEAT_S
    while time.monotonic() < deadline:
        beat = read_beat(home)
        if beat and beat["token"] == token:
            child.returncode = 0  # it is meant to outlive this process: no warning that it still runs
            return beat["pid"]
        if child.poll() is not None:
            with open(log, "rb") as said:
                said.seek(at)
                last = said.read().decode("utf-8", "replace").strip().splitlines()[-1:]
            raise FactoryError("the queue did not start: " + (last[0] if last else f"exit {child.returncode}"))
        time.sleep(0.1)
    raise FactoryError(f"the queue has not answered after {FIRST_BEAT_S} s. See {log}")

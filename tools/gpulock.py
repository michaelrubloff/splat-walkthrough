"""One GPU job at a time on this machine, for people and agents who share a graphics card.

usage: python -I tools/gpulock.py status
       python -I tools/gpulock.py run [--wait <minutes>] [--name <text>] -- <command ...>

  run      wait for the lock (default 60 minutes), run the command while holding it, and return its exit code.
           Exit code 75 means that another job still held the lock when the wait ended
  status   who holds the lock

The lock is one small file with the holder's process id and start time: SPLAT_GPU_LOCK, else ~/.splat-gpu/lock.json.
A lock whose process has ended, or whose process id now belongs to another process, is stale and is replaced.
Only programs that take the lock respect it: it cannot see other GPU work. Runs on Windows, macOS and Linux.
"""
import argparse
import json
import os
import math
import shutil
import socket
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import deps

BUSY = 75
PATIENCE = 5  # seconds to keep trying a file that another process has open


class LockBusy(Exception):
    pass


def lock_path():
    path = Path(os.environ.get("SPLAT_GPU_LOCK") or Path.home() / ".splat-gpu/lock.json").expanduser()
    if not path.name or path.name == ".." or deps.is_link(path):
        raise LockBusy("choose a regular GPU lock file")
    return path.parent.resolve() / path.name


def process_start(pid):
    """A value that names one process: when it started. None when no such process is running."""
    if not isinstance(pid, int) or pid <= 0:
        return None
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.OpenProcess.restype = wintypes.HANDLE
        k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        k.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            # Access denied means that it runs under another account. Its start time cannot be read.
            return "unknown" if ctypes.get_last_error() == 5 else None
        try:
            code, times = wintypes.DWORD(), [wintypes.FILETIME() for _ in range(4)]
            if k.GetExitCodeProcess(handle, ctypes.byref(code)) and code.value != 259:  # STILL_ACTIVE
                return None
            if not k.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
                return "unknown"
            return str(times[0].dwHighDateTime << 32 | times[0].dwLowDateTime)
        finally:
            k.CloseHandle(handle)
    if sys.platform == "linux":
        try:
            fields = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace").rpartition(")")[2].split()
        except OSError:
            return None
        return None if fields[0] in "ZX" else fields[19]
    r = subprocess.run(["ps", "-o", "stat=,lstart=", "-p", str(pid)], capture_output=True, text=True,
                       env={**os.environ, "LC_ALL": "C"})
    state, _, started = r.stdout.strip().partition(" ")
    return None if not state or state.startswith("Z") else " ".join(started.split())


def same_process(pid, start):
    now = process_start(pid)
    return now is not None and (now == start or "unknown" in (now, start))


def patiently(action, errors: tuple[type[Exception], ...] = (PermissionError,)):
    """Run `action` again for a while when it fails with `errors`. Windows refuses to read a file while another process
    replaces it, and to replace or delete it while another process reads it."""
    deadline = time.monotonic() + PATIENCE
    while True:
        try:
            return action()
        except errors:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def read(path):
    """The holder's record, None when there is no lock, or {} when the file is damaged. A file that stays unreadable is
    an error, because a live holder may own it."""
    try:
        data = json.loads(patiently(lambda: path.read_text(encoding="utf-8")))
    except FileNotFoundError:
        return None
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def holder(path=None):
    """The record of a live holder, or None when the lock is free or stale."""
    data = read(Path(path) if path else lock_path())
    if data and same_process(data.get("pid"), data.get("processStart")):
        return data
    # A detached launcher can survive the worker. Its birth time protects against PID reuse.
    if data and data.get("childStart") and same_process(data.get("child"), data["childStart"]):
        return {**data, "pid": data["child"], "processStart": data["childStart"]}
    return None


def describe(record):
    return (f"{record.get('name')} (process {record.get('pid')} on {record.get('host')}, "
            f"since {record.get('since')})")


def try_take(path, name):
    """This process's record once the lock is held, else None. The folder's kernel lock covers read and replace, so two
    waiting jobs cannot both replace one stale lock."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with deps.store_lock(path.parent, 30):
        if holder(path):
            return None
        record = {"name": name, "pid": os.getpid(), "processStart": process_start(os.getpid()),
                  "since": datetime.now().isoformat(timespec="seconds"), "host": socket.gethostname(),
                  "token": uuid.uuid4().hex}
        text = json.dumps(record, indent=2) + "\n"
        patiently(lambda: deps.write_new(path, text))
        return record


def release(path, record):
    """Remove the lock only when it is still this record's."""
    with deps.store_lock(path.parent, 30):
        current = read(path) or {}
        if current.get("token") != record["token"]:
            return
        if current.get("childStart") and same_process(current.get("child"), current["childStart"]):
            # An interrupted parent must not invite a second worker beside its surviving child.
            current.update(pid=current.pop("child"), processStart=current.pop("childStart"))
            patiently(lambda: deps.write_new(path, json.dumps(current) + "\n"))
        else:
            patiently(path.unlink)


def track_child(record, pid):
    """Keep a surviving render visible to later workers even if the parent crashes."""
    path = lock_path()
    with deps.store_lock(path.parent, 30):
        if (read(path) or {}).get("token") != record["token"]:
            raise LockBusy("the GPU reservation changed")
        item = {**record, "child": pid, "childStart": process_start(pid)}
        patiently(lambda: deps.write_new(path, json.dumps(item) + "\n"))


def free_mib():
    """Only use a reading for a single, unambiguous device. Never add GPU capacities."""
    smi = shutil.which("nvidia-smi")
    if not smi:
        return None, None
    try:
        report = subprocess.run([smi, "--query-gpu=memory.free,memory.total", "--format=csv,noheader,nounits"],
                                capture_output=True, timeout=5)
        value = report.stdout.strip()
        if not report.returncode and len(value.splitlines()) == 1:
            free, _, total = value.partition(b",")
            return (int(free) if free.strip().isdigit() else None,
                    int(total) if total.strip().isdigit() else None)
    except (OSError, subprocess.TimeoutExpired):
        pass
    return None, None


def headroom(project):
    """A floor for one frame worker, not a peak prediction. Override for specific machines."""
    size = sum(f.stat().st_size for f in (Path(project) / "public").glob("*.ply") if f.is_file())
    return 1024 + math.ceil(2 * size / 2**20)


@contextmanager
def reserve(name, project, callback=None, *, wait_s=0, min_free_mib=None, poll_s=2, warn_low_memory=False):
    """Take the same lock as parity, then sample free VRAM. Give up the lock before waiting.

    Unknown telemetry permits the automatic heuristic to be skipped. An explicit floor
    requires a reading. A zero floor disables probing, never mutual exclusion.
    With warn_low_memory only the automatic estimate can be exceeded at launch.
    """
    if min_free_mib is None:
        min_free_mib = os.getenv("SPLAT_GPU_MIN_FREE_MIB") or None
    if min_free_mib is not None and not str(min_free_mib).isdecimal():
        raise LockBusy("SPLAT_GPU_MIN_FREE_MIB must be a nonnegative integer")
    if not math.isfinite(wait_s) or wait_s < 0:
        raise LockBusy("invalid GPU wait time")
    floor = headroom(project) if min_free_mib is None else int(min_free_mib)
    path = lock_path()
    deadline = time.monotonic() + wait_s
    while True:
        record = try_take(path, name)
        if record:
            try:
                available, total = free_mib() if floor else (0, None)
                limit = " (SPLAT_GPU_MIN_FREE_MIB)" if warn_low_memory and min_free_mib is not None else ""
                if total is not None and floor > total and (not warn_low_memory or min_free_mib is not None):
                    raise LockBusy(f"GPU has {total} MiB total, need {floor} MiB{limit}")
                if available is None and min_free_mib is not None:
                    raise LockBusy("cannot verify requested free GPU memory on this machine" + limit)
                if available is None or available >= floor or (warn_low_memory and min_free_mib is None):
                    yield {**record, "freeMiB": available, "minimumMiB": floor}
                    return
                reason = f"only {available} MiB free on GPU, need {floor} MiB{limit}"
            finally:
                release(path, record)
        else:
            other = holder(path)
            reason = f"the GPU is in use by {describe(other)}" if other else "the GPU reservation changed"
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise LockBusy(reason)
        if callback:
            callback(reason)
        time.sleep(min(poll_s, remaining))


@contextmanager
def hold(name, wait_s=0, *, path=None, say=print, poll_s=2):
    path = Path(path) if path else lock_path()
    deadline, told = time.monotonic() + wait_s, None
    while not (record := try_take(path, name)):
        other = holder(path)
        if not other:
            continue  # it was released a moment ago
        if time.monotonic() >= deadline:
            raise LockBusy(f"the GPU is in use by {describe(other)}")
        if other.get("token") != told:
            told = other.get("token")
            say(f"waiting for the GPU: {describe(other)}")
        time.sleep(min(poll_s, max(0.01, deadline - time.monotonic())))
    try:
        yield record
    finally:
        release(path, record)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("status")
    run = commands.add_parser("run")
    run.add_argument("--wait", type=float, default=60)
    run.add_argument("--name")
    run.add_argument("--project", type=Path, help="check available GPU memory before starting this project's render")
    run.add_argument("--warn-low-memory", action="store_true",
                     help="warn and start below the automatic --project estimate, respecting explicit limits")
    run.add_argument("--new-output", type=Path, help="reserve a new MP4 and its raw sibling after acquiring the GPU")
    run.add_argument("command", nargs=argparse.REMAINDER)
    a = parser.parse_args(argv)
    if a.action == "status":
        try:
            now = holder()
        except (OSError, LockBusy) as exc:
            print(f"gpulock: {exc}", file=sys.stderr)
            return BUSY
        print(f"held by {describe(now)}" if now else "free")
        return 0
    command = a.command[1:] if a.command[:1] == ["--"] else a.command
    if not command:
        parser.error("give a command after --")
    command[0] = shutil.which(command[0]) or command[0]
    try:
        name = a.name or Path(command[0]).name
        def say(message):
            print(message, file=sys.stderr, flush=True)
        guard = (reserve(name, a.project, say, wait_s=a.wait * 60, warn_low_memory=a.warn_low_memory)
                 if a.project is not None
                 else hold(name, a.wait * 60, say=say))
        with guard as record:
            if a.new_output:
                if any(os.path.lexists(p) for p in (a.new_output, a.new_output.with_suffix(".raw.mp4"))):
                    raise LockBusy("render output already exists")
            if a.warn_low_memory and record.get("freeMiB") is not None and record["freeMiB"] < record["minimumMiB"]:
                print(f'[gpulock] warning Low graphics memory. {record["freeMiB"]:,} MiB free and this scan may need '
                      f'about {record["minimumMiB"]:,} MiB. The render may fail or run slowly.', flush=True)
            if a.new_output:
                print("[gpulock] output reserved", flush=True)
            with subprocess.Popen(command) as child:
                try:
                    track_child(record, child.pid)
                except Exception as exc:
                    # The job has already launched. A busy exit here could cause a duplicate render.
                    say(f"gpulock: warning: could not track the running child: {exc}")
                return child.wait()
    except (LockBusy, deps.DepsError) as exc:
        print(f"gpulock: {exc}", file=sys.stderr)
        return BUSY


if __name__ == "__main__":
    sys.exit(main())

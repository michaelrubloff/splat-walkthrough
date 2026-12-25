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
    return Path(os.environ.get("SPLAT_GPU_LOCK") or Path.home() / ".splat-gpu/lock.json").expanduser().resolve()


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
    return data if data and same_process(data.get("pid"), data.get("processStart")) else None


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
        if (read(path) or {}).get("token") == record["token"]:
            patiently(path.unlink)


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
    run.add_argument("command", nargs=argparse.REMAINDER)
    a = parser.parse_args(argv)
    if a.action == "status":
        try:
            now = holder()
        except OSError as exc:
            print(f"gpulock: {exc}", file=sys.stderr)
            return BUSY
        print(f"held by {describe(now)}" if now else "free")
        return 0
    command = a.command[1:] if a.command[:1] == ["--"] else a.command
    if not command:
        parser.error("give a command after --")
    command[0] = shutil.which(command[0]) or command[0]
    try:
        with hold(a.name or Path(command[0]).name, a.wait * 60, say=lambda s: print(s, file=sys.stderr)):
            return subprocess.run(command).returncode
    except (LockBusy, deps.DepsError) as exc:
        print(f"gpulock: {exc}", file=sys.stderr)
        return BUSY


if __name__ == "__main__":
    sys.exit(main())

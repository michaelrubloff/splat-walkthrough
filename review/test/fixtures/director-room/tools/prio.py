"""Keep a render's processes out of Windows' background scheduling ([win-prio]).

On Windows, the headless Chrome that every engine renders in is treated as background work: its processes run at a
low priority and on the slower cores, and a render is held back by that, not by the graphics card (measured with
PlayCanvas on a 10.9M-splat scan: 0.48 s a frame at the default, 0.33 s with this; the frames are identical).
This runs a command and, every half second until it ends, raises the priority class of the command and every process
it starts. Everywhere else it just runs the command.

While the command runs the computer does not go to sleep by itself, on Windows and macOS. The display may still turn
off, and closing a laptop's lid still puts it to sleep.

    python -I tools/prio.py -- npx remotion render Walkthrough out/x.mp4 ...        # any render command
    python -I tools/prio.py --class high -- <command ...>                            # normal | above (default) | high

From Python: prio.run(args, cwd=..., stdout=...) works like subprocess.run (it returns a CompletedProcess, and output
sent to subprocess.PIPE is collected); the render scripts use it for their render step.
"""
import os, subprocess, sys, threading, shutil

CLASSES = {"normal": 0x20, "above": 0x8000, "high": 0x80}
DEFAULT = "above"


def _tree(root):
    """The pids of root and every process below it (Windows only)."""
    import ctypes
    from ctypes import wintypes
    class PE(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", ctypes.c_wchar * 260)]
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PE)]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    snap = k.CreateToolhelp32Snapshot(0x2, 0)
    if not snap or snap == wintypes.HANDLE(-1).value:
        return [root]
    kids = {}
    e = PE(); e.dwSize = ctypes.sizeof(PE)
    ok = k.Process32FirstW(snap, ctypes.byref(e))
    while ok:
        kids.setdefault(e.th32ParentProcessID, []).append(e.th32ProcessID)
        ok = k.Process32NextW(snap, ctypes.byref(e))
    k.CloseHandle(snap)
    out, todo = [], [root]
    while todo:
        p = todo.pop(); out.append(p); todo += [c for c in kids.get(p, []) if c not in out]
    return out


def _raise(pids, cls):
    import ctypes
    from ctypes import wintypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = wintypes.HANDLE
    k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k.GetPriorityClass.argtypes = [wintypes.HANDLE]
    k.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    for pid in pids:
        h = k.OpenProcess(0x0200 | 0x1000, False, pid)   # PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION
        if h:
            if k.GetPriorityClass(h) != cls:
                k.SetPriorityClass(h, cls)
            k.CloseHandle(h)


def _execution_state(flags):
    """Windows keeps the state per thread: set and clear it from the same one."""
    import ctypes
    ctypes.WinDLL("kernel32").SetThreadExecutionState(ctypes.c_uint(flags))


def keep_awake(pid, platform, start=subprocess.Popen):
    """On macOS, start the helper that prevents idle sleep. It ends by itself when `pid` does."""
    if platform != "darwin":
        return
    try:
        start(["/usr/bin/caffeinate", "-i", "-w", str(pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
              stderr=subprocess.DEVNULL)
    except OSError:
        pass  # the render matters more


def run(args, cls=DEFAULT, **popen_kw):
    """Like subprocess.run, keeping the process and its children at the given priority class on Windows."""
    args = [str(x) for x in args]
    if os.name == "nt" and args and not os.path.isabs(args[0]):
        args = [shutil.which(args[0]) or args[0]] + args[1:]   # npx -> npx.cmd
    p = subprocess.Popen(args, **popen_kw)
    keep_awake(p.pid, sys.platform)
    stop = threading.Event()
    keeper = None
    if os.name == "nt":
        value = CLASSES[cls]
        def awake(flags):
            try: _execution_state(flags)
            except Exception: pass
        def keep():
            awake(0x80000001)      # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            while not stop.is_set():
                try: _raise(_tree(p.pid), value)
                except Exception: pass
                stop.wait(0.5)
            awake(0x80000000)      # ES_CONTINUOUS alone clears it
        keeper = threading.Thread(target=keep, daemon=True)
        keeper.start()
    try:
        out, err = p.communicate()
    finally:
        stop.set()
        if keeper:
            keeper.join(5)
    return subprocess.CompletedProcess(args, p.returncode, out, err)


if __name__ == "__main__":
    a = sys.argv[1:]
    cls = DEFAULT
    if a[:1] == ["--class"]:
        cls, a = a[1], a[2:]
    if a[:1] == ["--"]:
        a = a[1:]
    if not a or cls not in CLASSES:
        sys.exit(__doc__)
    sys.exit(run(a, cls).returncode)

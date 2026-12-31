"""Start an engine whose entire Windows process tree can be stopped by its caller."""
import os
import subprocess
import sys
import time
import weakref
from contextlib import ExitStack
from pathlib import Path


def start(command, **options):
    return (_WindowsRender if os.name == "nt" else subprocess.Popen)(command, **options)


if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [("times", ctypes.c_int64 * 2), ("flags", wintypes.DWORD),
                    ("working_set", ctypes.c_size_t * 2), ("processes", wintypes.DWORD),
                    ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD), ("scheduling", wintypes.DWORD)]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [("basic", BasicLimits), ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetCurrentProcess.restype = kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
                                                 wintypes.DWORD, ctypes.c_void_p]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]


class _WindowsRender(subprocess.Popen):
    """One private Windows job per render, drained before any retry or new render.

    The launcher joins before it starts the engine. The caller and launcher hold the only job handles.
    If the runner dies, the launcher keeps the render visible to its successor. If both die, Windows
    closes the last handle and ends any leftover browsers or encoders.
    """

    def __init__(self, command, **options):
        self.job = kernel.CreateJobObjectW(None, None)
        if not self.job:
            raise ctypes.WinError(ctypes.get_last_error())
        self._close_job = weakref.finalize(self, kernel.CloseHandle, self.job)
        limits = ExtendedLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel.SetInformationJobObject(self.job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise ctypes.WinError(ctypes.get_last_error())
        startup = subprocess.STARTUPINFO(lpAttributeList={"handle_list": [self.job]})
        os.set_handle_inheritable(self.job, True)
        try:
            super().__init__([sys.executable, "-I", str(Path(__file__).resolve()), str(self.job), *command],
                             startupinfo=startup, **options)
        finally:
            os.set_handle_inheritable(self.job, False)

    def _members(self):
        # JobObjectBasicProcessIdList. A multi-process browser may need a second, larger buffer.
        capacity = 64
        while True:
            class Members(ctypes.Structure):
                _fields_ = [("assigned", wintypes.DWORD), ("listed", wintypes.DWORD),
                            ("ids", ctypes.c_size_t * capacity)]

            info = Members()
            if kernel.QueryInformationJobObject(self.job, 3, ctypes.byref(info), ctypes.sizeof(info), None):
                return info.ids[:info.listed]
            if ctypes.get_last_error() != 234:  # ERROR_MORE_DATA
                raise ctypes.WinError(ctypes.get_last_error())
            capacity = max(capacity * 2, info.assigned)

    def kill(self):
        # Cancellation can beat the launcher's first instruction. Stop it before ending its descendants.
        super().kill()
        self.wait(timeout=5)

    def poll(self):
        code = super().poll()
        if code is not None:
            self._drain()
        return code

    def wait(self, timeout=None):
        code = super().wait(timeout)
        self._drain()
        return code

    def _drain(self):
        if not self._close_job.alive:
            return
        # The job count drops to zero before logs are closed. Wait on the actual process handles.
        with ExitStack() as cleanup:
            handles = []
            try:
                for pid in self._members():
                    handle = kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE only
                    if handle:
                        cleanup.callback(kernel.CloseHandle, handle)
                        handles.append(handle)
            finally:
                if not kernel.TerminateJobObject(self.job, 1):
                    raise ctypes.WinError(ctypes.get_last_error())
            deadline = time.monotonic() + 5
            for handle in handles:
                if kernel.WaitForSingleObject(handle, max(0, int((deadline - time.monotonic()) * 1000))) != 0:
                    if self.returncode != 0:
                        raise OSError("A render process did not finish closing")
                    print("Warning: A render process did not finish closing", file=sys.stderr)
        self._close_job()


if __name__ == "__main__":
    job = int(sys.argv[1])
    os.set_handle_inheritable(job, False)
    if not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        sys.exit(f"Could not start an isolated Windows render: {ctypes.WinError(ctypes.get_last_error())}")
    sys.exit(ctypes.c_int32(subprocess.call(sys.argv[2:])).value)

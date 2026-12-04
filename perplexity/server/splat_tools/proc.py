import os
from dataclasses import dataclass
from pathlib import Path
import subprocess
import tempfile
import time

import psutil

from . import config


@dataclass
class ProcResult:
    code: int
    out: str
    seconds: float


def python_cmd(tool, *args):
    return [config.load()["tools_python"], "-I", str(tool), *map(str, args)]


def node_cmd(script, *args):
    return [config.load()["node"], str(script), *map(str, args)]


def child_env(overrides=None):
    paths = config.load()
    env = dict(os.environ)
    env.update(overrides or {})
    folders = [str(Path(paths[k]).parent) for k in ("node", "npx", "ffmpeg", "tools_python")]
    env["PATH"] = os.pathsep.join([*folders, env.get("PATH", "")])
    env["SPLAT_FFMPEG"] = paths["ffmpeg"]
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def tail(stream):
    stream.seek(max(0, stream.seek(0, 2) - 16000))
    return stream.read().decode("utf-8", errors="replace")[-4000:]


def run(cmd, cwd, timeout_s=20, env=None):
    start = time.monotonic()
    with tempfile.TemporaryFile() as log:
        child = subprocess.Popen(cmd, cwd=cwd, env=child_env(env), stdin=subprocess.DEVNULL,
                                 stdout=log, stderr=subprocess.STDOUT)
        try:
            code = child.wait(timeout_s)
            out = tail(log)
        except subprocess.TimeoutExpired:
            try:
                descendants = psutil.Process(child.pid).children(recursive=True)
            except psutil.NoSuchProcess:
                descendants = []
            child.kill()
            for member in descendants:
                try:
                    member.kill()
                except psutil.NoSuchProcess:
                    pass
            child.wait()
            code, out = -1, (tail(log) + f"\ntimed out after {timeout_s} seconds")[-4000:]
    return ProcResult(code, out, round(time.monotonic() - start, 3))

"""Serialize jobs across stdio sessions. A separate worker records completion after a server restart."""
from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
import time

import psutil

from . import config, proc

_local = threading.local()


class Busy(RuntimeError):
    def __init__(self, job_id):
        self.running_id = job_id
        super().__init__(f"{job_id} is running. Call job_status for {job_id}.")


@contextmanager
def transaction():
    if db := getattr(_local, "db", None):
        yield db
        return
    folder = Path(config.load()["workspace"])
    folder.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(folder / "jobs.sqlite3", timeout=5)
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, project TEXT NOT NULL)")
            _local.db = db
            yield db
    finally:
        _local.db = None
        db.close()


def _records(folder):
    f = folder / "perplexity_jobs.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.is_file() else {}


def _save(folder, records):
    config.write_json(folder / "perplexity_jobs.json", records)


def _alive(record, key):
    try:
        p = psutil.Process(record[key])
        return p.create_time() == record[key + "_time"] and p.is_running() and p.status() != psutil.STATUS_ZOMBIE
    except (KeyError, psutil.NoSuchProcess):
        return False


def _refresh(folder, job_id) -> dict:
    records = _records(folder)
    r = records.get(job_id)
    if r is None:
        # The project was moved, deleted or replaced since the job started, so nothing of it can still run.
        return dict(state="gone")
    if r["state"] == "running" and not (_alive(r, "pid") or _alive(r, "child")):
        r.update(state="lost", ended=time.time())
        _save(folder, records)
    return r


@contextmanager
def edit():
    """Hold the workspace lock for a short project edit; refuse while a job owns the workspace."""
    with transaction() as db:
        last = db.execute("SELECT id, project FROM jobs ORDER BY id DESC LIMIT 1").fetchone()
        if last:
            previous = "j" + str(last[0])
            if _refresh(Path(last[1]), previous)["state"] == "running":
                raise Busy(previous)
        yield db


def start(kind, cmd, cwd, outputs):
    folder = Path(cwd).resolve(strict=True)
    with edit() as db:
        n = db.execute("INSERT INTO jobs(project) VALUES (?)", (str(folder),)).lastrowid
        job_id = f"j{n}"
        cmd = list(map(str, cmd))
        if kind.startswith("render"):
            cmd = proc.python_cmd(Path(config.load()["repo"]) / "core/tools/prio.py", "--", *cmd)
        worker = Path(__file__).with_name("job_worker.py")
        with (folder / f"perplexity_{job_id}.log").open("wb") as log:
            p = subprocess.Popen([sys.executable, "-I", str(worker), str(config.CONFIG_FILE),
                                  str(folder), job_id, *cmd], cwd=folder, env=proc.child_env(),
                                 stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        records = _records(folder)
        records[job_id] = dict(kind=kind, state="running", pid=p.pid, pid_time=psutil.Process(p.pid).create_time(),
                               started=time.time(), outputs=list(map(str, outputs)))
        _save(folder, records)
    return job_id


def execute(folder, job_id, cmd):
    # The parent's transaction publishes the job before this worker can start the tool.
    try:
        with transaction():
            records = _records(folder)
            child = subprocess.Popen(cmd, cwd=folder, stdin=subprocess.DEVNULL)
            records[job_id].update(child=child.pid, child_time=psutil.Process(child.pid).create_time())
            _save(folder, records)
        code = child.wait()
        missing = [f for f in records[job_id]["outputs"] if not (folder / f).exists()]
        if code == 0 and missing:
            print(f"Missing expected outputs: {missing}", flush=True)
            code = 1
    except Exception as exc:
        print(str(exc), flush=True)
        code = 1
    with transaction():
        records = _records(folder)
        records[job_id].update(state="done" if code == 0 else "failed", code=code, ended=time.time())
        _save(folder, records)


def status(job_id):
    if not isinstance(job_id, str) or not job_id.startswith("j") or not job_id[1:].isdecimal():
        raise ValueError("Use the job id returned by the tool.")
    with transaction() as db:
        row = db.execute("SELECT project FROM jobs WHERE id=?", (job_id[1:],)).fetchone()
        if not row:
            raise ValueError(f"Unknown job {job_id}.")
        folder = Path(row[0])
        r = _refresh(folder, job_id)
    if r["state"] == "gone":
        raise ValueError(f"The project of {job_id} was moved or deleted. Start that step again.")
    with (folder / f"perplexity_{job_id}.log").open("rb") as log:
        return dict(id=job_id, kind=r["kind"], state=r["state"], seconds=round(r.get("ended", time.time()) - r["started"], 2),
                    log_tail=proc.tail(log), outputs=[str(folder / p) for p in r["outputs"]])

import json
from pathlib import Path
import subprocess
import sys
import time
import pytest
from splat_tools import jobs


def test_second_job_refused_across_projects(configured, tmp_path):
    job = jobs.start("wait", [sys.executable, "-c", "import time; time.sleep(0.8)"], tmp_path, [])
    with pytest.raises(jobs.Busy) as err:
        jobs.start("other", [sys.executable, "-c", "pass"], configured.parent / "workspace", [])
    assert err.value.running_id == job
    with pytest.raises(jobs.Busy):
        with jobs.edit():
            pytest.fail("edit acquired while a job was running")
    assert wait(job)["state"] == "done"


def wait(job):
    for _ in range(120):
        answer = jobs.status(job)
        if answer["state"] != "running":
            return answer
        time.sleep(.1)
    pytest.fail("job did not finish")


def test_finished_job_survives_restart(configured, tmp_path):
    job = jobs.start("save", [sys.executable, "-c", "open('result.txt','w').write('ok');print('saved')"],
                     tmp_path, ["result.txt"])
    assert wait(job)["state"] == "done"
    out = subprocess.check_output([sys.executable, "-c",
        "from splat_tools import config,jobs;from pathlib import Path;import sys;"
        "config.CONFIG_FILE=Path(sys.argv[1]);print(jobs.status(sys.argv[2])['state'])",
        str(configured), job], cwd=Path(jobs.__file__).resolve().parents[1])
    assert out.strip() == b"done" and "saved" in jobs.status(job)["log_tail"]
    assert (tmp_path / "perplexity_jobs.json").is_file()


def test_moved_project_does_not_block_new_jobs(configured, tmp_path):
    # Moving or deleting the project of the last job must not stop every later job.
    import psutil
    first = tmp_path / "first"
    first.mkdir()
    job = jobs.start("save", [sys.executable, "-c", "pass"], first, [])
    assert wait(job)["state"] == "done"
    worker = json.loads((first / "perplexity_jobs.json").read_text())[job]["pid"]
    try:
        psutil.Process(worker).wait(timeout=10)  # Windows keeps the folder busy until the worker exits.
    except psutil.NoSuchProcess:
        pass
    first.rename(tmp_path / "moved")
    with pytest.raises(ValueError, match="moved or deleted"):
        jobs.status(job)
    second = tmp_path / "second"
    second.mkdir()
    assert wait(jobs.start("save", [sys.executable, "-c", "pass"], second, []))["state"] == "done"


def test_dead_worker_becomes_lost(configured, tmp_path):
    job = jobs.start("wait", [sys.executable, "-c", "import time;time.sleep(60)"], tmp_path, [])
    import psutil
    record = json.loads((tmp_path / "perplexity_jobs.json").read_text())[job]
    proc = psutil.Process(record["pid"])
    proc.kill()
    proc.wait(timeout=5)
    assert wait(job)["state"] == "lost"

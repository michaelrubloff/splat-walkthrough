import time
import json
from splat_tools import background, knowledge, workspace
from client import Client


def test_background_rejects_unsupported_handler(configured):
    project = workspace.root()
    try:
        background.start_action("check", project, json.loads)
    except ValueError as exc:
        assert "handler" in str(exc)
    else:
        raise AssertionError("external function accepted")


def test_background_job_status_propagates_errors(configured):
    project = workspace.root()
    # lesson expects a tag; the extra positional project must be reported as a worker error.
    started = json.loads(background.start_action("lesson", project, knowledge.lesson, tag="absent"))
    client = Client(configured)
    for _ in range(20):
        reply = client.call("job_status", job_id=started["job_id"])
        if reply["state"] != "running":
            break
        time.sleep(.1)
    assert not reply["ok"] and reply["state"] == "failed" and reply["next"]

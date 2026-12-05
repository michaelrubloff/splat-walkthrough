"""Exercise the Place Shifter skill against an installed, blocked sample project.

Run with python -I test_fx_e2e.py <local_config.json> <project name> <subject id>.
"""
import argparse
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from client import Client


def wait(client, reply):
    assert reply["ok"], reply
    if "job_id" not in reply:
        return reply
    deadline = time.monotonic() + 3600
    while time.monotonic() < deadline:
        status = client.call("job_status", job_id=reply["job_id"])
        if status["state"] != "running":
            assert status["ok"] and status["state"] == "done", status
            return status
        time.sleep(1)
    raise AssertionError("render timed out")


def exercise(config, name, subject):
    with Client(config) as client:
        assert client.call("how_to", entry="place-shifter")["ok"]
        assert client.call("open_project", name=name)["ok"]
        assert "submit_effects" in client.names()
        wait(client, client.call("submit_effects", sheet={"effects": [{"kind": "snow",
            "when": {"at_stop": 1, "after_s": 0}, "where": subject, "strength": "medium"}]}))
        wait(client, client.call("check_effects"))
        stills = wait(client, client.call("render_effect_stills"))
        assert any(c["tag"] == "[glow-key]" and c["status"] == "PASS" for c in stills["checks"]), stills
        wait(client, client.call("render_master"))
        summary = client.call("fx_summary")
        assert summary["ok"] and summary["master"], summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("project")
    parser.add_argument("subject")
    a = parser.parse_args()
    exercise(a.config.resolve(), a.project, a.subject)

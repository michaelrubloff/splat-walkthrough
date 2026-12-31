"""Inspect the project's open timeline. --plan requests its first local draft and never accepts a proposal."""
import argparse
import http.client
import json
import os
from pathlib import Path


def _request(client, path, data=None):
    body = None if data is None else json.dumps(data)
    client.request("GET" if body is None else "POST", path, body, {"Content-Type": "application/json"})
    reply = client.getresponse()  # direct loopback, no redirects or proxy
    raw = reply.read(1_048_577)
    if len(raw) > 1_048_576:
        raise ValueError("Review response too large")
    result = json.loads(raw)
    if not isinstance(result, dict):
        raise ValueError("Invalid Review response")
    if not 200 <= reply.status < 300:
        raise ValueError(result.get("error", f"Review answered {reply.status}"))
    return result


def progress(project, plan=False):
    state = json.loads((project / "review/out/window.json").read_bytes())
    message = "Timeline identity changed. Resume this project in Review and retry."
    names = {os.path.normcase(os.path.abspath(p)) for p in (project, project.resolve())}

    def matches(info):
        return (isinstance(info, dict) and info.get("api") == 1 and isinstance(info.get("projectDir"), str)
                and os.path.normcase(os.path.normpath(info["projectDir"])) in names
                and type(info.get("port")) is int and 1 <= info["port"] <= 65535
                and type(info.get("pid")) is int and 1 <= info["pid"] <= 2**31 - 1
                and isinstance(info.get("startedAt"), str) and info["startedAt"])

    if not matches(state):
        raise ValueError(message)
    client = http.client.HTTPConnection("127.0.0.1", state["port"], timeout=12)
    try:
        hello = _request(client, "/api/v1/hello")
        if not matches(hello) or any(hello[key] != state[key] for key in ("port", "pid", "startedAt")):
            raise ValueError(message)
        # Require the same verified connection through a write, even if Review quits in between.
        client.auto_open = False
        result = _request(client, "/api/progress")
        if plan:
            route = result.get("route")
            if not result.get("canPlan") or not result.get("version"):
                raise ValueError(result.get("issue") or "Resolve the survey or landmark question in Review.")
            if not isinstance(route, dict) or route.get("state") not in ("idle", "blocked", "stale"):
                raise ValueError("A walk is already in progress or available. Check the timeline.")
            return _request(client, "/api/walk", {"action": "plan", "version": result["version"]})
        return result
    finally:
        client.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("project", type=Path)
    ap.add_argument("--plan", action="store_true")
    args = ap.parse_args()
    try:
        print(json.dumps(progress(args.project, args.plan), indent=2))
    except (OSError, http.client.HTTPException) as e:
        ap.exit(1, f"Check the timeline before retrying. Run node review/review.mts timeline \"{args.project}\" ({e})\n")
    except ValueError as e:
        ap.exit(1, f"walk_progress: {e}\n")


if __name__ == "__main__":
    main()

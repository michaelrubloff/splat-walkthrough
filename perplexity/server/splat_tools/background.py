"""Run a registered server action in the existing persistent job runner."""
import importlib
import json
from pathlib import Path
import sys
import uuid

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from splat_tools import config, jobs
from splat_tools.result import result


def start_action(kind, project, handler, **kwargs):
    if not handler.__module__.startswith("splat_tools.") or not handler.__name__.isidentifier():
        raise ValueError("Choose a server action handler.")
    project = Path(project)
    folder = project / ".perplexity-actions"
    folder.mkdir(exist_ok=True)
    token = uuid.uuid4().hex
    request, response = folder / (token + ".request.json"), folder / (token + ".result.json")
    config.write_json(request, dict(module=handler.__module__, function=handler.__name__, kwargs=kwargs))
    cmd = [sys.executable, "-I", str(Path(__file__).resolve()), str(config.CONFIG_FILE),
           kind, str(project), str(request), str(response)]
    try:
        job_id = jobs.start(kind, cmd, project, [response])
    except Exception:
        request.unlink(missing_ok=True)
        raise
    return result(True, f"Started {kind}.", f"Call job_status with {job_id}.", job_id=job_id)


def execute(kind, project, request, response):
    try:
        data = json.loads(request.read_text(encoding="utf-8"))
        fn = getattr(importlib.import_module(data["module"]), data["function"])
        out = fn(project, **data["kwargs"])
        answer = json.loads(out) if isinstance(out, str) else out
        if not isinstance(answer, dict):
            raise ValueError(f"{kind} returned no report.")
        answer.setdefault("ok", True)
        answer.setdefault("summary", f"Finished {kind}.")
        answer.setdefault("next", "Call how_to for the next step.")
        answer.setdefault("checks", [])
    except Exception as exc:
        answer = json.loads(result(False, f"{kind} failed: {exc}", f"Correct the problem and call {kind} again."))
    finally:
        request.unlink(missing_ok=True)
    config.write_json(response, answer)
    print(answer["summary"])
    return 0 if answer["ok"] else 1


if __name__ == "__main__":
    config.CONFIG_FILE = Path(sys.argv[1])
    sys.exit(execute(sys.argv[2], *map(Path, sys.argv[3:])))

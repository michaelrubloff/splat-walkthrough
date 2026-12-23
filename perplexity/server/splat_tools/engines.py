"""Engine maintenance shared by setup and the server. Setup needs only the standard library."""
from contextlib import redirect_stdout
from functools import lru_cache
import importlib.util
import json
from pathlib import Path

from . import config


PENDING = "perplexity_engine_install.json"


@lru_cache(maxsize=4)
def tool(repo, name):
    # The installed server can be separate from the checkout that owns these engines.
    spec = importlib.util.spec_from_file_location(name, Path(repo) / "tools" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def engine_sync(repo):
    return tool(repo, "engine_sync")


def install_shared(deps, project, run_npm, browser, log=None):
    def ci(folder, say):
        run_npm(folder, "ci", "--no-audit", "--no-fund", "--include=dev")

    def say(message):
        if log is not None:
            print(message, file=log, flush=True)

    deps.install(project, npm=ci, browser=browser, say=say)


def refresh(repo, project, changes, report, run_npm, browser=None, log=None):
    """Mark before changing an input. Reconcile shared links even on a no-op sync:
    a project may have moved, lost links or changed a local input such as .npmrc."""
    deps = tool(repo, "deps")
    pending = project / PENDING
    try:
        previous = json.loads(pending.read_bytes()) if pending.is_file() else {}
    except ValueError:
        previous = {}  # Older setup wrote directly to this file. Its presence still calls for a retry.
    if not isinstance(previous, dict):
        previous = {}
    if not changes and previous:
        report.update(count=previous.get("count", 0), backup=previous.get("backup"))
    # A local npm ci can leave an empty directory if interrupted. Remember its mode.
    local = bool(deps.own_packages(project)) or previous.get("local", False)
    inputs = any(name in deps.KEY_FILES or name.startswith("vendor/") for name, _, _ in changes)
    linked = deps.shared_install(project) is not None
    shared = not local and (linked or (project / "package-lock.json").is_file())
    install = pending.is_file() or inputs or shared
    if install:
        config.write_json(pending, dict(report, local=local))
    if changes:
        with redirect_stdout(log):
            engine_sync(repo).sync(project, dry_run=False, changes=changes)
    if not install:
        return

    locked = (project / "package-lock.json").is_file()
    if linked and not local and not locked:
        raise deps.DepsError("Restore package-lock.json to repair this project's shared engine.")
    if local or not locked:
        run_npm(project, "ci" if locked else "install")
    else:
        install_shared(deps, project, run_npm, browser, log)
    pending.unlink()

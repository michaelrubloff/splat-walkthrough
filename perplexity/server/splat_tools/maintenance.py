"""Preflight scan paths and the copied project engine before starting work."""
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import zipfile

from . import config, engines, jobs, proc
from .engines import engine_sync, PENDING
from .result import check


UPDATE = "Ask the user whether to update this project's engine, then call update_engine."
RETRY = ".perplexity-actions/engine-retry.json"


class MissingScan(ValueError):
    next = "Ask the user to put the scan back there and call the tool again."

    def __init__(self, paths, checks):
        super().__init__("Missing scan: " + ", ".join(paths))
        self.checks = checks


def relink_scans(project):
    path = project / "src/scene.json"
    if not path.is_file():
        return []
    original = path.read_bytes()
    scene = json.loads(original)
    warnings = []
    missing = []
    for index, place in enumerate([scene, *scene.get("places", [])]):
        old = place.get("ply")
        if old and Path(old).is_file():
            continue
        filename = "scene.ply"
        if index:
            filename = place.get("file") or f"{place.get('name', f'place{index}')}.ply"
        public_dir = project / "public"
        public = (public_dir / filename).resolve()
        if Path(filename).is_absolute() or not public.is_relative_to(public_dir) or not public.is_file():
            if old:
                missing.append(old)
            continue
        place["ply"] = str(public)
        warnings.append(check("scan relinked", "WARN", f"{old or 'No ply path'} -> {public}"))
    if warnings:
        with jobs.edit():
            if path.read_bytes() != original:
                return relink_scans(project)
            config.write_json(path, scene)
    if missing:
        raise MissingScan(missing, warnings)
    return warnings


def engine_warning(project, checks):
    """Return a blocking update warning only when drift or an unfinished install is known."""
    if (project / PENDING).exists():
        return check("engine update incomplete", "WARN", "Dependency installation is pending.", fix=UPDATE)
    try:
        count = len(engine_sync(config.load()["repo"]).changed_files(project))
    except (OSError, ValueError) as exc:
        checks.append(check("engine check unavailable", "WARN", str(exc)))
        return None
    if count:
        return check(f"engine outdated: {count} files", "WARN", count, fix=UPDATE)


def remember_refusal(project, tool):
    with jobs.transaction():
        path = project / RETRY
        path.parent.mkdir(exist_ok=True)
        config.write_json(path, tool)


def backup_files(project, changes):
    stamp = datetime.now()
    out = project / "out"
    out.mkdir(exist_ok=True)
    while True:
        path = out / stamp.strftime("engine-backup-%Y%m%d-%H%M%S.zip")
        try:
            archive = zipfile.ZipFile(path, "x", zipfile.ZIP_DEFLATED, strict_timestamps=False)
            break
        except FileExistsError:
            stamp += timedelta(seconds=1)
    try:
        with archive:
            for relative, _, _ in changes:
                target = project / relative
                if target.is_file():
                    archive.write(target, relative)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return path


def run_npm(folder, command, *flags):
    cfg = config.load()
    npm = cfg.get("npm") or Path(cfg["npx"]).with_name("npm.cmd" if os.name == "nt" else "npm")
    run = proc.run([str(npm), command, *flags], folder, 1200)
    if run.code:
        detail = run.out.strip()[-400:] or f"exit code {run.code}"
        raise OSError(f"npm {command} failed: {detail}")


def fetch_browser(folder, say):
    # Like deps.fetch_browser, let the first render retry a failed Remotion download.
    cli = folder / "node_modules/@remotion/cli/remotion-cli.js"
    if cli.is_file():
        try:
            run = proc.run(proc.node_cmd(cli, "browser", "ensure"), folder, 1800)
            if run.code:
                say(f"Remotion browser download deferred: {run.out[-200:]}")
        except OSError as exc:
            say(f"Remotion browser download deferred: {exc}")


def update(project):
    repo = config.load()["repo"]
    changes = list(engine_sync(repo).differences(project))
    report = dict(count=len(changes), backup=str(backup_files(project, changes)) if changes else None)
    deps = engines.tool(repo, "deps")
    try:
        engines.refresh(repo, project, changes, report, run_npm, fetch_browser)
    except (deps.DepsError, OSError) as exc:
        return dict(ok=False, summary=f"Engine update failed: {str(exc).strip()[-420:]}",
                    next="Stop and tell the user what failed. After they fix it, call update_engine again.",
                    **report)
    after = "Repeat the request that was refused."
    with jobs.transaction():
        refused = project / RETRY
        if refused.is_file():
            tool = json.loads(refused.read_bytes())
            after = f"Call {tool} again."
            refused.unlink()
    return dict(summary=f"Updated {report['count']} engine files." if report["count"] else "Engine is current.",
                next=after, **report)

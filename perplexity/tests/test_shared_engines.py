"""Use the real store, junctions, markers and prune with tiny offline packages."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from splat_tools import config, maintenance, proc, project_job, tools_shared, workspace

ROOT = Path(__file__).resolve().parents[1]


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def deps(tmp_path, monkeypatch):
    # Tiny test packages must never stand in for the suite's real HyperFrames install.
    monkeypatch.setenv("SPLAT_ENGINES", str(tmp_path / "engines"))
    module = load(ROOT.parent / "tools/deps.py")
    assert module.store_path() == tmp_path / "engines"
    assert Path(os.environ["SPLAT_CACHE"]) == tmp_path / "cache"
    return module


def packages(folder, say=None):
    scope = folder / "node_modules/@test/pkg"
    scope.mkdir(parents=True)
    (scope / "index.js").write_bytes(b"package")


def linked(deps, project):
    target = deps.install_folder(project, deps.store_path())
    assert deps.shared_install(project) == target
    package = project / "node_modules/@test/pkg"
    assert deps.is_link(package) and package.samefile(target / "node_modules/@test/pkg")
    assert str(project.resolve()) in deps.live_users(target)
    assert target not in deps.prune(deps.store_path(), say=lambda msg: None)
    assert not (project / maintenance.PENDING).exists()
    return target


@pytest.mark.parametrize("entry", ["setup", "update"])
@pytest.mark.parametrize("key", ["vendor/radix/NOTICE.md", ".puppeteerrc.cjs", ".npmrc", "package-lock.json"])
def test_relink_and_repair_without_private_install(project_with_room, deps, monkeypatch, entry, key, capsys):
    project = project_with_room
    path = project / key
    if path.exists():
        path.write_bytes(path.read_bytes() + b" ")
    deps.install(project, npm=packages, say=lambda msg: None)
    old = linked(deps, project)
    cache = project / "node_modules/.cache"
    cache.mkdir()
    (cache / "keep").touch()
    if not path.exists():
        # A project-local input can change without showing up in engine_sync's diff.
        path.write_bytes(b"# new\n")
    setup = load(ROOT / "setup.py")
    setup.LOG = project.parent / "setup.log"
    calls = []
    real_run = setup.run

    def run(*args, cwd, **kw):
        if "ci" not in args:
            return real_run(*args, cwd=cwd, **kw)
        assert cwd.parent == deps.store_path()
        assert "--include=dev" in args
        calls.append(cwd)
        packages(cwd)

    def server_run(cmd, cwd, timeout):
        run(*cmd, cwd=cwd)
        return proc.ProcResult(0, "installed", 0)

    monkeypatch.setattr(proc, "run", server_run)
    monkeypatch.setattr(setup, "run", lambda *args, cwd=ROOT, **kw: run(*args, cwd=cwd, **kw))

    def refresh():
        if entry == "setup":
            setup.sample_engines(sys.executable, "npm", project.parent)
        else:
            assert maintenance.update(project).get("ok", True)
            assert not capsys.readouterr().out

    refresh()
    target = linked(deps, project)
    assert target != old and (cache / "keep").exists()
    assert (old / "node_modules/@test/pkg/index.js").read_bytes() == b"package"
    deps.remove_link(project / "node_modules/@test/pkg")
    (target / deps.USERS).unlink()
    refresh()
    assert linked(deps, project) == target and len(calls) == 1


def test_fresh_sample_retry_is_marked_before_npm(tmp_path, deps, monkeypatch):
    from test_setup import write_walk
    setup = load(ROOT / "setup.py")
    setup.LOG = tmp_path / "setup.log"
    fetch = load(ROOT / "sample/fetch.py")
    samples = tmp_path / "sample folder"
    samples.mkdir()
    write_walk(samples / "walk.zip")
    fetch.unpack(samples / "walk.zip", [])
    project = samples / "walk"
    real_run = setup.run
    calls = []

    def run(*args, cwd=ROOT, **kw):
        if args[0] != "npm":
            return real_run(*args, cwd=cwd, **kw)
        assert (project / maintenance.PENDING).is_file()
        assert cwd.parent == deps.store_path()
        calls.append(cwd)
        if len(calls) == 1:
            raise subprocess.CalledProcessError(1, args)
        packages(cwd)

    monkeypatch.setattr(setup, "run", run)
    with pytest.raises(subprocess.CalledProcessError):
        setup.sample_engines(sys.executable, "npm", samples)
    assert (project / maintenance.PENDING).is_file()
    setup.sample_engines(sys.executable, "npm", samples)
    linked(deps, project)
    names = load(ROOT / "sample/pack_project.py").pack(project, tmp_path / "packed.zip")
    assert not any(name.startswith("node_modules/") for name in names)


def test_update_configured_checkout_and_commands(project_with_room, configured, tmp_path, deps, monkeypatch, capsys):
    project = project_with_room
    checkout = tmp_path / "other checkout"
    tools = checkout / "tools"
    tools.mkdir(parents=True)
    for name in ("engine_sync.py", "project_files.py", "deps.py"):
        shutil.copyfile(ROOT.parent / "tools" / name, tools / name)
    # Only this checkout uses this install name.
    with (tools / "deps.py").open("a", encoding="utf-8") as f:
        f.write("\nengine_of = lambda project: 'remotion'\n")
    npm = tmp_path / "npm folder/custom-npm.cmd"
    node = tmp_path / "node folder/node.exe"
    config.write_json(configured, dict(config.load(), repo=str(checkout), npm=str(npm), node=str(node)))
    monkeypatch.setenv("PATH", "")
    before = os.environ["PATH"]
    calls = []

    def run(cmd, cwd, timeout):
        calls.append(cmd)
        if cmd[0] == str(npm):
            packages(cwd)
            cli = cwd / "node_modules/@remotion/cli/remotion-cli.js"
            cli.parent.mkdir(parents=True)
            cli.touch()
        return proc.ProcResult(0, "", 0)

    monkeypatch.setattr(proc, "run", run)
    maintenance.update(project)
    assert [c[0] for c in calls] == [str(npm), str(node)]
    assert calls[1][-2:] == ["browser", "ensure"]
    assert deps.shared_install(project).name.startswith("remotion-")
    assert str(project) in deps.live_users(deps.shared_install(project))
    assert os.environ["PATH"] == before and not capsys.readouterr().out


def test_shared_error_is_short_retryable_and_quiet(project_with_room, deps, monkeypatch, capsys):
    project = project_with_room
    manifest = project / "package.json"
    manifest.write_bytes(manifest.read_bytes() + b" ")
    calls = []

    def run(cmd, cwd, timeout):
        calls.append(cwd)
        if len(calls) == 1:
            return proc.ProcResult(1, "noise\n" * 900 + "disk full", 0)
        packages(cwd)
        return proc.ProcResult(0, "", 0)

    monkeypatch.setattr(proc, "run", run)
    failed = maintenance.update(project)
    assert not failed["ok"] and "disk full" in failed["summary"] and len(failed["summary"]) < 500
    assert "update_engine" in failed["next"]
    assert maintenance.engine_warning(project, [])
    done = maintenance.update(project)
    assert done["backup"] == failed["backup"] and done["count"] == 1
    linked(deps, project)
    assert not capsys.readouterr().out


@pytest.mark.parametrize("entry", ["setup", "update"])
def test_private_install_survives_marker_and_interrupted_ci(project_with_room, deps, monkeypatch, entry):
    project = project_with_room
    deps.install(project, npm=packages, say=lambda msg: None)
    private = project / "node_modules/@test/private"
    private.mkdir()
    (project / "vendor/radix/NOTICE.md").write_bytes(b"old")
    setup = load(ROOT / "setup.py")
    setup.LOG = project.parent / "setup.log"
    calls = []
    real_run = setup.run

    def run(*args, cwd=ROOT, **kw):
        if "ci" not in args:
            return real_run(*args, cwd=cwd, **kw)
        assert cwd == project
        calls.append(cwd)
        if len(calls) == 1:
            private.rmdir()  # simulate npm clearing the last private package and then stopping
            raise OSError("interrupted")
        private.mkdir()
        return proc.ProcResult(0, "", 0)

    monkeypatch.setattr(proc, "run", lambda cmd, cwd, timeout: run(*cmd, cwd=cwd))
    monkeypatch.setattr(setup, "run", run)
    if entry == "setup":
        with pytest.raises(OSError, match="interrupted"):
            setup.sample_engines(sys.executable, "npm", project.parent)
        setup.sample_engines(sys.executable, "npm", project.parent)
    else:
        assert not maintenance.update(project)["ok"]
        maintenance.update(project)
    assert len(calls) == 2 and private.is_dir() and not (project / maintenance.PENDING).exists()


def test_setup_marks_before_interrupted_sync(project_with_room, monkeypatch, tmp_path):
    setup = load(ROOT / "setup.py")
    setup.LOG = tmp_path / "setup.log"
    project = project_with_room
    (project / "node_modules/own").mkdir(parents=True)
    (project / "vendor/radix/NOTICE.md").write_bytes(b"old")
    replace = os.replace

    def stop_after_replace(source, dest):
        replace(source, dest)
        if Path(dest).name == "NOTICE.md":
            raise OSError("stopped after syncing")

    monkeypatch.setattr(os, "replace", stop_after_replace)
    monkeypatch.setattr(setup, "run", lambda *args, **kwargs: pytest.fail("sync should stop before npm"))
    with pytest.raises(OSError, match="stopped after syncing"):
        setup.sample_engines(sys.executable, "npm", project.parent)
    assert (project / maintenance.PENDING).is_file()


@pytest.mark.parametrize("entry", ["setup", "update"])
def test_retry_truncated_legacy_marker(project_with_room, deps, monkeypatch, tmp_path, entry):
    # Older setup wrote the marker directly, so a crash could leave partial JSON.
    project = project_with_room
    (project / maintenance.PENDING).write_bytes(b'{"count":')
    if entry == "setup":
        setup = load(ROOT / "setup.py")
        setup.LOG = tmp_path / "setup.log"
        monkeypatch.setattr(setup, "run", lambda *args, cwd: packages(cwd))
        setup.sample_engines(sys.executable, "npm", project.parent)
    else:
        monkeypatch.setattr(maintenance, "run_npm", lambda folder, *args: packages(folder))
        maintenance.update(project)
    linked(deps, project)


def test_missing_lock_never_runs_npm_over_shared_links(project_with_room, deps, tmp_path, monkeypatch):
    project = project_with_room
    deps.install(project, npm=packages, say=lambda msg: None)
    target = linked(deps, project)
    (project / "package-lock.json").unlink()
    # A checkout that cannot restore the lock must leave the existing links intact.
    monkeypatch.setattr(maintenance.engine_sync(config.load()["repo"]), "ROOT", tmp_path / "empty")
    config.write_json(project / maintenance.PENDING, dict(count=1, backup=None))
    monkeypatch.setattr(proc, "run", lambda *args: pytest.fail("npm in a linked project"))
    failed = maintenance.update(project)
    assert not failed["ok"] and "package-lock.json" in failed["summary"]
    assert (project / maintenance.PENDING).is_file()
    assert (project / "node_modules/@test/pkg").samefile(target / "node_modules/@test/pkg")


@pytest.fixture
def staged_engine(project_with_room, deps, monkeypatch):
    deps.install(project_with_room, npm=packages, say=lambda msg: None)
    target = linked(deps, project_with_room)
    run = subprocess.run

    def offline(cmd, **kwargs):
        if any(str(a).endswith("preflight.py") for a in cmd):
            assert deps.shared_install(kwargs["cwd"]) == target
            return subprocess.CompletedProcess(cmd, 0, "PASS scan ok\n")
        return run(cmd, **kwargs)

    monkeypatch.setattr(subprocess, "run", offline)
    return target


def test_registration_failure_directs_user_to_existing_project(staged_engine, room_ply, deps, tmp_path, monkeypatch):
    target = staged_engine
    rename = project_job.publish
    report = tmp_path / "preflight.json"

    def lost_access(source, dest):
        rename(source, dest)
        (target / deps.USERS).unlink()
        (target / deps.USERS).mkdir()  # registration can no longer append a path

    monkeypatch.setattr(project_job, "publish", lost_access)
    with pytest.raises(OSError):
        project_job.create("another", room_ply, "hyperframes", "", False, report)
    dest = workspace.root() / "another"
    assert maintenance.engine_warning(dest, [])
    monkeypatch.setattr(tools_shared.jobs, "status", lambda _: dict(state="failed", kind="start_project",
                        outputs=[str(report)], seconds=1, log_tail="registration failed"))
    answer = json.loads(tools_shared.job_status("j1"))
    assert not answer["ok"] and all(s in answer["next"] for s in ("open_project", "another", "update_engine"))
    (target / deps.USERS).rmdir()
    maintenance.update(dest)
    linked(deps, dest)


def test_publish_registers_final_user(staged_engine, project_with_room, room_ply, deps, tmp_path):
    deps.remove_node_modules(project_with_room)
    project_job.create("another", room_ply, "hyperframes", "", False, tmp_path / "preflight.json")
    assert linked(deps, workspace.current()) == staged_engine
    assert not list(workspace.root().glob(".install-*"))

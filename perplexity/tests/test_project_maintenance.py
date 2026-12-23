import json
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

import pytest

from client import Client
from splat_tools import config, doorway, maintenance, proc, tools_doctor, tools_shared, tools_walk, workspace


UPDATE = "Ask the user whether to update this project's engine, then call update_engine."


def open_room(project):
    return json.loads(tools_shared.open_project(project.name))


def test_open_relinks_all_moved_scans(project_with_room, room_ply):
    p = project_with_room
    path = p / "src/scene.json"
    scene = json.loads(path.read_bytes())
    far = room_ply.with_name("missing second.ply")
    scene["places"] = [dict(name="studio", file="second capture.ply", ply=str(far), scale=2)]
    path.write_text(json.dumps(scene), encoding="utf-8")
    (p / "public/second capture.ply").touch()
    room_ply.unlink()
    reply = open_room(p)
    assert reply["ok"]
    for place, public in [(scene, "scene.ply"), (scene["places"][0], "second capture.ply")]:
        old = Path(place["ply"])
        new = p / "public" / public
        assert any(c["status"] == "WARN" and old.as_posix() in c["value"].replace("\\", "/")
                   and new.as_posix() in c["value"].replace("\\", "/") for c in reply["checks"])
        place["ply"] = str(new)
    assert json.loads(path.read_bytes()) == scene
    assert not open_room(p)["checks"]


def test_metadata_without_ply_and_legacy_place_without_file(project_with_room):
    p = project_with_room
    path = p / "src/scene.json"
    scene = json.loads(path.read_bytes())
    scene["places"] = [dict(name="metadata"), dict(name="legacy", ply="missing.ply"), dict(name="bundled")]
    config.write_json(path, scene)
    public = p / "public/legacy.ply"
    public.touch()
    bundled = p / "public/bundled.ply"
    bundled.touch()
    reply = open_room(p)
    assert reply["ok"] and len(reply["checks"]) == 2
    assert json.loads(path.read_bytes())["places"] == [
        dict(name="metadata"), dict(name="legacy", ply=str(public)), dict(name="bundled", ply=str(bundled))]


def test_doorway_relinks_before_samefile(project_with_room, room_ply):
    p = project_with_room
    room_ply.unlink()
    workspace.set_state(p, walk_plan=True)
    config.write_json(p / "perplexity_plan.json", {"plan": {"stops": [{"subject": "c1"}]}})
    far = room_ply.with_name("studio.ply")
    far.touch()
    reply = json.loads(doorway.add_doorway(dict(name="studio", to_size="as captured", to_scan=str(far),
                                                open_at_stop=1)))
    assert reply["summary"] == "Choose an open_at_stop from 0 to 0."
    assert any(c["status"] == "WARN" for c in reply["checks"])
    assert Path(json.loads((p / "src/scene.json").read_bytes())["ply"]) == p / "public/scene.ply"


def test_recoverable_place_is_relinked_when_another_scan_is_missing(project_with_room, room_ply):
    p = project_with_room
    path = p / "src/scene.json"
    scene = json.loads(path.read_bytes())
    missing = room_ply.with_name("unavailable.ply")
    scene["places"] = [dict(name="studio", ply=str(missing))]
    config.write_json(path, scene)
    room_ply.unlink()
    answer = open_room(p)
    assert not answer["ok"] and str(missing) in answer["summary"]
    assert any(c["status"] == "WARN" for c in answer["checks"])
    assert Path(json.loads(path.read_bytes())["ply"]) == p / "public/scene.ply"


@pytest.mark.parametrize("call", [open_room, lambda p: json.loads(tools_walk.survey_scan()),
                                 lambda p: json.loads(tools_doctor.find_blotch(0, "0,0,1,1"))])
def test_both_scan_paths_missing(project_with_room, room_ply, call):
    room_ply.unlink()
    (project_with_room / "public/scene.ply").unlink()
    answer = call(project_with_room)
    assert not answer["ok"] and room_ply.name in answer["summary"]
    assert "ask the user to put the scan back there and call" in answer["next"].lower()


def test_update_engine_job_backs_up_and_unblocks_render(project_with_room):
    p = project_with_room
    target = p / "scripts/portalcheck.mts"
    current = target.read_bytes()
    target.write_bytes(b"old engine")
    opened = open_room(p)
    assert opened["ok"]
    assert any(c["status"] == "WARN" and "engine outdated: 1 file" in str(c)
               and c["fix"] == UPDATE for c in opened["checks"])
    refused = json.loads(tools_walk.render_preview())
    assert not refused["ok"] and refused["next"] == UPDATE
    job = json.loads(tools_shared.update_engine())
    assert job["ok"] and "job_id" in job
    done = json.loads(tools_shared.job_status(job["job_id"]))
    assert done["ok"] and done["state"] == "done" and done["count"] == 1
    backup = Path(done["backup"])
    assert backup.parent == p / "out" and re.fullmatch(r"engine-backup-\d{8}-\d{6}\.zip", backup.name)
    with zipfile.ZipFile(backup) as archive:
        assert archive.namelist() == ["scripts/portalcheck.mts"]
        assert archive.read("scripts/portalcheck.mts") == b"old engine"
    assert "render_preview" in done["next"]
    assert target.read_bytes() == current
    assert json.loads(tools_walk.render_preview())["next"] == "Call check_walk first."


@pytest.mark.parametrize("other_selected", [True, False])
def test_start_from_outdated_project(project_with_room, room_ply, other_selected):
    if other_selected:
        other = workspace.root() / "other"
        other.mkdir()
        workspace.select(other)
    else:
        (workspace.root() / "current.txt").unlink()
    (project_with_room / "scripts/portalcheck.mts").write_bytes(b"old")
    answer = json.loads(tools_shared.start_project("copy", str(room_ply), from_project=project_with_room.name))
    assert not answer["ok"] and "job_id" not in answer
    assert re.search(r"Ask the user.*open_project.*room.*update_engine.*start_project", answer["next"])
    assert workspace.current() == (other if other_selected else None)
    assert maintenance.update(project_with_room)["next"] == "Call start_project again."


def test_source_update_leaves_retry_on_menu(configured, project_with_room, room_ply):
    (project_with_room / "scripts/portalcheck.mts").write_bytes(b"old")
    with Client(configured) as client:
        assert client.call("how_to", entry="walk-director")["ok"]
        refused = client.call("start_project", name="copy", scan_path=str(room_ply), from_project=project_with_room.name)
        assert not refused["ok"]
        assert client.call("open_project", name=project_with_room.name)["ok"]
        job = client.call("update_engine")
        done = client.call("job_status", job_id=job["job_id"])
        assert done["ok"] and "start_project" in done["next"]
        assert "start_project" in client.names()


@pytest.mark.parametrize("filename", ["package.json", "package-lock.json"])
def test_manifest_update_retries_configured_npm(project_with_room, configured, monkeypatch, filename):
    p = project_with_room
    (p / "node_modules/private").mkdir(parents=True)
    manifest = p / filename
    before = manifest.read_bytes()
    manifest.write_bytes(before + b" ")
    cfg = config.load()
    npm = str(Path(cfg["node"]).with_name("custom-npm.cmd"))
    config.write_json(configured, {**cfg, "npm": npm})
    calls = []
    def install(cmd, cwd, timeout):
        calls.append((cmd, cwd))
        return proc.ProcResult(int(len(calls) == 1), "install log", 0)
    monkeypatch.setattr(proc, "run", install)
    failed = maintenance.update(p)
    assert not failed["ok"] and "install log" in failed["summary"]
    assert "tell the user" in failed["next"].lower() and "failed" in failed["next"]
    with zipfile.ZipFile(failed["backup"]) as archive:
        assert archive.read(filename) == before + b" "
    assert json.loads(tools_walk.render_preview())["next"] == UPDATE
    done = maintenance.update(p)
    assert done["count"] == 1 and done["backup"] == failed["backup"]
    assert calls == [([npm, "ci"], p)] * 2 and manifest.read_bytes() == before
    assert not open_room(p)["checks"]


def test_remotion_backup_is_invisible_to_typecheck(configured, tmp_path, monkeypatch):
    repo = Path(config.load()["repo"])
    # A minimal two-module film isolates the compiler regression from renderer dependencies.
    starter = tmp_path / "checkout"
    adapter = starter / "adapters/remotion"
    adapter.mkdir(parents=True)
    shutil.copyfile(repo / "adapters/remotion/tsconfig.json", adapter / "tsconfig.json")
    (adapter / "ENGINE.md").write_text("# Engine: Remotion\n", encoding="utf-8")
    src = starter / "core/src"
    src.mkdir(parents=True)
    (src / "camera.ts").write_text("export { focal } from './lens';\n", encoding="utf-8")
    (src / "lens.ts").write_text("export const focal = 35;\n", encoding="utf-8")
    project = workspace.root() / "film"
    shutil.copytree(adapter, project)
    shutil.copytree(src, project / "src")
    camera = project / "src/camera.ts"
    camera.write_bytes(camera.read_bytes() + b"// old\n")
    engine = maintenance.engine_sync(str(repo))
    monkeypatch.setattr(engine, "ROOT", starter)
    done = maintenance.update(project)
    assert done["count"] == 1
    tsc = repo / "review/node_modules/typescript/bin/tsc"
    if tsc.is_file():
        checked = subprocess.run(proc.node_cmd(tsc, "--noEmit", "-p", "tsconfig.json"), cwd=project,
                                 capture_output=True, text=True, timeout=30)
        assert checked.returncode == 0, checked.stdout + checked.stderr
    assert not any(p.suffix in {".ts", ".tsx", ".mts", ".js"} for p in (project / "out").rglob("*"))
    assert done["next"] == "Repeat the request that was refused."


def test_manifest_only_checkout_uses_npm_install(project_with_room, tmp_path, monkeypatch):
    p = project_with_room
    starter = tmp_path / "checkout"
    adapter = starter / "adapters/hyperframes"
    adapter.mkdir(parents=True)
    manifest = p / "package.json"
    (adapter / "package.json").write_bytes(manifest.read_bytes())
    manifest.write_bytes(manifest.read_bytes() + b" ")
    (p / "package-lock.json").unlink()
    monkeypatch.setattr(maintenance.engine_sync(config.load()["repo"]), "ROOT", starter)
    calls = []
    def npm(cmd, cwd, timeout):
        calls.append((cmd[-1], cwd))
        return proc.ProcResult(0, "", 0)
    monkeypatch.setattr(proc, "run", npm)
    assert maintenance.update(p)["count"] == 1
    assert calls == [("install", p)]


@pytest.mark.parametrize("fault", ["adapter", "package", "link"])
def test_engine_inspection_error_warns_and_allows_work(project_with_room, room_ply, monkeypatch, fault):
    p = project_with_room
    if fault == "link":
        reason = "Cannot sync through a link at src/file.ts"
        def failed(project):
            raise ValueError(reason)
        monkeypatch.setattr(maintenance.engine_sync(config.load()["repo"]), "changed_files", failed)
    else:
        (p / "ENGINE.md").unlink()
        (p / "package.json").write_bytes(b"{}" if fault == "adapter" else b"{")
        reason = "Cannot identify the adapter" if fault == "adapter" else "Cannot read package.json"
    opened = open_room(p)
    guarded = json.loads(tools_walk.render_preview())
    monkeypatch.setattr(tools_shared.jobs, "start", lambda *args: "j123")
    copied = json.loads(tools_shared.start_project("copy", str(room_ply), from_project=p.name))
    assert opened["ok"] and "how_to" in opened["next"]
    assert guarded["next"] == "Call check_walk first."
    assert copied["ok"] and copied["job_id"] == "j123"
    for reply in (opened, guarded, copied):
        assert any(row["status"] == "WARN" and reason in str(row) for row in reply["checks"])

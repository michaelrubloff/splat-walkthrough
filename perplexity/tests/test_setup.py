import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

import pytest
from client import Client, SERVER
from splat_tools import workspace

ROOT = SERVER.parent
ENTRIES = {"walk-director", "sound-stage", "place-shifter", "splat-doctor"}


def test_dry_run_and_skill_archives(tmp_path):
    dist = tmp_path / "zips"
    output = subprocess.check_output([sys.executable, "-I", ROOT / "setup.py", "--dry-run",
                                      "--dist", dist], cwd=tmp_path, text=True)
    command = next(line.removeprefix("Command: ") for line in output.splitlines() if line.startswith("Command: "))
    assert Path(command).is_absolute() and Path(command).is_file()
    assert str(SERVER / "run_server.py") in output and "splat-tools" in output
    assert {p.stem for p in dist.glob("*.zip")} == ENTRIES
    for p in dist.glob("*.zip"):
        with zipfile.ZipFile(p) as z:
            assert z.read("SKILL.md") == (ROOT / "skills" / p.stem / "SKILL.md").read_bytes()


def test_setup_installs_review_window_once(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("entry_setup", ROOT / "setup.py")
    setup = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(setup)
    review = tmp_path / "review"
    review.mkdir()
    (review / "package-lock.json").write_text("{}", encoding="utf-8")
    calls = []
    monkeypatch.setattr(setup, "HERE", tmp_path / "perplexity")
    monkeypatch.setattr(setup, "run", lambda *args, cwd=None: calls.append((args, cwd)))
    setup.review_window("npm")
    assert calls == [(("npm", "ci", "--no-audit", "--no-fund"), review)]
    (review / "node_modules").mkdir()
    setup.review_window("npm")
    assert len(calls) == 1


def test_setup_probes_installed_launcher_from_other_folder(tmp_path, configured):
    install = tmp_path / "checkout/perplexity"
    shutil.copytree(SERVER, install / "server", ignore=shutil.ignore_patterns("__pycache__", "local_config.json"))
    shutil.copyfile(configured, install / "server/local_config.json")
    shutil.copyfile(ROOT / "setup.py", install / "setup.py")
    output = subprocess.check_output([sys.executable, "-I", install / "setup.py", "--probe"],
                                     cwd=tmp_path, text=True)
    assert "Local stdio check passed." in output


def test_empty_sample_release(tmp_path):
    output = subprocess.check_output([sys.executable, "-I", ROOT / "sample/fetch.py",
                                      str(tmp_path)], cwd=tmp_path, text=True)
    assert "samples-v1" in output and "pending" in output.lower()
    assert not list(tmp_path.rglob("*.ply"))


@pytest.fixture
def fetch():
    spec = importlib.util.spec_from_file_location("sample_fetch", ROOT / "sample/fetch.py")
    fetch = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fetch)
    return fetch


def test_verified_sample_download(tmp_path, fetch):
    asset = tmp_path / "source.ply"
    asset.write_bytes(b"example from a release")
    target = tmp_path / "samples" / "example.ply"
    with pytest.raises(ValueError, match="SHA-256"):
        fetch.download(asset.as_uri(), target, "0" * 64)
    assert not target.exists()
    fetch.download(asset.as_uri(), target, hashlib.sha256(asset.read_bytes()).hexdigest())
    assert target.read_bytes() == asset.read_bytes()


def test_finished_release_relocates_outputs(tmp_path, fetch):
    source = tmp_path / "sample-walk.zip"
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr("ENGINE.md", "# Engine: HyperFrames\n")
        archive.writestr("package.json", '{"name": "sample-walk"}')
        archive.writestr("scripts/portalcheck.mts", "old engine")
        archive.writestr("src/scene.json", "{}")
        state = {"project": True, "master": True,
                 "master_path": "out/sample-walk_master_v1.mp4", "share_path": "out/sample-walk_share_v1.mp4"}
        archive.writestr("perplexity_state.json", json.dumps(state))
        for key in ("master_path", "share_path"):
            archive.writestr(state[key], b"sample bytes")
    fetch.ASSETS = {source.name: fetch.digest(source)}
    fetch.RELEASE = tmp_path.as_uri() + "/"
    root = tmp_path / "installed"
    fetch.fetch(root)
    project = root / "samples/sample-walk"
    assert (project / "scripts/portalcheck.mts").read_bytes() == (ROOT.parent / "core/scripts/portalcheck.mts").read_bytes()
    installed = json.loads((project / "perplexity_state.json").read_text())
    assert Path(installed["master_path"]) == project / state["master_path"]
    (project / "src/scene.json").write_text("edited")
    fetch.fetch(root)
    assert (project / "src/scene.json").read_text() == "edited"


def test_finished_sample_project_visible(configured):
    project = workspace.root() / "samples" / "sample-walk"
    (project / "src").mkdir(parents=True)
    (project / "src/scene.json").write_text("{}")
    workspace.set_state(project, project=True, master=True)
    with Client(configured) as c:
        assert project.name in c.call("list_projects")["projects"]
        assert project.name in c.call("open_project")["projects"]
        assert c.call("open_project", name=project.name)["state"]["master"]
    assert workspace.current() == project


@pytest.mark.parametrize("entry", sorted(ENTRIES))
def test_standalone_entry_material(entry):
    folder = ROOT / "entries" / entry
    readme = (folder / "README.md").read_text(encoding="utf-8")
    assert readme.count("how_to") >= 3 and f"{entry}.zip" in readme
    brief = (folder / "brief.md").read_text(encoding="utf-8")
    assert len([line for line in brief.splitlines() if line.startswith("## ")]) == 4
    assert all(text in brief for text in ("None (Local mode)", "PPLX 27B", "96 GB"))
    pdf = (folder / "brief.pdf").read_bytes()
    import re
    assert pdf.startswith(b"%PDF") and len(re.findall(rb"/Type\s*/Page\b", pdf)) == 1

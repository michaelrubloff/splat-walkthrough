import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.error
import zipfile

import pytest
from client import Client, SERVER
from splat_tools import workspace

ROOT = SERVER.parent
ENTRIES = {"walk-director", "sound-stage", "place-shifter", "splat-doctor"}


def load_module(relative):
    spec = importlib.util.spec_from_file_location(Path(relative).stem, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_dry_run_and_skill_archives(tmp_path):
    dist = tmp_path / "zips"
    output = subprocess.check_output([sys.executable, "-I", ROOT / "setup.py", "--dry-run",
                                      "--dist", dist], cwd=tmp_path, text=True)
    command = next(line.removeprefix("Command: ") for line in output.splitlines() if line.startswith("Command: "))
    assert Path(command).is_absolute() and Path(command).is_file()
    assert str(SERVER / "run_server.py") in output and "splat-tools" in output
    assert {p.stem for p in dist.glob("*.zip")} == ENTRIES
    assert str(dist / "first-requests.txt") in output
    requests = (dist / "first-requests.txt").read_text(encoding="utf-8")
    assert requests.count("## ") == 4
    assert requests.index("# Walk Director follow-up") < requests.index("open_review") < requests.index("answer_note")
    for p in dist.glob("*.zip"):
        with zipfile.ZipFile(p) as z:
            assert z.read("SKILL.md") == (ROOT / "skills" / p.stem / "SKILL.md").read_bytes()


def test_walk_review_follows_four_unchanged_requests(tmp_path):
    requests = load_module("sample/first_requests.py")
    samples = tmp_path / "samples"
    target = requests.write(samples, tmp_path / "first-requests.txt")
    first, followup = target.read_text(encoding="utf-8").split("# Walk Director follow-up")
    assert first.count("## ") == 4 and "open_review" not in first
    readme = (ROOT / "entries/walk-director/README.md").read_text(encoding="utf-8")
    # These exact follow-ups worked with PPLX 27B. Rereading how_to can restart the project.
    opening = (
        "The walk is finished. Do not start a new project and do not call how_to. Call open_project with name "
        "my_queensboro, then call open_review. Give me the full browser address from open_review, then stop "
        "and wait for my notes."
    )
    revision = (
        "I'm done pinning notes. Do not call how_to. Call review_notes. Start from the plan it returns and "
        "change only what my note asks for. Call submit_walk_plan, then check_walk. Use job_status until each "
        "job finishes. Then call answer_note for each note. Carry on without asking me and stop before rendering."
    )
    before, after = followup.split("Pin note")
    assert opening in before.splitlines() and revision in after.splitlines()
    review = readme.split("## Review the walk")[1].split("## What you get")[0]
    assert [line for line in review.splitlines() if line.startswith("> ")] == [f"> `{opening}`", f"> `{revision}`"]
    assert "server" in readme and "live timeline" in readme
    brief = (ROOT / "entries/walk-director/brief.md").read_text(encoding="utf-8")
    assert "brief-review.jpg" in brief and "review window" in brief


def test_first_requests_fill_paths(tmp_path):
    requests = load_module("sample/first_requests.py")
    samples = tmp_path / "Jane Doe" / "samples"
    target = tmp_path / "first-requests.txt"
    assert requests.write(samples, target) == target
    text = target.read_text(encoding="utf-8")
    sections = text.partition("# Walk Director follow-up")[0].split("## ")[1:]
    assert len(sections) == 4 and "{samples}" not in text
    assert {section.splitlines()[0] for section in sections} == ENTRIES
    for section in sections:
        entry = section.splitlines()[0]
        assert str(samples) in section
        assert requests.TEMPLATES[entry].format(samples=samples) in section


@pytest.fixture
def setup(tmp_path):
    module = load_module("setup.py")
    module.LOG = tmp_path / "setup.log"
    return module


def test_step_ok_and_failure(setup, capsys):
    setup.step(2, "Tools", lambda: "ok detail")
    output = capsys.readouterr().out
    assert "[2/7] Tools" in output and "ok detail" in output

    def fail():
        setup.LOG.write_text("".join(f"line {i}\n" for i in range(30)), encoding="utf-8")
        raise subprocess.CalledProcessError(1, "installer")

    with pytest.raises(SystemExit):
        setup.step(3, "Server", fail)
    output = capsys.readouterr().out
    assert "failed" in output and f"Full log: {setup.LOG}" in output
    assert [line for line in output.splitlines() if line.startswith("line ")] == [f"line {i}" for i in range(10, 30)]


def test_setup_offline_sample_step(tmp_path, setup, fetch, monkeypatch, capsys):
    def offline(*args, **kwargs):
        raise urllib.error.URLError("offline")

    fetch.ASSETS = {"scan.spz": "0" * 64}
    monkeypatch.setattr(fetch.urllib.request, "urlopen", offline)
    with pytest.raises(SystemExit):
        setup.step(6, "Sample scans and finished walk (about 1 GB download)", lambda: fetch.fetch(tmp_path))
    output = capsys.readouterr().out
    assert "failed" in output and "run setup again" in output and fetch.RELEASE in output


def test_setup_disk_full_keeps_recovery_message(setup, monkeypatch, capsys):
    original_open = Path.open

    def no_space(path, mode="r", *args, **kwargs):
        if path == setup.LOG and "a" in mode:
            raise OSError("log disk full")
        return original_open(path, mode, *args, **kwargs)

    def fail():
        setup.LOG.write_text("last installer message\n", encoding="utf-8")
        raise OSError("scan disk full")

    monkeypatch.setattr(Path, "open", no_space)
    with pytest.raises(SystemExit):
        setup.step(6, "Sample scans and finished walk (about 1 GB download)", fail)
    output = capsys.readouterr().out
    assert "last installer message" in output and "scan disk full" in output
    assert "samples-v1" in output and "run setup again" in output and f"Full log: {setup.LOG}" in output


def test_setup_logs_both_streams(setup, capsys):
    setup.run(sys.executable, "-c", "import sys; print('progress'); print('warning', file=sys.stderr)")
    output = capsys.readouterr()
    assert not output.out and not output.err
    log = setup.LOG.read_text(encoding="utf-8")
    assert "progress" in log and "warning" in log


@pytest.mark.parametrize("frames", [60, 59])
def test_setup_render_checks_clip(tmp_path, setup, monkeypatch, frames):
    workspace = tmp_path / "Jane Doe"
    project = workspace / "samples/queensboro_walk"
    out = workspace / "setup-check/test_1080p.mp4"
    python = workspace / "tools/python.exe"
    calls = []

    def fake_run(*args, cwd, **kwargs):
        assert cwd == project
        calls.append(list(map(str, args)))
        return json.dumps({"streams": [{"width": 1920, "height": 1080, "nb_read_frames": str(frames)}]})

    monkeypatch.setattr(setup, "run", fake_run)
    if frames != 60:
        with pytest.raises(ValueError, match="59"):
            setup.test_render(python, project, out)
        return
    assert setup.test_render(python, project, out) == "1920x1080, 60 frames"
    export, render, probe = calls
    assert export[1:-1] == ["scripts/export-track.mts", "--frames", "0-59", "--out"]
    track = Path(export[-1])
    assert track.name == "test-track.json" and not track.parent.exists()
    assert render == [str(python), "-I", "tools/hf_render.py", "--track", str(track), "--out", str(out),
                      "--res", "1080p", "--mode", "final"]
    assert "-count_frames" in probe and probe[-1] == str(out)


@pytest.mark.parametrize("version", ["v20.19.0", "v22.13.0", "v22.17.1", "v23.11.0", "v24.0.0-rc.1"])
def test_setup_rejects_unsupported_node_at_step_one(tmp_path, setup, monkeypatch, capsys, version):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(sys, "argv", ["setup.py"])
    monkeypatch.setattr(shutil, "which", lambda name: name)

    def version_only(*args, **kwargs):
        if args != ("node", "--version"):
            pytest.fail(f"Setup started installing with {version}")
        return version

    monkeypatch.setattr(setup, "run", version_only)
    with pytest.raises(SystemExit) as error:
        setup.main()
    output = capsys.readouterr().out
    assert error.value.code == 1 and "[1/7]" in output and "[2/7]" not in output
    assert version in output and "22.18" in output and "24 LTS" in output


@pytest.mark.parametrize("available, version", [(True, "v22.18.0"), (True, "v24.0.0"), (False, "v25.0.0")])
def test_setup_seven_steps_and_connection(tmp_path, setup, monkeypatch, capsys, available, version):
    home = tmp_path / "Jane Doe"
    here = home / "checkout/perplexity"
    (here / "server").mkdir(parents=True)
    shutil.copytree(ROOT / "skills", here / "skills")
    monkeypatch.setattr(Path, "home", lambda: home)
    monkeypatch.setattr(setup, "HERE", here)
    monkeypatch.setattr(setup, "LAUNCHER", here / "server/run_server.py")
    monkeypatch.setattr(sys, "argv", ["setup.py"])
    monkeypatch.setattr(shutil, "which", lambda name: name)
    monkeypatch.setattr(setup, "voice_models", lambda *args: None)
    calls = []

    def fake_run(*args, **kwargs):
        calls.append(args)
        if "--version" in args:
            return version
        if here / "sample/fetch.py" in args and available:
            (home / "splat-projects/samples/queensboro_walk/src").mkdir(parents=True)
            (home / "splat-projects/samples/queensboro_walk/src/scene.json").write_text("{}")
        if "--probe" in args:
            assert (here / "server/local_config.json").is_file()
            return "Local stdio check passed."
        if "-count_frames" in args:
            return '{"streams": [{"width": 1920, "height": 1080, "nb_read_frames": "60"}]}'

    monkeypatch.setattr(setup, "run", fake_run)
    monkeypatch.setattr(setup, "sample_engines", lambda *args: calls.append(args))
    if not available:
        with pytest.raises(SystemExit):
            setup.main()
        output = capsys.readouterr().out
        assert "6 GB" in output and "queensboro_walk" in output and "samples-v1" in output
        assert "[7/7]" not in output and "run setup again" in output
        return
    setup.main()
    output = capsys.readouterr().out
    assert [line[:5] for line in output.splitlines() if line.startswith("[")] == [f"[{i}/7]" for i in range(1, 8)]
    assert "[6/7] Sample scans and finished walk (about 1 GB download) ... ok" in output.splitlines()
    assert "Connection check ... ok" in output.splitlines()
    assert output.index("1920x1080, 60 frames") < output.index("Connection check")
    assert "--probe" in calls[-1]
    fetched = next(i for i, args in enumerate(calls) if here / "sample/fetch.py" in args)
    assert calls[fetched + 1] == (setup.interpreter(home / "splat-perplexity-venv"), "npm",
                                  home / "splat-projects/samples")
    assert output.endswith(
        "Add the server in Perplexity: Settings > MCP servers > Add server > Local (stdio)\n"
        "  Name:       splat-tools\n"
        f"  Command:    {setup.interpreter(home / 'splat-perplexity-venv')}\n"
        f"  Arguments:  {setup.LAUNCHER}\n"
        "Then fully quit Perplexity and reopen it.\n"
        f"First requests with your paths: {here / 'dist/first-requests.txt'}\n"
        f"Full log: {setup.LOG}\n")


def test_setup_installs_review_window_once(tmp_path, monkeypatch):
    setup = load_module("setup.py")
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


def test_setup_syncs_installed_sample_engines(tmp_path, setup, monkeypatch):
    # A sample installed by an earlier setup keeps its edits but takes this checkout's engine,
    # so the server does not stop the first request with "engine outdated".
    from splat_tools import maintenance

    project = tmp_path / "Jane Doe/samples/walk"
    (project / "src").mkdir(parents=True)
    (project / "scripts").mkdir()
    (project / "src/scene.json").write_text("edited", encoding="utf-8")
    (project / "ENGINE.md").write_text("# Engine: HyperFrames\n", encoding="utf-8")
    (project / "package.json").write_text('{"name": "walk"}', encoding="utf-8")
    (project / "scripts/portalcheck.mts").write_text("old engine", encoding="utf-8")
    (project / "node_modules/private").mkdir(parents=True)
    real_run = setup.run
    installs = []
    failures = [True]

    def run(*args, cwd=setup.HERE, capture=False):
        if args[0] != "npm":
            return real_run(*args, cwd=cwd, capture=capture)
        installs.append((args, cwd))
        if failures.pop() if failures else False:
            raise subprocess.CalledProcessError(1, args)

    monkeypatch.setattr(setup, "run", run)
    # The package files change, so the packages are reinstalled; a failed install is retried on the next run.
    with pytest.raises(subprocess.CalledProcessError):
        setup.sample_engines(sys.executable, "npm", project.parent)
    assert (project / maintenance.PENDING).is_file()
    assert (project / "scripts/portalcheck.mts").read_bytes() == (ROOT.parent / "core/scripts/portalcheck.mts").read_bytes()
    assert (project / "src/scene.json").read_text(encoding="utf-8") == "edited"
    assert not load_module("../tools/engine_sync.py").changed_files(project)
    setup.sample_engines(sys.executable, "npm", project.parent)
    assert installs == [(("npm", "ci", "--no-audit", "--no-fund"), project)] * 2
    assert not (project / maintenance.PENDING).exists()
    # A current project with its packages installed is left alone.
    setup.sample_engines(sys.executable, "npm", project.parent)
    assert len(installs) == 2


def test_setup_probes_installed_launcher_from_other_folder(tmp_path, configured):
    install = tmp_path / "checkout/perplexity"
    shutil.copytree(SERVER, install / "server", ignore=shutil.ignore_patterns("__pycache__", "local_config.json"))
    shutil.copyfile(configured, install / "server/local_config.json")
    shutil.copyfile(ROOT / "setup.py", install / "setup.py")
    output = subprocess.check_output([sys.executable, "-I", install / "setup.py", "--probe"],
                                     cwd=tmp_path, text=True)
    assert "Local stdio check passed." in output


def test_empty_sample_release(tmp_path, fetch, capsys):
    fetch.ASSETS = {}
    fetch.fetch(tmp_path)
    output = capsys.readouterr().out
    assert "samples-v1" in output and "pending" in output.lower()
    assert not list(tmp_path.rglob("*.ply"))


@pytest.fixture
def fetch():
    return load_module("sample/fetch.py")


def test_verified_sample_download(tmp_path, fetch):
    asset = tmp_path / "source.ply"
    asset.write_bytes(b"example from a release")
    target = tmp_path / "samples" / "example.ply"
    with pytest.raises(ValueError, match="SHA-256"):
        fetch.download(asset.as_uri(), target, "0" * 64)
    assert not target.exists()
    fetch.download(asset.as_uri(), target, hashlib.sha256(asset.read_bytes()).hexdigest())
    assert target.read_bytes() == asset.read_bytes()


def write_walk(source):
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr("ENGINE.md", "# Engine: HyperFrames\n")
        archive.writestr("package.json", '{"name": "sample-walk"}')
        archive.writestr("scripts/portalcheck.mts", "old engine")
        archive.writestr("src/scene.json", json.dumps({"ply": "", "sky": "scene_sky.ply"}))
        state = {"project": True, "master": True,
                 "master_path": "out/sample-walk_master_v1.mp4", "share_path": "out/sample-walk_share_v1.mp4"}
        archive.writestr("perplexity_state.json", json.dumps(state))
        for key in ("master_path", "share_path"):
            archive.writestr(state[key], b"sample bytes")
    return state


def test_finished_release_relocates_outputs(tmp_path, fetch):
    source = tmp_path / "sample-walk.zip"
    state = write_walk(source)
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


@pytest.fixture
def release(tmp_path, fetch, monkeypatch):
    folder = tmp_path / "release"
    folder.mkdir()
    write_walk(folder / "walk.zip")
    with zipfile.ZipFile(folder / "walk.zip", "a") as archive:
        archive.writestr(".forked_from", b"\n2026-12-15T12:00:00\nengine: hyperframes\n")
    (folder / "scan.spz").write_bytes(b"SPZ")
    fetch.RELEASE = folder.as_uri() + "/"
    fetch.ASSETS = {name: fetch.digest(folder / name) for name in ("walk.zip", "scan.spz")}
    fetch.REBUILD = {"walk/public/scene.ply": ("scan.spz", hashlib.sha256(b"PLY").hexdigest())}
    conversions = []

    def convert(source, target):
        assert source.read_bytes() == b"SPZ"
        conversions.append(target)
        target.write_bytes(b"PLY")

    monkeypatch.setattr(fetch, "convert", convert, raising=False)
    return conversions


def assert_walk(root):
    project = root / "samples/walk"
    ply = project / "public/scene.ply"
    assert ply.read_bytes() == b"PLY"
    assert json.loads((project / "src/scene.json").read_bytes()) == {"ply": str(ply), "sky": "scene_sky.ply"}


def test_fetch_rebuilds_scan_into_project(tmp_path, fetch, release, capsys):
    fetch.fetch(tmp_path)
    assert_walk(tmp_path)
    origin = tmp_path / "samples/walk/.forked_from"
    expected = f"{ROOT.parent / 'core'}\n2026-12-15T12:00:00\nengine: hyperframes\n"
    assert origin.read_bytes() == expected.encode("utf-8")
    assert "Verified walk/public/scene.ply (" in capsys.readouterr().out


def test_fetch_rebuild_hash_mismatch_leaves_nothing(tmp_path, fetch, release):
    fetch.REBUILD["walk/public/scene.ply"] = ("scan.spz", "0" * 64)
    with pytest.raises(ValueError, match="SHA-256"):
        fetch.fetch(tmp_path)
    assert not (tmp_path / "samples/walk").exists()
    assert not list(tmp_path.rglob("scene.ply*"))


def test_fetch_second_run_skips_work(tmp_path, fetch, release, monkeypatch):
    downloads = []
    download = fetch.download

    def counted(url, path, expected):
        downloads.append(path.name)
        download(url, path, expected)

    monkeypatch.setattr(fetch, "download", counted)
    fetch.fetch(tmp_path)
    fetch.fetch(tmp_path)
    assert len(release) == 1
    assert downloads == ["walk.zip", "scan.spz"]


def test_fetch_verified_install_with_low_space(tmp_path, fetch, release, monkeypatch):
    fetch.REBUILD["second.ply"] = ("scan.spz", hashlib.sha256(b"PLY").hexdigest())
    fetch.fetch(tmp_path)
    usage = shutil.disk_usage(tmp_path)
    monkeypatch.setattr(shutil, "disk_usage", lambda path: usage._replace(free=10**9))
    monkeypatch.setattr(fetch, "download", lambda *args: pytest.fail("download on verified install"))
    monkeypatch.setattr(fetch, "convert", lambda *args: pytest.fail("conversion on verified install"))
    fetch.fetch(tmp_path)
    assert_walk(tmp_path)
    assert (tmp_path / "samples/second.ply").read_bytes() == b"PLY"


def test_fetch_refuses_rebuild_without_space(tmp_path, fetch, release, monkeypatch):
    fetch.fetch(tmp_path)
    fetch.REBUILD["second.ply"] = ("scan.spz", hashlib.sha256(b"PLY").hexdigest())
    target = tmp_path / "samples/second.ply"
    target.write_bytes(b"damaged")
    usage = shutil.disk_usage(tmp_path)
    monkeypatch.setattr(shutil, "disk_usage", lambda path: usage._replace(free=10**9))
    with pytest.raises(SystemExit, match="6 GB"):
        fetch.fetch(tmp_path)
    assert target.read_bytes() == b"damaged" and len(release) == 1


def test_fetch_refuses_without_space(tmp_path, fetch, release, monkeypatch):
    usage = shutil.disk_usage(tmp_path)
    monkeypatch.setattr(shutil, "disk_usage", lambda path: usage._replace(free=10**9))
    with pytest.raises(SystemExit, match="6 GB") as error:
        fetch.fetch(tmp_path)
    assert str(tmp_path) in str(error.value)
    assert not (tmp_path / "samples").exists()


def test_fetch_paths_with_space(tmp_path, fetch, release):
    root = tmp_path / "Jane Doe" / "splat-projects"
    fetch.fetch(root)
    assert_walk(root)


def test_fetch_standalone_scan_interrupted(tmp_path, fetch, release, monkeypatch):
    del fetch.ASSETS["walk.zip"]
    fetch.REBUILD = {"second.ply": ("scan.spz", hashlib.sha256(b"PLY").hexdigest())}

    def interrupted(source, target):
        target.write_bytes(b"PL")
        raise OSError("disk full")

    with monkeypatch.context() as patch:
        patch.setattr(fetch, "convert", interrupted)
        with pytest.raises(OSError, match="disk full"):
            fetch.fetch(tmp_path)
    assert not list(tmp_path.rglob("second.ply*"))
    fetch.fetch(tmp_path)
    fetch.fetch(tmp_path)
    assert (tmp_path / "samples/second.ply").read_bytes() == b"PLY"
    assert len(release) == 1


def test_fetch_converter_uses_ply_suffix(tmp_path, fetch, monkeypatch):
    source = tmp_path / "Jane Doe.spz"
    target = tmp_path / "Jane Doe.ply.part"
    node = str(tmp_path / "node.exe")
    monkeypatch.setattr(shutil, "which", lambda name: node)

    def convert(args, *, check):
        assert args[:3] == [node, ROOT / "node_modules/@playcanvas/splat-transform/bin/cli.mjs", source]
        assert args[3].suffix == ".ply" and check
        args[3].write_bytes(b"PLY")

    monkeypatch.setattr(subprocess, "run", convert)
    fetch.convert(source, target)
    assert target.read_bytes() == b"PLY"


def test_pack_project_portable(tmp_path):
    packer = load_module("sample/pack_project.py")
    project = tmp_path / "p"
    state = {"master_path": "C:/Users/someone/p/out/p_master_v1.mp4",
             "share_path": r"C:\Users\someone\p\out\p_share_v1.mp4",
             "preview_path": "C:/Users/someone/p/out/preview.mp4", "master": True}
    files = {
        ".forked_from": "C:/Users/Jane Doe/checkout/core\n2026-12-15T12:00:00\nengine: hyperframes\n",
        "README.md": (r"From `C:/Users/Jane Doe/fresh/splat-walkthrough/core` with `D:\Users\someone\x.ply` "
                      r"linked as `public/scene.ply`."),
        ".perplexity-actions/job/result.json": json.dumps(state),
        ".perplexity-actions/other.bin": "action data",
        "perplexity_passing_walk.json": json.dumps(state),
        "perplexity_passing_walk.zip": "backup", "perplexity_passing_walk.ply": "backup scan",
        "src/scene.json": json.dumps({"ply": "C:/Users/someone/x.ply", "sky": "scene_sky.ply"}),
        "perplexity_state.json": json.dumps(state),
        "public/scene.ply": "large", "public/scene_sky.ply": "sky", "node_modules/a.js": "package",
        "out/p_master_v1.mp4": "master", "out/p_share_v1.mp4": "share", "tools/out/timeline.json": "{}",
        "perplexity_j1.log": "job", "tools/out/hf_render.log": "render",
        "perplexity_jobs.json": "{}", "perplexity_runlog.jsonl": "{}",
        ".venv-tts/local.txt": "environment", "tools/__pycache__/tool.pyc": "cache",
        "tools/out/splats.npy": "scan cache", "hyperframes/assets/app.js": "bundle",
    }
    for name, data in files.items():
        path = project / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data, encoding="utf-8", newline="\n")
    (project / "hyperframes/assets/scene.ply").hardlink_to(project / "public/scene.ply")
    archive = tmp_path / "p.zip"
    names = packer.pack(project, archive)
    with zipfile.ZipFile(archive) as z:
        assert names == z.namelist()
        assert set(names) == {".forked_from", "README.md", "src/scene.json", "perplexity_state.json",
                              "public/scene_sky.ply", "out/p_master_v1.mp4", "out/p_share_v1.mp4",
                              "tools/out/timeline.json"}
        assert z.read(".forked_from") == b"\n2026-12-15T12:00:00\nengine: hyperframes\n"
        assert z.read("README.md") == b"From `<local path>` with `<local path>` linked as `public/scene.ply`."
        assert json.loads(z.read("perplexity_state.json")) == {
            "master": True, "master_path": "out/p_master_v1.mp4", "share_path": "out/p_share_v1.mp4"}
        assert json.loads(z.read("src/scene.json")) == {"ply": "", "sky": "scene_sky.ply"}
    assert json.loads((project / "perplexity_state.json").read_bytes()) == state
    assert (project / "README.md").read_text(encoding="utf-8") == files["README.md"]
    assert (project / ".forked_from").read_bytes() == files[".forked_from"].encode("utf-8")


@pytest.mark.parametrize("name, content", [
    ("docs/ORIGIN", r"C:\Users\someone\checkout\core"),
    (".forked_from", "C:/Users/someone/core\nC:/Users/someone/extra\n"),
    ("README.md", "Unquoted C:/Users/someone/x.ply"),
    ("docs/README.md", "From `C:/Users/someone/x.ply`"),
    ("STATE.md", "C:\\Users\\someone\\"),
    ("notes.TXT", "c:/users/someone/"),
    ("other.json", json.dumps({"path": r"C:\Users\someone\x"})),
])
def test_pack_project_refuses_local_paths(tmp_path, name, content):
    packer = load_module("sample/pack_project.py")
    project = tmp_path / "p"
    (project / name).parent.mkdir(parents=True)
    (project / name).write_text(content, encoding="utf-8")
    archive = tmp_path / "p.zip"
    with pytest.raises(ValueError, match=name):
        packer.pack(project, archive)
    assert not archive.exists() and not (tmp_path / "p.zip.part").exists()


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
    assert readme.count("Call how_to") >= 3 and f"{entry}.zip" in readme
    templates = load_module("sample/first_requests.py").TEMPLATES
    assert templates[entry].format(samples=r"C:\Users\<you>\splat-projects\samples") in readme
    assert "If something goes wrong" in readme and "first-requests.txt" in readme
    assert "../../sample/queensboro-walk.jpg" in readme and "samples-v1/queensboro-walk-share.mp4" in readme
    needs = readme.split("## What you need")[1].split("## Install and run")[0]
    assert "6 GB free" in needs and "about 10 GB" not in needs and "2.6 GB" in needs
    assert "Watch the sample Queensboro walk" in readme
    assert "Finished 66-second walk" in (ROOT / "sample/README.md").read_text(encoding="utf-8")
    for path in (folder / "README.md", ROOT / "README.md", ROOT / "sample/README.md"):
        text = path.read_text(encoding="utf-8")
        assert "pending" not in text.lower()
        assert all(item in text for item in ("~/splat-engines", "170 MB", "~/splat-cache"))
    brief = (folder / "brief.md").read_text(encoding="utf-8")
    assert len([line for line in brief.splitlines() if line.startswith("## ")]) == 4
    assert all(text in brief for text in ("None (Local mode)", "PPLX 27B", "96 GB", "AI video director"))
    import re
    pictures = re.findall(r'<img src="([^"]+)"', brief)
    if entry == "walk-director":
        result = brief.split('<p class="result">')[1].split("</p>")[0]
        overview = brief.split("## Technical overview")[1].split("## ")[0]
        assert "One paragraph of direction → a 57-second 1080p film" in result
        assert "10.9-million-splat scan of Queensboro Plaza, New York" in result
        assert "37 tool calls, 12.8 minutes, 0 credits" in result
        assert "No step runs off-device. Setup downloads the tools and sample scans once." in overview
        assert "Describe the visit. A local AI directs the film." in brief
        assert "Walk Director is the camera." in brief
        assert "drift past the thing that matters and linger on nothing" in brief
        assert "where each look settles" in overview
        assert "| 22 Dec, from the downloaded samples | 44 | 12.5 min | None (Local mode) |" in overview
        assert "the Linux version of setup is next." in brief
        assert set(pictures) == {"brief-1.jpg", "brief-3.jpg", "brief-review.jpg"}
    assert pictures and all((folder / name).is_file() for name in pictures)
    pdf = (folder / "brief.pdf").read_bytes()
    assert pdf.startswith(b"%PDF") and len(re.findall(rb"/Type\s*/Page\b", pdf)) == 1


def test_walk_director_brief_layout(monkeypatch):
    from types import SimpleNamespace
    from PIL import Image

    # The timeline detail uses pixel coordinates in the supplied review still.
    folder = ROOT / "entries/walk-director"
    with Image.open(folder / "brief-review.jpg") as still:
        assert still.size == (1600, 900)
    brief = (folder / "brief.md").read_text(encoding="utf-8")
    assert 'class="strip"' not in brief
    assert 'class="timeline"' in brief and "0:54" in brief
    note = brief.split('<div class="review-note">')[1].split("</div>")[0]
    assert "“Hold on the cart for one more second”" in note
    assert all(text in note for text in ("PPLX 27B", "4 to 5 seconds", "passed the route checks", "22 seconds"))

    # Check the page styles without requiring Python-Markdown in the entry venv.
    monkeypatch.setitem(sys.modules, "markdown", SimpleNamespace(markdown=lambda text, extensions: text))
    builder = load_module("entries/build_briefs.py")
    for entry in ENTRIES:
        page = builder.page(entry, ROOT / "entries" / entry)
        style = page.split("<style>")[1].split("</style>")[0]
        if entry == "walk-director":
            assert ".timeline" in style and "brief-review.jpg" in style
        else:
            assert style == builder.STYLE

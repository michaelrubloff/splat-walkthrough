"""Set up the local Portable Computer MCP server and the four skill archives."""
import argparse
import asyncio
from collections import deque
from contextlib import suppress
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
LOG = HERE / "setup.log"
sys.path.insert(0, str(HERE))  # Resolve sample helpers even when launched with -I.
LAUNCHER = HERE / "server/run_server.py"
ENTRIES = ("walk-director", "sound-stage", "place-shifter", "splat-doctor")
MODEL_RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"


def run(*args, cwd=HERE, capture=False):
    with LOG.open("ab") as log:
        process = subprocess.run([str(a) for a in args], cwd=cwd,
                                 stdout=subprocess.PIPE if capture else log, stderr=log)
        if capture:
            log.write(process.stdout)
        process.check_returncode()
        if capture:
            return process.stdout.decode("utf-8", errors="replace").strip()


def step(index: int, label: str, action) -> None:
    prefix = f"[{index}/7] " if index else ""
    print(f"{prefix}{label} ... ", end="", flush=True)
    start = LOG.stat().st_size if LOG.exists() else 0
    try:
        detail = action()
    except (Exception, SystemExit) as error:
        print("failed")
        # A full disk can also prevent appending to the log. Keep the original error visible.
        with suppress(OSError), LOG.open("rb") as log:
            log.seek(start)
            for line in deque(log, maxlen=20):
                print(line.decode("utf-8", errors="replace").rstrip())
        with suppress(OSError), LOG.open("ab") as log:
            log.write(f"\n{label} failed: {error}\n".encode("utf-8"))
        print(error)
        if index == 6:
            from sample.fetch import RELEASE
            print(f"Sample release: {RELEASE}")
            print("Check the release is reachable and you have enough free space, then run setup again.")
        elif index == 7:
            print("Check the GPU and the sample project's tools/out/hf_render.log, then run setup again.")
        else:
            print("Resolve the error above and run setup again.")
        print(f"Full log: {LOG}")
        raise SystemExit(1) from error
    print("ok" + (f" ({detail})" if detail else ""))


def interpreter(folder):
    return folder / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def package(dist):
    dist.mkdir(parents=True, exist_ok=True)
    for name in ENTRIES:
        skill = HERE / "skills" / name
        with tempfile.TemporaryDirectory(dir=dist) as scratch:
            archive = Path(scratch) / f"{name}.zip"
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
                for path in sorted(skill.rglob("*")):
                    if path.is_file():
                        z.write(path, path.relative_to(skill))
            archive.replace(dist / archive.name)


def voice_models(python, workspace):
    models = workspace / "models"
    models.mkdir(parents=True, exist_ok=True)
    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        target = models / name
        if target.is_file() and target.stat().st_size:
            continue
        with tempfile.TemporaryDirectory(dir=models) as scratch:
            path = Path(scratch) / name
            with urllib.request.urlopen(MODEL_RELEASE + name, timeout=180) as source, path.open("wb") as sink:
                shutil.copyfileobj(source, sink)
            path.replace(target)
    run(python, "-I", "-c",
        "from huggingface_hub import snapshot_download; import sys; "
        "snapshot_download('Systran/faster-whisper-small.en', cache_dir=sys.argv[1])",
        models / "whisper")


def review_window(npm):
    """Install the review window's Node packages (about 100 MB) unless they are already there."""
    folder = HERE.parent / "review"
    if not (folder / "node_modules").is_dir():
        run(npm, "ci", "--no-audit", "--no-fund", cwd=folder)


def sample_engines(python, npm, samples: Path) -> None:
    """Give each installed sample project this checkout's engine, keeping its own edits, and install its packages."""
    sync = HERE.parent / "tools/engine_sync.py"
    for scene in sorted(samples.glob("*/src/scene.json")):
        project = scene.parent.parent
        # The server's update_engine marks an unfinished package install with the same file.
        pending = project / "perplexity_engine_install.json"
        lines = run(python, "-I", sync, project, capture=True).splitlines()
        changed = lines[:next(i for i, line in enumerate(lines) if re.fullmatch(r"\d+ files? changed\.", line))]
        if {"package.json", "package-lock.json"} & set(changed):
            pending.write_text(json.dumps(dict(count=len(changed), backup=None)), encoding="utf-8")
        lock = (project / "package-lock.json").is_file()
        if pending.is_file() or (lock and not (project / "node_modules").is_dir()):
            run(npm, "ci" if lock else "install", "--no-audit", "--no-fund", cwd=project)
            pending.unlink(missing_ok=True)


def test_render(tools_python: Path, project: Path, out: Path) -> str:
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as staging:
        track = Path(staging) / "test-track.json"
        run("node", "scripts/export-track.mts", "--frames", "0-59", "--out", track, cwd=project)
        run(tools_python, "-I", "tools/hf_render.py", "--track", track, "--out", out,
            "--res", "1080p", "--mode", "final", cwd=project)
    info = run("ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
               "-show_entries", "stream=width,height,nb_read_frames", "-of", "json", out,
               capture=True, cwd=project)
    stream = json.loads(info)["streams"][0]
    detail = f"{stream['width']}x{stream['height']}, {stream['nb_read_frames']} frames"
    if detail != "1920x1080, 60 frames":
        raise ValueError(f"Expected 1920x1080, 60 frames. Found {detail} in {out}.")
    return detail


async def probe():
    # Imported only by the newly provisioned interpreter.
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client
    params = StdioServerParameters(command=sys.executable, args=[str(LAUNCHER)], cwd=str(HERE.parent))
    async with stdio_client(params) as (read, write), ClientSession(read, write) as session:
        await session.initialize()
        reply = json.loads((await session.call_tool("list_projects", {})).content[0].text)
        if not reply["ok"]:
            raise RuntimeError(reply["summary"])
        print("Local stdio check passed. " + reply["summary"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Build zips and preview settings using this Python.")
    parser.add_argument("--dist", type=Path, default=HERE / "dist")
    parser.add_argument("--probe", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.probe:
        asyncio.run(probe())
        return
    from sample import fetch, first_requests

    home = Path.home()
    workspace = home / "splat-projects"
    tools = interpreter(home / "splat-venv")
    tts = interpreter(home / "splat-tts-venv")
    server = interpreter(home / "splat-perplexity-venv")
    dist = args.dist.resolve()
    samples = workspace / "samples"
    project = samples / "queensboro_walk"
    requests = dist / "first-requests.txt"

    def build_dist():
        package(dist)
        first_requests.write(samples, requests)

    if args.dry_run:
        build_dist()
        print(f"Upload your entry's skill zip from {dist}.")
        print(f"Dry run uses the current interpreter. Installed command will be {server}.")
        print("Settings > MCP servers > Add server > Local (stdio)")
        print(f"Name: splat-tools\nCommand: {sys.executable}\nArguments: {LAUNCHER}")
        print(f"First requests with your paths: {requests}")
        return

    paths = {}

    def prerequisites():
        if sys.version_info[:2] != (3, 12):
            raise SystemExit("Run setup with Python 3.12 (on Windows: py -3.12 perplexity/setup.py).")
        paths.update({name: shutil.which(name) for name in ("node", "npm", "npx", "ffmpeg", "ffprobe")})
        missing = [k for k, v in paths.items() if not v]
        if missing:
            raise SystemExit("Install these programs on PATH and rerun setup: " + ", ".join(missing))
        version = run(paths["node"], "--version", capture=True)
        major, minor = map(int, version.lstrip("v").split(".")[:2])
        if (major, minor) < (22, 13) or major == 23:
            raise SystemExit("Use Node 22.13+ LTS or a newer supported LTS release.")

    def tools_and_voice():
        if not tools.is_file() or not tts.is_file():
            run(sys.executable, "-I", HERE.parent / "tools/setup.py", "--voice", cwd=HERE.parent)

    def server_environment():
        if not server.is_file():
            run(sys.executable, "-m", "venv", server.parent.parent)
        run(server, "-m", "pip", "install", "-q", "--disable-pip-version-check",
            "-r", HERE / "requirements.txt", "-r", HERE.parent / "requirements.txt")
        build_dist()

    def node_packages():
        run(paths["npm"], "ci", "--ignore-scripts", "--no-audit", "--no-fund")
        review_window(paths["npm"])

    def sample_scans():
        run(server, "-I", HERE / "sample/fetch.py", workspace)
        if not (project / "src/scene.json").is_file():
            raise ValueError(f"The finished sample is missing from {project}.")
        sample_engines(server, paths["npm"], samples)

    def connection():
        settings = {k: paths[k] for k in ("node", "npm", "npx", "ffmpeg")}
        settings.update(tools_python=str(tools), tts_python=str(tts), workspace=str(workspace), repo=str(HERE.parent))
        config = HERE / "server/local_config.json"
        with tempfile.TemporaryDirectory(dir=config.parent) as scratch:
            pending = Path(scratch) / "config.json"
            pending.write_text(json.dumps(settings, indent=2), encoding="utf-8", newline="\n")
            pending.replace(config)
        run(server, "-I", __file__, "--probe")

    LOG.write_text("", encoding="utf-8")
    print(f"Sample scans need about {fetch.NEEDED_GB:g} GB free in {workspace}.")
    step(1, "Python 3.12, Node, npm, FFmpeg", prerequisites)
    step(2, "Tools and voice environments", tools_and_voice)
    step(3, "Server environment", server_environment)
    step(4, "Node packages and review window", node_packages)
    step(5, "Voice models (Kokoro, Whisper)", lambda: voice_models(tts, workspace))
    step(6, "Sample scans and finished walk (about 1 GB download)", sample_scans)
    step(7, "Test render", lambda: test_render(tools, project, workspace / "setup-check/test_1080p.mp4"))
    step(0, "Connection check", connection)
    print("Add the server in Perplexity: Settings > MCP servers > Add server > Local (stdio)")
    print("  Name:       splat-tools")
    print(f"  Command:    {server}")
    print(f"  Arguments:  {LAUNCHER}")
    print("Then fully quit Perplexity and reopen it.")
    print(f"First requests with your paths: {requests}")
    print(f"Full log: {LOG}")


if __name__ == "__main__":
    main()

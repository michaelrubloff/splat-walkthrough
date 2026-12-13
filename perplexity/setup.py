"""Set up the local Portable Computer MCP server and the four skill archives."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
LAUNCHER = HERE / "server/run_server.py"
ENTRIES = ("walk-director", "sound-stage", "place-shifter", "splat-doctor")
MODEL_RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"


def run(*args, cwd=HERE):
    subprocess.run([str(a) for a in args], cwd=cwd, check=True)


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
    print(f"Upload your entry's skill zip from {dist}.")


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
    home = Path.home()
    workspace = home / "splat-projects"
    tools = interpreter(home / "splat-venv")
    tts = interpreter(home / "splat-tts-venv")
    server = interpreter(home / "splat-perplexity-venv")
    package(args.dist.resolve())
    if args.dry_run:
        print(f"Dry run uses the current interpreter. Installed command will be {server}.")
        command = Path(sys.executable)
    else:
        if sys.version_info[:2] != (3, 12):
            raise SystemExit("Run setup with Python 3.12 (on Windows: py -3.12 perplexity/setup.py).")
        paths = {name: shutil.which(name) for name in ("node", "npm", "npx", "ffmpeg", "ffprobe")}
        missing = [k for k, v in paths.items() if not v]
        if missing:
            raise SystemExit("Install these programs on PATH and rerun setup: " + ", ".join(missing))
        version = subprocess.check_output([paths["node"], "--version"], text=True).strip()
        major, minor = map(int, version.lstrip("v").split(".")[:2])
        if (major, minor) < (22, 13) or major == 23:
            raise SystemExit("Use Node 22.13+ LTS or a newer supported LTS release.")
        if not tools.is_file() or not tts.is_file():
            run(sys.executable, "-I", HERE.parent / "tools/setup.py", "--voice", cwd=HERE.parent)
        if not server.is_file():
            run(sys.executable, "-m", "venv", server.parent.parent)
        run(server, "-m", "pip", "install", "-r", HERE / "requirements.txt", "-r", HERE.parent / "requirements.txt")
        run(paths["npm"], "ci", "--ignore-scripts", "--no-audit", "--no-fund")
        review_window(paths["npm"])
        workspace.mkdir(parents=True, exist_ok=True)
        voice_models(tts, workspace)
        run(server, "-I", HERE / "sample/fetch.py", workspace)
        for lock in (workspace / "samples").glob("*/package-lock.json"):
            if not (lock.parent / "node_modules").is_dir():
                run(paths["npm"], "ci", "--no-audit", "--no-fund", cwd=lock.parent)
        settings = {k: paths[k] for k in ("node", "npm", "npx", "ffmpeg")}
        settings.update(tools_python=str(tools), tts_python=str(tts), workspace=str(workspace), repo=str(HERE.parent))
        config = HERE / "server/local_config.json"
        with tempfile.TemporaryDirectory(dir=config.parent) as scratch:
            pending = Path(scratch) / "config.json"
            pending.write_text(json.dumps(settings, indent=2), encoding="utf-8")
            pending.replace(config)
        command = server
    print("Settings > MCP servers > Add server > Local (stdio)")
    print(f"Name: splat-tools\nCommand: {command}\nArguments: {LAUNCHER}")
    if not args.dry_run:
        run(command, "-I", __file__, "--probe")


if __name__ == "__main__":
    main()

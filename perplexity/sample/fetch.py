"""Fetch the published sample scans and unpack the finished walkthrough."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile


RELEASE = "https://github.com/michaelrubloff/splat-walkthrough/releases/download/samples-v1/"
# Map each release filename to its SHA-256 after the captures are selected.
ASSETS = {}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(url, target, expected):
    if target.is_file() and digest(target) == expected:
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as scratch:
        incoming = Path(scratch) / "download"
        with urllib.request.urlopen(url, timeout=120) as source, incoming.open("wb") as sink:
            shutil.copyfileobj(source, sink)
        if digest(incoming) != expected:
            raise ValueError(f"SHA-256 mismatch for {target.name}")
        incoming.replace(target)


def fetch(workspace):
    if not ASSETS:
        print("samples-v1 is pending selection of two scans and a finished project. Supply your own local input.")
        return
    samples = workspace / "samples"
    for filename, sha in ASSETS.items():
        path = samples / filename
        download(RELEASE + filename, path, sha)
        project = path.with_suffix("")
        if path.suffix == ".zip" and not project.exists():
            with tempfile.TemporaryDirectory(dir=samples) as scratch, zipfile.ZipFile(path) as archive:
                folder = Path(scratch) / project.name
                for member in archive.namelist():
                    if not (folder / member).resolve().is_relative_to(folder):
                        raise ValueError("Invalid path in project archive")
                archive.extractall(folder)
                if not (folder / "src/scene.json").is_file():
                    raise ValueError("Expected src/scene.json at the root of the sample archive")
                state_file = folder / "perplexity_state.json"
                state = json.loads(state_file.read_text(encoding="utf-8"))
                for key in ("master_path", "share_path"):
                    relative = Path(state[key])
                    if relative.parent != Path("out") or not (folder / relative).is_file():
                        raise ValueError(f"Expected a bundled out/ video for {key}")
                    state[key] = str(project / relative)
                state_file.write_text(json.dumps(state), encoding="utf-8")
                sync = Path(__file__).resolve().parents[2] / "tools/engine_sync.py"
                subprocess.run([sys.executable, "-I", sync, folder], check=True)
                folder.rename(project)
        print(f"Verified {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    fetch(parser.parse_args().workspace.resolve())

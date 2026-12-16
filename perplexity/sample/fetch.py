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
ASSETS: dict[str, str] = {
    "queensboro-plaza.spz": "bd92aa2869fbb4a4fc853efed2fa314bbfa8a7c338192e6f34b39950ded8d1a0",
    "queensboro-plaza-sky.ply": "95f828c9046173aa511f98513a32470f9f919f1604c53be26a6e0be47aa7714d",
    "subway-concourse.spz": "1e2993751615aa9681f3b20fc76e8ac387b0d759862498fc6e0d00127b1cd35c",
    "chambers-street.spz": "f2c301c4af848c5f446d918a73b6d334119291153df557d4bb103b71ab1d9d08",
    "queensboro_walk.zip": "cd868f14a2bd96c2818d126bce63366e478d2abe603dd27dfb35e0c06788b0cd",
}
REBUILD: dict[str, tuple[str, str]] = {
    "queensboro_walk/public/scene.ply": (
        "queensboro-plaza.spz", "00bb6accb854dcaa7914f2095e8903c001c843d48377d98ba8519738cb5b723b"),
    "chambers-street.ply": (
        "chambers-street.spz", "e0c373587fec8d90b6d3f33f3374da8204289281088f4b2e1857bccdc422368e"),
}
NEEDED_GB = 6.0


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(url, target, expected):
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as scratch:
        incoming = Path(scratch) / "download"
        with urllib.request.urlopen(url, timeout=120) as source, incoming.open("wb") as sink:
            shutil.copyfileobj(source, sink)
        if digest(incoming) != expected:
            raise ValueError(f"SHA-256 mismatch for {target.name}")
        incoming.replace(target)


def convert(source: Path, target: Path) -> None:
    node = shutil.which("node")
    if not node:
        raise SystemExit("Install Node on PATH and run setup again.")
    cli = Path(__file__).resolve().parents[1] / "node_modules/@playcanvas/splat-transform/bin/cli.mjs"
    # splat-transform infers the format from the last suffix, so it cannot write .part directly.
    with tempfile.TemporaryDirectory(dir=target.parent) as staging:
        ply = Path(staging) / "scan.ply"
        subprocess.run([node, cli, source, ply], check=True)
        ply.replace(target)


def verified(name, path):
    print(f"Verified {name} ({path.stat().st_size / 1e6:.1f} MB)", flush=True)


def needs_update(path, expected):
    return not path.is_file() or digest(path) != expected


def rebuild(samples, name, target):
    source, expected = REBUILD[name]
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    try:
        convert(samples / source, part)
        if digest(part) != expected:
            raise ValueError(f"SHA-256 mismatch for {name}")
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    verified(name, target)


def unpack(path, targets):
    project = path.with_suffix("")
    with tempfile.TemporaryDirectory(dir=path.parent) as staging, zipfile.ZipFile(path) as archive:
        folder = Path(staging) / project.name
        for member in archive.namelist():
            if not (folder / member).resolve().is_relative_to(folder):
                raise ValueError("Invalid path in project archive")
        archive.extractall(folder)
        scene_file = folder / "src/scene.json"
        if not scene_file.is_file():
            raise ValueError("Expected src/scene.json at the root of the sample archive")
        for name in targets:
            rebuild(path.parent, name, folder / Path(name).relative_to(project.name))
        if (folder / "public/scene.ply").is_file():
            scene = json.loads(scene_file.read_bytes())
            scene["ply"] = str(project / "public/scene.ply")
            scene_file.write_text(json.dumps(scene), encoding="utf-8")
        state_file = folder / "perplexity_state.json"
        state = json.loads(state_file.read_bytes())
        for key in ("master_path", "share_path"):
            relative = Path(state[key])
            if relative.parent != Path("out") or not (folder / relative).is_file():
                raise ValueError(f"Expected a bundled out/ video for {key}")
            state[key] = str(project / relative)
        state_file.write_text(json.dumps(state), encoding="utf-8")
        repo = Path(__file__).resolve().parents[2]
        origin = folder / ".forked_from"
        if origin.is_file():
            metadata = origin.read_bytes().partition(b"\n")[2]
            origin.write_bytes(str(repo / "core").encode("utf-8") + b"\n" + metadata)
        sync = repo / "tools/engine_sync.py"
        subprocess.run([sys.executable, "-I", sync, folder], check=True)
        folder.rename(project)


def fetch(workspace: Path) -> None:
    if not ASSETS:
        print("samples-v1 is pending selection of two scans and a finished project. Supply your own local input.")
        return
    workspace.mkdir(parents=True, exist_ok=True)
    samples = workspace.resolve() / "samples"
    downloads = {name for name, sha in ASSETS.items() if needs_update(samples / name, sha)}
    projects = {Path(name).stem: [] for name in ASSETS if name.endswith(".zip")}
    standalone = []
    for name, (source, sha) in REBUILD.items():
        if source not in ASSETS:
            continue
        parent = Path(name).parts[0]
        if parent in projects:
            projects[parent].append(name)
        elif needs_update(samples / name, sha):
            standalone.append(name)
        else:
            verified(name, samples / name)

    # Preserve edits to installed projects. Only new projects need their bundled scan rebuilt.
    pending = {name: targets for name, targets in projects.items() if not (samples / name).exists()}
    if (downloads or standalone or any(pending.values())) and shutil.disk_usage(workspace).free < NEEDED_GB * 1e9:
        raise SystemExit(f"Sample scans need about {NEEDED_GB:g} GB free in {workspace}; "
                         "free some space and run setup again.")

    for filename, sha in ASSETS.items():
        path = samples / filename
        if filename in downloads:
            download(RELEASE + filename, path, sha)
        verified(filename, path)
    for project, targets in pending.items():
        unpack(samples / f"{project}.zip", targets)
    for name in standalone:
        rebuild(samples, name, samples / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    fetch(parser.parse_args().workspace.resolve())

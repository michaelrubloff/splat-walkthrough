"""Pack a finished walk for the sample release, omitting its rebuilt scan."""
import argparse
import json
from pathlib import Path, PureWindowsPath
import re
import zipfile


TEXT = {"", ".md", ".json", ".ts", ".mts", ".txt", ".html", ".srt"}
LOCAL_PATH = re.compile(rb":[\\/]+users[\\/]+", re.IGNORECASE)
README_PATH = re.compile(rb"`[a-z]:[\\/]+users[\\/]+[^`\r\n]+`", re.IGNORECASE)
SKIP_DIRS = {"node_modules", ".venv-tts", "__pycache__", ".perplexity-actions"}
SKIP_FILES = {
    "public/scene.ply", "tools/out/splats.npy", "perplexity_jobs.json", "perplexity_runlog.jsonl",
    "perplexity_passing_walk.json", "perplexity_passing_walk.zip", "perplexity_passing_walk.ply",
}


def portable_text(path, name):
    data = path.read_bytes()
    if name == ".forked_from":
        # Fetch fills the first line with the installing checkout's core directory.
        data = b"\n" + data.partition(b"\n")[2]
    elif name == "README.md":
        data = README_PATH.sub(b"`<local path>`", data)
    elif name in {"src/scene.json", "perplexity_state.json"}:
        record = json.loads(data)
        if name == "src/scene.json":
            record["ply"] = ""
        else:
            for key in ("master_path", "share_path"):
                record[key] = "out/" + PureWindowsPath(record[key]).name
            record.pop("preview_path", None)
        data = (json.dumps(record, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if LOCAL_PATH.search(data):
        raise ValueError(f"Local user path in {name}")
    return data


def pack(project: Path, archive: Path) -> list[str]:
    project = project.resolve(strict=True)
    archive = archive.absolute()
    part = archive.with_name(archive.name + ".part")
    try:
        with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as bundle:
            for folder, dirs, files in project.walk():
                # The generated composition contains a second hard link to public/scene.ply.
                if folder == project and "hyperframes" in dirs:
                    dirs.remove("hyperframes")
                dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not (folder / d).is_junction())
                for filename in sorted(files):
                    path = folder / filename
                    name = path.relative_to(project).as_posix()
                    if path in (part, archive) or path.is_symlink():
                        continue
                    if name in SKIP_FILES or path.suffix.lower() == ".log":
                        continue
                    if path.suffix.lower() in TEXT:
                        bundle.writestr(name, portable_text(path, name))
                    else:
                        bundle.write(path, name)
            names = bundle.namelist()
        part.replace(archive)
        return names
    finally:
        part.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    print(f"Packed {len(pack(args.project, args.archive))} files into {args.archive}")

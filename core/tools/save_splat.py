"""Save the film's effects, as they stand at one moment, as a new scan: a PLY, or an SPZ made from it ([save-splat]).

usage: python -I tools/save_splat.py --time <film seconds> [--look <id|file|none>] [--held | --at <s|name> [--until <s>]]
                                     [--moment name=<s>] [--place <name|index>] [--out <file.ply>] [--keep-all]
                                     [--dry-run] [--format ply|spz] [--keep-ply]
  --format    ply (default) or spz. SPZ is about a fifth of the size or less. It rounds values and cuts colors at white
  --keep-ply  with --format spz, keep the PLY too. A new film needs it to keep this film's survey
  --out, and a look file, are read from the folder you run this in.
The other options are those of scripts/save-splat.mts, which does the work. The film's own scan is never changed.
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import scanin

PROJECT = Path(__file__).resolve().parents[1]


def save(args):
    """Run the script, show what it says and return the PLY it saved, if any."""
    saved = None
    with subprocess.Popen(["node", "scripts/save-splat.mts", *args], cwd=PROJECT, stdout=subprocess.PIPE,
                          encoding="utf-8", errors="replace") as child:
        for line in child.stdout:
            print(line, end="", flush=True)
            if line.startswith("Saved   "):
                saved = Path(line[len("Saved   "):].rstrip("\r\n"))
    if child.returncode:
        sys.exit(child.returncode)
    return saved


def fingerprint(path):
    # As new_scan.ply_fingerprint: the whole file when small, or its first and last 4 MiB.
    chunk = 4 * 1024 * 1024
    size, digest = path.stat().st_size, hashlib.sha256()
    with path.open("rb") as f:
        digest.update(f.read(chunk if size > 2 * chunk else size))
        if size > 2 * chunk:
            f.seek(size - chunk)
            digest.update(f.read(chunk))
    return {"size": size, "sha256": digest.hexdigest()}


def to_spz(ply, keep):
    record_file = Path(f"{ply}.json")
    record = json.loads(record_file.read_bytes())
    spz, sky = ply.with_suffix(".spz"), ply.with_name(ply.stem + "_sky.ply")
    has_sky = bool(record.get("sky"))
    done = [ply]
    print("Converting to SPZ.", flush=True)
    made = []
    try:
        scanin.export_spz(ply, spz)
        made.append(spz)
        record["spz"] = {"file": fingerprint(spz)}
        if has_sky:
            sky_spz = sky.with_suffix(".spz")
            try:
                scanin.export_spz(sky, sky_spz)
                made.append(sky_spz)
                record["spz"]["sky"] = fingerprint(sky_spz)
                done.append(sky)
            except scanin.TooFarForSpz as exc:
                print(f"The sky stays a PLY: {exc}")
        try:
            with Path(f"{spz}.json").open("x", encoding="utf-8", newline="\n") as f:
                f.write(json.dumps(record, indent=2, ensure_ascii=False) + "\n")
        except FileExistsError:
            raise scanin.ScanError(f"{spz}.json already exists") from None
    except BaseException:
        # Half a save is no save: only the SPZ files made here go, and the PLY keeps its record.
        for path in made:
            path.unlink(missing_ok=True)
        print("The SPZ was not finished. The PLY was kept.", file=sys.stderr)
        raise
    print(f"Saved   {spz} ({spz.stat().st_size / 1e6:,.1f} MB)")
    print("SPZ rounds values and cuts colors at white. A film made from it needs a new survey: "
          "keep the PLY (--keep-ply) to use this film's.")
    if keep:
        return
    made = {ply: record.get("file"), sky: (record.get("sky") or {}).get("file")}
    if any(fingerprint(path) != made[path] for path in done):
        print("The PLY does not match its record, so it was kept.")
        return
    for path in (record_file, *done):
        path.unlink()


def from_here(args):
    """The script runs in the project, so a path given from another folder is made whole first."""
    whole = list(args)
    for i, (key, value) in enumerate(zip(args, args[1:]), 1):
        if (key == "--out" and not value.startswith("--")) or (key == "--look" and value.endswith(".json")):
            whole[i] = str(Path.cwd() / value)
    return whole


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="backslashreplace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                     allow_abbrev=False)
    parser.add_argument("--format", choices=("ply", "spz"), default="ply")
    parser.add_argument("--keep-ply", action="store_true")
    options, rest = parser.parse_known_args(argv)
    try:
        if options.format == "spz" and "--dry-run" not in rest:
            print("SPZ is written by splat-transform. The first use on a machine downloads it (about 260 MB).", flush=True)
        ply = save(from_here(rest))
        if ply and options.format == "spz":
            to_spz(ply, options.keep_ply)
    except KeyboardInterrupt:
        sys.exit("save_splat.py: stopped")
    except FileNotFoundError as exc:
        sys.exit(f"save_splat.py: {exc.filename or 'node'} was not found")
    except (scanin.ScanError, OSError, ValueError) as exc:
        sys.exit(f"save_splat.py: {exc}")


if __name__ == "__main__":
    main()

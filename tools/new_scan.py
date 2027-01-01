"""Make a new scan project from the skill's capture-free starting code, or from another project with --from:
code and small configs only (no renders, audio, voice takes or tool outputs), the scan hard-linked as
public/scene.ply, a README skeleton and STATE.md. From the starter, src/scene.json and src/generated/ are neutral
placeholders. With --from, src/scene.json and src/generated/ (afdepth.json, floor.json, floors.json, exposure.json,
survey.json) are kept from the source project when --ply is the same scan, and reset to neutral placeholders with a
warning when the scan differs. Prints the scene-specific files to rewrite.
The starting code is <skill>/core (the walker, the phone camera, the camera track, sound, voice, checks and
delivery: the same for every engine) with one engine adapter laid over it (<skill>/adapters/<engine>: how that
engine draws the frames and encodes the video).
Runs on Windows, macOS and Linux.

usage: python -I new_scan.py --name <scan> --scan <capture> [--lod <n>] [--engine remotion|hyperframes|playcanvas]
                             [--shape 16:9|9:16|1:1|4:5] [--parent <folder>] [--install | --install-local]
                             [--timeline] [--from <project folder>] [--tts-venv <folder>]
  --name      folder name and output prefix (letters, digits, - and _), e.g. kitchen -> out/kitchen_master_v1.mp4
  --scan, --ply  PLY, SPZ, SOG (bundle or meta.json), .splat, .ksplat, LCC or LCC2. Plain PLYs are hard-linked
              directly. Other binary formats are converted beside the project before linking.
  --lod       select a level of an LCC or LCC2 capture (0 is finest). A copy of the same capture made with
              --from inherits the recorded level unless --lod is given.
  --engine    the video engine that renders the project: remotion (default), hyperframes or playcanvas. A project
              has one; ENGINE.md in the new project lists its render commands
  --shape     output aspect ratio: 16:9 (widescreen, default), 9:16 (vertical), 1:1 (square), or 4:5 (portrait).
              A copy made with --from inherits its shape unless --shape is given. The project setting is SHAPE in
              src/blocking.ts and can be changed before blocking the walk.
  --parent    where the new project folder goes (default beside the scan, or beside the LCC/LCC2 capture folder)
  --install   give the project its engine afterward, shared with every other project of the same engine and version:
              the packages are installed once per machine (about 700 MB for remotion with its browser, 300 MB for
              hyperframes, 150 MB for playcanvas, whose first install also downloads a headless Chrome once per
              machine) and the project's node_modules is a small folder of links to them (tools/deps.py). The second
              project of an engine installs in about a second and costs no disk space
  --install-local  run npm ci in the project instead, so it has its own copy of the packages (for a project that
              patches its packages, or a file system without links)
  --timeline  open the interactive Review timeline after setup and print its local URL. Use for the first
              walkthrough prompt with a trusted scan or source project. Leave off for unattended jobs
  --brief     original direction for this film. Saved locally as data in walk-brief.json, before Review opens.
              With --brief, use --duration (seconds), --start and --end (standing positions), --subject
              (first gaze), --reveal (final gaze) and --shape for explicit requests. Use names for places.
              Confirm their coordinates separately after calibration and view inspection in Review.
  --from      copy the code from this project instead of the starter (e.g. a sibling film of the same capture, whose
              shared files must stay identical: [multi-film]); its blocking, script and branding come along to rewrite.
              When --ply is the same scan as the source's public/scene.ply, its room calibration (src/scene.json) and
              src/generated/ files (afdepth.json, floor.json, floors.json, exposure.json, survey.json) are kept; when
              the scan differs, neutral placeholders are written with a warning.
              For the same scan, --from links each place's scan, sky and added files and copies public/air.json if present.
              A look saved from that scan (tools/save_splat.py) keeps src/scene.json and the floor maps, and autofocus
              if no splat moved. Its sky comes along too. The effects that are already in that scan are named:
              remove them from the copy.
              The copy keeps that project's engine. (For a project's walk in another engine, make a project for that
              engine without --from and give it the walk: node scripts/export-track.mts --from <project>.)
  --tts-venv  a Python venv with kokoro-onnx, soundfile, scipy and faster-whisper, linked as .venv-tts (432 MB; one is
              enough for every project). Default: --from's .venv-tts, else the 'tts-venv:' line in
              <skill>/projects.local.md (optional, this machine only)

The scan is a hard link and never a symbolic link: the engines link or serve public/scene.ply again (HyperFrames
hard-links it into its composition folder), preflight tells a link from a copy by its link count, and a symbolic
link to another volume breaks as soon as that volume is away. The linked PLY must be on the project's volume.
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

# Isolated Python leaves the script directory off the import path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import deps
from project_files import MULTI_PLACE_AUDIO, PACKAGE_NAMES, SCENE_ROWS, SCRIPTS, is_plain_name, scene_scans, starter_entries, with_package_name
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/tools"))
import scanin

WINDOWS = sys.platform == "win32"
PLY_HASH_BYTES = 4 * 1024 * 1024  # compare size + SHA-256 of first and last 4 MiB for multi-GB scans
SAVED_LOOK_BYTES = 1024 * 1024  # the most a saved look's record may hold
SAVED_KINDS = ("dissolve", "scan", "unroll", "ripple", "night", "snow", "pattern", "grade")

GENERATED_PLACEHOLDERS = {
    "exposure.json": '{"ev":[],"wb":[]}',  # fixed exposure until tools/exposure.py runs
    "survey.json": "[]",  # tools/mkviews.py writes it
    # center autofocus (tools/afdepth.py writes it once the walk is blocked); until then focus uses the subject points
    "afdepth.json": '{"fps":30,"frames":0,"checksum":0,"depth":[]}',
    # no floor map until tools/floormap.py runs: the floor is flat at y = 0 everywhere
    "floor.json": '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}',
    # floor maps of the places after the first, by place index (a film of several places: tools/addplace.py)
    "floors.json": "[]",
}


def stop(msg):
    sys.exit(f"new_scan: {msg}")


def capture_location(capture):
    """Return the default project parent and whether the scan has selectable levels."""
    levels = scanin.detect(capture) in scanin.LEVELS
    return (capture.parent.parent if levels else capture.parent), levels


def write(path, text):
    """UTF-8 without a BOM (Python's json.load refuses one) and \\n line ends on every system."""
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def fwd(path):
    """A path as the docs and the JSON files write it: forward slashes, which every system here accepts."""
    return path.replace("\\", "/")


def _same_file(path_a, path_b):
    try:
        return os.path.samefile(path_a, path_b)
    except OSError:
        return False


def ply_fingerprint(path, chunk_bytes=PLY_HASH_BYTES):
    """Return (size, sha256_hex) over the full file when small, or the first and last chunk_bytes when large."""
    size = os.stat(path).st_size
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        if size <= 2 * chunk_bytes:
            while True:
                buf = fh.read(1024 * 1024)
                if not buf:
                    break
                digest.update(buf)
        else:
            for offset in (0, size - chunk_bytes):
                fh.seek(offset)
                remaining = chunk_bytes
                while remaining > 0:
                    buf = fh.read(min(1024 * 1024, remaining))
                    if not buf:
                        break
                    digest.update(buf)
                    remaining -= len(buf)
    return size, digest.hexdigest()


def same_ply(path_a, path_b, chunk_bytes=PLY_HASH_BYTES):
    """True when two PLY paths refer to the same scan (hard-link identity, or identical size and head/tail hash)."""
    if not (os.path.isfile(path_a) and os.path.isfile(path_b)):
        return False
    if _same_file(path_a, path_b):
        return True
    try:
        if os.stat(path_a).st_size != os.stat(path_b).st_size:
            return False
        return ply_fingerprint(path_a, chunk_bytes) == ply_fingerprint(path_b, chunk_bytes)
    except OSError:
        return False


def inherited_lod(scene, capture):
    """A different LCC capture may have entirely different levels."""
    try:
        source = json.loads(Path(scene).read_bytes())["source"]
        lod = source["lod"]
        if type(lod) is int and lod >= 0 and isinstance(source["file"], str) and _same_file(source["file"], capture):
            return lod
    except (OSError, ValueError, KeyError, TypeError):
        pass  # Old or incomplete project metadata.


def saved_record(scan):
    """The record that core/tools/save_splat.py leaves beside a look saved as a splat ([save-splat]), or None."""
    try:
        with open(f"{scan}.json", "rb") as f:
            data = f.read(SAVED_LOOK_BYTES + 1)
        data = json.loads(data) if len(data) <= SAVED_LOOK_BYTES else None
    except (OSError, ValueError, RecursionError):
        return None  # No record, or not one of ours.
    ours = (isinstance(data, dict) and data.get("format") == "splat-walkthrough-saved-splat"
            and type(data.get("version")) is int and data["version"] == 1)
    return data if ours else None


def saved_effects(data):
    """The film's own effects that a saved scan already holds, or None when its record does not say.

    A look's effects are not among them: they are not in src/blocking.ts. Only text of a known form is repeated."""
    if not isinstance(data.get("effects"), list):
        return None
    found = []
    for entry in data["effects"]:
        label, kind, state = (entry.get(k) for k in ("label", "kind", "state")) if isinstance(entry, dict) else (None,) * 3
        if not isinstance(label, str) or (kind not in SAVED_KINDS and state in ("saved", "partly")):
            return None
        if state not in ("saved", "partly") or label.startswith("Look "):
            continue
        if re.fullmatch(r"EFFECTS\[[0-9]{1,4}\]", label):
            found.append(f"{label} ({kind})")
        elif label.startswith("graphic "):
            found.append(f"a graphic's own effect ({kind})")
        else:
            return None
    return found


def saved_look(data, ply, src_ply):
    """Judge a saved look's record: (moved, sky, None) when it proves that `ply` was made from the first place of
    src_ply's film, else (None, None, why). The sky is its saved sky file, None when the effects left the film's sky
    as it is, or False when a sky was saved and is not beside the scan any more."""
    if data is None:
        return None, None, None
    try:
        def matches(entry, path):
            return isinstance(entry, dict) and (entry.get("size"), entry.get("sha256")) == ply_fingerprint(path)
        moved, place = data.get("moved"), data.get("place")
        index = place.get("index") if isinstance(place, dict) else None
        if type(moved) is not bool or type(index) is not int:
            return None, None, "its record is not complete"
        if not matches(data.get("file"), ply):
            return None, None, "the file changed after it was saved"
        if index != 0:
            return None, None, "it was saved from another place of the film, and only the first place's survey can be kept"
        if not matches(data.get("source"), src_ply):
            return None, None, "it was saved from another scan"
        sky = Path(ply).with_name(Path(ply).stem + "_sky.ply")
        entry = data.get("sky")
        if entry is None:
            sky = None
        elif not (isinstance(entry, dict) and sky.is_file() and matches(entry.get("file"), sky)):
            sky = False
        return moved, sky, None
    except OSError:
        return None, None, None


def link_scan_cache(src, dest):
    """Link just the current scene.ply entry as named by review/src/scanCache.mts."""
    cache = Path("review/out/scan-cache")
    target = Path(dest) / cache
    try:
        info = (Path(dest) / "public/scene.ply").stat()
        # Match Node's mtimeMs calculation before rounding to a decimal string.
        seconds, nanos = divmod(info.st_mtime_ns, 1_000_000_000)
        ms = str(seconds * 1000 + nanos / 1_000_000).removesuffix(".0")
        stamp = re.sub(r"[^\w-]", "_", f"{info.st_size}-{ms}")
        file = Path(src) / cache / f"scene.ply.{stamp}.swscan"
        if file.is_file() and not file.is_symlink():
            target.mkdir(parents=True, exist_ok=True)
            os.link(file, target / file.name)
    except OSError:
        pass  # Optional speed-up. The review window can always decode the PLY.


def named_scans(src_scene):
    try:
        return list(scene_scans(json.loads(Path(src_scene).read_text(encoding="utf-8-sig"))))
    except (OSError, ValueError, AttributeError, TypeError):
        return []  # the engine reports a broken scene.json


def link_scene_files(src, dest, skip_first_sky=False):
    """Hard-link the files named by the kept src/scene.json."""
    for place, key, name in named_scans(Path(dest) / "src/scene.json"):
        if skip_first_sky and not place and key == "sky":
            continue
        problem = "it is not a plain file name in public/"
        if is_plain_name(name):
            source, target = Path(src) / "public" / name, Path(dest) / "public" / name
            if os.path.lexists(target):
                continue
            try:
                os.link(os.path.realpath(source, strict=True), target)
                continue
            except OSError as exc:
                problem = exc.strerror or str(exc)
        again = (f"python -I tools/addplace.py --sky <file>{f' --place {place}' if place else ''}" if key == "sky" else
                 "python -I tools/snowbuild.py --install" if key == "added" else
                 'take the place out of "places" in src/scene.json, then python -I tools/addplace.py <name> <capture>')
        print(f"Warning: public/{name} was not linked from the source project ({problem}). Add it again: {again}")


def neutral_scene_json(ply):
    return f"""{{
  "TODO": "Stage 1 survey: scale from the place's published dimensions, level the floor, fit the room frame",
  "ply": {json.dumps(fwd(ply), ensure_ascii=False)},
  "scale": 1.0,
  "flipX": false,
  "rot": [0, 0, 0],
  "floor": 0,
  "room": {{ "C": [0, 0], "A": [1, 0], "N": [0, 1], "note": "TODO: say what C is, and where A and N point" }}
}}
"""


def _format_scene_json(cfg):
    # Keep short numeric arrays (rot, C, A, N, at, face) on one line, matching tools/addplace.py.
    text = re.sub(
        r"\[\s*((?:-?[\d.eE+-]+,\s*)*-?[\d.eE+-]+)\s*\]",
        lambda m: "[" + re.sub(r"\s+", " ", m.group(1)) + "]",
        json.dumps(cfg, indent=2, ensure_ascii=False),
    )
    return text + "\n"


def preserve_scene_json(src_scene, dest_scene, ply, source=None, attaching_sky=False, drop_added=False):
    """Keep calibration and update capture paths only when needed."""
    shutil.copy2(src_scene, dest_scene)
    try:
        with open(src_scene, encoding="utf-8-sig") as fh:
            cfg = json.load(fh)
    except (OSError, ValueError):
        return
    if not isinstance(cfg, dict):
        return
    old_ply = cfg.get("ply")
    new_ply = fwd(ply)
    same = old_ply == new_ply or (isinstance(old_ply, str) and _same_file(old_ply, ply))
    if drop_added:
        for place in [cfg, *(cfg.get("places") or [])]:
            place.pop("added", None)
    # public/ isn't copied. Advertise the environment only after addplace links it here.
    if attaching_sky:
        cfg.pop("sky", None)
        cfg.pop("skyNear", None)
    elif not drop_added and same and (source is None or source == cfg.get("source")):
        return
    cfg["ply"] = new_ply
    if source is not None:
        cfg["source"] = source
    write(dest_scene, _format_scene_json(cfg))


def carry_sky(src, dest, unchanged):
    """Give a film made from a saved look the source film's sky file, or take the sky out of its scene.json.

    Returns what to print, or None for a place without a sky. `unchanged` is False when the look recolored the sky."""
    scene = os.path.join(dest, "src", "scene.json")
    try:
        with open(scene, encoding="utf-8-sig") as fh:
            cfg = json.load(fh)
    except (OSError, ValueError):
        return None
    if not isinstance(cfg, dict) or not cfg.get("sky"):
        return None
    name, why = cfg["sky"], "its saved sky file is missing or changed"
    if unchanged:
        why = "the source film's sky file could not be linked"
        # The name comes from a file: only a plain name in public/ is followed.
        if isinstance(name, str) and name == os.path.basename(name):
            source = os.path.join(src, "public", name)
            try:
                if os.path.isfile(source):
                    os.link(source, os.path.join(dest, "public", name))
                    return f"  public/{name} -> the source film's sky, which the saved effects do not change (hard link)"
            except OSError:
                pass
    cfg.pop("sky")
    cfg.pop("skyNear", None)
    write(scene, _format_scene_json(cfg))
    return f"  WARNING: this film has no sky: {why}. To add one: python -I tools/addplace.py --sky <sky.ply>"


def retry_command(command):
    return ("& " + " ".join("'" + arg.replace("'", "''") + "'" for arg in command)
            if WINDOWS else shlex.join(command))


def attach_sky(dest, sky):
    command = [sys.executable, "-I", os.path.join(dest, "tools", "addplace.py"), "--sky", str(sky)]
    try:
        result = subprocess.run(command, cwd=dest, text=True, capture_output=True, errors="replace")
        if result.stdout:
            print(result.stdout.rstrip())
        if not result.returncode:
            return
        problem = result.stderr.strip() or f"exit {result.returncode}"
    except OSError as exc:
        problem = str(exc)
    retry = retry_command(command)
    print(f"Warning: the project is ready but the sky could not be linked ({problem}).\nRun again:\n{retry}")


def open_timeline(skill, dest):
    """A launch failure leaves a usable project. A retry should only open that project."""
    command = ["node", os.path.join(skill, "review", "review.mts"), "timeline", dest]
    try:
        result = subprocess.run(command, timeout=105)
        if result.returncode == 0:
            return
        problem = f"exit {result.returncode}"
    except (OSError, subprocess.TimeoutExpired) as exc:
        problem = str(exc)
    print(f"Warning: the project was created but the timeline could not open ({problem}).", file=sys.stderr)
    if not os.path.isdir(os.path.join(skill, "review", "node_modules")):
        setup = [sys.executable, "-I", os.path.join(skill, "tools", "setup.py"), "--review"]
        print(f"To set up Review, run {retry_command(setup)}", file=sys.stderr)
    print(f"Retry with the existing project:\n{retry_command(command)}", file=sys.stderr)


def main(argv=None):
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(line_buffering=True, errors="backslashreplace")
        except (AttributeError, ValueError):
            pass

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    # each option also answers to the spelling it had when this script was PowerShell (-Name, -Ply, ...)
    ap.add_argument("--name", "-Name", required=True)
    ap.add_argument("--ply", "--scan", "-Ply", required=True)
    ap.add_argument("--lod", type=int)
    ap.add_argument("--engine", "-Engine", choices=["remotion", "hyperframes", "playcanvas"])
    ap.add_argument("--shape", "-Shape", choices=["16:9", "9:16", "1:1", "4:5"])
    ap.add_argument("--parent", "-Parent")
    ap.add_argument("--install", "-Install", action="store_true")
    ap.add_argument("--install-local", action="store_true")
    ap.add_argument("--timeline", action="store_true")
    ap.add_argument("--brief")
    ap.add_argument("--duration", type=float)
    for role in ("start", "end", "subject", "reveal"):
        ap.add_argument("--" + role)
    ap.add_argument("--from", "-From", dest="src")
    ap.add_argument("--tts-venv", "-TtsVenv")
    a = ap.parse_args(argv)

    intent = {k: v for k, v in vars(a).items()
              if k in ("brief", "duration", "start", "end", "subject", "reveal") and v is not None}
    if intent:
        if "brief" not in intent:
            ap.error("include --brief when supplying the walk's duration or landmarks")
        for key, value in intent.items():
            if key == "duration":
                if not 0 < value <= 120:
                    ap.error("--duration must be greater than 0 and at most 120 seconds")
            elif not value.strip() or len(value) > (8192 if key == "brief" else 160):
                ap.error(f"--{key} must contain text up to {8192 if key == 'brief' else 160} characters")
        if a.shape:
            intent["shape"] = a.shape

    skill = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    name, engine, src = a.name, a.engine, a.src
    if not re.fullmatch(r"[A-Za-z0-9_-]+", name):
        stop("--name may only use letters, digits, - and _")
    starter = not src
    if starter:
        src = os.path.join(skill, "core")
    if not os.path.isfile(os.path.join(src, "src", "motion.ts")):
        stop(f"{src} has no src/motion.ts: not a starter or project folder")
    src = os.path.abspath(src)
    if starter:
        engine = engine or "remotion"
        adapter = os.path.join(skill, "adapters", engine)
        if not os.path.isfile(os.path.join(adapter, "package.json")):
            stop(f"{adapter} is not an engine adapter (no package.json)")
        sources = [src, adapter]  # the adapter is laid over the core
    else:
        has = ("hyperframes" if os.path.isfile(os.path.join(src, "scripts", "hf-build.mts"))
               else "playcanvas" if os.path.isfile(os.path.join(src, "scripts", "pc-render.mts")) else "remotion")
        if engine and engine != has:
            stop(f"{src} is a {has} project, and a copy keeps its engine. For its walk in {engine}: make a {engine} "
                 f'project without --from, then run node scripts/export-track.mts --from "{src}" in it')
        engine = has
        sources = [src]
    engine_name = {"remotion": "Remotion", "hyperframes": "HyperFrames", "playcanvas": "PlayCanvas"}[engine]
    if not os.path.isfile(a.ply):
        stop(f"{a.ply}: no such file")
    capture = Path(os.path.abspath(a.ply))
    try:
        default_parent, levels = capture_location(capture)
    except (scanin.ScanError, OSError) as e:
        stop(e)
    parent = os.path.abspath(a.parent or default_parent)
    if not os.path.isdir(parent):
        stop(f"{parent}: no such folder")
    dest = os.path.join(parent, name)
    if os.path.lexists(dest):
        stop(f"{dest} already exists; pick another --name")
    # A second film inherits its source project's shape unless the caller requests a new one.
    blocking_file = os.path.join(src, "src", "blocking.ts")
    blocking = ""
    if os.path.isfile(blocking_file):
        with open(blocking_file, encoding="utf-8") as fh:
            blocking = fh.read()
    shape_match = re.search(r"""^export const SHAPE\b[^=\n]*=\s*["']([^"']+)["']""", blocking, re.M)
    source_shape = shape_match.group(1) if shape_match else "16:9"
    shape = a.shape or source_shape
    if shape != source_shape and not shape_match:
        stop("this source predates output shapes or has no literal SHAPE in src/blocking.ts; "
             "use the current starter for a different shape")

    src_scene = os.path.join(src, "src", "scene.json")
    lod = a.lod
    if not starter and levels and lod is None:
        lod = inherited_lod(src_scene, capture)
    try:
        prepared = scanin.prepare(capture, parent, lod=lod, store=deps.default_store())
    except (scanin.ScanError, OSError) as e:
        stop(e)
    ply = str(prepared.ply)
    original = None
    capture_note = ""
    if prepared.converted:
        original = {"file": capture.as_posix(), "format": prepared.format, "lod": prepared.lod}
        level = f", level {prepared.lod}" if prepared.lod is not None else ""
        capture_note = f" from `{capture.as_posix()}` ({prepared.format}{level})"

    old = os.path.basename(src)
    src_ply = os.path.join(src, "public", "scene.ply")
    same_scan = (not starter) and same_ply(ply, src_ply)
    # A look saved from that scan has its coordinates, so the survey still fits. Its colors changed, and perhaps its shape.
    record = None if starter or same_scan else saved_record(capture)
    moved, saved_sky, why_not = (None, None, None) if prepared.converted else saved_look(record, ply, src_ply)
    same_place = same_scan or moved is not None
    sky = saved_sky or prepared.sky
    stale = () if same_scan else ("exposure.json", "survey.json") + (("afdepth.json",) if moved else ())

    # the scan must be hard-linkable from the new project: check before making anything
    HOW = ("Put the project on the scan's volume (--parent <a folder there>), or copy the scan onto the project's volume "
           "and pass that copy as --ply.")
    if os.stat(ply).st_dev != os.stat(parent).st_dev:
        stop(f"the scan and {parent} are on different volumes, and a project hard-links its scan: a hard link cannot "
             f"cross volumes. {HOW}")
    os.mkdir(dest)
    os.mkdir(os.path.join(dest, "public"))
    try:
        # so 2+ GB isn't copied and public/ stays in step with the original
        os.link(ply, os.path.join(dest, "public", "scene.ply"))
    except OSError as e:
        os.rmdir(os.path.join(dest, "public"))
        os.rmdir(dest)
        stop(f"couldn't hard-link the scan into {dest} ({e}). Both must be on one volume whose file system has hard "
             f"links (NTFS, APFS, ext4; not exFAT or FAT32). {HOW}")
    launch = "timeline: 1\n" if a.timeline else ""
    write(os.path.join(dest, ".forked_from"),
          f"{src}\n{datetime.datetime.now().isoformat(timespec='seconds')}\nengine: {engine}\n{launch}")

    # Skip another capture's inventory at copy time, including unused shape files.
    inventory = any((Path(src) / path).exists() for path in ("src/objects.json", "src/objects"))
    # Overlay the adapter on the core, retaining empty starter folders.
    for s in sources:
        for relative in starter_entries(s):
            if not same_scan and (relative == Path("src/objects.json") or relative.is_relative_to("src/objects")):
                continue
            source = Path(s) / relative
            target = Path(dest) / relative
            if source.is_dir():
                target.mkdir(exist_ok=True)
            else:
                shutil.copy2(source, target)

    npm_name = name.lower()
    if re.fullmatch(r"[a-z0-9][a-z0-9._-]*", npm_name):
        for filename in PACKAGE_NAMES:
            package = Path(dest) / filename
            if package.is_file():
                package.write_bytes(with_package_name(package.read_bytes(), filename, npm_name))

    # 2. src/generated/: keep scan- and walk-derived files when --from uses the same scan; else write placeholders
    kept_files = []
    air = Path(src) / "public/air.json"
    if same_scan and air.is_file():
        shutil.copy2(air, Path(dest) / "public/air.json")
        kept_files.append("public/air.json")
    os.mkdir(os.path.join(dest, "src", "generated"))
    for k, v in GENERATED_PLACEHOLDERS.items():
        src_gen = os.path.join(src, "src", "generated", k)
        dst_gen = os.path.join(dest, "src", "generated", k)
        if same_place and k not in stale and os.path.isfile(src_gen):
            shutil.copy2(src_gen, dst_gen)
            kept_files.append(f"src/generated/{k}")
        else:
            write(dst_gen, v)

    for d in (os.path.join("tools", "out"), "out"):
        os.makedirs(os.path.join(dest, d), exist_ok=True)
    if shape != source_shape:
        start, end = shape_match.span(1)
        write(os.path.join(dest, "src", "blocking.ts"), blocking[:start] + shape + blocking[end:])
    if intent:
        if starter:
            intent["starterHash"] = hashlib.sha256((Path(dest) / "src/blocking.ts").read_bytes()).hexdigest()
        write(os.path.join(dest, "walk-brief.json"), json.dumps(intent, indent=2, ensure_ascii=False) + "\n")

    # 3. scene frame: keep calibrated src/scene.json when --from uses the same scan; else neutral placeholder
    sky_note = None
    dst_scene = os.path.join(dest, "src", "scene.json")
    dropped = [] if starter or same_scan else [f"public/{name}" for _, key, name in named_scans(src_scene) if key == "added"]
    if same_place and os.path.isfile(src_scene):
        preserve_scene_json(src_scene, dst_scene, ply, original, attaching_sky=sky is not None, drop_added=bool(dropped))
        kept_files.insert(0, "src/scene.json")
        if moved is not None and not sky:
            sky_note = carry_sky(src, dest, saved_sky is None)
        # For saved looks, carry_sky or attach_sky owns the first sky, even when the saved sky went missing.
        link_scene_files(src, dest, skip_first_sky=not same_scan or sky is not None)
    else:
        neutral = neutral_scene_json(ply)
        if original:
            neutral = _format_scene_json(dict(json.loads(neutral), source=original))
        write(dst_scene, neutral)

    # 4. A byte-equal copy keeps calibration but may have a different scan stamp.
    if not starter and _same_file(src_ply, Path(dest) / "public/scene.ply"):
        link_scan_cache(src, dest)

    # 5. output names: the starter's tools name outputs after the project folder. A project given with --from may still
    #    have <old>_ in its tools: rename those (keeps scripts that hand files to each other consistent)
    renamed = []
    if not starter:
        for path, _, files in os.walk(os.path.join(dest, "tools")):
            for f in sorted(files):
                if os.path.splitext(f)[1].lower() not in SCRIPTS:
                    continue
                with open(os.path.join(path, f), encoding="utf-8", errors="surrogateescape", newline="") as fh:
                    t = fh.read()
                n = re.sub(rf"\b{re.escape(old)}_", lambda m: f"{name}_", t, flags=re.I)
                if n != t:
                    with open(os.path.join(path, f), "w", encoding="utf-8", errors="surrogateescape", newline="") as fh:
                        fh.write(n)
                    renamed.append(f)

    # 6. TTS venv (voice tools): a link, not a copy. Windows: a junction (a symbolic link there needs Developer Mode
    #    or an administrator); elsewhere a symbolic link
    tts = a.tts_venv
    if not tts and not starter and os.path.isdir(os.path.join(src, ".venv-tts")):
        tts = os.path.join(src, ".venv-tts")
    if not tts:
        local = os.path.join(skill, "projects.local.md")
        if os.path.isfile(local):
            with open(local, encoding="utf-8", errors="replace") as fh:
                m = re.search(r"^tts-venv:[ \t]*(.+)$", fh.read(), re.M | re.I)
            if m:
                tts = m.group(1).strip()
    link_kind = "junction" if WINDOWS else "symbolic link"
    if tts:
        venv_python = os.path.join(tts, "Scripts", "python.exe") if WINDOWS else os.path.join(tts, "bin", "python")
        if os.path.isfile(venv_python):
            tts = os.path.abspath(tts)
            link = os.path.join(dest, ".venv-tts")
            if WINDOWS:
                import _winapi
                _winapi.CreateJunction(tts, link)
            else:
                os.symlink(tts, link, target_is_directory=True)
        else:
            print(f"  (no venv at {tts}; .venv-tts not linked)")
            tts = None

    # 7. README skeleton
    skill_f, ply_f = fwd(skill), fwd(ply)
    origin = (f"Made from the splat-walkthrough skill's starter (`{fwd(src)}` with the {engine} adapter)" if starter
              else f"Forked from `{fwd(src)}`")
    review = "1080p `Walkthrough`, `--props=tools/props_noaudio.json`"
    if engine == "hyperframes":
        review = "1080p, `python -I tools/hf_render.py --out out/<name>_master_v<N>.mp4`"
    if engine == "playcanvas":
        review = "1080p, `python -I tools/pc_render.py --out out/<name>_master_v<N>.mp4`"
    brief_note = "- See `walk-brief.json` for the initial request and confirmed landmarks.\n" if intent else ""
    write(os.path.join(dest, "README.md"), f"""# {name}: handheld phone walkthrough of a Gaussian splat ({engine_name})

{origin} on {datetime.date.today().isoformat()}, with the splat-walkthrough skill (`{skill_f}`).
`TOOLS.md` lists every tool and `ENGINE.md` the render commands; this README records what is specific to this scan.

## The brief
{brief_note}- Who the film is for, and its one promise (the skill's story.md):
- Output shape (`src/blocking.ts` `SHAPE`): {shape}
- Length limit, branding, voice:

## The capture
- File: `{ply_f}` (hard-linked as `public/scene.ply`){capture_note}
- Splats, SH degree, size:
- Scale and its source (published dimensions):
- Up axis, leveling:
- Room frame (`src/scene.json`):
- Quality limits (near limit per surface, what smears, garbled text, glossy surfaces):

## Scene notes (written right after the survey; later stages read this instead of surveying again)
- Sharp, and from how near (room frame u, v):
- Coarse, smeared or garbled, and where:
- Obstacles and their positions (room frame u, v; heights):
- Directions that keep the sky and the far background out of frame:
- Scale source:
- People frozen in the capture (where each stands; may they appear?):

## The walk (v1)

## Sound bed and voiceover

## Branding (sources for the logo, colors and fonts)

## Delivery and QA
- Review renders: {review}, share copy via `tools/share.py`.
- Before sending: `python -I <skill>/tools/vidqa.py <file> ...`

## Lessons from this scan (at the retro, copy each where the skill's `stages/6-retro.md` step 1 says: `lessons/my-lessons.md` on your own copy)
""")
    # 8. the session notes: rewritten at every review gate, so the next stage can start in a fresh session
    write(os.path.join(dest, "STATE.md"), f"""# {name}: where this project stands
Updated: {datetime.date.today().isoformat()}, after: the project was made (Stage 0)

- Approved by the user: nothing yet
- Pending (sent, waiting for notes): nothing
- Next step, exactly: run preflight, then survey the capture (Stage 1)
- Standing decisions (shape {shape}; people may appear? approved script and voice takes, never regenerated; branding): none yet
- Key files: `README.md` (the brief, the capture, Scene notes), `src/scene.json`, `src/blocking.ts`
- Latest files (version, path, which checks passed): none
- Open questions for the user: who the film is for, output shape (if not yet set), and where the scale comes from
""")

    if sky:
        attach_sky(dest, sky)

    if a.install or a.install_local:
        again = f"python -I {fwd(os.path.join(skill, 'tools', 'deps.py'))} install \"{dest}\""
        try:
            deps.install(dest, local=a.install_local)
        except (deps.DepsError, OSError) as e:
            stop(f"{e}\nThe project is made; to install its engine run: {again}{' --local' if a.install_local else ''}")

    print(f"made {dest} from {src} ({engine_name})")
    print(f"  public/scene.ply -> {ply} (hard link)")
    if not starter:
        if same_scan:
            if inventory:
                kept_files.extend(["src/objects.json", "src/objects/"])
            if kept_files:
                print(f"  same scan as '{old}': kept {', '.join(kept_files)}")
        elif same_place:
            print(f"  a look saved from the scan of '{old}': kept {', '.join(kept_files)}. Its coordinates are the same.")
            print(f"  Starting fresh, because its colors {'and shape ' if moved else ''}changed: {', '.join(stale)}")
        else:
            reset = " Omitted src/objects.json and src/objects/." if inventory else ""
            reason = (f"'{old}' has no public/scene.ply" if not os.path.isfile(src_ply)
                      else f"--ply differs from '{old}'s public/scene.ply" + (f" ({why_not})" if why_not else ""))
            print(f"  WARNING: {reason}; wrote neutral placeholders for src/scene.json and src/generated/ "
                  f"({', '.join(GENERATED_PLACEHOLDERS)}).{reset} Re-survey this scan (Stage 1) and regenerate autofocus, "
                  f"floor and exposure before rendering.")
        if dropped:
            print(f"  WARNING: the scan changed. Left out {', '.join(dropped)} and their added entries in src/scene.json. "
                  "For built snow, run python -I tools/snowbuild.py --install again.")
        if sky_note:
            print(sky_note)
        if record is not None:
            effects = saved_effects(record)
            if effects is None:
                print("  WARNING: this scan was saved with effects in it, and src/blocking.ts was copied with the film's own "
                      "EFFECTS. Remove those that are already in the scan, or they are applied twice.")
            elif effects:
                print(f"  WARNING: this scan already holds {', '.join(effects)} of the film it was saved from. Remove them from "
                      "this copy (EFFECTS in src/blocking.ts, or the graphic's own fx), or they are applied twice.")
    if renamed:
        print(f"  output names {old}_ -> {name}_ in: {', '.join(renamed)}")
    if tts:
        print(f"  .venv-tts -> {tts} ({link_kind}; recreate it if that venv is ever deleted)")
    else:
        print("  no .venv-tts: Stage 3 needs one (python -m venv .venv-tts, then pip install kokoro-onnx soundfile scipy "
              "faster-whisper)")
    if not (a.install or a.install_local):
        print(f"  node_modules not installed: run python -I {fwd(os.path.join(skill, 'tools', 'deps.py'))} install "
              f'"{dest}"')
    print()
    print("Scene-specific files to write (the starter's are placeholders):" if starter
          else f"Scene-specific files to rewrite (they still describe '{old}'):")
    for paths, suffix, description in SCENE_ROWS:
        label = ", ".join(paths) + suffix
        gap = " " * (27 - len(label)) if len(label) <= 26 else "   "
        print(f"  {label}{gap}{description}")
    print(f"""  a film of several places: python -I tools/addplace.py <name> <capture.ply> for each further capture, then the
                             portals in src/scene.json and their clocks in src/blocking.ts (SKILL.md, 'Films of more than one place')
                             and its sound in {MULTI_PLACE_AUDIO} (one per place) instead of tools/audio.py""")
    if not starter:
        left = []
        for sub in ("src", "tools", "scripts"):
            for path, _, files in os.walk(os.path.join(dest, sub)):
                for f in sorted(files):
                    if os.path.splitext(f)[1].lower() in {".ts", ".tsx", ".mts"} | SCRIPTS:
                        with open(os.path.join(path, f), encoding="utf-8", errors="replace") as fh:
                            hits = sum(old.lower() in line.lower() for line in fh)
                        if hits:
                            left.append(f"{f} ({hits})")
        if left:
            print(f"Files that still mention '{old}': {', '.join(left)}")
    free = shutil.disk_usage(dest).free / 2**30
    if free < 10:
        print(f"\nOnly {free:.1f} GiB free on this drive: a film needs several GB (renders, lossless frames, 4K+ masters).")
    print()
    # the interpreter that ran this script: the tools' venv when it was run as the skill says (projects.local.md, venv:)
    py = fwd(sys.executable) if sys.executable else "python"
    py = f'"{py}"' if " " in py else py
    if a.timeline:
        open_timeline(skill, dest)
    print(f'Next: {py} -I {fwd(os.path.join(skill, "tools", "preflight.py"))} "{dest}"')


if __name__ == "__main__":
    main()

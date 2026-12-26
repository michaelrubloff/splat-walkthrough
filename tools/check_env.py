"""Check that this machine can run the skill's tools: the Python packages every tool imports, the ffmpeg features
the scripts use, Node and npm, the review window, and the free disk space. tools/setup.py runs it at the end of setup;
run it again whenever something changed.

usage: <venv python> -I <skill>/tools/check_env.py [project folder] [--space-at <folder>] [--min-free-gb <n>] [--json]
       <voice venv python> -I <skill>/tools/check_env.py --voice [project folder]   the voice and subtitle tools
  --space-at     the folder whose drive holds the projects (default: the project folder if given, else your home
                 folder). A project is made beside its scan, so give the scan's folder.
  --min-free-gb  less free space than this is a FAIL, less than 2.5 times this a WARN (default 10)
  --json         print the results as JSON (tools/setup.py reads it) instead of lines of text

Reads every tool's import statements (the skill's own tools, and the project's tools/ if a folder is given, else the
skill's core/tools) and runs each third-party import. It does not run the tools. A tool belongs to the voice set if
it imports soundfile, kokoro_onnx or faster_whisper (requirements-voice.txt); every other tool needs
requirements.txt. ffmpeg is the one the delivery scripts will use (core/tools/ff.py: the `ffmpeg:` line in
projects.local.md, then Homebrew's ffmpeg-full on a Mac, then the PATH); the survey and QA tools use the ffmpeg on
the PATH, which is checked too when it is another one. Exit code 1 if anything FAILs.
"""
import argparse
import ast
import contextlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
VOICE_MODULES = {"soundfile", "kokoro_onnx", "faster_whisper"}
PIP_NAME = {"PIL": "Pillow", "kokoro_onnx": "kokoro-onnx", "faster_whisper": "faster-whisper"}
MAC, WINDOWS = sys.platform == "darwin", sys.platform == "win32"

# what the scripts need from ffmpeg: (kind, name, what needs it, essential)
FFMPEG_NEEDS = [
    ("encoders", "libx264", "every H.264 master, share copy and YouTube file", True),
    ("encoders", "prores_ks", "the branding layer and lossless intermediates (ProRes)", True),
    ("filters", "loudnorm", "the sound mix (EBU R128 loudness)", True),
    ("bsfs", "h264_metadata", "the BT.709 color tag in every H.264 file", True),
    ("filters", "subtitles", "burned-in subtitles (libass)", False),
    ("filters", "ass", "burned-in subtitles (libass)", False),
]

results = []


def add(status, what, detail="", fix=""):
    results.append({"status": status, "what": what, "detail": detail, "fix": fix})


def imports_of(path):
    """(statement source, top-level module) for every import in the file, wherever it sits."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    out = []
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            out += [(ast.unparse(ast.Import(names=[a])), a.name.split(".")[0]) for a in n.names]
        elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
            out.append((ast.unparse(n), n.module.split(".")[0]))
    return out


def check_python(voice):
    v = sys.version_info
    if v < (3, 10):
        add("FAIL", f"Python {v.major}.{v.minor}", "3.10 or newer is needed", "make the environment with Python 3.12")
    elif voice and not ((3, 11) <= v[:2] <= (3, 13)):
        add("FAIL", f"Python {v.major}.{v.minor} for the voice tools", "kokoro-onnx installs on 3.11 to 3.13 only",
            "make the voice environment with Python 3.12")
    elif v[:2] != (3, 12):
        add("WARN", f"Python {v.major}.{v.minor}", "the tools were tested on 3.12 only",
            "make the environment with Python 3.12 if anything misbehaves")
    else:
        add("PASS", f"Python {v.major}.{v.minor}.{v.micro}", sys.executable)


def check_packages(voice, project):
    core = {p.stem for p in (SKILL / "core/tools").glob("*.py")}
    folders = [SKILL / "tools", Path(project) / "tools" if project else SKILL / "core" / "tools"]
    files = sorted(f for d in folders if d.is_dir() for f in d.glob("*.py"))
    std = set(sys.stdlib_module_names)
    checked, missing = 0, {}
    for f in files:
        imps = imports_of(f)
        local = {p.stem for p in f.parent.glob("*.py")}
        local.update(p.parent.name for p in f.parent.glob("*/__init__.py"))  # a package beside the tool, like paritylib
        if f.parent == SKILL / "tools":
            local.update(core)  # new_scan imports the skill's scanin, even when checking an older project.
        if any(top in VOICE_MODULES for _, top in imps) != voice:
            continue
        checked += 1
        for stmt, top in imps:
            if top in std or top in local:  # a sibling tool: importing it would run it
                continue
            try:
                exec(stmt, {})
            except Exception as e:  # ImportError, or a package that fails while loading
                missing.setdefault(PIP_NAME.get(top, top), []).append(f"{f.name}: {stmt}  ({type(e).__name__}: {e})")
    req = "requirements-voice.txt" if voice else "requirements.txt"
    for pkg, lines in sorted(missing.items()):
        add("FAIL", f"Python package {pkg} is missing or broken", f"needed by {len(lines)} import(s), e.g. {lines[0]}",
            f"{sys.executable} -m pip install -r {SKILL / req}")
    if not missing:
        add("PASS", f"{checked} {'voice' if voice else 'survey, QA and delivery'} tools: every package they import loads")


def ffmpeg_lists(exe):
    """{'encoders': {...}, 'filters': {...}, 'bsfs': {...}}: the names this ffmpeg lists."""
    out = {}
    for kind in ("encoders", "filters", "bsfs"):
        r = subprocess.run([exe, "-hide_banner", "-" + kind], capture_output=True, text=True, errors="replace")
        names = set()
        for line in r.stdout.splitlines():
            parts = line.split()
            if kind == "bsfs":
                if len(parts) == 1:
                    names.add(parts[0])
            elif len(parts) >= 2 and not line.startswith(" ="):
                names.add(parts[1])
        out[kind] = names
    return out


def subtitle_fix():
    if MAC:
        return ("brew install ffmpeg-full (Homebrew's plain ffmpeg has no libass; the scripts find ffmpeg-full "
                "by themselves). A film without subtitles does not need it")
    if WINDOWS:
        return ("winget install --id Gyan.FFmpeg -e (its full build has libass), or name an ffmpeg that has it with "
                "an 'ffmpeg:' line in projects.local.md. A film without subtitles does not need it")
    return ("install an ffmpeg built with libass (most distributions' ffmpeg is), or name one with an 'ffmpeg:' "
            "line in projects.local.md. A film without subtitles does not need it")


def check_ffmpeg():
    spec = importlib.util.spec_from_file_location("ff", SKILL / "core" / "tools" / "ff.py")
    ff = importlib.util.module_from_spec(spec)
    path = os.environ.get("PATH", "")
    with contextlib.redirect_stderr(io.StringIO()):  # its note about a stale line is reported below instead
        spec.loader.exec_module(ff)  # the same lookup the project's scripts make
    os.environ["PATH"] = path  # loading it puts its pick first on the PATH; the PATH's own ffmpeg is checked below
    exe, probe, how, note = ff.find_ffmpeg([SKILL / "projects.local.md"])
    if note:
        add("WARN", "the ffmpeg named in projects.local.md", note, "correct or delete its 'ffmpeg:' line")
    install = ("brew install ffmpeg" if MAC else "winget install --id Gyan.FFmpeg -e" if WINDOWS
               else "install ffmpeg with your package manager")
    if how == "not found":
        add("FAIL", "ffmpeg is not installed", "it encodes, mixes and reads every video", install)
        return
    try:
        ver = subprocess.run([exe, "-version"], capture_output=True, text=True, errors="replace").stdout
        lists = ffmpeg_lists(exe)
    except OSError as e:
        add("FAIL", f"ffmpeg ({exe}) does not start", str(e), install)
        return
    words = ver.split()
    add("PASS", f"ffmpeg {words[2] if len(words) > 2 else '?'} ({'from the ' if how == 'PATH' else ''}{how})", exe)
    sub_missing, ok = [], []
    for kind, name, why, essential in FFMPEG_NEEDS:
        if name in lists[kind]:
            ok.append(name)
        elif essential:
            add("FAIL", f"ffmpeg has no {name}", f"needed for {why}", f"install a full build of ffmpeg ({install})")
        else:
            sub_missing.append(name)
    if ok:
        add("PASS", f"ffmpeg has {', '.join(ok)}")
    if sub_missing:  # a WARN: a film without words never burns in subtitles
        add("WARN", f"ffmpeg cannot burn in subtitles (no {' or '.join(sub_missing)} filter: built without libass)",
            "a film with a voiceover gets burned-in subtitles", subtitle_fix())
    if os.path.isfile(probe):
        add("PASS", "ffprobe", probe)
    else:
        add("FAIL", "ffprobe is not installed", "it reads video and audio files", install)
    on_path = shutil.which("ffmpeg")
    if how != "PATH":
        if not on_path:
            add("FAIL", "no ffmpeg on the PATH", "the survey and QA tools call 'ffmpeg' by name", install)
        elif "libx264" not in ffmpeg_lists(on_path)["encoders"]:
            add("WARN", f"the ffmpeg on the PATH ({on_path}) has no libx264",
                "the survey and QA tools use it only to read video", "")


def check_node():
    exe = shutil.which("node")
    if not exe:
        add("FAIL", "Node is not installed", "the project scripts and every engine need it",
            "brew install node" if MAC else "winget install --id OpenJS.NodeJS.LTS -e" if WINDOWS else "install Node 24")
        return
    ver = subprocess.run([exe, "--version"], capture_output=True, text=True).stdout.strip()
    try:
        major, minor = (int(x) for x in ver.lstrip("v").split(".")[:2])
    except ValueError:
        major, minor = 0, 0
    if (major == 22 and minor >= 18) or major >= 24:
        add("PASS", f"Node {ver}", exe)
    else:
        add("FAIL", f"Node {ver}", "the engines need 22.18 or newer in the 22 line, or 24 or newer (not 23)",
            "brew upgrade node" if MAC else "winget install --id OpenJS.NodeJS.LTS -e" if WINDOWS else "install Node 24")
    if not shutil.which("npm"):
        add("FAIL", "npm is not on the PATH", "it installs each project's engine", "reinstall Node, which brings npm")


def check_review():
    review_dir = SKILL / "review"
    if (review_dir / "node_modules").is_dir():
        add("PASS", "The review window is installed", str(review_dir))
    else:
        add("WARN", "The review window is not installed",
            "optional; lets you play the walk and pin notes in a browser",
            f"run setup.py --review, or run npm ci in {review_dir}")


def check_disk(where, min_gib):
    where = Path(where).expanduser()
    while not where.exists() and where.parent != where:
        where = where.parent
    free = shutil.disk_usage(where).free / 2**30
    what = f"{free:.1f} GiB free on the drive that holds {where}"
    why = ("a film needs several GB: its engine (150 MB to 700 MB, once per machine), renders, lossless frames and "
           "4K+ masters (several GB per film)")
    fix = ("free some space, or keep the scan (and so its projects) on a drive with more room: a project is made "
           "beside its scan and must share its drive")
    if free < min_gib:
        add("FAIL", what, f"less than {min_gib:g} GiB; {why}", fix)
    elif free < 2.5 * min_gib:
        add("WARN", what, f"enough to start, tight for 4K+ masters; {why}", fix)
    else:
        add("PASS", what)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", nargs="?")
    ap.add_argument("--voice", action="store_true")
    ap.add_argument("--space-at")
    ap.add_argument("--min-free-gb", type=float, default=10.0)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    check_python(a.voice)
    check_packages(a.voice, a.project)
    if not a.voice:  # the voice environment shares the machine's programs: checked once, with the main one
        check_ffmpeg()
        check_node()
        check_review()
        check_disk(a.space_at or a.project or Path.home(), a.min_free_gb)
    bad = any(r["status"] == "FAIL" for r in results)
    if a.json:
        print(json.dumps({"python": sys.executable, "results": results}, indent=1))
    else:
        for r in results:
            print(f"{r['status']:<4}  {r['what']}")
            if r["status"] != "PASS" and r["detail"]:
                print(f"        {r['detail']}")
            if r["fix"]:
                print(f"        fix: {r['fix']}")
        print("\nFAIL: something above must be fixed first" if bad else
              "\nReady, apart from any WARN above" if any(r["status"] == "WARN" for r in results) else "\nReady")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()

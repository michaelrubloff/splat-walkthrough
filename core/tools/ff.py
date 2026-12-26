"""Shared by the scripts that run other programs: share.py, mixvo.py, mixbed.py and the engines' render scripts.

ffmpeg and ffprobe calls, frame counts, loudness, the BT.709 tag, the subtitle burn-in filter, a node package's own
command line, and the scripts' options. Nothing goes through a shell: every command is a list of arguments, so the
same script runs on Windows, macOS and Linux and no path needs quoting.

The scripts work in the project folder whatever folder they are called from (start()), so the paths given to them
are relative to the project, as the tools' usage lines show.

Which ffmpeg: find_ffmpeg() below. A configured one first (the SPLAT_FFMPEG environment variable, else an
`ffmpeg:` line in the skill's projects.local.md), then on macOS Homebrew's ffmpeg-full when it is installed (it is
built with libass, which burned-in subtitles need; Homebrew's plain ffmpeg is not, and ffmpeg-full is not put on the
PATH), then the ffmpeg on the PATH. ffprobe comes from the same folder when it has one. The chosen folder is also put
first on this process's PATH, so programs these scripts start (the engines' render scripts) use the same ffmpeg.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAME = os.path.basename(ROOT)  # the project folder names the outputs

# [tags] ffmpeg ignores -color_primaries and the rest for libx264 here: write BT.709 into the H.264 stream itself
BSF = "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0"
NULL = os.devnull  # where a first pass's video goes


def _local_md_files():
    """The skill's projects.local.md files that may hold an `ffmpeg:` line: the skill this project was made from
    (.forked_from's first line is <skill>/core for a project made from the starter), then the usual install place."""
    out = []
    try:
        with open(os.path.join(ROOT, ".forked_from"), encoding="utf-8") as f:
            src = f.readline().strip()
        if os.path.basename(src.rstrip("/\\")) == "core":
            out.append(os.path.join(os.path.dirname(src.rstrip("/\\")), "projects.local.md"))
    except OSError:
        pass
    out.append(os.path.join(os.path.expanduser("~"), ".claude", "skills", "splat-walkthrough", "projects.local.md"))
    return out


def configured_ffmpeg(local_md_files=None):
    """The configured ffmpeg, as written: SPLAT_FFMPEG, else the first `ffmpeg:` line found. None if neither."""
    if os.environ.get("SPLAT_FFMPEG"):
        return os.environ["SPLAT_FFMPEG"].strip()
    for md in local_md_files if local_md_files is not None else _local_md_files():
        try:
            with open(md, encoding="utf-8", errors="replace") as f:
                for line in f:
                    if line.lower().startswith("ffmpeg:") and line[7:].strip():
                        return line[7:].strip()
        except OSError:
            pass
    return None


def find_ffmpeg(local_md_files=None):
    """(ffmpeg, ffprobe, where it came from, a note or None). Each is a full path, or the bare name when nothing was
    found (a call then fails with 'not found'). A configured path that does not exist is skipped with a note."""
    note = None
    picks = []
    exe_ext = ".exe" if sys.platform == "win32" else ""
    conf = configured_ffmpeg(local_md_files)
    if conf:
        c = os.path.expanduser(conf)
        if os.path.isdir(c):  # a folder that holds ffmpeg
            c = os.path.join(c, "ffmpeg" + exe_ext)
        if os.path.isfile(c):
            picks.append((c, "configured"))
        else:
            note = f"the configured ffmpeg ({conf}) does not exist; using the next one found"
    if sys.platform == "darwin":  # `brew --prefix ffmpeg-full`, without starting brew: <prefix>/opt/ffmpeg-full
        for pre in (os.environ.get("HOMEBREW_PREFIX"), "/opt/homebrew", "/usr/local"):
            c = os.path.join(pre, "opt", "ffmpeg-full", "bin", "ffmpeg") if pre else ""
            if c and os.path.isfile(c):
                picks.append((c, "Homebrew ffmpeg-full"))
                break
    on_path = shutil.which("ffmpeg")
    if on_path:
        picks.append((on_path, "PATH"))
    if not picks:
        return "ffmpeg", shutil.which("ffprobe") or "ffprobe", "not found", note
    exe, how = picks[0]
    probe_exe = os.path.join(os.path.dirname(exe), "ffprobe" + exe_ext)
    if not os.path.isfile(probe_exe):
        probe_exe = shutil.which("ffprobe") or "ffprobe"
    return os.path.abspath(exe), probe_exe, how, note


FFMPEG, FFPROBE, FFMPEG_FROM, _note = find_ffmpeg()
if _note:
    print(f"ff.py: {_note}", file=sys.stderr)
if FFMPEG_FROM not in ("PATH", "not found"):  # programs started from here find the same ffmpeg
    os.environ["PATH"] = os.path.dirname(FFMPEG) + os.pathsep + os.environ.get("PATH", "")


def start():
    """Work in the project folder, and print each line as it is made (a render can take an hour)."""
    os.chdir(ROOT)
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(line_buffering=True, errors="backslashreplace")
        except (AttributeError, ValueError):
            pass


def parser(doc):
    return argparse.ArgumentParser(description=doc, formatter_class=argparse.RawDescriptionHelpFormatter)


def option(ap, name, *, alias=None, **kw):
    """An option, --like-this. The spelling these scripts had as PowerShell (-LikeThis) is accepted too."""
    ap.add_argument(name, alias or "-" + "".join(w.capitalize() for w in name.lstrip("-").split("-")), **kw)


def fail(msg):
    sys.exit(f"{os.path.basename(sys.argv[0])}: {msg}")


def run(args, what=None, prio=False, **kw):
    """Run a program in the project folder; stop if it is missing or fails.
    prio=True: a render; on Windows keep its processes out of background scheduling (tools/prio.py, [win-prio])."""
    args = [str(a) for a in args]
    args[0] = {"ffmpeg": FFMPEG, "ffprobe": FFPROBE}.get(args[0], args[0])
    try:
        if prio:
            import prio as _prio
            r = _prio.run(args, cwd=ROOT, **kw)
        else:
            r = subprocess.run(args, cwd=ROOT, **kw)
    except FileNotFoundError:
        fail(f"{args[0]} was not found: install it and make sure it is on the PATH")
    if r.returncode != 0:
        if isinstance(getattr(r, "stderr", None), str) and r.stderr.strip():  # captured: show why it failed
            print(r.stderr.strip(), file=sys.stderr)
        fail(f"{what or args[0]} failed (exit {r.returncode})")
    return r


def ffmpeg(*args):
    run(["ffmpeg", "-y", "-loglevel", "error", *args], "ffmpeg")


def probe(*args):
    """ffprobe's answer as text."""
    return run(["ffprobe", "-v", "error", *args], "ffprobe", capture_output=True, text=True).stdout.strip()


def frames(path, stream="v:0"):
    """A video's frames, counted by decoding it."""
    return int(probe("-count_frames", "-select_streams", stream, "-show_entries", "stream=nb_read_frames",
                     "-of", "csv=p=0", path).rstrip(","))


def fps(path):
    num, _, den = probe("-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0",
                        path).rstrip(",").partition("/")
    return float(num) / float(den or 1)


def duration(path):
    return float(probe("-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path))


def video_size(path):
    """(width, height) of the first video stream."""
    out = probe("-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", path)
    w, _, h = out.splitlines()[0].partition("x")
    return int(w), int(h)


def scale_for_short(vw, vh, short, even=False):
    """(width, height) scaled so the shorter side equals `short`, preserving aspect ratio."""
    if vw <= 0 or vh <= 0:
        fail(f"invalid video dimensions {vw}x{vh}")
    if vw >= vh:
        h = int(short)
        w = round(short * vw / vh)
    else:
        w = int(short)
        h = round(short * vh / vw)
    if even:
        w = max(2, round(w / 2) * 2)
        h = max(2, round(h / 2) * 2)
    return max(1, w), max(1, h)


# Canonical sizes per output shape (mirrors src/shape.ts SHAPES; every dimension is even for H.264 yuv420p).
SHAPES = {
    "16:9": {"aspect": (16, 9), "meter": (320, 180), "preview": (640, 360), "1080p": (1920, 1080),
             "4K": (3840, 2160), "6K": (6144, 3456), "8K": (7680, 4320)},
    "9:16": {"aspect": (9, 16), "meter": (180, 320), "preview": (360, 640), "1080p": (1080, 1920),
             "4K": (2160, 3840), "6K": (3456, 6144), "8K": (4320, 7680)},
    "1:1":  {"aspect": (1, 1),  "meter": (180, 180), "preview": (360, 360), "1080p": (1080, 1080),
             "4K": (2160, 2160), "6K": (3456, 3456), "8K": (4320, 4320)},
    "4:5":  {"aspect": (4, 5),  "meter": (192, 240), "preview": (360, 450), "1080p": (1080, 1350),
             "4K": (2160, 2700), "6K": (3456, 4320), "8K": (4320, 5400)},
}


def _even(n):
    return max(2, round(n / 2) * 2)


def resolve_size(shape="16:9", res=None, width=None, height=None):
    """Resolve output (width, height) from a track/project shape plus optional --res / --width / --height."""
    shape = shape or "16:9"
    if shape not in SHAPES:
        fail(f"unknown shape {shape!r} (expected one of {', '.join(SHAPES)})")
    spec = SHAPES[shape]
    aw, ah = spec["aspect"]
    if res:
        key = res.lower() if res.lower() in ("meter", "preview", "1080p") else res.upper()
        if key not in spec:
            fail(f"unknown --res {res!r} (expected meter, preview, 1080p, 4K, 6K, or 8K)")
        if width is not None or height is not None:
            fail("pass either --res or --width/--height, not both")
        return spec[key]
    if width is not None and height is not None:
        return int(width), int(height)
    if width is not None:
        return int(width), _even(width * ah / aw)
    if height is not None:
        return _even(height * aw / ah), int(height)
    return spec["1080p"]


def loudness(path, af):
    """What a loudnorm filter measured (EBU R128), as ffmpeg printed it: a dict of strings, passed on unchanged to
    the second pass."""
    try:
        r = subprocess.run([FFMPEG, "-hide_banner", "-i", path, "-af", af, "-f", "null", "-"], cwd=ROOT,
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
    except FileNotFoundError:
        fail("ffmpeg was not found: install it and make sure it is on the PATH")
    a = r.stderr.rfind("{")
    b = r.stderr.find("}", a)
    if r.returncode != 0 or a < 0 or b < 0:
        print("\n".join(r.stderr.strip().splitlines()[-4:]), file=sys.stderr)
        fail(f"ffmpeg could not measure the loudness of {path}")
    return json.loads(r.stderr[a:b + 1])


def num(x):
    """A number as a filter argument: no more digits than a double holds exactly (-7.55, not -7.550000000000001)."""
    return format(float(x), ".15g")


def subs_filter(ass="tts/subs.ass"):
    """The filter that burns the subtitles in. On Windows libass is pointed at the system's fonts folder; on macOS
    and Linux it finds system fonts by itself (CoreText, fontconfig). tools/subs.py picks the font."""
    f = f"subtitles='{ass}'"
    if sys.platform == "win32":
        fonts = "C:/Windows/Fonts"
        if not os.path.isdir(fonts):  # Windows installed somewhere else
            fonts = os.path.join(os.environ.get("WINDIR", fonts), "Fonts").replace("\\", "/")
        f += ":fontsdir='" + fonts.replace(":", r"\:") + "'"
    return f


def node_cli(package, name=None):
    """The command that runs a node package's own command line from this project's node_modules, as `npx <name>`
    does, but without a shell in between (on Windows npx is a .cmd file, which only a shell can run)."""
    name = name or package
    pkg = os.path.join(ROOT, "node_modules", *package.split("/"))
    try:
        with open(os.path.join(pkg, "package.json"), encoding="utf-8") as f:
            b = json.load(f).get("bin")
    except (OSError, ValueError):
        fail(f"node_modules/{package} is missing: run npm ci in {ROOT}")
    script = b if isinstance(b, str) else (b or {}).get(name)
    if not script:
        fail(f"node_modules/{package} has no command called {name}")
    return ["node", os.path.normpath(os.path.join(pkg, script))]


def node_env(**extra):
    """The environment for node_cli: this project's node_modules/.bin first on the PATH, as npx has it."""
    env = dict(os.environ, **extra)
    env["PATH"] = os.path.join(ROOT, "node_modules", ".bin") + os.pathsep + env.get("PATH", "")
    return env


def mib(path):
    return os.path.getsize(path) / 2**20


def which(program):
    """A program's full path (on Windows npm is a .cmd file: a bare name would not start it)."""
    return shutil.which(program) or fail(f"{program} was not found on the PATH")

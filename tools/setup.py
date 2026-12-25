"""One-command setup for the splat-walkthrough skill. Run it with Python 3.12 (the version the tools were tested on):

  macOS:    python3.12 ~/.claude/skills/splat-walkthrough/tools/setup.py
  Windows:  py -3.12 "$HOME/.claude/skills/splat-walkthrough/tools/setup.py"

It needs nothing beyond Python's standard library and asks no questions. It
  1. makes the tools' virtual environment (default ~/splat-venv) with the Python that runs it, and installs
     requirements.txt into it (about 270 MB);
  2. with --voice, does the same for the voice tools (default ~/splat-tts-venv, requirements-voice.txt);
  3. writes where they are into the skill's projects.local.md (`venv:`, `tts-venv:`), and `ffmpeg:` when the ffmpeg
     the scripts should use is not the one on the PATH (--ffmpeg, or Homebrew's ffmpeg-full on a Mac);
  4. with --review, installs the review window's Node packages (npm ci in <skill>/review, about 100 MB);
  5. runs tools/check_env.py in each environment (packages, ffmpeg features, Node, npm, the review window, free disk
     space);
  6. with --scan, makes a throwaway project beside that scan with the default engine (Remotion; this installs it
     once for this machine, about 700 MB with its browser, in ~/splat-engines, where every later Remotion project
     shares it) and renders 2 seconds of the starter walk, to show that rendering works;
  7. ends with a verdict in three parts: what works, what will cause trouble and how to fix it, and what has not
     been tested on this kind of machine.
It installs no system programs and no engine (except with --scan), and does not look for scans. Run it again at any
time: what is already there is kept. Exit code 1 if anything must be fixed first; warnings alone exit 0, and the
last line counts them.

options:
  --venv DIR         the tools' environment (default ~/splat-venv)
  --voice            also make the voice environment (Stage 3 voiceover and subtitles; about 470 MB more)
  --tts-venv DIR     the voice environment (default ~/splat-tts-venv)
  --review           also install the review window (npm ci in <skill>/review; about 100 MB)
  --scan FILE        render 2 s from any scan accepted by new_scan.py (optional)
  --ffmpeg PATH      the ffmpeg the scripts should use, when it is not the one on the PATH (a program or its folder)
  --min-free-gb N    less free disk space than this is trouble (default 10)
"""
import argparse
import contextlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
LOCAL_MD = SKILL / "projects.local.md"
MAC, WINDOWS = sys.platform == "darwin", sys.platform == "win32"
SYSTEM = "macOS" if MAC else "Windows" if WINDOWS else "Linux"

works, trouble, untested = [], [], []  # the verdict: (text) / (text, fix) / (text)
disk = []  # what setup put on the disk


def say(msg=""):
    print(msg, flush=True)


def venv_python(folder):
    return Path(folder) / ("Scripts/python.exe" if WINDOWS else "bin/python")


def folder_mb(folder):
    total = 0
    for dirpath, _, files in os.walk(folder):
        for f in files:
            try:
                total += os.lstat(os.path.join(dirpath, f)).st_size
            except OSError:
                pass
    return total / 1e6


def tail(text, n=6):
    return "\n".join("      " + ln for ln in (text or "").strip().splitlines()[-n:])


def base_python():
    """The Python that builds the environments. On a Mac, `python3.12` is often conda's (it comes first on PATH once
    conda is set up); Homebrew's python@3.12 is the tested one, so prefer it when it is installed."""
    exe = sys.executable
    if MAC and ("conda" in exe.lower() or "mamba" in exe.lower() or os.environ.get("CONDA_PREFIX")):
        prefixes = [os.environ.get("HOMEBREW_PREFIX", ""), "/opt/homebrew", "/usr/local"]
        for pre in filter(None, prefixes):
            cand = Path(pre) / "opt" / "python@3.12" / "bin" / "python3.12"
            if cand.is_file():
                say(f"  setup was started with conda's Python ({exe}); using Homebrew's {cand} instead")
                return str(cand)
        say(f"  setup was started with conda's Python ({exe}); Homebrew's python@3.12 is the tested one "
            "('brew install python@3.12'), but conda's should work")
    return exe


BASE_PY = None


def make_venv(folder, req, label):
    """The environment's python, made and filled if needed; None if that failed (the reason is in trouble)."""
    folder = Path(folder).expanduser().resolve()
    py = venv_python(folder)
    global BASE_PY
    if BASE_PY is None:
        BASE_PY = base_python()
    r0 = subprocess.run([BASE_PY, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
                        capture_output=True, text=True)
    want = r0.stdout.strip() or f"{sys.version_info.major}.{sys.version_info.minor}"
    if py.is_file():
        r = subprocess.run([str(py), "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
                           capture_output=True, text=True)
        if r.returncode != 0:
            trouble.append((f"The {label} at {folder} is broken (its Python does not start)",
                            "delete that folder and run setup again"))
            return None
        have = r.stdout.strip()
        say(f"  {folder} is already there (Python {have}); keeping it")
        if have != want:
            trouble.append((f"The {label} at {folder} uses Python {have}, not the {want} running setup",
                            "delete that folder and run setup again with Python 3.12"))
    elif folder.exists() and any(folder.iterdir()):
        trouble.append((f"{folder} already exists and is not a Python environment",
                        f"choose another folder ({'--venv' if 'voice' not in label else '--tts-venv'} <folder>)"))
        return None
    else:
        say(f"  making {folder} with {BASE_PY}")
        r = subprocess.run([BASE_PY, "-m", "venv", str(folder)], capture_output=True, text=True)
        if r.returncode != 0 or not py.is_file():
            fix = ("install your distribution's venv package for this Python (e.g. python3.12-venv), then run setup "
                   "again" if not (MAC or WINDOWS) else "run setup again with Python 3.12 from python.org, Homebrew "
                   "or winget")
            trouble.append((f"Could not make the {label}:\n{tail(r.stderr or r.stdout)}", fix))
            return None
    say(f"  installing {req.name} into it (a few minutes the first time)")
    r = subprocess.run([str(py), "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "-q",
                        "-r", str(req)], capture_output=True, text=True)
    if r.returncode != 0:
        trouble.append((f"pip could not install {req.name} into the {label}:\n{tail(r.stderr or r.stdout)}",
                        "check the internet connection and run setup again; the message above says which package "
                        "failed"))
        return None
    mb = folder_mb(folder)
    works.append(f"The {label}: {folder}")
    disk.append(f"the {label}, {mb:.0f} MB ({folder})")
    return py


def set_local_line(key, value):
    """Write `key: value` into projects.local.md (or remove the line when value is None), keeping every other
    line. The key is matched at the start of a line, so `venv:` never touches `tts-venv:`."""
    text = LOCAL_MD.read_text(encoding="utf-8") if LOCAL_MD.is_file() else (
        "# Local settings (this machine only; git ignores this file and it is never published)\n\n")
    pat = re.compile(rf"^{re.escape(key)}:[^\n]*\n?", re.M | re.I)
    line = f"{key}: {value}\n" if value is not None else ""
    if pat.search(text):
        text = pat.sub(lambda m: line, text, count=1)
    elif line:
        if not text.endswith("\n"):
            text += "\n"
        text += line
    LOCAL_MD.write_text(text, encoding="utf-8", newline="\n")


def load_ff():
    spec = importlib.util.spec_from_file_location("ff", SKILL / "core" / "tools" / "ff.py")
    ff = importlib.util.module_from_spec(spec)
    path = os.environ.get("PATH", "")
    with contextlib.redirect_stderr(io.StringIO()):  # its note about a stale ffmpeg: line is reported here instead
        spec.loader.exec_module(ff)
    os.environ["PATH"] = path
    return ff


def choose_ffmpeg(arg):
    """Write or clear the ffmpeg: line. --ffmpeg wins; else Homebrew's ffmpeg-full (macOS) when it is there; a line
    that names a missing file is removed."""
    if arg:
        p = Path(arg).expanduser()
        exe = p / ("ffmpeg.exe" if WINDOWS else "ffmpeg") if p.is_dir() else p
        if exe.is_file():
            set_local_line("ffmpeg", str(exe.resolve()))
            say(f"  ffmpeg: {exe.resolve()} (as given)")
        else:
            trouble.append((f"--ffmpeg {arg}: no ffmpeg there", "give the full path of the ffmpeg program"))
        return
    ff = load_ff()
    exe, _, how, note = ff.find_ffmpeg([LOCAL_MD])
    if note:
        set_local_line("ffmpeg", None)
        say(f"  removed the 'ffmpeg:' line: {note}")
        exe, _, how, _ = ff.find_ffmpeg([LOCAL_MD])
    if how == "Homebrew ffmpeg-full":
        set_local_line("ffmpeg", exe)
        say(f"  ffmpeg: {exe} (Homebrew's ffmpeg-full, which can burn in subtitles)")
    elif how == "configured":
        say(f"  ffmpeg: {exe} (the 'ffmpeg:' line already in projects.local.md)")
    else:
        say(f"  ffmpeg: the one on the PATH ({exe})")


def install_review():
    """Install the review window's Node packages in <skill>/review with npm ci."""
    review_dir = SKILL / "review"
    if not (review_dir / "package.json").is_file():
        trouble.append((f"The review window folder is missing ({review_dir})", "reinstall the skill"))
        return False
    npm = shutil.which("npm")
    if not npm:
        trouble.append(("The review window was not installed: npm is not on the PATH",
                        "install Node (which brings npm), then run setup again with --review"))
        return False
    say(f"  running npm ci in {review_dir}")
    r = subprocess.run([npm, "ci"], cwd=review_dir, capture_output=True, text=True, errors="replace")
    if r.returncode != 0:
        trouble.append((f"npm ci failed in {review_dir}:\n{tail(r.stderr or r.stdout)}",
                        "check the internet connection and Node version, then run setup again with --review"))
        return False
    mb = folder_mb(review_dir / "node_modules")
    disk.append(f"the review window, {mb:.0f} MB ({review_dir / 'node_modules'})")
    return True


def run_check(py, voice, space_at, min_gb):
    """check_env's results; with no environment, run it with this Python and leave out the package lines."""
    cmd = [str(py or sys.executable), "-I", str(SKILL / "tools" / "check_env.py"), "--json",
           "--min-free-gb", str(min_gb)] + (["--voice"] if voice else ["--space-at", str(space_at)])
    r = subprocess.run(cmd, capture_output=True, text=True, errors="replace")
    try:
        res = json.loads(r.stdout)["results"]
    except (ValueError, KeyError):
        trouble.append((f"check_env.py did not run:\n{tail(r.stderr or r.stdout)}", "report this as a bug"))
        return []
    if not py:
        res = [x for x in res if "package" not in x["what"] and "tools:" not in x["what"]]
    return res


def sort_results(res, label, review_requested=False):
    for x in res:
        what = f"{label}{x['what']}"
        if x["status"] == "PASS":
            works.append(what)
        elif x["status"] == "WARN" and x["what"] == "The review window is not installed":
            if not review_requested:
                untested.append("The review window: not installed (optional; setup installs it when given --review)")
        else:
            detail = f" ({x['detail']})" if x["detail"] else ""
            trouble.append((f"{'' if x['status'] == 'FAIL' else 'Warning: '}{what}{detail}", x["fix"] or ""))


def render_check(py, scan, ff):
    """Make a throwaway Remotion project beside the scan and render 60 frames (2 s) of the starter walk."""
    scan = Path(scan).expanduser().resolve()
    if not scan.is_file():
        trouble.append((f"--scan {scan}: no such file", "give the full path of the scan file"))
        return False
    sys.path.insert(0, str(SKILL / "tools"))
    import new_scan
    try:
        parent, _ = new_scan.capture_location(scan)
    except (OSError, new_scan.scanin.ScanError) as exc:
        trouble.append((f"--scan {scan}: {exc}", "give a scan file accepted by new_scan.py"))
        return False
    npx = shutil.which("npx")
    if not (shutil.which("node") and npx):
        trouble.append(("The render test was skipped: Node is not installed", "install Node, then run setup again"))
        return False
    name, n = "splat_setup_check", 2
    while os.path.lexists(parent / name):
        name, n = f"splat_setup_check_{n}", n + 1
    proj = parent / name
    say(f"  making {proj} (Remotion: installs about 700 MB with its browser, once for this machine)")
    # --tts-venv to nowhere: no link to the voice environment inside a folder the user will delete
    r = subprocess.run([str(py), "-I", str(SKILL / "tools" / "new_scan.py"), "--name", name, "--scan", str(scan),
                        "--install", "--tts-venv", os.devnull], capture_output=True, text=True, errors="replace")
    if r.returncode != 0:
        trouble.append((f"Could not make the test project:\n{tail(r.stderr or r.stdout)}",
                        "the message above says why (often the network, during the engine install)"))
        return False
    r = subprocess.run(["node", "scripts/export-timeline.mts"], cwd=proj, capture_output=True, text=True,
                       errors="replace")
    if r.returncode != 0:
        trouble.append((f"The test project's timeline export failed:\n{tail(r.stderr or r.stdout)}",
                        "report this as a bug, with the message"))
        return False
    out = proj / "tools" / "out" / "setup_check.mp4"
    say("  rendering 60 frames (2 s) of the starter walk at 640x360")
    t0 = time.time()
    try:
        r = subprocess.run([npx, "remotion", "render", "Preview", str(out), "--codec=h264", "--crf=20",
                            "--frames=0-59"], cwd=proj, capture_output=True, text=True, errors="replace",
                           timeout=3600)
    except subprocess.TimeoutExpired:
        trouble.append(("The 2 s test render took over an hour and was stopped",
                        "headless Chrome is almost certainly drawing without the graphics card"))
        return False
    secs = time.time() - t0
    if r.returncode != 0 or not out.is_file():
        trouble.append((f"The 2 s test render failed:\n{tail(r.stderr or r.stdout, 10)}",
                        "the message above says why; see MAC.md on a Mac"))
        return False
    try:
        frames = int(subprocess.run([ff.FFPROBE, "-v", "error", "-count_frames", "-select_streams", "v:0",
                                     "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(out)],
                                    capture_output=True, text=True).stdout.strip().rstrip(","))
    except (ValueError, OSError):
        frames = 0
    if frames != 60:
        trouble.append((f"The test render made {frames} frames, not 60 ({out})", "report this as a bug"))
        return False
    works.append(f"Rendering: 60 frames of the starter walk from your scan in {secs:.0f} s, with Remotion ({out})")
    disk.append(f"the test project ({proj}; delete it when you like: it holds only links to the scan and to the "
                "engine, which deleting it does not touch)")
    import deps
    engine = deps.shared_install(proj)
    if engine:
        disk.append(f"the Remotion engine, {deps._folder_bytes(engine) / 1e9:.1f} GB ({engine}; shared by every "
                    "Remotion project on this machine)")
    return secs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--venv", default=str(Path.home() / "splat-venv"))
    ap.add_argument("--voice", action="store_true")
    ap.add_argument("--tts-venv", default=str(Path.home() / "splat-tts-venv"))
    ap.add_argument("--review", action="store_true")
    ap.add_argument("--scan")
    ap.add_argument("--ffmpeg")
    ap.add_argument("--min-free-gb", type=float, default=10.0)
    a = ap.parse_args()
    v = sys.version_info
    say(f"splat-walkthrough setup on {SYSTEM}, Python {v.major}.{v.minor}.{v.micro} ({sys.executable})")
    say(f"skill: {SKILL}\n")
    if v < (3, 10):
        sys.exit("setup: Python 3.10 or newer is needed; run it with Python 3.12")

    say("1. The tools' environment")
    py = make_venv(a.venv, SKILL / "requirements.txt", "tools' environment")
    if py:
        set_local_line("venv", str(Path(a.venv).expanduser().resolve()))
    tts_py = None
    if a.voice:
        say("2. The voice environment")
        if not ((3, 11) <= v[:2] <= (3, 13)):
            trouble.append((f"The voice environment was not made: its packages need Python 3.11 to 3.13, and setup "
                            f"ran with {v.major}.{v.minor}", "run setup with Python 3.12"))
        else:
            tts_py = make_venv(a.tts_venv, SKILL / "requirements-voice.txt", "voice environment")
            if tts_py:
                set_local_line("tts-venv", str(Path(a.tts_venv).expanduser().resolve()))
    else:
        say("2. The voice environment: not asked for (--voice adds it; a film without a voiceover needs none)")

    say("3. ffmpeg")
    choose_ffmpeg(a.ffmpeg)
    if py or tts_py:
        say(f"  wrote {LOCAL_MD}")

    if a.review:
        say("4. The review window")
        install_review()
    else:
        say("4. The review window: not asked for (--review installs it; optional)")

    say("5. Checking the machine")
    space_at = Path(a.scan).expanduser().parent if a.scan else Path.home()
    sort_results(run_check(py, False, space_at, a.min_free_gb), "", review_requested=a.review)
    if tts_py:
        sort_results(run_check(tts_py, True, space_at, a.min_free_gb), "Voice environment: ")

    rendered = False
    if a.scan:
        say("6. A 2 second test render")
        if py:
            rendered = render_check(py, a.scan, load_ff())
        else:
            trouble.append(("The render test was skipped: the tools' environment is missing", "fix that first"))
    else:
        say("6. The test render: skipped (no scan given; --scan <file> renders 2 s from it)")

    if rendered:
        untested.append("Whether headless Chrome used WebGPU or fell back to WebGL2: Remotion's page stops on a "
                        "software GPU, so check the browser log for [splat] gpu: webgpu (MAC.md on a Mac)")
    else:
        untested.append("A render on this machine (setup renders 2 s when given a scan: --scan <file>)")
    untested.append("The HyperFrames and PlayCanvas engines (setup tries only the default engine, and only with "
                    "--scan)")
    if a.voice and tts_py:
        untested.append("Making a voice: the voice packages import, but no voice was synthesized and the Kokoro "
                        "model files are downloaded per project (INSTALL file, 'Voiceover')")
    if MAC:
        untested.extend(["Radix on WebGPU on a Mac: check first that the browser reports WebGPU (MAC.md)",
                         "Burned-in subtitles and how the Mac's subtitle font looks (MAC.md items 7 and 8)",
                         "How large a scan fits in a Mac's shared memory, and render speed (MAC.md items 2 to 4)",
                         "Most of this skill has never run on a Mac: MAC.md lists each open question"])
    elif not WINDOWS:
        untested.append("Nothing of this skill has been run on Linux yet; MAC.md's open questions apply here too")

    say("\n" + "=" * 78)
    say("VERDICT\n")
    say("What works:")
    for w in works:
        say(f"  + {w}")
    say("\nWhat will cause trouble, and how to fix it:")
    if not trouble:
        say("  nothing found")
    for t, fix in trouble:
        say(f"  ! {t}")
        if fix:
            say(f"      fix: {fix}")
    say(f"\nNot yet tested on this kind of machine ({SYSTEM}):")
    for u in untested:
        say(f"  ? {u}")
    if disk:
        say("\nDisk used by setup: " + "; ".join(disk))
    if py:
        say(f"\nThe tools' Python: {py}")
        say("The agent runs every tool with it (projects.local.md, 'venv:'); nothing needs activating.")
    fail = [t for t, _ in trouble if not t.startswith("Warning: ")]
    warn = len(trouble) - len(fail)
    if fail:
        say(f"\nNot ready: {len(fail)} item(s) above must be fixed first"
            + (f", and {warn} warning(s) to read." if warn else "."))
    elif warn:
        say(f"\nReady, with {warn} warning(s) above: read them before the first film.")
    else:
        say("\nReady.")
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="backslashreplace")
        except (AttributeError, ValueError):
            pass
    main()

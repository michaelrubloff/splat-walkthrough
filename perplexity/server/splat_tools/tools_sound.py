"""Sound Stage tools and their background jobs."""
import colorsys
from contextlib import contextmanager
from difflib import SequenceMatcher
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from . import config, jobs, proc, script as narration, soundsheet, workspace
from .app import server, tool
from .background import start_action
from .result import result, check


def _ready(*steps):
    p = workspace.current()
    missing = workspace.require(p, "master", *steps)
    if missing:
        return p, result(False, "The walkthrough is missing a required step.", missing)
    return p, None


def _page(items, page, label, after):
    pages = [[]]
    for item in items:
        if pages[-1] and len(json.dumps([*pages[-1], item])) > 1250:
            pages.append([])
        pages[-1].append(item)
    if not 1 <= page <= len(pages):
        return result(False, f"Choose a page from 1 to {len(pages)}.", f"Call {label} with page 1.")
    next_step = f"Call {label} with page {page + 1}." if page < len(pages) else after
    return result(True, f"Page {page} of {len(pages)}.", next_step, items=pages[page - 1])


@tool("sound")
def walk_moments(page: int = 1) -> str:
    """List walking intervals, stops and gaze targets with their time windows."""
    # The times come from the checked walk, so Place Shifter can read them before any master exists.
    p = workspace.current()
    missing = workspace.require(p, "walk_checks")
    error = result(False, "The walkthrough is missing a required step.", missing) if missing else None
    after = ("Call list_effects." if server.menu().get("entry") == "place-shifter"
             else "Call submit_script or floor_under_steps.")
    return error or _page(narration.moments(p), page, "walk_moments", after)


@tool("sound")
def submit_script(script: dict) -> str:
    """Write narration and captions from approved lines with start_s, end_s and text.
    Use names only for proper names the user confirms are spoken correctly.
    Example: {"voice": "af_heart", "names": ["Queensboro"], "lines": [{"start_s": 0.5, "end_s": 4.4, "text": "You arrive at Queensboro."}]}"""
    p, error = _ready()
    if error:
        return error
    issues = narration.validate(script, narration.timeline(p))
    if issues:
        return result(False, " ".join(issues), "Revise the lines and call submit_script.")
    with jobs.edit():
        narration.write(p, script)
        workspace.set_state(p, script=True, voice=False, mix=False)
    return result(True, f"Saved {len(script['lines'])} narration lines.", "Call speak_script.")


def _run(project, filename, *args, tts=False, timeout=1200):
    cfg = config.load()
    python = cfg["tts_python" if tts else "tools_python"]
    file = Path(filename)
    path = file if file.is_absolute() else project / "tools" / file
    logs = project / "tools/out/sound"
    logs.mkdir(parents=True, exist_ok=True)
    log = logs / (file.stem + ".log")
    env = proc.child_env({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
    with log.open("wb") as stream:
        completed = subprocess.run([python, "-I", str(path), *map(str, args)], cwd=project, env=env,
                                   stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT,
                                   timeout=timeout)
    out = log.read_text(encoding="utf-8", errors="replace")
    if completed.returncode and file.name != "vidqa.py":
        reason = next((line for line in reversed(out.splitlines()) if line.strip()), "no output")
        raise ValueError(f"{file.name}: {reason[-350:]} (log: {log.relative_to(project)}).")
    return completed.returncode, out


def _ensure_models(project):
    dst = project / "tts/models"
    src = workspace.root() / "models"
    dst.mkdir(parents=True, exist_ok=True)
    def link_or_copy(a, b):
        try:
            os.link(a, b)
        except OSError:
            shutil.copy2(a, b)
    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        if not (dst / name).exists():
            if not (src / name).is_file():
                raise ValueError(f"Install {name} in workspace/models with setup before calling speak_script.")
            link_or_copy(src / name, dst / name)
    # Copy the Hugging Face cache layout (refs, snapshot, model and tokenizer) from setup.
    cache = "models--Systran--faster-whisper-small.en"
    target = dst / "whisper" / cache
    if not list(target.glob("snapshots/*/model.bin")) and (src / "whisper" / cache).is_dir():
        for f in (src / "whisper" / cache).rglob("*"):
            dest = target / f.relative_to(src / "whisper" / cache)
            if f.is_file() and not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                link_or_copy(f.resolve(), dest)
    if not list(target.glob("snapshots/*/model.bin")):
        raise ValueError("Install the local Whisper small.en cache with setup before calling speak_script.")


def _name_matches(script, heard, names):
    # Match vocheck.py's normalization and its max(script span, heard span) error count.
    def words(text):
        return [w.strip("'") for w in re.findall("[a-zA-Z']+", text) if w.strip("'")]

    want, got = words(script), words(heard)
    matcher = SequenceMatcher(None, [w.lower() for w in want], [w.lower() for w in got])
    errors, matches = 0, []
    for op, a, b, i, j in matcher.get_opcodes():
        if op == "equal":
            continue
        errors += max(b-a, j-i)
        for word, heard_word in zip(want[a:b], got[i:j]):
            if word.lower() in names and SequenceMatcher(None, word.lower(), heard_word.lower()).ratio() >= .6:
                matches.append(f"{word} heard as {heard_word}")
    return errors - len(matches), matches


def speak(project):
    _ensure_models(project)
    _, spoken = _run(project, "vo.py", tts=True)
    _, heard = _run(project, "vocheck.py", tts=True)
    checks = []
    for record in spoken.splitlines():
        if record.startswith("{"):
            row, _ = json.JSONDecoder().raw_decode(record)
            if row["clear_to_next"] < .25:
                checks.append(check(f"line {row['line']} gap", "FAIL", row["clear_to_next"], .25,
                                    "[whisper]", "Shorten the line or change its window with submit_script."))
    diffs = re.search(r"word differences: (\d+)/(\d+)", heard)
    if not diffs:
        raise ValueError("Whisper did not return a word comparison.")
    errors = int(diffs[1])
    plan = json.loads((project / "perplexity_script.json").read_text(encoding="utf-8"))
    names = {word.lower() for word in plan.get("names", [])}
    fix = ("If the word is a proper name the user confirms is spoken correctly, call submit_script again "
           "with it in names. Otherwise rephrase the line and call submit_script.")
    for n, verdict, text in re.findall(r"^line\s+(\d+):\s+(OK|DIFF)\s+heard: (.*)$", heard, re.M):
        if verdict == "DIFF":
            remaining, matches = _name_matches(plan["lines"][int(n)-1]["text"], text, names)
            for match in matches:
                checks.append(check(f"line {n} name", "WARN", match, "similarity >= 0.6", "[whisper]"))
            errors -= len(matches)
            if remaining or not matches:
                checks.append(check(f"line {n}", "FAIL", text.strip(), "matches script", "[whisper]", fix))
    checks.append(check("word differences", "FAIL" if errors else "PASS", errors, 0, "[whisper]",
                        fix if errors else None))
    ok = all(c["status"] != "FAIL" for c in checks)
    workspace.set_state(project, voice=ok, mix=False)
    return dict(ok=ok, summary=f"Whisper found {errors} differences in {diffs[2]} words.",
                next="Call floor_under_steps." if ok else "Correct the flagged lines with submit_script.", checks=checks)


@tool("sound", engine=True)
def speak_script() -> str:
    """Speak the saved lines with local Kokoro, then check each take with local Whisper."""
    p, error = _ready("script")
    return error or start_action("speak_script", p, speak)


def _colour(r, g, b):
    hue, sat, val = colorsys.rgb_to_hsv(r, g, b)
    if val < .18:
        return "dark"
    if sat < .18:
        return "pale grey" if val > .68 else "grey"
    return ("red", "brown", "yellow", "green", "green", "teal", "cyan", "blue",
            "blue", "purple", "purple", "red")[int(hue * 12) % 12]


@tool("sound", engine=True, scans=True)
def floor_under_steps(page: int = 1) -> str:
    """Measure floor colours under footsteps to guide the choice of surface."""
    p, error = _ready()
    if error:
        return error
    if not (p / "tools/out/clearance.npz").is_file():
        return result(False, "The floor map is missing.", "Call survey_scan or ask for the floor material and call submit_sound_sheet.")
    try:
        _, measurements = _run(p, "floorsurf.py", timeout=12)
    except (ValueError, subprocess.TimeoutExpired):
        return result(False, "Floor colours are unavailable.", "Ask for the material and call submit_sound_sheet.")
    groups = []
    for line in measurements.splitlines():
        cols = line.split()
        if len(cols) < 4 or not re.fullmatch(r"\d+(?:\.\d+)?", cols[0]):
            continue
        color = _colour(*map(float, cols[5:8])) if len(cols) >= 8 else "unmeasured"
        t = float(cols[0])
        if not groups or groups[-1]["colour"] != color:
            groups.append(dict(from_s=t, through_s=t, colour=color))
        else:
            groups[-1]["through_s"] = t
    return _page(groups, page, "floor_under_steps", "Call submit_sound_sheet with the observed or user-confirmed materials.")


@tool("sound")
def submit_sound_sheet(sheet: dict) -> str:
    """Set the floor surface changes and room acoustics for the sound bed.
    Example: {"surfaces": [{"from_s": 0, "surface": "tile"}], "room": "large-hard"}"""
    p, error = _ready()
    if error:
        return error
    try:
        with jobs.edit():
            soundsheet.write(p, sheet)
            workspace.set_state(p, sound_sheet=True, bed=False, mix=False)
    except soundsheet.Invalid as exc:
        return result(False, str(exc), "Correct the sound sheet and call submit_sound_sheet.")
    return result(True, "Saved the surface schedule and room acoustics.", "Call build_bed.")


def build(project):
    _run(project, "audio.py", "--stems")
    length = narration.duration(narration.timeline(project))
    _, step = _run(project, "stepcheck.py", 0, min(8, length))
    _, bed = _run(project, "bedcheck.py")
    checks = []
    for surface, count, centre in re.findall(r"^(\w+)\s+(\d+) steps\s+centroid median\s+(\d+) Hz", step, re.M):
        checks.append(check(f"{surface} steps", "PASS", f"{count} steps, median {centre} Hz", tag="[steps-pitchless]"))
    zeros = [int(n) for n in re.findall(r"longest run of digital zero: (\d+) samples", bed)]
    if len(zeros) != 2:
        raise ValueError("The bed check did not report both audio channels.")
    for _, message in re.findall(r"(FAIL):\s*([^\n]+)", bed):
        checks.append(check("bed length", "FAIL", message.strip(), "matches film", "[audio-length]",
                            "Rebuild the timeline and call build_bed."))
    ok_silence = max(zeros) <= 4800
    checks.append(check("digital silence (samples)", "PASS" if ok_silence else "FAIL",
                        max(zeros), 4800, "[dead-air]", None if ok_silence else "Change the room and call build_bed."))
    ok = all(c["status"] != "FAIL" for c in checks)
    workspace.set_state(project, bed=ok, mix=False)
    return dict(ok=ok, summary=f"Built and measured the {length:.1f} s walk's sound bed.",
                next="Call mix." if ok else "Revise the room with submit_sound_sheet.", checks=checks)


@tool("sound", engine=True, scans=True)
def build_bed() -> str:
    """Synthesize and measure footsteps, room tone and reverberation."""
    p, error = _ready()
    if error:
        return error
    if not workspace.state(p).get("sound_sheet"):
        return result(False, "The room and floor are unspecified.", "Call submit_sound_sheet.")
    return start_action("build_bed", p, build)


def _master(project):
    masters = []
    for path in (project / "out").glob("*_master_v*.mp4"):
        m = re.search(r"_master_v(\d+)\.mp4$", path.name)
        if m:
            masters.append((int(m[1]), path.stat().st_mtime_ns, path))
    if not masters:
        raise ValueError("The master is missing. Call render_master.")
    return max(masters)[2]


@contextmanager
def _local_subtitle_timings(project):
    # subs.py prefers any existing external word alignment over local ASR.
    # Set earlier alignments aside while timing the current Kokoro take.
    takes = project / "tts/out"
    with tempfile.TemporaryDirectory(dir=takes, prefix="prior-alignments-") as folder:
        moved = []
        try:
            for path in takes.glob("line_*.words.json"):
                saved = Path(folder) / path.name
                path.rename(saved)
                moved.append((saved, path))
            yield
        finally:
            for saved, path in moved:
                saved.rename(path)


def mix_tracks(project, narration_wanted=True):
    state = workspace.state(project)
    voice = bool(state.get("script")) and narration_wanted
    master = _master(project)
    versions = [int(m[1]) for f in (project / "out").glob(project.name + "_v*")
                if (m := re.match(re.escape(project.name) + r"_v(\d+)(?:_|\.)", f.name))]
    prefix = f"{project.name}_v{max(versions, default=0) + 1}"
    checks = []
    if voice:
        with _local_subtitle_timings(project):
            _run(project, "subs.py", tts=True)
        _run(project, "mixvo.py", "--master", master, "--out", prefix)
        _, levels = _run(project, "mixcheck.py", tts=True)
        report = re.search(r"50 ms windows in pauses below -60 dBFS: (\d+)", levels)
        if not report:
            raise ValueError("The mix check did not measure the pauses.")
        quiet = int(report[1])
        checks.append(check("quiet pause windows", "WARN" if quiet else "PASS", quiet, 0, "[dead-air]",
                            "Adjust the room tone and call build_bed." if quiet else None))
        suffixes = [".mp4", "_subs.mp4", "_subs_share.mp4"]
    else:
        # The starter bed may include room tone for an optional end card. Mix only the
        # walk and bring high-crest footsteps into the bed-only delivery's peak budget.
        # Keep the original sound bed for later narration or a different delivery.
        length = narration.duration(narration.timeline(project))
        bed = project / "tools/out/sound/picture_bed.wav"
        bed.parent.mkdir(parents=True, exist_ok=True)
        prepared = proc.run([config.load()["ffmpeg"], "-v", "error", "-y", "-i", "public/ambience.wav",
                             "-af", f"atrim=duration={length},loudnorm=I=-20:TP=-2:LRA=11,aresample=48000",
                             "-c:a", "pcm_s24le", str(bed)], project, timeout_s=600)
        if prepared.code:
            raise ValueError(f"Could not prepare the picture-length bed: {prepared.out[-350:]}")
        _run(project, "mixbed.py", "--master", master, "--out", prefix, "--bed", bed)
        suffixes = [".mp4", "_share.mp4"]
    paths = [project / "out" / (prefix + s) for s in suffixes]
    for path in paths:
        cmd = Path(config.load()["repo"]) / "tools/vidqa.py"
        code, qa = _run(project, cmd, path)
        info = re.search(r"(?m)^INFO\s+format\s+(\d+)x(\d+)", qa)
        have_audio = "no audio stream" not in qa and re.search(r"(?m)^PASS\s+audio\s+", qa)
        passed = code == 0 and info and min(int(info[1]), int(info[2])) >= 1080 and have_audio
        fail = next((s.strip() for s in qa.splitlines() if s.startswith("FAIL")), "Check the resolution and audio track.")
        checks.append(check(path.name, "PASS" if passed else "FAIL", "1080p+ and audio verified" if passed else fail,
                            "vidqa passes, 1080p+ with audio", "[audio-length]", None if passed else "Review the master and call mix."))
    ok = all(c["status"] != "FAIL" for c in checks)
    workspace.set_state(project, mix=ok, narrated=voice, sound_files=[str(p) for p in paths], sound_checks=checks)
    kind = "narrated" if voice else "sound-only"
    return dict(ok=ok, summary=f"Checked {len(paths)} {kind} mixed deliveries.", checks=checks,
                next="Call sound_summary.", files=[str(p) for p in paths])


@tool("sound", engine=True)
def mix(narration: bool = True) -> str:
    """Mix the latest master with the approved bed. Saved narration and subtitles are added unless
    narration is false: pass false for a sound-only film, because a project keeps its earlier narration."""
    p, error = _ready("bed")
    if error:
        return error
    state = workspace.state(p)
    if narration and state.get("script") and not state.get("voice"):
        return result(False, "The narration has not passed its speech check.",
                      "Call speak_script, or call mix with narration false for a sound-only film.")
    return start_action("mix", p, mix_tracks, narration_wanted=narration)


@tool("sound")
def sound_summary() -> str:
    """Report the checked deliveries and their paths."""
    p, error = _ready("mix")
    if error:
        return error
    state = workspace.state(p)
    files = list(state.get("sound_files", []))
    if state.get("narrated", state.get("script")):
        files.append(str(p / "out" / (p.name + "_vo.srt")))
    return result(True, f"The mix has {len(files)} delivery files.", "Call walk_moments to start another sound edit.",
                  checks=state.get("sound_checks", []), files=files)

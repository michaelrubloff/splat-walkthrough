"""Lint a splat-walkthrough project for the pitfalls recorded in lessons.md, before the first render and before any
delivery. Prints PASS / WARN / FAIL per check with the lesson tag; exits 1 on any FAIL.
The shared checks run for every project; the engine's own checks run with them (Remotion: a project with
remotion.config.ts; HyperFrames: one with scripts/hf-build.mts; PlayCanvas: one with scripts/pc-render.mts).

usage: python -I preflight.py <project folder> [--no-node]
  --no-node   skip running scripts/camheight.mts (falls back to reading EYE_HEIGHT / PHONE_DROP from src/motion.ts)

A film of several places joined by portals (src/scene.json "places" / "portals") gets its own checks: every
capture linked into public/, Spark pinned exactly (on Spark projects), no teleporting, and the crossing check
(scripts/portalcheck.mts).

Add a check here whenever a lesson can be verified by code (stages/6-retro.md).
"""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/tools"))
import scanin

results = []
SKIP_DIRS = {"node_modules", "out", "public", ".venv", ".venv-tts", "tts", "__pycache__", ".git", "build", "dist"}
TEXT_EXT = {".ts", ".tsx", ".mts", ".js", ".mjs", ".json", ".py", ".ps1", ".md", ".txt", ".env", ".cfg", ".ini", ".yaml",
            ".yml", ".toml", ".bat", ".cmd", ".sh"}
# Files that run renders and encodes. The skill's own are Python (tools/share.py, hf_render.py and so on). A project
# made before they were Python has them as PowerShell (.ps1) and is still read here, so its checks keep running.
SCRIPT_EXT = {".py", ".ps1", ".bat", ".cmd", ".sh"}


def report(status, tag, msg):
    results.append(status)
    print(f"{status:<4}  {tag:<18}  {msg}")


def read(p):
    try:
        return Path(p).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def is_radix_project(root):
    """True when the project's src/phone.ts exports the Radix engine marker."""
    return bool(re.search(r"""\bENGINE_KIND\s*=\s*["']radix["']""", read(root / "src" / "phone.ts")))


def src_files(root, exts):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not (Path(dirpath) / d).is_symlink()]
        if Path(dirpath).name == "out" and Path(dirpath).parent.name == "tools":
            continue
        for f in filenames:
            if Path(f).suffix.lower() in exts:
                yield Path(dirpath) / f


def script_code(f):
    """A script's text without its comments (and, for Python, without its docstrings): what it runs, not what it
    says about itself."""
    t = read(f)
    if f.suffix.lower() == ".py":
        t = re.sub(r'("""|\'\'\')[\s\S]*?\1', "", t)
    return "\n".join(ln for ln in t.splitlines() if not ln.lstrip().startswith(("#", "REM ", "::")))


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
LENS_MODES = ("diagonal", "long", "horizontal")


def read_blocking_const(root, name):
    """Read a string literal from `export const NAME ... = "..."` in src/blocking.ts, or None."""
    b = read(root / "src" / "blocking.ts")
    m = re.search(rf'^export const {name}\b[^=\n]*=\s*["\']([^"\']+)["\']', b, re.M)
    return m.group(1) if m else None


def read_timeline(path, tag=None):
    try:
        timeline = json.loads(read(path))
        if isinstance(timeline, dict):
            return timeline
    except ValueError:
        pass
    if tag:
        report("FAIL", tag, "could not read tools/out/timeline.json; run node scripts/export-timeline.mts")
    return None


def film_move(root):
    authored = read_blocking_const(root, "MOVE")
    timeline = read_timeline(root / "tools" / "out" / "timeline.json")
    if timeline is None:
        return authored or "walk"
    exported = timeline.get("move", "walk")
    if authored and authored != exported:
        report("WARN", "[glide]", f"the timeline was exported for {exported}, but blocking.ts sets MOVE to {authored}. "
               "Run node scripts/export-timeline.mts")
    return authored or exported


def resolve_playcanvas_size(shape, res=None, width=None, height=None):
    spec = SHAPES.get(shape, SHAPES["16:9"])
    aw, ah = spec["aspect"]
    even = lambda n: max(2, round(n / 2) * 2)
    if res:
        key = res.lower() if res.lower() in ("meter", "preview", "1080p") else res.upper()
        if key not in spec:
            sys.exit(f"preflight: unknown --res {res!r}")
        return spec[key]
    if width is not None and height is not None:
        return width, height
    if width is not None:
        return width, even(width * ah / aw)
    if height is not None:
        return even(height * aw / ah), height
    return spec["1080p"]


def check_shape(root, engine):
    """Output shape and lens conversion (src/blocking.ts SHAPE, LENS_MODE, src/shape.ts)."""
    raw_shape = read_blocking_const(root, "SHAPE")
    raw_mode = read_blocking_const(root, "LENS_MODE")
    shape = raw_shape or "16:9"
    mode = raw_mode or "diagonal"
    if shape not in SHAPES:
        report("FAIL", "[shape]", f"src/blocking.ts SHAPE={shape!r} is not supported (expected {', '.join(SHAPES)})")
        return "16:9"
    if mode not in LENS_MODES:
        report("FAIL", "[shape]", f"src/blocking.ts LENS_MODE={mode!r} is not supported (expected {', '.join(LENS_MODES)})")
    has_mod = (root / "src" / "shape.ts").exists()
    if shape != "16:9" and not has_mod:
        report("FAIL", "[shape]", f"SHAPE is {shape} but src/shape.ts is missing: copy it from the skill's core/src")
        return shape
    if shape != "16:9" and engine == "remotion":
        comp = read(root / "src" / "Composition.tsx")
        if "shapeSize(" not in comp or re.search(r"width=\{1920\}", comp):
            report("FAIL", "[shape]", "src/Composition.tsx still hardcodes 1920x1080: update it from adapters/remotion/src")
            return shape
    w, h = SHAPES[shape]["1080p"]
    if has_mod or raw_shape:
        report("PASS", "[shape]", f"shape {shape} ({w}x{h} at 1080p), LENS_MODE {mode}")
    return shape


def check_pixel_radius(root, shape="16:9"):
    hits = []
    for f in src_files(root / "src", {".ts", ".tsx"}):
        for m in re.finditer(r"maxPixelRadius\s*:\s*([^\n}]+)", read(f)):
            hits.append((f, m.group(1).strip().rstrip(",").strip()))
    shape_src = read(root / "src" / "shape.ts")
    short_ok = (all(("maxSplatRadius(width, height)" in e or ("min(width, height)" in e and "1080" in e)) for _, e in hits)
                and ("Math.min(width, height) / 1080" in shape_src or any("min(width, height)" in e for _, e in hits)))
    legacy_ok = all("width" in e for _, e in hits)
    if not hits:
        report("FAIL", "[pixel-radius]", "no maxPixelRadius on the splat renderer: 4K+ close-ups will open holes. "
                                         "Pass maxPixelRadius: maxSplatRadius(width, height)")
    elif short_ok:
        report("PASS", "[pixel-radius]", f"maxPixelRadius scales with short side min(width, height) / 1080 ({hits[0][1]})")
    elif legacy_ok and shape == "16:9":
        report("PASS", "[pixel-radius]", f"maxPixelRadius scales with width ({hits[0][1]})")
    elif legacy_ok:
        report("FAIL", "[pixel-radius]", f"maxPixelRadius scales with width ({hits[0][1]}), which shrinks the cap on {shape}: "
                                         "scale with min(width, height) / 1080 (src/shape.ts maxSplatRadius)")
    else:
        report("FAIL", "[pixel-radius]", "maxPixelRadius is fixed (" + "; ".join(e for _, e in hits)
               + "): scale it with min(width, height) / 1080")


def check_colorspace(root):
    cfg = read(root / "remotion.config.ts")
    if re.search(r"setColorSpace\(\s*['\"]bt709['\"]\s*\)", cfg):
        report("PASS", "[colorspace]", "remotion.config.ts sets bt709 for every render")
        return
    bad = []
    for f in src_files(root, SCRIPT_EXT):
        code = script_code(f)
        if f.suffix.lower() == ".py":
            # a Python script builds the command as a list over several lines: the flag may be on any of them
            if re.search(r"remotion\W+render\b", code) and "--color-space=bt709" not in code:
                bad.append(f.relative_to(root).as_posix())
            continue
        for line in code.splitlines():
            if "remotion render" in line and "--color-space=bt709" not in line:
                bad.append(f.relative_to(root).as_posix())
    if bad:
        report("FAIL", "[colorspace]", "renders without bt709 (Remotion 4 default = untagged BT.601): "
               + ", ".join(sorted(set(bad))) + ". Add Config.setColorSpace(\"bt709\") to remotion.config.ts")
    else:
        report("WARN", "[colorspace]", "remotion.config.ts doesn't set bt709; ad-hoc renders will be BT.601. "
                                       "Add Config.setColorSpace(\"bt709\")")


def check_height(root, use_node, glide):
    script = root / "scripts" / "camheight.mts"
    chosen = re.search(r"(?m)^\s*export\s+const\s+WALK_LENS_HEIGHT(?:\s*:\s*number)?\s*=\s*"
                       r"([-+]?\d+(?:\.\d*)?)(?:[ \t]+as[ \t]+const)?[ \t]*(?:/\*.*?\*/[ \t]*)?(?:;|//|$)",
                       read(root / "src/blocking.ts"))
    target = float(chosen.group(1)) if chosen else None
    if glide and not use_node:
        report("WARN", "[height]", "run node scripts/camheight.mts to check the glide height")
        return
    if use_node and script.exists():
        try:
            run = subprocess.run(["node", "scripts/camheight.mts"], cwd=root, capture_output=True, text=True,
                                 timeout=180)
            out = run.stdout
            if glide:
                line = next((s for s in out.splitlines() if s.startswith("glide: lens ")), None)
                report("PASS" if line and run.returncode == 0 else "FAIL", "[height]",
                       line or "camheight.mts did not report a glide height")
                return
            m = re.search(r"median ([0-9.]+)", out)
            if m:
                med = float(m.group(1))
                if target is not None:
                    ok = 1.44 <= target <= 1.84 and target - .03 <= med <= target + .03
                    report("PASS" if ok else "FAIL", "[height]", f"lens median {med:.2f} m (chosen {target:.2f} m)")
                    return
                ok = 1.60 <= med <= 1.75
                report("PASS" if ok else "FAIL", "[height]", f"lens median {med:.2f} m (want about 1.65; "
                       "below 1.6 reads as a short walker)")
                return
            print("      (camheight.mts gave no median: node_modules missing? reading motion.ts instead)")
        except (OSError, subprocess.SubprocessError) as e:
            if glide:
                report("FAIL", "[height]", f"camheight.mts failed: {e}")
                return
            print(f"      (camheight.mts failed: {e}; reading motion.ts instead)")
    if glide:
        report("FAIL", "[height]", "scripts/camheight.mts is missing")
        return
    txt = read(root / "src" / "motion.ts")
    if target is not None and "WALK_LENS_HEIGHT" in txt:
        report("PASS" if 1.44 <= target <= 1.84 else "FAIL", "[height]",
               f"chosen lens height {target:.2f} m (WALK_LENS_HEIGHT must be 1.44 to 1.84 m)")
        return
    e = re.search(r"EYE_HEIGHT\s*=\s*(?:framing\.WALK_LENS_HEIGHT\s*===\s*undefined\s*\?\s*)?([0-9.]+)", txt)
    d = re.search(r"PHONE_DROP\s*=\s*([0-9.]+)", txt)
    if e and d:
        lens = float(e.group(1)) - float(d.group(1))
        ok = lens >= 1.60
        report("PASS" if ok else "FAIL", "[height]", f"nominal lens height {lens:.2f} m (EYE_HEIGHT {e.group(1)} - "
               f"PHONE_DROP {d.group(1)}); want about 1.65")
    else:
        report("WARN", "[height]", "couldn't find EYE_HEIGHT / PHONE_DROP; check the lens height by hand")


def check_glide(root, use_node):
    if not use_node:
        report("WARN", "[glide]", "run node scripts/glidecheck.mts to check the glide")
        return
    try:
        run = subprocess.run(["node", "scripts/glidecheck.mts"], cwd=root, capture_output=True, text=True, timeout=300)
    except (OSError, subprocess.SubprocessError) as e:
        report("FAIL", "[glide]", f"glidecheck.mts failed: {e}")
        return
    lines = run.stdout.strip().splitlines()
    if run.returncode == 0 and lines and lines[-1] == "PASS":
        report("PASS", "[glide]", "the glide passed all six checks")
    else:
        reason = next((s for s in run.stderr.splitlines() if "Error:" in s), None)
        report("FAIL", "[glide]", reason or (lines[-1] if lines else "glidecheck.mts failed"))


def check_concurrency(root):
    m = re.search(r"setConcurrency\(\s*(\d+)", read(root / "remotion.config.ts"))
    n = int(m.group(1)) if m else 1
    report("PASS", "[concurrency]", f"{n} Chrome tab(s) (remotion.config.ts). Every tab holds the whole scan in GPU "
           + ("memory: raise it there only if the card has room" if n <= 1 else
              "memory: go back to 1 if a render runs out of it or falls back to a software GPU"))


def check_review_props(root, engine="remotion"):
    if engine == "remotion":
        p = root / "tools" / "props_noaudio.json"
        ok = p.exists() and '"final"' in read(p)
        report("PASS" if ok else "WARN", "[review-1080]", "tools/props_noaudio.json renders final mode for review"
               if ok else "no tools/props_noaudio.json with mode final: review renders may go out as the soft Preview")
    share = next((n for n in ("share.py", "share.ps1") if (root / "tools" / n).exists()), None)
    report("PASS" if share else "WARN", "[send-cap]", f"tools/{share} present" if share
           else "no tools/share.py: share copies must stay under 30 MiB")


def check_sidechain(root):
    for f in src_files(root / "tools", {".ps1", ".py"}):
        t = read(f)
        if "sidechaincompress" in t and "apad" not in t:
            report("FAIL", "[sidechain-tail]", f"{f.relative_to(root).as_posix()} uses sidechaincompress without apad: "
                                               "the last ~150 ms goes silent")
            return
    report("PASS", "[sidechain-tail]", "every sidechaincompress has apad")


def check_secrets(root):
    pats = [re.compile(r"sk_[0-9a-f]{40,}"), re.compile(r"xi-api-key['\"]?\s*[:=]\s*['\"][A-Za-z0-9_]{20,}"),
            re.compile(r"ELEVENLABS_API_KEY\s*=\s*['\"]?[A-Za-z0-9_]{20,}")]
    found = []
    for f in src_files(root, TEXT_EXT):
        t = read(f)
        if any(p.search(t) for p in pats):
            found.append(f.relative_to(root).as_posix())  # never print the match itself
    if found:
        report("FAIL", "[elevenlabs]", "possible API key written in: " + ", ".join(found)
               + " (keys live only in User env vars)")
    else:
        report("PASS", "[elevenlabs]", "no API keys in project files")


def check_preview_copy(ply):
    """Only inspect the bounded header. A preview can be moved or linked under any filename."""
    if not ply.is_file():
        return False
    try:
        lines = scanin._header(ply) or ()
    except (OSError, scanin.ScanError):
        return False  # Missing files and incompatible headers are separate checks.
    if any(line.rstrip(b"\r\n") == scanin.PREVIEW_MARK.rstrip(b"\n") for line in lines):
        report("FAIL", "[preview-copy]", f"public/{ply.name} is a reduced preview copy. Restore the full scan before rendering.")
        return True
    return False


def check_scene(root):
    ply = root / "public" / "scene.ply"
    if not ply.exists():
        report("FAIL", "scene", "public/scene.ply missing (new_scan.py hard-links it)")
        return
    if check_preview_copy(ply):
        return
    st = ply.stat()
    note = "hard link" if st.st_nlink > 1 else "plain copy (a hard link saves the disk space)"
    report("PASS", "scene", f"public/scene.ply {st.st_size / 2**30:.2f} GiB, {note}")
    sj = read(root / "src" / "scene.json")
    m = re.search(r'"ply"\s*:\s*"([^"]+)"', sj)
    if m and Path(m.group(1)).exists():
        orig = Path(m.group(1))
        clean = orig.with_name(orig.stem + "_clean.ply")
        if clean.exists():
            if os.path.samefile(ply, clean):
                report("PASS", "[ply-copy]", f"public/scene.ply serves the cleaned scan ({clean.name})")
            elif os.path.samefile(ply, orig):
                report("WARN", "[ply-copy]", f"{clean.name} exists but public/scene.ply still links the original")
            else:
                report("WARN", "[ply-copy]", "public/scene.ply is neither the original nor the _clean PLY")
        elif not os.path.samefile(ply, orig):
            report("WARN", "[ply-copy]", "public/scene.ply isn't the PLY that scene.json names")
    if not sj:
        report("WARN", "scene", "no src/scene.json (older project layout, or not surveyed yet)")
    elif '"TODO' in sj:
        report("WARN", "scene", "src/scene.json still has the placeholder: run the Stage 1 survey")


def check_stops(root):
    t = read(root / "src" / "motion.ts")
    if re.search(r"Math\.sqrt\(\s*Math\.max\(\s*0\s*,\s*2\s*\*\s*DECEL", t) and "BRAKE_S" not in t:
        report("FAIL", "[stops]", "motion.ts stops with the old constant-decel speed loop: it reaches each stop still "
                                  "moving and freezes (2-4 m/s^2, 'robotic'). Ease out: v = v0*(1 - minJerk(tau)), BRAKE_S")
    elif "BRAKE_S" in t:
        report("PASS", "[stops]", "stops ease out (BRAKE_S)")
    else:
        report("WARN", "[stops]", "can't tell how motion.ts stops; check the lens acceleration with tools/turncheck.py")


def check_turns(root, glide):
    t = read(root / "src" / "motion.ts")
    # the film's turn cap: src/blocking.ts TURN_PEAK_DEG, or a number in motion.ts in a project made before that
    m = (re.search(r"^export const TURN_PEAK_DEG\s*=\s*([0-9.]+)", read(root / "src" / "blocking.ts"), re.M)
         or re.search(r"PEAK_PAN\s*=\s*([0-9.]+)\s*\*\s*DEG", t))
    peak = 30.0
    if m:
        peak = float(m.group(1))
        report("PASS" if peak <= 35 else "WARN", "[turn-speed]", f"PEAK_PAN {peak:g} deg/s"
               + ("" if peak <= 35 else " (a review found 42-60 too fast; 30 was accepted: the README "
                                         "should say why this film uses another cap)"))
    tl = root / "tools" / "out" / "timeline.json"
    tc = root / "tools" / "turncheck.py"
    if tl.exists() and tc.exists():
        try:
            out = subprocess.run([sys.executable, "-I", "tools/turncheck.py", str(tl)], cwd=root, capture_output=True,
                                 text=True, timeout=300).stdout
        except (OSError, subprocess.SubprocessError) as e:
            report("WARN", "[stops]", f"turncheck.py failed: {e}")
            return
        a = re.search(r"lens acceleration: max ([0-9.]+)", out)
        w = re.search(r"whole clip: peak angular speed ([0-9.]+)", out)
        if a:
            acc = float(a.group(1))
            if glide:
                report("PASS", "[stops]", f"glide: the lens changes speed by up to {acc:.2f} m/s^2 "
                       "(from GLIDE.ease or a sharp turn in the route)")
            else:
                report("PASS" if acc <= 1.0 else "FAIL", "[stops]", f"lens acceleration max {acc:.2f} m/s^2 (limit 1.0; "
                       "a hard stop or dolly-like lean reads as robotic)")
        if w:
            sp = float(w.group(1))
            report("PASS" if sp <= max(35, peak + 3) else "WARN", "[turn-speed]", f"turns peak at {sp:.1f} deg/s (yaw "
                   "and pitch, 0.5 s smoothing)")
    elif not tc.exists():
        report("WARN", "[turn-speed]", "no tools/turncheck.py: copy it from the skill's starter/tools")


def check_focus(root, engine="remotion"):
    if engine == "playcanvas":
        # PlayCanvas draws with its own splat renderer: depth of field is this adapter's edit to its splat shader
        w = read(root / "src" / "pc" / "app.ts") + read(root / "src" / "pc" / "splat-shader.ts")
        if not w:
            report("FAIL", "[focus]", "no src/pc/app.ts: the PlayCanvas page is missing")
            return
        w = w.replace("apertureFor", "apertureAngle")
    else:
        # the renderer: src/phone.ts (shared by the three.js engines), or src/Walkthrough.tsx in a project made
        # before the split
        w = read(root / "src" / "phone.ts") or read(root / "src" / "Walkthrough.tsx")
        if not w:
            report("FAIL", "[focus]", "no src/phone.ts (or src/Walkthrough.tsx): the renderer is missing")
            return
        if is_radix_project(root):
            w = w.replace("apertureFor", "apertureAngle")
    if "apertureAngle" not in w:
        return  # no depth of field in this project
    if "focusBand" not in w:
        report("WARN", "[focus-band]", "depth of field without a sharp zone: at strong blur only +-10% of the focus "
                                       "distance is sharp (an object OR its surround). Keep focusBand in src/phone.ts")
    m = read(root / "src" / "motion.ts")
    if "afdepth" not in m:
        report("WARN", "[focus]", "focus aims at subject points: with depth of field the center goes soft during turns. "
                                  "Use center autofocus (tools/afdepth.py)")
        return
    af, tl = root / "src" / "generated" / "afdepth.json", root / "tools" / "out" / "timeline.json"
    if not af.exists() or not tl.exists():
        report("WARN", "[focus]", "afdepth.json or the timeline is missing: export, run tools/afdepth.py, export again")
        return
    import json
    t = read_timeline(tl, "[focus]")
    if t is None:
        return
    a = json.loads(read(af))
    pf = t.get("perFrame", [])
    chk = round(sum(f["x"] + f["y"] + f["z"] for f in pf), 2)
    if a.get("frames", 0) == 0:
        report("WARN", "[focus]", "afdepth.json is the placeholder: run tools/afdepth.py once the walk is blocked")
    elif a["frames"] != len(pf) or abs(a.get("checksum", 0) - chk) >= 0.05:
        report("FAIL", "[focus]", "afdepth.json doesn't match the timeline (the camera changed): run "
                                  "export-timeline, tools/afdepth.py, export-timeline")
    else:
        report("PASS", "[focus]", f"center autofocus matches the timeline ({len(pf)} frames)")


def check_places(root, use_node, engine="remotion"):
    """A film of several places joined by portals (src/places.ts): its files, its blocking, and the crossing check."""
    import json
    if not (root / "src" / "places.ts").exists():
        return  # a project made before places and portals: one capture, nothing to check
    if not (root / "src" / "generated" / "floors.json").exists():
        report("FAIL", "[places]", "src/generated/floors.json is missing (src/places.ts imports it): write [] into it")
    b = read(root / "src" / "blocking.ts")
    lacking = [n for n in ("TURN_PEAK_DEG", "PORTAL_KEYS", "PORTAL_LOOK") if not re.search(rf"^export const {n}\b", b, re.M)]
    if lacking:
        report("FAIL", "[places]", "src/blocking.ts does not export " + ", ".join(lacking) + ": add them as in the "
               "skill's core/src/blocking.ts (30, [] and the placeholder look, or null, for a film of one place)")
    try:
        sj = json.loads(read(root / "src" / "scene.json"))
    except ValueError:
        return
    places, portals = sj.get("places", []), sj.get("portals", [])
    files = [("first place's sky", sj.get("sky"))]
    for place in [sj, *places]:
        added = place.get("added", [])
        if not isinstance(added, list) or not all(isinstance(f, str) and re.fullmatch(r"[\w-][\w.-]*\.ply", f, re.I) for f in added):
            report("FAIL", "[places]", "added must list PLY filenames in public/")
        else:
            files.extend(("added file", f) for f in added)
    for pl in places:
        files += [(f"place {pl.get('name', '?')}", pl.get("file")), (f"place {pl.get('name', '?')}'s sky", pl.get("sky"))]
    for _, name in files:
        if isinstance(name, str) and re.fullmatch(r"[\w-][\w.-]*\.ply", name, re.I):
            check_preview_copy(root / "public" / name)
    missing = [f"{what}: public/{f}" for what, f in files if f and not (root / "public" / f).exists()]
    for pl in places:
        if not pl.get("file"):
            missing.append(f"place {pl.get('name', '?')} has no \"file\"")
    if missing:
        report("FAIL", "[places]", "missing: " + "; ".join(missing) + " (tools/addplace.py hard-links a capture)")
    if not places and not portals:
        return
    if not missing:
        report("PASS", "[places]", f"{1 + len(places)} places, {len(portals)} portal(s); every capture is in public/")
    todo = [pl.get("name", "?") for pl in places if "TODO" in json.dumps(pl.get("room", {}))]
    if todo:
        report("WARN", "[places]", "not surveyed yet (scene.json still has the placeholder room frame): " + ", ".join(todo))
    # the sound: one per place, described in tools/audio_places.py
    if places:
        ap = root / "tools" / "audio_places.py"
        if not ap.exists() or not (root / "tools" / "placesound.py").exists():
            report("WARN", "[place-sound]", "tools/audio_places.py or tools/placesound.py is missing: a film of several "
                                            "places needs both for its sound (the skill's core/tools)")
        elif re.search(r"^PLACEHOLDER\s*=\s*True", read(ap), re.M):
            report("WARN", "[place-sound]", "tools/audio_places.py is still the starter's placeholder: every place "
                                            "sounds like an example. Write each place's own sound (Stage 3)")
        else:
            report("PASS", "[place-sound]", "tools/audio_places.py describes this film's places")
    # the portal draw leans on Spark internals: an exact version, and no teleporting
    if engine == "playcanvas" or is_radix_project(root):
        # PlayCanvas has its own exact pin below; Radix projects do not draw portals with Spark.
        ver, exact = "", True
    else:
        try:
            ver = json.loads(read(root / "package.json")).get("dependencies", {}).get("@sparkjsdev/spark", "")
        except ValueError:
            ver = ""
        exact = bool(re.fullmatch(r"\d+\.\d+\.\d+", ver))
        report("PASS" if exact else "FAIL", "[spark-pin]", f"@sparkjsdev/spark pinned to {ver}" if exact
               else f"@sparkjsdev/spark version '{ver}' is a range: the one-sided portal draw is written for exactly 2.4.0")
    tele = [f.relative_to(root).as_posix() for f in src_files(root / "src", {".ts", ".tsx"})
            if re.search(r"\.(updateTeleportation|animateLoopHook)\s*\(", read(f))]
    if tele:
        report("FAIL", "[pure-time]", "Spark's portal teleporting compares with the previous frame, and frames render "
               "out of order: remove it from " + ", ".join(tele))
    if len(portals) < len(places):
        report("FAIL", "[portal-through]", f"{len(places)} more place(s) but {len(portals)} portal(s): every place "
               "after the first needs the portal that leads to it (src/scene.json \"portals\")")
        return
    script = root / "scripts" / "portalcheck.mts"
    if not use_node or not script.exists():
        report("WARN", "[portal-through]", "the crossing check was not run (node scripts/portalcheck.mts)")
        return
    try:
        r = subprocess.run(["node", "scripts/portalcheck.mts"], cwd=root, capture_output=True, text=True, timeout=300)
    except (OSError, subprocess.SubprocessError) as e:
        report("WARN", "[portal-through]", f"portalcheck.mts failed to run: {e}")
        return
    fails = re.findall(r"FAIL: (.+)", r.stdout)
    if r.returncode == 0:
        through = re.findall(r"through at ([0-9.]+) s", r.stdout)
        report("PASS", "[portal-through]", "the lens goes through each ring once, well inside it and fully open (at "
               + ", ".join(through) + " s)")
    elif fails:
        report("FAIL", "[portal-through]", "; ".join(fails))
    else:
        report("FAIL", "[portal-through]", "portalcheck.mts stopped: " + (r.stderr.strip().splitlines() or ["?"])[-1])


def effect_expression(root):
    b = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*", "", read(root / "src" / "blocking.ts"))
    m = re.search(r"^export const EFFECTS\b[^=]*=\s*", b, re.M)
    if not m:
        return ""
    code = b[m.end():]
    if not code.startswith("["):
        return code.split(";", 1)[0].strip()
    depth = 0
    for k in range(len(code)):
        if code[k] == "[":
            depth += 1
        elif code[k] == "]":
            depth -= 1
            if depth == 0:
                return code[1:k].strip()
    return code


def has_fx(root):
    return (root / "src" / "fxState.ts").exists() and bool(effect_expression(root))


def ts_tokens(source):
    """A TypeScript file's words, strings and signs, without its comments."""
    token = r'''//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\w+|[^\s]'''
    return [t for t in re.findall(token, source) if not t.startswith(("//", "/*"))]


def literal_gfx(source):
    """Read inline GFX.items for --no-node. Leave computed entries for the live check."""
    tokens = ts_tokens(source)

    def members(start):
        # Split the immediate members, keeping nested arrays, objects and calls together.
        depth, begin = 0, start + 1
        for i in range(begin, len(tokens)):
            t = tokens[i]
            if depth == 0 and t in (",", "}", "]"):
                if begin < i:
                    yield tokens[begin:i], begin
                if t != ",":
                    return
                begin = i + 1
            elif t in ("[", "{", "("):
                depth += 1
            elif t in ("]", "}", ")"):
                depth -= 1

    def properties(start):
        return {part[0].strip("'\""): index + 2 for part, index in members(start)
                if len(part) >= 3 and part[1] == ":"}

    start = next((i for i in range(len(tokens)) if tokens[i:i + 3] == ["export", "const", "GFX"]), None)
    if start is None:
        raise ValueError("missing GFX declaration")
    init = tokens.index("=", start) + 1
    if tokens[init] != "{":
        raise ValueError("computed GFX")
    config = properties(init)
    items = config["items"]
    if tokens[items] != "[":
        raise ValueError("computed items")
    fit = tokens[config["fit"]] if "fit" in config else "false"
    computed = False
    for part, index in members(items):
        if part[0] != "{":
            computed = True
            continue
        fields = properties(index)
        kind = tokens[fields["kind"]] if "kind" in fields else ""
        if not kind.startswith(("'", '"')):
            computed = True
            continue
        design = None
        if "design" in fields:
            value = tokens[fields["design"]]
            if value.startswith(("'", '"')):
                design = value[1:-1]
            else:
                computed = True
        computed |= fit not in ("true", "false")
        yield kind[1:-1], design, fit == "true"
    if computed:
        raise ValueError("computed graphics")


def check_graphics_scope(root, use_node, engine):
    if engine != "playcanvas" and is_radix_project(root):
        return
    src = read(root / "src" / "gfxItems.ts")
    if not src:
        return
    originals = Path(__file__).resolve().parents[1] / "core/src/originalDesigns.json"
    defaults = {item["kind"]: item["id"] for item in json.loads(originals.read_bytes())}
    items = None
    if use_node:
        query = """import { GFX } from './src/gfxItems.ts';
            console.log(JSON.stringify(GFX.items.map(it => [it.kind, it.design, GFX.fit === true])))"""
        try:
            run = subprocess.run(["node", "--input-type=module", "-e", query], cwd=root, capture_output=True,
                                 text=True, timeout=30, check=True)
            items = json.loads(run.stdout.splitlines()[-1])
        except (OSError, subprocess.SubprocessError, ValueError, IndexError):
            pass
    try:
        for kind, design, fit in items if items is not None else literal_gfx(src):
            if fit or kind not in defaults or (design is not None and design != defaults[kind]):
                report("FAIL", "[gfx]", f"graphics kind {kind} (and the fitting layer) needs the Radix engine in Remotion or HyperFrames")
                return
    except (KeyError, IndexError, ValueError):
        if use_node:
            report("FAIL", "[gfx]", "could not load GFX.items. Check the imports in src/gfxItems.ts")
        else:
            report("WARN", "[gfx]", "omit --no-node to check computed graphics in src/gfxItems.ts")


SCREEN_PROBE = "public/screens/clip/00000.jpg"  # a frame as tools/screenframes.py writes it
LOGO_PROBE = "public/logos/logo.png"  # a logo as gfx-add --logo copies it


def media_ignored(root, probe):
    """True when git ignores the probe's folder in this project, the user's own files; outside a git repository, when
    .gitignore has a line that ignores public/ or public/<folder>/ (and no later line takes it back)."""
    ignores = {f"{lead}{path}{tail}" for lead in ("", "/") for path in ("public", "/".join(probe.split("/")[:2]))
               for tail in ("", "/", "/*", "/**")}
    try:
        inside = subprocess.run(["git", "rev-parse", "--is-inside-work-tree"], cwd=root, capture_output=True, text=True,
                                timeout=15)
        if inside.returncode == 0 and inside.stdout.strip() == "true":
            res = subprocess.run(["git", "check-ignore", "-q", "--no-index", probe], cwd=root,
                                 capture_output=True, timeout=15)
            if res.returncode in (0, 1):
                return res.returncode == 0
    except (OSError, subprocess.SubprocessError):
        pass
    ignored = False
    for line in read(root / ".gitignore").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and line.lstrip("!") in ignores:
            ignored = not line.startswith("!")
    return ignored


def check_screens(root):
    """A screen's frames (public/screens/, tools/screenframes.py) are the user's own footage: never committed."""
    uses = (root / "public" / "screens").is_dir() or re.search(r"""\bkind\s*:\s*["']screen["']""",
                                                                read(root / "src" / "gfxItems.ts"))
    if media_ignored(root, SCREEN_PROBE):
        if uses:
            report("PASS", "[screens]", "public/screens/ is git-ignored: the user's footage stays out of the repository")
    elif uses:
        report("FAIL", "[screens]", "public/screens/ must be git-ignored: the user's footage never goes in the repository")
    else:
        report("WARN", "[screens]", "public/screens/ is not git-ignored: add /public/screens/ to .gitignore before "
                                    "adding a screen (the user's footage never goes in the repository)")


def check_logos(root):
    """A figure's logo (public/logos/, gfx-add --logo) is the user's own picture: never committed. A folder of that name
    in a film that forms no logo may be anything: a warning."""
    tokens = ts_tokens(read(root / "src" / "gfxItems.ts"))
    uses = any(t.strip("'\"") == "logo" and after == ":" for t, after in zip(tokens, tokens[1:]))
    if not uses and not (root / "public" / "logos").is_dir():
        return
    if media_ignored(root, LOGO_PROBE):
        report("PASS", "[logos]", "public/logos/ is git-ignored: the user's logo stays out of the repository")
    elif not uses:
        report("WARN", "[logos]", "public/logos/ is not git-ignored: if it holds a logo that must stay private, add "
                                  "/public/logos/ to .gitignore")
    else:
        report("FAIL", "[logos]", "public/logos/ must be git-ignored: the user's logo never goes in the repository")


def needs_radix_fx(root, use_node):
    expression = effect_expression(root)
    if not expression:
        return False
    if use_node:
        # Read the actual cues as well as literal lists (authors can import, spread or compose them).
        query = """import { EFFECTS } from './src/blocking.ts';
            process.exit(EFFECTS.some(it => ['pattern','morph','grade'].includes(it.kind)) ? 42 : 0)"""
        try:
            result = subprocess.run(["node", "--input-type=module", "-e", query], cwd=root,
                                    capture_output=True, timeout=30)
            if result.returncode in (0, 42):
                return result.returncode == 42
        except (OSError, subprocess.SubprocessError):
            pass
    return bool(re.search(r"""\bkind\s*:\s*["'](?:pattern|morph|grade)["']""", expression))


def check_fx(root, use_node, engine="remotion"):
    """Effects (src/blocking.ts EFFECTS, src/fxMath.ts): the cues against the walk, the metering pass, the engine."""
    if (engine == "playcanvas" or not is_radix_project(root)) and needs_radix_fx(root, use_node):
        report("FAIL", "[fx]", "pattern, morph and grade effects need the Radix engine")
        return
    if not (root / "src" / "fxState.ts").exists():
        return  # a project made before effects: nothing to check
    b = read(root / "src" / "blocking.ts")
    lacking = [n for n in ("EFFECTS", "FX_LOOK") if not re.search(rf"^export const {n}\b", b, re.M)]
    if lacking:
        report("FAIL", "[fx-exports]", "src/blocking.ts does not export " + ", ".join(lacking) + " (src/fxState.ts "
               "imports them): add `export const EFFECTS: FxCue[] = [];` and FX_LOOK as in the skill's "
               "core/src/blocking.ts")
        return
    if not has_fx(root):
        return
    if engine == "remotion":
        comp = read(root / "src" / "Composition.tsx")
        meter = re.search(r'id="Meter".*?/>', comp, re.S)
        if meter and "noFx" not in meter.group(0):
            report("FAIL", "[fx-meter]", "the Meter composition renders the effects: the phone's auto-exposure would lift "
                   "a night back up and its white balance take the blue out of snow. Give it debug: { noFx: true } "
                   "(the skill's adapters/remotion/src/Composition.tsx)")
    script = root / "scripts" / "fxcheck.mts"
    if not use_node or not script.exists():
        report("WARN", "[fx]", "the effects check was not run (node scripts/fxcheck.mts)")
        return
    try:
        r = subprocess.run(["node", "scripts/fxcheck.mts"], cwd=root, capture_output=True, text=True, timeout=300)
    except (OSError, subprocess.SubprocessError) as e:
        report("WARN", "[fx]", f"fxcheck.mts failed to run: {e}")
        return
    fails = re.findall(r"^FAIL +(EFFECTS.+)", r.stdout, re.M)
    for w in re.findall(r"^WARN +(.+)", r.stdout, re.M):
        report("WARN", "[fx]", w)
    if r.returncode == 0:
        n = len(re.findall(r"^INFO +EFFECTS\[\d+\] \w+ \([^)]*\): at work", r.stdout, re.M))
        report("PASS", "[fx]", f"{n} effect(s) start inside the film and have what they need. Before a full render: "
               "stills of each (debug.shots), and one with every effect idle that matches debug.noGlow ([glow-key])")
    elif fails:
        report("FAIL", "[fx]", "; ".join(fails))
    else:
        lines = r.stderr.strip().splitlines() or ["?"]
        report("FAIL", "[fx]", "fxcheck.mts stopped: " + next((l.strip() for l in lines if "Error:" in l), lines[-1]))


def check_leftovers(root):
    marker = root / ".forked_from"
    if not marker.exists():
        return
    old = marker.read_text(encoding="utf-8").strip().split("\n")[0]
    name = Path(old).name.lower()
    if not name:
        return
    if name == "core" and (Path(old) / "TOOLS.md").exists():
        return  # made from the skill's starter, whose tools name their outputs after the project folder
    hits = []
    for f in src_files(root / "tools", {".py", ".ps1"}):
        if re.search(rf"\b{re.escape(name)}_", read(f), re.I):
            hits.append(f.relative_to(root).as_posix())
    if hits:
        report("WARN", "fork", f"output names still say '{name}_' in: " + ", ".join(hits))


def hf_render_scripts(root):
    """Scripts that call `hyperframes render`: (name, their non-comment lines)."""
    for f in src_files(root, SCRIPT_EXT):
        code = script_code(f)
        # "hyperframes render" on a command line, or the same two words in a Python list of arguments
        if re.search(r"hyperframes\W+render\b", code):
            yield f.relative_to(root).as_posix(), code


def check_hyperframes(root):
    import json
    app = read(root / "src" / "hf" / "app.ts")
    scripts = list(hf_render_scripts(root))
    radix = is_radix_project(root)

    # the page must have its real timers back: Spark, and Radix on WebGL2, poll the GPU with them before they can sort
    if radix and "originalSetTimeout" in app:
        report("PASS", "[hf-timers]", "src/hf/app.ts restores the real timers")
    elif radix:
        report("WARN", "[hf-timers]", "src/hf/app.ts doesn't restore the real timers: without WebGPU a render stops "
                                      "after its first frame. Run the skill's tools/engine_sync.py")
    elif "originalSetTimeout" in app and "lastSortTime" in app:
        report("PASS", "[hf-timers]", "src/hf/app.ts restores the real timers and clears Spark's sort clock")
    else:
        report("FAIL", "[hf-timers]", "src/hf/app.ts doesn't restore the real timers (__HF_VIRTUAL_TIME__.original*) "
                                      "or clear spark.lastSortTime: the sort wait hangs the render")

    # a software renderer is slow and not bit-exact; --start/--end fall back to it without saying so
    if not scripts:
        report("WARN", "[hf-gpu]", "no script calls `hyperframes render`: copy tools/hf_render.py from the skill's "
                                   "hyperframes adapter")
    else:
        no_gpu = [n for n, t in scripts if "--browser-gpu" not in t]
        ranged = [n for n, t in scripts if re.search(r"--(start|end)\b", t)]
        if no_gpu:
            report("FAIL", "[hf-gpu]", "`hyperframes render` without --browser-gpu in: " + ", ".join(no_gpu))
        if ranged:
            report("FAIL", "[hf-gpu]", "--start/--end in: " + ", ".join(ranged) + ". They fall back to software "
                   "rendering; render a short track instead (tools/hf_render.py --frames a-b)")
        if not no_gpu and not ranged:
            report("PASS", "[hf-gpu]", "renders force the hardware GPU and never use --start/--end")
    if radix:
        if "allowSoftwareGpu" not in app or "onGpu" not in app:
            report("FAIL", "[hf-gpu]", "src/hf/app.ts no longer stops on a software GPU through onGpu")
    elif "allowSoftwareGpu" not in app:
        report("FAIL", "[hf-gpu]", "src/hf/app.ts no longer stops on a software WebGL renderer")
    log = root / "tools" / "out" / "hf_render.log"
    if radix:
        gpus = (re.findall(r"\[splat\] gpu: (webgpu|webgl2), software=(true|false), adapter=([^\r\n]+)", read(log))
                if log.exists() else [])
        if gpus:
            soft = any(sw == "true" or re.search(r"swiftshader|llvmpipe|software|basic render", ad, re.I)
                       for _, sw, ad in gpus)
            report("FAIL" if soft else "PASS", "[hf-gpu]", "the last render ran on a software renderer" if soft
                   else "the last render ran on the hardware GPU")
        else:
            report("WARN", "[hf-gpu]", "no render log yet (tools/out/hf_render.log): the GPU is checked at the first render")
    else:
        seen = re.findall(r"\[splat\] gl renderer: (.+)", read(log)) if log.exists() else []
        if seen:
            soft = any(re.search(r"swiftshader|llvmpipe|software|basic render", g, re.I) for g in seen)
            report("FAIL" if soft else "PASS", "[hf-gpu]", "the last render ran on a software renderer" if soft
                   else "the last render ran on the hardware GPU")
        else:
            report("WARN", "[hf-gpu]", "no render log yet (tools/out/hf_render.log): the GPU is checked at the first render")

    if scripts:
        told = [n for n, t in scripts if "HYPERFRAMES_NO_TELEMETRY" not in t]
        report("FAIL" if told else "PASS", "[hf-telemetry]", ("`hyperframes render` without "
               "HYPERFRAMES_NO_TELEMETRY=1 in: " + ", ".join(told)) if told
               else "render scripts turn HyperFrames' telemetry off")

    # the timer and seek internals the adapter leans on are not a public API
    try:
        ver = json.loads(read(root / "package.json")).get("dependencies", {}).get("hyperframes", "")
    except ValueError:
        ver = ""
    exact = bool(re.fullmatch(r"\d+\.\d+\.\d+", ver))
    report("PASS" if exact else "WARN", "[hf-pin]", f"hyperframes pinned to {ver}" if exact
           else f"hyperframes version '{ver}' is not exact: pin it, and re-run the checks in ENGINE.md when it changes")

    # BT.709 in the stream, as every other master
    # (the Python render script takes the tag from tools/ff.py: ff.BSF)
    tagged = lambda t: "h264_metadata" in t or ("ff.BSF" in t and "h264_metadata" in read(root / "tools" / "ff.py"))
    if scripts and not any(tagged(t) for _, t in scripts):
        report("WARN", "[tags]", "render scripts don't write BT.709 into the H.264 stream (h264_metadata)")

    # the track the page draws must be the walk the checks measured
    tr, tl = root / "tools" / "out" / "track.json", root / "tools" / "out" / "timeline.json"
    if not tr.exists() or not tl.exists():
        report("WARN", "[hf-track]", "no track or timeline yet: node scripts/export-timeline.mts, then "
                                     "node scripts/export-track.mts (tools/hf_render.py exports the track itself)")
        return
    l = read_timeline(tl, "[hf-track]")
    if l is None:
        return
    t = json.loads(read(tr))
    pf = l.get("perFrame", [])
    chk = round(sum(f["x"] + f["y"] + f["z"] for f in pf), 2)
    if abs(t.get("checksum", 0) - chk) >= 0.05:
        report("FAIL", "[hf-track]", "tools/out/track.json is not the walk in the timeline (the camera changed, or it "
                                     "is another project's walk): run node scripts/export-track.mts")
    else:
        report("PASS", "[hf-track]", f"the track matches the timeline ({t.get('frameCount', 0)} of {len(pf)} frames)")


def playcanvas_sky_background(root, use_node):
    blocking = read(root / "src" / "blocking.ts")
    if "BACKGROUND" not in blocking:
        return False
    if use_node:
        # Read the live export even when no track has been written or the author used a named color.
        probe = "import * as b from './src/blocking.ts'; console.log(Boolean(b.BACKGROUND?.sky))"
        try:
            run = subprocess.run(["node", "--input-type=module", "-e", probe], cwd=root,
                                 capture_output=True, text=True, check=True, timeout=90)
            return run.stdout.strip().splitlines()[-1:] == ["true"]
        except (OSError, subprocess.SubprocessError) as error:
            report("FAIL", "[pc-background]", f"could not read BACKGROUND from src/blocking.ts: {error}")
            return False
    # With --no-node, recognize the literal written by the starter and the review window.
    code = re.sub(r"//[^\n]*|/\*.*?\*/", "", blocking, flags=re.S)
    return bool(re.search(r"""\bexport\s+const\s+BACKGROUND\b[^=]*=\s*\{\s*["']?sky["']?\s*:""", code))


def check_playcanvas(root, dof="splat", width=1920, height=1080, use_node=True, shape="16:9"):
    import json
    app = read(root / "src" / "pc" / "app.ts")
    shader = read(root / "src" / "pc" / "splat-shader.ts")
    values = read(root / "src" / "pc" / "phone-values.ts")
    shape_src = read(root / "src" / "shape.ts")
    driver = read(root / "scripts" / "pc-render.mts")
    code = "\n".join(ln for ln in app.splitlines() if not ln.lstrip().startswith(("//", "*", "/*")))
    if not app or not driver:
        report("FAIL", "[pc-pin]", "src/pc/app.ts or scripts/pc-render.mts is missing: copy the skill's playcanvas adapter")
        return

    # the renderer is the engine here: a version range can change the picture, and the adapter edits its shader text
    try:
        deps = json.loads(read(root / "package.json")).get("dependencies", {})
    except ValueError:
        deps = {}
    exact = lambda v: bool(re.fullmatch(r"\d+\.\d+\.\d+", v or ""))
    ver = deps.get("playcanvas", "")
    if not exact(ver):
        report("FAIL", "[pc-pin]", f"playcanvas version '{ver}' is not exact: pin it. Its splat renderer draws the "
                                   "picture, and this adapter edits its shader and reads its sort state")
    else:
        inst = root / "node_modules" / "playcanvas" / "package.json"
        got = json.loads(read(inst)).get("version", "") if inst.exists() else ""
        if got and got != ver:
            report("FAIL", "[pc-pin]", f"playcanvas {got} is installed but {ver} is pinned: run python -I "
                                       f'<skill>/tools/deps.py install "{root}" (or npm ci, in a project with its '
                                       "own packages)")
        else:
            report("PASS", "[pc-pin]", f"playcanvas pinned to {ver}" + ("" if got else " (not installed yet: <skill>/tools/deps.py install)"))
    pv = deps.get("puppeteer", "")
    report("PASS" if exact(pv) else "WARN", "[pc-pin]", f"puppeteer pinned to {pv} (it brings the headless Chrome)"
           if exact(pv) else f"puppeteer version '{pv}' is not exact: it decides which Chrome renders")

    # the sort: CPU, forced for every frame, and waited for
    cpu = "gs.renderer = pc.GSPLAT_RENDERER_RASTER_CPU_SORT" in code
    other = re.search(r"GSPLAT_RENDERER_(RASTER_GPU_SORT|AUTO|COMPUTE\w*)", code)
    forced = "sortNeeded = true" in code and "sortSettled(" in code and "sortGaveUp" in code
    if cpu and not other and forced:
        report("PASS", "[pc-sort]", "CPU sort, a new sort forced for every frame, and the frame waits for it")
    else:
        why = ("the page does not select the CPU sort" if not cpu else "the page names another splat renderer"
               if other else "the page no longer forces a sort per frame and waits for it")
        report("FAIL", "[pc-sort]", why + ": PlayCanvas's GPU sort does not repeat, and its CPU sort answers a "
                                          "frame late and skips small moves")
    if "pc-sort" not in driver or "unsettled" not in driver:
        report("FAIL", "[pc-sort]", "scripts/pc-render.mts no longer refuses a render with unsettled sorts")

    # settings that make a frame depend on nothing but its number, and keep the scan's colors
    want = [("gs.dataFormat = pc.GSPLATDATA_LARGE", "the large data format (the compact one quantizes the scan)"),
            ("gs.colorUpdateAngle = 0", "colorUpdateAngle 0 (view-dependent color refreshed on every move)"),
            ("gs.splatBudget = 0", "no splat budget"), ("gs.stochastic = false", "no stochastic transparency")]
    miss = [why for needle, why in want if needle not in code]
    report("FAIL" if miss else "PASS", "[pc-settings]", ("missing in src/pc/app.ts: " + "; ".join(miss)) if miss
           else "large data format, colors refreshed every move, no budget, no dithering")
    tm = set(re.findall(r"TONEMAP_(\w+)", code))
    if tm == {"NONE"} and "toneMapping: pc.TONEMAP_NONE" in code:
        report("PASS", "[pc-gamma]", "tone mapping off: splats keep the scan's colors and blend gamma-encoded")
    else:
        report("FAIL", "[pc-gamma]", "the reference camera must render with TONEMAP_NONE (found: "
               + (", ".join(sorted(tm)) or "none set") + "): any tone curve changes every color of the scan")

    # the splat radius cap must scale with the output short side min(width, height) / 1080
    short_cap = ("maxSplatRadius(width, height)" in code and "min(1024.0," in shader
                 and ("Math.min(width, height) / 1080" in (values + shape_src)))
    legacy_cap = ("width / 1920" in values and "min(1024.0," in shader and "maxSplatRadius(width)" in code)
    if short_cap:
        report("PASS", "[pc-radius]", "the splat radius cap scales with the short side (512 * min(width, height) / 1080)")
    elif legacy_cap and shape == "16:9":
        report("PASS", "[pc-radius]", "the splat radius cap scales with the output width (512 * width / 1920)")
    else:
        report("FAIL", "[pc-radius]", "the splat radius cap no longer scales with the short side (512 * min(width, height) / 1080): "
                                      "PlayCanvas's own cap is a fixed 1024 px, which shrinks near splats above 4K")
    stock = []
    for f in src_files(root, SCRIPT_EXT):
        if f.stem == "pc_render":
            continue
        if re.search(r"""(-Cap|--cap)["',\s]+stock""", script_code(f)):
            stock.append(f.relative_to(root).as_posix())
    if stock:
        report("WARN", "[pc-radius]", "renders with PlayCanvas's fixed 1024 px cap in: " + ", ".join(stock))

    # hardware GPU: the page stops on a software renderer, and the last render says what it ran on
    if "allowSoftwareGpu" not in app or "software" not in driver:
        report("FAIL", "[pc-gpu]", "the page or the render script no longer stops on a software WebGL renderer")
    log = read(root / "tools" / "out" / "pc_render.log")
    seen = re.findall(r"\[splat\] gl renderer: (.+)", log)
    if not seen:
        report("WARN", "[pc-gpu]", "no render log yet (tools/out/pc_render.log): the GPU is checked at the first render")
    else:
        soft = any(re.search(r"swiftshader|llvmpipe|software|basic render", g, re.I) for g in seen)
        report("FAIL" if soft else "PASS", "[pc-gpu]", "the last render ran on a software renderer" if soft
               else "the last render ran on the hardware GPU")
        m = re.search(r"\[pc-render\] (\{.+\})", log)
        if m:
            try:
                info = json.loads(m.group(1)).get("info", {})
            except ValueError:
                info = {}
            bad = [f"{k} = {info.get(k)}" for k, v in (("sorter", "cpu"), ("dataFormat", "large"), ("toneMapping", "none"),
                                                        ("colorUpdateAngle", 0), ("device", "webgl2"))
                   if info.get(k) != v]
            if exact(ver) and info.get("engine") != f"playcanvas {ver}":
                bad.append(f"engine = {info.get('engine')}")
            report("FAIL" if bad else "PASS", "[pc-settings]", ("the last render reported " + ", ".join(bad)) if bad
                   else f"the last render reported: {info.get('engine')}, CPU sort, large format, no tone mapping")
        elif "[pc-render] FAILED" in log:
            report("WARN", "[pc-sort]", "the last render failed its checks and was not kept (tools/out/pc_render.log)")

    # BT.709 in the stream, as every other master
    if "h264_metadata" not in driver:
        report("WARN", "[tags]", "scripts/pc-render.mts doesn't write BT.709 into the H.264 stream (h264_metadata)")

    try:
        sj = json.loads(read(root / "src" / "scene.json"))
    except ValueError:
        sj = {}
    places, portals = sj.get("places", []), sj.get("portals", [])
    if any(p.get("added") for p in [sj, *places]):
        report("FAIL", "[pc-fx]", "added files and builtSnow need Remotion or HyperFrames")
    more = places or portals
    if more:
        reason = None
        if len(places) != 1:
            reason = f"expected two places, got {len(places) + 1}"
        elif len(portals) != 1:
            reason = f"expected one portal link, got {len(portals)}"
        elif any(p.get("sky") for p in [sj, *places]):
            reason = "sky files in a portal film are outside the supported scope"
        elif dof != "splat":
            reason = f"--dof {dof} in a portal film requires --dof splat"
        elif not (0 < width and 0 < height and max(width, height) <= 7680 and min(width, height) <= 4320):
            reason = f"--width {width} --height {height} exceeds the portal size range (up to 7680x4320 / 4320x7680)"
        elif "portalScope(" not in app or not (root / "scripts" / "pc-portal-check.mts").is_file():
            reason = "this project needs the portal-capable PlayCanvas page and its scope check"
        elif not use_node:
            reason = "omit --no-node to check the portal look, effects and graphics"
        else:
            try:
                run = subprocess.run(["node", "scripts/pc-portal-check.mts", dof, str(width), str(height)],
                                     cwd=root, capture_output=True, text=True, timeout=90)
                if run.returncode:
                    reason = run.stderr.strip().removeprefix("[pc-places] ") or "the portal scope check failed"
            except (OSError, subprocess.SubprocessError) as error:
                reason = f"could not check the portal configuration: {error}"
        report("FAIL" if reason else "PASS", "[pc-places]", reason or "two captures, one starter ring, per-splat depth of field")
    # a sky file is drawn with its capture: a project made before the adapter drew it has a page that stops on it
    # (or, given another project's track, a black sky)
    if sj.get("sky") and not more:
        if "pc-sky" not in app or "pc-sky" not in driver:
            report("FAIL", "[pc-sky]", f"src/scene.json has a sky file (public/{sj['sky']}) and this project's "
                   "src/pc/app.ts or scripts/pc-render.mts does not draw one: copy both from the skill's playcanvas "
                   "adapter")
        else:
            m = re.search(r"\[pc-render\] (\{.+\})", read(root / "tools" / "out" / "pc_render.log"))
            try:
                info = json.loads(m.group(1)).get("info", {}) if m else None
            except ValueError:
                info = None
            if info is not None and not info.get("skySplats"):
                report("WARN", "[pc-sky]", f"the last render did not draw the sky file (public/{sj['sky']}): export "
                       "the track again (tools/pc_render.py does) so it names the sky")
            else:
                report("PASS", "[pc-sky]", f"the page draws the sky file public/{sj['sky']} with the capture"
                       + (f" (last render: {info['skySplats']} sky splats)" if info else ""))
    if "fxScope(" not in app or not (root / "scripts" / "pc-fx-check.mts").is_file():
        report("FAIL", "[pc-fx]", "this project needs the effects-capable PlayCanvas page and its scope check")
    elif has_fx(root):
        reason = None
        if not use_node:
            reason = "omit --no-node to check the effects scope, graphics and portal interaction"
        else:
            try:
                run = subprocess.run(["node", "scripts/pc-fx-check.mts", dof, str(width), str(height)],
                                     cwd=root, capture_output=True, text=True, timeout=90)
                if run.returncode:
                    reason = run.stderr.strip().removeprefix("[pc-fx] ") or "the effects scope check failed"
            except (OSError, subprocess.SubprocessError) as error:
                reason = f"could not check the effects configuration: {error}"
        report("FAIL" if reason else "PASS", "[pc-fx]", reason or f"one-place effects within PlayCanvas scope (--dof {dof}, {width}x{height})")

    # the track the page draws must be the walk the checks measured
    tr, tl = root / "tools" / "out" / "track.json", root / "tools" / "out" / "timeline.json"
    t = json.loads(read(tr)) if tr.exists() else {}
    if "sky" in (t.get("background") or {}) or playcanvas_sky_background(root, use_node):
        report("FAIL", "[pc-background]", "this engine draws a flat background only: BACKGROUND.sky needs the remotion or hyperframes engine")
    if not tr.exists() or not tl.exists():
        report("WARN", "[engine-track]", "no track or timeline yet: node scripts/export-timeline.mts, then "
                                         "node scripts/export-track.mts (tools/pc_render.py exports the track itself)")
        return
    l = read_timeline(tl, "[engine-track]")
    if l is None:
        return
    pf = l.get("perFrame", [])
    chk = round(sum(f["x"] + f["y"] + f["z"] for f in pf), 2)
    if abs(t.get("checksum", 0) - chk) >= 0.05:
        report("FAIL", "[engine-track]", "tools/out/track.json is not the walk in the timeline (the camera changed, or "
                                         "it is another project's walk): run node scripts/export-track.mts")
    else:
        report("PASS", "[engine-track]", f"the track matches the timeline ({t.get('frameCount', 0)} of {len(pf)} frames)")


def check_remotion(root):
    wt = read(root / "src" / "Walkthrough.tsx")
    cfg = read(root / "remotion.config.ts")
    radix = is_radix_project(root)
    if not wt:
        report("FAIL", "[rm-gpu]", "src/Walkthrough.tsx is missing: copy it from the skill's remotion adapter")
        return
    if radix:
        if "allowSoftwareGpu" in wt and "onGpu" in wt:
            report("PASS", "[rm-gpu]", "src/Walkthrough.tsx stops on a software GPU (unless allowSoftwareGpu is set)")
        else:
            report("FAIL", "[rm-gpu]", "src/Walkthrough.tsx no longer stops on a software GPU through onGpu: copy it from "
                                       "the skill's remotion adapter")
    elif "allowSoftwareGpu" in wt and "onWebGl" in wt:
        report("PASS", "[rm-gpu]", "src/Walkthrough.tsx stops on a software WebGL renderer (unless allowSoftwareGpu is set)")
    else:
        report("FAIL", "[rm-gpu]", "src/Walkthrough.tsx no longer stops on a software WebGL renderer: copy it from "
                                   "the skill's remotion adapter")
    if re.search(r'setChromiumOpenGlRenderer\(\s*["\']angle["\']\s*\)', cfg):
        report("PASS", "[rm-gpu]", "remotion.config.ts requests ANGLE GPU rendering")
    else:
        report("WARN", "[rm-gpu]", "remotion.config.ts does not set setChromiumOpenGlRenderer(\"angle\")")
    if radix:
        report("PASS", "[rm-sort]", "Radix sorts inside each frame and renderFrame waits for completion")
    elif "sortGaveUp" in wt and not re.search(r"\(\s*e\.portals\b[^)]*\)\s*&&\s*e\.sortGaveUp", wt):
        report("PASS", "[rm-sort]", "src/Walkthrough.tsx stops the render whenever a splat sort does not settle")
    else:
        report("FAIL", "[rm-sort]", "src/Walkthrough.tsx does not stop on every unsettled splat sort: copy it from "
                                    "the skill's remotion adapter")


def check_disk(root, min_gib=10.0):
    """Free space on the project's drive: an engine install, renders, lossless frames and high-resolution masters
    take several GB per film, and a render that runs out of space fails late."""
    import shutil
    free = shutil.disk_usage(root).free / 2**30
    if free < min_gib:
        report("WARN", "[disk]", f"{free:.1f} GiB free on the project's drive; a film needs several GB (renders, "
                                 f"lossless frames, 4K+ masters). Free some space before the next render")
    else:
        report("PASS", "[disk]", f"{free:.0f} GiB free on the project's drive")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project")
    ap.add_argument("--no-node", action="store_true")
    ap.add_argument("--dof", choices=["splat", "post", "off"], default="splat", help="PlayCanvas render depth of field")
    ap.add_argument("--res", help="PlayCanvas named size tier (meter, preview, 1080p, 4K, 6K, 8K) for the project shape")
    ap.add_argument("--width", type=int, default=None, help="PlayCanvas output width (default from project shape)")
    ap.add_argument("--height", type=int, default=None, help="PlayCanvas output height (default from project shape)")
    args = ap.parse_args()
    root = Path(args.project).resolve()
    engine = ("hyperframes" if (root / "scripts" / "hf-build.mts").exists()
              else "playcanvas" if (root / "scripts" / "pc-render.mts").exists()
              else "remotion" if (root / "remotion.config.ts").exists() else None)
    if not engine:
        sys.exit(f"{root} doesn't look like a splat-walkthrough project (no remotion.config.ts, scripts/hf-build.mts "
                 "or scripts/pc-render.mts)")
    print(f"preflight {root}\n")
    shape = check_shape(root, engine)
    if engine != "playcanvas":  # Radix and Spark cap; PlayCanvas has its own ([pc-radius])
        check_pixel_radius(root, shape)
    if engine == "remotion":
        check_colorspace(root)
    glide = film_move(root) == "glide"
    check_height(root, not args.no_node, glide)
    if glide:
        check_glide(root, not args.no_node)
    if engine == "remotion":
        check_concurrency(root)
    check_review_props(root, engine)
    check_sidechain(root)
    check_secrets(root)
    check_scene(root)
    check_stops(root)
    check_turns(root, glide)
    check_focus(root, engine)
    check_places(root, not args.no_node, engine)
    check_graphics_scope(root, not args.no_node, engine)
    check_screens(root)
    check_logos(root)
    check_fx(root, not args.no_node, engine)
    check_leftovers(root)
    check_disk(root)
    if engine == "remotion":
        check_remotion(root)
    if engine == "hyperframes":
        check_hyperframes(root)
    if engine == "playcanvas":
        pc_w, pc_h = resolve_playcanvas_size(shape, args.res, args.width, args.height)
        check_playcanvas(root, args.dof, pc_w, pc_h, not args.no_node, shape)
    verdict = "FAIL" if "FAIL" in results else "PASS"
    print(f"\n{verdict}  ({results.count('FAIL')} fail, {results.count('WARN')} warn)")
    sys.exit(1 if verdict == "FAIL" else 0)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="backslashreplace")
        except (AttributeError, ValueError):
            pass
    main()

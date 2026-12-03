"""Make a new scan project from the skill's capture-free starting code, or from another project with --from:
code and small configs only (no renders, audio, voice takes or tool outputs), the scan hard-linked as
public/scene.ply, a neutral src/scene.json and src/generated/ placeholders, a README skeleton and STATE.md. Prints the
scene-specific files to rewrite.
The starting code is <skill>/core (the walker, the phone camera, the camera track, sound, voice, checks and
delivery: the same for every engine) with one engine adapter laid over it (<skill>/adapters/<engine>: how that
engine draws the frames and encodes the video).
Runs on Windows, macOS and Linux.

usage: python -I new_scan.py --name <scan> --ply <path/to/scan.ply> [--engine remotion|hyperframes|playcanvas]
                             [--shape 16:9|9:16|1:1|4:5] [--parent <folder>] [--install] [--from <project folder>]
                             [--tts-venv <folder>]
  --name      folder name and output prefix (letters, digits, - and _), e.g. kitchen -> out/kitchen_master_v1.mp4
  --ply       the capture; it is hard-linked, so it must be on the same volume (drive) as the new project
  --engine    the video engine that renders the project: remotion (default), hyperframes or playcanvas. A project
              has one; ENGINE.md in the new project lists its render commands
  --shape     output aspect ratio: 16:9 (widescreen, default), 9:16 (vertical), 1:1 (square), or 4:5 (portrait).
              A copy made with --from inherits its shape unless --shape is given. The project setting is SHAPE in
              src/blocking.ts and can be changed before blocking the walk.
  --parent    where the new project folder goes; default: the folder that holds the PLY
  --install   run npm ci afterward (node_modules: about 1 GB for remotion (its browser downloads on the first render), 300 MB for hyperframes, 150 MB for
              playcanvas, whose first install also downloads a headless Chrome once per machine)
  --from      copy the code from this project instead of the starter (e.g. a sibling film of the same capture, whose
              shared files must stay identical: [multi-film]); its blocking, script and branding come along to rewrite.
              The copy keeps that project's engine. (For a project's walk in another engine, make a project for that
              engine without --from and give it the walk: node scripts/export-track.mts --from <project>.)
  --tts-venv  a Python venv with kokoro-onnx, soundfile, scipy and faster-whisper, linked as .venv-tts (432 MB; one is
              enough for every project). Default: --from's .venv-tts, else the 'tts-venv:' line in
              <skill>/projects.local.md (optional, this machine only)

The scan is a hard link and never a symbolic link: the engines link or serve public/scene.ply again (HyperFrames
hard-links it into its composition folder), preflight tells a link from a copy by its link count, and a symbolic
link to another volume breaks as soon as that volume is away. When the scan is on another volume the script stops
before it makes anything and says what to do.
"""
import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(line_buffering=True)
    except (AttributeError, ValueError):
        pass

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
# each option also answers to the spelling it had when this script was PowerShell (-Name, -Ply, ...)
ap.add_argument("--name", "-Name", required=True)
ap.add_argument("--ply", "-Ply", required=True)
ap.add_argument("--engine", "-Engine", choices=["remotion", "hyperframes", "playcanvas"])
ap.add_argument("--shape", "-Shape", choices=["16:9", "9:16", "1:1", "4:5"])
ap.add_argument("--parent", "-Parent")
ap.add_argument("--install", "-Install", action="store_true")
ap.add_argument("--from", "-From", dest="src")
ap.add_argument("--tts-venv", "-TtsVenv")
a = ap.parse_args()


def stop(msg):
    sys.exit(f"new_scan: {msg}")


def write(path, text):
    """UTF-8 without a BOM (Python's json.load refuses one) and \\n line ends on every system."""
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def fwd(path):
    """A path as the docs and the JSON files write it: forward slashes, which every system here accepts."""
    return path.replace("\\", "/")


WINDOWS = sys.platform == "win32"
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
ply = os.path.abspath(a.ply)
parent = os.path.abspath(a.parent or os.path.dirname(ply))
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

old = os.path.basename(src)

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
write(os.path.join(dest, ".forked_from"),
      f"{src}\n{datetime.datetime.now().isoformat(timespec='seconds')}\nengine: {engine}\n")

# 1. top-level config, the tool index and the engine's commands
for s in sources:
    for f in ("package.json", "package-lock.json", "remotion.config.ts", "tsconfig.json", "eslint.config.mjs",
              ".prettierrc", ".gitignore", ".puppeteerrc.cjs", "TOOLS.md", "ENGINE.md"):
        if os.path.isfile(os.path.join(s, f)):
            shutil.copy2(os.path.join(s, f), dest)
# the npm package takes the project's name (root entry of package.json and the lockfile's first two entries)
npm_name = name.lower()
if re.fullmatch(r"[a-z0-9][a-z0-9._-]*", npm_name):
    for f, count in (("package.json", 1), ("package-lock.json", 2)):
        p = os.path.join(dest, f)
        if os.path.isfile(p):
            with open(p, encoding="utf-8", newline="") as fh:
                t = fh.read()
            with open(p, "w", encoding="utf-8", newline="") as fh:
                fh.write(re.sub(r'"name": "[^"]*"', lambda m: f'"name": "{npm_name}"', t, count=count))


# 2. code: src (generated data reset), scripts, tools (code + small configs, no outputs)
def copy_tree(s, d, exts=None, skip_dirs=()):
    """Copy a folder's files (all of them, or those with these extensions), keeping its folders and the files'
    times, and leaving out any folder with one of these names."""
    for path, dirs, files in os.walk(s):
        dirs[:] = [x for x in dirs if x not in skip_dirs]
        to = os.path.join(d, os.path.relpath(path, s))
        os.makedirs(to, exist_ok=True)
        for f in files:
            if exts is None or os.path.splitext(f)[1].lower() in exts:
                shutil.copy2(os.path.join(path, f), os.path.join(to, f))


# .ps1: a project made before the delivery scripts were Python still has its own, and a copy of it keeps them
SCRIPTS = {".py", ".ps1"}
for s in sources:
    if os.path.isdir(os.path.join(s, "src")):
        copy_tree(os.path.join(s, "src"), os.path.join(dest, "src"), skip_dirs=("generated",))
os.mkdir(os.path.join(dest, "src", "generated"))
gen = {
    "exposure.json": '{"ev":[],"wb":[]}',  # fixed exposure until tools/exposure.py runs
    "survey.json": "[]",  # tools/mkviews.py writes it
    # center autofocus (tools/afdepth.py writes it once the walk is blocked); until then focus uses the subject points
    "afdepth.json": '{"fps":30,"frames":0,"checksum":0,"depth":[]}',
    # no floor map until tools/floormap.py runs: the floor is flat at y = 0 everywhere
    "floor.json": '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}',
    # floor maps of the places after the first, by place index (a film of several places: tools/addplace.py)
    "floors.json": "[]",
}
for k, v in gen.items():
    write(os.path.join(dest, "src", "generated", k), v)
for s in sources:
    if os.path.isdir(os.path.join(s, "scripts")):
        copy_tree(os.path.join(s, "scripts"), os.path.join(dest, "scripts"))
    if os.path.isdir(os.path.join(s, "tools")):
        copy_tree(os.path.join(s, "tools"), os.path.join(dest, "tools"), SCRIPTS | {".json"}, ("out", "__pycache__"))
# an early project's delivery scripts, long superseded (a copy of such a project drops them)
for stale in ("youtube.ps1", "finish.ps1"):
    if os.path.isfile(os.path.join(dest, "tools", stale)):
        os.remove(os.path.join(dest, "tools", stale))
for d in (os.path.join("tools", "out"), "out"):
    os.makedirs(os.path.join(dest, d), exist_ok=True)
if shape != source_shape:
    start, end = shape_match.span(1)
    write(os.path.join(dest, "src", "blocking.ts"), blocking[:start] + shape + blocking[end:])

# 3. neutral scene frame (Stage 1 replaces it); the Python tools read the original PLY from here
write(os.path.join(dest, "src", "scene.json"), f"""{{
  "TODO": "Stage 1 survey: scale from the place's published dimensions, level the floor, fit the room frame",
  "ply": {json.dumps(fwd(ply), ensure_ascii=False)},
  "scale": 1.0,
  "flipX": false,
  "rot": [0, 0, 0],
  "floor": 0,
  "room": {{ "C": [0, 0], "A": [1, 0], "N": [0, 1], "note": "TODO: say what C is, and where A and N point" }}
}}
""")

# 4. the scan: hard-linked above, before anything else was made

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
write(os.path.join(dest, "README.md"), f"""# {name}: handheld phone walkthrough of a Gaussian splat ({engine_name})

{origin} on {datetime.date.today().isoformat()}, with the splat-walkthrough skill (`{skill_f}`).
`TOOLS.md` lists every tool and `ENGINE.md` the render commands; this README records what is specific to this scan.

## The brief
- Who the film is for, and its one promise (the skill's story.md):
- Output shape (`src/blocking.ts` `SHAPE`): {shape}
- Length limit, branding, voice:

## The capture
- File: `{ply_f}` (hard-linked as `public/scene.ply`)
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

## Lessons from this scan (at the retro, copy each into the skill's `lessons/` file for its topic and add its line to `lessons.md`)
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

if a.install:
    npm = shutil.which("npm")  # on Windows npm is a .cmd file: a bare name would not start it
    if not npm:
        stop(f"npm was not found on the PATH; the project is made, so install Node and run 'npm ci' in {dest}")
    r = subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd=dest, stdout=subprocess.PIPE,
                       stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    print("\n".join(r.stdout.strip().splitlines()[-3:]))
    if r.returncode != 0:
        stop(f"npm ci failed (exit {r.returncode}); the project is made: run 'npm ci' in {dest} to see why")

print(f"made {dest} from {src} ({engine_name})")
print(f"  public/scene.ply -> {ply} (hard link)")
if renamed:
    print(f"  output names {old}_ -> {name}_ in: {', '.join(renamed)}")
if tts:
    print(f"  .venv-tts -> {tts} ({link_kind}; recreate it if that venv is ever deleted)")
else:
    print("  no .venv-tts: Stage 3 needs one (python -m venv .venv-tts, then pip install kokoro-onnx soundfile scipy "
          "faster-whisper)")
if not a.install:
    print(f"  node_modules not installed: run 'npm ci' in {dest}")
print()
print("Scene-specific files to write (the starter's are placeholders):" if starter
      else f"Scene-specific files to rewrite (they still describe '{old}'):")
print("""  src/scene.json             Stage 1: capture -> world (scale, flipX, rot, floor) and the room frame
  README.md, "Scene notes"   Stage 1: write them right after the survey; later stages read them instead of surveying again
  STATE.md                   every review gate: what is approved, what is pending, the exact next step
  src/generated/floor.json   Stage 1, stepped floors only: tools/floormap.py (until then the floor is flat at 0)
  src/blocking.ts            Stage 2: SHAPE, LENS_HFOV, LENS_MODE, subjects, route, gaze keys, leans; from the brief and story.md
  src/generated/afdepth.json Stage 2: after blocking, run tools/afdepth.py (center autofocus), then re-export
  src/brand.json             titles and end card on the place's or organization's real identity ([brand-research])
  tools/vo.py, tools/cues.json   Stage 3: the approved script lines, their windows, and the subtitle cues
  tools/audio.py             Stage 3: floor surfaces, acoustics, room tone for this space
  tools/budget.py, tools/depthgrid.py   the brief's limits; how far and high the depth grid reaches
  a film of several places: python -I tools/addplace.py <name> <capture.ply> for each further capture, then the
                             portals in src/scene.json and their clocks in src/blocking.ts (SKILL.md, 'Films of more than one place')
                             and its sound in tools/audio_places.py (one per place) instead of tools/audio.py""")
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
print(f'Next: {py} -I {fwd(os.path.join(skill, "tools", "preflight.py"))} "{dest}"')

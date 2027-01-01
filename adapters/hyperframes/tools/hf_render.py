"""Render the walk with HyperFrames: export the camera track, build the composition (hyperframes/), render it, check
the render, and write BT.709 into the H.264 stream as every other master has it ([tags]).
The render must finish on a hardware GPU ([hf-gpu]) and contain exactly the frames in the track.

usage: python -I tools/hf_render.py --out out/<name>_master_v<N>.mp4 [--res 1080p|4K|6K|8K|preview|meter]
           [--width <px>] [--height <px>] [--mode final|meter] [--frames <a>-<b>] [--crf 12] [--workers 1]
           [--track <file>] [--debug-opts <k=v,...>] [--browser <file>] [--png]
  --out         the video (.mp4), or with --png a folder of PNG frames
  --res         named size tier for the project's shape (src/blocking.ts SHAPE): meter, preview, 1080p (default),
                4K, 6K or 8K. Use --res or --width/--height, not both
  --width       explicit output width; height follows the track's shape unless --height is given
  --height      explicit output height; width follows the track's shape unless --width is given
  --mode        final = the delivered look; meter = no auto-exposure, sharpening or grain (drafts: use it
                with --res preview; a draft goes out only as the route check: [route-check])
  --frames      only these frames of the walk, e.g. 345-464. This exports a shorter track; HyperFrames' own range
                options are not used, because they switch the browser to software rendering without saying so ([hf-gpu])
  --crf         x264 quality: 12 for a 1080p master, 10 for high-res
  --workers     browsers rendering in parallel. Each one loads the whole scan on the GPU ([concurrency])
  --track       render this track file as it is (for example another project's walk: export-track.mts --from)
  --debug-opts  diagnostics: maxSh=0 (view-independent color), clear=16711935 (magenta behind the splats),
                noDof=true, minAlpha=<n>, noGfx=true (without the graphics inside the scan), noSpill=true (the
                graphics without the light they throw on the scan); a JSON value
                passes as JSON: 'whitePlate={"at":{"u":1,"v":2,"y":0.1}}' (the calibration check plate)
  --browser     a Chrome or chrome-headless-shell to use instead of the one HyperFrames finds
  --png         lossless PNG frames instead of a video (stills, exact comparisons)
"""
import glob
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff
import prio
from render_profile import RenderProfile

ap = ff.parser(__doc__)
ff.option(ap, "--out", required=True)
ff.option(ap, "--res", default="")
ff.option(ap, "--width", type=int, default=None)
ff.option(ap, "--height", type=int, default=None)
ff.option(ap, "--mode", choices=["final", "meter"], default="final")
ff.option(ap, "--frames", default="")
ff.option(ap, "--crf", type=int, default=12)
ff.option(ap, "--workers", type=int, default=1)
ff.option(ap, "--scan-workers", choices=list("12345678"), default=None,
          help="optional parallel PLY readers per browser, separate from frame workers")
ff.option(ap, "--track", default="")
ff.option(ap, "--debug-opts", default="")
ff.option(ap, "--browser", default="")
ff.option(ap, "--png", action="store_true")
ff.option(ap, "--profile", default="", help="write wall-clock stage JSON and log real-clock page frame timings")
a = ap.parse_args()
ff.start()
if a.profile and a.workers != 1:
    ff.fail("--profile requires --workers 1 so frame and graphics samples belong to one browser")
os.makedirs("tools/out", exist_ok=True)
try:
    profile = RenderProfile(a.profile, "hyperframes", protected=(
        a.out, a.track or "tools/out/track.json", "tools/out/hf_render.log"))
except ValueError as error:
    ff.fail(str(error))

# [hf-telemetry] Nothing about the project leaves the machine, and nothing is checked or installed mid-render.
env = ff.node_env(HYPERFRAMES_NO_TELEMETRY="1", DO_NOT_TRACK="1", HYPERFRAMES_NO_UPDATE_CHECK="1",
                  HYPERFRAMES_SKIP_SKILLS="1",
                  HF_DEBUG_RENDER="1")  # puts the page's console in the log; the checks below read it
if a.browser:
    if not os.path.exists(a.browser):
        ff.fail(f"--browser {a.browser}: no such file")
    env["HYPERFRAMES_BROWSER_PATH"] = os.path.abspath(a.browser)

# 1. the camera track: always exported again, so the render can't be of an older walk ([hf-track])
track = a.track
if track:
    if a.frames:
        ff.fail("--frames belongs to this project's own track; for another track, export it with --frames")
else:
    track = "tools/out/track.json"
    with profile.stage("export_track"):
        ff.run(["node", "scripts/export-track.mts"] + (["--frames", a.frames] if a.frames else []), "export-track")
with open(track, encoding="utf-8") as f:
    track_data = json.load(f)
track_frames = int(track_data["frameCount"])
width, height = ff.resolve_size(track_data.get("shape", "16:9"), a.res or None, a.width, a.height)

# 2. the composition
debug = ",".join(filter(None, (a.debug_opts, "profileFrame=true,profileGfx=true" if a.profile else "")))
with profile.stage("build"):
    ff.run(["node", "scripts/hf-build.mts", "--track", track, "--width", width, "--height", height, "--mode", a.mode]
           + (["--scan-workers", a.scan_workers] if a.scan_workers else [])
           + (["--debug", debug] if debug else []), "hf-build")

# 3. render. Everything HyperFrames and the page print goes to the log.
log = "tools/out/hf_render.log"
out_abs = os.path.abspath(a.out)
os.makedirs(os.path.dirname(out_abs), exist_ok=True)
if a.png:
    raw, fmt = out_abs, ["--format", "png-sequence"]
    # frames of an earlier render into the same folder would be counted with the new ones
    for old in glob.glob(os.path.join(glob.escape(out_abs), "*.png")):
        os.remove(old)
else:
    raw, fmt = os.path.splitext(out_abs)[0] + ".raw.mp4", ["--crf", str(a.crf)]
t0 = time.time()
with profile.stage("render"), open(log, "wb") as lf:
    code = prio.run(ff.node_cli("hyperframes") + ["render", "hyperframes", "--browser-gpu", "--workers",   # [win-prio]
                    str(a.workers), "--player-ready-timeout", "600000", *fmt, "-o", raw],
                    cwd=ff.ROOT, env=env, stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT).returncode
secs = time.time() - t0

# 4. checks
with open(log, encoding="utf-8", errors="replace") as f:
    text = f.read()
fatal = re.search(r"\[splat\] FATAL (.+)", text)
if code != 0 or fatal:
    print("\n".join(text.splitlines()[-15:]))
    if fatal:
        print(f"hf_render.py: the page stopped: {fatal.group(1).strip()}", file=sys.stderr)
    if code != 0:
        print(f"hf_render.py: hyperframes render failed (exit {code}); the log is {log}", file=sys.stderr)
    # Windows reports unsigned DWORDs. Python expects a signed C int for the same exit bits.
    if sys.platform == "win32" and code > 0x7fffffff:
        code -= 1 << 32
    sys.exit(code or 1)
gpus = re.findall(r"\[splat\] gpu: (webgpu|webgl2), software=(true|false), adapter=([^\r\n]+)", text)
if not gpus:
    ff.fail(f"The page never reported its GPU. See {log}.")
for backend, software, adapter in gpus:
    if software == "true":
        ff.fail(f"[hf-gpu] Rendered on a software GPU ({backend}, {adapter.strip()}).")
devices = ", ".join(dict.fromkeys(f"{backend} ({adapter.strip()})" for backend, _, adapter in gpus))

# 5. the frames, and BT.709 in the stream
n = len(glob.glob(os.path.join(glob.escape(out_abs), "*.png"))) if a.png else ff.frames(raw)
if n != track_frames:
    ff.fail(f"the render has {n} frames, the track {track_frames}")
if not a.png:
    with profile.stage("tag_and_remux"):
        ff.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-c", "copy", "-movflags", "+faststart", "-bsf:v", ff.BSF,
                out_abs], "ffmpeg")
    os.remove(raw)
print(f"{a.out}: {n} frames, {width}x{height}, {a.mode}, {secs:,.0f} s "
      f"({secs / n:,.3f} s per frame, {a.workers} worker(s)), hardware GPU, {devices}")
profile.success = True

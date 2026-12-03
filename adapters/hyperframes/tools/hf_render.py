"""Render the walk with HyperFrames: export the camera track, build the composition (hyperframes/), render it, check
the render, and write BT.709 into the H.264 stream as every other master has it ([tags]).
The file is kept only if: HyperFrames exited cleanly, the page drew on the hardware GPU ([hf-gpu]), every frame
waited for its splat sort ([hf-sort]), and the video has exactly the track's frames.

usage: python -I tools/hf_render.py --out out/<name>_master_v<N>.mp4 [--width 1920] [--mode final|meter]
           [--frames <a>-<b>] [--crf 12] [--workers 1] [--track <file>] [--debug-opts <k=v,...>] [--browser <file>]
           [--png]
  --out         the video (.mp4), or with --png a folder of PNG frames
  --width       1920 (review and master), 3840, 6144 or 7680; the height follows at 16:9
  --mode        final = the delivered look; meter = no auto-exposure, sharpening or grain (internal previews: use it
                with --width 640, and never send those: [review-1080])
  --frames      only these frames of the walk, e.g. 345-464. This exports a shorter track; HyperFrames' own range
                options are not used, because they switch the browser to software rendering without saying so ([hf-gpu])
  --crf         x264 quality: 12 for a 1080p master, 10 for high-res
  --workers     browsers rendering in parallel. Each one loads the whole scan on the GPU ([concurrency])
  --track       render this track file as it is (for example another project's walk: export-track.mts --from)
  --debug-opts  diagnostics: maxSh=0 (view-independent colour), clear=16711935 (magenta behind the splats),
                noDof=true, minAlpha=<n>, noGfx=true (without the graphics inside the scan)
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

ap = ff.parser(__doc__)
ff.option(ap, "--out", required=True)
ff.option(ap, "--width", type=int, default=1920)
ff.option(ap, "--mode", choices=["final", "meter"], default="final")
ff.option(ap, "--frames", default="")
ff.option(ap, "--crf", type=int, default=12)
ff.option(ap, "--workers", type=int, default=1)
ff.option(ap, "--track", default="")
ff.option(ap, "--debug-opts", default="")
ff.option(ap, "--browser", default="")
ff.option(ap, "--png", action="store_true")
a = ap.parse_args()
ff.start()
os.makedirs("tools/out", exist_ok=True)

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
    ff.run(["node", "scripts/export-track.mts"] + (["--frames", a.frames] if a.frames else []), "export-track")
with open(track, encoding="utf-8") as f:
    track_frames = int(json.load(f)["frameCount"])

# 2. the composition
ff.run(["node", "scripts/hf-build.mts", "--track", track, "--width", a.width, "--mode", a.mode]
       + (["--debug", a.debug_opts] if a.debug_opts else []), "hf-build")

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
with open(log, "wb") as lf:
    code = prio.run(ff.node_cli("hyperframes") + ["render", "hyperframes", "--browser-gpu", "--workers",   # [win-prio]
                    str(a.workers), "--player-ready-timeout", "600000", *fmt, "-o", raw],
                    cwd=ff.ROOT, env=env, stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT).returncode
secs = time.time() - t0

# 4. checks
with open(log, encoding="utf-8", errors="replace") as f:
    text = f.read()
fatal = re.search(r"\[splat\] FATAL (.+)", text)
if fatal:
    ff.fail(f"the page stopped: {fatal.group(1).strip()}")
if code != 0:
    print("\n".join(text.splitlines()[-15:]))
    ff.fail(f"hyperframes render failed (exit {code}); the log is {log}")
gl = [g.strip() for g in re.findall(r"\[splat\] gl renderer: (.+)", text)]
if not gl:
    ff.fail(f"the page never reported its WebGL renderer; the log is {log}")
if any(re.search(r"swiftshader|llvmpipe|software|basic render", g, re.I) for g in gl):
    ff.fail(f"[hf-gpu] rendered on a software renderer: {gl[0]}")
unsettled = len(re.findall("the sort did not settle", text))
if unsettled:
    ff.fail(f"[hf-sort] {unsettled} frame(s) were drawn before the splat sort settled; the log is {log}")

# 5. the frames, and BT.709 in the stream
n = len(glob.glob(os.path.join(glob.escape(out_abs), "*.png"))) if a.png else ff.frames(raw)
if n != track_frames:
    ff.fail(f"the render has {n} frames, the track {track_frames}")
if not a.png:
    ff.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-c", "copy", "-movflags", "+faststart", "-bsf:v", ff.BSF,
            out_abs], "ffmpeg")
    os.remove(raw)
print(f"{a.out}: {n} frames, {a.width}x{round(a.width * 9 / 16)}, {a.mode}, {secs:,.0f} s "
      f"({secs / n:,.3f} s per frame, {a.workers} worker(s)), hardware GPU, every sort settled")

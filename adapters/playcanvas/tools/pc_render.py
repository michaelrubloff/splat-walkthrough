"""Render the walk with PlayCanvas: export the camera track, then hand it to scripts/pc-render.mts, which builds the
page, renders it in a headless Chrome on the hardware GPU, checks the render and encodes it (H.264 with BT.709
written into the stream, as every other master has it: [tags]).
The file is kept only if: the page drew on the hardware GPU ([pc-gpu]), every frame waited for its splat sort
([pc-sort]), and the video has exactly the track's frames.

usage: python -I tools/pc_render.py --out out/<name>_master_v<N>.mp4 [--width 1920] [--mode final|meter]
           [--frames <a>-<b>] [--crf 12] [--dof splat|post|off] [--cap scaled|stock|<px>] [--over-white clamp|keep]
           [--track <file>] [--debug-opts <k=v,...>] [--post-opts <k=v,...>] [--browser <file>] [--png]
  --out         the video (.mp4), or with --png a folder of PNG frames
  --width       1920 (review and master), 3840, 6144 or 7680; the height follows at 16:9
  --mode        final = the delivered look; meter = no auto-exposure, sharpening or grain (internal previews: use it
                with --width 640, and never send those: [review-1080])
  --frames      only these frames of the walk, e.g. 345-464 (exports a shorter track)
  --crf         x264 quality: 12 for a 1080p master, 10 for high-res
  --dof         splat = depth of field per splat, in sort order: the shared camera's (default). post = PlayCanvas's
                own post-process depth of field (CameraFrame): a different look, with edges that bleed ([pc-dof]).
                off = everything sharp
  --cap         the cap on a splat's on-screen radius: scaled = 512 px at 1920 wide, growing with the width (default);
                stock = PlayCanvas's fixed 1024 px, which opens holes above 4K ([pc-radius])
  --over-white  colours above white in the scan: clamp = the reference render stops at white, as a display shows it
                (default); keep = they stay in the half-float reference and the phone's passes render them brighter
                than white ([pc-white])
  --track       render this track file as it is (for example another project's walk: export-track.mts --from)
  --debug-opts  diagnostics: clear=16711935 (magenta behind the splats), minAlpha=<n>, noGfx=true (without the graphics inside the scan), noFx=true (without effects), noGlow=true (without bloom)
  --post-opts   --dof post settings: blurRadius=<n> (PlayCanvas: 2 to 10), rangeFactor=<n>, rings=<n>, ringPoints=<n>
  --browser     a Chrome or chrome-headless-shell to use instead of the one puppeteer installed
  --png         lossless PNG frames instead of a video (stills, exact comparisons)
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff

ap = ff.parser(__doc__)
ff.option(ap, "--out", required=True)
ff.option(ap, "--width", type=int, default=1920)
ff.option(ap, "--mode", choices=["final", "meter"], default="final")
ff.option(ap, "--frames", default="")
ff.option(ap, "--crf", type=int, default=12)
ff.option(ap, "--dof", choices=["splat", "post", "off"], default="splat")
ff.option(ap, "--cap", default="scaled")
ff.option(ap, "--over-white", choices=["clamp", "keep"], default="clamp")
ff.option(ap, "--track", default="")
ff.option(ap, "--debug-opts", default="")
ff.option(ap, "--post-opts", default="")
ff.option(ap, "--browser", default="")
ff.option(ap, "--png", action="store_true")
a = ap.parse_args()
ff.start()
os.makedirs("tools/out", exist_ok=True)

# 1. the camera track: always exported again, so the render can't be of an older walk ([engine-track])
track = a.track
if track:
    if a.frames:
        ff.fail("--frames belongs to this project's own track; for another track, export it with --frames")
else:
    track = "tools/out/track.json"
    ff.run(["node", "scripts/export-track.mts"] + (["--frames", a.frames] if a.frames else []), "export-track")

# 2. build the page, render, check, encode
r = ["node", "scripts/pc-render.mts", "--out", a.out, "--track", track, "--width", a.width, "--mode", a.mode,
     "--crf", a.crf, "--dof", a.dof, "--cap", a.cap, "--over-white", a.over_white]
if a.debug_opts:
    r += ["--debug", a.debug_opts]
if a.post_opts:
    r += ["--post", a.post_opts]
if a.browser:
    if not os.path.exists(a.browser):
        ff.fail(f"--browser {a.browser}: no such file")
    r += ["--browser", os.path.abspath(a.browser)]
if a.png:
    r += ["--png"]
ff.run(r, "pc-render", prio=True)   # [win-prio]

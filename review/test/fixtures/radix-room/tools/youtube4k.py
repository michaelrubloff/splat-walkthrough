"""High-resolution YouTube files at 4K (default), 6K or 8K: a native render of the walk in true BT.709, the branding
layer rendered natively at the same size, then YouTube-spec encodes of the whole film with the final mix.
Output names follow the project folder:
  out/<project>[_<version>]_youtube_<res>_subs.mp4  subtitles burned in (tts/subs.ass, scaled from 1080p by libass)
                                                    (only when tts/subs.ass exists: a film with no voiceover
                                                    gets the clean file alone)
  out/<project>[_<version>]_youtube_<res>.mp4       clean picture (upload out/<project>_vo.srt as YouTube captions)
Picture as in tools/mixvo.py: the walk, its last frame held under the end card (tpad clone), the branding layer
(Brand<res> composition, ProRes 4444 with alpha) laid over it. --no-brand skips the layer (walk only).
H.264 High 4:2:0, closed 15-frame GOP, 2 B-frames, BT.709 in the stream, AAC-LC 384k 48 kHz;
80 / 120 / 160 Mbit/s for 4K / 6K / 8K. Check the result against the approved 1080p master with the
splat-walkthrough skill's vidqa.py --ref.
Uses the current public/mix.wav (written by tools/mixvo.py or tools/mixbed.py: already the film's exact length) and
tts/subs.ass.
Without --version the outputs overwrite the last files of that size, so pass --version v<N> once a version has been
delivered: out/<project>_v<N>_youtube_4K.mp4 and so on.

usage: python -I tools/youtube4k.py [--res 4K|6K|8K] [--version v<N>] [--skip-render] [--no-brand]
"""
import os
import subprocess
import sys
import time
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff
import prio

ap = ff.parser(__doc__)
ff.option(ap, "--res", type=str.upper, choices=["4K", "6K", "8K"], default="4K")
ff.option(ap, "--version", default="")
ff.option(ap, "--skip-render", action="store_true")
ff.option(ap, "--no-brand", action="store_true")
a = ap.parse_args()
ff.start()
res = a.res
base_mbps = {"4K": 80, "6K": 120, "8K": 160}[res]
base_px = {"4K": 3840 * 2160, "6K": 6144 * 3456, "8K": 7680 * 4320}[res]
base = f"{ff.NAME}_{a.version}_" if a.version else f"{ff.NAME}_"
master = f"out/{base}master_{res.lower()}.mp4"
brand = f"out/{base}brand_{res.lower()}.mov"


def render(what, *args):
    """npx remotion render ..., showing the last lines it printed."""
    t = time.time()
    r = prio.run(ff.node_cli("@remotion/cli", "remotion") + ["render", *args, "--log=error"], cwd=ff.ROOT,   # [win-prio]
                 env=ff.node_env(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                 encoding="utf-8", errors="replace")
    lines = r.stdout.strip().splitlines()
    print("\n".join(lines[-20:] if r.returncode != 0 else lines[-5:]))
    if r.returncode != 0:
        ff.fail(f"the {what} render failed (exit {r.returncode})")
    print(f"{res} {what} rendered in {timedelta(seconds=round(time.time() - t))}")


if not a.skip_render:
    render("master", f"Walkthrough{res}", master, "--codec=h264", "--crf=10", "--image-format=png", "--color-space=bt709",
           "--props=tools/props_noaudio.json")
    if not a.no_brand:
        render("branding layer", f"Brand{res}", brand, "--codec=prores", "--prores-profile=4444",
               "--pixel-format=yuva444p10le", "--image-format=png")

walk_frames = ff.frames(master, "v")
mw, mh = ff.video_size(master)
# Scale target bitrate by pixel area relative to 16:9 at the same tier (16:9 and 9:16 match 80/120/160 Mbit/s).
mbps = max(20, round(base_mbps * (mw * mh) / base_px))
if a.no_brand:
    pin = ["-i", master]
    pic = "[0:v]format=yuv420p"
    film_frames = walk_frames
else:
    film_frames = ff.frames(brand, "v")
    card_s = (film_frames - walk_frames) / 30
    pin = ["-i", master, "-i", brand]
    pic = (f"[0:v]tpad=stop_mode=clone:stop_duration={ff.num(card_s)}[w];[1:v]format=yuva444p10le[b];"
           "[w][b]overlay=format=auto:eof_action=pass,format=yuv420p")
ai = 1 if a.no_brand else 2
print(f"picture: {mw}x{mh}, walk {walk_frames} frames, film {film_frames} frames, target {mbps} Mbit/s")
v = ["-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-pix_fmt", "yuv420p",
     "-b:v", f"{mbps}M", "-maxrate", f"{round(mbps * 1.25)}M", "-bufsize", f"{mbps * 2}M", "-g", "15",
     "-keyint_min", "15", "-sc_threshold", "0", "-bf", "2",
     "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
     "-bsf:v", ff.BSF]
au = ["-c:a", "aac", "-b:a", "384k", "-ar", "48000", "-ac", "2"]
subs = ff.subs_filter("tts/subs.ass")
t = time.time()
out_subs = f"out/{base}youtube_{res}_subs.mp4"
out_clean = f"out/{base}youtube_{res}.mp4"
# a film without subtitles (no tts/subs.ass: no voiceover) gets the clean file only
has_subs = os.path.exists("tts/subs.ass")
if has_subs:
    ff.ffmpeg(*pin, "-i", "public/mix.wav", "-filter_complex", f"{pic},{subs}[v]", "-map", "[v]", "-map", f"{ai}:a:0",
              *v, *au, "-frames:v", film_frames, "-movflags", "+faststart", out_subs)
ff.ffmpeg(*pin, "-i", "public/mix.wav", "-filter_complex", f"{pic}[v]", "-map", "[v]", "-map", f"{ai}:a:0", *v, *au,
          "-frames:v", film_frames, "-movflags", "+faststart", out_clean)
print(f"encoded in {timedelta(seconds=round(time.time() - t))}")
for f in ([out_subs, out_clean] if has_subs else [out_clean]):
    print(f"{os.path.basename(f)}  {ff.mib(f):,.0f} MB")

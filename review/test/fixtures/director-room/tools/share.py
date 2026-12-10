"""Video-only share copy under the 30 MiB send limit: two-pass x264 sized from the duration, BT.709 written into the
H.264 stream (h264_metadata: ffmpeg ignores -color_primaries here).

usage: python -I tools/share.py <master.mp4> <out.mp4> [targetMiB=28]
"""
import math
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff

ap = ff.parser(__doc__)
ap.add_argument("master")
ap.add_argument("out")
ap.add_argument("target_mib", nargs="?", type=float, default=28.0)
a = ap.parse_args()
ff.start()

dur = ff.duration(a.master)
kbps = math.floor(a.target_mib * 8 * 1048576 / dur / 1000 * 0.97)
print(f"duration {ff.num(dur)} s -> video {kbps} kbit/s")
common = ["-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-pix_fmt", "yuv420p",
          "-b:v", f"{kbps}k", "-maxrate", f"{math.floor(kbps * 1.6)}k", "-bufsize", f"{math.floor(kbps * 2.4)}k",
          "-g", "60", "-bf", "2", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
          "-color_range", "tv"]
with tempfile.TemporaryDirectory() as tmp:
    log = os.path.join(tmp, "share_2pass")
    ff.ffmpeg("-i", a.master, "-an", *common, "-pass", "1", "-passlogfile", log, "-f", "mp4", ff.NULL)
    ff.ffmpeg("-i", a.master, "-an", *common, "-pass", "2", "-passlogfile", log, "-bsf:v", ff.BSF,
              "-movflags", "+faststart", a.out)
print(f"{os.path.basename(a.out)}  {ff.mib(a.out):,.2f} MiB")

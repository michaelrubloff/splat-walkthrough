"""Find subtitle-induced red, frame by frame, over the whole video ([subs-fringe]).

Streams the bottom band of three renders in step: the delivered video with burned-in subtitles, the clean picture,
and the subtitle layer alone over flat grey (gives each frame's glyph + halo ring). Counts strongly red pixels
(R - max(G, B) > THRESH) in the ring around the glyphs, minus the red already at those pixels in the clean picture.
usage: <venv python> -I tools/subred.py out/<project>_v<N>_subs_share.mp4 [clean.mp4] [ass]
  clean: the picture without subtitles (default: the newest out/<project>_master_v<N>.mp4); ass: tts/subs.ass
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import ff  # noqa: E402
Y0, H, W = 900, 180, 1920
THRESH = 35


def stream(src_args, vf):
    return subprocess.Popen(["ffmpeg", "-v", "error"] + src_args + ["-vf", vf + f",crop={W}:{H}:0:{Y0}",
                                                                   "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                            stdout=subprocess.PIPE, cwd=ROOT)


def latest_master():
    files = sorted((ROOT / "out").glob(f"{ROOT.name}_master_v*.mp4"), key=lambda p: p.stat().st_mtime)
    if not files:
        sys.exit(f"no out/{ROOT.name}_master_v<N>.mp4: pass the clean picture as the second argument")
    return str(files[-1])


def duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
                         capture_output=True, check=True, cwd=ROOT).stdout
    return float(json.loads(out)["format"]["duration"])


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    video = sys.argv[1]
    clean = sys.argv[2] if len(sys.argv) > 2 else latest_master()
    ass = sys.argv[3] if len(sys.argv) > 3 else "tts/subs.ass"
    subs = ff.subs_filter(ass)
    a = stream(["-i", video], "null")
    b = stream(["-i", clean], "null")
    m = stream(["-f", "lavfi", "-i", f"color=c=0x808080:s=1920x1080:r=30:d={duration(video):.4f}"],
               "format=gbrp," + subs)
    n = H * W * 3
    rows = []
    k = 0
    while True:
        fa, fb, fm = a.stdout.read(n), b.stdout.read(n), m.stdout.read(n)
        if len(fa) < n or len(fb) < n or len(fm) < n:
            break
        A = np.frombuffer(fa, np.uint8).reshape(H, W, 3).astype(np.int16)
        B = np.frombuffer(fb, np.uint8).reshape(H, W, 3).astype(np.int16)
        M = np.frombuffer(fm, np.uint8).reshape(H, W, 3).astype(np.int16)
        ring = np.abs(M - 128).max(axis=2) > 6           # anything the subtitle layer touches
        if ring.any():
            ra = (A[..., 0] - np.maximum(A[..., 1], A[..., 2])) > THRESH
            rb = (B[..., 0] - np.maximum(B[..., 1], B[..., 2])) > THRESH
            rows.append((k, int((ra & ring).sum()), int((rb & ring).sum()), int(ring.sum())))
        k += 1
    for p in (a, b, m):
        p.kill()
    if not rows:
        sys.exit("no frames with subtitles (check the .ass path)")
    r = np.array(rows)
    excess = r[:, 1] - r[:, 2]
    print(f"frames with subtitles: {len(r)}; red px in ring (subtitled - clean): "
          f"mean {excess.mean():.1f}, p95 {np.percentile(excess, 95):.0f}, max {excess.max()}")
    jumps = np.abs(np.diff(excess)) if len(excess) > 1 else np.zeros(1)
    print(f"frame-to-frame change in subtitle red: mean {jumps.mean():.1f}, p95 {np.percentile(jumps, 95):.0f}")
    top = np.argsort(-excess)[:8]
    print("worst frames (frame, time, excess red px, clean red px):")
    for i in sorted(top):
        print(f"  {r[i, 0]:5d}  {r[i, 0] / 30:6.2f}s  {excess[i]:5d}  {r[i, 2]:5d}")


if __name__ == "__main__":
    main()

"""Find subtitle-induced red, frame by frame, over the whole video ([subs-fringe]).

Streams the bottom band of three renders in step: the delivered video with burned-in subtitles, the clean picture,
and the subtitle layer alone over flat gray (gives each frame's glyph + halo ring). Counts strongly red pixels
(R - max(G, B) > THRESH) in the ring around the glyphs, minus the red already at those pixels in the clean picture.
usage: <venv python> -I tools/subred.py out/<project>_v<N>_subs_share.mp4 [clean.mp4] [ass]
  clean: the picture without subtitles (default: the newest out/<project>_master_v<N>.mp4); ass: tts/subs.ass
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import ff  # noqa: E402
THRESH = 35


def sub_band(vw, vh, ass_path):
    """Vertical crop band (y0, h) covering the subtitle position from the .ass header."""
    txt = (ROOT / ass_path).read_text(encoding="utf-8", errors="replace") if (ROOT / ass_path).exists() else ""
    m_ry = re.search(r"^PlayResY:\s*(\d+)", txt, re.M)
    play_y = int(m_ry.group(1)) if m_ry else vh
    m_st = re.search(r"^Style:\s*Sub,([^\r\n]+)", txt, re.M)
    fs, mv = 42.0, 62.0
    if m_st:
        parts = m_st.group(1).split(",")
        if len(parts) >= 21:
            try:
                fs = float(parts[1])
                mv = float(parts[20])
            except ValueError:
                pass
    sy = vh / max(1, play_y)
    fs_px = fs * sy
    mv_px = mv * sy
    y0 = max(0, int(round(vh - mv_px - 4.2 * fs_px - 30 * sy)))
    y1 = min(vh, int(round(vh - max(0.0, mv_px - 30 * sy))))
    h = max(16, y1 - y0)
    return y0, h


def stream(src_args, vf, w, h, y0):
    return subprocess.Popen([ff.FFMPEG, "-v", "error"] + src_args + ["-vf", vf + f",crop={w}:{h}:0:{y0}",
                                                                      "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                            stdout=subprocess.PIPE, cwd=ROOT)


def latest_master():
    files = sorted((ROOT / "out").glob(f"{ROOT.name}_master_v*.mp4"), key=lambda p: p.stat().st_mtime)
    if not files:
        sys.exit(f"no out/{ROOT.name}_master_v<N>.mp4: pass the clean picture as the second argument")
    return str(files[-1])


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    video = sys.argv[1]
    clean = sys.argv[2] if len(sys.argv) > 2 else latest_master()
    ass = sys.argv[3] if len(sys.argv) > 3 else "tts/subs.ass"
    vw, vh = ff.video_size(video)
    cw, ch = ff.video_size(clean)
    if (vw, vh) != (cw, ch):
        sys.exit(f"size mismatch: {video} is {vw}x{vh} vs clean {clean} {cw}x{ch}")
    fps = ff.fps(video)
    dur = ff.duration(video)
    y0, h = sub_band(vw, vh, ass)
    w = vw
    subs = ff.subs_filter(ass)
    a = stream(["-i", video], "null", w, h, y0)
    b = stream(["-i", clean], "null", w, h, y0)
    m = stream(["-f", "lavfi", "-i", f"color=c=0x808080:s={vw}x{vh}:r={fps:g}:d={dur:.4f}"],
               "format=gbrp," + subs, w, h, y0)
    n = h * w * 3
    rows = []
    k = 0
    while True:
        fa, fb, fm = a.stdout.read(n), b.stdout.read(n), m.stdout.read(n)
        if len(fa) < n or len(fb) < n or len(fm) < n:
            break
        A = np.frombuffer(fa, np.uint8).reshape(h, w, 3).astype(np.int16)
        B = np.frombuffer(fb, np.uint8).reshape(h, w, 3).astype(np.int16)
        M = np.frombuffer(fm, np.uint8).reshape(h, w, 3).astype(np.int16)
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
    print(f"video {vw}x{vh}, subtitle band y={y0}..{y0 + h}; frames with subtitles: {len(r)}; "
          f"red px in ring (subtitled - clean): mean {excess.mean():.1f}, p95 {np.percentile(excess, 95):.0f}, max {excess.max()}")
    jumps = np.abs(np.diff(excess)) if len(excess) > 1 else np.zeros(1)
    print(f"frame-to-frame change in subtitle red: mean {jumps.mean():.1f}, p95 {np.percentile(jumps, 95):.0f}")
    top = np.argsort(-excess)[:8]
    print("worst frames (frame, time, excess red px, clean red px):")
    for i in sorted(top):
        print(f"  {r[i, 0]:5d}  {r[i, 0] / fps:6.2f}s  {excess[i]:5d}  {r[i, 2]:5d}")


if __name__ == "__main__":
    main()

"""Check a rendered or encoded video before it goes to the reviewer. Prints PASS / WARN / FAIL per check and exits 1
on any FAIL.

Checks (tags refer to lessons.md):
  format      resolution, fps, codec, pix_fmt, frame count (--frames), size (--max-mib)   [send-cap] [review-1080]
  color      color primaries / transfer / matrix tagged bt709                             [colorspace] [tags]
  audio       audio as long as the picture (within 1 frame); longest digital-silence run   [audio-length] [sidechain-tail] [dead-air]
  dupes       stale (repeated) frames while the camera moves                                 (renderer hiccups)
  --ref       per-frame PSNR against an approved master, both scaled to 540 px short side RGB (960x540 for 16:9,
              540x960 for 9:16); fails any frame below --psnr-min, lists the dips as time ranges and saves crops of
              the worst ones (--crops) to LOOK at: a dip is a hole or a real change, or just finer detail
              [pixel-radius] [dips-not-mean] [versions]

Two uses of --ref:
  hi-res vs its 1080p master    default --psnr-min 36. An approved 4K (scan 2): median 41.1 dB, min 37.7 (PASS).
                                Scan 1's 4K (no pixel-radius fix) dipped to 32 dB on fine texture and glow, with no
                                holes visible in the crops: dips need a look, not a reflex.
  new master vs last approved   after a fix: --expect <the shots you meant to change> --psnr-min 40. Scan 2 v8 vs
                                v7 --expect 39-58,59-67: outside them 673 frames identical, min 41.3 dB (PASS).

usage: python -I vidqa.py <video> [--ref approved.mp4] [--expect 39-58,59-67] [--frames N] [--max-mib 30]
                          [--psnr-min 36] [--crops dips.png] [--no-dupes] [--no-audio-ok] [--silence-max 0.1]
needs: ffmpeg and ffprobe on PATH, numpy, Pillow (for the crops).
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

import numpy as np

results = []


def report(status, name, msg):
    results.append(status)
    print(f"{status:<4}  {name:<8}  {msg}")


def ffprobe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-count_packets", "-show_streams", "-show_format", "-of", "json",
                          path], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def rate(s):
    n, d = s.split("/")
    return float(n) / float(d) if float(d) else 0.0


def scale_dims(vw, vh, short):
    """(width, height) scaled so the shorter side equals `short`, preserving aspect ratio."""
    if vw >= vh:
        return max(1, round(short * vw / vh)), int(short)
    return int(short), max(1, round(short * vh / vw))


def check_format(info, path, args):
    v = next((s for s in info["streams"] if s["codec_type"] == "video"), None)
    if v is None:
        report("FAIL", "format", "no video stream")
        return None
    fps = rate(v.get("avg_frame_rate") or v["r_frame_rate"])
    frames = int(v.get("nb_read_packets") or v.get("nb_frames") or 0)
    vdur = frames / fps if fps else float(info["format"].get("duration", 0))
    mib = os.path.getsize(path) / 1048576
    mbps = float(info["format"].get("bit_rate", 0)) / 1e6
    report("INFO", "format", f"{v['width']}x{v['height']} {fps:.3f} fps {v['codec_name']} {v.get('profile', '')} "
                             f"{v.get('pix_fmt')}  {frames} frames = {vdur:.3f} s  {mib:.1f} MiB  {mbps:.1f} Mbit/s")
    short = min(v["width"], v["height"])
    if short < 1080:
        report("WARN", "format", f"{v['width']}x{v['height']} (short side {short} px): below 1080p is a draft for the route check, never the film to approve [review-1080]")
    if args.frames is not None:
        report("PASS" if frames == args.frames else "FAIL", "format", f"frame count {frames}, expected {args.frames}")
    if args.max_mib is not None:
        report("PASS" if mib <= args.max_mib else "FAIL", "format", f"size {mib:.2f} MiB, limit {args.max_mib} [send-cap]")
    return v, fps, frames, vdur


def check_color(v):
    tags = (v.get("color_primaries"), v.get("color_transfer"), v.get("color_space"))
    ok = all(t == "bt709" for t in tags)
    report("PASS" if ok else "FAIL", "color", f"primaries/transfer/matrix = {'/'.join(str(t) for t in tags)}"
           + ("" if ok else "  (want bt709: render with setColorSpace('bt709'), tag with h264_metadata) [colorspace]"))


def check_audio(info, path, vdur, fps, args):
    a = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
    if a is None:
        report("PASS" if args.no_audio_ok else "WARN", "audio", "no audio stream"
               + ("" if args.no_audio_ok else " (expected for review renders; pass --no-audio-ok)"))
        return
    sr = 48000
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", str(sr), "-f", "s16le",
                          "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.int16)
    adur = len(x) / sr
    ok = adur >= vdur - 1.0 / fps
    report("PASS" if ok else "FAIL", "audio", f"{a['codec_name']} {a.get('sample_rate')} Hz {a.get('channels')} ch, "
           f"{adur:.3f} s vs picture {vdur:.3f} s" + ("" if ok else " (short audio drops frames) [audio-length]"))
    z = np.concatenate(([0], (x == 0).astype(np.int8), [0]))
    edges = np.flatnonzero(np.diff(z))
    runs = edges[1::2] - edges[::2]
    if len(runs):
        i = int(np.argmax(runs))
        longest, at = runs[i] / sr, edges[2 * i] / sr
    else:
        longest, at = 0.0, 0.0
    ok = longest <= args.silence_max
    report("PASS" if ok else "FAIL", "audio", f"longest digital silence {longest * 1000:.0f} ms at {at:.2f} s"
           + ("" if ok else f" (> {args.silence_max * 1000:.0f} ms: truncated mix or dead air) [sidechain-tail]"))
    tail = x[-int(0.15 * sr):].astype(np.float64) / 32768
    rms = 20 * np.log10(np.sqrt(np.mean(tail ** 2)) + 1e-12)
    report("INFO", "audio", f"last 150 ms RMS {rms:.1f} dBFS")


def gray_frames(path, w=240, h=135):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vf", f"scale={w}:{h}", "-f", "rawvideo", "-pix_fmt",
                          "gray", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w).astype(np.float32)


def check_dupes(path, fps, vw, vh):
    dw, dh = scale_dims(vw, vh, 135)
    f = gray_frames(path, dw, dh)
    d = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
    dup = np.flatnonzero(d < 0.3) + 1
    if len(dup) == 0:
        report("PASS", "dupes", f"0 repeated frames of {len(f)}")
    else:
        first = ", ".join(f"{n} ({n / fps:.2f} s)" for n in dup[:10])
        report("WARN", "dupes", f"{len(dup)} repeated frames (fine only if the camera is truly still): {first}")


def runs_of(idx):
    """Group sorted frame indices into (start, end) runs."""
    out = []
    for n in idx:
        if out and n == out[-1][1] + 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return out


def check_ref(path, ref, fps, frames, vw, vh, args):
    rinfo = ffprobe(ref)
    rv = next(s for s in rinfo["streams"] if s["codec_type"] == "video")
    rframes = int(rv.get("nb_read_packets") or 0)
    if rframes != frames:
        report("FAIL", "ref", f"frame count {frames} vs reference {rframes}: not the same cut, or frames dropped")
    rw, rh = int(rv["width"]), int(rv["height"])
    if abs(vw / vh - rw / rh) > 0.01:
        report("FAIL", "ref", f"aspect ratio mismatch: {vw}x{vh} vs reference {rw}x{rh}")
        return
    cw, ch = scale_dims(vw, vh, 540)
    with tempfile.TemporaryDirectory() as tmp:
        g = f"scale={cw}:{ch}:flags=bicubic,format=gbrp"
        subprocess.run(["ffmpeg", "-v", "error", "-i", os.path.abspath(path), "-i", os.path.abspath(ref), "-lavfi",
                        f"[0:v]{g}[a];[1:v]{g}[b];[a][b]psnr=stats_file=psnr.log", "-f", "null", "-"],
                       cwd=tmp, check=True)
        vals = []
        for line in open(os.path.join(tmp, "psnr.log")):
            kv = dict(p.split(":", 1) for p in line.split() if ":" in p)
            vals.append(float(kv["psnr_avg"]))  # 'inf' for identical frames
    # psnr repeats the shorter film's last frame: compare only the frames both films have
    common = min(frames, rframes) if frames and rframes else len(vals)
    p = np.array(vals[:common])
    fin = p[np.isfinite(p)]
    ident = int(np.sum(~np.isfinite(p)))
    med = float(np.median(np.where(np.isfinite(p), p, 99)))
    worst = np.argsort(np.where(np.isfinite(p), p, 1e9))[:5]
    msg = (f"{len(p)} frames{' (the first, which both films have)' if len(vals) > len(p) else ''} ({cw}x{ch}): median {med:.2f} dB, min {fin.min() if len(fin) else float('inf'):.2f} dB, "
           f"{ident} identical; worst " + ", ".join(f"#{i} {i / fps:.2f} s {p[i]:.1f}" for i in worst))
    expected = np.zeros(len(p), bool)
    for rng in (args.expect.split(",") if args.expect else []):
        t0, t1 = (float(x) for x in rng.split("-"))
        a, b = int(t0 * fps), min(len(p), int(np.ceil(t1 * fps)))
        expected[a:b] = True
        seg = p[a:b]
        if not len(seg):  # e.g. the ending was made longer and the fix given as its new seconds
            report("INFO", "expect", f"{t0:g}-{t1:g} s: " + (f"past the {len(p)} frames both films have "
                   f"({len(p) / fps:.2f} s), nothing to compare" if a >= len(p) else "ends before it starts"))
            continue
        changed = int(np.sum(seg < 45))
        st = "INFO" if changed else "WARN"
        report(st, "expect", f"{t0:g}-{t1:g} s: {changed}/{len(seg)} frames changed (< 45 dB), min "
               f"{np.min(seg):.1f} dB" + ("" if changed else "  -- no change where the fix should be: is it in this render?"))
    low = np.flatnonzero((p < args.psnr_min) & ~expected)
    if expected.all():
        msg = "every frame both films have is in the expected ranges"
    elif expected.any():
        out = p[~expected]
        msg = (f"outside the expected ranges: {len(out)} frames, min {np.min(out):.2f} dB, "
               f"{int(np.sum(~np.isfinite(out)))} identical")
    if len(low) == 0:
        report("PASS", "ref", msg)
        return
    report("FAIL", "ref", msg)
    worst_frames = []
    for a, b in runs_of(low.tolist())[:15]:
        w = a + int(np.argmin(p[a:b + 1]))
        worst_frames.append((float(p[w]), w))
        print(f"            dip  frames {a}-{b}  ({a / fps:.2f}-{(b + 1) / fps:.2f} s)  min {p[a:b + 1].min():.1f} dB"
              f"  worst frame {w}")
    crops = args.crops or os.path.splitext(os.path.basename(path))[0] + "_dips.png"
    write_crops(path, ref, fps, sorted(worst_frames)[:6], crops, vw, vh)
    print(f"            crops of the worst dips: {os.path.abspath(crops)}  (ref | ref crop | video crop | diff x4)")
    print("            LOOK at them before deciding. A hole shows background through the video crop -> [pixel-radius];\n"
          "            finer texture or a glow that differs is resolution, not a defect (scan 1's 4K dipped to 32 dB on\n"
          "            fine patterned texture and brick). After a data fix: is the change only where you meant it?")


def rgb_frame(path, n, fps, w=1920, h=1080):
    t = max(0.0, (n - 0.25) / fps)  # first frame with pts >= t is frame n
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.4f}", "-i", path, "-frames:v", "1", "-vf",
                          f"scale={w}:{h}:flags=bicubic", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(h, w, 3).astype(np.int16)


def write_crops(path, ref, fps, frames, out, vw=1920, vh=1080, k=240):
    """Per dip: the reference frame (thumbnail), then the 240 px window with the largest difference from the
    reference, the same window in the video, and the difference x4."""
    from PIL import Image, ImageDraw
    fw, fh = scale_dims(vw, vh, 1080)
    tw = max(1, round(k * fw / fh))
    rows = []
    for psnr, n in frames:
        a, b = rgb_frame(ref, n, fps, fw, fh), rgb_frame(path, n, fps, fw, fh)
        d = np.abs(a - b).sum(axis=2)
        c = np.cumsum(np.cumsum(np.pad(d, ((1, 0), (1, 0))), 0), 1)
        s = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
        y, x = np.unravel_index(np.argmax(s), s.shape)
        thumb = Image.fromarray(a.astype(np.uint8)).resize((tw, k))
        dr = ImageDraw.Draw(thumb)
        sx, sy = tw / fw, k / fh
        dr.rectangle([x * sx, y * sy, (x + k) * sx, (y + k) * sy], outline=(255, 0, 255), width=2)
        dr.text((6, 4), f"#{n} {n / fps:.2f}s {psnr:.1f}dB", fill=(255, 0, 255))
        crop = lambda im: im[y:y + k, x:x + k]
        dv = np.clip(np.abs(a - b) * 4, 0, 255)
        rows.append(np.concatenate([np.array(thumb), crop(a), crop(b), crop(dv)], axis=1).astype(np.uint8))
    Image.fromarray(np.concatenate(rows, axis=0)).save(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--ref", help="approved master to compare against, frame by frame")
    ap.add_argument("--frames", type=int, help="expected frame count")
    ap.add_argument("--max-mib", type=float, help="size limit, e.g. 30 for a file-send limit")
    ap.add_argument("--psnr-min", type=float, default=36.0, help="fail any frame below this PSNR vs --ref (dB)")
    ap.add_argument("--crops", help="where to save the dip crops (default <video>_dips.png in the current folder)")
    ap.add_argument("--expect", help="seconds ranges where a change is intended, e.g. 39-58,59-67 (a data fix): "
                                     "excluded from the PSNR rule and checked for actually changing")
    ap.add_argument("--silence-max", type=float, default=0.1, help="longest allowed digital-silence run (s)")
    ap.add_argument("--no-dupes", action="store_true", help="skip the repeated-frame scan")
    ap.add_argument("--no-audio-ok", action="store_true", help="a missing audio stream is expected")
    args = ap.parse_args()

    info = ffprobe(args.video)
    r = check_format(info, args.video, args)
    if r is None:
        sys.exit(1)
    v, fps, frames, vdur = r
    check_color(v)
    check_audio(info, args.video, vdur, fps, args)
    mbps = float(info["format"].get("bit_rate", 0)) / 1e6
    if args.no_dupes:
        pass
    elif mbps < 8:
        # a 2-3 Mbit/s share copy collapses near-still handheld frames into repeats (a scan-2 share copy: 10 false hits)
        report("INFO", "dupes", f"skipped at {mbps:.1f} Mbit/s (low-bitrate copies repeat near-still frames); "
                                "run it on the master")
    else:
        check_dupes(args.video, fps, int(v["width"]), int(v["height"]))
    if args.ref:
        check_ref(args.video, args.ref, fps, frames, int(v["width"]), int(v["height"]), args)
    verdict = "FAIL" if "FAIL" in results else "PASS"
    print(f"\n{verdict}  {args.video}")
    sys.exit(1 if verdict == "FAIL" else 0)


if __name__ == "__main__":
    main()

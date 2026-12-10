"""The frames of the user's own clip for a screen inside the scan: numbered JPEGs and a manifest in
public/screens/<name>/, which the film loads frame by frame for film time t (src/kinds/screenFrames.ts). Each
engine holds its capture until the frame is decoded (Remotion's delayRender, HyperFrames' hf-seek waitUntil), so a
frame rendered alone equals the same frame in a run ([pure-time]).

The user's footage is never committed: public/screens/ is git-ignored, like the scan.

usage: python -I tools/screenframes.py <clip> --name <name> --fps <film fps> [--in <s>] [--out <s>] [--size 1024]
       python -I tools/screenframes.py <clip> --probe [--size 1024]
       python -I tools/screenframes.py --test-clip <out.mp4> [--seconds 10] [--fps 30]
  <clip>       the video to show (any file ffmpeg reads; a phone clip shot upright stays upright), or a picture
               (.jpg, .png, .webp, .bmp, .tif): a one-frame clip that holds, turned as its EXIF orientation says
  --name       the folder, public/screens/<name>/ (letters, digits, - and _). A new extraction replaces it
  --fps        the film's frame rate. The clip is resampled to it (ffmpeg's fps filter), so film frame k after the
               screen comes on shows file k: i = clamp(floor((t - tOn) * fps + 1e-6), 0, count - 1)
  --in, --out  the part of the clip to use, in seconds (default: all of it)
  --size       the longer side of a frame, in pixels, at most (default 1024; a smaller clip is not enlarged)
  --probe      print the frames' size as JSON ({"w": ..., "h": ...}) and write nothing
  --test-clip  write a test pattern instead: ffmpeg's testsrc2 (1280x720) with a 16-bit bar strip across its bottom
               fifth that encodes the frame number (bars() reads it back). For checks; it is not the user's footage
  --seconds    the test pattern's length (default 10)

writes public/screens/<name>/00000.jpg, 00001.jpg, ... and manifest.json:
  { "fps": <film fps>, "count": <frames>, "w": <px>, "h": <px>, "avg": [[r, g, b], ...] }
  avg: each frame's mean linear color (the written JPEG, sRGB decoded, 0..1), for the screen's light on the scan
"""
import json
import os
import re
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff

QUALITY = 90       # JPEG quality of the frames
IMAGES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}  # a picture: one frame
STRIP = 0.2        # the test pattern's bar strip: the bottom fifth of the frame
BITS = 16          # its value, most significant bit on the left; each bit is a white|black (1) or black|white (0) pair
TEST_SIZE = (1280, 720)


def linear(rgb8):
    """sRGB-encoded 8-bit values as linear 0..1 (IEC 61966-2-1)."""
    c = np.asarray(rgb8, dtype=np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def frame_size(w, h, size):
    """The longer side at most `size`, the shape kept, never enlarged, both sides even."""
    k = min(1.0, size / max(w, h))
    return max(2, round(w * k / 2) * 2), max(2, round(h * k / 2) * 2)


# ------------------------------------------------------------------------------------------- the test pattern
def draw_strip(frame, n):
    """Paint value n (0..65535) as the bar strip across the bottom fifth of an RGB frame, in place."""
    h, w = frame.shape[:2]
    y0 = round(h * (1 - STRIP))
    for c in range(2 * BITS):
        bit = (n >> (BITS - 1 - c // 2)) & 1
        white = bit != c % 2  # 1: white then black; 0: black then white
        frame[y0:, round(c * w / (2 * BITS)):round((c + 1) * w / (2 * BITS))] = 255 if white else 0


def strip_value(strip):
    """The value of a bar strip seen in a picture: `strip` is an RGB crop from the strip's left edge to its right edge.
    None when it does not read as a strip (too little contrast, or a pair whose halves are not clearly apart)."""
    s = np.asarray(strip, dtype=np.float64)
    if s.ndim == 3:
        s = s.mean(axis=2)
    h, w = s.shape
    rows = s[h // 4:max(h // 4 + 1, (3 * h) // 4)]
    half = []
    for c in range(2 * BITS):
        x0, x1 = c * w / (2 * BITS), (c + 1) * w / (2 * BITS)
        a, b = int(x0 + (x1 - x0) / 4), int(np.ceil(x1 - (x1 - x0) / 4))
        half.append(rows[:, a:max(b, a + 1)].mean())
    contrast = max(half) - min(half)
    if contrast < 40:
        return None
    n = 0
    for b in range(BITS):
        left, right = half[2 * b], half[2 * b + 1]
        if abs(left - right) < 0.3 * contrast:
            return None
        n = n * 2 + (1 if left > right else 0)
    return n


def bars(frame):
    """The value of the bar strip in a whole frame of the test pattern (or None)."""
    f = np.asarray(frame)
    return strip_value(f[round(f.shape[0] * (1 - STRIP)):])


def test_clip(out, seconds, fps):
    """testsrc2 with the bar strip: frame n shows n."""
    w, h = TEST_SIZE
    src = subprocess.Popen([ff.FFMPEG, "-v", "error", "-f", "lavfi", "-i",
                            f"testsrc2=size={w}x{h}:rate={fps}:duration={seconds}",
                            "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    enc = subprocess.Popen([ff.FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}",
                            "-r", str(fps), "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv",
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p",
                            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", out],
                           stdin=subprocess.PIPE)
    n = 0
    try:
        while True:
            buf = src.stdout.read(w * h * 3)
            if len(buf) < w * h * 3:
                break
            frame = np.frombuffer(buf, np.uint8).reshape(h, w, 3).copy()
            draw_strip(frame, n)
            enc.stdin.write(frame.tobytes())
            n += 1
    finally:
        enc.stdin.close()
        src.stdout.close()
    if src.wait() != 0 or enc.wait() != 0:
        ff.fail("ffmpeg could not make the test pattern")
    print(f"{out}: test pattern, {n} frames at {fps} fps, {w}x{h}, bar strip = frame number")


# ------------------------------------------------------------------------------------------------ extraction
def is_image(clip):
    return os.path.splitext(clip)[1].lower() in IMAGES


def upright(path):
    """A picture as RGB, turned the way its EXIF orientation says (a phone photo stands as it was shot)."""
    from PIL import ImageOps
    with Image.open(path) as im:
        return ImageOps.exif_transpose(im).convert("RGB")


def display_size(clip):
    """(width, height) of a clip as it plays: ffmpeg turns a clip with a rotation (a phone shot upright) when it
    decodes it, so its sides swap."""
    out = ff.probe("-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate",
                   "-of", "json", clip)
    stream = json.loads(out)["streams"][0]
    turn = next((float(d["rotation"]) for d in stream.get("side_data_list", []) if "rotation" in d),
                float(stream.get("tags", {}).get("rotate", 0) or 0))
    w, h = int(stream["width"]), int(stream["height"])
    return (h, w) if round(abs(turn)) % 180 == 90 else (w, h)


def source_size(clip):
    if is_image(clip):
        return upright(clip).size
    return display_size(clip)


def ignore_screens():
    rule = b"/public/screens/"
    try:
        with open(".gitignore", "rb") as f:
            previous = f.read()
    except FileNotFoundError:
        previous = b""
    if rule in previous.splitlines():
        return
    newline = b"\r\n" if b"\r\n" in previous else b"\n"
    with open(".gitignore", "ab") as f:
        f.write((newline if previous and not previous.endswith(b"\n") else b"") + rule + newline)
    print("Added /public/screens/ to .gitignore before extracting the footage.")


def extract(clip, name, fps, t_in, t_out, size):
    if not os.path.isfile(clip):
        ff.fail(f"{clip}: no such file")
    vw, vh = source_size(clip)
    w, h = frame_size(vw, vh, size)
    screens = os.path.join("public", "screens")
    final = os.path.join(screens, name)
    stage = os.path.join(screens, f".{name}.partial")
    ignore_screens()
    shutil.rmtree(stage, ignore_errors=True)
    os.makedirs(stage)
    if is_image(clip):
        frames = [np.asarray(upright(clip).resize((w, h), Image.LANCZOS) if (w, h) != (vw, vh) else upright(clip))]
    else:
        frames = None
    args = [ff.FFMPEG, "-v", "error"] + (["-ss", repr(t_in)] if t_in > 0 else []) + ["-i", clip]
    if t_out is not None:
        args += ["-t", repr(t_out - t_in)]
    args += ["-an", "-sn", "-dn", "-vf", f"fps={fps},scale={w}:{h}:flags=lanczos", "-f", "rawvideo",
             "-pix_fmt", "rgb24", "-"]
    avg = []

    def write(frame):
        path = os.path.join(stage, f"{len(avg):05d}.jpg")
        Image.fromarray(frame).save(path, quality=QUALITY)
        # the mean of what the screen will show: the JPEG as written, decoded again
        with Image.open(path) as im:
            avg.append([round(float(v), 6) for v in linear(np.asarray(im.convert("RGB"))).reshape(-1, 3).mean(0)])

    if frames is not None:
        for frame in frames:
            write(frame)
        p, err = None, ""
    else:
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            while True:
                buf = p.stdout.read(w * h * 3)
                if len(buf) < w * h * 3:
                    break
                write(np.frombuffer(buf, np.uint8).reshape(h, w, 3))
        finally:
            p.stdout.close()
            err = p.stderr.read().decode("utf-8", "replace").strip()
            p.stderr.close()
    if p is not None and p.wait() != 0:
        shutil.rmtree(stage, ignore_errors=True)
        ff.fail(f"ffmpeg could not read {clip}: {err}")
    if not avg:
        shutil.rmtree(stage, ignore_errors=True)
        ff.fail(f"no frames between --in {t_in} and --out {t_out if t_out is not None else 'the end'} of {clip}")
    manifest = {"fps": int(fps) if float(fps).is_integer() else fps, "count": len(avg), "w": w, "h": h, "avg": avg}
    with open(os.path.join(stage, "manifest.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, separators=(",", ":"))
        f.write("\n")
    shutil.rmtree(final, ignore_errors=True)
    os.replace(stage, final)
    print(f"{final.replace(os.sep, '/')}/: {len(avg)} frames at {manifest['fps']} fps, {w}x{h} "
          f"(from {os.path.basename(clip)}, {vw}x{vh}, {t_in:g} s to {f'{t_out:g} s' if t_out is not None else 'the end'})")


def main():
    ap = ff.parser(__doc__)
    ap.add_argument("clip", nargs="?")
    ff.option(ap, "--name")
    ff.option(ap, "--fps", type=float)
    ff.option(ap, "--in", dest="t_in", type=float, default=0.0)
    ff.option(ap, "--out", dest="t_out", type=float, default=None)
    ff.option(ap, "--size", type=int, default=1024)
    ff.option(ap, "--test-clip")
    ff.option(ap, "--seconds", type=float, default=10.0)
    ap.add_argument("--probe", action="store_true")
    a = ap.parse_args()
    clip = os.path.abspath(a.clip) if a.clip else None  # relative to the folder it was called from
    test = os.path.abspath(a.test_clip) if a.test_clip else None
    ff.start()
    if a.fps is not None and not a.fps > 0:
        ff.fail("--fps must be above 0")
    if test:
        fps = a.fps or 30
        if not float(fps).is_integer():
            ff.fail("--fps of the test pattern is a whole number")
        test_clip(test, a.seconds, int(fps))
        return
    if not clip:
        ff.fail("give the clip (or --test-clip <out.mp4>)")
    if a.probe:
        if not os.path.isfile(clip):
            ff.fail(f"{clip}: no such file")
        if a.size < 2:
            ff.fail("--size is the longer side in pixels")
        w, h = frame_size(*source_size(clip), a.size)
        print(json.dumps({"w": w, "h": h}))
        return
    if not a.name or not re.fullmatch(r"[A-Za-z0-9_-]+", a.name):
        ff.fail("--name is the screen's folder in public/screens/: letters, digits, - and _")
    if a.fps is None:
        ff.fail("--fps: the film's frame rate (30 for these films)")
    if a.t_in < 0 or (a.t_out is not None and not a.t_out > a.t_in):
        ff.fail("--out must come after --in (seconds into the clip)")
    if a.size < 2:
        ff.fail("--size is the longer side in pixels")
    extract(clip, a.name, a.fps, a.t_in, a.t_out, a.size)


if __name__ == "__main__":
    main()

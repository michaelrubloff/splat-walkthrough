"""Final mix and encode for a film with NO voice: the phone sound (public/ambience.wav from tools/audio.py) is the
whole soundtrack. (A film with a voiceover, subtitles or a branding layer is mixed by tools/mixvo.py.)
  Sound: linear gain to --lufs integrated (measured, EBU R128), then a true-peak safety limiter (run at 192 kHz so
    it sees inter-sample peaks) at --peak-db. No compression: the loud moments keep their punch. The script prints
    how much the limiter has to take off (0 dB when the gained peak is already under the ceiling)
    -> public/mix.wav (24-bit, exactly as long as the bed)
  Picture: the master, re-encoded H.264 High 4:2:0 BT.709 at 16 Mbit/s with AAC 192k 48 kHz, faststart
    -> <out-dir>/<out>.mp4, and a two-pass share copy under --share-mib MiB -> <out-dir>/<out>_share.mp4
The sound is cut (or padded) to the picture's exact sample count at the mux.
A film whose src/blocking.ts SOUNDS has entries gets its effects' sounds here, over the bed (tools/effectsound.py).
--sound-only makes public/mix.wav and stops: hear the sound before there is a master (the review window plays it).
  Missing the loudness mark is then a warning, not a failure: the mix is there to be heard.

usage: python -I tools/mixbed.py --master out/<p>_master_v1.mp4 --out <p>_v1 [--lufs -20] [--peak-db -1.5]
                                 [--share-mib 28] [--out-dir out] [--bed public/ambience.wav]
       python -I tools/mixbed.py --sound-only [--lufs -20] [--peak-db -1.5] [--bed public/ambience.wav]
"""
import math
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import effectsound
import ff

ap = ff.parser(__doc__)
ff.option(ap, "--master")
ff.option(ap, "--out")
ff.option(ap, "--lufs", type=float, default=-20.0)
ff.option(ap, "--peak-db", type=float, default=-1.5)
ff.option(ap, "--share-mib", alias="-ShareMiB", type=float, default=28.0)
ff.option(ap, "--out-dir", default="out")
ff.option(ap, "--bed", default="public/ambience.wav")
ff.option(ap, "--sound-only", action="store_true")
a = ap.parse_args()
if not a.sound_only and None in (a.master, a.out):
    ap.error("the following arguments are required: "
             + ", ".join(o for o, v in (("--master/-Master", a.master), ("--out/-Out", a.out)) if v is None))
ff.start()
lufs, peak, out_dir = a.lufs, a.peak_db, a.out_dir

if not os.path.exists(a.bed):
    sys.exit(f"FAIL: {a.bed} is missing: run python -I tools/audio.py first")
if not a.sound_only:
    if not os.path.exists(a.master):
        sys.exit(f"FAIL: the picture master {a.master} is missing")
    os.makedirs(out_dir, exist_ok=True)
bed, _ = effectsound.film_bed(a.bed)  # the bed itself, for a film with no cues

# 1) the sound: linear gain to the target loudness, then the true-peak safety limiter
bed_n = int(ff.probe("-select_streams", "a:0", "-show_entries", "stream=duration_ts", "-of", "csv=p=0", bed).rstrip(","))
b = ff.loudness(bed, "loudnorm=print_format=json")
g = lufs - float(b["input_i"])
over = float(b["input_tp"]) + g - peak
lim = round(10 ** ((peak - 0.3) / 20), 4)
ff.ffmpeg("-i", bed, "-af",
          f"aresample=48000,aformat=channel_layouts=stereo,volume={ff.num(g)}dB,aresample=192000,"
          f"alimiter=limit={ff.num(lim)}:level=false:attack=5:release=50:latency=1,aresample=48000,apad,"
          f"atrim=end_sample={bed_n}",
          "-c:a", "pcm_s24le", "public/mix.wav")
m = ff.loudness("public/mix.wav", "loudnorm=print_format=json")
print(f"sound: bed {b['input_i']} LUFS, true peak {b['input_tp']} dBTP; gain {g:,.1f} dB to {ff.num(lufs)} LUFS")
if over > 0:
    print(f"  the limiter takes up to {over:,.1f} dB off the loudest peak")
else:
    print(f"  the limiter is idle: the gained peak is {-over:,.1f} dB under the {ff.num(peak)} dBTP ceiling")
ok_sound = abs(float(m["input_i"]) - lufs) <= 0.7 and float(m["input_tp"]) <= peak
print(f"  public/mix.wav: {m['input_i']} LUFS integrated, {m['input_tp']} dBTP true peak, LRA {m['input_lra']} LU   "
      f"{'PASS' if ok_sound else 'WARNING' if a.sound_only else 'FAIL'} (within 0.7 LU of {ff.num(lufs)}, peak at most {ff.num(peak)} dBTP)")
if a.sound_only:
    if not ok_sound:
        print("  public/mix.wav is written and can be heard; a delivery must meet the mark")
    sys.exit(0)

# 2) the picture's exact length
frames = ff.frames(a.master)
fps = ff.fps(a.master)
dur = frames / fps
n = round(frames / fps * 48000)
print(f"picture: {frames} frames at {fps:,.3f} fps = {dur:,.4f} s = {n} samples; the bed has {bed_n} samples")
if n != bed_n:
    print(f"  WARNING: the sound and the picture differ by {(bed_n - n) / 48000:,.3f} s: the sound is cut or padded "
          "to the picture. Regenerate the timeline, tools/audio.py and the master from the same blocking.")

# 3) encodes (flags as tools/mixvo.py)
enc = ["-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-colorspace", "bt709",
       "-color_primaries", "bt709", "-color_trc", "bt709", "-bsf:v", ff.BSF]
gop = round(fps)
hq = ["-preset", "slow", "-b:v", "16M", "-maxrate", "20M", "-bufsize", "32M", "-g", gop]
fc = f"[0:v]format=yuv420p[v];[1:a]apad,atrim=end_sample={n}[a]"
full, share = f"{out_dir}/{a.out}.mp4", f"{out_dir}/{a.out}_share.mp4"
ff.ffmpeg("-i", a.master, "-i", "public/mix.wav", "-filter_complex", fc, "-map", "[v]", "-map", "[a]", *enc, *hq,
          "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-frames:v", frames, "-movflags", "+faststart", full)
# share copy under --share-mib MiB: two-pass, sized from the duration with 2 MiB to spare; never above the master's rate
kbps = min(16000, math.floor(((a.share_mib - 2) * 8 * 1024) / dur) - 140)
sh = ["-preset", "slower", "-b:v", f"{kbps}k", "-maxrate", f"{math.floor(kbps * 1.6)}k", "-bufsize", f"{kbps * 2}k",
      "-g", gop * 2]
with tempfile.TemporaryDirectory() as tmp:
    log = os.path.join(tmp, "mixbed_2pass")
    ff.ffmpeg("-i", a.master, "-vf", "format=yuv420p", *enc, *sh, "-frames:v", frames, "-pass", "1",
              "-passlogfile", log, "-an", "-f", "mp4", ff.NULL)
    ff.ffmpeg("-i", a.master, "-i", "public/mix.wav", "-filter_complex", fc, "-map", "[v]", "-map", "[a]", *enc, *sh,
              "-frames:v", frames, "-pass", "2", "-passlogfile", log, "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
              "-movflags", "+faststart", share)

# 4) report
ok = ok_sound
for f in (full, share):
    if not os.path.exists(f):
        print(f"FAIL: {f} was not written")
        ok = False
        continue
    vf = ff.frames(f)
    ad = float(ff.probe("-select_streams", "a:0", "-show_entries", "stream=duration", "-of", "csv=p=0", f).rstrip(","))
    line = (f"{os.path.basename(f)}  {ff.mib(f):,.2f} MiB  picture {vf} frames, sound {ad:,.3f} s "
            f"(picture {dur:,.3f} s)")
    if vf != frames or abs(ad - dur) > 0.05:
        line += "   FAIL: length"
        ok = False
    print(line)
if os.path.exists(share):
    size = ff.mib(share)
    if size < a.share_mib:
        print(f"share copy: {size:,.2f} MiB, under {ff.num(a.share_mib)} MiB   PASS")
    else:
        print(f"share copy: {size:,.2f} MiB, NOT under {ff.num(a.share_mib)} MiB   FAIL")
        ok = False
print("mixbed: PASS" if ok else "mixbed: FAIL")
sys.exit(0 if ok else 1)

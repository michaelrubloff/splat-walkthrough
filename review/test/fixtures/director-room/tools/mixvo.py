"""Final mix: voiceover over the phone-sound bed, the branding layer, and subtitles. Output names follow the project
folder.
  Voice (public/vo.wav from tools/vo_eleven.py): high-pass 70 Hz, gentle 2.5:1 compression, two-pass EBU R128 to
    -16 LUFS / -1.5 dBTP, dual mono, 48 kHz  ->  public/vo_mix.wav
  Bed (public/ambience.wav, footsteps + room tone): linear gain to --bed-lufs, ducked under the voice by a sidechain
    compressor (~4-6 dB while speaking, 0.6 s release), summed with the voice, true-peak limited -> public/mix.wav
  Picture: the walk master; with --brand, its last frame is held under the end card (tpad clone) and the branding
    layer (out/<project>_brand_vN.mov, ProRes 4444 with alpha, from the Brand composition) is laid over it.
  Deliveries at 1080p 16 Mbit/s with AAC 192k: one clean (soft SRT track), one with burned-in subtitles (tts/subs.ass
    from tools/subs.py), and a burned-in share copy sized under 30 MiB.
The sound is cut to the picture's exact sample count (the film: walk + end card).
A film whose src/blocking.ts SOUNDS has entries gets its effects' sounds in the bed, so the voice ducks them too
(tools/effectsound.py). The bed's gain is measured without them: a loud one cannot push the footsteps down.
--sound-only makes public/mix.wav, as long as the bed, and stops: hear the sound before there is a master.

usage: python -I tools/mixvo.py --master out/<p>_master_v1.mp4 --out <p>_v1 [--brand out/<p>_brand_v1.mov]
                                [--bed-lufs -31]
       python -I tools/mixvo.py --sound-only [--bed-lufs -31]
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
ff.option(ap, "--brand", default="")
ff.option(ap, "--bed-lufs", type=float, default=-31.0)
ff.option(ap, "--sound-only", action="store_true")
a = ap.parse_args()
if not a.sound_only and None in (a.master, a.out):
    ap.error("the following arguments are required: "
             + ", ".join(o for o, v in (("--master/-Master", a.master), ("--out/-Out", a.out)) if v is None))
ff.start()
name = ff.NAME

if a.sound_only:
    if not os.path.exists("public/ambience.wav"):
        sys.exit("FAIL: public/ambience.wav is missing: run python -I tools/audio.py first")
    n = int(ff.probe("-select_streams", "a:0", "-show_entries", "stream=duration_ts", "-of", "csv=p=0",
                     "public/ambience.wav").rstrip(","))
else:
    walk_frames = ff.frames(a.master, "v")
    film_frames = ff.frames(a.brand, "v") if a.brand else walk_frames
    card_s = (film_frames - walk_frames) / 30
    n = round(film_frames / 30 * 48000)
    print(f"picture: walk {walk_frames} frames, film {film_frames} frames ({card_s:,.2f} s end card), sound {n} samples")
bed = None
if os.path.exists("public/ambience.wav"):
    bed, _ = effectsound.film_bed("public/ambience.wav")  # the bed itself, for a film with no cues
elif effectsound.asked() is not False:
    print("WARNING: there is no public/ambience.wav, so any effects' sounds (src/blocking.ts SOUNDS) are not in this mix")

# 1) voice
pre = "highpass=f=70,acompressor=threshold=-22dB:ratio=2.5:attack=10:release=150:makeup=1"
j = ff.loudness("public/vo.wav", f"{pre},loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json")
ln = (f"loudnorm=I=-16:TP=-1.5:LRA=11:measured_I={j['input_i']}:measured_TP={j['input_tp']}"
      f":measured_LRA={j['input_lra']}:measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true")
ff.ffmpeg("-i", "public/vo.wav", "-af", f"{pre},{ln},aresample=48000,apad,atrim=end_sample={n}", "-ac", "2",
          "-c:a", "pcm_s24le", "public/vo_mix.wav")

# 2) bed under the voice
audio = "public/vo_mix.wav"
if bed:
    b = ff.loudness("public/ambience.wav", "loudnorm=print_format=json")
    g = a.bed_lufs - float(b["input_i"])
    # sidechaincompress stops short of its inputs' end (it lost the record-stop tap in an earlier mix), so both its
    # inputs are padded with 1 s and its output trimmed back to the picture's exact sample count.
    ff.ffmpeg("-i", "public/vo_mix.wav", "-i", bed, "-filter_complex",
              f"[1:a]aresample=48000,aformat=channel_layouts=stereo,volume={ff.num(g)}dB,apad=pad_dur=1[bed];"
              "[0:a]asplit[v1][v2];[v2]apad=pad_dur=1[key];"
              f"[bed][key]sidechaincompress=threshold=0.02:ratio=3:attack=40:release=600:makeup=1,atrim=end_sample={n}[duck];"
              f"[v1][duck]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.84:level=false,apad,atrim=end_sample={n}[out]",
              "-map", "[out]", "-c:a", "pcm_s24le", "public/mix.wav")
    audio = "public/mix.wav"
    print(f"bed: measured {b['input_i']} LUFS, gain {g:,.1f} dB to {ff.num(a.bed_lufs)} LUFS")
if a.sound_only:
    print(f"public/mix.wav: {n / 48000:,.2f} s")
    sys.exit(0)

enc = ["-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-colorspace", "bt709",
       "-color_primaries", "bt709", "-color_trc", "bt709", "-bsf:v", ff.BSF]
hq = ["-preset", "slow", "-b:v", "16M", "-maxrate", "20M", "-bufsize", "32M", "-g", "30"]
subs = ff.subs_filter("tts/subs.ass")
# the picture: the walk, its last frame held under the end card, the branding layer over it
if a.brand:
    pin = ["-i", a.master, "-i", a.brand]
    pic = (f"[0:v]tpad=stop_mode=clone:stop_duration={ff.num(card_s)}[w];[1:v]format=yuva444p10le[b];"
           "[w][b]overlay=format=auto:eof_action=pass,format=yuv420p")
else:
    pin = ["-i", a.master]
    pic = "[0:v]format=yuv420p"
ai = 2 if a.brand else 1
out = f"out/{a.out}"

# 3a) clean delivery with a soft (toggleable) subtitle track. Encode picture + sound first, then remux the SRT in:
#     -shortest with a sparse subtitle input makes ffmpeg buffer frames forever waiting for the next caption.
ff.ffmpeg(*pin, "-i", audio, "-filter_complex", f"{pic}[v]", "-map", "[v]", "-map", f"{ai}:a:0", *enc, *hq,
          "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-frames:v", film_frames, f"{out}_nosrt.mp4")
ff.ffmpeg("-i", f"{out}_nosrt.mp4", "-i", f"out/{name}_vo.srt", "-map", "0", "-map", "1", "-c", "copy",
          "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-movflags", "+faststart", f"{out}.mp4")
os.remove(f"{out}_nosrt.mp4")
# 3b) burned-in subtitles
ff.ffmpeg(*pin, "-i", audio, "-filter_complex", f"{pic},{subs}[v]", "-map", "[v]", "-map", f"{ai}:a:0", *enc, *hq,
          "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-frames:v", film_frames, "-movflags", "+faststart",
          f"{out}_subs.mp4")
# 3c) burned-in share copy under 30 MiB (two-pass; both passes see the same filtered picture)
dur = film_frames / 30
kbps = math.floor((27.5 * 8 * 1024) / dur) - 140
sh = ["-preset", "slower", "-b:v", f"{kbps}k", "-maxrate", f"{math.floor(kbps * 1.6)}k", "-bufsize", f"{kbps * 2}k",
      "-g", "60"]
with tempfile.TemporaryDirectory() as tmp:
    log = os.path.join(tmp, "mixvo_2pass")
    ff.ffmpeg(*pin, "-filter_complex", f"{pic},{subs}[v]", "-map", "[v]", *enc, *sh, "-frames:v", film_frames,
              "-pass", "1", "-passlogfile", log, "-an", "-f", "mp4", ff.NULL)
    ff.ffmpeg(*pin, "-i", audio, "-filter_complex", f"{pic},{subs}[v]", "-map", "[v]", "-map", f"{ai}:a:0", *enc,
              *sh, "-frames:v", film_frames, "-pass", "2", "-passlogfile", log, "-c:a", "aac", "-b:a", "128k",
              "-ar", "48000", "-movflags", "+faststart", f"{out}_subs_share.mp4")
for f in (f"{out}.mp4", f"{out}_subs.mp4", f"{out}_subs_share.mp4"):
    print(f"{os.path.basename(f)}  {ff.mib(f):,.1f} MB")

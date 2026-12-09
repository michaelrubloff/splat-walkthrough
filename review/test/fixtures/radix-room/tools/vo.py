"""Voiceover script and timing, plus a local voice (Kokoro, ONNX) for drafts.

LINES is the script: one (start, nominal end, text) per line, in seconds of the film. PLACEHOLDER: the starter's single
line only shows the format, and lets the tools that import this file (vo_eleven, subs, vocheck, mixcheck) load.
Replace it in Stage 3 with the approved script ([script-sources]; story.md 7-8: each line on its moment in the walk).

usage:  <venv python> -I tools/vo.py [--phonemes WORD ...] [--voice af_heart]
writes: tts/out/line_NN.wav (trimmed, 24 kHz) and public/vo.wav (48 kHz mono, placed, unprocessed)

Each line has a window (start, end) from the script doc. A line is spoken at natural speed when it fits;
otherwise it is sped up (at most MAX_SPEED) and, if still long, allowed to run into the following silence
but never closer than GAP to the next line. tools/vo_eleven.py does the same with an ElevenLabs voice (the delivery
voice); this local voice is for timing drafts.
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "tts" / "models"
OUT = ROOT / "tts" / "out"
SR_OUT = 48000
MAX_SPEED = 1.12
GAP = 0.25
VOICE = "am_michael:0.5+am_onyx:0.5"  # a Kokoro voice name, or a blend of style vectors by weight
BASE_SPEED = 0.9  # slower than Kokoro's default (~164 wpm at 0.95): an unhurried read, ~150 wpm


def film_len():
    """The film's length in seconds: the walk's frames (tools/out/timeline.json) plus the end card (src/brand.json
    endCardS). The voice track must be exactly this long; it changes whenever the walk is re-blocked."""
    try:
        tl = json.loads((ROOT / "tools" / "out" / "timeline.json").read_text(encoding="utf-8"))
        card = json.loads((ROOT / "src" / "brand.json").read_text(encoding="utf-8"))["endCardS"]
    except (OSError, KeyError, ValueError):
        return 0.0  # no timeline yet: run node scripts/export-timeline.mts first
    return (tl["frames"] + round(card * tl["fps"])) / tl["fps"]


VIDEO_LEN = film_len()

# (start, nominal end, text as read). Names keep their real spelling where the voice reads them right (check with
# --phonemes); numbers are spelled out; em dashes become commas. Mark the approval: "APPROVED by the user <date>".
LINES = [  # PLACEHOLDER
    (2.5, 6.0, "Placeholder line: replace it with the approved script."),
]


def trim(x, sr, thresh_db=-45.0, pad=0.03):
    env = np.abs(x)
    th = np.max(env) * 10 ** (thresh_db / 20)
    idx = np.where(env > th)[0]
    if len(idx) == 0:
        return x
    a = max(0, idx[0] - int(pad * sr))
    b = min(len(x), idx[-1] + int(pad * sr))
    y = x[a:b].copy()
    f = int(0.008 * sr)
    y[:f] *= np.linspace(0, 1, f)
    y[-f:] *= np.linspace(1, 0, f)
    return y


def main():
    from kokoro_onnx import Kokoro
    from scipy.signal import resample_poly
    sys.stdout.reconfigure(encoding="utf-8")  # IPA in the phoneme report; -I ignores PYTHONIOENCODING
    if VIDEO_LEN <= 0:
        raise SystemExit("no timeline: run node scripts/export-timeline.mts first")
    spec = sys.argv[sys.argv.index("--voice") + 1] if "--voice" in sys.argv else VOICE
    k = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    if ":" in spec:
        voice = sum(float(w) * k.get_voice_style(v) for v, w in (p.split(":") for p in spec.split("+")))
    else:
        voice = spec
    if "--phonemes" in sys.argv:  # how espeak will say the names in the script: --phonemes Name1 Name2 ...
        for w in [a for a in sys.argv[sys.argv.index("--phonemes") + 1:] if not a.startswith("--")]:
            print(f"{w:14s} {k.tokenizer.phonemize(w, 'en-us')}")
        return
    OUT.mkdir(parents=True, exist_ok=True)
    clips, report = [], []
    for i, (t0, t1, text) in enumerate(LINES):
        win = t1 - t0
        speed = BASE_SPEED
        audio, sr = k.create(text, voice=voice, speed=speed, lang="en-us")
        y = trim(np.asarray(audio, dtype=np.float32), sr)
        nat = len(y) / sr
        if nat > win:
            speed = min(MAX_SPEED, BASE_SPEED * nat / win * 1.01)
            audio, sr = k.create(text, voice=voice, speed=speed, lang="en-us")
            y = trim(np.asarray(audio, dtype=np.float32), sr)
        sf.write(OUT / f"line_{i + 1:02d}.wav", y, sr)
        clips.append((t0, y, sr))
        report.append({"line": i + 1, "start": t0, "window": round(win, 2), "dur": round(len(y) / sr, 2),
                       "speed": round(speed, 3), "words": len(text.split())})
    # place on the timeline at 48 kHz (polyphase resample from Kokoro's 24 kHz)
    track = np.zeros(int(VIDEO_LEN * SR_OUT), dtype=np.float32)
    for n, (t0, y, sr) in enumerate(clips):
        z = resample_poly(y, SR_OUT, sr).astype(np.float32)
        a = int(t0 * SR_OUT)
        b = min(len(track), a + len(z))
        track[a:b] += z[: b - a]
        end = t0 + len(z) / SR_OUT
        nxt = LINES[n + 1][0] if n + 1 < len(LINES) else VIDEO_LEN
        report[n]["end"] = round(end, 2)
        report[n]["clear_to_next"] = round(nxt - end, 2)
    sf.write(ROOT / "public" / "vo.wav", track, SR_OUT, subtype="FLOAT")
    for r in report:
        flag = "" if r["clear_to_next"] >= GAP else "  <-- too close"
        print(json.dumps(r) + flag)
    total = sum(len(t.split()) for _, _, t in LINES)
    spoken = sum(len(y) / sr for _, y, sr in clips)
    print(f"{len(LINES)} lines, {total} words, {spoken:.1f} s spoken, {60 * total / spoken:.0f} wpm, voice {spec}")


if __name__ == "__main__":
    main()

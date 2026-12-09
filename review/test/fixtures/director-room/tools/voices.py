"""Audition Kokoro voices objectively (I can't listen): read the same passage with each candidate, then report
median pitch (lower = deeper), pitch spread, speaking rate and Whisper word errors.

usage: <venv python> -I tools/voices.py [voice ...]     (default: all male voices + a blend)
writes tts/audition/<voice>.wav
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import difflib
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from faster_whisper import WhisperModel
from kokoro_onnx import Kokoro
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "tts" / "models"
OUT = ROOT / "tts" / "audition"
# A neutral passage with names, a number and a question in it. Once the script is approved, audition on two of its
# own lines instead: they carry the names and terms the voice has to get right.
TEXT = ("Step inside and take a moment to look around. The room was finished in nineteen twelve, and most of what you "
        "see is original. Why does the light fall the way it does? Walk a little further, and the answer is overhead.")
BLENDS = {"blend_michael_onyx": {"am_michael": 0.5, "am_onyx": 0.5},
          "blend_fenrir_onyx": {"am_fenrir": 0.5, "am_onyx": 0.5}}


def f0_track(x, sr, fmin=60.0, fmax=260.0):
    n, hop = int(0.04 * sr), int(0.01 * sr)
    lo, hi = int(sr / fmax), int(sr / fmin)
    thr = 0.1 * np.sqrt(np.mean(x ** 2)) * 3
    out = []
    for a in range(0, len(x) - n, hop):
        fr = x[a:a + n] - np.mean(x[a:a + n])
        if np.sqrt(np.mean(fr ** 2)) < thr:
            continue
        ac = np.correlate(fr, fr, "full")[n - 1:]
        ac /= ac[0] + 1e-12
        k = lo + int(np.argmax(ac[lo:hi]))
        if ac[k] > 0.55:
            out.append(sr / k)
    return np.array(out)


def norm(s):
    s = re.sub(r"[^a-z' ]", " ", s.lower().replace("-", " "))
    return [w.strip("'") for w in s.split() if w.strip("'")]


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    k = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    names = sys.argv[1:] or [v for v in k.get_voices() if v[:2] in ("am", "bm")] + list(BLENDS)
    asr = WhisperModel("small.en", device="cpu", compute_type="int8",
                       download_root=str(MODELS / "whisper"))
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []
    for name in names:
        voice = name
        if name in BLENDS:
            voice = sum(w * k.get_voice_style(v) for v, w in BLENDS[name].items())
        audio, sr = k.create(TEXT, voice=voice, speed=0.9, lang="en-us")
        x = np.asarray(audio, dtype=np.float32)
        sf.write(OUT / f"{name}.wav", x, sr)
        f0 = f0_track(x, sr)
        segs, _ = asr.transcribe(resample_poly(x, 16000, sr).astype(np.float32), language="en", beam_size=5)
        heard = " ".join(s.text.strip() for s in segs)
        a, b = norm(TEXT), norm(heard)
        ops = difflib.SequenceMatcher(a=a, b=b).get_opcodes()
        err = sum(max(i2 - i1, j2 - j1) for op, i1, i2, j1, j2 in ops if op != "equal")
        bad = [f"{' '.join(a[i1:i2])}->{' '.join(b[j1:j2])}" for op, i1, i2, j1, j2 in ops if op != "equal"]
        rows.append((name, float(np.median(f0)) if len(f0) else 0.0,
                     float(np.percentile(f0, 90) - np.percentile(f0, 10)) if len(f0) else 0.0,
                     60 * len(a) / (len(x) / sr), err, "; ".join(bad)))
    rows.sort(key=lambda r: r[1])
    print(f"{'voice':22s} {'F0 med':>7s} {'F0 p10-90':>9s} {'wpm':>5s} {'errs':>4s}  differences")
    for r in rows:
        print(f"{r[0]:22s} {r[1]:7.1f} {r[2]:9.1f} {r[3]:5.0f} {r[4]:4d}  {r[5]}")


if __name__ == "__main__":
    main()

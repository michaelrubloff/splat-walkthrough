"""Accent proxy (I can't listen): rhoticity of an "-er"/"-ers" ending, measured as the third formant (F3).
American English keeps the r ("visitors" -> VIZ-i-terz): F3 drops to roughly 1.5-2.0 kHz for a male voice.
Non-rhotic British drops it (VIZ-i-tuhz): F3 stays around 2.3-2.6 kHz.

rhotic_f3(wav, words, word) -> low-percentile F3 (Hz) over the last 55% of that word, from LPC formant tracking.
Needs the line's word timings (tts/out/line_NN.words.json, written by tools/vo_eleven.py).
usage: <venv python> -I tools/accent.py <line> <word> [<line> <word> ...]
           F3 of each word in tts/out/line_NN.wav: calibrate on the -er words of lines the user approved first
       <venv python> -I tools/accent.py compare <stem>:<goat word>[:<er word>] ...
           F2 of a GOAT-vowel word ("go", "home"; fronted, so higher, in British English) and F3 of an -er word,
           for takes given as paths without .wav (tts/out/line_03, tts/retake/line3_ctx_s55_1876)
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import lfilter, resample_poly

ROOT = Path(__file__).resolve().parent.parent
FS = 10000


def lpc(frame, order):
    r = np.correlate(frame, frame, "full")[len(frame) - 1:len(frame) + order]
    a = np.zeros(order + 1)
    a[0], e = 1.0, r[0] + 1e-12
    for i in range(1, order + 1):  # Levinson-Durbin
        k = -(r[i] + np.dot(a[1:i], r[i - 1:0:-1])) / e
        a[1:i + 1] = a[1:i + 1] + k * np.concatenate([a[i - 1:0:-1], [1.0]])
        e *= 1 - k * k
    return a


def formants(seg, sr):
    x = resample_poly(seg, FS, sr)
    x = lfilter([1, -0.63], [1], x)
    n, hop = int(0.025 * FS), int(0.005 * FS)
    win = np.hamming(n)
    out = []
    for s in range(0, len(x) - n, hop):
        f = x[s:s + n] * win
        if np.sqrt(np.mean(f ** 2)) < 1e-3:
            continue
        roots = np.roots(lpc(f, 12))
        roots = roots[np.imag(roots) > 0]
        freqs = np.angle(roots) * FS / (2 * np.pi)
        bws = -FS / np.pi * np.log(np.abs(roots))
        fr = np.sort(freqs[(freqs > 150) & (bws < 400)])
        if len(fr) >= 3:
            out.append(fr[:3])
    return np.array(out)


def rhotic_f3(wav, words, word, part=0.55):
    x, sr = sf.read(str(wav), dtype="float32")
    x = x.mean(axis=1) if x.ndim > 1 else x
    hits = [w for w in words if w[0].lower().strip(".,;:!?").startswith(word.lower())]
    if not hits:
        return None
    w, a, b = hits[0]
    a2 = a + (1 - part) * (b - a)
    # a final "s" (visitors, others) is frication with no formants: stop before it
    b2 = b - 0.18 * (b - a) if w.lower().strip(".,;:!?").endswith("s") else b
    seg = x[int(max(0, a2) * sr):int(b2 * sr)]
    f = formants(seg, sr)
    f3 = f[:, 2] if len(f) else np.array([])
    f3 = f3[(f3 > 1300) & (f3 < 3500)]
    return float(np.percentile(f3, 25)) if len(f3) >= 3 else None


def vowel_f2(wav, words, word, a_frac=0.2, b_frac=0.55):
    """Median F2 over part of a word: the GOAT vowel (as in "go") is fronted in British English (higher F2)."""
    x, sr = sf.read(str(wav), dtype="float32")
    hits = [w for w in words if w[0].lower().strip(".,;:!?").startswith(word.lower())]
    if not hits:
        return None
    _, a, b = hits[0]
    f = formants(x[int((a + a_frac * (b - a)) * sr):int((a + b_frac * (b - a)) * sr)], sr)
    f2 = f[:, 1] if len(f) else np.array([])
    f2 = f2[(f2 > 600) & (f2 < 2200)]
    return float(np.median(f2)) if len(f2) >= 3 else None


def compare(items):
    for item in items:
        stem, *ws = item.split(":")
        stem = ROOT / stem
        words = json.loads(Path(str(stem) + ".words.json").read_text(encoding="utf-8"))
        f2 = vowel_f2(Path(str(stem) + ".wav"), words, ws[0]) if ws else None
        f3 = rhotic_f3(Path(str(stem) + ".wav"), words, ws[1]) if len(ws) > 1 else None
        print(f"{stem.name:26s} {ws[0] if ws else '-':8s} F2 {f2 or 0:6.0f} Hz" + (f"   {ws[1]} F3 {f3:6.0f} Hz" if f3 else ""))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) > 1 and sys.argv[1] == "compare":
        return compare(sys.argv[2:])
    od = ROOT / "tts" / "out"
    args = sys.argv[1:]
    if not args or len(args) % 2:
        sys.exit(__doc__)
    probes = list(zip(map(int, args[::2]), args[1::2]))
    for n, word in probes:
        words = json.loads((od / f"line_{n:02d}.words.json").read_text(encoding="utf-8"))
        f3 = rhotic_f3(od / f"line_{n:02d}.wav", words, word)
        print(f"line {n:2d} {word:10s} F3 {f3:7.0f} Hz" if f3 else f"line {n:2d} {word:10s} F3 n/a")


if __name__ == "__main__":
    main()

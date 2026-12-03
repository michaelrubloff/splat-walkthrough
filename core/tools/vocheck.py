"""Objective check of the synthesised voiceover (I can't listen): transcribe each line with Whisper
and compare it with the script, word by word.

usage: <venv python> -I tools/vocheck.py
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import difflib
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from faster_whisper import WhisperModel
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from vo import LINES  # noqa: E402

# Numbers as the script writes them -> as Whisper may write the spoken words (or the other way round). Fill per script,
# e.g. {"1995": "nineteen ninety-five", "2,000": "two thousand"}.
NUM: dict[str, str] = {}


def norm(s):
    s = s.lower()
    for k, v in NUM.items():
        s = s.replace(k, v)
    s = s.replace("-", " ")
    s = re.sub(r"[^a-z' ]", " ", s)
    return [w.strip("'") for w in s.split() if w.strip("'")]


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    model = WhisperModel("small.en", device="cpu", compute_type="int8",
                         download_root=str(ROOT / "tts" / "models" / "whisper"))
    if "--words" in sys.argv:  # word timings for one line: spot unnatural pauses inside a phrase
        n = int(sys.argv[sys.argv.index("--words") + 1])
        x, sr = sf.read(str(ROOT / "tts" / "out" / f"line_{n:02d}.wav"), dtype="float32")
        segs, _ = model.transcribe(resample_poly(x, 16000, sr).astype(np.float32), language="en",
                                   word_timestamps=True, beam_size=5)
        prev = None
        for s in segs:
            for w in s.words:
                gap = 0.0 if prev is None else w.start - prev
                print(f"{w.start:6.2f}-{w.end:5.2f}  gap {gap:4.2f}  {w.word.strip()}")
                prev = w.end
        return
    total_err = total = 0
    for i, (_, _, text) in enumerate(LINES):
        wav = ROOT / "tts" / "out" / f"line_{i + 1:02d}.wav"
        x, sr = sf.read(str(wav), dtype="float32")  # numpy in: the installed PyAV is too new for its decoder
        x = resample_poly(x, 16000, sr).astype(np.float32)
        segs, _ = model.transcribe(x, language="en", beam_size=5, condition_on_previous_text=False)
        heard = " ".join(s.text.strip() for s in segs)
        a, b = norm(text), norm(heard)
        sm = difflib.SequenceMatcher(a=a, b=b)
        diffs = [(" ".join(a[i1:i2]), " ".join(b[j1:j2])) for op, i1, i2, j1, j2 in sm.get_opcodes() if op != "equal"]
        err = sum(max(i2 - i1, j2 - j1) for op, i1, i2, j1, j2 in sm.get_opcodes() if op != "equal")
        total_err += err
        total += len(a)
        print(f"line {i + 1:2d}: {'OK ' if not diffs else 'DIFF'} heard: {heard}")
        for want, got in diffs:
            print(f"          script '{want}'  ->  heard '{got}'")
    print(f"word differences: {total_err}/{total}")


if __name__ == "__main__":
    main()

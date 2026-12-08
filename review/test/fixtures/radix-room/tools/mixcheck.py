"""Check the final mix for dead air: level in the pauses between voice lines vs under the voice, and the quietest
moment overall (50 ms RMS). usage: <venv python> -I tools/mixcheck.py [public/mix.wav]
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from vo import LINES  # noqa: E402


def db(x):
    return 20 * np.log10(max(x, 1e-9))


def main():
    p = ROOT / (sys.argv[1] if len(sys.argv) > 1 else "public/mix.wav")
    x, sr = sf.read(str(p), dtype="float32")
    x = x.mean(axis=1) if x.ndim > 1 else x
    hop = int(0.05 * sr)
    rms = np.sqrt(np.convolve(x ** 2, np.ones(hop) / hop, mode="valid")[::hop])
    t = np.arange(len(rms)) * 0.05
    # spoken spans from the placed lines (actual durations from the trimmed line files)
    spans = []
    for i, (t0, _, _) in enumerate(LINES):
        info = sf.info(str(ROOT / "tts" / "out" / f"line_{i + 1:02d}.wav"))
        spans.append((t0, t0 + info.duration))
    speech = np.zeros(len(t), bool)
    for a, b in spans:
        speech |= (t >= a) & (t < b)
    gaps = ~speech & (t > 0.3) & (t < t[-1] - 0.3)
    print(f"quietest 50 ms anywhere: {db(rms.min()):.1f} dBFS at {t[rms.argmin()]:.2f} s")
    print(f"pauses between lines: median {db(np.median(rms[gaps])):.1f} dBFS, quietest {db(rms[gaps].min()):.1f} dBFS")
    print(f"under the voice:      median {db(np.median(rms[speech])):.1f} dBFS")
    worst = [(round(float(a), 2), round(float(db(r)), 1)) for a, r in zip(t[gaps], rms[gaps]) if db(r) < -60]
    print(f"50 ms windows in pauses below -60 dBFS: {len(worst)}" + (f"  {json.dumps(worst[:10])}" if worst else ""))


if __name__ == "__main__":
    main()

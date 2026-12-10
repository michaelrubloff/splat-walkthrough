"""Compare a frequency band's short-term level between two soundtracks at given times.
usage: python -I tools/bandcmp.py <old.wav|.mp4> <new.wav> lo hi t1 [t2 ...]"""
import sys, subprocess
import numpy as np
from scipy import signal
from scipy.io import wavfile

def load(p):
    if not p.endswith('.wav'):
        raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', p, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
                             capture_output=True, check=True).stdout
        return 48000, np.frombuffer(raw, np.int16).astype(np.float64) / 32768
    sr, x = wavfile.read(p); x = x.astype(np.float64) / 32768
    return sr, (x.mean(1) if x.ndim > 1 else x)

(sa, a), (sb, b) = load(sys.argv[1]), load(sys.argv[2])
lo, hi = float(sys.argv[3]), float(sys.argv[4])
sos = signal.butter(4, [lo, hi], 'bandpass', fs=sa, output='sos')
fa, fb = signal.sosfilt(sos, a), signal.sosfilt(sos, b)
for t in map(float, sys.argv[5:]):
    i0, i1 = int((t - 0.15) * sa), int((t + 0.15) * sa)
    la = 10 * np.log10((fa[i0:i1] ** 2).mean() + 1e-20); lb = 10 * np.log10((fb[i0:i1] ** 2).mean() + 1e-20)
    print(f't={t:5.1f}s  {lo:.0f}-{hi:.0f} Hz: old {la:6.1f} dB  new {lb:6.1f} dB  change {lb - la:+5.1f} dB')

"""Checks on public/ambience.wav: format and length, digital-silence runs, short-term level over time
(with the doorway crossfade marked), and the late-reverb decay of steps in each space.
A film of several places joined by portals is checked by tools/bedcheck_places.py instead (this command runs it):
the same, per section, plus whether the change of place is heard at each crossing ([place-sound]).
usage: python -I tools/bedcheck.py [wav=public/ambience.wav]"""
import sys, json
import numpy as np
from scipy.io import wavfile
from PIL import Image, ImageDraw
import os
if os.path.exists('src/scene.json') and json.load(open('src/scene.json', encoding='utf-8')).get('places'):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import bedcheck_places
    bedcheck_places.main(sys.argv[1] if len(sys.argv) > 1 else 'public/ambience.wav')   # exits

path = sys.argv[1] if len(sys.argv) > 1 else 'public/ambience.wav'
sr, x = wavfile.read(path)
tl = json.load(open('tools/out/timeline.json'))
card = json.load(open('src/brand.json', encoding='utf-8'))['endCardS']
film_frames = tl['frames'] + int(round(card * tl['fps']))
print(f'{path}: {sr} Hz, {x.dtype}, {x.shape[1] if x.ndim > 1 else 1} ch, {len(x)} samples = {len(x) / sr:.5f} s '
      f'(film = walk {tl["frames"]} + end card = {film_frames} frames = {film_frames / tl["fps"]:.5f} s)')
if len(x) != int(round(film_frames * sr / tl['fps'])):
    print('  FAIL: the bed is not exactly as long as the film')
xf = x.astype(np.float64) / 32768
for ch in range(xf.shape[1]):
    z = (x[:, ch] == 0).astype(np.int8)
    d = np.diff(np.r_[0, z, 0]); starts, ends = np.where(d == 1)[0], np.where(d == -1)[0]
    longest = (ends - starts).max() if len(starts) else 0
    print(f'  ch{ch}: peak {20 * np.log10(np.abs(xf[:, ch]).max()):.1f} dBFS, RMS {20 * np.log10(np.sqrt((xf[:, ch] ** 2).mean())):.1f} dBFS, '
          f'longest run of digital zero: {longest} samples')
w = int(0.05 * sr)
m = xf.mean(1)
e = 20 * np.log10(np.sqrt(np.convolve(m ** 2, np.ones(w) / w, 'valid')) + 1e-12)
# quietest 1 s windows (the floor between steps)
sec = [np.percentile(e[i:i + sr], 10) for i in range(0, len(e) - sr, sr)]
print(f'  per-second floor (10th pct of 50 ms RMS): min {min(sec):.1f}, median {np.median(sec):.1f}, max {max(sec):.1f} dBFS')
W, H = 1600, 300
im = Image.new('RGB', (W, H), (18, 18, 22)); dr = ImageDraw.Draw(im)
T = len(m) / sr
X = lambda s: 40 + (W - 60) * s / T
Y = lambda v: 20 + (H - 40) * (-v) / 80   # 0 .. -80 dBFS
for v in (-10, -20, -30, -40, -50, -60, -70):
    dr.line([(40, Y(v)), (W - 20, Y(v))], fill=(50, 50, 60)); dr.text((4, Y(v) - 6), str(v), fill=(150, 150, 150))
for s in range(0, int(T) + 1, 5):
    dr.text((X(s), H - 16), f'{s}s', fill=(170, 170, 170))
dr.rectangle([X(tl['frames'] / tl['fps']), 20, X(film_frames / tl['fps']), H - 20], outline=(90, 90, 160))
dr.text((X(tl['frames'] / tl['fps']) + 2, 22), 'end card', fill=(140, 140, 220))
step = max(1, len(e) // (W * 2))
dr.line([(X(i / sr), Y(e[i])) for i in range(0, len(e), step)], fill=(255, 150, 70), width=1)
steps = [] if tl.get('move') == 'glide' else tl['steps']
for st in steps:
    dr.line([(X(st['t']), H - 26), (X(st['t']), H - 20)], fill=(120, 220, 120))
im.save('tools/out/bed_level.png')
print('saved tools/out/bed_level.png')

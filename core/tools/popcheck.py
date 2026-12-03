"""Pop test: a flash, a dropped layer or a jump shows as one frame whose change towers over its neighbours'.

For every frame: the mean absolute change from the frame before (320x180, all three channels). A pop is a frame
whose change is more than 2.5 times that of both neighbours (and above a floor of 0.4 levels). Near-black frames
(mean below 6 levels) are listed too. Use it on any master, and above all across anything that switches what is
drawn: a portal opening, the step through it, a cut.
usage: python -I tools/popcheck.py <video> [--from s] [--to s]
Exit code 1 on any pop or dark frame.
"""
import subprocess, sys
import numpy as np

if len(sys.argv) < 2:
    sys.exit(__doc__)
f = sys.argv[1]


def opt(n, d):
    return float(sys.argv[sys.argv.index(n) + 1]) if n in sys.argv else d


t0, t1 = opt('--from', 0), opt('--to', 1e9)
rate = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate',
                       '-of', 'default=nw=1:nk=1', f], capture_output=True, text=True).stdout.strip()
num, _, den = rate.partition('/')
fps = float(num) / float(den or 1) if num else 30.0
W, H = 320, 180
proc = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', f, '-vf', f'scale={W}:{H}', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                        stdout=subprocess.PIPE)
d, mean, prev = [], [], None
while True:
    raw = proc.stdout.read(W * H * 3)
    if len(raw) < W * H * 3:
        break
    a = np.frombuffer(raw, np.uint8).astype(np.float32)
    mean.append(float(a.mean()))
    if prev is not None:
        d.append(float(np.abs(a - prev).mean()))
    prev = a
proc.wait()
d, mean = np.array(d), np.array(mean)
if len(d) < 3:
    sys.exit(f'{f}: fewer than 4 frames read')
pops = [(i + 1, d[i], max(d[i - 1], d[i + 1])) for i in range(1, len(d) - 1)
        if d[i] > 2.5 * max(d[i - 1], d[i + 1], 0.4) and t0 <= (i + 1) / fps <= t1]
dark = [int(i) for i in np.nonzero(mean < 6)[0] if t0 <= i / fps <= t1]
print(f'{f}: {len(mean)} frames at {fps:g} fps; frame-to-frame change median {np.median(d):.2f}, '
      f'max {d.max():.2f} at {(d.argmax() + 1) / fps:.2f} s')
for i, v, nb in pops:
    print(f'  POP at frame {i} ({i / fps:.2f} s): change {v:.2f} vs neighbours {nb:.2f}')
print(f'pops: {len(pops)}; near-black frames: {dark[:10]}{" ..." if len(dark) > 10 else ""}')
print('FAIL' if pops or dark else 'PASS')
sys.exit(1 if pops or dark else 0)

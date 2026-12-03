"""Estimate the global sub-pixel image shift between consecutive frames (phase correlation).
usage: python -I tools/shift.py <video> <first_frame> <count>"""
import sys, subprocess
import numpy as np

src, n0, cnt = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
sz = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                     '-of', 'csv=p=0:s=x', src], capture_output=True, text=True, check=True).stdout.strip()
W, H = map(int, sz.splitlines()[0].split('x'))
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', src, '-vf', f"select='between(n\\,{n0}\\,{n0 + cnt - 1})'",
                      '-fps_mode', 'vfr', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout
f = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float64)
win = np.outer(np.hanning(H), np.hanning(W))
def shift(a, b):
    A = np.fft.fft2((a - a.mean()) * win); B = np.fft.fft2((b - b.mean()) * win)
    R = A * np.conj(B); R /= np.abs(R) + 1e-9
    r = np.real(np.fft.ifft2(R)); i, j = np.unravel_index(np.argmax(r), r.shape)
    def sub(c, m, p):  # parabolic refinement
        d = (m - p) / (2 * (m - 2 * c + p)) if (m - 2 * c + p) != 0 else 0
        return d
    di = sub(r[i, j], r[i - 1, j], r[(i + 1) % H, j]); dj = sub(r[i, j], r[i, j - 1], r[i, (j + 1) % W])
    y = (i + di) if i < H // 2 else (i + di - H); x = (j + dj) if j < W // 2 else (j + dj - W)
    return x, y
for k in range(len(f) - 1):
    x, y = shift(f[k + 1], f[k])
    print(f'{n0 + k}->{n0 + k + 1}: dx {x:+.2f} px  dy {y:+.2f} px  mean|diff| {np.abs(f[k + 1] - f[k]).mean():.2f}')

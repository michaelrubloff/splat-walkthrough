"""Per-frame exposure statistics of a rendered video: mean luma, % clipped pixels (any channel >= 250)
and % clipped warm pixels (R > B + 40: blown warm highlights rather than white lamps).
Compares two videos at matched times when given an offset (t_b = t_a + offset).
usage: python -I tools/clipcheck.py <a.mp4> [<b.mp4> offset_s] [step_s=1.0]"""
import sys, subprocess
import numpy as np

def frames(path):
    sz = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                         '-of', 'csv=p=0:s=x', path], capture_output=True, text=True, check=True).stdout.strip()
    vw, vh = map(int, sz.splitlines()[0].split('x'))
    w, h = (round(270 * vw / vh), 270) if vw >= vh else (270, round(270 * vh / vw))
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', path, '-vf', f'scale={w}:{h}', '-f', 'rawvideo',
                          '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def stats(f):
    f = f.astype(np.int16)
    y = 0.2126 * f[..., 0] + 0.7152 * f[..., 1] + 0.0722 * f[..., 2]
    clip = (f.max(-1) >= 250)
    warm = clip & (f[..., 0] > f[..., 2] + 40)
    return y.mean(), 100 * clip.mean(), 100 * warm.mean()


a = frames(sys.argv[1])
b, off = (frames(sys.argv[2]), float(sys.argv[3])) if len(sys.argv) > 3 else (None, 0.0)
step = float(sys.argv[4]) if len(sys.argv) > 4 else (float(sys.argv[2]) if len(sys.argv) == 3 else 1.0)
fps = 30
sa = np.array([stats(f) for f in a])
print(f'A: mean luma {sa[:,0].mean():.1f}; frames with >0.5% warm-clipped: {(sa[:,2] > 0.5).sum()} of {len(sa)}; '
      f'max warm clip {sa[:,2].max():.2f}% at {sa[:,2].argmax()/fps:.1f}s')
if b is not None:
    sb = np.array([stats(f) for f in b])
    print(f'B: mean luma {sb[:,0].mean():.1f}; frames with >0.5% warm-clipped: {(sb[:,2] > 0.5).sum()} of {len(sb)}; '
          f'max warm clip {sb[:,2].max():.2f}% at {sb[:,2].argmax()/fps:.1f}s')
print('   t(A)   luma A  clip%A  warm%A' + ('   | luma B  clip%B  warm%B' if b is not None else ''))
for k in range(0, len(sa), int(step * fps)):
    line = f'{k/fps:6.1f}  {sa[k,0]:6.1f}  {sa[k,1]:6.2f}  {sa[k,2]:6.2f}'
    if b is not None:
        j = int(round(k + off * fps))
        if 0 <= j < len(sb):
            line += f'   | {sb[j,0]:6.1f}  {sb[j,1]:6.2f}  {sb[j,2]:6.2f}'
    print(line)

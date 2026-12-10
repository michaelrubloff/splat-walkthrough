"""Count duplicated (stale) frames: frame-to-frame change ~0 while the camera moves."""
import subprocess, sys, numpy as np
sz = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                     '-of', 'csv=p=0:s=x', sys.argv[1]], capture_output=True, text=True, check=True).stdout.strip()
vw, vh = map(int, sz.splitlines()[0].split('x'))
W, H = (round(135 * vw / vh), 135) if vw >= vh else (135, round(135 * vh / vw))
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', sys.argv[1], '-vf', f'scale={W}:{H}', '-f', 'rawvideo',
                      '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout
f = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
d = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
dup = np.where(d < 0.3)[0] + 1
print(f'frames {len(f)}; duplicated frames: {len(dup)}')
if len(dup): print('first:', dup[:40].tolist())

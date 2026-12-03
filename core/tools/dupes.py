"""Count duplicated (stale) frames: frame-to-frame change ~0 while the camera moves."""
import subprocess, sys, numpy as np
W, H = 240, 135
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', sys.argv[1], '-vf', f'scale={W}:{H}', '-f', 'rawvideo',
                      '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout
f = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
d = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
dup = np.where(d < 0.3)[0] + 1
print(f'frames {len(f)}; duplicated frames: {len(dup)}')
if len(dup): print('first:', dup[:40].tolist())

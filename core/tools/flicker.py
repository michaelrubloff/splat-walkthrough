"""Find single-frame spikes in frame-to-frame change (sort pops / flicker)."""
import subprocess, sys, numpy as np
W, H = 240, 135
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', sys.argv[1], '-vf', f'scale={W}:{H}', '-f', 'rawvideo',
                      '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout
f = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
d = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
# a pop = change much larger than both neighbours' change
spk = [(i + 1, d[i]) for i in range(1, len(d) - 1) if d[i] > 2.2 * max(d[i - 1], d[i + 1]) and d[i] > 1.0]
print(f'frames {len(f)}, mean change {d.mean():.2f}, max {d.max():.2f} at frame {d.argmax()+1}')
print('spikes:', spk if spk else 'none')

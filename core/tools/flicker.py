"""Find single-frame spikes in frame-to-frame change (sort pops / flicker)."""
import subprocess, sys, numpy as np
sz = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                     '-of', 'csv=p=0:s=x', sys.argv[1]], capture_output=True, text=True, check=True).stdout.strip()
vw, vh = map(int, sz.splitlines()[0].split('x'))
W, H = (round(135 * vw / vh), 135) if vw >= vh else (135, round(135 * vh / vw))
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', sys.argv[1], '-vf', f'scale={W}:{H}', '-f', 'rawvideo',
                      '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout
f = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
d = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
# a pop = change much larger than both neighbors' change
spk = [(i + 1, d[i]) for i in range(1, len(d) - 1) if d[i] > 2.2 * max(d[i - 1], d[i + 1]) and d[i] > 1.0]
print(f'frames {len(f)}, mean change {d.mean():.2f}, max {d.max():.2f} at frame {d.argmax()+1}')
print('spikes:', spk if spk else 'none')

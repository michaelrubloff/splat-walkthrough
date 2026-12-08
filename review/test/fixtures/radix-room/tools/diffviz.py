import subprocess, sys, numpy as np
from PIL import Image
src, n, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
sz = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                     '-of', 'csv=p=0:s=x', src], capture_output=True, text=True, check=True).stdout.strip()
vw, vh = map(int, sz.splitlines()[0].split('x'))
W, H = (round(540 * vw / vh), 540) if vw >= vh else (540, round(540 * vh / vw))
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', src, '-vf',
                      f"select='between(n\\,{n-2}\\,{n+1})',scale={W}:{H}", '-fps_mode', 'vfr',
                      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
f = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32)
d = [np.abs(f[i + 1] - f[i]).mean(-1) for i in range(3)]
print('mean diffs (n-2>n-1, n-1>n, n>n+1):', [round(float(x.mean()), 2) for x in d])
row = np.concatenate([np.clip(x * 4, 0, 255) for x in d], axis=1).astype(np.uint8)
Image.fromarray(row).resize((W * 3 // 2, H // 2)).save(out)

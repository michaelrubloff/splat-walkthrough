"""Contact sheet of a video: one tile every `step` seconds, labeled with the time.
usage: python -I tools/vsheet.py <video> <out.png> [step=1.0] [t0=0] [t1=end] [cols=6] [tw=320]"""
import sys, subprocess, json
import numpy as np
from PIL import Image, ImageDraw

src, out = sys.argv[1], sys.argv[2]
step = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
t0 = float(sys.argv[4]) if len(sys.argv) > 4 else 0.0
t1 = float(sys.argv[5]) if len(sys.argv) > 5 else 1e9
cols = int(sys.argv[6]) if len(sys.argv) > 6 else 6
tw = int(sys.argv[7]) if len(sys.argv) > 7 else 320
probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                   'stream=width,height,r_frame_rate,nb_frames', '-of', 'json', src],
                                  capture_output=True, check=True).stdout)['streams'][0]
vw, vh = int(probe['width']), int(probe['height'])
th = max(2, round(tw * vh / vw))
num, den = map(int, probe['r_frame_rate'].split('/')); fps = num / den
nb = int(probe.get('nb_frames', 0)) or 10 ** 6
idx = [int(round(t * fps)) for t in np.arange(t0, min(t1, nb / fps), step)]
sel = '+'.join(f'eq(n\\,{i})' for i in idx)
raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', src, '-vf', f"select='{sel}',scale={tw}:{th}",
                      '-fps_mode', 'vfr', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                     capture_output=True, check=True).stdout
fr = np.frombuffer(raw, np.uint8).reshape(-1, th, tw, 3)
rows = (len(fr) + cols - 1) // cols
sheet = Image.new('RGB', (cols * tw, rows * th))
for k, f in enumerate(fr):
    im = Image.fromarray(f); d = ImageDraw.Draw(im)
    lab = f'{idx[k] / fps:.1f}s'
    d.rectangle([0, 0, 6 * len(lab) + 6, 13], fill=(0, 0, 0)); d.text((3, 1), lab, fill=(255, 255, 0))
    sheet.paste(im, ((k % cols) * tw, (k // cols) * th))
sheet.save(out)
print('saved', out, len(fr), 'tiles')

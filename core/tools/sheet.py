"""Tile Survey frames into labelled contact sheets.
usage: python -I tools/sheet.py <frames_dir> <out_prefix> [cols=4] [per_sheet=16]"""
import sys, json, glob, os
from PIL import Image, ImageDraw

src, prefix = sys.argv[1], sys.argv[2]
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 4
per = int(sys.argv[4]) if len(sys.argv) > 4 else 16
views = json.load(open('tools/out/survey_views.json'))
files = sorted(glob.glob(os.path.join(src, '*.png')) + glob.glob(os.path.join(src, '*.jpeg')))
tw, th = 480, 270
for s in range(0, len(files), per):
    chunk = files[s:s + per]
    rows = (len(chunk) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * tw, rows * th))
    for k, f in enumerate(chunk):
        im = Image.open(f).convert('RGB').resize((tw, th))
        v = views[s + k]
        d = ImageDraw.Draw(im)
        lab = f"#{s+k} ({v['x']:.1f},{v['z']:.1f}) yaw {v['yaw']:.0f} p {v['pitch']:.0f} f {v['hfov']:.0f}"
        d.rectangle([0, 0, 8 + 6 * len(lab), 14], fill=(0, 0, 0))
        d.text((4, 2), lab, fill=(255, 255, 0))
        sheet.paste(im, ((k % cols) * tw, (k // cols) * th))
    out = f'{prefix}_{s // per}.png'
    sheet.save(out)
    print('saved', out)

"""Scouting summary sheet: the room plan with route on the left, captioned subject stills on the right,
and notes underneath.
usage: python -I tools/summary.py <out.jpg> <plan.png> <notes.txt> img1|caption1 img2|caption2 ..."""
import os, sys, textwrap
from PIL import Image, ImageDraw, ImageFont

out, plan_p, notes_p = sys.argv[1:4]
items = [a.split('|', 1) for a in sys.argv[4:]]
# a regular and a bold system font, by system (Windows, macOS, Linux); Pillow's built-in font if none is there
FONTS = [('C:/Windows/Fonts/segoeui.ttf', 'C:/Windows/Fonts/segoeuib.ttf'),
         ('/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'),
         ('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')]
font = fontb = fonts = ImageFont.load_default()
for regular, bold in FONTS:
    try:
        font, fontb, fonts = ImageFont.truetype(regular, 20), ImageFont.truetype(bold, 26), ImageFont.truetype(regular, 17)
        break
    except OSError:
        pass

plan = Image.open(plan_p).convert('RGB')
PH = 1080
plan = plan.resize((int(plan.width * PH / plan.height), PH), Image.LANCZOS)
# Fit the still grid to the stills' own aspect ratio instead of forcing 16:9.
first_im = Image.open(items[0][0]) if items else None
if first_im and first_im.height > first_im.width:
    TH = int(os.environ.get('TILE_H', 480))
    TW = int(os.environ.get('TILE_W', round(TH * first_im.width / first_im.height)))
    cols = 4
elif first_im:
    TW = int(os.environ.get('TILE_W', 480))
    TH = round(TW * first_im.height / first_im.width)
    cols = 3
else:
    TW, TH, cols = int(os.environ.get('TILE_W', 480)), 270, 3
rows = (len(items) + cols - 1) // cols
grid_w, grid_h = cols * TW, rows * (TH + 30)
notes = open(notes_p, encoding='utf-8').read().strip().split('\n')
wrapped = []
for line in notes:
    wrapped += textwrap.wrap(line, 150) or ['']
W = plan.width + grid_w + 30
H = max(PH, grid_h) + 60 + 26 * len(wrapped) + 30
sheet = Image.new('RGB', (W, H), (18, 18, 22))
d = ImageDraw.Draw(sheet)
d.text((12, 8), os.environ.get('SHEET_TITLE', 'Scouting summary and proposed route'), font=fontb, fill=(240, 220, 150))
sheet.paste(plan, (10, 50))
for k, (p, cap) in enumerate(items):
    raw = Image.open(p).convert('RGB')
    scale = min(TW / raw.width, TH / raw.height)
    im = raw.resize((max(1, round(raw.width * scale)), max(1, round(raw.height * scale))), Image.LANCZOS)
    x = plan.width + 20 + (k % cols) * TW
    y = 50 + (k // cols) * (TH + 30)
    sheet.paste(im, (x + (TW - im.width) // 2, y + (TH - im.height) // 2))
    d.text((x + 4, y + TH + 4), cap, font=fonts, fill=(230, 230, 230))
y = 50 + max(PH, grid_h) + 14
for line in wrapped:
    d.text((14, y), line, font=font, fill=(220, 220, 220)); y += 26
sheet.save(out, quality=90)
print('saved', out, sheet.size)

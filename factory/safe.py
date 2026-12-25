"""Draw a preset's covered bands and cover crops on a copy of a still. The still itself is never written."""
import os
from pathlib import Path

import presets
from store import FactoryError


def draw(preset_id, still, out):
    from PIL import Image, ImageDraw
    preset = presets.get(preset_id)
    still, out = Path(still).resolve(), Path(out).resolve()
    if out.suffix.lower() != ".png":
        raise FactoryError(f"{out}: give a .png output")
    if os.path.lexists(out):
        raise FactoryError(f"{out} exists already. Choose a new name")
    try:
        with Image.open(still) as opened:
            image = opened.convert("RGB")
    except OSError as exc:
        raise FactoryError(f"{still}: not a picture that can be read") from exc
    width, height = presets.size(preset)
    if abs(image.width * height - image.height * width) > max(width, height):
        raise FactoryError(f"{still} is {image.width}x{image.height}; {preset_id} is {preset['shape']}")
    image = image.resize((width, height))
    rect = presets.safe_rect(preset)
    shade = Image.new("RGB", image.size, (200, 30, 30))
    covered = Image.new("L", image.size, 110)
    ImageDraw.Draw(covered).rectangle(
        (rect["left"], rect["top"], width - rect["right"] - 1, height - rect["bottom"] - 1), fill=0)
    image.paste(shade, (0, 0), covered)
    pen = ImageDraw.Draw(image)
    for crop, color in zip(preset["coverCrops"], ((255, 220, 0), (0, 220, 255))):
        left, top, right, bottom = presets.crop_box(crop["aspect"], width, height)
        pen.rectangle((left, top, right - 1, bottom - 1), outline=color, width=4)
    out.parent.mkdir(parents=True, exist_ok=True)
    image.save(out)
    return out

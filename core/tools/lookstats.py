"""Measure the light and color of a picture: brightness, contrast, color per tone range, palette, haze, lights, sky.

    python -I tools/lookstats.py <picture> [--json]

Reads JPEG, PNG, WebP and TIFF. Nothing leaves this machine, and no text stored in the picture is read or printed.
Numbers run from 0 to 1 on the picture's own (sRGB-encoded) scale. The readings of sky, haze and lights are guesses:
each says whether it is sure, and why not. tools/reflook.py uses this to fit a look to a reference picture.
"""
import argparse
import io
import json
import sys
import warnings
from dataclasses import dataclass, field

import numpy as np
from PIL import Image, ImageCms, ImageOps
from scipy import ndimage

LUMA = np.array([0.299, 0.587, 0.114])  # src/fxMath.ts FX_LUMA
MAX_PIXELS = 60_000_000
MIN_SIDE = 64
LONG_SIDE = 960
SAMPLES = 40_000
RANGES = ("shadows", "mids", "highlights")
QUANTILES = (0.01, 0.05, 0.10, 0.25, 0.50, 0.75, 0.90, 0.95, 0.99)
DIM = 0.35  # below this median a picture is dark enough for its bright areas to be lamps
SMALL, LARGE = 0.004, 0.05  # share of the picture: up to a lamp, up to a lit window or sign
DARK = 0.15  # below this median, walls are as smooth as a sky and haze cannot be told from shadow


class PictureError(ValueError):
    """Why a picture cannot be used. The text never holds anything from the file."""


@dataclass
class Picture:
    rgb: np.ndarray  # height x width x 3, 0 to 1, sRGB
    mask: np.ndarray  # the pixels that count: transparent ones do not
    notes: list = field(default_factory=list)

    @property
    def pixels(self):
        return self.rgb[self.mask]


def luma(rgb):
    return rgb @ LUMA


def _is_heic(head):
    return head[4:8] == b"ftyp" and head[8:12] in (b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1")


def _to_srgb(image, profile, notes):
    """8-bit RGB in sRGB. A profile that cannot be read or does not fit the picture is ignored, with a note."""
    if profile:
        try:
            source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            return ImageCms.profileToProfile(image, source, ImageCms.createProfile("sRGB"), outputMode="RGB")
        except (ImageCms.PyCMSError, OSError, ValueError, TypeError):
            notes.append("The picture's color profile could not be used. Its colors were read as sRGB.")
    return image.convert("RGB")


def _decode(image, notes):
    """(height x width x 3 float array, alpha or None), upright, at most LONG_SIDE long."""
    profile = image.info.get("icc_profile")
    try:
        image = ImageOps.exif_transpose(image)
    except Exception:  # a broken EXIF block: Pillow raises whatever its parser hit
        notes.append("The picture's rotation mark could not be read.")
    scale = min(1, LONG_SIDE / max(image.size))
    size = tuple(max(1, round(n * scale)) for n in image.size)

    def shrink(im):
        return im if im.size == size else im.resize(size, Image.Resampling.BOX)

    if image.mode == "F":
        raise PictureError("it holds floating-point values. Save it as JPEG or PNG first.")
    if image.mode.startswith("I"):  # 16-bit gray
        gray = np.asarray(image).astype(np.float32) / 65535
        gray = np.asarray(shrink(Image.fromarray(gray)), dtype=np.float64)
        return np.repeat(np.clip(gray, 0, 1)[:, :, None], 3, axis=2), None
    alpha = None
    if "A" in image.getbands() or "transparency" in image.info:
        image = image.convert("RGBA")
        alpha = np.asarray(shrink(image.getchannel("A"))) / 255
        image = image.convert("RGB")
    elif image.mode in ("P", "1"):
        image = image.convert("RGB")
    rgb = shrink(_to_srgb(image, profile, notes))
    return np.asarray(rgb).astype(np.float64) / 255, alpha


def load_picture(path):
    """Read a picture by its content, not its name. Raises PictureError."""
    notes = []
    try:
        with open(path, "rb") as f:
            if _is_heic(f.read(12)):
                raise PictureError("it is a HEIC picture. Save it as JPEG or PNG first.")
            f.seek(0)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")  # Pillow's own size warning: the limit below is lower
                try:
                    image = Image.open(f, formats=("JPEG", "PNG", "WEBP", "TIFF"))
                except Image.DecompressionBombError:
                    raise PictureError(f"it has more than {MAX_PIXELS // 10**6} megapixels.") from None
                except Exception:  # not an image, or a header no plugin can read
                    raise PictureError("it is not a JPEG, PNG, WebP or TIFF picture.") from None
                if image.width * image.height > MAX_PIXELS:
                    raise PictureError(f"it has more than {MAX_PIXELS // 10**6} megapixels.")
                if min(image.size) < MIN_SIDE:
                    raise PictureError(f"it is smaller than {MIN_SIDE} pixels on a side.")
                try:
                    image.load()
                    rgb, alpha = _decode(image, notes)
                except PictureError:
                    raise
                except Exception:  # damaged data: the decoders raise many kinds
                    raise PictureError("it is damaged or cut short.") from None
    except OSError as error:
        raise PictureError("there is no such file." if isinstance(error, FileNotFoundError) else "it cannot be opened.") from None
    mask = np.ones(rgb.shape[:2], bool) if alpha is None else alpha > 0.99
    if mask.sum() < 1000:
        raise PictureError("almost all of it is transparent.")
    return Picture(rgb, mask, notes)


def sample(pixels, count=SAMPLES):
    """Exactly `count` pixels, evenly spaced, so every picture weighs the same and every run agrees."""
    return pixels[np.linspace(0, len(pixels) - 1, count).round().astype(int)]


def _round(value, digits=4):
    return (np.round(np.asarray(value, dtype=float), digits) + 0.0).tolist()


def _palette(pixels, count=6, rounds=20):
    """k-means from fixed starting points: each new one is the color farthest from those before it."""
    centers = [pixels.mean(axis=0)]
    centers[0] = pixels[((pixels - centers[0]) ** 2).sum(axis=1).argmin()]
    while len(centers) < count:
        gap = np.min([((pixels - c) ** 2).sum(axis=1) for c in centers], axis=0)
        if gap.max() < 0.03 ** 2:
            break
        centers.append(pixels[gap.argmax()])
    centers = np.array(centers)
    for _ in range(rounds):
        nearest = ((pixels[:, None] - centers[None]) ** 2).sum(axis=2).argmin(axis=1)
        moved = np.array([pixels[nearest == k].mean(axis=0) if (nearest == k).any() else c for k, c in enumerate(centers)])
        if np.allclose(moved, centers, atol=1e-6):
            break
        centers = moved
    share = np.bincount(nearest, minlength=len(centers)) / len(pixels)
    order = sorted((k for k in range(len(centers)) if share[k]), key=lambda k: (-share[k], centers[k].tolist()))
    return [{"color": _round(centers[k], 3), "share": _round(share[k], 3)} for k in order]


def pixel_stats(pixels):
    """What can be said about a set of pixels without knowing where they lie."""
    y = luma(pixels)
    chroma = pixels - y[:, None]
    band = np.minimum((y * 3).astype(int), 2)
    ranges = {}
    for k, name in enumerate(RANGES):
        inside = band == k
        share = float(inside.mean())
        ranges[name] = {"share": _round(share), "color": _round(pixels[inside].mean(axis=0)) if share else None,
                        "tint": _round(chroma[inside].mean(axis=0)) if share else None}
    return {
        "brightness": dict(zip((f"{q:.0%}" for q in QUANTILES), _round(np.quantile(y, QUANTILES)))),
        "contrast": _round(y.std()),
        "saturation": _round((pixels.max(axis=1) - pixels.min(axis=1)).mean()),
        "average": _round(pixels.mean(axis=0)),
        "curve": _round(np.quantile(y, np.linspace(0, 1, 17))),
        "ranges": ranges,
    }


def distance(a, b):
    """The mean difference of nine statistics, in steps of 255: brightness at five points, contrast, average color."""
    def nine(s):
        return np.array([*(s["brightness"][q] for q in ("5%", "25%", "50%", "75%", "95%")), s["contrast"], *s["average"]])
    return float(np.abs(nine(a) - nine(b)).mean() * 255)


def _guess(value, sure, why):
    return {**value, "sure": bool(sure), "why": why}


def _haze(picture, median):
    # The darkest channel near each pixel. Clear air has something dark nearby almost everywhere.
    low = np.where(picture.mask, picture.rgb.min(axis=2), 1)
    near = ndimage.minimum_filter(low, max(3, max(low.shape) // 64))
    sure = median >= DARK
    return _guess({"amount": _round(np.median(near[picture.mask]))}, sure,
                  "Compare it only with another view of the same place: a pale scene raises it too." if sure
                  else "The picture is too dark to tell haze from shadow.")


def _hard_edge(labels, k, box, y, mask):
    """True if area `k` is much brighter than what lies just outside it. A sky or a glow fades instead."""
    reach = 10
    box = tuple(slice(max(0, s.start - reach), s.stop + reach) for s in box)
    inside = labels[box] == k
    ring = ndimage.binary_dilation(inside, iterations=reach) & ~ndimage.binary_dilation(inside, iterations=3) & mask[box]
    return bool(ring.any()) and y[box][inside].mean() - y[box][ring].mean() > 0.25


def _spots(picture, y, median):
    """(mask of the lights, how many are small, how many larger, how many bright areas are left that may be anything)."""
    labels, n = ndimage.label((y > max(0.6, median + 0.35)) & picture.mask)
    if not n:
        return labels > 0, 0, 0, 0
    index = np.arange(1, n + 1)
    around = ndimage.uniform_filter(y, max(5, max(y.shape) // 12), mode="nearest")
    area = ndimage.sum_labels(np.ones_like(y), labels, index)
    step = ndimage.mean(y - around, labels, index)
    small = (area <= SMALL * y.size) & (area >= 4) & (step > 0.25)
    larger, unclear = np.zeros(n, bool), 0
    if median < DIM:
        boxes = ndimage.find_objects(labels)
        for k in np.nonzero(area > SMALL * y.size)[0]:
            # What touches the top edge may be sky, and what is larger still may be a pale wall.
            larger[k] = area[k] <= LARGE * y.size and boxes[k][0].start > 0 and _hard_edge(labels, k + 1, boxes[k], y, picture.mask)
            unclear += not larger[k]
    kept = np.concatenate([[False], small | larger])
    return kept[labels], int(small.sum()), int(larger.sum()), int(unclear)


def _lights(picture, y, median):
    spots, small, large, unclear = _spots(picture, y, median)
    count, dark = small + large, median < DIM
    sure = dark and not large and not unclear
    return _guess({"count": count, "large": large, "unclear": unclear, "leftOut": dark and count > 0, "share": _round(spots.sum() / picture.mask.sum()),
                   "color": _round(picture.rgb[spots].mean(axis=0)) if count else None}, sure,
                  "Counted as small bright spots in a dark picture." if sure
                  else "Some bright areas are larger than a lamp: lit windows, signs, a pale wall or sky." if dark
                  else "In a picture this bright, small bright spots are often not lamps.")


def surfaces(picture):
    """The pixels to match a place to. In a dark picture lamps and lit windows are left out: a grade lights nothing, and matching
    them would turn the place's sky and white walls as bright as lamps."""
    y = luma(picture.rgb)
    median = float(np.median(y[picture.mask]))
    if median >= DIM:
        return picture.pixels
    spots = _spots(picture, y, median)[0]
    if not spots.any():
        return picture.pixels
    kept = picture.mask & ~ndimage.binary_dilation(spots, iterations=3)
    return picture.rgb[kept] if kept.sum() >= 1000 else picture.pixels


def _sky(picture, y, median):
    # A smooth area joined to the top edge.
    r = 2
    mean = ndimage.uniform_filter(y, 2 * r + 1, mode="nearest")
    spread = np.sqrt(np.maximum(0, ndimage.uniform_filter(y * y, 2 * r + 1, mode="nearest") - mean * mean))
    labels, _ = ndimage.label((spread < 0.012) & picture.mask)
    top = np.unique(labels[0])
    sizes = np.bincount(labels.ravel())
    top = [k for k in top if k and sizes[k] > 0.005 * y.size]
    area = np.isin(labels, top)
    if top:  # give back the rim that the window took
        area = ndimage.binary_dilation(area, iterations=r) & picture.mask
    share = area.sum() / picture.mask.sum()
    colors = {"top": None, "low": None}
    if share >= 0.01:
        rows = np.nonzero(area)[0]
        cut = np.quantile(rows, [1 / 3, 2 / 3])
        found = picture.rgb[area]
        colors = {"top": _round(found[rows <= cut[0]].mean(axis=0)), "low": _round(found[rows >= cut[1]].mean(axis=0))}
    sure = median >= DARK
    return _guess({"share": _round(share), **colors}, sure,
                  "Counted as the smooth area that touches the top edge. A plain ceiling counts too." if sure
                  else "Not sure: in a picture this dark, walls are as smooth as a sky.")


def measure(picture):
    """Everything this tool can say about one picture, as plain JSON."""
    y = luma(picture.rgb)
    median = float(np.median(y[picture.mask]))
    half = picture.mask.copy()
    half[: len(half) // 2] = False
    ground = picture.rgb[half] if half.any() else picture.pixels
    pale = (luma(ground) > 0.65) & (ground.max(axis=1) - ground.min(axis=1) < 0.12)
    return {
        **pixel_stats(picture.pixels),
        "palette": _palette(sample(picture.pixels, min(SAMPLES, picture.mask.sum()))),
        "haze": _haze(picture, median),
        "lights": _lights(picture, y, median),
        "sky": _sky(picture, y, median),
        "paleGround": _round(pale.mean()),
        "notes": list(picture.notes),
    }


def hex_color(color):
    return "#" + "".join(f"{round(max(0, min(1, v)) * 255):02x}" for v in color)


def describe(stats):
    lines = ["brightness  " + "  ".join(f"{q} {v:.2f}" for q, v in stats["brightness"].items()),
             f"contrast    {stats['contrast']:.3f}   saturation {stats['saturation']:.3f}"]
    for name in RANGES:
        r = stats["ranges"][name]
        lines.append(f"{name:<11} {r['share']:.0%}" + (f"  {hex_color(r['color'])}" if r["color"] else ""))
    lines.append("palette     " + "  ".join(f"{hex_color(p['color'])} {p['share']:.0%}" for p in stats["palette"]))
    for name, value in (("haze", f"{stats['haze']['amount']:.2f}"), ("sky", f"{stats['sky']['share']:.0%}"),
                        ("lights", f"{stats['lights']['count']} spots, {stats['lights']['share']:.1%}")):
        guess = stats[name]
        lines.append(f"{name:<11} {value}  ({'sure enough' if guess['sure'] else 'not sure'}: {guess['why']})")
    return "\n".join(lines + stats["notes"])


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("picture")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    try:
        stats = measure(load_picture(args.picture))
    except PictureError as error:
        sys.exit(f"lookstats.py: This picture cannot be used: {error}")
    print(json.dumps(stats) if args.json else describe(stats))


if __name__ == "__main__":
    main()

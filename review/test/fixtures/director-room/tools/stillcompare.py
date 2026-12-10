"""Compare two decoded stills and optionally write their amplified RGB differences."""
import argparse
import json

import numpy as np
from PIL import Image


def pixels(image):
    rgba = np.asarray(image.convert("RGBA"))
    if image.mode.startswith("I;16"):
        # Map the full grayscale range onto the same scale as an eight-bit RGB image.
        gray = np.asarray(image).astype(np.float64) / 257
        return np.broadcast_to(gray[:, :, None], (*gray.shape, 3)), rgba[:, :, 3]
    return rgba[:, :, :3].astype(np.int16), rgba[:, :, 3]


def compare(first, second, diff):
    with Image.open(first) as a, Image.open(second) as b:
        if a.size != b.size:
            raise ValueError(f"Image sizes differ ({a.width} x {a.height} and {b.width} x {b.height})")
        rgb_a, alpha_a = pixels(a)
        rgb_b, alpha_b = pixels(b)
        width, height = a.size
    delta = np.abs(rgb_a - rgb_b)
    maximum = delta.max(axis=2)
    if diff:
        gray = np.minimum(maximum * 8, 255).astype(np.uint8)
        Image.fromarray(gray).save(diff, format="PNG")
    return dict(width=width, height=height, mean=float(delta.mean()),
                p99=float(np.percentile(maximum, 99)), over8=float((maximum > 8).mean()),
                identical=not maximum.any() and np.array_equal(alpha_a, alpha_b))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("first")
    parser.add_argument("second")
    parser.add_argument("--diff", metavar="OUT.png")
    args = parser.parse_args()
    try:
        result = compare(args.first, args.second, args.diff)
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        parser.exit(2, "stillcompare: " + " ".join(str(exc).splitlines()) + "\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()

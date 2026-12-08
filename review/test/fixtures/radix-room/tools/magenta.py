"""Count see-through pixels in renders made with debug.clear = 0xff00ff (magenta behind the splats).
usage: python -I tools/magenta.py <png> [<png> ...]
A pixel counts as see-through when it is strongly magenta-tinted: R and B both exceed G by more than 40 (0-255).
Prints the share of see-through pixels and their bounding box."""
import sys
import numpy as np
from PIL import Image

for p in sys.argv[1:]:
    a = np.asarray(Image.open(p).convert('RGB')).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    m = (r - g > 40) & (b - g > 40)
    ys, xs = np.nonzero(m)
    box = f"x {xs.min()}-{xs.max()}, y {ys.min()}-{ys.max()}" if len(xs) else "-"
    print(f"{p}: {100 * m.mean():.3f}% see-through ({m.sum()} px)  {box}")

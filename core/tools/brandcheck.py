"""The lower-third label and the subtitles never overlap (design: the label sits above the subtitle band).

At every frame where the label shows (src/brand.json lowerIn..lowerOut, sampled every 0.5 s): the label's rows are
where the branding layer (out/<p>_brand_vN.mov) is opaque; the subtitle's rows are where the burned-in delivery
(out/<p>_vN_subs.mp4) differs from the clean one (out/<p>_vN.mp4). Fails if they share a row, or the gap is under 20 px.
usage: python -I tools/brandcheck.py v1
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
NAME = ROOT.name
v = sys.argv[1] if len(sys.argv) > 1 else "v1"
brand = json.loads((ROOT / "src" / "brand.json").read_text(encoding="utf-8"))
W, H = 1920, 1080


def frame(path, t, pix="rgb24", ch=3):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", pix, "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(H, W, ch).astype(np.int16)


bad = 0
worst = None
for t in np.arange(brand["lowerIn"] + 0.5, brand["lowerOut"] - 0.5, 0.5):
    a = frame(ROOT / "out" / f"{NAME}_brand_{v}.mov", t, "rgba", 4)[..., 3]
    label_rows = np.nonzero((a > 32).sum(1) > 4)[0]
    diff = np.abs(frame(ROOT / "out" / f"{NAME}_{v}_subs.mp4", t) - frame(ROOT / "out" / f"{NAME}_{v}.mp4", t)).max(2)
    sub_rows = np.nonzero((diff > 40).sum(1) > 6)[0]
    sub_rows = sub_rows[sub_rows > H // 2]  # the subtitle band only (codec noise elsewhere is not a subtitle)
    if not len(label_rows) or not len(sub_rows):
        continue
    gap = sub_rows.min() - label_rows.max()
    worst = gap if worst is None else min(worst, gap)
    if gap < 20:
        bad += 1
        print(f"  {t:6.2f} s: label rows {label_rows.min()}-{label_rows.max()}, subtitle rows {sub_rows.min()}-{sub_rows.max()}")
print(f"lower third vs subtitles: smallest gap {worst} px over {brand['lowerIn']}-{brand['lowerOut']} s "
      f"({'no subtitle shown with the label' if worst is None else 'checked'})")
print("FAIL" if bad else "PASS")
sys.exit(1 if bad else 0)

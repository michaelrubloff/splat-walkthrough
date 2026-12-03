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
sys.path.insert(0, str(ROOT / "tools"))
import ff  # noqa: E402

NAME = ROOT.name
v = sys.argv[1] if len(sys.argv) > 1 else "v1"
brand = json.loads((ROOT / "src" / "brand.json").read_text(encoding="utf-8"))
brand_mov = ROOT / "out" / f"{NAME}_brand_{v}.mov"
subs_mp4 = ROOT / "out" / f"{NAME}_{v}_subs.mp4"
clean_mp4 = ROOT / "out" / f"{NAME}_{v}.mp4"
sizes = {p.name: ff.video_size(str(p)) for p in (brand_mov, subs_mp4, clean_mp4)}
if len(set(sizes.values())) != 1:
    sys.exit(f"FAIL: mismatched dimensions across brand/subs/clean: {sizes}")
W, H = sizes[brand_mov.name]


def frame(path, t, pix="rgb24", ch=3):
    raw = subprocess.run([ff.FFMPEG, "-v", "error", "-ss", f"{t:.3f}", "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", pix, "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(H, W, ch).astype(np.int16)


bad = 0
worst = None
min_gap = max(20, round(20 * min(W, H) / 1080))
for t in np.arange(brand["lowerIn"] + 0.5, brand["lowerOut"] - 0.5, 0.5):
    a = frame(brand_mov, t, "rgba", 4)[..., 3]
    label_rows = np.nonzero((a > 32).sum(1) > 4)[0]
    diff = np.abs(frame(subs_mp4, t) - frame(clean_mp4, t)).max(2)
    sub_rows = np.nonzero((diff > 40).sum(1) > 6)[0]
    sub_rows = sub_rows[sub_rows > H // 2]  # the subtitle band only (codec noise elsewhere is not a subtitle)
    if not len(label_rows) or not len(sub_rows):
        continue
    gap = sub_rows.min() - label_rows.max()
    worst = gap if worst is None else min(worst, gap)
    if gap < min_gap:
        bad += 1
        print(f"  {t:6.2f} s: label rows {label_rows.min()}-{label_rows.max()}, subtitle rows {sub_rows.min()}-{sub_rows.max()}")
print(f"lower third vs subtitles ({W}x{H}): smallest gap {worst} px (limit {min_gap} px) over {brand['lowerIn']}-{brand['lowerOut']} s "
      f"({'no subtitle shown with the label' if worst is None else 'checked'})")
print("FAIL" if bad else "PASS")
sys.exit(1 if bad else 0)

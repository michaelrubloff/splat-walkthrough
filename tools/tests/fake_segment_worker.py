"""Test-only two-sign fixture. No model imports or GPU probe."""
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

path = Path(sys.argv[1])
job = json.loads(path.read_bytes())
if job["mode"] == "run":
    folder = path.parent
    depth = np.full((810, 1440), 2., "<f4")
    for i, view in enumerate(job["views"]):
        np.save(folder/f"front-{i:02}.npy", depth, allow_pickle=False)
        Image.new("RGB", (1440, 810), "gray").save(folder/f"view-{i:02}.png")
    masks = []
    runs = []
    for x, name in [(520, "sign"), (920, "person"), (520, "../x"), (520, "a"*500), (520, "sign\n")]:
        masks.append(dict(start=len(runs), count=160, label=name, view=0, score=.9))
        runs.extend([[y*1440+x-80, 160] for y in range(325, 485)])
    np.savez_compressed(folder/"masks.npz", runs=np.array(runs, "<i4"))
    (folder/"masks.json").write_bytes(json.dumps(masks).encode())
else:
    assert job["mode"] == "test"

"""Run the project autofocus meter in its isolated work folder.

A sparse scan can leave most of the nine center-zone rays empty. Keep that
coverage measurement separate from a wider tolerance on the optical axis.
"""
import json
from pathlib import Path
import runpy
import sys

import numpy as np

sys.argv=["tools/afdepth.py", "--doorway"]
runpy.run_path(sys.argv[0], run_name="__main__")
import scene  # afdepth loads the isolated scene and its verified, read-only input

result = Path("src/generated/afdepth.json")
af = json.loads(result.read_bytes())
wide = np.asarray(af["doorway"]["wide"])
zone_missing = wide >= 29.9
samples = wide.copy()
if zone_missing.any():
    # Same center-ray spacing and point support as tools/first_walk.py. This is
    # an approximation. Do not let an empty floor or a distant gap count as sharp.
    from scipy.spatial import cKDTree
    w = scene.world(min_op=.35)
    tree = cKDTree(np.column_stack([w["x"], w["h"], w["z"]]))
    poses = json.loads(Path("tools/out/timeline.json").read_bytes())["perFrame"]
    x, y, z, yaw, pitch = [np.array([p[k] for p in poses]) for k in ("x","y","z","yaw","pitch")]
    eyes = np.column_stack([x, y, z])
    rays = np.column_stack([np.cos(yaw)*np.cos(pitch), np.sin(pitch), np.sin(yaw)*np.cos(pitch)])
    steps = np.arange(.1, 10.01, .05)
    missing = np.flatnonzero(zone_missing)
    for start in range(0,len(missing),240):
        select = missing[start:start+240]
        positions = eyes[select,None] + rays[select,None] * steps[:,None]
        supported = tree.query(positions, distance_upper_bound=.105)[0] <= .105
        found = supported.any(axis=1)
        samples[select[found]] = steps[supported.argmax(axis=1)[found]]
estimate = zone_missing & (samples < 29.9)
# Retain the original meter in the report and change only autofocus samples
# supported by the fallback. The phone still filters the track in dioptres.
af["studioCenter"] = {"samples":samples.round(3).tolist(), "zoneMissing":int(zone_missing.sum()),
                      "estimated":int(estimate.sum()), "raw":af["depth"], "isEstimate":estimate.tolist()}
af["depth"] = np.where(estimate, samples, af["depth"]).round(3).tolist()
result.write_text(json.dumps(af), encoding="utf8")

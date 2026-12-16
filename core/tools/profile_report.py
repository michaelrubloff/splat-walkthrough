"""Summarize opt-in render logs. python -I tools/profile_report.py tools/out/hf_render.log

Reports first sample separately from warm samples. Build/update timings do not measure per-piece GPU draw cost.
"""
import argparse
import json
import math
import statistics
from pathlib import Path


def stats(values):
    values = sorted(values)
    if not values:
        return None
    return {"n": len(values), "median": statistics.median(values),
            "p90": values[max(0, math.ceil(len(values) * .9) - 1)], "max": values[-1]}


def summarize(text):
    frames, gfx, pc = [], {}, None
    for line in text.splitlines():
        for marker in ("profile-frame ", "gfx-profile ", "[pc-render] "):
            if marker not in line:
                continue
            try:
                value = json.loads(line.split(marker, 1)[1])
            except ValueError:
                continue
            if marker == "profile-frame ":
                frames.append(value)
            elif marker == "gfx-profile ":
                gfx[value["stage"], value["piece"]] = value
            elif "drawMsMedian" in value:
                pc = value
    return {"first_frame": frames[0] if frames else None,
            "warm_frames_ms": {field: stats([f[field] for f in frames[1:] if f.get(field) is not None])
                               for field in ("prepareMs", "updateMs", "renderMs", "intervalMs")},
            "graphics_timings": list(gfx.values()), "playcanvas": pc,
            "note": "Intervals include capture/driver scheduling. They are not a measured capture-only cost. First sample is not necessarily a cold engine."}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("log", type=Path)
    a = ap.parse_args()
    try:
        print(json.dumps(summarize(a.log.read_text(encoding="utf-8", errors="replace")), indent=2))
    except (OSError, ValueError, KeyError) as e:
        ap.exit(1, f"profile_report: {e}\n")


if __name__ == "__main__":
    main()

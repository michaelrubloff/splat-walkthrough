"""Plan a fix's video comparison before rendering; prints argv lists and runs nothing.

python -I tools/fixplan.py --before versions/v1/timeline.json --after tools/out/timeline.json
    --ref out/film_master_v1.mp4 --video out/film_master_v2.mp4 --expect 3-5 [--legacy-rng]
Use picture-only masters for --ref and --video. All master checks include --no-audio-ok.
Check mixed share and delivery files separately with audio required.
The expected windows must include every intended change, including non-camera edits.
"""
import argparse
import json
import math
import sys
import uuid
from pathlib import Path


def timeline(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if (type(data.get("frames")) is not int or data["frames"] <= 0 or
            type(data.get("fps")) not in (int, float) or not math.isfinite(data["fps"]) or data["fps"] <= 0 or
            not isinstance(data.get("perFrame"), list) or len(data["perFrame"]) != data["frames"] or
            not isinstance(data.get("steps"), list)):
        raise ValueError(f"{path}: expected fps, positive frames, perFrame of that length and steps")
    return data


def plan(before, after, ref, video, expect, legacy=False):
    if Path(ref).resolve() == Path(video).resolve():
        raise ValueError("--video must be a new version, different from --ref")
    windows = []
    for window in expect.split(","):
        parts = window.split("-")
        if len(parts) != 2:
            raise ValueError("--expect must be start-end seconds, comma-separated")
        a, b = map(float, parts)
        if not (math.isfinite(a) and math.isfinite(b) and 0 <= a < b):
            raise ValueError("expected windows need finite 0 <= start < end")
        windows.append((a, b))
    qa = [sys.executable, "-I", "tools/shotqa.py", video]
    result = {"mode": "full", "commands": [], "required": ["Open shotqa images; run motion, focus and people checks as applicable.",
              "Check mixed share and delivery files separately with audio required (omit --no-audio-ok).",
              "Keep the approved version. Deliver a new share copy; high-res delivery waits for approval."]}
    if before["fps"] != after["fps"]:
        result.update(mode="manual", reason="Frame rates differ; frame-number comparison is invalid.")
    elif legacy and len(before["steps"]) != len(after["steps"]):
        result.update(mode="manual", reason="Legacy shared RNG step count changed: no prefix is guaranteed unchanged.")
    elif before["frames"] == after["frames"]:
        result["commands"] = [qa + ["--", "--ref", ref, "--expect", expect, "--psnr-min", "40", "--no-audio-ok"]]
        return result
    else:
        fps = before["fps"]
        first = next((i for i, (a, b) in enumerate(zip(before["perFrame"], after["perFrame"])) if a != b),
                     min(before["frames"], after["frames"]))
        # A second of margin, and never compare across an explicitly expected non-camera edit.
        count = max(0, min(first, math.floor(min(a for a, _ in windows) * fps)) - math.ceil(fps))
        if count:
            result.update(mode="prefix", prefix_frames=count, reason="Duration changed; compare only before the first camera or expected edit.")
            work = Path("tools/out") / ("fixplan-" + uuid.uuid4().hex)
            starts = [(work / name).as_posix() for name in ("before.mp4", "after.mp4")]
            result["commands"] = [[sys.executable, "-c",
                "import pathlib,sys; pathlib.Path(sys.argv[1]).mkdir(parents=True, exist_ok=False)", work.as_posix()]]
            result["commands"] += [["ffmpeg", "-n", "-i", src, "-frames:v", str(count), "-an", "-c:v", "libx264", "-qp", "0", dst]
                                   for src, dst in zip((ref, video), starts)]
            if count < 4:  # shotqa's popcheck requires four frames. Stage 5 uses vidqa directly for starts.
                result["required"].append(
                    f"Before full-master QA run python -I <skill>/tools/vidqa.py {starts[1]} --ref {starts[0]} "
                    "--psnr-min 40 --no-audio-ok (prefix too short for popcheck).")
            else:
                result["commands"].append([sys.executable, "-I", "tools/shotqa.py", starts[1], "--", "--ref", starts[0],
                                           "--psnr-min", "40", "--no-audio-ok"])
        else:
            result.update(mode="manual", reason="No unchanged prefix with a one-second margin is available.")
    result["commands"].append(qa + ["--", "--no-audio-ok"])
    result["required"].append("Inspect the changed remainder on full-film stills and sheet. Report comparison limits and any duration/audio retiming.")
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--before", type=Path, required=True)
    ap.add_argument("--after", type=Path, required=True)
    ap.add_argument("--ref", required=True)
    ap.add_argument("--video", required=True)
    ap.add_argument("--expect", required=True)
    ap.add_argument("--legacy-rng", action="store_true")
    a = ap.parse_args()
    try:
        print(json.dumps(plan(timeline(a.before), timeline(a.after), a.ref, a.video, a.expect, a.legacy_rng), indent=2))
    except (OSError, ValueError) as e:
        ap.exit(1, f"fixplan: {e}\n")


if __name__ == "__main__":
    main()

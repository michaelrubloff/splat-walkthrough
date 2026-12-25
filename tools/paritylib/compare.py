"""Comparing two pictures byte for byte, and writing what a check found as Markdown and JSON."""
import json
from pathlib import Path

CROP = (480, 270)


def compare(a, b, crop=None):
    """How picture `b` differs from `a`. Different files always count as a difference, even with equal pixels.
    `crop` is where to write base, branch and the difference side by side around the worst spot."""
    a, b = Path(a), Path(b)
    lost = [path.name for path in (a, b) if not path.is_file()]
    if lost:
        return {"status": "failed", "error": "no picture " + ", ".join(lost)}
    if a.read_bytes() == b.read_bytes():
        return {"status": "identical", "max": 0, "mean": 0.0}
    import numpy as np
    from PIL import Image
    with Image.open(a) as first, Image.open(b) as second:
        first, second = (np.asarray(image.convert("RGBA"), dtype=np.int16) for image in (first, second))
    if first.shape != second.shape:
        size = lambda image: f"{image.shape[1]}x{image.shape[0]}"
        return {"status": "different", "note": f"sizes differ: {size(first)} and {size(second)}"}
    delta = np.abs(first - second)
    peak = delta.max(axis=2)
    result = {"status": "different", "max": int(delta.max()), "mean": float(delta[:, :, :3].mean()),
              "share": float((peak > 0).mean())}
    if not result["max"]:
        result["note"] = "equal pixels, different files"
    elif crop:
        write_crop(first, second, peak, crop)
        result["crop"] = str(crop)
    return result


def worst_box(peak, size=CROP):
    """The window of `size` pixels, on a coarse grid, that holds the most difference."""
    import numpy as np
    height, width = peak.shape
    w, h = min(size[0], width), min(size[1], height)
    total = np.pad(peak.astype(np.int64).cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    xs = sorted({*range(0, width - w + 1, 16), width - w})
    ys = sorted({*range(0, height - h + 1, 16), height - h})
    x, y = np.array(xs), np.array(ys)[:, None]
    sums = total[y + h, x + w] - total[y, x + w] - total[y + h, x] + total[y, x]
    row, column = np.unravel_index(sums.argmax(), sums.shape)
    return xs[column], ys[row], w, h


def write_crop(first, second, peak, path):
    import numpy as np
    from PIL import Image
    x, y, w, h = worst_box(peak)
    cut = lambda image: image[y:y + h, x:x + w]
    gain = 255 / max(1, int(cut(peak).max()))
    shown = np.repeat((cut(peak) * gain).astype(np.uint8)[:, :, None], 3, axis=2)
    gap = np.full((h, 8, 3), 255, np.uint8)
    sheet = np.concatenate([cut(first)[:, :, :3].astype(np.uint8), gap, cut(second)[:, :, :3].astype(np.uint8), gap, shown], axis=1)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(sheet).save(path)


def compare_keys(a, b):
    changed = [key for key in a if a[key] != b.get(key)]
    return {"status": "different" if changed else "identical", **({"note": "changed: " + ", ".join(changed)} if changed else {})}


def compare_times(base, branch, slower_percent):
    """Each side is a list of rounds of frame times in ms. The best round's median counts: other work on a shared
    GPU can only make a round slower."""
    from statistics import median
    a, b = (min(median(times) for times in rounds) for rounds in (base, branch))
    change = 100 * (b / a - 1)
    return {"status": "different" if change > slower_percent else "identical", "baseMs": round(a, 3), "branchMs": round(b, 3),
            "changePercent": round(change, 1), "note": f"{a:.2f} ms, then {b:.2f} ms a frame ({change:+.1f}%)"}


def verdict(rows):
    """0 when all is identical, 1 for any difference, 2 when something could not be compared."""
    states = {row["status"] for row in rows}
    return 2 if not rows or "failed" in states else 1 if "different" in states else 0


def cell(row):
    if row["status"] == "failed":
        return "**FAILED**: " + " ".join(row["error"].split())[:160].replace("|", "/")
    if row["check"] == "time":
        return ("**slower**, " if row["status"] == "different" else "") + row["note"]
    if row["status"] == "identical":
        return "identical"
    parts = ["**different**"]
    if row.get("max"):
        parts.append(f"max {row['max']}, mean {row['mean']:.4f}, {100 * row['share']:.2f}% of pixels")
    if row.get("note"):
        parts.append(row["note"])
    if row.get("crop"):
        parts.append(f"[crop]({row['crop']})")
    return "; ".join(parts)


def markdown(run, rows):
    count = lambda state: sum(row["status"] == state for row in rows)
    frames = any(row["check"] != "time" for row in rows)
    result = {0: "all identical" if frames else "not slower", 1: "DIFFERENT", 2: "NOT COMPLETE"}[verdict(rows)]
    lines = ["# Render check", "", f"**{result}**: {count('identical')} identical, {count('different')} different, "
             f"{count('failed')} failed, in {run['seconds'] / 60:.1f} min.", "",
             f"- Base: {run['base']}", f"- Branch: {run['branch']}", f"- GPU at the start: {run['gpu']}", "",
             "| Check | Film | Engine | Backend | Frame | Result |", "|---|---|---|---|---|---|"]
    if run.get("note"):
        lines[-2:-2] = [f"**{run['note']}**", ""]
    for row in rows:
        lines.append(f"| {row['check']} | {row['film']} | {row['engine']} | {row['backend']} | {row.get('frame', '')} | {cell(row)} |")
    return "\n".join(lines) + "\n"


def write_report(folder, run, rows):
    folder = Path(folder)
    with open(folder / "report.md", "w", encoding="utf-8", newline="\n") as stream:
        stream.write(markdown(run, rows))
    with open(folder / "results.json", "w", encoding="utf-8", newline="\n") as stream:
        json.dump({**run, "exitCode": verdict(rows), "results": rows}, stream, indent=2)
        stream.write("\n")

"""Comparing two pictures byte for byte, and writing what a check found as Markdown and JSON."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paritylib import jobs

CROP = (480, 270)
KEYS = ("engineKey", "viewKey", "sceneKey", "fxKey")  # every review window has these
LATER_KEYS = ("compileKey", "walkKey")  # the last two added; every version the window check can open has all six


def compare(a, b, crop=None, black=False):
    """How picture `b` differs from `a`. Different files always count as a difference, even with equal pixels.
    `crop` is where to write base, branch and the difference side by side around the worst spot. Two all-black
    pictures are a failure, unless the film says that this frame is `black`."""
    a, b = Path(a), Path(b)
    lost = [path.name for path in (a, b) if not path.is_file()]
    if lost:
        return {"status": "failed", "error": "no picture " + ", ".join(lost)}
    if hollow := [path.name for path in (a, b) if not path.stat().st_size]:
        return {"status": "failed", "error": "empty picture file " + ", ".join(hollow)}
    import numpy as np
    from PIL import Image
    with Image.open(a) as first, Image.open(b) as second:
        first, second = (np.asarray(image.convert("RGBA"), dtype=np.int16) for image in (first, second))
    empty = not first[:, :, :3].any() and not second[:, :, :3].any()
    if empty and not black:
        return {"status": "failed", "error": "both pictures are all black, so they show nothing of the film"}
    if a.read_bytes() == b.read_bytes():
        return {"status": "identical", "max": 0, "mean": 0.0, **({"note": "all black, as the film says"} if empty else {})}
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
    """How the review window's keys of a film differ. A key that neither side has says nothing: that is a failure, or only
    a note for one that older versions lack."""
    lost = [key for key in dict.fromkeys([*KEYS, *a, *b]) if a.get(key) is None and b.get(key) is None]
    changed = [key for key in a if a[key] != b.get(key)]
    failed, skipped = ([key for key in lost if (key in LATER_KEYS) == later] for later in (False, True))
    said = "; ".join(f"{what}: {', '.join(keys)}" for what, keys in (
        ("missing on both sides", failed), ("changed", changed), ("not compared", skipped)) if keys)
    if failed:
        return {"status": "failed", "error": said}
    return {"status": "different" if changed else "identical", **({"note": said} if said else {})}


def compare_times(base, branch, slower_percent):
    """Each side is a list of rounds of frame times in ms. The best round's median counts: other work on a shared
    GPU can only make a round slower."""
    from statistics import median
    a, b = (min(median(times) for times in rounds) for rounds in (base, branch))
    change = 100 * (b / a - 1)
    return {"status": "different" if change > slower_percent else "identical", "baseMs": round(a, 3), "branchMs": round(b, 3),
            "changePercent": round(change, 1), "note": f"{a:.2f} ms, then {b:.2f} ms a frame ({change:+.1f}%)"}


def unmade(unit, frames, rows):
    """Describe the planned comparison, or the part of it, that produced no result."""
    if not rows:
        return unit
    if any(row["status"] == "failed" for row in rows):
        return None  # The report already names this failure. Do not count it twice.
    check = unit["check"]
    expected = [("time", None)] if check == "time" else [(check, f) for f in frames]
    if check == "window":
        expected.append(("keys", None))
    done = {(row["check"], row.get("frame")) for row in rows
            if all(row.get(k) == unit[k] for k in ("film", "engine", "backend"))}
    missing = [kind if f is None else f"frame {f}" for kind, f in expected if (kind, f) not in done]
    return {**unit, "missing": missing} if missing else None


def verdict(rows, stopped=None, not_compared=()):
    """0 when all is identical, 1 for any difference, 2 when something could not be compared or the run `stopped` early."""
    states = {row["status"] for row in rows}
    if stopped or not_compared or not rows or "failed" in states:
        return 2
    return 1 if "different" in states else 0


def report_verdict(run, rows):
    """Use the same evidence for Markdown, JSON and the command's exit code."""
    return verdict(rows, run.get("stopped"), run.get("notCompared"))


def cell(row):
    return outcome(row) + (f"; retried: {', '.join(row['retried'])}" if row.get("retried") else "")


def outcome(row):
    if row["status"] == "failed":
        return "**FAILED**: " + " ".join(row["error"].split())[:160].replace("|", "/")
    if row["check"] == "time":
        return ("**slower**, " if row["status"] == "different" else "") + row["note"]
    if row["status"] == "identical":
        return "identical" + (f"; {row['note']}" if row.get("note") else "")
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
    stopped, retries, waiting = run.get("stopped"), run.get("retries", []), run.get("notCompared", [])
    result = {0: "all identical" if frames else "not slower", 1: "DIFFERENT", 2: "NOT COMPLETE"}[report_verdict(run, rows)]
    named = lambda unit: f"{unit['check']} {unit['film']} {unit['engine']} {unit['backend']}"
    plain = lambda text: " ".join(text.split())[:300]
    lines = ["# Render check", "", f"**{result}**: {count('identical')} identical, {count('different')} different, "
             f"{count('failed')} failed{f', {len(retries)} retried' if retries else ''}"
             f"{f', {len(waiting)} comparisons not made' if waiting else ''}, in {run['seconds'] / 60:.1f} min.", "",
             f"- Base: {run['base']}", f"- Branch: {run['branch']}", f"- GPU at the start: {run['gpu']}", "",
             "| Check | Film | Engine | Backend | Frame | Result |", "|---|---|---|---|---|---|"]
    if run.get("note"):
        lines[-2:-2] = [f"**{run['note']}**", ""]
    if stopped:
        lines[4:4] = [f"**The run stopped early: {plain(stopped)}** The table holds what it compared until then.", ""]
    if waiting:
        detail = lambda unit: f" (missing {', '.join(unit['missing'])})" if unit.get("missing") else ""
        lines[-2:-2] = ["Not compared:", "", *(f"- {named(unit)}{detail(unit)}" for unit in waiting), ""]
    if retries:
        lines[-2:-2] = ["Tried a second time, because the browser or the server did not start:", "",
                        *(f"- {named(retry)}, {retry['side']}: {plain(retry['reason'])} ([log]({retry['log']}))" for retry in retries), ""]
    for row in rows:
        lines.append(f"| {row['check']} | {row['film']} | {row['engine']} | {row['backend']} | {row.get('frame', '')} | {cell(row)} |")
    return "\n".join(lines) + "\n"


def write_report(folder, run, rows):
    folder = Path(folder)
    jobs.write_text(folder / "report.md", markdown(run, rows))
    jobs.write_text(folder / "results.json",
                    json.dumps({**run, "exitCode": report_verdict(run, rows), "results": rows}, indent=2) + "\n")

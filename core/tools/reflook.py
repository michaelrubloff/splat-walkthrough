"""Fit a look to a reference picture, so that a render of the place moves toward the picture's light and color.

    python -I tools/reflook.py <reference> --still <png> [--still <png> ...] --id <id> [--name "<name>"]
                               [--amount 0.7] [--replace] [--dry-run]

  <reference>  the picture to move toward (JPEG, PNG, WebP or TIFF)
  --still      a rendered still of the place as it is, without a look (PNG, never a video frame). Give two or three
               from different parts of the walk: one viewpoint can be mostly shadow
  --id         the new look: src/looks/<id>.json
  --amount     how much of the fitted grade shows, 0 to 1. A full match loses the place's own light and turns flat
  --replace    fit again over a look this tool wrote and nobody has edited since
  --dry-run    measure, fit and check, and write nothing

Paths are relative to the project. It also writes tools/out/reference/<id>/sheet.jpg (reference, stills and predicted
results side by side) and report.json. It runs on the CPU, opens no network connection, never edits the film, and keeps
the reference picture and its name out of src/ and public/. The prediction is not a render: judge rendered stills.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ff
import numpy as np
from PIL import Image, ImageDraw

import lookgrade
import lookstats
from lookstats import Picture, PictureError

VIEW = 4  # a grade holds no lengths, so the look's viewing distance changes nothing
GROW = 2.5
NOTE = "Fitted to a reference picture."
SYNC = "This project has an older engine. Run python tools/engine_sync.py, then try again."
FLAT = 0.4  # contrast below this share of the place's own reads as a filter


def sha(data):
    return hashlib.sha256(data).hexdigest()


def inspect(source):
    """The engine's own reading of a look: (result, None) or (None, why not). It writes nothing."""
    node = shutil.which("node")
    if not node:
        ff.fail("node was not found: install it and make sure it is on the PATH")
    run = subprocess.run([node, "scripts/export-look.mts", str(source), "--inspect"], capture_output=True,
                         encoding="utf-8", errors="replace", timeout=300)
    if run.returncode:
        return None, run.stderr.strip() or f"export-look.mts failed (exit {run.returncode})"
    return json.loads(run.stdout)["look"], None


def load(path, what):
    try:
        return lookstats.load_picture(path)
    except PictureError as error:
        ff.fail(f"{what} cannot be used: {error}")


def graded(picture, grade):
    return Picture(np.clip(lookgrade.apply_grade(picture.rgb, grade), 0, 1), picture.mask)


def backdrop(background, grade):
    """The film's own flat color or painted sky under the same grade: a splat grade does not reach it."""
    def color(c):
        return [round(float(v), 4) + 0.0 for v in np.clip(lookgrade.apply_grade(np.array(c, float), grade), 0, 1)]
    if "color" in background:
        return {"color": color(background["color"])}
    return {"sky": {k: color(background["sky"][k]) for k in ("top", "low")}}


def limits(reference, stills, has_background):
    """What the reference shows that a grade cannot make, in fixed sentences."""
    def mean(pick):
        return sum(pick(s) for s in stills) / len(stills)
    lines = []
    lights = reference["lights"]
    if lights["leftOut"]:
        lines.append(f"Lit lamps, windows or signs ({lights['count']} bright spots). A grade lights nothing: a lamp darkens "
                     "with the wall beside it. They were left out of the match.")
        lines.append("Pools of light and their shadows. The scan's own daylight and shadows stay where they are.")
    if reference["paleGround"] > 0.25 and reference["paleGround"] > mean(lambda s: s["paleGround"]) + 0.15:
        lines.append("Pale ground, which may be snow. A grade makes the place paler; it lays nothing on the ground or the "
                     "roofs. The snow effect does that.")
    if reference["haze"]["sure"] and all(s["haze"]["sure"] for s in stills) and \
            reference["haze"]["amount"] > mean(lambda s: s["haze"]["amount"]) + 0.1:
        lines.append("Possible haze. A grade cannot make it thicker with distance.")
    sky = reference["sky"]
    if sky["sure"] and sky["share"] > 0.05 and sky["top"]:
        lines.append(f"Its sky, about {lookstats.hex_color(sky['top'])} at the top and {lookstats.hex_color(sky['low'])} "
                     "lower down. " + ("The film's own background is graded with the place." if has_background
                                       else "The scan's sky is graded with the place, not replaced."))
    return lines


def table(columns):
    """Brightness, contrast and color of each picture, in steps of 255."""
    rows = [("", list(columns))]
    stats = list(columns.values())
    for q in ("5%", "25%", "50%", "75%", "95%"):
        rows.append((f"brightness {q}", [f"{s['brightness'][q] * 255:.0f}" for s in stats]))
    rows.append(("contrast", [f"{s['contrast'] * 255:.0f}" for s in stats]))
    rows.append(("saturation", [f"{s['saturation'] * 255:.0f}" for s in stats]))
    for name in lookstats.RANGES:
        rows.append((name, [lookstats.hex_color(s["ranges"][name]["color"]) if s["ranges"][name]["color"] else "none" for s in stats]))
    rows.append(("haze", [f"{s['haze']['amount']:.2f}" + ("" if s["haze"]["sure"] else "?") for s in stats]))
    rows.append(("lights", [str(s["lights"]["count"]) + ("" if s["lights"]["sure"] else "?") for s in stats]))
    return "\n".join(f"{name:<15}" + "".join(f"{v:>13}" for v in values) for name, values in rows)


def draw_sheet(columns, path, height=360):
    """Every picture at one height, and under it its tone curve and the average color of its three tone ranges."""
    pad, foot = 12, 120
    tiles = []
    for label, picture, stats in columns:
        rgb = np.where(picture.mask[:, :, None], picture.rgb, 0.5)
        image = Image.fromarray(np.round(rgb * 255).astype(np.uint8))
        width = max(120, min(1000, round(image.width * height / image.height)))
        tiles.append((label, image.resize((width, height), Image.Resampling.LANCZOS), stats))
    sheet = Image.new("RGB", (pad + sum(t[1].width + pad for t in tiles), height + foot + 3 * pad + 12), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    x = pad
    for label, image, stats in tiles:
        draw.text((x, pad), label, fill=(235, 235, 235))
        sheet.paste(image, (x, 2 * pad + 12))
        y = 2 * pad + 12 + height + 8
        draw.rectangle((x, y, x + 100, y + 100), outline=(90, 90, 90))
        curve = stats["curve"]
        draw.line([(x + 100 * k / 16, y + 100 - 100 * v) for k, v in enumerate(curve)], fill=(235, 235, 235), width=2)
        room = image.width - 112
        for k, name in enumerate(lookstats.RANGES if room > 0 else ()):
            color = stats["ranges"][name]["color"]
            box = (x + 112, y + 34 * k, x + min(image.width, 212), y + 34 * k + 30)
            draw.rectangle(box, fill=tuple(round(v * 255) for v in color) if color else None, outline=(90, 90, 90))
        x += image.width + pad
    sheet.save(path, format="JPEG", quality=92)


def keep_what_is_there(target, report):
    """Stop unless the look may be written: nothing is there, or this tool wrote it and --replace was given."""
    if os.path.lexists(target):
        if report is None:
            ff.fail(f"{target.as_posix()} exists. Choose another --id, or use --replace on a look this tool wrote.")
        if target.is_symlink() or not written_by_us(target, report):
            ff.fail(f"{target.as_posix()} was edited, or this tool did not write it, so it is kept. Choose another --id.")


def written_by_us(look, report):
    """True only when the report beside it says that this tool wrote exactly these bytes."""
    try:
        return json.loads(report.read_text(encoding="utf-8"))["lookSha256"] == sha(look.read_bytes())
    except (OSError, ValueError, KeyError, TypeError):
        return False


def install(files):
    """Put every (temporary file, target) in place, or leave all targets as they were."""
    before, made = [], []
    try:
        for source, target in files:
            for folder in reversed([p for p in target.parents if not p.exists()]):
                folder.mkdir()
                made.append(folder)
            old = target.read_bytes() if target.exists() else None
            before.append((target, old))
            part = target.with_name(target.name + ".part")
            try:
                shutil.copyfile(source, part)
                os.replace(part, target)
            finally:
                part.unlink(missing_ok=True)
    except BaseException:
        for target, old in reversed(before):
            if old is None:
                target.unlink(missing_ok=True)
            elif target.read_bytes() != old:
                target.write_bytes(old)
        for folder in reversed(made):
            try:
                folder.rmdir()
            except OSError:
                pass  # something else is in it now
        raise


def main(argv=None):
    ff.start()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False)
    parser.add_argument("reference")
    parser.add_argument("--still", action="append", required=True, metavar="PNG")
    parser.add_argument("--id", required=True)
    parser.add_argument("--name")
    parser.add_argument("--amount", type=float, default=0.7)
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if not re.fullmatch("[a-z0-9][a-z0-9-]{0,63}", args.id) or args.id in ("none", "looks"):
        parser.error("--id needs 1-64 lowercase letters, digits or dashes, starting with a letter or digit, and not none or looks")
    name = args.name if args.name is not None else args.id.replace("-", " ").strip().capitalize() or args.id
    if not name.strip() or len(name) > 100 or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", name):
        parser.error("--name needs one line of plain text of at most 100 characters")
    if not (math.isfinite(args.amount) and 0 < args.amount <= 1):
        parser.error("--amount needs a number above 0 and up to 1")
    if not 1 <= len(args.still) <= 6:
        parser.error("give one to six stills")

    fields = Path("src/lookFields.ts")
    if not Path("scripts/lookFiles.mts").is_file() or not fields.is_file() or "\n  grade:" not in fields.read_text(encoding="utf-8"):
        ff.fail(SYNC)
    target = Path("src/looks") / f"{args.id}.json"
    folder = Path("tools/out/reference") / args.id
    report_file = folder / "report.json"
    ours = report_file if args.replace else None
    keep_what_is_there(target, ours)

    reference = load(args.reference, "The reference picture")
    stills = [load(path, f"Still {k}") for k, path in enumerate(args.still, 1)]
    digests = [sha(Path(p).read_bytes()) for p in (args.reference, *args.still)]
    if digests[0] in digests[1:]:
        ff.fail("The reference and a still are the same picture.")
    film, why = inspect("none")
    if film is None:
        ff.fail(f"The film cannot be read: {why}")

    grade, warnings = lookgrade.fit_grade([s.pixels for s in stills], lookstats.surfaces(reference))
    grade["amount"] = round(args.amount, 3)
    results = [graded(s, grade) for s in stills]
    ref_stats = lookstats.measure(reference)
    still_stats, result_stats = [[lookstats.measure(p) for p in group] for group in (stills, results)]
    goal = lookstats.pixel_stats(lookstats.surfaces(reference))
    plain = lookgrade.pool([s.pixels for s in stills])
    place, result = lookstats.pixel_stats(plain), lookstats.pixel_stats(np.clip(lookgrade.apply_grade(plain, grade), 0, 1))
    before, after = lookstats.distance(place, goal), lookstats.distance(result, goal)
    if before < 1:
        print("The stills already match the reference. There is nothing to fit, so no look was written.")
        return
    kept = result["contrast"] / place["contrast"] if place["contrast"] > 0 else 1
    if kept < FLAT:
        warnings.append(f"Contrast falls to {kept:.0%} of the place's own. This will read as a flat filter. Try a lower --amount.")
    lights = ref_stats["lights"]
    if lights["large"]:
        warnings.append(f"The reference has {lights['large']} larger bright areas with hard edges. They were taken for lit windows "
                        "or signs and left out of the match. If they are pale walls or snow, the result is too dark.")
    if lights["unclear"]:
        warnings.append(f"The reference has bright areas ({lights['unclear']}) that this tool could not tell from sky or a pale wall, so "
                        "they stayed in the match. If they are lit windows or signs, the place's pale walls turn as bright: crop them out.")
    background = film.get("background")
    effect = {"kind": "grade", "grow": GROW, **grade}
    look = {"format": "splat-walkthrough-look", "version": 1, "id": args.id, "name": name, "note": NOTE, "view": VIEW,
            **({"background": backdrop(background, grade)} if background else {}), "effects": [effect]}
    data = (json.dumps(look, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    cannot = limits(ref_stats, still_stats, bool(background))

    columns = {"reference": ref_stats}
    tiles = [("Reference", reference, ref_stats)]
    for k, (still, out) in enumerate(zip(still_stats, result_stats), 1):
        columns[f"still {k}"], columns[f"predicted {k}"] = still, out
        tiles += [(f"Still {k}: the place as it is", stills[k - 1], still), (f"Still {k}: predicted, not rendered", results[k - 1], out)]
    with tempfile.TemporaryDirectory(prefix="reflook-") as tmp:
        # The engine reads a look from any folder, so a look it refuses never reaches the project.
        draft = Path(tmp) / f"{args.id}.json"
        draft.write_bytes(data)
        checked, why = inspect(draft)
        if checked is None:
            ff.fail(f"The engine refuses this look, so nothing was written: {why}")
        if not args.dry_run:
            report = Path(tmp) / "report.json"
            report.write_text(json.dumps({
                "format": "splat-walkthrough-reference", "version": 1, "id": args.id, "lookSha256": sha(data),
                "pictures": {"reference": digests[0], "stills": digests[1:]}, "distance": {"before": round(before, 2), "after": round(after, 2)},
                "contrastKept": round(kept, 3), "warnings": warnings, "cannotMatch": cannot,
                "reference": ref_stats, "stills": still_stats, "predicted": result_stats}, indent=1), encoding="utf-8")
            sheet = Path(tmp) / "sheet.jpg"
            draw_sheet(tiles, sheet)
            keep_what_is_there(target, ours)  # again: somebody may have saved it while the fit ran
            try:
                install([(sheet, folder / "sheet.jpg"), (draft, target), (report, report_file)])
            except OSError as error:
                ff.fail(f"The look could not be written, and the project is as it was: {error.strerror or 'the write failed'}")

    print(table(columns))
    print(f"\nDistance from the reference: {before:.1f} now, {after:.1f} predicted at amount {grade['amount']} (steps of 255). "
          "A smaller number is not a better picture.")
    for note in dict.fromkeys(n for s in (ref_stats, *still_stats) for n in s["notes"]):
        print(f"Note: {note}")
    for warning in warnings:
        print(f"WARN  {warning}")
    print("\nIn the reference, and out of a grade's reach:" if cannot else "\nA grade changes color only. It adds no light, snow or fog.")
    for line in cannot:
        print(f"- {line}")
    print("Signs and other graphics fitted into the scan keep their own light: a grade does not reach them yet.")
    if checked.get("needsMetering"):
        print("The film's background is graded too, so a render of this look meters its exposure first.")
    if args.dry_run:
        print("\nDry run: nothing was written.")
        return
    print(f"\nWrote {target.as_posix()}\nLook at {(folder / 'sheet.jpg').as_posix()} and name what still differs. Then render it, and judge the render:")
    print(f"  node scripts/export-track.mts --look {args.id} --held")
    print(f"  python -I tools/render_look.py {args.id} --held --choice preview")


if __name__ == "__main__":
    main()

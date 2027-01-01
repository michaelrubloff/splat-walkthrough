"""Fit a look to a reference picture, so that a render of the place moves toward the picture's light and color.

    python -I tools/reflook.py <reference> --still <png> [--still <png> ...] --id <id> [--name "<name>"]
                               [--base <look-id>] [--amount 0.7] [--replace] [--dry-run]
    python -I tools/reflook.py <reference> --still <png> --refine <id> --render <png> [--dry-run]

  <reference>  the picture to move toward (JPEG, PNG, WebP or TIFF)
  --still      a rendered still without a look, or with --base held (PNG, never a video frame). Give two or three
               from different parts of the walk: one viewpoint can be mostly shadow
  --base       copy a project's existing look and grade its result. Render that look with --held first.
               Lamp placements and installed snow stay in the project.
  --refine     correct a fit using actual renders of that look, up to twice. Reuse the original reference and stills.
  --render     a PNG of the current held look, one per --still in the same order, with the same camera and size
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
    timing = [] if source == "none" else ["--held"]
    run = subprocess.run([node, "scripts/export-look.mts", str(source), "--inspect", *timing], capture_output=True,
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


def limits(reference, stills, has_background, night=False, night_sky=False):
    """What the reference shows that a grade cannot make, in fixed sentences."""
    def mean(pick):
        return sum(pick(s) for s in stills) / len(stills)
    lines = []
    lights = reference["lights"]
    if lights["leftOut"]:
        lines.append(f"Lit lamps, windows or signs ({lights['count']} bright spots). A grade lights nothing. "
                     "They were left out of the match.")
        lines.append("Pools of light and their shadows. Check the night look's existing lamps and their reach."
                     if night else "Pools of light and their shadows. Use a night base with lamps to add them.")
    if reference["paleGround"] > 0.25 and reference["paleGround"] > mean(lambda s: s["paleGround"]) + 0.15:
        lines.append("Pale ground, which may be snow. A grade makes the place paler; it lays nothing on the ground or the "
                     "roofs. The snow effect does that.")
    if reference["haze"]["sure"] and all(s["haze"]["sure"] for s in stills) and \
            reference["haze"]["amount"] > mean(lambda s: s["haze"]["amount"]) + 0.1:
        lines.append("Possible haze. A grade cannot make it thicker with distance.")
    sky = reference["sky"]
    if night_sky:
        lines.append("The painted night sky keeps its colors in the film. The sheet's prediction grades the sky, "
                     "so it does not show how that sky will look.")
    elif sky["sure"] and sky["share"] > 0.05 and sky["top"]:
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
        expected = None if target.is_symlink() else written_by_us(target, report)
        if not expected:
            ff.fail(f"{target.as_posix()} was edited, or this tool did not write it, so it is kept. Choose another --id.")
        return expected


def written_by_us(look, report):
    """Return the hash only when the report says that this tool wrote exactly these bytes."""
    try:
        digest = sha(look.read_bytes())
        return digest if json.loads(report.read_text(encoding="utf-8"))["lookSha256"] == digest else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def valid_id(value):
    return isinstance(value, str) and re.fullmatch("[a-z0-9][a-z0-9-]{0,63}", value) and value not in ("none", "looks")


def read_base(base, target_id):
    if not base:
        return {}, None
    if not valid_id(base) or base == target_id:
        ff.fail("--base needs a project look id different from the new look.")
    resolved, why = inspect(base)
    if resolved is None:
        ff.fail(f"The base look cannot be held: {why}")
    source = json.loads((Path("src/looks") / f"{base}.json").read_text(encoding="utf-8-sig"))
    if any(e["kind"] == "grade" for e in source["effects"]):
        ff.fail("The base already contains a grade. Use its ungraded source, or --refine the fitted look.")
    return source, resolved


def previous_fit(target, report_path):
    if not target.is_file() or target.is_symlink() or not written_by_us(target, report_path):
        ff.fail("--refine needs an unedited look and its original report. The existing files are kept.")
    look = json.loads(target.read_text(encoding="utf-8"))
    report = json.loads(report_path.read_text(encoding="utf-8"))
    if (report.get("format") != "splat-walkthrough-reference" or report.get("id") != look["id"]
            or not look["effects"] or look["effects"][-1]["kind"] != "grade"):
        ff.fail("The saved fit is incomplete. Fit again under a new id.")
    if len(report.get("refinements", [])) >= 2:
        ff.fail("Two corrections have already been made. Judge the renders or start a new fit.")
    return look, report


def png_size(path):
    # Compare the original frames before lookstats scales both to the same long side.
    with Image.open(path) as frame:
        if frame.format != "PNG":
            ff.fail("Use PNG stills and renders from the same camera for --refine.")
        return frame.size


def correct(stills, renders, original, current):
    """Keep the first prediction as the target. Predict only the change from the measured render."""
    errors, inputs, outputs = [], [], []
    for k, (still, render) in enumerate(zip(stills, renders), 1):
        if still.rgb.shape != render.rgb.shape or not np.array_equal(still.mask, render.mask):
            ff.fail(f"Render {k} must have the same dimensions and coverage as still {k}.")
        inputs.append(still.pixels)
        outputs.append(render.pixels)
        target = np.clip(lookgrade.apply_grade(inputs[-1], original), 0, 1)
        errors.append(round(float(np.abs(target - outputs[-1]).mean() * 255), 2))
    next_grade, warnings = lookgrade.refine_grade(inputs, outputs, original, current)
    predictions = []
    for still, render in zip(stills, renders):
        # Reapplying the whole grade to the still would discard the camera and
        # blending error we just measured. Only the incremental response is new.
        delta = graded(still, next_grade).rgb - graded(still, current).rgb
        predictions.append(Picture(np.clip(render.rgb + delta, 0, 1), render.mask))
    return next_grade, warnings, errors, predictions


def install(files, look, expected):
    """Replace the files, checking the look at the last moment. Roll back completed writes on failure."""
    before, made = [], []
    try:
        for source, target in files:
            for folder in reversed([p for p in target.parents if not p.exists()]):
                folder.mkdir()
                made.append(folder)
            part = target.with_name(target.name + ".part")
            try:
                shutil.copyfile(source, part)
                old = target.read_bytes() if target.exists() else None
                if target == look and (target.is_symlink() or (sha(old) if old is not None else None) != expected):
                    ff.fail(f"{target.as_posix()} changed during the fit. Any edit is kept.")
                os.replace(part, target)
                before.append((target, old))
            finally:
                part.unlink(missing_ok=True)
    except BaseException:
        unrestored = []
        for target, old in reversed(before):
            try:
                if old is None:
                    target.unlink(missing_ok=True)
                elif target.read_bytes() != old:
                    target.write_bytes(old)
            except OSError:
                unrestored.append(target.as_posix())
        for folder in reversed(made):
            try:
                folder.rmdir()
            except OSError:
                pass  # something else is in it now
        if unrestored:
            ff.fail(f"The write failed and could not be fully undone. Check these files for changes: {', '.join(unrestored)}")
        raise


def main(argv=None):
    ff.start()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False)
    parser.add_argument("reference")
    parser.add_argument("--still", action="append", required=True, metavar="PNG")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--id")
    mode.add_argument("--refine")
    parser.add_argument("--render", action="append", default=[], metavar="PNG")
    parser.add_argument("--base")
    parser.add_argument("--name")
    parser.add_argument("--amount", type=float)
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.refine is not None:
        args.id = args.refine
        if args.replace or any(v is not None for v in (args.name, args.amount, args.base)):
            parser.error("--refine reuses the saved name, amount and base. Omit --replace.")
        if len(args.render) != len(args.still):
            parser.error("--refine needs one --render per --still, in the same order")
    elif args.render:
        parser.error("--render requires --refine")
    if not valid_id(args.id):
        parser.error("--id needs 1-64 lowercase letters, digits or dashes, starting with a letter or digit, and not none or looks")
    if args.base is not None and not valid_id(args.base):
        parser.error("--base needs a project look id")
    if args.amount is None:
        args.amount = 0.7
    name = args.name if args.name is not None else args.id.replace("-", " ").strip().capitalize() or args.id
    if not name.strip() or len(name) > 100 or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", name):
        parser.error("--name needs one line of plain text of at most 100 characters")
    if not (math.isfinite(args.amount) and 0 < args.amount <= 1 and round(args.amount, 3) > 0):
        parser.error("--amount needs a number above 0 and up to 1")
    if not 1 <= len(args.still) <= 6:
        parser.error("give one to six stills")

    fields = Path("src/lookFields.ts")
    if not Path("scripts/lookFiles.mts").is_file() or not fields.is_file() or "\n  grade:" not in fields.read_text(encoding="utf-8"):
        ff.fail(SYNC)
    target = Path("src/looks") / f"{args.id}.json"
    folder = Path("tools/out/reference") / args.id
    report_file = folder / "report.json"
    ours = report_file if args.replace or args.refine else None
    expected = keep_what_is_there(target, ours)
    previous, history, renders = {}, [], []
    if args.refine:
        saved, previous = previous_fit(target, report_file)
        args.base = previous.get("base")
        args.amount = saved["effects"][-1]["amount"]
        name = saved["name"]
        history = previous.get("refinements", [])
    base, resolved = read_base(args.base, args.id)
    base_info = {"base": args.base, "baseHash": resolved["lookHash"]} if resolved else {}

    reference = load(args.reference, "The reference picture")
    stills = [load(path, f"Still {k}") for k, path in enumerate(args.still, 1)]
    digests = [sha(Path(p).read_bytes()) for p in (args.reference, *args.still)]
    if digests[0] in digests[1:]:
        ff.fail("The reference and a still are the same picture.")
    pictures = {"reference": digests[0], "stills": digests[1:]}
    if args.refine:
        if pictures != previous.get("pictures") or previous.get("baseHash") != base_info.get("baseHash"):
            ff.fail("Use the same reference, base look and original stills in the same order as the first fit.")
        renders = [load(path, f"Render {k}") for k, path in enumerate(args.render, 1)]
        for k, (a, b) in enumerate(zip(args.still, args.render), 1):
            if png_size(a) != png_size(b):
                ff.fail(f"Render {k} must have the same dimensions as still {k}.")
        hashes = [sha(Path(p).read_bytes()) for p in args.render]
        if set(hashes).intersection(digests):
            ff.fail("Supply renders of the fitted look. The reference and original stills cannot measure a correction.")
        if len(set(hashes)) != len(hashes):
            ff.fail("A render was repeated. Supply the matching render for each view.")
        if any(set(hashes).intersection(step["renders"]) for step in history):
            ff.fail("One or more renders have already been used. Render the corrected look first.")
    film, why = inspect("none")
    if film is None:
        ff.fail(f"The film cannot be read: {why}")

    # A night base can already contain bright lamps. Keep emitters out of both
    # samples so a small bright source does not drive the surface tone curve.
    night = any(e["kind"] == "night" for e in base.get("effects", []))
    samples = [lookstats.surfaces(s) if night else s.pixels for s in stills]
    grade, warnings = lookgrade.fit_grade(samples, lookstats.surfaces(reference))
    grade["amount"] = round(args.amount, 3)
    if renders:
        grade, notes, errors, results = correct(stills, renders, grade, saved["effects"][-1])
        warnings.extend(notes)
        history.append({"renders": hashes, "targetError255": errors, "lookSha256": previous["lookSha256"]})
        print("First prediction vs render, mean absolute RGB error out of 255: " + ", ".join(map(str, errors)))
    else:
        results = [graded(s, grade) for s in stills]
    ref_stats = lookstats.measure(reference)
    still_stats, result_stats = [[lookstats.measure(p) for p in group] for group in (stills, results)]
    goal = lookstats.pixel_stats(lookstats.surfaces(reference))
    plain = lookgrade.pool(samples)
    if renders:
        prediction = lookgrade.pool([lookstats.surfaces(r) if night else r.pixels for r in results])
    else:
        prediction = np.clip(lookgrade.apply_grade(plain, grade), 0, 1)
    place, result = lookstats.pixel_stats(plain), lookstats.pixel_stats(prediction)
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
    background = (resolved or film).get("background")
    effect = {"kind": "grade", "grow": GROW, **grade}
    look = {"format": "splat-walkthrough-look", "version": 1, "view": VIEW, **base, "id": args.id, "name": name, "note": NOTE,
            **({"background": backdrop(background, grade)} if background else {}), "effects": [*base.get("effects", []), effect]}
    data = (json.dumps(look, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    night_sky = any(c["kind"] == "night" and c.get("sky") for c in resolved["cues"]) if resolved else False
    cannot = limits(ref_stats, still_stats, bool(background), night, night_sky)

    columns = {"reference": ref_stats}
    tiles = [("Reference", reference, ref_stats)]
    for k, (still, out) in enumerate(zip(still_stats, result_stats), 1):
        columns[f"still {k}"] = still
        tiles.append((f"Still {k}: baseline", stills[k - 1], still))
        if renders:
            actual = renders[k - 1]
            columns[f"render {k}"] = lookstats.measure(actual)
            tiles.append((f"Still {k}: last render", actual, columns[f"render {k}"]))
        columns[f"predicted {k}"] = out
        tiles.append((f"Still {k}: new prediction", results[k - 1], out))
    with tempfile.TemporaryDirectory(prefix="reflook-") as tmp:
        # The engine reads a look from any folder, so a look it refuses never reaches the project.
        drafts = Path(tmp) / "looks"
        drafts.mkdir()
        draft = drafts / f"{args.id}.json"
        draft.write_bytes(data)
        checked, why = inspect(draft)
        if checked is None:
            ff.fail(f"The engine refuses this look, so nothing was written: {why}")
        if resolved and [c for c in checked["cues"] if c["kind"] != "grade"] != resolved["cues"]:
            ff.fail("The base and new look have different project settings. Match their fits in src/looks/looks.json first.")
        if not args.dry_run:
            report = Path(tmp) / "report.json"
            report.write_text(json.dumps({
                "format": "splat-walkthrough-reference", "version": 1, "id": args.id, "lookSha256": sha(data),
                **base_info, "pictures": pictures, "refinements": history,
                "distance": {"before": round(before, 2), "after": round(after, 2)},
                "contrastKept": round(kept, 3), "warnings": warnings, "cannotMatch": cannot,
                "reference": ref_stats, "stills": still_stats, "predicted": result_stats,
                **({"lastRender": [columns[f"render {k+1}"] for k in range(len(renders))]} if renders else {})
            }, indent=1), encoding="utf-8")
            sheet = Path(tmp) / "sheet.jpg"
            draw_sheet(tiles, sheet)
            if keep_what_is_there(target, ours) != expected or (args.refine and expected != previous["lookSha256"]):
                ff.fail("The saved fit changed while the tool ran. Its files are kept.")
            try:
                install([(sheet, folder / "sheet.jpg"), (draft, target), (report, report_file)], target, expected)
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
    print("The grade also changes fitted paint, metal and reflections. Lamps and screens keep their emitted light in fitted graphics.")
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

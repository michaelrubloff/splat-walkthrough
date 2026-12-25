"""Render selected walkthrough frames and write a labeled JPEG contact sheet.

python -I tools/gfxstills.py (--tiles <json> | --tiles-file <path>) --out tools/out/gfx/sheet.jpg [--expect-only]
    [--placement tools/out/gfx/placement.json]
--tiles-file reads the list from a file under the project (gfx-add writes tools/out/gfx/tiles.json): many ground
pieces' tiles pass Windows' command-line limit. Each tile has a label, a frame and a gfx boolean. The draws role marks
disposable animation tiles.
Optional check (light, ground or selflit)
and piece identify comparison pairs. Ground pairs carry their visible footprint (poly)
and any other graphics' bounding boxes (exclude). Coordinates use a 1920x1080
reference frame, with right and bottom box edges excluded.
--placement also writes placement.jpg (four pieces a sheet, then placement-2.jpg) beside the sheet, from the same
stills: gfxplace.py says what it shows. It never changes the contact sheet or the exit code.
"""
import argparse
import contextlib
import json
import math
import os
import re
import signal
import subprocess
import sys
import tempfile
import textwrap
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ff


# Seconds per launch and per distinct PNG, respectively.
TIMING = {"hyperframes": (18, 2), "remotion": (30, 3), "playcanvas": (0, 20)}
ENGINE_TIMEOUT = 15 * 60  # seconds for one engine step


def select_tiles(tiles):
    if not isinstance(tiles, list) or not tiles:
        raise ValueError("--tiles needs a nonempty list")
    for t in tiles:
        if (not isinstance(t, dict) or not isinstance(t.get("label"), str) or not t["label"].strip()
                or type(t.get("frame")) is not int or t["frame"] < 0 or type(t.get("gfx")) is not bool):
            raise ValueError("each tile needs a label, a nonnegative integer frame and a gfx boolean")
        if "check" in t and t["check"] not in ("light", "ground", "selflit"):
            raise ValueError("check must be light, ground or selflit")
        if "piece" in t and not isinstance(t["piece"], str):
            raise ValueError("piece must be a string")
        if "poly" in t:
            poly = t["poly"]
            if not isinstance(poly, list) or not all(isinstance(p, list) and len(p) == 2 and
                    all(type(v) in (int, float) and math.isfinite(v) for v in p) for p in poly):
                raise ValueError("poly must contain [x,y] points in reference pixels")
        if "exclude" in t and not isinstance(t["exclude"], list):
            raise ValueError("exclude must be a list of boxes")
        for box in ([t["box"]] if "box" in t else []) + t.get("exclude", []):
            if (not isinstance(box, list) or len(box) != 4
                    or not all(type(v) in (int, float) and math.isfinite(v) for v in box)
                    or box[0] > box[2] or box[1] > box[3]):
                raise ValueError("box must be [x0, y0, x1, y1] in 1920x1080 pixels")
    excess = max(0, len(tiles) - 12)
    draws = [i for i, t in enumerate(tiles) if "check" not in t and t.get("role") == "draws"]
    drop = set(draws[:excess])
    return [t for i, t in enumerate(tiles) if i not in drop]


def check_pairs(tiles):
    pairs = {}
    for t in tiles:
        if "check" in t:
            key = t["frame"], t["check"], t.get("piece")
            pair = pairs.setdefault(key, {})
            if t["gfx"] in pair:
                raise ValueError(f"duplicate comparison tile for {key}")
            pair[t["gfx"]] = t
    if sum(check == "light" for _, check, _ in pairs) > 1:
        raise ValueError("only one light pair is allowed per run")
    for key, pair in pairs.items():
        if len(pair) != 2:
            raise ValueError(f"comparison needs both gfx states for {key}")
        on, off = pair[True], pair[False]
        for field in ("box", "poly", "exclude"):
            if field in on and field in off and on[field] != off[field]:
                raise ValueError(f"comparison {field} differs for {key}")
        if key[1] == "ground" and "poly" not in on and "poly" not in off:
            raise ValueError("ground comparison needs its footprint polygon")
    return pairs


def descendants(pid):
    """Every process below pid, from ps. Puppeteer starts the browser in a process group of its own."""
    try:
        table = subprocess.run(["ps", "-A", "-o", "pid=", "-o", "ppid="], capture_output=True, text=True,
                               timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    children = {}
    for line in table.splitlines():
        fields = line.split()
        if len(fields) == 2 and all(field.isdigit() for field in fields):
            children.setdefault(int(fields[1]), []).append(int(fields[0]))
    found, stack = [], [pid]
    while stack:
        for child in children.get(stack.pop(), []):
            found.append(child)
            stack.append(child)
    return found


def stop_tree(child):
    """Kill the engine and everything it started (node, the browser), then reap it."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(child.pid)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        below = descendants(child.pid)
        with contextlib.suppress(OSError):
            os.killpg(child.pid, signal.SIGKILL)
        for pid in below:
            with contextlib.suppress(OSError):
                os.kill(pid, signal.SIGKILL)
    with contextlib.suppress(OSError):
        child.kill()
    child.wait()


def run(cmd, root, log, timeout=ENGINE_TIMEOUT):
    # Keep the caller's stdout for the estimate, sheet and checks. The engine writes to a log
    # file, not a pipe: node and the browser inherit it, and a wait on a pipe would wait for
    # them too. On POSIX its own session lets a hung render be stopped with all it started. On
    # Windows it stays in this console's group so Ctrl+C still reaches it; taskkill /T finds the
    # tree by parent PID.
    group = {} if os.name == "nt" else {"start_new_session": True}
    with open(log, "wb") as out:
        child = subprocess.Popen(cmd, cwd=root, stdout=out, stderr=subprocess.STDOUT, **group)
        try:
            code = child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            stop_tree(child)
            code = None
        except BaseException:
            stop_tree(child)  # on POSIX, Ctrl+C does not reach the engine's own session
            raise
    # Include the engine's diagnostics, including when an adapter writes its error to stdout.
    tail = Path(log).read_text(encoding="utf-8", errors="replace")[-3000:]
    if code is None:
        limit = f"{timeout // 60:g} minutes" if timeout % 60 == 0 else f"{timeout:g} s"
        raise ValueError(f"{Path(cmd[0]).name} exceeded the engine timeout of {limit}\n{tail}")
    if code:
        raise ValueError(f"{Path(cmd[0]).name} exited {code}\n{tail}")


def sequence(folder, frames):
    files = list(folder.glob("*.png"))
    if len(files) != len(frames):
        raise ValueError(f"{folder}: expected {len(frames)} PNGs, got {len(files)}")

    def number(path):
        match = re.search(r"\d+$", path.stem)
        if not match:
            raise ValueError(f"missing frame number in {path.name}")
        return int(match[0])

    return dict(zip(frames, sorted(files, key=number), strict=True))


def render_state(tile):
    if tile.get("check") == "selflit" and not tile["gfx"]:
        return True, tile.get("piece", True)  # an unnamed comparison switches every lamp
    return tile["gfx"], None


def render_images(root, engine, groups, work):
    images = {}
    log = work / "engine.log"
    if engine == "hyperframes" or (engine == "playcanvas" and any(len(frames) > 1 for frames in groups.values())):
        full = work / "track.json"
        run(["node", "scripts/export-track.mts", "--out", str(full)], root, log)
        track = json.loads(full.read_bytes())
        by_frame = {f["frame"]: f for f in track["frames"]}
    for index, ((gfx, unlit_piece), frames) in enumerate(groups.items()):
        state = f"set-{index}"
        folder = work / state
        debug = [] if gfx else ["--debug-opts", "noGfx=true"]
        if unlit_piece is not None:
            debug = ["--debug-opts", "unlitPiece=" + json.dumps(unlit_piece)]
        if engine == "hyperframes":
            missing = set(frames).difference(by_frame)
            if missing:
                raise ValueError(f"frames outside the exported track: {sorted(missing)}")
            subset = {**track, "frameCount": len(frames), "frames": [by_frame[f] for f in frames]}
            selected = work / f"{state}.json"
            selected.write_text(json.dumps(subset), encoding="utf-8")
            run([sys.executable, "-I", "tools/hf_render.py", "--track", str(selected), "--mode", "final",
                 "--res", "1080p", "--workers", "1", "--png", "--out", str(folder), *debug], root, log)
        elif engine == "remotion":
            props = json.loads((root / "tools/props_noaudio.json").read_bytes())
            props["debug"] = {**props.get("debug", {}), "shots": [{"f": f} for f in frames], "noGfx": not gfx}
            if unlit_piece is not None:
                props["debug"]["unlitPiece"] = unlit_piece
            selected = work / f"{state}.json"
            selected.write_text(json.dumps(props), encoding="utf-8")
            span = "0" if len(frames) == 1 else f"0-{len(frames) - 1}"
            run([*ff.node_cli("@remotion/cli", "remotion"), "render", "Walkthrough", str(folder),
                 "--sequence", "--image-format=png", f"--props={selected}", f"--frames={span}"], root, log)
        else:
            if len(frames) == 1:
                selection = ["--frames", f"{frames[0]}-{frames[0]}"]
            else:
                missing = set(frames).difference(by_frame)
                if missing:
                    raise ValueError(f"frames outside the exported track: {sorted(missing)}")
                selected = work / f"{state}.json"
                selected.write_text(json.dumps({**track, "frameCount": len(frames),
                                               "frames": [by_frame[f] for f in frames]}), encoding="utf-8")
                selection = ["--track", str(selected)]
            # A sparse track keeps the film's original frame/time inputs. pc-render encodes the selected
            # frames in track order; sequence maps that output order back to the requested film frames.
            run([sys.executable, "-I", "tools/pc_render.py", *selection, "--png",
                 "--out", str(folder), *debug], root, log)
        images.update({(frame, (gfx, unlit_piece)): path for frame, path in sequence(folder, frames).items()})
    return images


def changed_pixels(first, second, box=None, poly=None, exclude=()):
    with Image.open(first) as a, Image.open(second) as b:
        if a.size != b.size:
            raise ValueError(f"comparison frame sizes differ: {a.size} and {b.size}")
        width, height = a.size
        left = top = 0
        if box is not None:
            x0, y0, x1, y1 = box
            x0, x1 = (min(1920, max(0, x)) * width / 1920 for x in (x0, x1))
            y0, y1 = (min(1080, max(0, y)) * height / 1080 for y in (y0, y1))
            if x0 >= x1 or y0 >= y1:
                return 0
            region = math.floor(x0), math.floor(y0), math.ceil(x1), math.ceil(y1)
            left, top = region[:2]
            a, b = a.crop(region), b.crop(region)
        rgb_delta = np.asarray(a.convert("RGB"), dtype=np.int32) - np.asarray(b.convert("RGB"), dtype=np.int32)
    # Integer Rec. 709 weights preserve the strict threshold even at exact equality.
    luma_delta = rgb_delta @ np.array([2126, 7152, 722], dtype=np.int32)
    changed = np.abs(luma_delta) > 76500  # 0.03 * 255 * 10000
    # Test native pixel centers in the same reference coordinates as the projected vertices.
    x = (left + np.arange(changed.shape[1]) + 0.5) * 1920 / width
    y = (top + np.arange(changed.shape[0])[:, None] + 0.5) * 1080 / height
    if poly is not None:
        if len(poly) < 3:
            return 0
        inside = np.zeros(changed.shape, dtype=bool)
        ax, ay = poly[-1]
        for bx, by in poly:
            if ay != by:
                inside ^= ((ay > y) != (by > y)) & (x < ax + (y - ay) * (bx - ax) / (by - ay))
            ax, ay = bx, by
        changed &= inside
    for x0, y0, x1, y1 in exclude:
        changed &= ~((x >= x0) & (x < x1) & (y >= y0) & (y < y1))
    return int(np.count_nonzero(changed))


def write_sheet(tiles, images, out):
    cols = min(3, len(tiles))
    width = 1600 // cols
    with Image.open(next(iter(images.values()))) as first:
        height = round(width * first.height / first.width)
    font = ImageFont.load_default(size=20)
    labels = [textwrap.fill(t["label"], width=max(1, int((width - 16) / font.getlength("W")))) for t in tiles]
    cell_height = height + 12 + 26 * max(s.count("\n") + 1 for s in labels)
    sheet = Image.new("RGB", (1600, math.ceil(len(tiles) / cols) * cell_height), "#181818")
    draw = ImageDraw.Draw(sheet)
    for i, (t, label) in enumerate(zip(tiles, labels)):
        x, y = (i % cols) * width, (i // cols) * cell_height
        with Image.open(images[t["frame"], render_state(t)]) as im:
            sheet.paste(im.convert("RGB").resize((width, height), Image.Resampling.LANCZOS), (x, y))
        draw.multiline_text((x + 8, y + height + 5), label, font=font, fill="white")
    sheet.save(out, format="JPEG", quality=92)


def write_placement(source, images, work, out):
    """The placement sheets, beside the finished contact sheet. Returns what to print."""
    try:
        for old in out.parent.glob("placement*.jpg"):
            if re.fullmatch(r"placement(-[0-9]+)?\.jpg", old.name):
                old.unlink()
        import gfxplace
        import scene
        data = json.loads(source.read_text(encoding="utf-8"))
        shown = {frame: path for (frame, state), path in images.items() if state == (True, None)}
        made, messages = gfxplace.sheets(data, shown, scene.world(min_op=0.4))
        names = []
        for i, sheet in enumerate(made):
            name = "placement.jpg" if i == 0 else f"placement-{i + 1}.jpg"
            sheet.save(work / name, format="JPEG", quality=92)
            (work / name).replace(out.parent / name)
            names.append(name)
        if names:
            drawn = len(data["items"]) - len(messages)
            folder = out.parent.relative_to(ff.ROOT).as_posix()
            messages.insert(0, f"placement sheet {', '.join(folder + '/' + name for name in names)} "
                               f"({drawn} piece{'' if drawn == 1 else 's'})")
        return messages
    except (Exception, SystemExit) as error:
        if isinstance(error, SystemExit) and not isinstance(error.code, str):
            raise  # a stop signal; scene.py exits with words
        return ["placement sheet not made: " + " ".join(str(error).split())]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    given = parser.add_mutually_exclusive_group(required=True)
    given.add_argument("--tiles", type=json.loads)
    given.add_argument("--tiles-file")
    parser.add_argument("--out", required=True)
    parser.add_argument("--placement")
    parser.add_argument("--expect-only", action="store_true")
    args = parser.parse_args(argv)
    root = Path(ff.ROOT)
    try:
        listed = args.tiles if args.tiles_file is None else json.loads((root / args.tiles_file).read_text(encoding="utf-8"))
        tiles = select_tiles(listed)
        pairs = check_pairs(tiles)
        deps = json.loads((root / "package.json").read_bytes()).get("dependencies", {})
        engines = [e for e in TIMING if e in deps]
        if len(engines) != 1:
            raise ValueError("package.json must identify a HyperFrames, Remotion or PlayCanvas project")
        engine, = engines
        groups = {}
        for tile in tiles:
            frames = groups.setdefault(render_state(tile), [])
            if tile["frame"] not in frames:
                frames.append(tile["frame"])
        launch, per_frame = TIMING[engine]
        seconds = sum(launch + per_frame * len(frames) for frames in groups.values())
        print(f"expected {seconds} s", flush=True)
        if args.expect_only:
            return

        out = root / args.out
        out.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="gfxstills_", dir=out.parent) as temp:
            work = Path(temp)
            images = render_images(root, engine, groups, work)
            messages = []
            light_frame = None
            for (frame, check, piece), pair in pairs.items():
                on = pair[True]
                mask = {**pair[False], **on}
                count = changed_pixels(images[frame, render_state(on)], images[frame, render_state(pair[False])], mask.get("box"),
                                       mask.get("poly"), mask.get("exclude", []))
                messages.append(f"changed {on['label']} {count} px")
                if check == "ground" and count < 500:
                    messages.append(f"warning: {piece or on['label']} may not read ({count} px changed)")
                # The project's one light check counts only where the graphics changed the frame: with nothing
                # changed (the piece out of view there) it is not spent.
                if check == "light" and count == 0:
                    messages.append(f"warning: light not checked: the pair changed 0 px at frame {frame}; "
                                    "the next run checks it again")
                elif check == "light":
                    light_frame = frame
            staging = work / "sheet.jpg"
            write_sheet(tiles, images, staging)
            staging.replace(out)
            if light_frame is not None:
                marker = root / "tools/out/gfx/light-checked.json"
                marker.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(dir=marker.parent) as temp_marker:
                    pending = Path(temp_marker) / marker.name
                    record = {"frame": light_frame, "at": datetime.now(timezone.utc).isoformat()}
                    pending.write_text(json.dumps(record), encoding="utf-8")
                    pending.replace(marker)
            if args.placement is not None:
                messages += write_placement(root / args.placement, images, work, out)
        print(f"sheet {args.out} ({len(tiles)} tiles)")
        for message in messages:
            print(message)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"gfxstills: {exc}\n")


if __name__ == "__main__":
    if os.name != "nt":
        # The engine has a session of its own, so a signal to this group misses it; leave through run()'s cleanup.
        # A signal already ignored (nohup) stays ignored.
        for name in ("SIGTERM", "SIGHUP"):
            sig = getattr(signal, name)
            if signal.getsignal(sig) is not signal.SIG_IGN:
                signal.signal(sig, lambda number, _frame: sys.exit(128 + number))
    main()

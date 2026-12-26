"""Render one project look or a portable JSON look without changing the film."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ff
import prio

CACHE = Path("tools/out/looks")
PY = [sys.executable, "-I"]
ENGINES = {"remotion.config.ts": "remotion", "scripts/hf-build.mts": "hyperframes",
           "scripts/pc-render.mts": "playcanvas"}
COMPS = {"preview": "Preview", "final": "Walkthrough", "4k": "Walkthrough4K", "meter": "Meter"}


def next_file(name, choice):
    folder = Path("review/out" if choice == "preview" else "out")
    tail = {"preview": "_preview_v{}.mp4", "final": "_master_v{}.mp4", "4k": "_v{}_master_4k.mp4"}[choice]
    pattern = re.compile(re.escape(name) + re.escape(tail).replace(r"\{\}", r"(\d+)"), re.I)
    version = max((int(m[1]) for p in folder.glob("*") if (m := pattern.fullmatch(p.name))), default=0) + 1
    return folder / (name + tail.format(version))


def inspect_command(source, flags):
    return ["node", "scripts/export-look.mts", source, "--inspect", *flags]


def inspect_look(source, flags):
    if not Path("scripts/lookFiles.mts").is_file():
        ff.fail("This project needs python tools/engine_sync.py before rendering looks.")
    result = ff.run(inspect_command(source, flags), capture_output=True, encoding="utf-8")
    return json.loads(result.stdout)


def execute(cmd):
    """Run one step in the foreground. Its output is this command's output, and so is its exit status if it fails."""
    try:
        if cmd[:2] == ["npx", "remotion"]:
            code = prio.run(ff.node_cli("@remotion/cli", "remotion") + cmd[2:], cwd=ff.ROOT, env=ff.node_env()).returncode
        else:
            code = subprocess.run(cmd, cwd=ff.ROOT).returncode
    except FileNotFoundError:
        ff.fail(f"{cmd[0]} was not found: install it and make sure it is on the PATH")
    if code:
        print(f"render_look.py: {Path(cmd[2] if cmd[1] == '-I' else cmd[1]).name} failed (exit {code})", file=sys.stderr)
        sys.exit(code if code > 0 else 128 - code)


def clear_abandoned():
    """A canceled render is killed before it can remove its work folder. Clear those a day later."""
    for old in CACHE.glob(".work-*"):
        if old.is_dir() and not old.is_symlink() and time.time() - old.stat().st_mtime > 86400:
            shutil.rmtree(old, ignore_errors=True)


def render_command(engine, choice, out, inputs):
    if engine == "remotion":
        crf = {"preview": "20", "final": "12", "4k": "10", "meter": "12"}[choice]
        cmd = ["npx", "remotion", "render", COMPS[choice], out, "--props=" + inputs, "--codec=h264", "--crf=" + crf]
        if choice in ("final", "4k"):
            cmd.append("--image-format=png")
        if choice == "4k":
            cmd.append("--color-space=bt709")
        return cmd
    tool = "tools/hf_render.py" if engine == "hyperframes" else "tools/pc_render.py"
    flags = {"preview": ["--res", "preview", "--mode", "meter", "--crf", "20"],
             "final": [], "4k": ["--res", "4K", "--crf", "10"],
             "meter": ["--res", "meter", "--mode", "meter", "--debug-opts", "noFx=true"]}
    return [*PY, tool, "--out", out, "--track", inputs, *flags[choice]]


def cache_stamp(key, data):
    # Bind the engine key to this exact exposure, even if two renders publish concurrently.
    return key + " " + hashlib.sha256(data).hexdigest()


def cached_exposure(path, stamp, key):
    try:
        data = path.read_bytes()
        if stamp.read_text(encoding="utf-8") == cache_stamp(key, data):
            exposure = json.loads(data)
            if isinstance(exposure.get("ev"), list) and exposure["ev"]:
                return exposure
    except (OSError, ValueError, AttributeError):
        pass
    return None


def main(argv=None, *, run=execute, resolve=inspect_look):
    ff.start()
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("source", metavar="id-or-file")
    parser.add_argument("--choice", choices=("preview", "final", "4k"), default="final")
    when = parser.add_mutually_exclusive_group()
    when.add_argument("--held", action="store_true")
    when.add_argument("--at", metavar="SECONDS-OR-NAME")
    parser.add_argument("--moment", metavar="NAME=SECONDS")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    engine = next((v for k, v in ENGINES.items() if Path(k).is_file()), None)
    if not engine:
        parser.error("Expected a Remotion, HyperFrames or PlayCanvas project.")
    name = Path(args.source).stem if args.source.endswith(".json") else args.source
    if not re.fullmatch("[a-z0-9][a-z0-9-]{0,63}", name):
        parser.error("Use a look id or a JSON file named after its id.")
    if args.moment is not None:
        if args.held or not re.fullmatch(r"[^=\s]+=.+", args.moment):
            parser.error("Use --moment name=seconds without --held.")
        if args.at is None:
            args.at = args.moment.split("=")[0]
    flags = ["--held"] if args.held else []
    if args.at is not None:
        flags.extend(["--at", args.at])
    if args.moment is not None:
        flags.extend(["--moment", args.moment])
    out = args.out or next_file(ff.NAME + "_" + name, args.choice)
    if out.suffix.lower() != ".mp4" or os.path.lexists(out):
        parser.error(f"Choose a new .mp4 output. Cannot write {out}.")

    dry = args.dry_run
    if dry:
        run = lambda cmd: print(subprocess.list2cmdline(cmd))
        run(inspect_command(args.source, flags))
        look, key = {}, None
    else:
        checked = resolve(args.source, flags)
        look, key = checked["look"], checked["key"]
        if engine not in look["engines"]:
            parser.error(f"Look {name} cannot render with {engine}. Choose from {', '.join(look['engines'])}.")
        if engine == "remotion":  # the other engines export a track, which prints it
            for line in look["report"]:
                print(line)
        out.parent.mkdir(parents=True, exist_ok=True)
        CACHE.mkdir(parents=True, exist_ok=True)
        clear_abandoned()

    exposure = CACHE / (name + ".exposure.json")
    stamp = CACHE / (name + ".exposure.key")

    def render(choice, target, work, gains=None):
        if engine == "remotion":
            inputs = work / (choice + ".props.json")
            props = {"look": dict(look), "withAudio": False}
            if choice == "meter":
                props["debug"] = {"noFx": True}
            elif gains is not None:
                props["look"]["exposure"] = gains
            if not dry:
                inputs.write_text(json.dumps(props), encoding="utf-8")
        else:
            inputs = work / (choice + ".track.json")
            cmd = ["node", "scripts/export-track.mts", "--look", args.source, *flags, "--out", str(inputs)]
            if gains is not None:
                cmd.extend(["--exposure", str(work / "exposure.json")])
            run(cmd)
        run(render_command(engine, choice, str(target), str(inputs)))

    if dry:
        work = CACHE / (name + ".temporary")
        print("Only if the background needs metering and no matching exposure is cached:")
        render("meter", work / "meter.mp4", work)
        run([*PY, "tools/exposure.py", str(work / "meter.mp4"), str(work / "exposure.json")])
        print("When using the film's exposure:")
        render(args.choice, out, work)
        print("With the look's cached or newly metered exposure:")
        render(args.choice, out, work, {})
        return

    # review/src/renderRunner.mts reads the two "look:" lines, so a metering pass does not count as film progress.
    with tempfile.TemporaryDirectory(prefix=".work-", dir=CACHE) as tmp:
        work = Path(tmp)
        gains = None
        if look["needsMetering"]:
            gains = cached_exposure(exposure, stamp, key)
            local = work / "exposure.json"
            if gains is None:
                print("look: metering")
                meter = work / "meter.mp4"
                render("meter", meter, work)
                run([*PY, "tools/exposure.py", str(meter), str(local)])
                data = local.read_bytes()
                gains = json.loads(data)
                # Replace links, never write through a link into the film's exposure.
                stamp.unlink(missing_ok=True)
                local.replace(exposure)
                (work / "key").write_text(cache_stamp(key, data), encoding="utf-8")
                (work / "key").replace(stamp)
            local.write_text(json.dumps(gains), encoding="utf-8")
        # Write in place, as the film's own render does: the window removes a canceled render's partial file by its name.
        print("look: rendering")
        render(args.choice, out, work, gains)
        print(out)


if __name__ == "__main__":
    main()

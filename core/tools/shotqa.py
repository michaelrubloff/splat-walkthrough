"""The checks every rendered file gets, in one call with one verdict: the skill's vidqa.py, the pop check, a contact
sheet with one tile per second, and full-size stills at the times you name.

It runs the existing tools as they are (the skill's tools/vidqa.py, tools/popcheck.py, tools/vsheet.py) and changes
none of their thresholds. Everything they print is shown, a check that fails makes this fail (exit code 1), and
every check runs even when an earlier one failed. It cannot look for you: it ends with the list of images you still
have to open before anything is sent.

usage: python -I tools/shotqa.py <video> [--stills 0,3.5] [--from s] [--to s] [--skill <folder>] [-- <vidqa options>]

  --stills      seconds, comma-separated: a full-size PNG of the frame at each (the frames you must judge at full
                size, e.g. the first frame and the one where the subject is largest)
  --from, --to  seconds: the stretch the pop check and the contact sheet cover (default: the whole file)
  --skill       the skill folder, if this project cannot find it (it looks at .forked_from, then at
                ~/.claude/skills/splat-walkthrough)
  -- ...        everything after `--` goes to vidqa.py unchanged, e.g. `-- --no-audio-ok`, `-- --max-mib 30
                --no-audio-ok`, `-- --ref out/<name>_master_v<N>.mp4 --frames <N>`. Nothing is added for you: a file
                without sound fails vidqa unless you say `--no-audio-ok`, as when vidqa is run by itself.

Images go to tools/out/shotqa/. The sheet is 1600 px wide (5 tiles of 320 px).

Not covered: people frozen in the capture ([frozen-people]). That check projects each person into every frame of
the walk and has no tool yet; a contact sheet is not that check.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join("tools", "out", "shotqa")


def find_skill(given):
    """The skill folder that holds tools/vidqa.py: the one given, else the one this project was made from
    (.forked_from's first line is <skill>/core, or another project to follow), else the usual install place.
    Returns (folder or None, whether it is the usual install place because neither of the others had vidqa)."""
    cands = [given] if given else []
    root = ff.ROOT
    for _ in range(5):
        try:
            with open(os.path.join(root, ".forked_from"), encoding="utf-8") as f:
                src = f.readline().strip().rstrip("/\\")
        except OSError:
            break
        if os.path.basename(src) == "core":
            cands.append(os.path.dirname(src))
            break
        root = src
    installed = os.path.join(os.path.expanduser("~"), ".claude", "skills", "splat-walkthrough")
    for i, c in enumerate(cands + [installed]):
        if os.path.isfile(os.path.join(c, "tools", "vidqa.py")):
            return c, i == len(cands)
    return None, False


def child(name, args, header=None):
    """Run one check, show all it printed, and return (name, exit code, number of WARN lines)."""
    print(f"--- {header or name}")
    try:
        r = subprocess.run([str(a) for a in args], cwd=ff.ROOT, capture_output=True, text=True, errors="replace")
        text, code = (r.stdout or "") + (r.stderr or ""), r.returncode
    except OSError as e:
        text, code = f"could not start: {e}", 1
    text = text.strip()
    if text:
        print("\n".join("    " + line for line in text.splitlines()))
    return name, code, sum(1 for line in text.splitlines() if line.startswith("WARN"))


argv = sys.argv[1:]
vidqa_args = []
if "--" in argv:
    i = argv.index("--")
    argv, vidqa_args = argv[:i], argv[i + 1:]
ap = ff.parser(__doc__)
ap.add_argument("video")
ap.add_argument("--stills", default="")
ap.add_argument("--from", dest="t0", type=float)
ap.add_argument("--to", dest="t1", type=float)
ap.add_argument("--skill")
a = ap.parse_args(argv)
ff.start()
try:
    sys.stdout.reconfigure(errors="replace")
except (AttributeError, ValueError):
    pass
try:
    times = [float(t) for t in a.stills.split(",") if t.strip()]
except ValueError:
    ff.fail("--stills takes seconds separated by commas, e.g. --stills 0,3.5")
if not os.path.isfile(a.video):
    ff.fail(f"{a.video} is not a file (paths are relative to the project folder, {ff.ROOT})")

os.makedirs(OUT, exist_ok=True)
stem = os.path.splitext(os.path.basename(a.video))[0]
py = [sys.executable, "-I"]
look, results = [], []

# 1. the skill's vidqa.py, with the options given after `--` and nothing else
skill, fell_back = find_skill(a.skill)
if skill is None:
    print("--- vidqa\n    tools/vidqa.py was not found: pass --skill <the skill folder>")
    results.append(("vidqa", 1, 0))
else:
    crops = None
    if "--ref" in vidqa_args and "--crops" not in vidqa_args:  # only where the crops of the dips are saved
        crops = os.path.join(OUT, stem + "_dips.png")
        vidqa_args += ["--crops", crops]
    elif "--crops" in vidqa_args[:-1]:
        crops = vidqa_args[vidqa_args.index("--crops") + 1]
    if crops and os.path.isfile(crops):
        os.remove(crops)  # a file from an earlier run is not this run's
    vidqa = os.path.join(skill, "tools", "vidqa.py")
    header = f"vidqa ({vidqa.replace(os.sep, '/')})"  # say which skill copy ran
    if fell_back:
        header += ("\n    note: neither --skill nor .forked_from leads to a skill copy with tools/vidqa.py; "
                   "this is the installed one")
    results.append(child("vidqa", py + [vidqa, a.video] + vidqa_args, header))
    if crops and os.path.isfile(crops):
        look.append((crops, "crops of the frames furthest from the reference: a hole, a real change, or finer detail?"))

# 2. the pop check
span = (["--from", a.t0] if a.t0 is not None else []) + (["--to", a.t1] if a.t1 is not None else [])
results.append(child("popcheck", py + [os.path.join(HERE, "popcheck.py"), a.video] + span))

# 3. the contact sheet: one tile per second, ~1600 px wide (5x320 landscape, 6x260 square/4:5, 7x220 vertical)
sheet = os.path.join(OUT, stem + "_sheet.png")
if os.path.isfile(sheet):
    os.remove(sheet)
t0 = a.t0 if a.t0 is not None else 0.0
t1 = a.t1 if a.t1 is not None else 1e9
vw, vh = ff.video_size(a.video)
cols, tw = (5, 320) if vw > vh * 1.25 else (7, 220) if vh >= vw * 1.5 else (6, 260)
name, code, warns = child("sheet", py + [os.path.join(HERE, "vsheet.py"), a.video, sheet, 1.0, t0, t1, cols, tw])
if code == 0 and not os.path.isfile(sheet):
    print("    no sheet was written")
    code = 1
results.append((name, code, warns))
if os.path.isfile(sheet):
    look.append((sheet, "one tile per second: framing, exposure, anything that should not be there"))

# 4. full-size stills at the times asked for
if times:
    print("--- stills")
    dur, bad = ff.duration(a.video), 0
    for t in times:
        png = os.path.join(OUT, f"{stem}_t{t:07.3f}.png")
        if os.path.isfile(png):
            os.remove(png)
        r = None
        if 0 <= t < dur:
            r = subprocess.run([ff.FFMPEG, "-y", "-loglevel", "error", "-ss", ff.num(t), "-i", a.video,
                                "-frames:v", "1", png], cwd=ff.ROOT, capture_output=True, text=True, errors="replace")
        if r is not None and r.returncode == 0 and os.path.isfile(png):
            print(f"    {t:g} s -> {png.replace(os.sep, '/')}")
            look.append((png, f"full size, {t:g} s"))
        else:
            bad += 1
            why = (r.stderr.strip().splitlines() or ["no frame written"])[-1] if r is not None else \
                f"outside the file (0 to {dur:.2f} s)"
            print(f"    {t:g} s: no still ({why})")
    results.append(("stills", 1 if bad else 0, 0))

failed = [n for n, code, _ in results if code != 0]
print(f"\nshotqa  {a.video}")
for n, code, warns in results:
    note = f"exit {code}" + (f", {warns} WARN (read them above)" if warns else "")
    print(f"  {'FAIL' if code else 'PASS'}  {n:<8}  {note}")
print(f"{'FAIL' if failed else 'PASS'}  {a.video}" + (f"  (failed: {', '.join(failed)})" if failed else ""))
print("\nYou still have to LOOK at these before anything is sent; no check above judges what is in the picture:")
for path, what in look:
    print(f"  {path.replace(os.sep, '/')}   ({what})")
if not look:
    print("  (no image was written: make the sheet by hand with tools/vsheet.py)")
print("Not covered here: people frozen in the capture. If the user said they stay out, the projection check and its\n"
      "full-size crops are still required [frozen-people].")
sys.exit(1 if failed else 0)

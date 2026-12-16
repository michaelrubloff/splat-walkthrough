"""Measurements and versioned scan repairs for a reviewer investigating a walkthrough."""
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import uuid

import numpy as np
from pydantic import StrictFloat

from . import config, knowledge, proc, workspace
from .app import tool
from .result import check, result


def _file(value, project=None, suffix=None):
    path = Path(value)
    if not path.is_absolute():
        if project is None:
            raise ValueError("Give the full path to an existing file.")
        path = (project / path).resolve()
        if not path.is_relative_to(project):
            raise ValueError("Use a file in the project or give its full path.")
    if not path.is_file() or (suffix and path.suffix.lower() != suffix):
        raise ValueError(f"Choose an existing {suffix or 'media'} file.")
    return path.resolve()


def _job(name, handler, project=None, **args):
    from .background import start_action
    folder = project or workspace.root()
    folder.mkdir(parents=True, exist_ok=True)
    return start_action(name, folder, handler, **args)


def _project():
    project = workspace.current()
    if not project:
        raise ValueError("Call open_project for the walk that produced this film.")
    return project


def _run(project, script, *args, require_success=True):
    """Capture full stdout in jobs: a depth profile can exceed proc.run's interactive tail."""
    repo = Path(config.load()["repo"])
    path = repo / ("tools/vidqa.py" if script == "vidqa" else f"core/tools/{script}.py")
    local = project / "tools" / f"{script}.py"
    # Finished-film measurements depend only on the video and the checkout's analysis tools.
    if script not in ("vidqa", "dupes", "popcheck", "clipcheck") and local.is_file():
        path = local
    cmd = proc.python_cmd(path, *args)
    p = subprocess.run(cmd, cwd=project, env=proc.child_env(), stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    if require_success and p.returncode:
        detail = p.stdout.strip().splitlines()
        raise ValueError(f"{script} could not complete: {detail[-1][:300] if detail else 'tool exited without output'}")
    return p


@tool("doctor")
def diagnose(words: str) -> str:
    """Match the reviewer's words to up to three tests in the diagnosis table."""
    rows = knowledge.diagnose_words(words)
    if not rows:
        return result(False, "No measured complaint matches those words.",
                      "Call diagnose with what is visible or audible and which file was watched.")
    first = rows[0]
    if not first["can_measure"]:
        action = f"Call look with frame:<n> at the reported time (seconds times 30) and inspect this: {first['first_test']}."
    else:
        tag = first["tag"]
        target = {"[reflections]": "find_blotch", "[distance]": "measure_softness", "[focus]": "measure_softness",
                  "[review-1080]": "measure_softness"}.get(tag, "measure_video")
        action = f"Call {target} to investigate the complaint."
    # Preserve the first recommendation when verbose table rows exceed the message budget.
    while len(rows) > 1 and len(json.dumps(rows)) + len(action) > 1650:
        rows.pop()
    return result(True, f"Matched {len(rows)} possible causes.", action, rows=rows)


def _stats(project, scan_path, timeout=3600):
    from .project_job import prepare_scan
    if Path(scan_path).suffix.lower() == ".spz":
        scan_path = prepare_scan(Path(scan_path), project, False)
    repo = Path(config.load()["repo"])
    r = proc.run(proc.python_cmd(repo / "core/tools/plystats.py", scan_path, "--json"), project, timeout)
    if r.code:
        raise ValueError("Scan statistics failed: " + r.out.strip().splitlines()[-1][:220])
    data = json.loads(r.out)
    n = data["splats"]
    too_big = n > 12_000_000
    c = check("splats beside the model", "WARN" if too_big else "PASS", n, 12_000_000, "[concurrency]",
              "Use one render worker and check available GPU memory." if too_big else None)
    return result(True, f"The scan contains {n:,} splats.",
                  "Call report_card to measure room dimensions and viewing distance.", [c], **data)


@tool("doctor")
def scan_stats(scan_path: str) -> str:
    """Measure opaque-splat bounds, color range and scale distribution in a PLY or SPZ."""
    path = Path(scan_path)
    if not path.is_absolute() or path.suffix.lower() not in (".ply", ".spz") or not path.is_file():
        raise ValueError("Supply an absolute PLY or SPZ file path.")
    path = path.resolve()
    root = workspace.root()
    root.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() == ".spz" or path.stat().st_size > 8 * 1024 * 1024:
        return _job("scan_stats", _stats, root, scan_path=str(path))
    return _stats(root, str(path), timeout=12)


def distance_note(worst: dict, room: dict) -> str:
    distance = worst["near_limit_m"]
    if distance > max(room["length_m"], room["width_m"]):
        return (f"{worst['id']} is the sparsest surface: its splats stay visible at any distance inside this scan "
                f"(sharp only from {distance:.2f} m, farther than the scan allows).")
    return f"Most likely to smear up close: {worst['id']}. Keep the camera at least {distance:.2f} m away."


def _report(project, scan_path, ceiling_height_m, longest_wall_m=None, size=None):
    from . import survey
    from .project_job import prepare_scan

    parent = workspace.root()
    original = Path(scan_path)
    scan = prepare_scan(original, parent, original.drive.lower() != parent.drive.lower())
    name = "report-" + uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        cfg = config.load()
        p = proc.run(proc.python_cmd(Path(cfg["repo"]) / "tools/new_scan.py", "--engine", "hyperframes",
                     "--name", name, "--ply", scan, "--parent", temp), parent, 120)
        if p.code:
            raise ValueError("Could not make the survey project: " + p.out[-220:])
        folder = Path(temp) / name
        workspace.set_state(folder, project=True, engine="hyperframes")
        measured = survey.run(folder, ceiling_height_m or None, longest_wall_m, size=size)
        source = ("supplied ceiling height" if ceiling_height_m else "supplied longest wall" if longest_wall_m
                  else "as captured" if size == "as captured" else "assumed 2.6 m ceiling")
        for row in measured.get("checks", []):
            if row["name"] == "scale-assumed":
                row["fix"] = "Call report_card with ceiling_height_m, longest_wall_m or size 'as captured' for metres."
        room, candidates = measured["room"], measured["candidates"]
        notes = ["# Scan report card", "", f"Length: {room['length_m']:.2f} m",
                 f"Width: {room['width_m']:.2f} m", f"Height: {room['height_m']:.2f} m",
                 f"Floor slope: {room['floor_slope_deg']:.2f} degrees",
                 "Scale source: " + source,
                 "", "## Candidate viewing distances", "",
                 "| Candidate | Feature | Distance to avoid smear |", "|---|---|---:|"]
        for candidate in candidates:
            notes.append(f"| {candidate['id']} | {candidate['colour']} {candidate['kind']} | "
                         f"{candidate['near_limit_m']:.2f} m |")
        if candidates:
            worst = max(candidates, key=lambda c: c['near_limit_m'])
            note = distance_note(worst, room)
        else:
            note = "No candidate met the survey thresholds; smear distance is unknown."
        notes.extend(["", note])
        (folder / "out/report_card.md").write_text("\n".join(notes) + "\n", encoding="utf-8", newline="\n")
        destination = parent / name
        folder.rename(destination)
    return result(True, f"Measured a {room['length_m']:.2f} by {room['width_m']:.2f} by {room['height_m']:.2f} m extent "
                  f"({source}) and {len(candidates)} "
                  f"candidate views. {note}",
                  "Call scan_stats to inspect color and scale distributions.",
                  measured.get("checks", []), report=str(destination / "out/report_card.md"))


@tool("doctor")
def report_card(scan_path: str, ceiling_height_m: StrictFloat = 0, longest_wall_m: StrictFloat | None = None,
                size: str | None = None) -> str:
    """Report scan extents using ceiling_height_m, longest_wall_m or size 'as captured' for metres.
    With no measurement or size, assume a 2.6 m ceiling."""
    from . import survey
    size, _ = survey.validate_size(ceiling_height_m or None, longest_wall_m, size)
    path = _file(scan_path)
    if path.suffix.lower() not in (".ply", ".spz"):
        raise ValueError("Choose a PLY or SPZ scan.")
    return _job("report_card", _report, scan_path=str(path), ceiling_height_m=ceiling_height_m,
                longest_wall_m=longest_wall_m, size=size)


def _video_check(project, video, reference="", ranges="", compare=False):
    cmd = [video, "--no-audio-ok"]
    if reference:
        cmd.extend(["--ref", reference])
    if compare:
        cmd.extend(["--psnr-min", "40"])
    if ranges:
        cmd.extend(["--expect", ranges])
    p = _run(project, "vidqa", *cmd, require_success=False)
    rows = re.findall(r"^(PASS|WARN|FAIL)\s+(\w+)\s+(.+)$", p.stdout, re.M)
    failures = [r for r in rows if r[0] == "FAIL"]
    status = "FAIL" if p.returncode or failures else "WARN" if any(r[0] == "WARN" for r in rows) else "PASS"
    chosen = (next((r for r in rows if r[1] == "ref"), None) if compare else None)
    messages = [r[2].strip()[:130] for r in failures[:2]]
    if chosen:
        messages.append(chosen[2].strip()[:180])
    if not messages:
        messages = [f"{len(rows)} checks, {sum(r[0] == 'WARN' for r in rows)} warnings" if rows and not p.returncode
                    else p.stdout.strip().splitlines()[-1][:150]]
    return check("comparison" if compare else "vidqa", status, " / ".join(messages),
                 "40 dB outside expected ranges" if compare else "delivery checks", "[versions]" if compare else "[tags]",
                 "Inspect the failing check and render a corrected version." if status == "FAIL" else None)


def _measure_video(project, video, reference):
    qa = _video_check(project, video, reference)
    dupes = _run(project, "dupes", video)
    repeated = int(re.search(r"duplicated frames: (\d+)", dupes.stdout)[1])
    pops = _run(project, "popcheck", video, require_success=False)
    counts = re.search(r"pops: (\d+); near-black frames: (\[[^\]]*\])", pops.stdout)
    pop_value = f"{counts[1]} pops, near-black {counts[2]}" if counts else pops.stdout.strip().splitlines()[-1][:120]
    exposure = _run(project, "clipcheck", video)
    warm = re.search(r"warm-clipped: (\d+) of (\d+); max warm clip ([\d.]+)% at ([\d.]+)s", exposure.stdout)
    checks = [qa, check("dupes", "WARN" if repeated else "PASS", repeated, 0, "[versions]"),
              check("pops", "FAIL" if pops.returncode else "PASS", pop_value, "0 pops or near-black frames",
                    "[portal-through]", "Call look on the reported frames." if pops.returncode else None),
              check("exposure", "WARN" if int(warm[1]) else "PASS",
                    f"{warm[1]}/{warm[2]} frames; max {warm[3]}% at {warm[4]} s",
                    "0.5% warm-clipped pixels", "[exposure]")]
    return result(not any(c["status"] == "FAIL" for c in checks), "Measured delivery, motion and highlight clipping.",
                  "Call look on the reported frame or lesson for a failing check.", checks)


@tool("doctor")
def measure_video(video: str, reference: str = "") -> str:
    """Measure a finished file for delivery defects, duplicates, pops and clipped highlights."""
    project = workspace.current()
    return _job("measure_video", _measure_video, project, video=str(_file(video, project)),
                reference=str(_file(reference, project)) if reference else "")


def _softness(project, at_s=None):
    _run(project, "focuscheck", "--band", "0.2")
    out = project / "tools/out"
    sigma = np.array(json.loads((out / "focus_center.json").read_text())["sigma"])
    fps = json.loads((out / "timeline.json").read_text())["fps"]
    if len(sigma) == 0 or not np.isfinite(sigma).all():
        raise ValueError("Export a timeline with measured center focus and try again.")
    worst = np.argsort(-sigma)[:5]
    checks = [check("center blur", "WARN" if sigma[worst[0]] > 2 else "PASS", float(sigma[worst[0]]),
                    "2 px at 1080p", "[focus]")]
    softest = [dict(frame=int(i), seconds=round(i / fps, 2), pixels=float(sigma[i])) for i in worst]
    if at_s is None:
        return result(True, "Measured center blur along the walk.", f"Call look with frame:{worst[0]}.", checks,
                      softest=softest)
    last = len(sigma) - 1
    frame = round(at_s * fps)
    if not 0 <= frame <= last:
        raise ValueError(f"Choose at_s between 0 and {last / fps:.2f}.")
    near = [f"frame:{i}" for i in (frame - 1, frame + 1) if 0 <= i <= last]
    return result(True, f"Center blur is {round(float(sigma[frame]), 2)} px at {round(frame / fps, 2)} s. "
                        f"The softest moment is {round(softest[0]['pixels'], 2)} px at {softest[0]['seconds']} s.",
                  f"Call look with frame:{frame}, then {' and '.join(near)}.", checks, softest=softest,
                  at=dict(frame=frame, seconds=round(frame / fps, 2), pixels=float(sigma[frame])))


@tool("doctor", engine=True, scans=True)
def measure_softness(at_s: float | None = None) -> str:
    """List the softest times in the open walk. With at_s, also give the center blur at the viewer's time."""
    if at_s is not None and (isinstance(at_s, bool) or not isinstance(at_s, (int, float)) or at_s < 0):
        return result(False, "Give at_s as the film time in seconds.", "Correct at_s and call measure_softness.")
    return _job("measure_softness", _softness, _project(), at_s=at_s)


def _patch_args(project, frame, box, video):
    timeline = project / "tools/out/timeline.json"
    if not timeline.is_file():
        raise ValueError("Export the walk timeline before measuring a frame.")
    tl = json.loads(timeline.read_text(encoding="utf-8"))
    if not 0 <= frame < len(tl["perFrame"]):
        raise ValueError("Choose a frame inside the exported walk timeline.")
    w, h = tl.get("size", [1920, 1080])
    if not re.fullmatch(r"\d+,\d+,\d+,\d+", box):
        raise ValueError("Give the box as x0,y0,x1,y1 in half-resolution pixels.")
    x0, y0, x1, y1 = map(int, box.split(","))
    if not (0 <= x0 < x1 <= w // 2 and 0 <= y0 < y1 <= h // 2):
        raise ValueError(f"Give a non-empty box inside {w//2} by {h//2} pixels.")
    if video:
        return _file(video, project)
    movies = (project / "out").glob(f"{project.name}_master_v*.mp4")
    movie = max(movies, key=lambda p:p.stat().st_mtime_ns, default=None)
    if not movie:
        raise ValueError("Supply the master matching this timeline or call render_master first.")
    return movie


def _bins(section):
    rows = [s.split() for s in section.splitlines() if re.match(r"^\s*[\d.]+\s+\d+\s+[\d.]+", s)]
    return [(float(r[0]), int(r[1]), float(r[2]), float(r[6].rstrip("%")) / 100) for r in rows]


def layer_depths(patch, ring):
    """Estimate depths from 5 cm bins, discounting background shared with the surrounding ring."""
    if not patch or not ring:
        raise ValueError("Insufficient populated bins")
    # Sparse stray splats must not establish the depth of the surrounding surface.
    support = max(20, .05 * max(n for _, n, _, _ in ring))
    surface = next(d + .025 for d, n, _, _ in ring if n >= support)
    # A distinct, mostly white layer in front occludes later projected splats. Counting
    # those later splats equally can assign a foreground floater to the background.
    foreground = [(d, n * op * wh) for d, n, op, wh in patch if d + .05 < surface - .10 and wh >= .5]
    ring_white = {round(d, 2): wh for d, _, _, wh in ring}
    weighted = foreground or [(d, n * op * max(0, wh - ring_white.get(round(d, 2), 0)))
                               for d, n, op, wh in patch]
    weights = np.array([w for _, w in weighted])
    if weights.sum() <= 0:
        raise ValueError("No excess bright layer in the mask")
    i = np.searchsorted(np.cumsum(weights), weights.sum() / 2)
    return weighted[i][0] + .025, surface


def _blotch(project, frame, box, video):
    movie = _patch_args(project, frame, box, video)
    p = _run(project, "blotch", frame, box, movie, require_success=False)
    if p.returncode or "around it:" not in p.stdout:
        return result(False, "The box has insufficient patch or surrounding surface samples.",
                      "Call find_blotch with a box enclosing the white patch and nearby colored surface.")
    patch, ring = p.stdout.split("around it:", 1)
    try:
        white, surface = layer_depths(_bins(patch), _bins(ring))
    except ValueError:
        return result(False, "Too few bright splats support a depth verdict.",
                      "Call look on the frame and try find_blotch on a better-covered view.")
    offset = round(white - surface, 3)
    if abs(offset) <= .10:
        verdict = "The bright splats lie on the surface, consistent with a baked highlight."
    elif offset < 0:
        verdict = "The bright floaters lie in front of the surrounding surface."
    else:
        verdict = "The bright splats lie behind the surrounding surface."
    return result(True, verdict, "Call patch_blotch only after confirming the box on the matching master.",
                  white_depth_m=round(white, 3), surface_depth_m=surface, offset_m=offset)


@tool("doctor", engine=True, scans=True)
def find_blotch(frame: int, box: str, video: str = "") -> str:
    """Locate the bright patch relative to its surrounding surface using camera depth."""
    return _job("find_blotch", _blotch, _project(), frame=frame, box=box, video=video)


def _repair(project, frame, box, video):
    movie = _patch_args(project, frame, box, video)
    scene_path = project / "src/scene.json"
    scene = json.loads(scene_path.read_text(encoding="utf-8"))
    if scene.get("places"):
        raise ValueError("Open a single-place project to repair this scan.")
    public = project / "public/scene.ply"
    if not public.samefile(scene["ply"]):
        raise ValueError("Relink the project to the capture used for this timeline first.")
    # Isolate the new patch from older views and any cached splats. The core writer
    # derives its destination from scene.json, so point it at a private hard link.
    repairs = project / "out/repairs"
    repairs.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=repairs) as temp:
        scratch = Path(temp)
        for path in ("src", "tools/out"):
            (scratch / path).mkdir(parents=True)
        for name in ("scene", "blotch", "patchsplats", "reflections"):
            shutil.copyfile(project / f"tools/{name}.py", scratch / f"tools/{name}.py")
        shutil.copyfile(project / "tools/out/timeline.json", scratch / "tools/out/timeline.json")
        src = scratch / "source.ply"
        src.hardlink_to(public)
        config.write_json(scratch / "src/scene.json", {**scene, "ply": str(src)})
        _run(scratch, "patchsplats", frame, box, movie)
        patch = next((scratch / "tools/out/patches").glob("*.npz"))
        with np.load(patch) as data:
            recolored = len(np.unique(data["idx"]))
            if not recolored or not np.isfinite(data["surface"]).all():
                raise ValueError("No usable white contributors and surface color. Select another box or frame.")
        _run(scratch, "reflections", "--write")
        clean = scratch / "source_clean.ply"
        def vertex_count(path):
            with path.open("rb") as f:
                header = f.read(65536).split(b"end_header", 1)[0]
            return int(re.search(rb"(?m)^element vertex (\d+)", header)[1])
        before, after = vertex_count(src), vertex_count(clean)
        if before != after or clean.stat().st_size != src.stat().st_size:
            raise ValueError("The clean copy did not preserve the scan's splat count and size.")
        saved = repairs / (uuid.uuid4().hex + "_clean.ply")
        clean.rename(saved)
        link = scratch / "next.ply"
        link.hardlink_to(saved)
        # Keep both readers on the same stable pathname; one atomic link swap
        # changes the source for Python measurements and the renderer together.
        config.write_json(scene_path, {**scene, "ply": str(public)})
        (project / "tools/out/splats.npy").unlink(missing_ok=True)
        link.replace(public)
    workspace.set_state(project, preview=False, master=False, mix=False)
    return result(True, f"Recolored {recolored} splats in a new scan version.",
                  "Call render_preview and render_master, then compare_videos against the approved master.",
                  clean_ply=str(saved), before_count=before, after_count=after, recolored=recolored)


@tool("doctor", engine=True, scans=True)
def patch_blotch(frame: int, box: str, video: str = "") -> str:
    """Recolor the patch's white contributors in a new PLY and relink this project."""
    return _job("patch_blotch", _repair, _project(), frame=frame, box=box, video=video)


def _compare(project, before, after, ranges):
    comparison = _video_check(project, after, before, ranges, compare=True)
    return result(comparison["status"] != "FAIL", "Compared matching frames against the approved cut.",
                  "Call look on a reported frame or report the comparison to the viewer.", [comparison])


@tool("doctor")
def compare_videos(before: str, after: str, expect_s: str = "") -> str:
    """Check for frame changes outside the intended time ranges at a 40 dB threshold."""
    project = workspace.current()
    if expect_s:
        number = r"(?:\d+(?:\.\d*)?|\.\d+)"
        for span in expect_s.split(","):
            match = re.fullmatch(f"({number})-({number})", span.strip())
            if not match or float(match[1]) >= float(match[2]):
                raise ValueError("Use increasing time ranges in seconds, such as 2-3.5,8-9.")
    return _job("compare_videos", _compare, project, before=str(_file(before, project)),
                after=str(_file(after, project)), ranges=expect_s)

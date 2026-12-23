import io
import json
import math
from pathlib import Path
import re
import sys
import tempfile
import time
import uuid

from mcp.types import ImageContent, TextContent
from PIL import Image, ImageOps
import base64

from . import config, jobs, knowledge, maintenance, proc, workspace
from .app import tool
from .result import check, result

STATUS_WAIT_S = 45


def _page(text, page, tool_name):
    # Budget for JSON escapes even in code snippets and non-ASCII prose.
    pieces, part = [], ""
    for char in text:
        if len(json.dumps(part + char)) > 1450:
            pieces.append(part)
            part = ""
        part += char
    pieces.append(part)
    if not 1 <= page <= len(pieces):
        raise ValueError(f"Choose a page from 1 to {len(pieces)}.")
    next_step = (f"Call {tool_name} with page {page + 1}." if page < len(pieces)
                 else "Follow the steps in the text.")
    return result(True, f"Page {page} of {len(pieces)}.", next_step, text=pieces[page - 1])


@tool("shared")
def how_to(entry: str, page: int = 1) -> str:
    """Read the selected entry's local instructions, one page at a time."""
    return _page(knowledge.how_to(entry), page, "how_to")


@tool("shared")
def lesson(tag: str, page: int = 1) -> str:
    """Read the lesson for a check's tag."""
    return _page(knowledge.lesson(tag), page, "lesson")


@tool("shared")
def list_projects() -> str:
    """List available walkthrough projects in the configured workspace."""
    names = workspace.projects()
    return result(True, f"Found {len(names)} projects.", "Call open_project or start_project.", projects=names)


@tool("shared")
def open_project(name: str = "") -> str:
    """Select an existing project, or omit its name to browse and start projects."""
    if not name:
        return result(True, "Choose a workspace project.", "Call open_project with its name or call start_project.",
                      projects=workspace.projects())
    project = workspace.named(name)
    if not workspace.state(project).get("project") and not (project / "src/scene.json").is_file():
        return result(False, "Project is unavailable.", "Call list_projects.")
    checks = maintenance.relink_scans(project)
    outdated = maintenance.engine_warning(project, checks)
    if outdated:
        checks.append(outdated)
    workspace.select(project)
    if not workspace.state(project):
        workspace.set_state(project, project=True)
    return result(True, f"Opened {name}.", maintenance.UPDATE if outdated else "Call how_to for your entry.",
                  checks, state=workspace.state(project))


@tool("shared")
def update_engine() -> str:
    """Back up and update the open project's engine after the user agrees."""
    from .background import start_action
    project = workspace.current()
    if not project:
        return result(False, "There is no open project.", "Call open_project.")
    return start_action("update_engine", project, maintenance.update)


@tool("shared")
def start_project(name: str, scan_path: str, engine: str = "hyperframes", from_project: str = "",
                  copy_scan: bool = False) -> str:
    """Create and preflight a walkthrough project as a background job."""
    project = workspace.named(name)
    scan = Path(scan_path)
    if not scan.is_absolute() or scan.suffix.lower() not in (".ply", ".spz"):
        return result(False, "Supply an absolute PLY or SPZ file path.", "Call start_project with the scan path.")
    if engine not in ("hyperframes", "remotion", "playcanvas"):
        return result(False, "Unknown engine.", "Call start_project with hyperframes, remotion or playcanvas.")
    if scan.drive.lower() != project.drive.lower() and not copy_scan:
        return result(False, "The scan is on another drive.", "Call start_project with copy_scan=true.")
    if not scan.is_file():
        return result(False, "The scan does not exist.", "Correct the scan path and call start_project.")
    if scan.suffix.lower() == ".ply":
        from .project_job import header
        header(scan)
    if project.exists():
        return result(False, "That project name already exists.", "Call open_project or start_project with a new name.")
    source = ""
    checks = []
    if from_project:
        source = workspace.named(Path(from_project).name)
        if (Path(from_project).is_absolute() and Path(from_project).resolve() != source
                or not (source / "src/scene.json").is_file()):
            return result(False, "Choose an existing workspace project as the source.", "Call list_projects.")
        checks = maintenance.relink_scans(source)
        if outdated := maintenance.engine_warning(source, checks):
            maintenance.remember_refusal(source, "start_project")
            after = (f"Ask the user whether to update the engine for {source.name}. If they agree, call open_project "
                     f"with name {source.name}, then update_engine. When it finishes, call start_project again.")
            return result(False, f"{source.name}: {outdated['name']}.", after, [{**outdated, "fix": after}, *checks])
    cfg = config.load()
    root = workspace.root()
    root.mkdir(parents=True, exist_ok=True)
    report = root / (".preflight-" + uuid.uuid4().hex + ".json")
    cmd = [sys.executable, "-I", str(Path(__file__).with_name("project_job.py")), str(config.CONFIG_FILE),
           name, str(scan), engine, str(source), "copy" if copy_scan else "link", str(report)]
    job_id = jobs.start("start_project", cmd, root, [report])
    return result(True, f"Started installation for {name}.", f"Call job_status with {job_id}.", checks, job_id=job_id)


@tool("shared")
def job_status(job_id: str) -> str:
    """Wait up to 45 seconds for a job, then give its outcome, check results and output files."""
    # Each call costs the model one of a limited number of steps, so a call waits for the job instead of
    # answering "running" at once. 45 s stays well inside the app's 120 s limit on a tool call.
    deadline = time.monotonic() + STATUS_WAIT_S
    s = jobs.status(job_id)
    while s["state"] == "running" and time.monotonic() < deadline:
        time.sleep(1.0)
        s = jobs.status(job_id)
    state = s["state"]
    brief = f"{job_id} ({s['kind']}) is {state}."
    again = f"Call {s['kind']} to start the job again."
    if state == "running":
        progress = "This is normal for surveys, installs and renders."
        if s["kind"] == "add_doorway":
            lengths = re.findall(r"^Checking doorway at [\d.]+ s\.\r?$", s.get("log_tail", ""), re.M)
            if lengths:
                progress = lengths[-1].strip()
        return result(True, brief + " " + progress,
                      f"Call job_status with {job_id} again. Each call waits up to {STATUS_WAIT_S} seconds.",
                      state=state, seconds=s["seconds"])
    if state != "lost" and s["outputs"]:
        path = Path(s["outputs"][0])
        if path.name.endswith(".result.json") and path.is_file():
            report = json.loads(path.read_text(encoding="utf-8"))
            report["state"] = state
            report["seconds"] = s["seconds"]
            report["ok"] = report["ok"] and state == "done"
            return result(**report)
    checks = []
    if s["kind"] == "start_project" and s["outputs"] and Path(s["outputs"][0]).is_file():
        report = json.loads(Path(s["outputs"][0]).read_text(encoding="utf-8"))
        if state != "done" and report.get("name"):
            name = report["name"]
            if (workspace.named(name) / maintenance.PENDING).is_file():
                again = (f"Call open_project with name {name}. Tell the user the engine install failed, "
                         "then retry it with update_engine after they fix the problem.")
        rows = report["checks"]
        checks = [c for c in rows if c["status"] == "FAIL"]
        for status in ("PASS", "WARN"):
            count = sum(c["status"] == status and c["name"] == "preflight" for c in rows)
            if count:
                checks.append(check("preflight", status, count, tag="preflight"))
        checks.extend(c for c in rows if c["name"] != "preflight" and c["status"] != "FAIL")
    if state == "lost":
        return result(False, brief, again, state=state)
    return result(state == "done", brief, "Call how_to for the next step." if state == "done" else again,
                  checks, state=state, seconds=s["seconds"], outputs=s["outputs"], log_tail=s["log_tail"][-480:])


def _newest(files):
    return max(files, key=lambda f: f.stat().st_mtime_ns, default=None)


def _review_notes(project):
    path = project / "review/notes.json"
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    return data["notes"] if isinstance(data, dict) else data


def images(project, targets):
    blocks = []
    survey = project / "perplexity_survey.json"
    ids = [c["id"] for c in json.loads(survey.read_text(encoding="utf-8"))["candidates"]] if survey.is_file() else []
    for target in targets:
        if target == "plan":
            path = project / "out/survey_plan.png"
        elif target == "sheet":
            path = _newest([*(project / "out").glob("*sheet*.png"), *(project / "tools/out").glob("*sheet*.png"),
                            *(project / "tools/out").glob("pv.png")])
        elif target in ids:
            path = project / f"out/survey_{target}.jpg"
        elif match := re.fullmatch(r"effect (\d+)", target):
            path = project / f"out/fx_stills/effect_{match[1]}.png"  # written by render_effect_stills
        elif match := re.fullmatch(r"note (\d+)", target):
            thumb = next((n.get("thumb") for n in _review_notes(project) if str(n["id"]) == match[1]), None)
            path = project / thumb if thumb else None
        elif re.fullmatch(r"frame:\d+", target):
            index = int(target[6:])
            movie = _newest((project / "out").glob("*master*.mp4")) or _newest((project / "tools/out").glob("*.mp4"))
            if not movie:
                raise ValueError("Render a preview or master before looking at a frame.")
            with tempfile.TemporaryDirectory(dir=project) as temp:
                dest = Path(temp) / "frame.jpg"
                r = proc.run([config.load()["ffmpeg"], "-v", "error", "-ss", str(index / 30), "-i", str(movie),
                              "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", str(dest)], project, 8)
                if r.code or not dest.exists():
                    raise ValueError(f"Frame {index} is unavailable.")
                raw = dest.read_bytes()
            path = None
        else:
            path = (project / target).resolve()
        if not target.startswith("frame:") or path is not None:
            if not path or not path.resolve().is_relative_to(project) or path.suffix.lower() not in (".png", ".jpg", ".jpeg") or not path.is_file():
                if not ids and (target == "plan" or re.fullmatch(r"c\d+", target)):
                    raise ValueError("This project has no survey yet, so there is no plan or candidate to look at. "
                                     "Stay in this project and call survey_scan.")
                choices = ["plan", "sheet", "frame:<number>", *ids, "an image in the project"]
                if any((project / "out/fx_stills").glob("effect_*.png")):
                    choices.append("effect <n>")
                if any(n["status"] == "open" for n in _review_notes(project)):
                    choices.append("note <id>")
                raise ValueError("Choose one of these targets: " + ", ".join(choices) + ".")
            with Image.open(path) as im:
                im = ImageOps.exif_transpose(im).convert("RGB")
                im.thumbnail((960, 960))
                buf = io.BytesIO()
                im.save(buf, format="JPEG", quality=85)
                raw = buf.getvalue()
        blocks.extend([TextContent(type="text", text=target), ImageContent(type="image", mimeType="image/jpeg",
                      data=base64.b64encode(raw).decode("ascii"))])
    return blocks


@tool("shared")
def look(target: str):
    """See a plan, subject, frame, contact sheet, effect still (effect <n>), project image or review thumbnail (note <id>)."""
    p = workspace.current()
    if not p:
        return result(False, "There is no open project.", "Call open_project.")
    blocks = images(p, [target])
    return [TextContent(type="text", text=result(True, f"Image for {target}.", "Use the image in the next entry step.")), *blocks]

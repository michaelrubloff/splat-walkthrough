"""Translate timed narration into the local voice tool's lines and subtitle groups."""
import ast
import json
import math
from pathlib import Path
import re
import tempfile
import textwrap

from . import config


def timeline(project):
    return json.loads((project / "tools/out/timeline.json").read_text(encoding="utf-8"))


def duration(tl):
    return tl["frames"] / tl["fps"]


def moments(project):
    tl = timeline(project)
    length = duration(tl)
    stops = tl.get("stops", [])
    looks = tl.get("looks", [])
    intervals = []
    def add(a, b, label):
        a, b = max(0, a), min(b, length)
        if b > a:
            intervals.append({"t0": round(a, 3), "t1": round(b, 3), "what": label})
    prev = 0
    survey = project / "perplexity_survey.json"
    names = {c["id"]: c.get("name") or c["id"] for c in json.loads(survey.read_text(encoding="utf-8"))["candidates"]} if survey.exists() else {}
    for i, s in enumerate(stops):
        add(prev, s["arr"], f"walking to stop {i}")
        add(s["arr"], s["dep"], f"at stop {i}")
        prev = s["dep"]
    add(prev, length, "walking")
    for i, k in enumerate(looks):
        end = looks[i + 1]["t"] if i + 1 < len(looks) else length
        target = k["target"]
        if re.fullmatch(r"(?:turn |departure_)\d+",target):
            add(k["t"],end,"turning")
            continue
        add(k["t"], end, "looking along the path" if target == "path" else f"looking at {names.get(target, target)}")
    return sorted(intervals, key=lambda m: (m["t0"], m["t1"]))


def validate(plan, tl):
    errors = []
    length = duration(tl)
    if not isinstance(plan, dict) or not isinstance(plan.get("lines"), list) or not plan["lines"]:
        return ["Give at least one line with start_s, end_s and text."]
    names = plan.get("names", [])
    if not isinstance(names, list) or any(not isinstance(w, str) or len(w.split()) != 1 for w in names):
        errors.append("Give names as a list of confirmed proper-name words.")
    voice = plan.get("voice", "af_heart")
    if not isinstance(voice, str) or not re.fullmatch(r"[a-z]{2}_[a-z0-9_]+", voice):
        errors.append("Use a local Kokoro voice name such as af_heart.")
    previous = None
    width = {"9:16": 28, "4:5": 32, "1:1": 32}.get(tl.get("shape"), 42)
    for i, row in enumerate(plan["lines"], 1):
        if not isinstance(row, dict):
            errors.append(f"Line {i} needs start_s, end_s and text.")
            continue
        a, b = row.get("start_s"), row.get("end_s")
        if not all(type(t) in (int, float) and math.isfinite(t) for t in (a, b)):
            errors.append(f"Line {i} needs finite times in seconds.")
            continue
        if not 0 <= a < b <= length:
            errors.append(f"Line {i} needs a positive window inside the {length:g} s film.")
        if previous is not None and a < previous + 0.25:
            errors.append(f"Line {i} needs to start at or after {previous + 0.25:g} s for the 0.25 s gap.")
        previous = b
        text = row.get("text")
        if not isinstance(text, str) or not text.strip():
            errors.append(f"Line {i} needs spoken text.")
            continue
        budget = max(0, math.floor(2.6 * (b - a))) if 0 <= a < b <= length else 0
        if len(text.split()) > budget:
            errors.append(f"Line {i} allows {budget} words in its window.")
        if max(map(len, text.split())) > width:
            errors.append(f"Line {i} contains a word longer than the {width}-character subtitle line.")
    return errors


def assignment(source, name):
    for node in ast.parse(source).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return node
    raise ValueError(f"The project tool has no {name} setting.")


def replace_statement(source, node, replacement):
    lines = source.splitlines(keepends=True)
    lines[node.lineno - 1:node.end_lineno] = [textwrap.indent(replacement, " " * node.col_offset) + "\n"]
    return "".join(lines)


def save_text(path, source):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", newline="\n", delete=False) as f:
        tmp = Path(f.name)
        f.write(source)
    try:
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def write(project, plan):
    tl = timeline(project)
    errors = validate(plan, tl)
    if errors:
        raise ValueError(" ".join(errors))
    width = {"9:16": 28, "4:5": 32, "1:1": 32}.get(tl.get("shape"), 42)
    lines, cues = [], []
    for row in plan["lines"]:
        text = " ".join(row["text"].split())
        lines.append((row["start_s"], row["end_s"], text))
        captions = []
        for cue in textwrap.wrap(text, width=42, break_long_words=False, break_on_hyphens=False):
            wrapped = textwrap.wrap(cue, width=width, break_long_words=False, break_on_hyphens=False)
            captions.extend("\n".join(wrapped[i:i+2]) for i in range(0, len(wrapped), 2))
        cues.append(captions)
    path = project / "tools/vo.py"
    source = path.read_text(encoding="utf-8")
    source = replace_statement(source, assignment(source, "LINES"), "LINES = [\n" + "".join(f"    {line!r},\n" for line in lines) + "]")
    source = replace_statement(source, assignment(source, "VOICE"), f"VOICE = {plan.get('voice', 'af_heart')!r}")
    source = re.sub(r" PLACEHOLDER: the starter's single\nline only shows the format.*?\nReplace it in Stage 3.*?\n", "\n", source, count=1, flags=re.S)
    compile(source, str(path), "exec")
    save_text(path, source)
    config.write_json(project / "tools/cues.json", cues)
    config.write_json(project / "perplexity_script.json", plan)

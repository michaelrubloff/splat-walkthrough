"""Compact setup inventory and explicit survey-view inspection ledger (never loads the PLY).

python -I tools/survey_status.py [--project folder]
python -I tools/survey_status.py --reviewed 0,1 --people clear|found|uncertain --notes "observations"
View indices are zero-based. A changed scene or view list invalidates prior coverage.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import sys
from pathlib import Path


def read_json(path, default=None):
    return json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else default


def inventory(root, reviewed=(), people=None, notes=""):
    if not root.is_dir():
        raise ValueError("project folder does not exist")
    if not reviewed:
        return _inventory(root, reviewed, people, notes)
    lock = root / "tools/out/survey-review.lock"
    lock.parent.mkdir(parents=True, exist_ok=True)
    try:
        handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ValueError("survey-review.lock exists: another writer may be active. Retry after it finishes; after a crash, inspect the lock before removing it.") from None
    try:
        with os.fdopen(handle, "w") as f:
            f.write(str(os.getpid()))
        return _inventory(root, reviewed, people, notes)
    finally:
        lock.unlink()


def _inventory(root, reviewed=(), people=None, notes=""):
    scene = root / "src/scene.json"
    survey = root / "src/generated/survey.json"
    views = read_json(survey, [])
    if not isinstance(views, list):
        raise ValueError("survey.json must be a list of views")
    # Calibration and all place fields participate, not just a file timestamp.
    digest = hashlib.sha256()
    for path in (scene, survey):
        digest.update(path.name.encode())
        digest.update(path.read_bytes() if path.exists() else b"missing")
    # Rendered captures live in public/. A relink or an in-place write must invalidate inspection,
    # even when scene.json and the view list remain byte-identical. Stat is cheap for multi-GB PLYs.
    captures = sorted({root / "public/scene.ply", *(root / "public").glob("*.ply")})
    for path in captures:
        digest.update(str(path.relative_to(root)).encode())
        try:
            st = path.stat()
            digest.update(json.dumps([str(path.resolve()), st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns]).encode())
        except OSError:
            digest.update(b"unavailable")
    signature = digest.hexdigest()
    ledger = root / "tools/out/survey-review.json"
    previous = read_json(ledger, {})
    if not isinstance(previous, dict):
        raise ValueError("Repair tools/out/survey-review.json and recheck the survey views")
    stale = bool(previous and previous.get("signature") != signature)
    records = previous.get("views", {}) if not stale else {}
    if not isinstance(records, dict):
        raise ValueError("Expected an inspection record per view in tools/out/survey-review.json")
    for index, item in records.items():
        if (not isinstance(item, dict) or item.get("people") not in ("clear", "found", "uncertain")
                or not isinstance(item.get("notes", ""), str)
                or (item["people"] != "clear" and not item.get("notes", "").strip())):
            raise ValueError(f"Invalid inspection for view {index} in tools/out/survey-review.json. Repair it and recheck.")
    if reviewed:
        if people not in ("clear", "found", "uncertain"):
            raise ValueError("--reviewed requires --people clear, found or uncertain")
        if people != "clear" and not notes.strip():
            raise ValueError("found/uncertain views require --notes with observations and positions")
        if any(i < 0 or i >= len(views) for i in reviewed):
            raise ValueError(f"view index outside 0..{len(views) - 1}")
        for i in reviewed:
            records[str(i)] = {"people": people, "notes": notes}
        ledger.parent.mkdir(parents=True, exist_ok=True)
        pending = ledger.with_suffix(".tmp")
        pending.write_text(json.dumps({"signature": signature, "views": records}, indent=2) + "\n", encoding="utf-8")
        pending.replace(ledger)
    deps = read_json(root / "package.json", {}).get("dependencies", {})
    cfg = read_json(scene, {})
    unreviewed = [i for i in range(len(views)) if str(i) not in records]
    uncertain = [i for i in range(len(views)) if records.get(str(i), {}).get("people") == "uncertain"]
    found = {i: records[str(i)]["notes"] for i in range(len(views)) if records.get(str(i), {}).get("people") == "found"}
    return {
        "signature": signature,
        "project": str(root), "engine": [e for e in ("remotion", "hyperframes", "playcanvas") if e in deps],
        "tools": {"python": sys.executable, **{name: shutil.which(name) for name in ("node", "ffmpeg", "ffprobe")}},
        "python_packages": {name: importlib.util.find_spec(name) is not None for name in ("numpy", "scipy", "PIL", "matplotlib")},
        "node_modules": (root / "node_modules").is_dir(), "scan_link": (root / "public/scene.ply").is_file(),
        "calibration": {"exists": scene.exists(), "todo": cfg.get("TODO"), "scale": cfg.get("scale"), "room": cfg.get("room")},
        "survey": {"views": len(views), "reviewed": len(views) - len(unreviewed), "unreviewed": unreviewed,
                   "uncertain": uncertain, "people_found": found, "previous_coverage_invalidated": stale,
                   "inspection_complete": bool(views) and (root / "public/scene.ply").is_file() and not unreviewed and not uncertain},
        "note": "Coverage records explicit inspection only. Resolve people permissions in Scene notes; run preflight and pre-send checks.",
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, default=Path(__file__).resolve().parents[1])
    ap.add_argument("--reviewed", default="")
    ap.add_argument("--people", choices=("clear", "found", "uncertain"))
    ap.add_argument("--notes", default="")
    a = ap.parse_args()
    try:
        indices = sorted({int(i) for i in a.reviewed.split(",") if i})
        if (a.people or a.notes) and not indices:
            raise ValueError("--people and --notes require --reviewed")
        print(json.dumps(inventory(a.project.resolve(), indices, a.people, a.notes), indent=2))
    except (OSError, ValueError) as e:
        ap.exit(1, f"survey_status: {e}\n")


if __name__ == "__main__":
    main()

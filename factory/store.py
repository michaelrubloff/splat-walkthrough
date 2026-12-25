"""The factory's private folder, and checked JSON files in it. Text read from any file is data: it is checked,
quoted on one line in messages, and never run."""
import json
import math
import os
import re
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL / "tools"))
import deps

MAX_BYTES = 2 ** 20
MAX_TEXT = 1000


class FactoryError(Exception):
    pass


def quoted(value, limit=60):
    """A value from a file, for a message: on one line, and cut."""
    text = json.dumps(value, ensure_ascii=True, default=str)
    return text if len(text) <= limit else text[:limit - 3] + "..."


def home():
    """SPLAT_FACTORY, else a `factory:` line in projects.local.md, else ~/splat-factory. Never inside the skill."""
    chosen = os.environ.get("SPLAT_FACTORY")
    local = SKILL / "projects.local.md"
    if not chosen and local.is_file():
        found = re.search(r"^factory:[ \t]*(.+)$", local.read_text(encoding="utf-8", errors="replace"), re.M | re.I)
        chosen = found and found[1].strip()
    folder = Path(chosen or Path.home() / "splat-factory").expanduser().resolve()
    if folder == SKILL or SKILL in folder.parents:
        raise FactoryError(f"the factory home {folder} is inside the skill, which is public. Choose a private folder: set SPLAT_FACTORY")
    return folder


@contextmanager
def lock(folder, timeout=30):
    folder.mkdir(parents=True, exist_ok=True)
    held = deps.store_lock(folder, timeout)
    try:
        held.__enter__()
    except deps.DepsError as exc:
        raise FactoryError(f"{folder} is in use by another factory command") from exc
    try:
        yield
    finally:
        held.__exit__(None, None, None)


def _finite(text):
    number = float(text)
    if not math.isfinite(number):
        raise ValueError("a number is not finite")
    return number


def read_json(path, limit=MAX_BYTES):
    path = Path(path)
    try:
        if path.stat().st_size > limit:
            raise FactoryError(f"{path}: larger than {limit // 2 ** 20} MB")
        return json.loads(path.read_text(encoding="utf-8-sig"), parse_float=_finite, parse_constant=_finite)
    except OSError as exc:
        raise FactoryError(f"{path}: cannot be read ({exc.strerror or exc})") from exc
    except (ValueError, RecursionError) as exc:
        raise FactoryError(f"{path}: not valid JSON") from exc


def replace(source, target):
    """os.replace, tried again for a moment: Windows refuses it while another program reads the target."""
    for attempt in range(40):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.05)


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=".new-")
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as out:
            out.write(json.dumps(data, indent=1, ensure_ascii=False, allow_nan=False) + "\n")
        replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


# ---- checks: each returns the value or stops with the place it was found in ----

def fields(value, path, required, optional=()):
    if not isinstance(value, dict):
        raise FactoryError(f"{path}: expected an object")
    for key in value:
        if key not in required and key not in optional:
            raise FactoryError(f"{path}: unknown field {quoted(key)}")
    for key in required:
        if key not in value:
            raise FactoryError(f"{path}: {key} is missing")
    return value


def header(value, path, name, required, optional=()):
    """A file of ours, version 1. A newer one is refused before its fields are looked at."""
    if not isinstance(value, dict) or value.get("format") != "splat-walkthrough-" + name:
        raise FactoryError(f"{path}: not a splat-walkthrough-{name} file")
    if value.get("version") != 1 or isinstance(value["version"], bool):
        raise FactoryError(f"{path}: version {quoted(value.get('version'))} is not supported. Update the skill")
    return fields(value, path, ("format", "version", *required), optional)


def ident(value, path):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", value):
        raise FactoryError(f"{path}: {quoted(value)} is not an id. Use 1-64 lowercase letters, digits or dashes, "
                           "starting with a letter or digit")
    return value


def text(value, path, limit=MAX_TEXT):
    if not isinstance(value, str) or not value.strip():
        raise FactoryError(f"{path}: expected text")
    if len(value) > limit:
        raise FactoryError(f"{path}: use at most {limit} characters")
    if re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", value):
        raise FactoryError(f"{path}: use one line of plain text")
    return value


def number(value, path, low=-math.inf, high=math.inf, whole=False):
    if isinstance(value, bool) or not isinstance(value, int if whole else (int, float)) \
            or not math.isfinite(value) or not low <= value <= high:
        kind = "a whole number" if whole else "a number"
        raise FactoryError(f"{path}: expected {kind} from {low:g} to {high:g}, got {quoted(value)}")
    return value


def choice(value, path, allowed):
    if not any(value is a or (isinstance(value, str) and value == a) for a in allowed):
        raise FactoryError(f"{path}: {quoted(value)} is not one of {', '.join(map(str, allowed))}")
    return value


def items(value, path, check, low=0, high=1000):
    if not isinstance(value, list) or not low <= len(value) <= high:
        raise FactoryError(f"{path}: expected a list of {low} to {high} entries")
    for index, item in enumerate(value):
        check(item, f"{path}[{index}]")
    return value

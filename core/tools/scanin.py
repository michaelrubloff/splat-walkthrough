"""Recognize captures and prepare a standard PLY for the survey tools and engines."""
import hashlib
import json
import os
import shutil
import stat
import subprocess
import tempfile
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

VERSION = "3.13.1"
CLI = Path("node_modules/@playcanvas/splat-transform/bin/cli.mjs")
HEADER_LIMIT = 64 * 1024
REQUIRED = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2".split()
LEVELS = ("lcc", "lcc2")
ACCEPTED = "Expected PLY (plain or compressed), SPZ, SOG (bundle or meta.json), .splat, .ksplat, LCC or LCC2."


class ScanError(Exception):
    pass


@dataclass(frozen=True)
class Prepared:
    ply: Path
    sky: Path | None
    format: str
    lod: int | None
    converted: bool


def _header(path):
    """Only the magic line is needed to rule out a PLY. Bound even a single unterminated line."""
    with path.open("rb") as f:
        magic = f.readline(5)
        if magic not in (b"ply\n", b"ply\r\n"):
            return None
        lines = [magic]
        remaining = HEADER_LIMIT - f.tell()
        while remaining:
            line = f.readline(remaining)
            if not line:
                break
            remaining -= len(line)
            lines.append(line)
            if line.strip() == b"end_header":
                return lines
    raise ScanError(f"{path}: missing end_header in the first 64 KiB")


def _plain(lines):
    # scene.py stops on exactly end_header\n and treats every property as one float32 column.
    if not lines:
        raise ScanError("not a PLY")
    if lines[1].split() != [b"format", b"binary_little_endian", b"1.0"]:
        raise ScanError("expected format binary_little_endian 1.0")
    if lines[-1] != b"end_header\n":
        raise ScanError("end_header needs a bare LF newline")
    element = None
    count = None
    props = set()
    for line in lines[2:-1]:
        if line.endswith(b"end_header\n"):
            raise ScanError("premature end_header marker")
        words = line.decode("utf-8", errors="replace").split()
        if not words:
            continue
        if words[0] == "element":
            if len(words) != 3 or not words[2].isascii() or not words[2].isdigit() or len(words[2]) > 20:
                raise ScanError("invalid PLY element count")
            element = words[1]
            if element == "vertex":
                if count is not None or not line.startswith(b"element vertex "):
                    raise ScanError("expected a single element vertex line")
                count = int(words[2])
        elif words[0] == "property":
            if element != "vertex":
                raise ScanError(f"property outside vertex table (element {element})")
            if len(words) != 3 or not line.startswith(b"property ") or words[1] not in (
                    "float", "float32", "int", "int32", "uint", "uint32"):
                raise ScanError(f"each property must be 4 bytes wide: {' '.join(words)}")
            if words[2] == "opacity_linear":
                raise ScanError("expected logit opacity instead of opacity_linear")
            if words[2] in props:
                raise ScanError(f"duplicate property {words[2]}")
            props.add(words[2])
    if count is None:
        raise ScanError("missing element vertex")
    for field in REQUIRED:
        if field not in props:
            raise ScanError(f"missing property {field}")
    return count, len(props)


def check_plain(path, *, check_payload=False):
    """Return the vertex count or name the first incompatible header field."""
    path = Path(path)
    lines = _header(path)
    count, columns = _plain(lines)
    if check_payload and path.stat().st_size < sum(map(len, lines)) + count * 4 * columns:
        raise ScanError("Converter wrote a truncated PLY")
    return count


def detect(path):
    path = Path(path)
    lines = _header(path)
    if lines:
        if lines[1].split()[:2] == [b"format", b"ascii"]:
            return "ascii-ply"
        if any(line.split()[-1:] == [b"packed_position"] and line.startswith(b"property") for line in lines):
            return "compressed-ply"
        try:
            _plain(lines)
        except ScanError:
            return "odd-ply"
        return "ply"
    if path.name.lower() == "meta.json":
        return "sog"
    ext = path.suffix.lower()[1:]
    if ext in ("sog", "spz", "splat", "ksplat", *LEVELS):
        return ext
    raise ScanError(f"{path}: {ACCEPTED}")


def converter(store=None):
    override = os.environ.get("SPLAT_TRANSFORM_CLI")
    if override:
        return ["node", override]
    store = Path(store or os.environ.get("SPLAT_ENGINES") or Path.home() / "splat-engines").expanduser().resolve()
    installed = store / f"splat-transform-{VERSION}"
    command = ["node", str(installed / CLI)]
    if (installed / CLI).is_file():
        return command
    npm = shutil.which("npm")
    if not npm:
        raise ScanError("npm was not found on PATH. Install Node.js with npm.")
    store.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=store, prefix=installed.name + ".part-") as tmp:
        folder = Path(tmp)
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(Path(__file__).with_name("splat-transform") / name, folder / name)
        result = subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd=folder, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        if result.returncode or not (folder / CLI).is_file():
            raise ScanError("splat-transform install failed\n" + "\n".join(result.stdout.splitlines()[-12:]))
        for attempt in range(10):
            try:
                folder.rename(installed)
                break
            except OSError:
                if (installed / CLI).is_file():  # Another install won the race.
                    break
                if attempt == 9:
                    raise
                time.sleep(1.0)  # A scanner may still have a file open on Windows.
    return command


def _fingerprint(path):
    chunk = 4 * 1024 * 1024
    with path.open("rb") as f:
        size = os.fstat(f.fileno()).st_size
        digest = hashlib.sha256(f.read(chunk))
        f.seek(max(chunk, size - chunk))
        digest.update(f.read(chunk))
    return {"file": path.as_posix(), "size": size, "hash": digest.hexdigest()}


def _record(ply):
    return ply.with_suffix(".ply.json")


def _path_key(path):
    return os.path.normcase(os.path.abspath(path))


def _reuse(ply, identity):
    try:
        data = json.loads(_record(ply).read_bytes())
        return (isinstance(data, dict) and _path_key(data["file"]) == _path_key(identity["file"])
                and all(k in data and data[k] == v for k, v in identity.items() if k != "file")
                and data["convertedSize"] == ply.stat().st_size and data["splats"] == check_plain(ply)
                and data["lodCounts"][identity["lod"] or 0] == data["splats"])
    except (OSError, ValueError, ScanError, KeyError, IndexError, TypeError):
        return False


def _check_space(folder, needed):
    free = shutil.disk_usage(folder).free
    if free < needed:
        raise ScanError(f"Not enough disk space in {folder}: need {needed:,} bytes, {free:,} bytes free")


@contextmanager
def _input(path, folder, kind):
    # The CLI strips a query or fragment from the basename before checking its extension.
    lines = _header(path) if kind in ("compressed-ply", "odd-ply") else None
    normalize = lines and lines[-1] != b"end_header\n"
    suffix = ".ply" if lines else path.suffix
    if not normalize and path.suffix.lower() == suffix.lower() and not any(c in path.name for c in "#?"):
        yield path
        return
    # LCC metadata refers to siblings. Keep its alias next to those files.
    directory = path.parent if kind in LEVELS else folder
    alias = directory / f".scan.input-{uuid.uuid4().hex}{suffix}"
    info = path.stat()
    created = False
    try:
        # Removing a read-only hard link on Windows can clear the source's read-only bit.
        if not normalize and info.st_mode & stat.S_IWRITE:
            try:
                os.link(path, alias)
                created = True
            except OSError:  # Fall back to a copy across volumes.
                pass
        if not created:
            _check_space(directory, info.st_size)
            with path.open("rb") as source, alias.open("xb") as target:
                created = True
                if normalize:
                    target.writelines(line.rstrip(b"\r\n") + b"\n" for line in lines[:-1])
                    target.write(b"end_header\n")
                    source.seek(sum(map(len, lines)))
                shutil.copyfileobj(source, target)
        yield alias
    finally:
        if created:
            alias.unlink(missing_ok=True)


def _run(args, log):
    log.seek(0)
    log.truncate()
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=log)
    if result.returncode:
        raise ScanError(f"splat-transform failed (exit {result.returncode})")
    return result.stdout


def _inspect(command, path, lod, log):
    raw = _run([*command, str(path), "--info=json", "null"], log)
    try:
        info = json.loads(raw)
        counts = info["lodCounts"]
        bands = info["shBands"]
        if (not isinstance(counts, list) or not counts or any(type(n) is not int or n < 0 for n in counts)
                or type(bands) is not int or bands < 0):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise ScanError("Invalid splat-transform --info=json output") from None
    if lod is not None and not 0 <= lod < len(counts):
        raise ScanError(f"--lod must be between 0 and {len(counts) - 1}")
    count = counts[lod or 0]
    if not count:
        raise ScanError("No splats in the selected scan")
    sh = 3 * ((bands + 1) ** 2 - 1)
    needed = (count * 4 * (14 + sh + 3) * 11 + 9) // 10
    return counts, count, needed


def _convert(path, folder, base, identity, store, say, log):
    command = converter(store)
    kind, lod = identity["format"], identity["lod"]
    temp = folder / f".scan.part-{uuid.uuid4().hex}.ply"
    try:
        with _input(path, folder, kind) as src:
            counts, count, needed = _inspect(command, src, lod, log)
            say(f"{count:,} splats. Allow {needed:,} bytes for the PLY.")
            _check_space(folder, needed)
            options = [f"--select-lod={lod}"] if lod is not None else []
            _run([*command, "--ply-logit-opacity", *options, str(src), str(temp)], log)
        actual = check_plain(temp, check_payload=True)
        if actual != count:
            raise ScanError(f"Wrong splat count: expected {count}, got {actual}")
        size = temp.stat().st_size
        record = dict(identity, lodCounts=counts, splats=count, convertedSize=size)
        # Publish without replacement, even if another process won the same name during conversion.
        index = 1
        while True:
            suffix = "" if index == 1 else f"-{index}"
            ply = folder / f"{base}{suffix}.ply"
            index += 1
            if os.path.lexists(_record(ply)):
                continue
            try:
                os.link(temp, ply)
                break
            except FileExistsError:
                continue
        with _record(ply).open("x", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(record, indent=2, ensure_ascii=False) + "\n")
        return ply
    finally:
        temp.unlink(missing_ok=True)


def prepare(path, folder, lod=None, store=None, say=print):
    """Use a compatible capture as-is or reuse a validated conversion beside the project."""
    path, folder = Path(path).absolute(), Path(folder).absolute()
    kind = detect(path)
    if kind in LEVELS:
        lod = 0 if lod is None else lod  # Single-scene CLI default until automatic selection.
    elif lod is not None:
        raise ScanError("--lod applies only to LCC and LCC2 scans")
    if kind in ("ply", "ascii-ply"):
        if kind == "ascii-ply":
            say("Warning: ASCII PLY linked unchanged. Survey tools require a binary PLY.")
        return Prepared(path, None, kind, None, False)

    name = path.parent.name if kind in LEVELS else path.stem
    base = f"{name}.from-{kind}"
    identity = dict(_fingerprint(path), format=kind, lod=lod, converter=VERSION)
    say(f"Source {kind}: {path} ({identity['size']:,} bytes)")
    if kind != "odd-ply":
        say("This format rounds values. Use the original PLY if you have it.")
    prefix = os.path.normcase(base)
    for candidate in folder.iterdir():
        stem = os.path.normcase(candidate.stem)
        if os.path.normcase(candidate.suffix) != ".ply" or not (stem == prefix or (
                stem.startswith(prefix + "-") and stem[len(prefix) + 1:].isdigit())):
            continue
        if _reuse(candidate, identity):
            say(f"Reusing {candidate} ({candidate.stat().st_size:,} bytes)")
            return Prepared(candidate, None, kind, lod, True)

    with tempfile.TemporaryFile() as log:
        try:
            ply = _convert(path, folder, base, identity, store, say, log)
        except (ScanError, OSError, KeyboardInterrupt) as exc:
            log.seek(max(0, log.seek(0, os.SEEK_END) - 8192))
            tail = "\n".join(log.read().decode("utf-8", errors="replace").splitlines()[-12:])
            reason = "Conversion interrupted" if isinstance(exc, KeyboardInterrupt) else str(exc)
            raise ScanError(f"{reason}\n{tail}".rstrip()) from None
    say(f"Converted to {ply} ({ply.stat().st_size:,} bytes)")
    return Prepared(ply, None, kind, lod, True)

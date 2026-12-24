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


def _sky_path(ply):
    return ply.with_name(ply.stem + "_sky.ply")


def _reuse(ply, identity, extract_sky):
    try:
        data = json.loads(_record(ply).read_bytes())
        if not isinstance(data, dict) or _path_key(data["file"]) != _path_key(identity["file"]):
            return
        if any(data[k] != v for k, v in identity.items() if k != "file"):
            return
        if data["convertedSize"] != ply.stat().st_size or data["splats"] != check_plain(ply):
            return
        if data["format"] in LEVELS:
            # Round 1 conversions have no environment assessment. Leave those files in place.
            if not _valid_counts(data["lodCounts"], data["shBands"]) or type(data["lod"]) is not int:
                return
            if extract_sky and data.get("sky") is not None:
                sky = _sky_path(ply)
                if (data["sky"]["convertedSize"] != sky.stat().st_size
                        or data["sky"]["splats"] != check_plain(sky, check_payload=True)):
                    return
        if data["lodCounts"][data["lod"] or 0] == data["splats"]:
            return data
    except (OSError, ValueError, ScanError, KeyError, IndexError, TypeError):
        return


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


def _valid_counts(counts, bands):
    return (isinstance(counts, list) and bool(counts) and all(type(n) is int and n >= 0 for n in counts)
            and type(bands) is int and bands >= 0)


def _inspect(command, path, log):
    raw = _run([*command, str(path), "--info=json", "null"], log)
    try:
        info = json.loads(raw)
        counts, bands = info["lodCounts"], info["shBands"]
        if not _valid_counts(counts, bands):
            raise ValueError
        return counts, bands
    except (ValueError, KeyError, TypeError):
        raise ScanError("Invalid splat-transform --info=json output") from None


def _gpu_bytes():
    smi = shutil.which("nvidia-smi")
    if not smi:
        return None
    try:
        result = subprocess.run([smi, "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
                                text=True, capture_output=True, timeout=5)
        if result.returncode == 0:
            mib = int(result.stdout.splitlines()[0])
            if mib > 0:
                return mib * 2**20
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        pass
    return None


def _ply_bytes(count, bands):
    sh = 3 * ((bands + 1) ** 2 - 1)
    return count * 4 * (14 + sh + 3)


def _choose(counts, bands, lod, say):
    for level, count in enumerate(counts):
        say(f"  level {level}: {count:,} splats, estimated PLY {_ply_bytes(count, bands):,} bytes")
    if lod is not None:
        if not 0 <= lod < len(counts):
            raise ScanError(f"--lod must be between 0 and {len(counts) - 1}")
        reason = f"requested --lod {lod}"
    else:
        memory = _gpu_bytes()
        # Radix SH3 uses 132 bytes per splat. Reserve the rest for render targets and other resources.
        limit = min(30_000_000, memory * 35 // (100 * 132)) if memory else 10_000_000
        budget = f"{limit:,} splats" + (" (GPU memory unknown)" if not memory else f" ({memory / 2**30:g} GiB GPU)")
        lod = next((i for i, n in enumerate(counts) if 0 < n <= limit), None)
        if lod is None:
            lod = len(counts) - 1
            reason = f"no level fits {budget}, using the coarsest"
        else:
            reason = f"finest level within {budget}"
    if not counts[lod]:
        raise ScanError(f"No splats at level {lod}")
    say(f"Using level {lod}: {reason}. Override with --lod <n> (0 is finest).")
    return lod


def _write_ply(command, src, temp, count, bands, lod, say, log):
    if not count:
        raise ScanError("No splats in the selected scan")
    needed = (_ply_bytes(count, bands) * 11 + 9) // 10
    say(f"{count:,} splats. Allow {needed:,} bytes for the PLY.")
    _check_space(temp.parent, needed)
    options = [f"--select-lod={lod}"] if lod is not None else []
    _run([*command, "--ply-logit-opacity", *options, str(src), str(temp)], log)
    actual = check_plain(temp, check_payload=True)
    if actual != count:
        raise ScanError(f"Wrong splat count: expected {count}, got {actual}")
    return dict(splats=count, convertedSize=temp.stat().st_size)


def _environment(command, src, last, temp, say, log):
    # Only the streamed writer exports the environment. Minimize the discarded main scene.
    with tempfile.TemporaryDirectory(dir=temp.parent, prefix=".scan-env-") as tmp:
        output = Path(tmp) / "lod-meta.json"
        _run([*command, "-g", "cpu", f"--select-lod={last}", str(src), str(output)], log)
        # Both readers can return success with a missing environment after a read error.
        log.seek(0)
        for line in log:
            if b"failed to load environment.bin:" in line or b"failed to load LCC2 environment chunk:" in line:
                raise ScanError(line.decode("utf-8", errors="replace").strip())
        if not output.is_file():
            raise ScanError("Environment export did not produce lod-meta.json")
        sky = output.parent / "env/meta.json"
        if sky.is_file():
            say("Found a sky. One SOG conversion may soften it slightly.")
            counts, bands = _inspect(command, sky, log)
            return _write_ply(command, sky, temp, counts[0], bands, None, say, log)


def _write_record(path, record):
    with path.open("x", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(record, indent=2, ensure_ascii=False) + "\n")


def _attach_environment(path, ply, record, store, say, log):
    # A missing key means unchecked or failed. Only a successful export can record null.
    temp = ply.parent / f".scan.part-{uuid.uuid4().hex}.ply"
    pending = _record(temp)
    try:
        with _input(path, ply.parent, record["format"]) as src:
            sky = _environment(converter(store), src, len(record["lodCounts"]) - 1, temp, say, log)
        _write_record(pending, dict(record, sky=sky))
        if sky:
            os.link(temp, _sky_path(ply))
        pending.replace(_record(ply))
        record["sky"] = sky
    finally:
        temp.unlink(missing_ok=True)
        pending.unlink(missing_ok=True)


def _publish(temp, base, record):
    # Never replace a finished PLY, including a sky belonging to another conversion.
    index = 1
    while True:
        suffix = "" if index == 1 else f"-{index}"
        ply = temp.parent / f"{base}{suffix}.ply"
        index += 1
        if os.path.lexists(_record(ply)) or (record["format"] in LEVELS and os.path.lexists(_sky_path(ply))):
            continue
        try:
            os.link(temp, ply)
            break
        except FileExistsError:
            continue
    _write_record(_record(ply), record)
    return ply, record


def _convert(path, folder, base, identity, lod, store, say, log):
    command = converter(store)
    kind = identity["format"]
    temp = folder / f".scan.part-{uuid.uuid4().hex}.ply"
    try:
        with _input(path, folder, kind) as src:
            counts, bands = _inspect(command, src, log)
            if kind in LEVELS:
                lod = _choose(counts, bands, lod, say)
            main = _write_ply(command, src, temp, counts[lod or 0], bands, lod, say, log)
            record = dict(identity, lod=lod, lodCounts=counts, shBands=bands, **main)
        return _publish(temp, base, record)
    finally:
        temp.unlink(missing_ok=True)


def _cached(folder, base, identity, lod, say, extract_sky):
    prefix = os.path.normcase(base)
    selected = None
    messages = []
    for candidate in folder.iterdir():
        stem = os.path.normcase(candidate.stem)
        if os.path.normcase(candidate.suffix) != ".ply" or not (stem == prefix or (
                stem.startswith(prefix + "-") and stem[len(prefix) + 1:].isdigit())):
            continue
        data = _reuse(candidate, identity, extract_sky)
        if not data:
            continue
        if identity["format"] in LEVELS:
            # Re-evaluate automatic selection on this machine, even on a cache hit.
            if selected is None:
                selected = _choose(data["lodCounts"], data["shBands"], lod, messages.append)
            if selected != data["lod"]:
                continue
            for message in messages:
                say(message)
        say(f"Reusing {candidate} ({candidate.stat().st_size:,} bytes)")
        return candidate, data


def _diagnostic(exc, log):
    log.seek(max(0, log.seek(0, os.SEEK_END) - 8192))
    tail = "\n".join(log.read().decode("utf-8", errors="replace").splitlines()[-12:])
    reason = "Conversion interrupted" if isinstance(exc, KeyboardInterrupt) else str(exc)
    return f"{reason}\n{tail}".rstrip()


def prepare(path, folder, lod=None, store=None, say=print, *, extract_sky=True):
    """Use a compatible capture as-is or reuse a validated conversion beside the project."""
    path, folder = Path(path).absolute(), Path(folder).absolute()
    kind = detect(path)
    if kind not in LEVELS and lod is not None:
        raise ScanError("--lod applies only to LCC and LCC2 scans")
    if kind in ("ply", "ascii-ply"):
        if kind == "ascii-ply":
            say("Warning: ASCII PLY linked unchanged. Survey tools require a binary PLY.")
        return Prepared(path, None, kind, None, False)

    name = path.parent.name if kind in LEVELS else path.stem
    base = f"{name}.from-{kind}"
    identity = dict(_fingerprint(path), format=kind, converter=VERSION)
    say(f"Source {kind}: {path} ({identity['size']:,} bytes)")
    if kind != "odd-ply":
        say("This format rounds values. Use the original PLY if you have it.")
    cached = _cached(folder, base, identity, lod, say, extract_sky)
    if cached:
        ply, record = cached
    else:
        with tempfile.TemporaryFile() as log:
            try:
                ply, record = _convert(path, folder, base, identity, lod, store, say, log)
            except (ScanError, OSError, KeyboardInterrupt) as exc:
                raise ScanError(_diagnostic(exc, log)) from None
        say(f"Converted to {ply} ({ply.stat().st_size:,} bytes)")
    if kind in LEVELS and extract_sky and "sky" not in record:
        with tempfile.TemporaryFile() as log:
            try:
                _attach_environment(path, ply, record, store, say, log)
            except KeyboardInterrupt as exc:
                raise ScanError(_diagnostic(exc, log)) from None
            except (ScanError, OSError) as exc:
                say(f"Warning: could not extract the sky. Keeping {ply}. Will retry on next use.\n{_diagnostic(exc, log)}")
    sky = _sky_path(ply) if extract_sky and record.get("sky") else None
    return Prepared(ply, sky, kind, record["lod"], True)

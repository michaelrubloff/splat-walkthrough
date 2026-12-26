"""Recognize captures and prepare a standard PLY for the survey tools and engines."""
import atexit
import hashlib
import json
import os
import re
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import zlib
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path

VERSION = "3.13.1"
CLI = Path("node_modules/@playcanvas/splat-transform/bin/cli.mjs")
HEADER_LIMIT = 64 * 1024
REQUIRED = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2".split()
LEVELS = ("lcc", "lcc2")
PREVIEW_MARK = b"comment splat-walkthrough preview copy, not for final renders\n"  # in every copy previewscan.py writes
ACCEPTED = "Expected PLY (plain or compressed), SPZ, SOG (bundle or meta.json), .splat, .ksplat, LCC or LCC2."


class ScanError(Exception):
    pass


class TooFarForSpz(ScanError):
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


def refuse_preview(path, lines):
    if PREVIEW_MARK in lines:
        raise ScanError(f"{path} is a reduced preview copy (tools/previewscan.py), not for a film. Use the whole scan.")


def detect(path):
    path = Path(path)
    lines = _header(path)
    if lines:
        refuse_preview(path, lines)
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


def _stop_tree(child):
    if child.poll() is not None:
        return  # The PID and process group may already have been reused.
    if os.name == "nt":
        # PATH may contain only Node. Use the system tool and keep the parent
        # alive until taskkill has found the descendants by parent PID.
        taskkill = Path(os.environ["SystemRoot"]) / "System32/taskkill.exe"
        with suppress(OSError, subprocess.TimeoutExpired):
            subprocess.run([str(taskkill), "/T", "/F", "/PID", str(child.pid)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    else:
        with suppress(ProcessLookupError, PermissionError):
            os.killpg(child.pid, signal.SIGKILL)
    with suppress(OSError):
        child.kill()
    child.wait()


def _run(args, log):
    log.seek(0)
    log.truncate()
    previous = {}
    interrupted = False

    def interrupt(signum, frame):
        # Defer until Popen has returned a handle, including during process startup.
        nonlocal interrupted
        interrupted = True

    group = ({"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt"
             else {"start_new_session": True})
    try:
        if threading.current_thread() is threading.main_thread():
            signals = [signal.SIGINT, signal.SIGTERM]
            if hasattr(signal, "SIGBREAK"):
                signals.append(signal.SIGBREAK)
            if hasattr(signal, "SIGHUP") and signal.getsignal(signal.SIGHUP) != signal.SIG_IGN:
                signals.append(signal.SIGHUP)
            for sig in signals:
                previous[sig] = signal.signal(sig, interrupt)
        with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=log, **group) as child:
            def stop():
                _stop_tree(child)

            atexit.register(stop)
            try:
                # A blocking pipe read can delay Python signal handlers on Windows.
                while not interrupted:
                    try:
                        stdout, _ = child.communicate(timeout=0.25)
                        break
                    except subprocess.TimeoutExpired:
                        continue
                if interrupted:
                    raise KeyboardInterrupt
                if child.returncode:
                    raise ScanError(f"splat-transform failed (exit {child.returncode})")
                return stdout
            except BaseException:
                stop()
                raise
            finally:
                atexit.unregister(stop)
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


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


_PART = r"\.(?:scan|preview)\.part-[0-9a-f]{32}\.ply"
_WRITER = r"\.([0-9]+)\.[0-9]+\.[0-9a-f]{12}\.tmp"
_STALE = re.compile(rf"{_PART}(?:\.json)?|\.{_PART}{_WRITER}")
_ALIAS = re.compile(r"\.scan\.input-[0-9a-f]{32}\.(?ai:ply|spz|sog|splat|ksplat|lcc2?)")
_ENV = re.compile(r"\.scan-env-[a-z0-9_]{8}")  # tempfile.TemporaryDirectory


def _live_writer(pid):
    if os.name == "nt":
        import _winapi
        try:
            handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
        except OSError as exc:
            return exc.winerror != 87  # Only ERROR_INVALID_PARAMETER means no such PID.
        try:
            return _winapi.WaitForSingleObject(handle, 0) != 0
        finally:
            _winapi.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _unheld(path, directory=False):
    if os.name == "nt":
        import _winapi
        # An exclusive read fails even for a Node writer that allows deletion.
        flags = 0x02000000 if directory else 0  # FILE_FLAG_BACKUP_SEMANTICS for directories
        handle = _winapi.CreateFile(str(path), _winapi.GENERIC_READ, 0, 0, _winapi.OPEN_EXISTING, flags, 0)
        _winapi.CloseHandle(handle)
        return True
    if sys.platform == "linux":
        if directory:
            # Best effort: other users' and privileged processes hide their descriptors. Every file inside
            # gets the exact check below, and only an empty folder can be removed.
            for fd in Path("/proc").glob("[0-9]*/fd/*"):
                with suppress(FileNotFoundError, PermissionError, ProcessLookupError):
                    if fd.samefile(path):
                        return False
            return True
        import fcntl
        # The kernel grants a write lease only when no other descriptor or mapping, of any process, has the file
        # open. It raises when the file is held or the file system has no leases: the file is kept.
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        try:
            # Someone opening the file during the lease signals us. The default, SIGIO, would end this process.
            fcntl.fcntl(fd, fcntl.F_SETSIG, signal.SIGURG)
            fcntl.fcntl(fd, fcntl.F_SETLEASE, fcntl.F_WRLCK)
            fcntl.fcntl(fd, fcntl.F_SETLEASE, fcntl.F_UNLCK)
        finally:
            os.close(fd)
        return True
    # macOS. When the check is unavailable or inconclusive, keep the file.
    result = subprocess.run(["/usr/sbin/lsof", "-t", str(path)], capture_output=True, timeout=5)
    return result.returncode == 1 and not result.stdout and not result.stderr


def _entries(folder):
    # List permission is optional for both housekeeping and cache lookup.
    with suppress(OSError):
        yield from folder.iterdir()


def _linked(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _idle(path, source, cutoff, pending, *, tree=False):
    """Check the whole export before removing any of it. Never descend through a link."""
    info = path.lstat()
    if info.st_mtime >= cutoff or _linked(info) or os.path.samestat(info, source):
        return False
    directory = stat.S_ISDIR(info.st_mode)
    if directory:
        if not tree or not _unheld(path, directory=True):
            return False
        for entry in path.iterdir():
            if not _idle(entry, source, cutoff, pending, tree=True):
                return False
    elif stat.S_ISREG(info.st_mode):
        writer = re.search(_WRITER + r"\Z", path.name)
        if (writer and _live_writer(int(writer[1]))) or not _unheld(path):
            return False
    else:
        return False
    pending.append((path, info))
    return True


def _reap_parts(folder, source, *, levels_only=False):
    try:
        if _linked(folder.lstat()):
            return
    except OSError:
        return
    cutoff = time.time() - 24 * 3600
    source_info = source.stat()
    for path in _entries(folder):
        alias = _ALIAS.fullmatch(path.name)
        if levels_only and not (alias and path.suffix.lower() in (".lcc", ".lcc2")):
            continue
        tree = bool(_ENV.fullmatch(path.name))
        if not (alias or tree or _STALE.fullmatch(path.name)):
            continue
        with suppress(OSError, OverflowError, subprocess.TimeoutExpired):
            if tree and not stat.S_ISDIR(path.lstat().st_mode):
                continue
            pending = []
            if not _idle(path, source_info, cutoff, pending, tree=tree):
                continue
            for entry, info in pending:
                current = entry.lstat()
                if stat.S_ISDIR(info.st_mode):
                    # Removing children changes the directory timestamps.
                    if os.path.samestat(current, info):
                        entry.rmdir()
                elif current == info:
                    entry.unlink()


@contextmanager
def _part(folder):
    temp = folder / f".scan.part-{uuid.uuid4().hex}.ply"
    try:
        yield temp
    finally:
        # splat-transform first writes .<output>.<pid>.<time>.<hex>.tmp.
        temp.unlink(missing_ok=True)
        _record(temp).unlink(missing_ok=True)
        for path in _entries(folder):
            if not (path.name.startswith(f".{temp.name}.") and path.name.endswith(".tmp")):
                continue
            path.unlink(missing_ok=True)


def _attach_environment(path, ply, record, store, say, log):
    # A missing key means unchecked or failed. Only a successful export can record null.
    with _part(ply.parent) as temp:
        pending = _record(temp)
        with _input(path, ply.parent, record["format"]) as src:
            sky = _environment(converter(store), src, len(record["lodCounts"]) - 1, temp, say, log)
        _write_record(pending, dict(record, sky=sky))
        if sky:
            os.link(temp, _sky_path(ply))
        pending.replace(_record(ply))
        record["sky"] = sky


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


def _spz_fractional_bits(path):
    """Read the 16-byte NGSP prefix, bounding both gzip input and inflated output."""
    try:
        with path.open("rb") as f:
            header = f.read(16)
            if header.startswith(b"\x1f\x8b"):  # v2/v3 gzip, v4 starts with NGSP
                decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
                header = decoder.decompress(header, 16)
                while len(header) < 16 and not decoder.eof and f.tell() < HEADER_LIMIT:
                    chunk = f.read(min(256, HEADER_LIMIT - f.tell()))
                    if not chunk:
                        return None
                    header += decoder.decompress(chunk, 16 - len(header))
    except (OSError, zlib.error):
        return None
    if len(header) == 16 and header[:4] == b"NGSP":
        version = int.from_bytes(header[4:8], "little")
        # The installed reader computes its scale using a signed 32-bit shift.
        if version in (2, 3, 4) and header[13] <= 30:
            return header[13]
    return None


def _spz_at_limit(ply, bits):
    # Signed 24-bit coordinates. Read only xyz from
    # each row, in bounded chunks, regardless of how many SH columns follow.
    lines = _header(ply)
    count, width = _plain(lines)
    props = [line.split()[-1] for line in lines if line.startswith(b"property ")]
    row = struct.Struct("<" + "".join("f" if name in (b"x", b"y", b"z") else "4x" for name in props))
    lower = -(1 << 23) / (1 << bits)
    upper = ((1 << 23) - 1) / (1 << bits)
    with ply.open("rb") as f:
        f.seek(sum(map(len, lines)))
        while count:
            rows = min(count, 2**20 // (4 * width))
            block = f.read(rows * row.size)
            if len(block) != rows * row.size:
                raise ScanError("Truncated SPZ conversion")
            for x, y, z in row.iter_unpack(block):
                if x <= lower or x >= upper or y <= lower or y >= upper or z <= lower or z >= upper:
                    return True
            count -= rows
    return False


SPZ_BITS = 12  # the converter always writes positions with this many fractional bits


def export_spz(ply, out, store=None):
    """Write a plain PLY as SPZ. `out` must not exist. The PLY is only read."""
    ply, out = Path(ply), Path(out)
    count = check_plain(ply, check_payload=True)
    if _spz_at_limit(ply, SPZ_BITS):
        raise TooFarForSpz(f"{ply.name} has splats beyond {2 ** (23 - SPZ_BITS):,} units, farther out than SPZ can store. "
                           "They would come back in the wrong place.")
    temp = out.with_name(f".scan.part-{uuid.uuid4().hex}.spz")
    with tempfile.TemporaryFile() as log:
        try:
            command = converter(store)
            _run([*command, str(ply), str(temp)], log)
            counts, _ = _inspect(command, temp, log)
            if counts[0] != count:
                raise ScanError(f"Wrong splat count: expected {count}, got {counts[0]}")
            if _spz_fractional_bits(temp) != SPZ_BITS:
                raise ScanError("The converter wrote SPZ positions at an unexpected scale")
            try:
                os.link(temp, out)
            except FileExistsError:
                raise ScanError(f"{out} already exists") from None
        except (ScanError, OSError) as exc:
            raise ScanError(_diagnostic(exc, log)) from None
        finally:
            temp.unlink(missing_ok=True)


def _convert(path, folder, base, identity, lod, store, say, log, spz_bits):
    command = converter(store)
    kind = identity["format"]
    with _part(folder) as temp:
        with _input(path, folder, kind) as src:
            counts, bands = _inspect(command, src, log)
            if kind in LEVELS:
                lod = _choose(counts, bands, lod, say)
            main = _write_ply(command, src, temp, counts[lod or 0], bands, lod, say, log)
            record = dict(identity, lod=lod, lodCounts=counts, shBands=bands, **main)
            if spz_bits is not None:
                record["spzFractionalBits"] = spz_bits
                record["spzAtLimit"] = _spz_at_limit(temp, spz_bits)
        return _publish(temp, base, record)


def _cached(folder, base, identity, lod, say, extract_sky):
    prefix = os.path.normcase(base)
    selected = None
    messages = []
    for candidate in _entries(folder):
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

    _reap_parts(folder, path)
    if kind in LEVELS and path.parent != folder:
        _reap_parts(path.parent, path, levels_only=True)
    name = path.parent.name if kind in LEVELS else path.stem
    base = f"{name}.from-{kind}"
    identity = dict(_fingerprint(path), format=kind, converter=VERSION)
    say(f"Source {kind}: {path} ({identity['size']:,} bytes)")
    if kind != "odd-ply":
        say("This format rounds values. Use the original PLY if you have it.")
    spz_bits = _spz_fractional_bits(path) if kind == "spz" else None
    cached = _cached(folder, base, identity, lod, say, extract_sky)
    if cached:
        ply, record = cached
    else:
        with tempfile.TemporaryFile() as log:
            try:
                ply, record = _convert(path, folder, base, identity, lod, store, say, log, spz_bits)
            except (ScanError, OSError, KeyboardInterrupt) as exc:
                raise ScanError(_diagnostic(exc, log)) from None
        say(f"Converted to {ply} ({ply.stat().st_size:,} bytes)")
    if spz_bits is not None:
        # Older records assumed 12 fractional bits even when the file used another scale.
        at_limit = record.get("spzAtLimit") if record.get("spzFractionalBits") == spz_bits else None
        if at_limit is None:
            at_limit = _spz_at_limit(ply, spz_bits)
        if at_limit:
            limit = 2 ** (23 - spz_bits)
            say(f"Warning: SPZ positions reach the {limit:,}-unit limit. Positions past the range wrap to the "
                "far side and can put a distant sky inside the scene. No warning does not mean the file is safe.")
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

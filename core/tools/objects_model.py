"""Optional local object suggestions. Run from the project with python -I tools/objects_model.py."""
import argparse
import atexit
from collections import Counter
from contextlib import contextmanager, redirect_stdout
import hashlib
import io
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import zipfile

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import scanin

SEGMENT = TOOLS / "segment"
PINS = json.loads((SEGMENT / "pins.json").read_bytes())
VERSION = PINS["set"]
MARKER = ".splat-segment"
MIN_GPU = 7900  # Allow driver reservations on nominal 8 GB cards, in MiB.
FULL_GPU = 12000  # Nominal 12 GB cards can report less than 12288 MiB.
FREE_GPU = (6*1024, 8704)  # Minimum free MiB in low and normal modes.
SMI_TIMEOUT = 5  # Seconds allowed for the driver query.
READ_TIMEOUT = 90  # Maximum idle seconds during a download.
PROGRESS_SECONDS = 1  # Refresh the download counter at most once a second between endpoints.
STARTUP_SECONDS = 600  # Allow cold model loading and first-time numba compilation.
VIEW_SECONDS = 90  # Deadline allowance per view across all inference passes.
INSTALL_SECONDS = 1800  # Separate cap for each local venv or pip command.
POLL = .25  # Check progress, signals and the deadline four times a second.
LOG_CHUNK = 4096  # Cap one diagnostic read in bytes.
BUFFER = 1024**2  # Hash one MiB at a time.
GB = 10**9  # Decimal disk sizes.
HOSTS = ("huggingface.co", "hf.co", "pytorch.org")
INSTALL_GB = 5.6 if os.name == "nt" else 8.0  # Estimated installed footprint with weights.


def require(ok, message):
    if not ok:
        raise ValueError(message)


def gpu():
    smi = shutil.which("nvidia-smi")
    if not smi or sys.platform == "darwin":
        return None
    try:
        result = subprocess.run([smi, "--query-gpu=memory.total,memory.free", "--format=csv,noheader,nounits"],
                                capture_output=True, text=True, timeout=SMI_TIMEOUT)
        if result.returncode == 0:
            total, free = map(int, result.stdout.splitlines()[0].split(","))
            return total, free
    except (IndexError, ValueError, OSError, subprocess.TimeoutExpired):
        pass
    return None


def require_gpu():
    total, free = gpu() or (0, 0)
    detected = f"{total} MiB" if total else "no NVIDIA GPU"
    require(total >= MIN_GPU, f"Detected {detected}. Need NVIDIA 8 GB. Use objects.py propose or outlines.")
    low = total < FULL_GPU
    needed = FREE_GPU[not low]
    require(free >= needed, f"GPU busy ({free}/{total} MiB free). Free another {needed-free} MiB.")
    mode = "low-memory mode (untested)" if low else "standard mode"
    print(f"Detected NVIDIA {detected}, {free} MiB free, {mode}.")
    return low


def host(url):
    parsed = urllib.parse.urlsplit(url)
    name = parsed.hostname or ""
    require(parsed.scheme == "https" and parsed.port in (443, None) and parsed.username is None
            and (name in ("pypi.org", "files.pythonhosted.org")
                 or any(name == domain or name.endswith("."+domain) for domain in HOSTS)),
            "download or redirect outside approved hosts")
    return name


class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        host(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(pin, path):
    name = host(pin["url"])
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), Redirect())
    client.addheaders = []
    size = 0
    refresh = 0
    digest = hashlib.sha256()
    with path.open("xb") as output:
        try:
            with client.open(pin["url"], timeout=READ_TIMEOUT) as response:
                while block := response.read(BUFFER):
                    size += len(block)
                    require(size <= pin["bytes"], "download larger than pin")
                    digest.update(block)
                    output.write(block)
                    now = time.monotonic()
                    if now >= refresh or size == pin["bytes"]:
                        print(f'\rDownloading {name}  {size:,}/{pin["bytes"]:,} bytes'.ljust(80),
                              end="", file=sys.stderr, flush=True)
                        refresh = now + PROGRESS_SECONDS
            require(size == pin["bytes"] and digest.hexdigest() == pin["sha256"],
                    f"size or hash mismatch for {path.name}")
        except BaseException:
            output.close()
            path.unlink(missing_ok=True)
            raise


def plain(path):
    info = path.lstat()
    require(not (stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0)
                 & stat.FILE_ATTRIBUTE_REPARSE_POINT) and (stat.S_ISDIR(info.st_mode)
                 or stat.S_ISREG(info.st_mode) and info.st_nlink == 1), "refusing linked store entry")
    return info


def size_of(folder):
    # Linux venv creates lib64 -> lib even with --copies. rmtree unlinks it without traversal.
    if folder.is_symlink():
        return 0
    info = plain(folder)
    if stat.S_ISDIR(info.st_mode):
        return sum(size_of(p) for p in folder.iterdir())
    return info.st_size


def owned(target):
    require(target.parent.resolve() == target.parent.absolute(), "refusing linked store")
    plain(target)
    marker = target/MARKER
    require(os.path.lexists(marker) and stat.S_ISREG(plain(marker).st_mode), "missing segment ownership marker")


_verified = {}  # Successful checks live only in this Python process.


def verified(path, pin):
    info = plain(path)
    if not stat.S_ISREG(info.st_mode) or info.st_size != pin["bytes"]:
        return False
    stamp = (info.st_size, info.st_mtime_ns, info.st_ino, pin["sha256"])
    if _verified.get(path) != stamp:
        _verified.pop(path, None)
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        after = plain(path)
        if (digest != pin["sha256"] or not os.path.samestat(info, after)
                or (after.st_size, after.st_mtime_ns) != stamp[:2]):
            return False
        _verified[path] = stamp
    return True


def ready(target, *, self_test=False):
    try:
        if not self_test and not stat.S_ISREG(plain(target/".complete").st_mode):
            return False
        exe = interpreter(target)
        if exe.resolve() != exe.absolute() or not exe.is_file() or not plain(exe).st_size:
            return False
        for model in PINS["models"]:
            folder = target/model["folder"]
            for pin in model["files"]:
                path = (target/"licenses"/(folder.name+".md") if pin["file"] == "README.md"
                        else folder/pin["file"])
                if path.resolve() != path.absolute() or not verified(path, pin):
                    return False
        return True
    except (OSError, ValueError):
        return False


def parts(target):
    # TemporaryDirectory adds eight lowercase letters, digits or underscores.
    pattern = re.compile(re.escape(target.name) + r"\.part-[a-z0-9_]{8}")
    for path in target.parent.iterdir():
        if pattern.fullmatch(path.name):
            info = path.lstat()
            linked = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            if stat.S_ISDIR(info.st_mode) and not linked:
                yield path


def sweep(target):
    for path in parts(target):
        size_of(path)  # Refuse unsafe descendants before deleting anything in this tree.
        shutil.rmtree(path)


def discard(target):
    """Called only under the store lock. Never leave a partially removed install marked ready."""
    owned(target)
    size_of(target)
    (target/".complete").unlink(missing_ok=True)
    for path in target.iterdir():
        if path.name == MARKER:
            continue
        if path.is_symlink() or path.is_file():
            path.unlink()
        else:
            shutil.rmtree(path)
    # Move the marker-only directory out of the install slot atomically. Even a hard
    # kill between unlinking the marker and rmdir now leaves a sweepable part.
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=VERSION+".part-") as tmp:
        target.rename(Path(tmp)/"retired")


@contextmanager
def lock(target):
    """An OS lock releases on a crash. Keep its inode stable across competing openers."""
    target.parent.mkdir(parents=True, exist_ok=True)
    path = target.with_suffix(".lock")
    if os.path.lexists(path):
        plain(path)
    with path.open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError("segment store is busy") from None
        yield


def worker_slot(target):
    return target.with_name(target.name+"-worker")


@contextmanager
def store_lock(target):
    with lock(target):
        # A previous controller may have died while its worker still holds the DLLs.
        # Release the probe before launching our worker. It must lock before getting a start byte.
        with lock(worker_slot(target)):
            pass
        yield


def worker_timeout(views):
    return STARTUP_SECONDS + VIEW_SECONDS*views


def watch(child, log, timeout, views, interrupted):
    deadline = time.monotonic() + timeout
    stage = "startup"
    started = False
    drawing = set()
    with log.open("rb") as reader:
        while True:
            if interrupted():
                raise KeyboardInterrupt
            try:
                child.wait(timeout=POLL)
            except subprocess.TimeoutExpired:
                pass
            # A regular file avoids a pipe reader blocking indefinitely on a grandchild.
            end = os.fstat(reader.fileno()).st_size
            while views and reader.tell() < end and not interrupted():
                pos = reader.tell()
                line = reader.readline(LOG_CHUNK)
                if len(line) < LOG_CHUNK and not line.endswith(b"\n"):
                    reader.seek(pos)
                    break
                if line.strip() == b"worker ready" and not started:
                    started = True
                    try:
                        child.stdin.write(b"1")
                        child.stdin.flush()
                    except BrokenPipeError:
                        pass  # Report the child's exit status below.
                    continue
                match = re.fullmatch(rb"(draw|done|detect|outline|check) ([0-9]{1,2})", line.strip())
                if not match or int(match[2]) >= views:
                    continue
                phase, index = match[1].decode(), int(match[2])
                if phase == "draw":
                    drawing.add(index)
                elif phase == "done":
                    drawing.discard(index)
                stage = ("draw view " + ",".join(map(str, sorted(drawing))) if drawing else
                         f"{phase} view {index}")
                print(f"\r{stage} ({views} total)".ljust(55), end="", file=sys.stderr, flush=True)
            if child.returncode is not None:
                break
            if time.monotonic() >= deadline:
                raise ValueError(f"{log.stem} timed out after {timeout:g}s during {stage}")
        if child.returncode:
            reader.seek(max(0, end-LOG_CHUNK))
            tail = reader.read().decode(errors="replace").splitlines()
            error = f"{log.stem} failed (exit {child.returncode}) during {stage}"
            if tail and not re.fullmatch(r"(draw|done|detect|outline|check) \d+|worker ready", tail[-1]):
                error += ". " + tail[-1]
            raise ValueError(error)


def launch(args, log, timeout=INSTALL_SECONDS, views=0):
    """As in scanin, defer signals across Popen until the tree has a process handle."""
    interrupted = False
    previous = {}

    def interrupt(*_):
        nonlocal interrupted
        interrupted = True

    group = (dict(creationflags=subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt"
             else dict(start_new_session=True))
    try:
        if threading.current_thread() is threading.main_thread():
            for name in ("SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"):
                sig = getattr(signal, name, None)
                if sig is not None and signal.getsignal(sig) != signal.SIG_IGN:
                    previous[sig] = signal.signal(sig, interrupt)
        with log.open("wb") as output, subprocess.Popen(
                [str(arg) for arg in args], stdin=subprocess.PIPE if views else None,
                stdout=output, stderr=subprocess.STDOUT, **group) as child:
            def stop():
                scanin._stop_tree(child)

            atexit.register(stop)
            try:
                watch(child, log, timeout, views, lambda: interrupted)
            finally:
                atexit.unregister(stop)
                stop()
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
        if views:
            print(file=sys.stderr)
    if interrupted:
        raise KeyboardInterrupt


def interpreter(target):
    return target / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def worker(target, folder, job):
    override = os.environ.get("SPLAT_SEGMENT_WORKER")
    # Stills or wheel setup may take minutes. Recheck file stamps at the point of use.
    if not override:
        require(ready(target, self_test=job["mode"] == "test"), "missing or changed segment files before launch")
    exe, script = (sys.executable, override) if override else (interpreter(target), SEGMENT/"worker.py")
    path = folder / "job.json"
    if os.path.lexists(path):
        plain(path)
    path.write_bytes((json.dumps(dict(job, weights=str(target/"weights")), allow_nan=False)+"\n").encode())
    count = len(job["views"]) if job["mode"] == "run" else 1
    launch([exe, "-I", script, path], folder/"worker.log", timeout=worker_timeout(count), views=count)


def wheels():
    key = "win_amd64" if os.name == "nt" else "linux_x86_64"
    return {p["name"]: p["wheels"][key] for p in PINS["packages"] if key in p["wheels"]}


def provision(target, part, low):
    licenses = part / "licenses"
    licenses.mkdir()
    for model in PINS["models"]:
        folder = part/model["folder"]
        folder.mkdir(parents=True)
        for pin in model["files"]:
            name = pin["file"]
            path = licenses/(folder.name+".md") if name == "README.md" else folder/name
            download(pin, path)
    requirements = []
    for name, pin in wheels().items():
        path = part/pin["file"]
        download(pin, path)
        requirements.append(f'{path.as_uri()} --hash=sha256:{pin["sha256"]}')
        # Copy licenses from verified archives. Never follow off-list license links.
        with zipfile.ZipFile(path) as archive:
            for member in archive.namelist():
                if ".dist-info/" in member and "license" in Path(member).name.lower() and not member.endswith("/"):
                    (licenses/(name+"-"+Path(member).name)).write_bytes(archive.read(member))
    require(any(licenses.glob("transformers-*")), "missing Apache license in transformers")
    req = part/"wheels.txt"
    req.write_bytes(("\n".join(requirements)+"\n").encode())
    for name in ("licenses", "weights"):
        (part/name).rename(target/name)
    # Build at the permanent path. Copy the interpreter into the venv.
    launch([sys.executable, "-I", "-m", "venv", "--copies", target/"venv"], part/"venv.log")
    launch([interpreter(target), "-I", "-m", "pip", "--isolated", "--disable-pip-version-check", "install",
            "--no-index", "--no-deps", "--require-hashes", "--only-binary", ":all:", "--no-cache-dir",
            "-r", req], part/"pip.log")
    worker(target, part, dict(mode="test", low=low))


def install(target, accept):
    low = require_gpu()
    files = [*wheels().values(), *(f for m in PINS["models"] for f in m["files"])]
    totals = Counter()
    for pin in files:
        totals[host(pin["url"])] += pin["bytes"]
    parent = next((p for p in target.parents if p.exists()), None)
    require(parent, "store drive is unavailable")
    free = shutil.disk_usage(parent).free
    needed = int(INSTALL_GB*GB) + sum(p["bytes"] for p in wheels().values())
    print(f"{VERSION} in {target}")
    print(f"About {INSTALL_GB:g} GB installed, {sum(totals.values())/GB:.2f} GB download, {free/GB:.1f} GB free")
    for name, size in totals.items():
        print(f"{name}  {size:,} bytes")
    print("Also allowed are pypi.org and storage under huggingface.co, hf.co and pytorch.org.")
    for model in PINS["models"]:
        print(model["title"], model["license"], model["model_page"])
        print(model["license_url"])
    print("PyTorch and torchvision, BSD-2/3-Clause, Apache-2.0, LLVM, BSL-1.0, MIT https://pytorch.org")
    print("CUDA, cuDNN, Intel OpenMP terms also apply. https://docs.nvidia.com/cuda/eula/")
    for p in PINS["packages"]:
        if p["direct"] and not p["name"].startswith("torch"):
            print(p["name"], p["license"], "https://pypi.org/project/"+p["name"]+"/")
    print("Other terms include CNRI-Python, ISC, MPL-2.0 and PSF-2.0 https://spdx.org/licenses/")
    print("See tools/segment/pins.json for each wheel. Terms of training pictures unchecked.", flush=True)
    if not accept:
        print("Ask the user first. After a yes run")
        print(f'python -I tools/objects_model.py install --accept --store "{target.parent}"')
        return
    require(f"{sys.version_info.major}.{sys.version_info.minor}" == PINS["python"]
            and platform.machine().lower() in ("amd64", "x86_64"), "requires Python 3.12 on x86-64")
    require(target.parent.resolve() == target.parent.absolute(), "refusing linked store")
    with store_lock(target):
        sweep(target)
        if os.path.lexists(target):
            owned(target)
            if ready(target):
                print("Already installed.")
                return
            discard(target)
        require(shutil.disk_usage(target.parent).free >= needed,
                f"need {needed/GB:.1f} GB free space for installation")
        target.mkdir()
        (target/MARKER).touch()
        with tempfile.TemporaryDirectory(dir=target.parent, prefix=VERSION+".part-") as tmp:
            try:
                provision(target, Path(tmp), low)
            finally:
                print(file=sys.stderr)
        (target/".complete").touch()
        print("Self-test passed.")


def status(target, remove, apply):
    if remove and apply and target.parent.exists():
        require(target.parent.resolve() == target.parent.absolute(), "refusing linked store")
        with store_lock(target):
            if os.path.lexists(target):
                discard(target)
            sweep(target)
            print("Removed.")
        return
    exists = os.path.lexists(target)
    if exists:
        owned(target)
    size = size_of(target) if exists else 0
    state = "absent" if not exists else "ready" if ready(target) else "incomplete"
    print(f"{target}  {size/GB:.3f} GB  {state}")
    leftovers = list(parts(target)) if target.parent.exists() else []
    if leftovers:
        print(f"{len(leftovers)} temporary folders, {sum(map(size_of, leftovers))/GB:.3f} GB")
    if not remove:
        memory = gpu()
        print(f"NVIDIA {memory[0]} MiB, {memory[1]} MiB free" if memory else "No NVIDIA GPU detected.")
    elif exists or leftovers:
        print("Use remove --apply to delete.")


STANDS = 5  # Standing points along the route or across the survey.
DIRECTIONS = 8  # Equally spaced headings per point.
MAX_VIEWS = 48  # Leave room for one extra panorama on a complete walk.
MIN_STANDS = 3  # Warn about missing coverage below this count.
HEIGHT = 1.65  # Default eye height for hand-entered points, meters.
STAGGER = 20  # Turn alternating panoramas by this many degrees.
TILT = 8  # Upward tilt of the staggered views in degrees.
HFOV = 84  # Horizontal field of view shared with the trial.
WIDTH, HEIGHT_PX = 1440, 810  # Survey override dimensions.


def walk(scene, k):
    path = Path(scene.ROOT)/"tools/out/timeline.json"
    if not path.exists():
        return []
    frames = json.loads(path.read_bytes())["perFrame"]
    film = scene.film(required=False)
    if len(scene.DEFS) > 1:
        if not film:
            return []
        frames = [f for f, location in zip(frames, film["perFrame"], strict=True) if location["place"] == k]
    if not frames:
        return []
    return scene.to_place(k, [[f["x"], f["y"], f["z"]] for f in frames]).tolist()


def plan(k, room, route, survey, extra):
    import numpy as np

    a, n = np.asarray(room["A"]), np.asarray(room["N"])
    if route:
        distance = np.r_[0., np.linalg.norm(np.diff(route, axis=0), axis=1).cumsum()]
        targets = np.linspace(0, distance[-1], STANDS)
        points = list(dict.fromkeys(zip(*(np.interp(targets, distance, axis) for axis in np.array(route).T))))
    else:
        remaining = list(dict.fromkeys((v["x"], v["h"], v["z"]) for v in survey if v.get("place", 0) == k))
        points = []
        while remaining and len(points) < STANDS:
            pick = max(remaining, key=lambda p: min(math.dist(p, q) for q in points)) if points else remaining[0]
            points.append(pick)
            remaining.remove(pick)
    for value in extra:
        coords = list(map(float, value.split(",")))
        require(len(coords) in (2, 3) and all(map(math.isfinite, coords)), "expected --at U,V[,h]")
        x, z = room["C"] + coords[0]*a + coords[1]*n
        points.append((x, coords[2] if len(coords) == 3 else HEIGHT, z))
    require(len(points)*DIRECTIONS <= MAX_VIEWS, "at most 48 views")
    require(points, "no cameras here, use --at U,V or python -I tools/mkviews.py uvpano U,V")
    if len(points) < MIN_STANDS:
        print("Things may be missed. Add points with python -I tools/mkviews.py uvpano U,V ...")
    views = []
    for i, (x, h, z) in enumerate(points):
        for j in range(DIRECTIONS):
            angle = math.radians(j*360/DIRECTIONS + (i%2)*STAGGER)
            dx, dz = a*math.cos(angle) + n*math.sin(angle)
            views.append(dict(x=float(x), z=float(z), h=float(h), place=k, hfov=HFOV,
                              pitch=(i%2)*TILT, yaw=math.degrees(math.atan2(dz, dx))))
    return views


def room_views(views, room):
    """Same rays as Survey, in room meters for the drawer and lift."""
    import numpy as np

    basis = np.array([room["A"], room["N"]])
    result = []
    for v in views:
        u, w = basis @ (np.array([v["x"], v["z"]])-room["C"])
        yaw = math.radians(v["yaw"])
        x, y = basis @ [math.cos(yaw), math.sin(yaw)]
        result.append(dict(eye=[float(u), float(w), v["h"]], yaw=math.degrees(math.atan2(y, x)),
                           pitch=v["pitch"], hfov=v["hfov"]))
    return result


def drawing(root, choice):
    survey = root/"src/Survey.tsx"
    composition = root/"src/Composition.tsx"
    if (choice != "cpu" and survey.is_file() and composition.is_file()
            and "views?" in survey.read_text(encoding="utf-8")
            and "calculateMetadata" in composition.read_text(encoding="utf-8")):
        return "renderer"
    require(choice != "renderer", "renderer needs a Remotion project with custom Survey views")
    return "cpu"


def render(root, folder, views):
    import ff
    import gfxstills

    props = folder/"props.json"
    props.write_bytes(json.dumps(dict(views=views)).encode())
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        gfxstills.run([*ff.node_cli("@remotion/cli", "remotion"), "render", "Survey", tmp,
                       "--sequence", "--image-format=png", f"--props={props}", f"--frames=0-{len(views)-1}"],
                      root, folder/"render.log")
        for i, path in gfxstills.sequence(Path(tmp), range(len(views))).items():
            path.replace(folder/f"view-{i:02}.png")


def pictures(root, folder, views, draw):
    notice = " In a project with older engine files the renderer fetches fonts from the network." if draw == "renderer" else ""
    print(f"{len(views)} model views, drawing with {draw}.{notice}", flush=True)
    (folder/"views.json").write_bytes((json.dumps(views, allow_nan=False)+"\n").encode())
    if draw == "renderer":
        render(root, folder, views)


MAX_WORDS = 100  # Extra words per job.
WORD = 40  # Characters per word or phrase.
PROMPT = 4  # Words per detector call.
MAX_MASKS = 4096  # Bound pairwise overlap tables.
MAX_METADATA = 2**20  # Worker JSON byte limit.
MAX_RUNS = 16_000_000  # Bound uncompressed masks at 128 MB.
MAX_LINES = 26  # Reserve four lines for draw mode, coverage, GPU mode and totals.
LINE_WIDTH = 90  # Keep interactive suggestions short.
HALF = .5  # Strict majority for listed and covered shapes.
EXTRAS = 10  # Maximum finder suggestions after the model list.
PER_CARD = 15  # Five rows of three candidates.
TILE = (500, 240)  # Card tile dimensions in pixels.
CONTEXT = 32  # Minimum crop margin in pixels so a tiny selection stays recognizable.
PADDING = .2  # Additional context as a fraction of the longest side.
TINT = 105  # Alpha out of 255 for the saved cell overlay.
POSITION_VIEWS = 3  # Require this many views for high position confidence.
MASKS = "splat-walkthrough-object-masks"
MODEL = "splat-walkthrough-model"


def check_words(words):
    require(isinstance(words, list) and len(words) <= MAX_WORDS
            and all(isinstance(w, str) and 0 < len(w) <= WORD and any(c.isalnum() for c in w)
                    and all(c.isalnum() or c in " -" for c in w) for w in words), "invalid word list")


def vocabulary(extra):
    data = json.loads((SEGMENT/"words.json").read_bytes())
    words = [word for group in data["prompts"] for word in group]
    additions = [] if extra is None else [w.strip(" ").lower() for w in extra.split(",")]
    check_words(words)
    check_words(additions)
    words = list(dict.fromkeys(words+additions))
    return [words[i:i+PROMPT] for i in range(0, len(words), PROMPT)], data["groups"]


def depth(folder, number):
    import numpy as np

    path = folder/f"front-{number:02}.npy"
    plain(path)
    data = np.load(path, mmap_mode="r", allow_pickle=False)
    require(data.dtype == np.float32 and data.shape == (HEIGHT_PX, WIDTH)
            and np.isfinite(data).all() and data.min() >= 0, "invalid front depth")
    return data


def read_masks(folder, prompts, count):
    import numpy as np

    path = folder/"masks.json"
    require(plain(path).st_size <= MAX_METADATA, "oversize masks.json")
    items = json.loads(path.read_bytes())
    require(isinstance(items, list) and len(items) <= MAX_MASKS, "invalid mask count")
    path = folder/"masks.npz"
    plain(path)
    with zipfile.ZipFile(path) as archive:
        require(archive.namelist() == ["runs.npy"] and archive.getinfo("runs.npy").file_size <= MAX_RUNS*8+1024,
                "invalid mask archive")
        with archive.open("runs.npy") as stream:
            require(np.lib.format.read_magic(stream) == (1, 0), "invalid runs header")
            shape, order, dtype = np.lib.format.read_array_header_1_0(stream)
            require(dtype == np.dtype("<i4") and len(shape) == 2 and shape[1] == 2
                    and 0 <= shape[0] <= MAX_RUNS and not order, "invalid runs array")
            pairs = np.frombuffer(stream.read(), dtype="<i4").reshape(shape)
    allowed = {word for group in prompts for word in group}
    masks = []
    offset = 0
    for item in items:
        require(isinstance(item, dict) and set(item) == {"view", "label", "score", "start", "count"},
                "invalid mask record")
        v, name, score, start, n = (item[k] for k in ("view", "label", "score", "start", "count"))
        require(type(v) is int and 0 <= v < count and type(score) in (int, float) and 0 <= score <= 1
                and type(start) is int and start == offset and type(n) is int and 0 < n <= WIDTH*HEIGHT_PX
                and start+n <= len(pairs), "invalid mask metadata")
        offset += n
        if isinstance(name, str) and name in allowed:
            masks.append(dict(view=v, label=name, score=score, runs=pairs[start:offset]))
    require(offset == len(pairs), "unreferenced mask runs")
    return masks


def encode_mask(m, views):
    import base64

    return dict(view=m["view"], camera=views[m["view"]], size=[WIDTH, HEIGHT_PX], score=m["score"],
                runs=base64.b64encode(m["runs"].astype("<u4").tobytes()).decode())


def decode_mask(m):
    import base64
    import numpy as np
    import objects_lift as lift

    pairs = np.frombuffer(base64.b64decode(m["runs"], validate=True), "<u4").reshape(-1, 2)
    return lift.bitmap(pairs, (HEIGHT_PX, WIDTH))


def sightings(candidate):
    count = candidate["views"]
    return f"{count} view" + ("" if count == 1 else "s")


def visible_cells(folder, cameras, candidates, o):
    """Filter each front map once. Favor more visible saved cells, then a closer view."""
    import numpy as np
    import objects_lift as lift

    centers = {c["m"]: o.cell_centers(c["shape"]) for c in candidates}
    views = {c["m"]: {m["view"] for m in c["masks"]} for c in candidates}
    best, quality = {}, {}
    for v, camera in enumerate(cameras):
        numbers = [n for n in centers if v in views[n]]
        if not numbers:
            continue
        points = np.concatenate([centers[n] for n in numbers])
        ids, pixels, visible = lift.project(points, np.ones(len(points)), camera, depth(folder, v))
        # project returns the centers in input order, so each candidate owns one interval.
        ids, pixels = ids[visible], pixels[visible]
        ends = np.cumsum([len(centers[n]) for n in numbers])
        start = 0
        for n, end in zip(numbers, np.searchsorted(ids, ends)):
            take = slice(start, end)
            start = end
            if not len(ids[take]):
                continue
            cells = points[ids[take]]
            rank = (len(cells), -np.linalg.norm(cells.mean(0)-camera["eye"]))
            if rank > quality.get(n, (0, 0)):
                quality[n] = rank
                best[n] = v, pixels[take].copy(), cells, len(centers[n])
    return best


def cell_overlay(camera, pixels, centers, voxel):
    """Stamp a square one cell wide at each visible center, scaled to its depth."""
    import numpy as np
    import objects_lift as lift
    from PIL import Image

    eye, axes, focal = lift.camera(camera, WIDTH)
    radius = .5*voxel*focal / ((centers-eye) @ axes[2])
    y, x = np.divmod(pixels, WIDTH)
    x0, x1 = np.clip(np.rint([x-radius, x+radius]).astype(int), 0, WIDTH-1)
    y0, y1 = np.clip(np.rint([y-radius, y+radius]).astype(int), 0, HEIGHT_PX-1)
    # Four corner updates per cell and two prefix sums give the union of all squares.
    diff = np.zeros((HEIGHT_PX+1, WIDTH+1), np.int32)
    np.add.at(diff, (y0, x0), 1)
    np.add.at(diff, (y0, x1+1), -1)
    np.add.at(diff, (y1+1, x0), -1)
    np.add.at(diff, (y1+1, x1+1), 1)
    diff.cumsum(0, out=diff)
    diff.cumsum(1, out=diff)
    return Image.fromarray((diff[:-1, :-1] > 0).astype("uint8")*255)


def cards(folder, candidates, o, cameras):
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
    from scipy import ndimage

    font = ImageFont.load_default(size=17)
    choices = visible_cells(folder, cameras, candidates[:2*PER_CARD], o)
    for page in range(2):
        sheet = Image.new("RGB", (3*TILE[0], 5*TILE[1]), "#182029")
        pen = ImageDraw.Draw(sheet)
        for i, c in enumerate(candidates[page*PER_CARD:(page+1)*PER_CARD]):
            x, y = (i%3)*TILE[0], (i//3)*TILE[1]
            size = " x ".join(f"{d:.2f}" for d in c["size"])
            pen.text((x+10, y+193), f'm{c["m"]} "{c["suggested"]}"', font=font, fill="#ffdc54")
            pen.text((x+10, y+214), f'{size} m    {sightings(c)}', font=font, fill="white")
            selected = choices.get(c["m"])
            if selected is None:
                pen.text((x+10, y+90), "No saved cells visible", font=font, fill="white")
                continue
            v, pixels, centers, total = selected
            pen.text((x+490, y+214), f'view {v}    {len(centers)}/{total} cells', anchor="ra",
                     font=font, fill="#c1d6e6")
            image_path = folder/f"view-{v:02}.png"
            plain(image_path)
            with Image.open(image_path) as picture:
                require(picture.size == (WIDTH, HEIGHT_PX), "invalid model still")
                image = picture.convert("RGB")
            silhouette = cell_overlay(cameras[v], pixels, centers, c["shape"]["voxel"])
            left, top, right, bottom = silhouette.getbbox()
            margin = max(CONTEXT, round(PADDING*max(right-left, bottom-top)))
            bounds = (max(0, left-margin), max(0, top-margin), min(WIDTH, right+margin), min(HEIGHT_PX, bottom+margin))
            image, silhouette = image.crop(bounds), silhouette.crop(bounds)
            scale = min((TILE[0]-8)/image.width, (TILE[1]-52)/image.height)
            image = image.resize((round(image.width*scale), round(image.height*scale)), Image.Resampling.LANCZOS)
            silhouette = silhouette.resize(image.size, Image.Resampling.NEAREST)
            image.paste("#ff00ac", (0, 0, *image.size), silhouette.point(lambda a: a*TINT/255))
            pen_image = ImageDraw.Draw(image)
            # Outline the exterior only. Leave holes clear in the tint.
            outer = Image.fromarray(ndimage.binary_fill_holes(silhouette).astype("uint8")*255)
            contour = ImageChops.difference(outer.filter(ImageFilter.MaxFilter(3)),
                                            outer.filter(ImageFilter.MinFilter(3)))
            pen_image.bitmap((0, 0), contour, fill="#ffdc54")
            sheet.paste(image, (x+(TILE[0]-image.width)//2, y+4))
        dest = folder/f"card-{page+1}.jpg"
        if os.path.lexists(dest):
            plain(dest)
        sheet.save(dest, quality=90)


def cell_keys(o, centers):
    import numpy as np

    return np.ascontiguousarray(o.shape_grid(centers)).view("V24").ravel()


def pixel_agreement(centers, candidate, cameras, folder):
    """Project occupied cell centers in supporting views. Count distinct visible pixels."""
    import numpy as np
    import objects_lift as lift

    hits = total = 0
    for m in candidate["masks"]:
        v = m["view"]
        _, pixels, visible = lift.project(centers, np.ones(len(centers)), cameras[v], depth(folder, v))
        pixels = np.unique(pixels[visible])
        if len(pixels):
            hits += int(decode_mask(m).ravel()[pixels].sum())
            total += len(pixels)
    return hits, total


def overlaps(o, candidates, listed, groups, cameras=None, folder=None):
    import numpy as np

    others = [(name, shape, None) for name, shape in listed]
    others.extend((g["n"], g["shape"], g) for g in groups)
    prepared = []
    for name, shape, group in others:
        p = o.cell_centers(shape)
        prepared.append((name, group, p, cell_keys(o, p), p.min(0), p.max(0)))
    covered, partial = set(), {}
    for c in candidates:
        c.update(listed=[], overlaps=[], covered=[], partial=[], pixels={})
        points = o.cell_centers(c["shape"])
        keys = cell_keys(o, points)
        lo, hi = points.min(0), points.max(0)
        for name, group, p, other, low, high in prepared:
            if (hi < low-o.VOXEL).any() or (lo > high+o.VOXEL).any():
                continue
            shared = len(np.intersect1d(keys, other, assume_unique=True))
            if not shared:
                continue
            hits, total = pixel_agreement(p, c, cameras, folder) if cameras else (0, 0)
            c["pixels"][("n" if group else "id:")+str(name)] = [hits, total]
            majority = shared > HALF*len(other) and (not total or hits > HALF*total)
            if group is None:
                c["listed" if majority and shared > HALF*len(keys) else "overlaps"].append(name)
            elif majority:
                covered.add(name)
                c["covered"].append(name)
            else:
                partial.setdefault(name, []).append(c["m"])
                c["partial"].append(name)
    rest = [dict(n=g["n"], partial=partial.get(g["n"], []), size=g.get("size", []))
            for g in sorted(groups, key=lambda g: (bool(g.get("flags")), g.get("standsOn") != "floor",
                                                   -g.get("confidence", {}).get("extent", 0)))
            if g["n"] not in covered]
    return rest[:EXTRAS]


def summary(candidates, rest):
    lines = []
    for c in candidates:
        line = f'm{c["m"]} "{c["suggested"]}" {sightings(c)}'
        if c["listed"]:
            line += " listed as " + ", ".join(c["listed"])
        if c["overlaps"]:
            line += " ? overlaps " + ", ".join(c["overlaps"])
        if c["partial"]:
            line += " ? overlaps " + ", ".join(f"n{n}" for n in c["partial"])
        lines.append(line)
    shown = min(len(lines), MAX_LINES-len(rest))
    for line in lines[:shown]:
        print(line[:LINE_WIDTH])
    for group in rest:
        dims = "x".join(f"{d:.2f}" for d in group["size"])
        note = " ? overlaps "+", ".join(f"m{m}" for m in group["partial"]) if group["partial"] else ""
        print(f'finder n{group["n"]} {dims}m{note}'[:LINE_WIDTH])
    cut = f", {len(lines)-shown} omitted here" if shown < len(lines) else ""
    print(f"{len(lines)} candidates{cut}. See tools/out/objects/model.json and model/card-*.jpg.")


def run(target, args):
    override = os.environ.get("SPLAT_SEGMENT_WORKER")
    if not override:
        require(os.path.lexists(target), "model absent, use objects_model.py install")
    with store_lock(target):
        run_locked(target, args, False if override else require_gpu())


@contextmanager
def workspace(folder):
    with lock(folder/"run"):
        sweep(folder/"run")
        # Older runs used Python's generic temp prefix. Require their private job and views.
        for path in folder.iterdir():
            if not re.fullmatch(r"tmp[a-z0-9_]{8}", path.name) or path.resolve() != path.absolute():
                continue
            try:
                job = path/"job.json"
                if not plain(path/"views.json").st_size or plain(job).st_size > MAX_METADATA:
                    continue
                data = json.loads(job.read_bytes())
                if (not isinstance(data, dict) or data.get("mode") != "run"
                        or Path(data["weights"]).parts[-2:] != (VERSION, "weights")):
                    continue
                size_of(path)
            except (OSError, ValueError, TypeError, KeyError, RecursionError):
                continue
            shutil.rmtree(path)
        with tempfile.TemporaryDirectory(dir=folder, prefix="run.part-") as tmp:
            yield Path(tmp)


def run_locked(target, args, low):
    import objects as o
    import objects_lift as lift
    import scene

    prompts, groups = vocabulary(args.words)
    if not os.environ.get("SPLAT_SEGMENT_WORKER"):
        owned(target)
        require(ready(target), "incomplete or changed model files, use objects_model.py install")
    k = scene.place_index(args.place)
    scene.select(k)
    if not os.environ.get("SPLAT_SEGMENT_WORKER"):
        scanin.check_plain(scene.CFG["ply"], check_payload=True)
    rec = o.place_record(k)
    doc = o.load()
    o.check(doc)
    views = plan(k, rec["frame"], walk(scene, k), list(o.survey(k).values()), args.at)
    cameras = room_views(views, rec["frame"])
    folder = o.ROOT/"tools/out/objects/model"
    require(folder.resolve() == o.ROOT.resolve()/"tools/out/objects/model", "linked output folder")
    folder.mkdir(parents=True, exist_ok=True)
    draw = drawing(o.ROOT, args.draw)
    # A fresh directory prevents stale camera maps and writes through pre-existing links.
    with workspace(folder) as work:
        pictures(o.ROOT, work, views, draw)
        worker(target, work, dict(mode="run", place=k, views=cameras, draw=draw, low=low, prompts=prompts))
        masks = read_masks(work, prompts, len(views))
        data = build(o, lift, doc, k, rec, views, cameras, masks, groups, work)
        for file in work.iterdir():
            plain(file)
            file.replace(folder/file.name)
        path = folder.with_suffix(".json")
        o.atomic(path, data)
        o.atomic(path.with_suffix(".stamp"), dict(scan=rec["scan"], digest=o.digest(data)))
    summary(data["candidates"], data["finder"])


def build(o, lift, doc, k, rec, views, cameras, masks, groups, folder):
    cloud = o.Cloud(k)
    found = lift.lift(cloud.points, cloud.raw["op"], cloud.raw["smax"]*cloud.scale,
                      cameras, lambda v: depth(folder, v), masks, groups)
    candidates = []
    for number, obj in enumerate(found, 1):
        points = obj.pop("points")
        shape = o.make_shape(points, dict(id="candidate", place=k))
        center, size, yaw = o.box(points)
        kind = "person" if obj["suggested"] == "person" else "thing"
        candidates.append(dict(m=number, suggested=obj["suggested"], kind=kind, score=round(obj["score"], 6),
                               views=len({m["view"] for m in obj["masks"]}), at=center.round(6).tolist(),
                               size=size.round(6).tolist(), yawDeg=yaw, shape=shape,
                               masks=[encode_mask(m, views) for m in obj["masks"]]))
    del cloud
    listed = [(e["id"], o.read_shape(e)) for e in doc["objects"] if e["place"] == k]
    try:
        proposals = o.proposal_file(k, rec)["proposals"]
    except ValueError:
        proposals = []
        if o.survey(k):
            with redirect_stdout(io.StringIO()):
                o.propose(k, None)
            proposals = o.proposal_file(k, rec)["proposals"]
    rest = overlaps(o, candidates, listed, proposals, cameras, folder)
    cards(folder, candidates, o, cameras)
    require(o.place_record(k) == rec, "scan changed during run")
    return dict(format=MODEL, version=1, place=k, frame=rec["frame"], candidates=candidates, finder=rest)


def candidates_for(o, k, rec):
    path = o.ROOT/"tools/out/objects/model.json"
    why = "stale or missing, python -I tools/objects_model.py run --place "+str(k)
    try:
        data = json.loads(path.read_bytes())
        stamp = json.loads(path.with_suffix(".stamp").read_bytes())
        o.header(data, MODEL)
        require(data["place"] == k and not o.differs(rec["frame"], data["frame"])
                and not o.differs(rec["scan"], stamp["scan"]) and stamp["digest"] == o.digest(data), why)
        return {c["m"]: c for c in data["candidates"]}
    except (OSError, KeyError, TypeError, ValueError):
        raise ValueError(why) from None


def model_job(o, doc, k, entries, item, candidates):
    if "m" in item:
        require(set(item) <= {"m", "name", "kind", "words"}, "unexpected candidate field")
        check_words(item.get("words", []))
        action, arg = "add", item
    else:
        action = "grow" if "grow" in item else "replace"
        require(set(item)-{"said"} == {"id", action} and set(item[action]) == {"m"}, "expected grow or replace")
        arg = item[action]
        require(item["id"] in entries, "unknown object")
        entry = entries[item["id"]]
        if (entry.get("confirmed") or {}).get("by") == "user":
            said = item.get("said")
            require(isinstance(said, str) and said.strip() and said.isprintable(), "give the user's words in said")
    numbers = arg["m"] if isinstance(arg["m"], list) else [arg["m"]]
    require(numbers and all(type(n) is int and n in candidates for n in numbers)
            and len(set(numbers)) == len(numbers), "bad model number")
    chosen = [candidates[n] for n in numbers]
    if action == "add":
        if any(c["kind"] == "person" for c in chosen):
            item = dict(item, kind="person")
        entry = o.new_entry(doc, k, item, "", o.SINGLE)
        entries[entry["id"]] = entry
    return entry, "model-"+action, chosen


def selection(o, cloud, entry, action, chosen, old, pending, frame):
    import numpy as np

    key = entry["id"]
    parts = [o.members(cloud.points, c["shape"]) for c in chosen]
    masks = [m for c in chosen for m in c["masks"]]
    if action == "model-grow":
        parts.append(o.members(cloud.points, old))
        previous = pending.get(key)
        reference = entry.get("model", {}).get("masks", {})
        path = o.ROOT/f"src/objects/{key}.masks.json"
        if previous is None and reference and path.is_file():
            saved = json.loads(path.read_bytes())
            if o.digest(saved) == reference["digest"]:
                previous = saved
        if previous:
            # A scale check leaves the original camera evidence in its source frame.
            masks.extend(dict(m, frame=m.get("frame", previous["frame"])) for m in previous["masks"])
    count = len({o.digest([m.get("frame", frame), m["camera"]]) for m in masks})
    data = dict(format=MASKS, version=1, id=key, place=entry["place"], frame=frame, masks=masks)
    pending[key] = data
    entry["model"] = dict(suggested=chosen[0]["suggested"], score=round(sum(c["score"] for c in chosen), 6),
                          views=count, set=VERSION,
                          masks=dict(file=f"src/objects/{key}.masks.json", digest=o.digest(data)))
    entry["from"] = "agent+model+scan"
    entry["confirmed"] = None
    entry["confidence"]["position"] = o.PROPOSED if count >= POSITION_VIEWS else o.SINGLE
    if action == "model-replace":
        entry.update(flags=[], cuts=[], state="ok")
    return np.unique(np.concatenate(parts))


def save_masks(o, entry, data, backups):
    ref = entry["model"]["masks"]
    path = o.ROOT/ref["file"]
    require(o.digest(data) == ref["digest"], "wrong masks digest")
    if path.is_file():
        backup = path.with_suffix(".previous")
        o.atomic(backup, json.loads(path.read_bytes()))
        backups[path] = backup
    o.atomic(path, data)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("install", "status", "remove", "run"):
        cmd = commands.add_parser(name)
        cmd.add_argument("--store")
        if name == "install":
            cmd.add_argument("--accept", action="store_true")
        if name == "remove":
            cmd.add_argument("--apply", action="store_true")
        if name == "run":
            cmd.add_argument("--place", default="0")
            cmd.add_argument("--at", action="append", default=[])
            cmd.add_argument("--words")
            cmd.add_argument("--draw", choices=("cpu", "renderer", "auto"), default="cpu",
                             help="CPU draws offline (default, also auto). The renderer needs the "
                                  "network only in a project with older engine files.")
    argv = list(sys.argv[1:] if argv is None else argv)
    for i in reversed(range(len(argv)-1)):
        if argv[i] == "--at" and argv[i+1].startswith("-"):
            argv[i:i+2] = ["--at="+argv[i+1]]
    args = parser.parse_args(argv)
    root = Path(args.store or os.environ.get("SPLAT_ENGINES") or "~/splat-engines").expanduser()
    target = Path(os.path.abspath(root))/VERSION
    if args.command == "run":
        if args.draw == "auto":
            args.draw = "cpu"  # Older scripts must explicitly opt in to networked rendering.
        run(target, args)
    elif args.command == "install":
        install(target, args.accept)
    else:
        status(target, args.command == "remove", getattr(args, "apply", False))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("Stopped.")
    except (ValueError, OSError, KeyError, TypeError, IndexError, EOFError, RecursionError,
            OverflowError, zipfile.BadZipFile, scanin.ScanError) as exc:
        sys.exit("objects_model: " + " ".join(str(exc).split())[:82])

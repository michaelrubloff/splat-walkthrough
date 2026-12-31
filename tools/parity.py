"""The render check: does a branch draw the same frames, byte for byte, as its base? One command instead of an hour of
work by hand. It needs a GPU, a kit (made once from your scans) and `npm ci` in this checkout's review folder.

usage: python -I tools/parity.py run --base <ref|folder> --branch <ref|folder> --out <new folder> [options]
       python -I tools/parity.py kit --queensboro <scan.ply> --chambers <scan.ply> [--queensboro-sky <sky.ply>] [--snow <snow.ply>] --out <folder>
       python -I tools/parity.py list [--kit <folder>]

  run     render the kit's films on both sides and compare. Writes report.md and results.json to --out, with a
          side-by-side crop (base, branch, difference) for each frame that differs.
          The report is kept up to date while it runs, so a run that stops for any reason leaves one, marked NOT COMPLETE.
          A browser or server that does not start is tried once more, and the report says so.
          Exit code: 0 all identical, 1 a difference, 2 something could not be compared, 75 the GPU stayed in use
    --base, --branch  a commit, branch or tag of this repository, or a checkout folder (uncommitted changes included)
    --kit             the kit's folder; default: the SPLAT_PARITY_KIT environment variable
    --quick           three films instead of all: plain, night and fitted graphics
    --offline         require matching local packages and HYPERFRAMES_BROWSER_PATH. Never install missing packages
    --films, --kinds  only these, separated by commas (`list` names them)
    --adapters        hyperframes,remotion (default: both)
    --backends        webgpu (default), webgl2, or both. webgl2 forces the fallback that machines without WebGPU use
    --checks          frames,window (default), time
                        frames  final 1080p frames from each engine's own render command
                        window  the review window: exact frames, and the film's engine, view, scene and effect keys
                        time    ms per frame in the review window, in alternating rounds
    --slower          percent by which the branch's best round may be slower in `time` (default 10)
    --parallel        Remotion renders and review windows at once (default 2: base beside branch). HyperFrames allows one
                      render at a time for each user account, and gets that one beside them. `time` always runs alone
    --timeout         seconds for one render or window (default 900), without waiting for HyperFrames renders of others
    --wait            minutes to wait for the GPU lock (tools/gpulock.py), or for others' HyperFrames renders (default 60)
    --keep            keep every picture, not only those that differ
  kit     hard-link two scans into prepared film projects. The films' walks fit the Queensboro Plaza and Chambers Street
          scans; for others, change the files in tools/paritylib/films/ so that the lens sees the scan
  list    the kit's films

The kit, the work folder inside it and the scans must be on one volume. Engine installs come from SPLAT_ENGINES and
decoded scans from SPLAT_CACHE, as for every project. Scans are never written. Every render runs detached with a time
limit, and nothing it started outlives it. Runs on Windows, macOS and Linux.
"""
import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import deps
import gpulock
from paritylib import compare, jobs, kit

ROOT = Path(__file__).resolve().parent.parent
SIDES = ("base", "branch")
CHECKS = ("frames", "window", "time")
RUNNING = "it is still running, or it was ended from outside."
BENCH_FRAMES, ROUNDS = 60, 3


class ParityError(Exception):
    pass


def run_tool(command, cwd=None):
    r = subprocess.run([str(part) for part in command], cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                       encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
    if r.returncode:
        raise ParityError(f"{' '.join(map(str, command[:5]))} failed (exit {r.returncode}):\n{r.stdout.strip()[-1500:]}")
    return r.stdout.strip()


def is_checkout(folder):
    return (folder / "tools/engine_sync.py").is_file() and (folder / "core").is_dir()


def resolve_side(spec, target, repo=ROOT):
    """(checkout folder, description). A folder is used as it is; a ref is exported to `target`, which leaves the
    repository without a new worktree or branch."""
    folder = Path(spec).expanduser()
    if folder.is_dir() and is_checkout(folder.resolve()):
        folder = folder.resolve()
        try:
            commit = run_tool(["git", "-C", folder, "log", "-1", "--format=%h %s"])
            dirty = run_tool(["git", "-C", folder, "status", "--porcelain"])
        except ParityError:
            commit, dirty = "not a git checkout", ""
        return folder, f"{folder} ({commit}{', with uncommitted changes' if dirty else ''})"
    try:
        commit = run_tool(["git", "-C", repo, "rev-parse", "--verify", "--end-of-options", f"{spec}^{{commit}}"])
    except ParityError:
        raise ParityError(f"{spec} is neither a checkout folder nor a commit of {repo}") from None
    target.mkdir(parents=True)
    archive = target.with_suffix(".tar")
    run_tool(["git", "-C", repo, "-c", "core.autocrlf=false", "archive", "--format=tar", "-o", archive, commit])
    with tarfile.open(archive) as tar:
        tar.extractall(target, filter="data")
    archive.unlink()
    if not is_checkout(target):
        raise ParityError(f"{spec} has no tools/engine_sync.py")
    return target, f"{spec} ({run_tool(['git', '-C', repo, 'log', '-1', '--format=%h %s', commit])})"


def behind(base, branch, repo=ROOT):
    """A warning when the branch lacks commits of its base: their changes would show as the branch's differences."""
    try:
        count = int(run_tool(["git", "-C", repo, "rev-list", "--count", "--end-of-options", f"{branch}..{base}"]))
        start = run_tool(["git", "-C", repo, "merge-base", base, branch])[:10]
    except (ParityError, ValueError):
        return ""  # a side is a folder, or they share no history
    return (f"The branch lacks {count} commit{'s' if count != 1 else ''} of its base, so a difference may come from the base. "
            f"To see the branch's own, use --base {start}, where it started.") if count else ""


def ready_review(root, exported, own=ROOT / "review", *, offline=False):
    """Give an exported checkout's review window its packages: this checkout's, when the lockfiles match. A folder that
    someone named is never written to."""
    review = root / "review"
    if (review / "node_modules").exists():
        return
    if not exported:
        raise ParityError(f"the review window's checks need packages: run npm ci in {review}")
    lock = lambda folder: (folder / "package-lock.json").read_bytes().replace(b"\r\n", b"\n")
    if (own / "node_modules").is_dir() and lock(own) == lock(review):
        deps.make_link(own / "node_modules", review / "node_modules")
    elif offline:
        raise ParityError("offline: the installed Review lockfile does not match")
    else:
        deps.run_npm_ci(review)


def make_project(film_folder, checkout, adapter, project, *, offline=False, review_only=False):
    """A copy of a kit film with one side's engine: its own files copied, its scans linked, engine files synced."""
    shutil.copytree(film_folder / "src", project / "src")
    for scan in (film_folder / "public").iterdir():
        kit.link(scan, project / "public" / scan.name)
    kit.write(project / "package.json", json.dumps({"name": "parity-check", "dependencies": {adapter: "*"}}))
    run_tool([sys.executable, "-I", checkout / "tools/engine_sync.py", project])
    if review_only:  # The window uses Review's packages for both film export and playback.
        return
    if offline:
        install = deps.install_folder(project, deps.store_path())
        if not deps.is_complete(install) or deps.install_key(install) != deps.install_key(project):
            raise ParityError(f"offline: missing matching engine at {install}")
        deps.link_project(install, project)
    else:
        run_tool([sys.executable, "-I", checkout / "tools/deps.py", "install", project])


def remove(folder, attempts=20):
    """Delete a work folder. Links are removed as links; a scan's other links stay."""
    for _ in range(attempts):
        shutil.rmtree(folder, ignore_errors=True)
        if not folder.exists():
            return
        time.sleep(0.5)  # Windows releases a stopped browser's files late
    print(f"{folder} is still in use and stays for now; a later run deletes it", file=sys.stderr)


def claim_work(root):
    """A work folder for this run alone: the first of work/1, work/2, ... that no live run holds. Numbers are reused so
    that the engine installs' lists of projects do not grow with every run."""
    root.mkdir(parents=True, exist_ok=True)
    mine = {"pid": os.getpid(), "processStart": gpulock.process_start(os.getpid())}
    for n in range(1, 100):
        folder = root / str(n)
        with deps.store_lock(root):
            try:
                owner = jobs.read_json(folder / "owner.json") or {}
            except PermissionError:
                continue  # it may be a live run's
            except ValueError:
                owner = {}  # damaged; no live run leaves it so
            if folder.exists() and gpulock.same_process(owner.get("pid"), owner.get("processStart")):
                continue
            remove(folder, 2)  # a browser that was stopped inside a driver call can keep files open for long
            if folder.exists():
                continue
            folder.mkdir()
            jobs.write_json(folder / "owner.json", mine)
        return folder
    raise ParityError(f"no free work folder in {root}")


def run_name(pid):
    return re.sub(r"\W+", "_", f"{pid}-{gpulock.process_start(pid)}").replace("_", "-", 1)


def claim_temp(root):
    """A temporary folder for this run's browsers. It is apart from the work folder because Windows can keep files of an
    ended browser open for long; what earlier runs could not delete is deleted here once it is free."""
    root.mkdir(parents=True, exist_ok=True)
    for old in root.iterdir():
        pid = old.name.partition("-")[0]
        if not (pid.isdigit() and old.name == run_name(int(pid))):
            shutil.rmtree(old, ignore_errors=True)
    folder = root / run_name(os.getpid())
    folder.mkdir(exist_ok=True)
    return folder


def gpu_load():
    try:
        r = subprocess.run(["nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total",
                            "--format=csv,noheader"], capture_output=True, text=True, timeout=20)
        return "; ".join(r.stdout.strip().splitlines()) if r.returncode == 0 else "not read"
    except (OSError, subprocess.TimeoutExpired):
        return "not read (no nvidia-smi)"


def plan(films, checks, adapters, backends):
    """Every (check, film, engine, backend) to run. The review window runs on the HyperFrames copy of a film."""
    units = []
    for check in checks:
        for film in films:
            for engine in (adapters if check == "frames" else ("review window",) if film.get("window") else ()):
                if check == "frames" and engine not in film["adapters"]:
                    continue
                units += [{"check": check, "film": film["name"], "engine": engine, "backend": backend}
                          for backend in backends if backend in film["backends"]]
    if not units:
        raise ParityError("nothing to run: these films do not have these checks, adapters or backends")
    return units


class Run:
    work: Path  # both are set once the run has claimed them
    temp: Path

    def __init__(self, a, films, units, out):
        self.a, self.units, self.out = a, units, out
        self.films = {film["name"]: film for film in films}
        self.kit, self.checkouts, self.live = Path(a.kit).resolve(), {}, set()
        self.count, self.stopping = 0, False
        self.found, self.retries, self.saving = {}, [], threading.Lock()  # rows by the unit's id; first tries that did not start
        self.started = time.monotonic()
        self.info = {"base": a.base, "branch": a.branch, "gpu": "not read", "quick": a.quick, "checks": a.checks,
                     "backends": a.backends}

    @property
    def rows(self):
        return [row for unit in self.units for row in self.found.get(id(unit), [])]

    def save(self, stopped=None):
        """Write the report of what is compared so far. `stopped` says why that is not all."""
        waiting = []
        for unit in self.units:
            frames = self.films[unit["film"]]["frames"]
            if missing := compare.unmade(unit, frames, self.found.get(id(unit))):
                waiting.append(missing)
        info = {**self.info, "seconds": round(time.monotonic() - self.started, 1), "retries": self.retries,
                "notCompared": waiting}
        if stopped:
            info["stopped"] = stopped
        compare.write_report(self.out, info, self.rows)
        return info

    def project(self, side, unit):
        adapter = unit["engine"] if unit["check"] == "frames" else "hyperframes"
        return self.work / side / adapter / unit["film"]

    def prepare(self):
        """Make every project before the GPU lock is taken. The first of each engine and side makes its install."""
        wanted = {self.project(side, unit): (side, unit) for unit in self.units for side in SIDES}
        first = {(path.parent): path for path in reversed(wanted)}
        options = {"offline": True} if self.a.offline else {}

        def make(path):
            side = wanted[path][0]
            args = dict(options)
            if self.a.offline and not any(u["check"] == "frames" and self.project(side, u) == path for u in self.units):
                args["review_only"] = True
            make_project(self.kit / "films" / path.name, self.checkouts[side], path.parent.name, path, **args)
        for path in first.values():
            make(path)
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(make, wanted.keys() - set(first.values())))
        if any(unit["check"] != "frames" for unit in self.units):
            for root in self.checkouts.values():
                ready_review(root, self.work in root.parents, **options)

    def job(self, unit, side, bench=0, retry=True):
        self.count += 1
        tag = f"{self.count:03}-{unit['check']}-{unit['film']}-{unit['engine'].split()[-1]}-{unit['backend']}-{side}"
        temp = self.temp / tag  # what a stopped render leaves in the temporary folder is deleted with this one
        temp.mkdir(parents=True)
        spec = {"project": str(self.project(side, unit)), "backend": unit["backend"], "out": str(self.pictures(unit, side)),
                "frames": self.films[unit["film"]]["frames"], "env": {name: str(temp) for name in ("TEMP", "TMP", "TMPDIR")}}
        if self.a.offline:
            spec["browser"] = str(Path(os.environ["HYPERFRAMES_BROWSER_PATH"]).resolve())
            spec["env"].update(npm_config_offline="true", HF_TELEMETRY_DISABLED="1",
                               HYPERFRAMES_BROWSER_PATH=spec["browser"])
        if unit["check"] == "frames":
            spec.update(adapter=unit["engine"], look=bool(self.films[unit["film"]].get("look")))
        else:
            spec.update(review=str(self.checkouts[side] / "review"), bench=bench)
            if bench:
                spec["frames"] = []
        handle = jobs.start(self.work / "jobs" / tag, "render" if unit["check"] == "frames" else "window",
                            timeout=self.a.timeout, patience=self.a.wait * 60 + 60, **spec)
        self.live.add(handle)
        end = handle.cancel() if self.stopping else handle.wait()
        self.live.discard(handle)
        queue = f" after {end['waited']:.0f} s behind other renders" if end.get("waited", 0) >= 1 else ""
        print(f"  {tag}: {end['state']} in {end.get('seconds', 0):.0f} s{queue} (process {end['pid']})", flush=True)
        if end["state"] != "done":
            log = self.out / "logs" / f"{tag}.txt"
            log.parent.mkdir(exist_ok=True)
            shutil.copyfile(handle.log, log)
            reason = jobs.start_failure(log.read_text(encoding="utf-8", errors="replace")) if end["state"] == "failed" else None
            if reason and retry and not self.stopping:
                print(f"  it did not start: trying once more ({reason[:160]})", flush=True)
                self.retries.append({**unit, "side": side, "reason": reason, "log": f"logs/{log.name}"})
                return self.job(unit, side, bench, retry=False)
            raise ParityError(f"{side}: {end['error']} (logs/{log.name})")
        return end["result"]

    def pictures(self, unit, side):
        return self.out / "frames" / f"{unit['check']}-{unit['film']}-{unit['engine'].replace(' ', '-')}-{unit['backend']}" / side

    def both(self, unit, pool):
        """Run a unit on both sides, and return their results by side. Both end before a failure of one is raised, so that
        no render of this unit goes on beside the next."""
        pending = {side: pool.submit(self.job, unit, side) for side in SIDES}
        wait(pending.values())
        return {side: future.result() for side, future in pending.items()}

    def compare_frames(self, unit, results):
        rows = []
        if unit["check"] == "window":
            rows.append({**unit, "check": "keys", **compare.compare_keys(*(results[side]["keys"] for side in SIDES))})
        for frame in self.films[unit["film"]]["frames"]:
            pair = [self.pictures(unit, side) / f"{frame}.png" for side in SIDES]
            crop = self.out / "crops" / f"{pair[0].parent.parent.name}-{frame}.png"
            row = {**unit, "frame": frame, **compare.compare(*pair, crop, black=frame in self.films[unit["film"]].get("black", []))}
            if "crop" in row:
                row["crop"] = crop.relative_to(self.out).as_posix()
            if row["status"] == "identical" and not self.a.keep:
                for picture in pair:
                    picture.unlink()
            rows.append(row)
        return rows

    def measure(self, unit):
        rounds = {side: [] for side in SIDES}
        for n in range(ROUNDS):
            for side in SIDES if n % 2 == 0 else reversed(SIDES):  # so that a slow drift favors neither side
                rounds[side].append(self.job(unit, side, BENCH_FRAMES)["frameMs"])
        return [{**unit, **compare.compare_times(rounds["base"], rounds["branch"], self.a.slower)}]

    def attempt(self, unit, action):
        try:
            rows = action()
        except (ParityError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
            rows = [{**unit, "status": "failed", "error": str(exc)}]
        except Exception as exc:  # a fault of this tool costs one comparison, not the run
            traceback.print_exc()
            rows = [{**unit, "status": "failed", "error": f"{type(exc).__name__}: {exc}"}]
        if self.stopping and any(row["status"] == "failed" for row in rows):
            return  # it was canceled, so it says nothing about the pictures
        same = lambda retry: all(retry[key] == unit[key] for key in unit)
        if again := sorted({retry["side"] for retry in self.retries if same(retry)}):
            rows = [{**row, "retried": again} for row in rows]
        with self.saving:
            self.found[id(unit)] = rows
            try:
                self.save(RUNNING)
            except OSError as exc:
                print(f"the report could not be updated now: {exc}", file=sys.stderr)
        for row in rows:
            print(f"{row['check']} {row['film']} {row['engine']} {row['backend']} {row.get('frame', '')}: {compare.cell(row)}", flush=True)

    def execute(self):
        def stream(units, renders):
            for unit in units:
                if not self.stopping:
                    self.attempt(unit, lambda: self.compare_frames(unit, self.both(unit, renders)))
        shared = [unit for unit in self.units if unit["check"] != "time"]
        alone = [unit for unit in shared if unit["engine"] == "hyperframes"]
        with ThreadPoolExecutor(1) as single, ThreadPoolExecutor(self.a.parallel) as several, ThreadPoolExecutor(2) as streams:
            pending = [streams.submit(stream, alone, single),
                       streams.submit(stream, [unit for unit in shared if unit not in alone], several)]
            try:
                while not all(future.done() for future in pending):  # sleeping, so that Ctrl+C is heard on Windows
                    time.sleep(0.2)
            except BaseException:
                self.stop()
                raise
        for future in pending:
            future.result()
        for unit in self.units:
            if unit["check"] == "time":
                self.attempt(unit, lambda: self.measure(unit))

    def stop(self):
        self.stopping = True
        for handle in list(self.live):
            handle.cancel()


def names(text, allowed=None):
    values = [value.strip() for value in text.split(",") if value.strip()]
    unknown = set(values) - set(allowed or values)
    if unknown or (allowed and not values):
        raise argparse.ArgumentTypeError(f"choose from {', '.join(allowed)}")
    return values


def check(a):
    if a.offline and not Path(os.environ.get("HYPERFRAMES_BROWSER_PATH", "")).is_file():
        raise ParityError("offline: set HYPERFRAMES_BROWSER_PATH to a local browser")
    if not a.kit:
        raise ParityError("name the kit with --kit or SPLAT_PARITY_KIT (python -I tools/parity.py kit makes one)")
    films = kit.select(kit.read_manifest(Path(a.kit) / "manifest.json"), quick=a.quick, names=a.films, kinds=a.kinds)
    units = plan(films, a.checks, a.adapters, a.backends)
    if any(unit["check"] != "frames" for unit in units) and not (ROOT / "review/node_modules").is_dir():
        raise ParityError(f"the review window's checks need packages: run npm ci in {ROOT / 'review'}")
    out = Path(a.out).resolve()
    if out.exists() and any(out.iterdir()):
        raise ParityError(f"{out} is not empty; choose a new folder")
    out.mkdir(parents=True, exist_ok=True)
    run = Run(a, films, units, out)
    info, stopped = run.info, None
    try:
        run.save(RUNNING)  # a run that is killed before its first comparison leaves this one
        run.work = claim_work(run.kit / "work")
        run.temp = claim_temp(run.kit / "work/temp")
        for side in SIDES:
            run.checkouts[side], info[side] = resolve_side(getattr(a, side), run.work / f"{side}-source")
            print(f"{side}: {info[side]}", flush=True)
        if note := behind(a.base, a.branch):
            info["note"] = note
            print(note, flush=True)
        run.prepare()
        prepared = time.monotonic()
        print(f"{len(units)} comparisons, prepared in {prepared - run.started:.0f} s", flush=True)
        with gpulock.hold(f"render check {a.branch}", a.wait * 60):
            info["gpu"] = gpu_load()
            print(f"GPU: {info['gpu']}", flush=True)
            locked = time.monotonic()
            try:
                run.execute()
            finally:
                run.stop()
        info.update(prepareSeconds=round(prepared - run.started, 1), gpuSeconds=round(time.monotonic() - locked, 1))
    except BaseException as exc:
        stopped = f"{type(exc).__name__}{f': {exc}' if str(exc) else ''}."
        raise
    finally:
        try:
            info = run.save(stopped)
            print(f"{out / 'report.md'}\n{compare.markdown(info, run.rows).splitlines()[2]}", flush=True)
        finally:
            clean(run)
    return compare.report_verdict(info, run.rows)


def clean(run):
    """Delete the run's work folders, and the picture folders that it emptied."""
    if hasattr(run, "work"):
        remove(run.work)
    if hasattr(run, "temp"):
        shutil.rmtree(run.temp, ignore_errors=True)
    if (run.out / "frames").is_dir():
        for folder in sorted([run.out / "frames", *(run.out / "frames").rglob("*")], reverse=True):
            if folder.is_dir() and not any(folder.iterdir()):
                folder.rmdir()


def interrupted(*_):
    raise KeyboardInterrupt


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="backslashreplace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="action", required=True)
    r = commands.add_parser("run")
    r.add_argument("--base", required=True)
    r.add_argument("--branch", required=True)
    r.add_argument("--out", required=True)
    r.add_argument("--kit", default=os.environ.get("SPLAT_PARITY_KIT"))
    r.add_argument("--quick", action="store_true")
    r.add_argument("--offline", action="store_true")
    r.add_argument("--films", type=names, default=[])
    r.add_argument("--kinds", type=names, default=[])
    r.add_argument("--adapters", type=lambda t: names(t, kit.ADAPTERS), default=list(kit.ADAPTERS))
    r.add_argument("--backends", type=lambda t: names(t, kit.BACKENDS), default=["webgpu"])
    r.add_argument("--checks", type=lambda t: names(t, CHECKS), default=["frames", "window"])
    r.add_argument("--slower", type=float, default=10)
    r.add_argument("--parallel", type=int, default=2, choices=range(1, 9))
    r.add_argument("--timeout", type=float, default=900)
    r.add_argument("--wait", type=float, default=60)
    r.add_argument("--keep", action="store_true")
    k = commands.add_parser("kit")
    k.add_argument("--queensboro", required=True)
    k.add_argument("--queensboro-sky")
    k.add_argument("--snow", help="include the built-snow film using this snowbuild.py output")
    k.add_argument("--chambers", required=True)
    k.add_argument("--out", required=True)
    ls = commands.add_parser("list")
    ls.add_argument("--kit", default=os.environ.get("SPLAT_PARITY_KIT"))
    a = parser.parse_args(argv)
    try:
        if a.action == "kit":
            films = kit.build(a.out, {"queensboro": a.queensboro, "queensboro-sky": a.queensboro_sky, "chambers": a.chambers, "snow.ply": a.snow})
            print(f"{len(films)} films in {Path(a.out).resolve()}")
            return 0
        if a.action == "list":
            for film in kit.read_manifest(Path(a.kit) / "manifest.json" if a.kit else kit.FILMS / "films.json"):
                print(f"{film['name']:20} {film['kind']:20} {'quick ' if film.get('quick') else '      '}{film['exercises']}")
            return 0
        signal.signal(signal.SIGTERM, interrupted)
        return check(a)
    except gpulock.LockBusy as exc:
        print(f"parity: {exc}", file=sys.stderr)
        return gpulock.BUSY
    except (ParityError, kit.KitError, deps.DepsError, OSError) as exc:
        print(f"parity: {exc}", file=sys.stderr)
        return 2
    except Exception:  # Python's own exit code for this is 1, which here means a difference
        traceback.print_exc()
        return 2


if __name__ == "__main__":
    sys.exit(main())

"""Acceptance test for the shared engine installs (tools/deps.py) and the clean command (tools/clean.py) on one
machine. It was written for the first run on a Mac, where a project's links are symbolic links and not Windows
junctions, and runs the same on Windows and Linux. Requires the skill's normal Python and Node setup.

usage: python -I tools/deps_test.py <scan.ply> --out <new folder on the scan's volume>
                                    [--engines remotion,hyperframes,playcanvas] [--no-render] [--no-npm]
                                    [--other-volume <folder on another volume>] [--frames N]

Everything it makes is inside --out: the projects, a store of its own (--out/store, so ~/splat-engines is not
touched) and the folder to bring back (--out/bring-back: system.txt, one log per step, timings.json, result.txt).
Delete --out afterwards.

What it checks, for each engine:
  install   the first project installs the engine (npm ci, once); the second links it without npm and the store
            holds one install
  layout    node_modules is a real folder; every package is a link that resolves inside the store; a scope
            (@remotion) is a real folder of links; .bin holds the project's own shims and each one runs; the
            marker names the install
  works     tsc, export-timeline and export-track run through the links
  picture   (unless --no-render) the same frames rendered from a linked project and from a project with its own
            npm ci are byte for byte identical; for Remotion, two linked projects render at once and each keeps its
            own bundle cache, with none in the store
  npm       (unless --no-npm; needs the network) `npm install` and `npm ci` in a linked project leave every file of
            the install unchanged (size, time and mode: on a Mac npm sets modes on the scripts it links); the project then counts as having its own packages, `install` refuses without
            --replace and relinks with it
  remove    deleting a linked project with the system's own command (rm -rf; rd /s /q on Windows) and with Python
            leaves the store unchanged
  clean     a dry run deletes nothing; --all --apply removes node_modules, an image sequence and a draft, and keeps
            the scan (still a hard link), a master in out/ and the store; `install` puts the engine back
  moved     a renamed project still resolves its packages
and once, at the end:
  store     prune keeps every install in use, whether the store is named directly, through a symbolic link or (on
            a volume that ignores case) in another case; with --other-volume, a store on another volume links and
            resolves; when no project is left, prune --apply empties the store
  tests     test_deps.py, test_clean.py and test_decode_cache.py pass, including lock recovery and concurrent opens

By hand afterwards (the script prints this too): put a linked project in the Trash with the Finder, empty the
Trash, and run `python -I tools/deps.py status --store <out>/store`: the install must still be listed whole.
Exit code 1 if a check failed.
"""
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import time
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL / "tools"))
import deps  # noqa: E402
from mac_test import Results  # noqa: E402

PY = [sys.executable, "-I"]
WINDOWS = sys.platform == "win32"
ENGINES = ("remotion", "hyperframes", "playcanvas")


class Run(Results):
    def __init__(self, out, store, options):
        super().__init__(out / "bring-back")
        self.out, self.store, self.options = out, store, options
        self.env = dict(os.environ, SPLAT_ENGINES=str(store), SPLAT_CACHE=str(out / "splat-cache"))
        self.passed = []

    def command(self, label, cwd, args, env=None):
        """Results.command with this run's store in the environment."""
        saved = dict(os.environ)
        os.environ.update(env or self.env)
        try:
            return super().command(label, cwd, args)
        finally:
            os.environ.clear()
            os.environ.update(saved)

    def check(self, label, ok, detail=""):
        if ok:
            self.passed.append(label)
        else:
            self.fail(f"{label}: {detail}" if detail else label)
        return ok

    def seconds(self, label):
        return next(s["seconds"] for s in reversed(self.steps) if s["step"] == label)


def snapshot(install):
    """Every file of one install with its size, time and mode, as one digest: any write or chmod changes it."""
    digest, count = hashlib.sha256(), 0
    for path, dirs, files in os.walk(install):
        dirs.sort()
        for name in sorted(files):
            if name == deps.USERS:  # the record of linked projects is meant to change
                continue
            st = os.lstat(os.path.join(path, name))
            rel = os.path.relpath(os.path.join(path, name), install)
            digest.update(f"{rel}|{st.st_size}|{st.st_mtime_ns}|{st.st_mode:o}\n".encode())
            count += 1
    return digest.hexdigest()[:16], count


def new_project(run, label, engine, name, extra):
    run.command(label, run.out, [*PY, SKILL / "tools/new_scan.py", "--engine", engine, "--name", name,
                                 "--parent", run.out, "--ply", run.options.scan, "--tts-venv", os.devnull, *extra])
    return run.out / name


def check_layout(run, engine, project):
    nm = project / "node_modules"
    install = deps.shared_install(project)
    run.check(f"{engine}-layout-marker", install is not None and deps.is_complete(install), f"marker says {install}")
    run.check(f"{engine}-layout-real-folder", nm.is_dir() and not deps.is_link(nm), "node_modules is a link")
    if install is None:
        return
    wanted = deps.link_entries(install)
    inside = deps.link_target(install)
    bad = []
    for name, target in wanted.items():
        link = nm / name
        there = deps.link_target(link)
        if not deps.is_link(link) or there is None or there != deps.link_target(target) or inside not in there.parents:
            bad.append(name)
    run.check(f"{engine}-layout-links", not bad and len(wanted) > 5,
              f"{len(bad)} of {len(wanted)} packages are not links into the install, such as {bad[:3]}")
    scopes = sorted({n.split("/")[0] for n in wanted if "/" in n})
    run.check(f"{engine}-layout-scopes", all((nm / s).is_dir() and not deps.is_link(nm / s) for s in scopes),
              "a scope folder is a link")
    run.check(f"{engine}-layout-own", deps.own_packages(project) == [], f"own packages: {deps.own_packages(project)[:3]}")
    run.check(f"{engine}-layout-no-store-cache", not (install / "node_modules" / ".cache").exists(),
              "the install holds a bundle cache")
    # the shims: the project's own files, and each resolves to a script that is there
    shims = sorted((nm / ".bin").iterdir()) if (nm / ".bin").is_dir() else []
    run.check(f"{engine}-bin-own", bool(shims) and not deps.is_link(nm / ".bin"), ".bin is missing or a link")
    broken = [s.name for s in shims if not os.path.exists(s)]  # follows a symbolic link to ../<package>/<script>
    run.check(f"{engine}-bin-resolve", not broken, f"shims that lead nowhere: {broken[:3]}")
    if not WINDOWS:
        dull = [s.name for s in shims if not os.access(s, os.X_OK)]
        run.check(f"{engine}-bin-executable", not dull, f"shims that are not executable: {dull[:3]}")
        outside = [s.name for s in shims if s.is_symlink() and os.path.isabs(os.readlink(s))]
        run.check(f"{engine}-bin-relative", not outside, f"shims with an absolute target: {outside[:3]}")
    tsc = shutil.which("tsc", path=str(nm / ".bin"))
    if run.check(f"{engine}-bin-tsc-found", bool(tsc), "no tsc shim"):
        run.command(f"{engine}-bin-tsc-runs", project, [tsc, "--version"])


def render_frames(run, label, engine, project, folder):
    """Render the first frames as PNG; return their SHA-256 list in name order."""
    span = f"0-{run.options.frames - 1}"
    if engine == "remotion":
        cmd = ["node", "node_modules/@remotion/cli/remotion-cli.js", "render", "Preview", f"tools/out/{folder}",
               "--sequence", "--image-format=png", "--concurrency=1", "--frames=" + span]
        where = project / "tools/out" / folder
    else:
        wrapper = "pc_render" if engine == "playcanvas" else "hf_render"
        cmd = [*PY, f"tools/{wrapper}.py", "--out", f"out/{folder}", "--frames", span, "--png"]
        where = project / "out" / folder
    run.command(label, project, cmd)
    frames = sorted(p for p in where.rglob("*.png"))
    return [hashlib.sha256(p.read_bytes()).hexdigest() for p in frames]


def test_engine(run, engine):
    o = run.options
    a = new_project(run, f"{engine}-install-first", engine, f"{engine}_a", ["--install"])
    installs = [f for f, done, _, _ in deps.store_rows(run.store) if f.name.startswith(engine + "-") and done]
    run.check(f"{engine}-install-one", len(installs) == 1, f"{len(installs)} installs in the store")
    b = new_project(run, f"{engine}-install-second", engine, f"{engine}_b", ["--install"])
    installs = [f for f, done, _, _ in deps.store_rows(run.store) if f.name.startswith(engine + "-") and done]
    run.check(f"{engine}-install-shared", len(installs) == 1 and deps.shared_install(a) == deps.shared_install(b),
              "the second project did not share the first one's install")
    first, second = run.seconds(f"{engine}-install-first"), run.seconds(f"{engine}-install-second")
    run.check(f"{engine}-install-fast", second < max(15.0, first / 2), f"second {second} s against first {first} s")
    check_layout(run, engine, a)

    for step, cmd in [("tsc", ["node", "node_modules/typescript/bin/tsc", "--noEmit"]),
                      ("timeline", ["node", "scripts/export-timeline.mts"]),
                      ("track", ["node", "scripts/export-track.mts"]),
                      ("resolve", ["node", "-e", "require.resolve('three'); require.resolve('typescript')"])]:
        try:
            run.command(f"{engine}-works-{step}", a, cmd)
        except RuntimeError as exc:
            run.fail(exc)

    engine_install = deps.shared_install(a)
    before = snapshot(engine_install)
    if not o.no_render:
        c = new_project(run, f"{engine}-install-local", engine, f"{engine}_c", ["--install-local"])
        run.check(f"{engine}-local-own", bool(deps.own_packages(c)) and deps.shared_install(c) is None,
                  "--install-local did not give the project its own packages")
        run.command(f"{engine}-local-timeline", c, ["node", "scripts/export-timeline.mts"])
        run.command(f"{engine}-local-track", c, ["node", "scripts/export-track.mts"])
        own = render_frames(run, f"{engine}-render-own", engine, c, "dt_own")
        linked = render_frames(run, f"{engine}-render-linked", engine, a, "dt_linked")
        run.check(f"{engine}-picture-identical", len(own) == o.frames and own == linked,
                  f"{sum(x != y for x, y in zip(own, linked))} of {len(own)} frames differ "
                  f"({len(linked)} rendered from the linked project)")
        if engine == "remotion":  # two linked projects at once: each keeps its own bundle cache
            run.command(f"{engine}-b-timeline", b, ["node", "scripts/export-timeline.mts"])
            cmd = ["node", "node_modules/@remotion/cli/remotion-cli.js", "render", "Preview", "tools/out/dt_both",
                   "--sequence", "--image-format=png", "--concurrency=1", f"--frames=0-{o.frames - 1}"]
            logs = [open(run.folder / f"remotion-both-{p.name}.log", "wb") for p in (a, b)]
            procs = [subprocess.Popen(cmd, cwd=p, stdout=log, stderr=subprocess.STDOUT, env=run.env)
                     for p, log in zip((a, b), logs)]
            codes = [p.wait() for p in procs]
            for log in logs:
                log.close()
            run.check("remotion-both-rendered", codes == [0, 0], f"exit codes {codes}")
            both = [[hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted((p / "tools/out/dt_both").glob("*.png"))]
                    for p in (a, b)]
            run.check("remotion-both-identical", both[0] == own and both[1] == own, "frames differ from the own render")
            caches = [(p / "node_modules/.cache/webpack").is_dir() for p in (a, b)]
            run.check("remotion-cache-per-project", all(caches), f"bundle cache in the projects: {caches}")
            install = deps.shared_install(a)
            run.check("remotion-cache-not-shared", not (install / "node_modules/.cache").exists(),
                      "a bundle cache appeared in the install")
            run.check("remotion-browser-shared", (install / "node_modules/.remotion").is_dir()
                      and deps.is_link(a / "node_modules/.remotion"), "the headless browser is not in the install")
        run.check(f"{engine}-render-store-unchanged", snapshot(engine_install) == before, "a render wrote into the store")

    if not o.no_npm:
        npm = shutil.which("npm")
        for step, args in [("install", ["install", "--no-audit", "--no-fund"]), ("ci", ["ci", "--no-audit", "--no-fund"])]:
            try:
                run.command(f"{engine}-npm-{step}", b, [npm, *args])
            except RuntimeError as exc:
                run.fail(exc)
            run.check(f"{engine}-npm-{step}-store-unchanged", snapshot(engine_install) == before,
                      f"npm {step} in a linked project changed the store")
        run.check(f"{engine}-npm-own", bool(deps.own_packages(b)), "after npm the project has no packages of its own")
        try:
            deps.install(b, run.store, say=lambda *_: None)
            run.fail(f"{engine}-npm-refused: install replaced the project's own packages without --replace")
        except deps.DepsError:
            run.passed.append(f"{engine}-npm-refused")
        run.command(f"{engine}-npm-replace", run.out, [*PY, SKILL / "tools/deps.py", "install", b, "--replace"])
        run.check(f"{engine}-npm-relinked", deps.own_packages(b) == [] and deps.shared_install(b) is not None,
                  "--replace did not relink the project")
        run.check(f"{engine}-npm-replace-store-unchanged", snapshot(engine_install) == before, "--replace changed the store")

    # removal: the system's own command, then Python
    doomed = new_project(run, f"{engine}-install-doomed", engine, f"{engine}_d", ["--install"])
    run.command(f"{engine}-remove-system", run.out,
                ["cmd", "/c", "rd", "/s", "/q", str(doomed)] if WINDOWS else ["rm", "-rf", str(doomed)])
    run.check(f"{engine}-remove-system-gone", not doomed.exists(), "the project is still there")
    run.check(f"{engine}-remove-system-store-unchanged", snapshot(engine_install) == before, "rm changed the store")
    shutil.rmtree(b)
    run.check(f"{engine}-remove-python-store-unchanged", snapshot(engine_install) == before, "rmtree changed the store")

    # clean: a dry run, then everything it offers
    seq = a / "out" / "seq"
    seq.mkdir(parents=True, exist_ok=True)
    for i in range(25):
        (seq / f"frame_{i:04d}.png").write_bytes(b"png" * 100)
    master = a / "out" / f"{engine}_a_master_v1.mp4"
    master.write_bytes(b"master")
    (a / "tools" / "out").mkdir(parents=True, exist_ok=True)
    (a / "tools" / "out" / "pv.mp4").write_bytes(b"draft")
    scan = a / "public" / "scene.ply"
    links = os.stat(scan).st_nlink
    run.check(f"{engine}-scan-hard-link", links >= 2, f"st_nlink is {links}")
    run.command(f"{engine}-clean-dry", run.out, [*PY, SKILL / "tools/clean.py", a])
    run.check(f"{engine}-clean-dry-kept", (a / "node_modules").is_dir() and len(list(seq.iterdir())) == 25
              and (a / "tools/out/pv.mp4").is_file(), "the dry run deleted something")
    run.command(f"{engine}-clean-apply", run.out, [*PY, SKILL / "tools/clean.py", a, "--all", "--apply"])
    run.check(f"{engine}-clean-removed", not (a / "node_modules").exists() and not seq.exists()
              and not (a / "tools/out/pv.mp4").exists(), "node_modules, the sequence or the draft is still there")
    # the scan loses only the names that were inside what clean removed (HyperFrames keeps one in hyperframes/)
    run.check(f"{engine}-clean-kept", master.is_file() and scan.is_file() and 2 <= os.stat(scan).st_nlink <= links
              and (a / "src/motion.ts").is_file(), "the master, the scan or the code was touched")
    run.check(f"{engine}-clean-store-unchanged", snapshot(engine_install) == before, "clean changed the store")
    run.command(f"{engine}-reinstall", run.out, [*PY, SKILL / "tools/deps.py", "install", a])
    check_layout(run, engine + "-again", a)

    # a renamed project still finds its packages
    moved = a.with_name(a.name + "_moved")
    a.rename(moved)
    try:
        run.command(f"{engine}-moved-resolve", moved, ["node", "-e", "require.resolve('three')"])
        run.command(f"{engine}-moved-reinstall", run.out, [*PY, SKILL / "tools/deps.py", "install", moved])
    except RuntimeError as exc:
        run.fail(exc)
    return moved


def test_store(run, projects):
    store = run.store
    quiet = lambda *_: None  # noqa: E731
    in_use = [deps.shared_install(p) for p in projects]

    def keeps(named):
        unused = deps.prune(named, apply=False, say=quiet)
        return not any(deps.same_place(u, i) for u in unused for i in in_use if i)

    run.check("store-prune-keeps-used", all(in_use) and keeps(store), "prune lists an install in use")
    alias = run.out / "store-alias"
    try:
        os.symlink(store, alias, target_is_directory=True) if not WINDOWS else deps.make_link(store, alias)
        run.check("store-through-link", keeps(alias), "the store named through a link looks unused")
    except OSError as exc:
        run.fail(f"store-through-link: could not make a link ({exc})")
    other_case = store.with_name(store.name.upper())
    if other_case.exists() and os.path.samefile(other_case, store):  # a volume that ignores case
        run.check("store-other-case", keeps(other_case), "the store named in another case looks unused")
    else:
        run.passed.append("store-other-case (this volume tells case apart: not applicable)")
    if run.options.other_volume and projects:
        far = Path(run.options.other_volume).resolve() / "splat-deps-test-store"
        run.check("other-volume-is-other", os.stat(far.parent).st_dev != os.stat(run.out).st_dev,
                  f"{far.parent} is on the same volume as --out")
        twin = run.out / (projects[0].name + "_far")
        shutil.copytree(projects[0], twin, symlinks=True, ignore=shutil.ignore_patterns("node_modules", "out", "public"))
        try:
            run.command("other-volume-install", run.out, [*PY, SKILL / "tools/deps.py", "install", twin, "--store", far])
            run.command("other-volume-resolve", twin, ["node", "-e", "require.resolve('three')"])
        except RuntimeError as exc:
            run.fail(exc)
        finally:
            deps.remove_node_modules(twin)
            deps.prune(far, apply=True, say=quiet)
    for project in projects:
        deps.remove_node_modules(project)
    unused = deps.prune(store, apply=False, say=quiet)
    run.check("store-prune-lists-unused", len(unused) >= len(projects), f"{len(unused)} listed for {len(projects)} engines")
    run.check("store-prune-dry-kept", all(f.is_dir() for f in unused), "the dry run deleted an install")
    deps.prune(store, apply=True, say=quiet)
    run.check("store-prune-emptied", deps.store_rows(store) == [], "installs are left after prune --apply")


def system_text(out):
    lines = [f"{platform.system()} {platform.release()} {platform.machine()}", f"macOS {platform.mac_ver()[0]}",
             f"Python {platform.python_version()}"]
    probe = out / "CaseProbe.tmp"
    probe.write_text("x", encoding="utf-8")
    lines.append(f"volume ignores case: {(out / 'caseprobe.tmp').exists()}")
    probe.unlink()
    for cmd in (["node", "--version"], ["npm", "--version"], ["df", "-T", str(out)] if sys.platform.startswith("linux")
                else ["diskutil", "info", str(out)] if sys.platform == "darwin" else ["cmd", "/c", "ver"]):
        exe = shutil.which(cmd[0])
        try:
            text = subprocess.run([exe, *cmd[1:]], capture_output=True, text=True, timeout=60).stdout.strip() if exe else "?"
        except (OSError, subprocess.TimeoutExpired) as exc:
            text = str(exc)
        keep = [ln for ln in text.splitlines() if not cmd[0] == "diskutil" or "File System" in ln or "Volume Name" in ln]
        lines.append(f"{' '.join(cmd[:2])}: " + " / ".join(ln.strip() for ln in keep[:4]))
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("scan", type=Path, help="a small capture (.ply); it is hard-linked into each test project")
    ap.add_argument("--out", type=Path, required=True, help="new folder on the scan's volume")
    ap.add_argument("--engines", default=",".join(ENGINES))
    ap.add_argument("--no-render", action="store_true", help="skip the picture comparison (no GPU needed)")
    ap.add_argument("--no-npm", action="store_true", help="skip the npm-in-a-linked-project checks")
    ap.add_argument("--other-volume", type=Path, help="a folder on another volume, for a store there")
    ap.add_argument("--frames", type=int, default=4)
    o = ap.parse_args()
    o.scan = o.scan.resolve()
    engines = [e for e in o.engines.split(",") if e]
    if not o.scan.is_file() or any(e not in ENGINES for e in engines):
        ap.error("give a scan file, and engines from: " + ", ".join(ENGINES))
    out = o.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    run = Run(out, out / "store", o)
    (run.folder / "system.txt").write_text(system_text(out), encoding="utf-8")
    try:
        run.command("unit-tests", SKILL, [sys.executable, "-m", "unittest", "discover", "-s", "tools/tests", "-t",
                                          "tools/tests", "-p", "test_[dc][el]*.py"])
    except RuntimeError as exc:
        run.fail(exc)
    projects = []
    for engine in engines:
        try:
            projects.append(test_engine(run, engine))
        except (OSError, ValueError, RuntimeError, deps.DepsError) as exc:
            run.fail(f"{engine}: stopped: {exc}")
    try:
        test_store(run, projects)
    except (OSError, ValueError, RuntimeError, deps.DepsError) as exc:
        run.fail(f"store: stopped: {exc}")
    by_hand = ("By hand: make one more linked project (new_scan.py --install with SPLAT_ENGINES set to a store), put it "
               "in the Trash with the Finder, empty the Trash, then run deps.py status --store <that store>: the "
               "install must still be whole.")
    verdict = (["FAIL", *run.failures] if run.failures else ["PASS"]) + [f"{len(run.passed)} checks passed", by_hand]
    (run.folder / "result.txt").write_text("\n".join(verdict) + "\n", encoding="utf-8")
    (run.folder / "passed.txt").write_text("\n".join(run.passed) + "\n", encoding="utf-8")
    print("\n".join(verdict), run.folder, sep="\n")
    return int(bool(run.failures))


if __name__ == "__main__":
    sys.exit(main())

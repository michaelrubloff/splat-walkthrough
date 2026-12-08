"""Render the small Mac acceptance films. Requires the skill's normal Python and Node setup."""
import argparse
import json
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import time

SKILL = Path(__file__).resolve().parents[1]
PY = [sys.executable, "-I"]
ENGINES = ("playcanvas", "hyperframes", "remotion")

# A straight walk crosses the ring between the starter's two stops.
PORTAL = {"from": 0, "to": 1, "radius": 1.05, "center": 1.5,
          "entry": {"at": [3.5, 0], "face": [-1, 0]},
          "exit": {"at": [0, 0], "see": [1, 0]}}
CLOCK = '[{ ignite: 0.35, openS: 0.8, close: { a: ["arr", 1], o: 0.4 }, closeS: 0.8 }]'
EFFECTS = [
    {"kind": "unroll", "at": 0, "from": [0, 0, 1.4], "dir": [1, 0], "speed": 8, "reach": 8},
    {"kind": "ripple", "at": 1, "from": [2, 0, 0], "speed": 4, "amp": 0.25, "wave": 2, "life": 1},
    {"kind": "scan", "at": 2, "from": [0, 0, 0], "dir": [1, 0], "speed": 8, "depth": 3, "reach": 8},
    {"kind": "dissolve", "at": 3, "from": [2, 0, 1], "speed": 8, "reach": 6, "back": 4},
    {"kind": "snow", "at": 5, "grow": 0.5, "melt": 6, "meltS": 0.5},
    {"kind": "night", "at": 6.5, "fall": 0.6, "dawn": 8, "rise": 0.7,
     "stars": {"count": 600, "radius": 80},
     "sky": {"day": [[0.26, 0.42, 0.65], [0.55, 0.65, 0.72]],
             "night": [[0.03, 0.05, 0.12], [0.08, 0.11, 0.2]]}},
]

# Log the actual context in the generated Remotion test project. It normally prints no renderer.
GL_REPORT = """if (!initDone.current) {
        const gl = e.renderer.getContext();
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        console.log("gl renderer: " + gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));"""


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"starter changed: expected one {old!r}")
    return source.replace(old, new)


class Results:
    def __init__(self, folder):
        self.folder = folder
        folder.mkdir()
        self.steps = []
        self.failures = []

    def command(self, label, cwd, args):
        args = list(map(str, args))
        print(label, flush=True)
        log = self.folder / (label + ".log")
        start = time.monotonic()
        with log.open("wb") as stream:
            try:
                code = subprocess.run(args, cwd=cwd, stdout=stream, stderr=subprocess.STDOUT).returncode
            except OSError as exc:
                stream.write(str(exc).encode())
                code = 1
        self.steps.append({"step": label, "seconds": round(time.monotonic() - start, 2),
                           "exit": code, "log": log.name})
        (self.folder / "timings.json").write_text(json.dumps(self.steps, indent=2), encoding="utf-8")
        if code:
            raise RuntimeError(f"{label} exited {code} (see {log.name})")
        return log

    def check_renderer(self, label, log):
        text = log.read_text(encoding="utf-8", errors="replace")
        gpus = re.findall(r"\[splat\] gpu: (webgpu|webgl2), software=(true|false), adapter=([^\r\n]+)", text)
        if gpus:
            if any(sw == "true" or re.search("swiftshader|llvmpipe|software|basic render", ad, re.I)
                   for _, sw, ad in gpus):
                self.fail(f"{label}: software renderer reported in {log.name}")
            elif sys.platform == "darwin" and any(bk == "webgl2" and "metal" not in ad.lower() for bk, _, ad in gpus):
                self.fail(f"{label}: expected WebGPU or ANGLE Metal in {log.name}")
            return
        names = re.findall(r"gl renderer: ([^\r\n]+)", text)
        if not names or any(re.search("swiftshader|llvmpipe|software|basic render", n, re.I) for n in names):
            self.fail(f"{label}: hardware renderer unconfirmed in {log.name}")
        elif sys.platform == "darwin" and any("metal" not in n.lower() or "angle" not in n.lower() for n in names):
            self.fail(f"{label}: expected ANGLE Metal in {log.name}")

    def fail(self, exc):
        print(str(exc), file=sys.stderr, flush=True)
        self.failures.append(str(exc))


def apply_survey(scene, survey):
    for key in ("scale", "flipX", "rot", "floor", "room"):
        if key in survey:
            scene[key] = survey[key]


SHAPES = {
    "16:9": {"preview": (640, 360), "1080p": (1920, 1080), "meter": (320, 180)},
    "9:16": {"preview": (360, 640), "1080p": (1080, 1920), "meter": (180, 320)},
    "1:1":  {"preview": (360, 360), "1080p": (1080, 1080), "meter": (180, 180)},
    "4:5":  {"preview": (360, 450), "1080p": (1080, 1350), "meter": (192, 240)},
}


def run_film(engine, kind, project, options, results, starter, scene):
    label = engine + "-" + kind
    tier = "preview" if options.width == 640 else "1080p"
    out_w, out_h = SHAPES[options.shape][tier]
    meter_w, meter_h = SHAPES[options.shape]["meter"]
    blocking = starter
    if options.shape != "16:9":
        blocking = replace_once(blocking, 'export const SHAPE: Shape = "16:9";',
                                f'export const SHAPE: Shape = "{options.shape}";')
    scene_file = project / "src/scene.json"
    scene_file.write_text(scene, encoding="utf-8")
    if kind == "portal":
        results.command(label + "-link", project, [*PY, "tools/addplace.py", "second", options.second])
        cfg = json.loads(scene_file.read_text(encoding="utf-8"))
        if options.survey.get("places"):
            apply_survey(cfg["places"][0], options.survey["places"][0])
        cfg["portals"] = [PORTAL]
        scene_file.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
        # Frame the whole disc before the walk approaches, then keep looking beyond the exit.
        blocking = replace_once(blocking, "at(4.0, 0.0, 1.5)", "at(7.0, 0.0, 1.5)")
        blocking = replace_once(blocking, "u: 2.0, v: 0.0, dwell: 2.0, speed: 0.5",
                                "u: 5.0, v: 0.0, dwell: 2.0, speed: 0.65")
        blocking = replace_once(blocking, "PORTAL_KEYS: PortalKey[] = []", "PORTAL_KEYS: PortalKey[] = " + CLOCK)
    if kind == "effects":
        blocking = replace_once(blocking, "EFFECTS: FxCue[] = []", "EFFECTS: FxCue[] = " + json.dumps(EFFECTS))
    (project / "src/blocking.ts").write_text(blocking, encoding="utf-8")

    for check, cmd in [
        ("tsc", ["node", "node_modules/typescript/bin/tsc", "--noEmit"]),
        ("timeline", ["node", "scripts/export-timeline.mts"]),
        ("track", ["node", "scripts/export-track.mts"]),
        ("portalcheck", ["node", "scripts/portalcheck.mts"]),
        ("fxcheck", ["node", "scripts/fxcheck.mts"]),
        ("preflight", [*PY, SKILL / "tools/preflight.py", project, "--width", out_w, "--height", out_h]),
    ]:
        results.command(label + "-" + check, project, cmd)
    track = json.loads((project / "tools/out/track.json").read_text(encoding="utf-8"))
    frames = 60 if kind == "one" else track["frameCount"]
    video = Path("out") / (label + ".mp4")
    span = f"0-{frames - 1}"
    if engine == "remotion":
        comp = "Preview" if tier == "preview" else "Walkthrough"
        cmd = ["node", "node_modules/@remotion/cli/remotion-cli.js", "render", comp, video,
               "--props=tools/props_noaudio.json", "--codec=h264", "--image-format=png", "--crf=12",
               "--concurrency=1", "--log=verbose", "--frames=" + span]
    else:
        wrapper = "pc_render" if engine == "playcanvas" else "hf_render"
        cmd = [*PY, "tools/" + wrapper + ".py", "--out", video, "--frames", span, "--width", out_w, "--height", out_h,
               "--mode", "final"]
    if engine == "playcanvas" and kind == "effects":
        meter = Path("tools/out/effects-meter.mp4")
        results.command(label + "-meter", project, [*PY, "tools/pc_render.py", "--out", meter, "--width", meter_w,
                        "--height", meter_h, "--mode", "meter", "--dof", "splat", "--debug-opts", "noFx=true"])
        meter_log = results.folder / (label + "-meter-browser.log")
        shutil.copyfile(project / "tools/out/pc_render.log", meter_log)
        results.check_renderer(label + "-meter", meter_log)
        curve = results.folder / (label + "-exposure.json")
        results.command(label + "-exposure", project, [*PY, "tools/exposure.py", meter, curve])
        exposure = json.loads(curve.read_text(encoding="utf-8"))
        if len(exposure["ev"]) != frames or len(exposure["wb"]) != frames:
            raise ValueError(f"{label}: expected {frames} exposure and white balance samples")
        shutil.copyfile(curve, project / "src/generated/exposure.json")
        cmd.extend(["--dof", "splat"])
    try:
        render_log = results.command(label + "-render", project, cmd)
    finally:
        if engine != "remotion":
            detail = project / "tools/out" / (wrapper + ".log")
            if detail.exists():
                shutil.copyfile(detail, results.folder / (label + "-browser.log"))
    source = render_log if engine == "remotion" else results.folder / (label + "-browser.log")
    results.check_renderer(label, source)
    stills = {"one": "0.5", "portal": "0.7,1.5", "effects": "0.5,1.5,2.5,3.5,5.5,7.5"}[kind]
    if kind == "portal":
        crossing = next(f["frame"] for f in track["frames"] if f["film"]["place"] == 1)
        stills += f",{(crossing - 1) / track['fps']:.4f},{crossing / track['fps']:.4f}"
    try:
        results.command(label + "-shotqa", project, [*PY, "tools/shotqa.py", video, "--stills", stills,
                        "--skill", SKILL, "--", "--no-audio-ok", "--frames", frames])
    finally:
        for image in (project / "tools/out/shotqa").glob(label + "_*.png"):
            shutil.copyfile(image, results.folder / image.name)
    if kind == "one":
        share = Path("out") / (label + "_share.mp4")
        results.command(label + "-share", project, [*PY, "tools/share.py", video, share])
        results.command(label + "-share-qa", project, [*PY, SKILL / "tools/vidqa.py", share,
                        "--frames", frames, "--max-mib", 30, "--no-audio-ok"])
    results.command(label + "-after", project, [*PY, SKILL / "tools/preflight.py", project, "--width", out_w, "--height", out_h])


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("first", type=Path, help="small, level, meter-scale capture with a view along +X near its origin")
    ap.add_argument("second", type=Path, help="distinct small capture for the other side of the ring")
    ap.add_argument("--out", type=Path, required=True, help="new folder on the captures' volume")
    ap.add_argument("--survey", type=Path, help="optional scene.json with room transforms for these captures in order")
    ap.add_argument("--width", type=int, choices=(640, 1920), default=640)
    ap.add_argument("--shape", choices=("16:9", "9:16", "1:1", "4:5"), default="16:9")
    options = ap.parse_args()
    options.survey = json.loads(options.survey.read_text(encoding="utf-8")) if options.survey else {}
    options.first, options.second = options.first.resolve(), options.second.resolve()
    if not all(p.is_file() for p in (options.first, options.second)) or options.first.samefile(options.second):
        ap.error("supply two distinct capture files")
    out = options.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    results = Results(out / "bring-back")
    (results.folder / "system.txt").write_text(
        f"{platform.system()} {platform.release()} {platform.machine()}\nmacOS {platform.mac_ver()[0]}\n"
        f"Python {platform.python_version()}\nwidth {options.width}\nshape {options.shape}\n"
        f"input bytes {options.first.stat().st_size}, {options.second.stat().st_size}\n", encoding="utf-8")
    probes = [["node", "--version"], ["ffmpeg", "-version"], ["ffprobe", "-version"]]
    if sys.platform == "darwin":
        probes.extend([["sysctl", "-n", "hw.memsize"], ["sysctl", "-n", "machdep.cpu.brand_string"]])
    for cmd in probes:
        try:
            results.command(cmd[-1] if cmd[0] == "sysctl" else cmd[0], out, cmd)
        except RuntimeError as exc:
            results.fail(exc)
    for engine in ENGINES:
        project = out / engine
        try:
            results.command(engine + "-install", out, [*PY, SKILL / "tools/new_scan.py", "--engine", engine,
                            "--name", engine, "--parent", out, "--ply", options.first, "--install"])
            if engine == "remotion":
                component = project / "src/Walkthrough.tsx"
                wt_src = component.read_text(encoding="utf-8")
                if "onGpu" not in wt_src:
                    component.write_text(replace_once(wt_src, "if (!initDone.current) {", GL_REPORT), encoding="utf-8")
            if engine == "playcanvas":
                for check in ("fxmath-check", "portalmath-check"):
                    try:
                        log = results.command(check, project, ["node", f"scripts/{check}.mts"])
                        results.check_renderer(check, log)
                    except RuntimeError as exc:
                        results.fail(exc)
            starter = (project / "src/blocking.ts").read_text(encoding="utf-8")
            cfg = json.loads((project / "src/scene.json").read_text(encoding="utf-8"))
            apply_survey(cfg, options.survey)
            scene = json.dumps(cfg, indent=2)
            # Run effects last so their measured exposure belongs only to that film.
            for kind in ("one", "portal", "effects"):
                try:
                    run_film(engine, kind, project, options, results, starter, scene)
                except (OSError, ValueError, RuntimeError) as exc:
                    results.fail(exc)
        except (OSError, ValueError, RuntimeError) as exc:
            results.fail(exc)
    verdict = "\n".join(["FAIL", *results.failures]) if results.failures else "PASS automated checks; inspect the images"
    (results.folder / "result.txt").write_text(verdict + "\n", encoding="utf-8")
    print(verdict, results.folder, sep="\n")
    return int(bool(results.failures))


if __name__ == "__main__":
    sys.exit(main())

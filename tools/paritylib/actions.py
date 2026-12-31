"""What a detached job does with the GPU: render a film's frames with its own engine, or photograph the review window."""
import json
import re
import shutil
import sys
import time
from pathlib import Path

REVIEW = Path(__file__).resolve().parents[2] / "review"


def number(path):
    return int(re.search(r"\d+$", path.stem).group())


def check_gpu(text, backend):
    seen = re.findall(r"\[splat\] gpu: (\w+), software=(\w+)", text)
    if not seen:
        raise RuntimeError("the page never reported its GPU")
    if any(gpu != (backend, "false") for gpu in seen):
        raise RuntimeError(f"expected {backend} on a hardware GPU, got {seen}")


def collect(folder, frames, out):
    pictures = sorted(folder.glob("*.png"), key=number)
    if len(pictures) != len(frames):
        raise RuntimeError(f"expected {len(frames)} pictures, got {len(pictures)}")
    Path(out).mkdir(parents=True, exist_ok=True)
    for frame, picture in zip(frames, pictures):
        shutil.move(picture, Path(out) / f"{frame}.png")


def hyperframes_queued(log):
    """HyperFrames runs one render at a time for each user account, and says in its log when it waits for another."""
    try:
        with open(log, "rb") as stream:
            stream.seek(max(0, log.stat().st_size - 2000))
            lines = stream.read().decode("utf-8", "replace").strip().splitlines()
    except OSError:
        return False
    return "Waiting for another render to finish" in " ".join(lines[-2:])


def render(job):
    """The film's final 1080p frames as PNG, through the adapter's own documented render command."""
    spec = job.spec
    project, frames = Path(spec["project"]), spec["frames"]
    folder = project / "tools/out"
    folder.mkdir(parents=True, exist_ok=True)
    look = ["--look", "parity", "--held"] if spec["look"] else []
    job.run(["node", "scripts/export-track.mts", "--out", "tools/out/parity.json", *look], project)
    track = json.loads((folder / "parity.json").read_text(encoding="utf-8"))
    by_number = {frame["frame"]: frame for frame in track["frames"]}
    missing = [frame for frame in frames if frame not in by_number]
    if missing:
        raise RuntimeError(f"the film has no frame {missing}")
    if spec["adapter"] == "hyperframes":
        picked = {**track, "frames": [by_number[frame] for frame in frames], "frameCount": len(frames)}
        (folder / "parity-picked.json").write_text(json.dumps(picked), encoding="utf-8")
        log = folder / "hf_render.log"
        log.unlink(missing_ok=True)
        job.queued = lambda: hyperframes_queued(log)
        try:
            job.run([sys.executable, "-I", "tools/hf_render.py", "--track", "tools/out/parity-picked.json", "--mode", "final",
                     "--workers", "1", "--png", "--out", "tools/out/parity", "--res", "1080p",
                     *(["--debug-opts", "backend=webgl2"] if spec["backend"] == "webgl2" else [])], project)
        finally:
            text = log.read_text(encoding="utf-8", errors="replace") if log.is_file() else ""
            print(text)
    else:
        props = {"withAudio": False, "debug": {"shots": [{"f": frame} for frame in frames]}}
        if spec["backend"] == "webgl2":
            props["debug"]["backend"] = "webgl2"
        if spec["look"]:
            job.run(["node", "scripts/export-look.mts", "parity", "--held", "--out", "tools/out/parity-look.json"], project)
            props["look"] = json.loads((folder / "parity-look.json").read_text(encoding="utf-8"))
        (folder / "parity-props.json").write_text(json.dumps(props), encoding="utf-8")
        log = folder / "parity-remotion.log"
        with open(log, "wb") as stream:
            code = job.start([sys.executable, "-I", "tools/prio.py", "--", "npx", "remotion", "render", "Walkthrough",
                              "tools/out/parity", "--sequence", "--image-format=png", f"--frames=0-{len(frames) - 1}",
                              "--concurrency=1", "--props=tools/out/parity-props.json", "--log=verbose",
                              *([f"--browser-executable={spec['browser']}"] if spec.get("browser") else [])],
                             project, stream).wait()
        text = log.read_text(encoding="utf-8", errors="replace")
        print(text)
        if code:
            raise RuntimeError(f"the Remotion render ended with exit code {code}")
    check_gpu(text, spec["backend"])
    collect(folder / "parity", frames, spec["out"])


def window(job):
    """One project in the review window of its own checkout: frames, keys and, when asked, frame times."""
    spec = job.spec
    out, records = Path(spec["out"]), Path(spec["status"]).parent
    out.mkdir(parents=True, exist_ok=True)
    log, request, result = records / "server.log", records / "request.json", records / "window.json"
    with open(log, "wb") as stream:
        server = job.start(["node", Path(spec["review"]) / "review.mts", "serve", spec["project"], "--port", "0", "--res", "1080p",
                            "--no-open", "--no-scan-cache"], cwd=spec["review"], stdout=stream)
    try:
        while not (url := re.search(r"http://[\w.]+:(\d+)\s", log.read_text(encoding="utf-8", errors="replace"))):
            if server.poll() is not None:
                raise RuntimeError("the review window did not start: " + log.read_text(encoding="utf-8", errors="replace")[-800:])
            time.sleep(0.1)
        request.write_text(json.dumps({
            "port": int(url[1]), "project": spec["project"], "frames": spec["frames"], "backend": spec["backend"],
            "bench": spec["bench"], "out": str(out), "result": str(result)}), encoding="utf-8")
        job.run(["node", REVIEW / "scripts/parity-window.mts", request])
        return json.loads(result.read_text(encoding="utf-8"))
    finally:
        server.kill()
        server.wait()
        print("review window:\n" + log.read_text(encoding="utf-8", errors="replace"))


ACTIONS = {"render": render, "window": window}

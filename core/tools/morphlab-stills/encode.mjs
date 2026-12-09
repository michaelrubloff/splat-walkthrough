import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";

export function findFFmpeg(repo, project) {
  const helper = join(project, "tools/ff.py");
  const probe = "import runpy,sys; f=runpy.run_path(sys.argv[1]); print(f['find_ffmpeg']([sys.argv[2], *f['_local_md_files']()])[0])";
  const executable = execFileSync(process.platform === "win32" ? "python" : "python3", ["-I", "-X", "utf8", "-c", probe,
    existsSync(helper) ? helper : join(repo, "core/tools/ff.py"), join(repo, "projects.local.md")], { encoding: "utf8", windowsHide: true }).trim();
  const encoders = execFileSync(executable, ["-hide_banner", "-encoders"], { encoding: "utf8", windowsHide: true });
  if (!/\blibx264\b/.test(encoders)) throw Error("The configured ffmpeg needs the libx264 encoder: " + executable);
  return executable;
}

// Write one RGBA frame at a time. A successful callback releases backpressure before the browser sends another frame.
export function startEncoder(executable, destination, width, height, clip) {
  const temporary = destination + "." + randomUUID() + ".tmp";
  const child = spawn(executable, ["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba",
    "-video_size", width + "x" + height, "-framerate", String(clip.fps), "-i", "pipe:0", "-an",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "26", "-movflags", "+faststart", "-f", "mp4", temporary],
    { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  let detail = "";
  child.stderr.setEncoding("utf8").on("data", text => { detail = (detail + text).slice(-8192); });
  child.on("error", error => { detail += String(error); });
  child.stdin.on("error", error => { detail += String(error); });
  const closed = new Promise(ok => child.once("close", ok));
  let frames = 0;
  return {
    async frame(stream) {
      let bytes = 0;
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > width * height * 4) throw Error("Oversized RGBA frame " + frames);
        await new Promise((ok, fail) => child.stdin.write(chunk, error => error ? fail(Error(detail || error.message)) : ok()));
      }
      if (bytes !== width * height * 4) throw Error("Truncated RGBA frame " + frames);
      frames++;
    },
    async finish() {
      if (frames !== clip.frames) throw Error("Expected " + clip.frames + " frames, received " + frames);
      child.stdin.end();
      if (await closed !== 0) throw Error("ffmpeg failed: " + detail);
      await rename(temporary, destination);
    },
    async abort() {
      child.stdin.destroy();
      child.kill();
      await closed;
      await rm(temporary, { force: true });
    },
  };
}

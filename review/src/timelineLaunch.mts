import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pidAlive, readLiveState, stateFilePath } from "./stateFile.mts";

// Two prompts can arrive before a cold film export publishes window.json. Serialize
// just the launch, independently of the project's notes and editing locks.
async function claimLaunch(path: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const deadline = Date.now() + 95_000;
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        const lock = lstatSync(path);
        const age = Date.now() - lock.mtimeMs;
        const pid = lock.isFile() && lock.size <= 12 ? Number(readFileSync(path, "utf8")) : NaN;
        const expired = age > 100_000 || age < -2_000 ||
          (Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff ? !pidAlive(pid) : age > 2_000);
        // Leave a replacement owner's lock alone.
        if (expired && lstatSync(path).ino === lock.ino) rmSync(path, { force: true });
      } catch (race) {
        if ((race as NodeJS.ErrnoException).code !== "ENOENT") throw race;
      }
      if (Date.now() > deadline) throw new Error("Another Review timeline is still starting. Retry this project.");
      await delay(100);
    }
  }
}

// The CLI must return to the conversation, but only after the film and page both build.
// IPC keeps project log output separate from the one local URL returned to the caller.
function startBackground(project: string): Promise<string> {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, [resolve(import.meta.dirname, "../review.mts"), "timeline-worker", project], {
      detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Review took too long to start"));
    }, 90_000);
    child.once("error", err => { clearTimeout(timeout); reject(err); });
    child.once("exit", code => {
      clearTimeout(timeout);
      reject(new Error(`Review exited during startup (code ${code})`));
    });
    child.once("message", (message: { port?: number; error?: string }) => {
      clearTimeout(timeout);
      if (child.connected) child.disconnect();
      child.unref();
      if (message.error || !message.port || !Number.isInteger(message.port)) {
        reject(new Error(message.error || "Review did not return a port"));
      } else {
        accept(`http://127.0.0.1:${message.port}`);
      }
    });
  });
}

/** Reuse only a verified loopback window for this project. A headless server still needs a viewer. */
export async function launchTimeline(project: string, open?: (url: string) => void): Promise<string> {
  const root = resolve(project);
  if (!existsSync(resolve(root, "src", "motion.ts"))) throw new Error(`${root} is not a film project`);
  if (!statSync(resolve(root, "public", "scene.ply"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Restore the missing public/scene.ply scan link in ${root} before opening Review`);
  }
  const lock = resolve(dirname(stateFilePath(root)), "timeline.lock");
  await claimLaunch(lock);
  try {
    return await openProject(root, open);
  } finally {
    rmSync(lock, { force: true });
  }
}

async function openProject(root: string, open?: (url: string) => void): Promise<string> {
  const live = await readLiveState(root);
  const origin = live ? `http://127.0.0.1:${live.port}` : await startBackground(root);
  const url = origin + "/?timeline=1";
  const opened = resolve(dirname(stateFilePath(root)), "timeline.opened");
  if (live) {
    const response = await fetch(origin + "/api/state", { redirect: "error", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`Cannot read the open Review window at ${origin}`);
    const state = await response.json() as { pages?: number; error?: string };
    if (state.error) throw new Error(state.error);
    if (state.pages && state.pages > 0) return url;
    // The OS may still be opening a tab. Give it a few seconds to connect its event stream.
    const recent = lstatSync(opened, { throwIfNoEntry: false });
    if (recent?.isFile() && recent.size === url.length && Math.abs(Date.now() - recent.mtimeMs) < 5_000 &&
        readFileSync(opened, "utf8") === url) return url;
  }
  if (open) {
    open(url);
    rmSync(opened, { force: true });
    writeFileSync(opened, url, { flag: "wx" });
  }
  return url;
}

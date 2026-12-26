import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

export function headlessChrome(browser) {
  const override = browser || process.env.HYPERFRAMES_BROWSER_PATH;
  if (override) return resolve(override);
  function find(dir) {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true }).reverse()) {
      const path = join(dir, e.name);
      if (e.isFile() && /^chrome-headless-shell(?:\.exe)?$/.test(basename(path))) return path;
      const sub = e.isDirectory() && find(path);
      if (sub) return sub;
    }
  }
  for (const folder of ["hyperframes/chrome", "puppeteer"]) {
    const path = find(join(homedir(), ".cache", folder));
    if (path) return path;
  }
  throw Error("set HYPERFRAMES_BROWSER_PATH or --browser to the HyperFrames Chrome executable");
}

// `profile` names a browser profile to use and keep. The caller deletes it. Without one, each launch gets its own and
// removes it on close.
export function launchChrome(browser, url, { dxc = false, extraArgs = [], profile: kept, headed = false } = {}) {
  const profile = kept ?? mkdtempSync(join(tmpdir(), "morphlab-chrome-"));
  // The last launch's port file would send the caller to a browser that is gone.
  if (kept) rmSync(join(kept, "DevToolsActivePort"), { force: true });
  const angle = { win32: "d3d11", darwin: "metal", linux: "gl-egl" }[process.platform];
  // The same WebGPU flags HyperFrames uses for hardware renders; without use_dxc disabled, Windows can lose the adapter.
  const child = spawn(browser, [...(headed ? [] : ["--headless"]), "--enable-unsafe-webgpu", ...(dxc ? [] : ["--disable-dawn-features=use_dxc"]), "--ignore-gpu-blocklist",
    "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    "--enable-gpu-rasterization", "--use-gl=angle", "--use-angle=" + angle, "--disable-software-rasterizer",
    ...extraArgs, "--user-data-dir=" + profile, url],
    { stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
  const closed = new Promise(ok => child.once("close", ok));
  return { child, async close() {
    // Let Chrome shut down its renderer/GPU children before Windows releases their profile handles.
    const kill = () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
    const timeout = setTimeout(kill, 3000);
    try {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const [port, path] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).trim().split(/\r?\n/);
        const socket = new WebSocket("ws://127.0.0.1:" + port + path);
        socket.addEventListener("error", kill, { once: true });
        socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Browser.close" })), { once: true });
      }
    } catch {
      kill(); // Startup can fail before Chrome publishes its debugging endpoint.
    }
    await closed;
    clearTimeout(timeout);
    if (kept) return;
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch (error) {
      console.warn("Chrome profile cleanup left", profile, String(error));
    }
  } };
}

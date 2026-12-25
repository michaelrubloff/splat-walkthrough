import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs, promisify } from "node:util";
import { shownFilm } from "../src/page/lookPreview.ts";
import { isLookId } from "../src/lookId.ts";
import type { CompareState } from "../src/page/compare/compareView.ts";
import { closeChrome, headlessChrome, launchChrome, type Chrome } from "./cdp.mts";
import { compare, decode, encode } from "./frames.mts";
import { inspect, openPage } from "./liveWindow.mts";

type Frame = ReturnType<typeof decode>;
export const cuts = [0, 0.25, 0.5, 0.75, 1] as const;

export function checkCut(left: Frame, right: Frame, actual: Frame, at: number) {
  const { width, height } = left;
  if (right.width !== width || right.height !== height) throw Error("Reference dimensions differ.");
  const pixels = Buffer.alloc(left.pixels.length);
  // Use pixel centers independently of the engine's cut calculation.
  const differences = new Uint32Array(width);
  let referencePixels = 0, boundary = 0;
  while (boundary < width && boundary + 0.5 < at * width) boundary++;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = 4 * (y * width + x);
    const a = left.pixels.readUInt32LE(offset), b = right.pixels.readUInt32LE(offset);
    if ((a ^ b) & 0xffffff) {
      differences[x]++;
      referencePixels++;
    }
    pixels.writeUInt32LE(x < boundary ? a : b, offset);
  }
  const adjacent = [boundary - 1, boundary].filter(x => x >= 0 && x < width)
    .map(x => ({ x, different: differences[x] }));
  const minimumPixels = Math.ceil(width * height / 100);
  const distinct = referencePixels >= minimumPixels && adjacent.every(column => column.different > 0);
  // The handle lives outside the canvas. Even the two pixels beside it must match.
  const { diff, metrics } = compare({ width, height, pixels }, actual);
  return { diff, metrics: { ...metrics, referencePixels, minimumPixels, adjacent, distinct, pass: distinct && metrics.equalBytes } };
}

// Mount each reference from scratch. Only this tab's review app sees the
// selected film at boot. Its normal engine and Final controls draw the PNG.
export async function freshReference(page: Pick<Awaited<ReturnType<typeof openPage>>, "send" | "fresh">,
  info: Awaited<ReturnType<typeof inspect>>, id: string, previous: number) {
  if (id === "film") return page.fresh(info.state, previous);
  const { track, fxKey, fxWindows, background } = shownFilm(info.film, id);
  const data = JSON.stringify({ fx: track.fx, fxKey, fxWindows, background });
  const { identifier } = await page.send<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.pathname === "/app") {
      const original = window.fetch.bind(window);
      const { fx, fxKey, fxWindows, background } = JSON.parse(${JSON.stringify(data)});
      window.fetch = async (url, init) => {
        const response = await original(url, init);
        const target = new URL(url.url ?? url, location.href);
        if (!response.ok || target.origin !== location.origin) return response;
        if (target.pathname === "/api/state") return Response.json({ ...await response.json(), fxKey });
        if (target.pathname !== "/api/film") return response;
        const film = await response.json();
        return Response.json({ ...film, track: { ...film.track, fx, background: background ?? undefined },
          fxKey, fxWindows, background });
      };
    }
  ` });
  try {
    return await page.fresh({ ...info.state, fxKey }, previous);
  } finally {
    await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
}

export function timings(ms: number[]) {
  const sorted = ms.toSorted((a, b) => a - b);
  const n = sorted.length;
  if (!n || !sorted.every(Number.isFinite)) throw Error("Repeat the timing run with valid frames.");
  return { count: n, medianMs: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p90Ms: sorted[Math.ceil(0.9 * n) - 1] };
}

// The pictures are already compared. A slow shutdown on a busy machine must not
// change the result or hide an earlier error.
export async function endChrome(chrome: Chrome, timeout: number) {
  try {
    await closeChrome(chrome, timeout);
  } catch (cause) {
    console.warn("Ended the check's browser: " + (cause instanceof Error ? cause.message : String(cause)));
    chrome.child.kill("SIGKILL");
    chrome.child.unref();
  }
}

function outputDirectory(project: string, out: string) {
  let parent = resolve(out);
  while (!existsSync(parent)) parent = dirname(parent);
  const path = resolve(realpathSync.native(parent), relative(parent, resolve(out)));
  const rel = relative(project, path);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) throw Error("Choose an output folder outside the project.");
  mkdirSync(path, { recursive: true });
  if (existsSync(join(path, "results.json"))) throw Error("Choose a new output folder.");
  return path;
}

async function run() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    port: { type: "string" }, out: { type: "string" }, frames: { type: "string" },
    a: { type: "string", default: "film" }, b: { type: "string", default: "first-snow" },
    backend: { type: "string" }, browser: { type: "string" }, "reference-only": { type: "boolean" },
    "pixels-only": { type: "boolean" },
  } });
  const port = Number(values.port), { a, b } = values;
  if (positionals.length !== 1 || !values.out || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !values.frames || !/^\d+(,\d+)*$/.test(values.frames) || (values.backend && values.backend !== "webgl2") ||
      !isLookId(a) || !isLookId(b) || a === b) {
    throw Error("Run node scripts/check-compare.mts <project> --port <n> --out <dir> --a film --b first-snow --frames 225,389,778 [--backend webgl2].");
  }
  const frames = [...new Set(values.frames.split(",").map(Number))];
  const stop = new AbortController();
  const cancel = () => stop.abort(Error("Check canceled."));
  process.once("SIGINT", cancel);
  const timeout = setTimeout(() => stop.abort(Error("The check timed out. Inspect the server and GPU.")), 15 * 60_000);
  const results: Record<string, unknown> = { a, b, frames };
  let chrome: Chrome | undefined, output: string | undefined;
  try {
    const info = await inspect(port, stop.signal, positionals[0]);
    const count = info.film.track.frames.length;
    if (frames.some(f => f >= count)) throw Error("Choose frames from 0 through " + (count - 1) + ".");
    const looks = info.film.looks?.filter(l => !l.problem).map(l => l.id) ?? [];
    if (!values["reference-only"] && [a, b].some(id => id !== "film" && !looks.includes(id))) {
      throw Error("Add both requested looks to src/looks/ and check them in the review window.");
    }
    const dir = output = outputDirectory(info.project, values.out);
    const write = (name: string, data: Buffer) => writeFileSync(join(dir, name + ".png"), data, { flag: "wx" });
    const read = (name: string) => decode(readFileSync(join(dir, name + ".png")));
    chrome = launchChrome(headlessChrome(values.browser), "about:blank", { extraArgs: ["--enable-precise-memory-info"] });
    const page = await openPage(chrome!, stop, info, [], false, "", () => stop.signal.throwIfAborted());
    const { evaluate, send } = page;
    // Cut off cache uploads and any other writes in both documents. Keep cached reads.
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `
      const originalFetch = window.fetch.bind(window);
      window.fetch = (url, init) => {
        const method = init?.method ?? url?.method ?? "GET";
        if (method !== "GET" && method !== "HEAD") return Promise.reject(Error("Read-only check"));
        return originalFetch(url, init);
      };
      ${values.backend ? 'Object.defineProperty(navigator, "gpu", { value: undefined });' : ""}
    ` });
    const backend = values.backend ?? "webgpu";
    let previous = 0;
    for (const id of values["reference-only"] ? ["film"] : [a, b]) {
      const expected = await freshReference(page, info, id, previous);
      previous = expected.reloads;
      results.backend = page.backend();
      if (results.backend !== backend) throw Error("Check the requested graphics backend in Chrome.");
      if (expected.look !== null) throw Error("Clear the window's look preview and retry.");
      for (const f of frames) write("window-" + id + "-" + f, await page.png(f, expected));
    }
    if (values["reference-only"]) return;

    const call = <T,>(body: string) => evaluate<T>(`(async () => {
      const c = window.__compare;
      await c.ready;
      const result = await (async () => { ${body} })();
      const state = c.state();
      if (state.error || state.playing || state.backend !== ${JSON.stringify(backend)}) throw Error(state.error || "Unexpected page state");
      return result;
    })()`);
    async function open(params: Record<string, string>) {
      const query = new URLSearchParams({ a, ...(values.backend && { backend: values.backend }), ...params });
      const start = performance.now();
      await send("Page.navigate", { url: info.base + "/compare?" + query });
      for (;;) {
        await page.tick();
        try {
          const status = await evaluate<string>(`location.pathname !== "/compare" ? "" :
            window.__compare ? "ready" : document.querySelector("[data-failed]")?.textContent ||
            (!document.querySelector("#message") && document.readyState === "complete" ? document.body.innerText : "")`);
          if (!status) continue;
          if (status !== "ready") throw Error(status);
          const state = await call<CompareState>("return c.state()");
          if (state.a !== a || state.b !== (params.b ?? null)) throw Error("Check the selected versions.");
          return { state, openMs: performance.now() - start };
        } catch (cause) {
          if (!/context (was destroyed|with specified id|not found)|navigated or closed/i.test(String(cause))) throw cause;
        }
      }
    }
    const initial = await open({ single: "1" });
    results.initial = initial;
    const pair = (id: string) => call(`await c.setVersions(${JSON.stringify(a)}, ${JSON.stringify(id)});
      const s = c.state(); if(s.a !== ${JSON.stringify(a)} || s.b !== ${JSON.stringify(id)}) throw Error("Unexpected versions");`);
    const setCut = (at: number) => call("await c.setCut(" + at + ")");
    const full = !values.backend && !values["pixels-only"];
    async function memory(changes: number, sides: number) {
      await send("HeapProfiler.collectGarbage");
      const stats = await call<object>("return c.stats()");
      let gpuMiB: number[] | null = null;
      try {
        const { stdout } = await promisify(execFile)("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"],
          { windowsHide: true, signal: stop.signal, timeout: 10_000 });
        const samples = stdout.trim().split(/\r?\n/).map(Number);
        if (samples.every(Number.isFinite)) gpuMiB = samples;
      } catch { stop.signal.throwIfAborted(); }
      return { changes, sides, gpuMiB, ...stats };
    }
    const samples = full ? [await memory(0, 1)] : [];
    results.memory = samples;
    await pair(b);
    if (full) samples.push(await memory(0, 2));
    const checks: object[] = [];
    results.cuts = checks;
    for (const frame of frames) {
      const left = read("window-" + a + "-" + frame), right = read("window-" + b + "-" + frame);
      const ms = await call<number[]>(`return c.bench([${frame}])`);
      for (const at of cuts) {
        const png = await call<string>(`await c.setCut(${at});
          const s = c.state();
          if (s.frame !== ${frame} || s.at !== ${at}) throw Error("Wrong frame or cut");
          return c.png();`);
        const data = Buffer.from(png.split(",")[1], "base64");
        const name = frame + "-" + at;
        write("compare-" + name, data);
        const { metrics, diff } = checkCut(left, right, decode(data), at);
        write("diff-" + name, encode(diff));
        checks.push({ frame, at, drawMs: ms[0], ...metrics });
        if (!metrics.distinct) console.error("Frame %d at %s needs more contrast. Choose a frame with the look fully visible. At least 1%% of pixels and every adjacent column must differ.", frame, at);
        if (!metrics.pass) process.exitCode = 1;
      }
    }
    if (full) {
      const drag = await call<{ draws: number; ms: number[] }>(`
        const start = c.stats().draws, ms = [];
        for (let i = 0; i < 200; i++) {
          const t = performance.now();
          await c.setCut((i + 1) / 201);
          ms.push(performance.now() - t);
        }
        return { draws: c.stats().draws - start, ms };
      `);
      results.drag = { draws: drag.draws, ...timings(drag.ms) };
      if (drag.draws) process.exitCode = 1;
      await setCut(0.5);
      const other = looks.find(id => id !== a && id !== b) ??
        (info.film.track.fx?.items.length && a !== "none" && b !== "none" ? "none" : undefined);
      if (other) {
        results.alternate = other;
        for (let i = 1; i <= 50; i++) {
          await pair(i % 2 ? other : b);
          if (i % 5 === 0) samples.push(await memory(i, 2));
        }
      } else {
        results.memoryWarning = "Add another working look to src/looks/ and repeat the 50 changes.";
        process.exitCode = 1;
      }
      const benchmarks: object[] = [];
      results.benchmarks = benchmarks;
      for (const [shape, size] of [["16:9", "1080p"], ["9:16", "1080p"], ["16:9", "4K"]]) {
        // Avoid mistaking the previous document for the one being timed.
        await send("Page.navigate", { url: "about:blank" });
        for (;;) {
          await page.tick();
          try {
            if (await evaluate<boolean>('location.href === "about:blank"')) break;
          } catch (cause) {
            if (!/context (was destroyed|with specified id|not found)/i.test(String(cause))) throw cause;
          }
        }
        const { state, openMs } = await open({ single: "1", shape, size });
        for (const sides of [1, 2]) {
          if (sides === 2) await pair(b);
          for (const at of [0, 0.5]) {
            await setCut(at);
            const ms = await call<number[]>(`await c.bench([0,1,2]); return c.bench(Array.from({length:300}, (_,i) => i % ${count}))`);
            benchmarks.push({ shape, size, pixels: state.size, openMs, sides, at, ...timings(ms), ms });
          }
        }
      }
    }
    const after = await inspect(port, stop.signal, positionals[0]);
    if (after.state.bundleHash !== info.state.bundleHash || JSON.stringify(after.film) !== JSON.stringify(info.film)) {
      throw Error("The film changed during the check. Repeat with an idle project.");
    }
  } catch (cause) {
    results.error = String(cause);
    throw cause;
  } finally {
    clearTimeout(timeout);
    process.off("SIGINT", cancel);
    stop.abort();
    try {
      if (output) writeFileSync(join(output, "results.json"), JSON.stringify(results, null, 2) + "\n", { flag: "wx" });
    } finally {
      if (chrome) await endChrome(chrome, 15_000);
    }
  }
}

if (import.meta.main) await run();

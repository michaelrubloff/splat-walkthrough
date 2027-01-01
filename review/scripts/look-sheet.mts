// Local stills, captured through one exact Review window. Launch via tools/gpulock.py run.
// node review/scripts/look-sheet.mts <project> <new-folder> 0,35,80 <look-id> ...
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startServer } from "../src/server.mts";
import { sampleGpuMemoryUsedMiB } from "../src/machine.mts";
import { inspect, openPage } from "./liveWindow.mts";
import { headlessChrome, launchChrome, closeChrome, type Chrome } from "./cdp.mts";

export function selection(raw: string, names: string[], count: number) {
  const frames = [...new Set(raw.split(",").map(s => /^\d+$/.test(s) ? Number(s) : -1))];
  if (frames.length > 12 || frames.some(n => n < 0 || n >= count)) throw Error("Choose up to 12 valid frames");
  const ids = [...new Set(names)];
  if (!ids.length || ids.length > 12 || ids.some(id => !/^[a-z0-9][a-z0-9-]*$/.test(id))) {
    throw Error("Choose 1 to 12 saved look IDs");
  }
  return { frames, ids };
}

async function capture([projectDir, output, raw, ...names]: string[]) {
  if (!raw || !names.length) throw Error("Expected project, new output directory, comma-separated frames and saved look IDs");
  const out = resolve(output);
  mkdirSync(out);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(Error("Look comparison timed out")), 900000);
  let chrome: Chrome | undefined;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  const baseline = await sampleGpuMemoryUsedMiB();
  let peak = baseline, sampling = false, samples = 0;
  const probe = setInterval(async () => {
    if (sampling) return;
    sampling = true;
    try {
      const mib = await sampleGpuMemoryUsedMiB();
      if (mib !== null) { samples++; peak = Math.max(peak ?? 0, mib); }
    } finally { sampling = false; }
  }, 500);
  try {
    const start = performance.now();
    server = await startServer({ projectDir, res: "1080p", port: 0, open: false, scanCache: false });
    const info = await inspect(Number(new URL(server.url).port), stop.signal, projectDir);
    const scanStamps = info.film.scanStamps ?? {};
    const verifyScans = async () => {
      const response = await fetch(info.base + "/api/scan-stamps", { signal: stop.signal });
      if (!response.ok) throw Error("Could not verify scan identities");
      const actual = await response.json() as Record<string, string>;
      if (Object.keys(actual).length !== Object.keys(scanStamps).length ||
          Object.entries(scanStamps).some(([name, stamp]) => actual[name] !== stamp)) {
        throw Error("A scan changed while comparing looks. Reload the project and retry.");
      }
    };
    await verifyScans();
    const { frames, ids } = selection(raw, names, info.film.track.frameCount);
    for (const id of ids) {
      const look = info.film.looks?.find(l => l.id === id);
      if (!look || look.problem) throw Error(look?.problem ?? "Unknown look " + id);
    }
    const launched = performance.now();
    const extraArgs = ["--disable-background-networking"];
    if (process.env.SPLAT_PARITY_SINGLE_PROCESS === "1") extraArgs.push("--single-process", "--in-process-gpu",
      "--enable-gpu", "--js-flags=--no-opt --no-maglev --no-sparkplug");
    chrome = launchChrome(headlessChrome(), "about:blank", { extraArgs }) as Chrome;
    chrome.child.once("error", err => stop.abort(err));
    chrome.child.once("exit", code => stop.abort(Error("Browser exited " + code)));
    const page = await openPage(chrome, stop, info, [], false, "", () => stop.signal.throwIfAborted());
    const initial = await page.fresh(info.state);
    const ready = performance.now();
    const rows = [];
    const seen = new Map<string, string>();
    const sequence = [null, ...ids, null, ...ids, null];
    const parts: string[] = [];
    for (const [index, id] of sequence.entries()) {
      await verifyScans();
      const before = performance.now();
      await page.evaluate("window.__review.tryLook(" + JSON.stringify(id) + ")");
      const current = await page.ready();
      const switched = performance.now();
      if (current.look !== id || current.reloads !== initial.reloads || current.updates !== initial.updates ||
          current.bundleHash !== initial.bundleHash) throw Error("The selected film changed while switching looks");
      const key = id === null ? "control" : "look-" + id;
      const images = [];
      const repeat = index > ids.length;
      if (!repeat) parts.push("<h2>" + (id ?? "Current walk") + "</h2><section>");
      for (const n of frames) {
        const data = await page.png(n, current);
        const file = key + "-" + n + ".png";
        const sha256 = createHash("sha256").update(data).digest("hex");
        if (repeat) {
          if (seen.get(file) !== sha256) throw Error("Repeat differs at " + file);
        } else {
          writeFileSync(join(out, file), data, { flag: "wx" });
          parts.push('<a href="' + file + '"><img src="' + file + '" alt="Frame ' + n + '">Frame ' + n + "</a>");
          seen.set(file, sha256);
        }
        images.push({ file, sha256, bytes: data.byteLength });
      }
      if (!repeat) parts.push("</section>");
      rows.push({ id, repeat, switchMs: switched - before, captureMs: performance.now() - switched, images });
    }
    await verifyScans();
    const report = { format: "review-look-sheet", version: 1, approved: false, frames, rows, scanStamps,
      serverMs: launched - start, launchToFinalMs: ready - launched, elapsedMs: performance.now() - start,
      backend: page.backend(), gpu: initial.gl, samples, baselineMiB: baseline, peakMiB: peak,
      sceneKey: initial.sceneKey, walkKey: initial.walkKey, bundleHash: initial.bundleHash };
    writeFileSync(join(out, "results.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    writeFileSync(join(out, "index.html"), `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>One walk · Look comparison</title>
<style>body{color:#eef3ec;background:#152021;margin:4vw;font:16px system-ui}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:14px}img{width:100%;display:block;margin-bottom:6px}a{color:#9ad4c4}h2{margin-top:2em}</style>
<h1>One walk, ${ids.length} looks</h1><p>Exact Review stills · Final · 1080p · Local drafts. Every repeat matched.</p>
<a href="results.json">Timing, memory and image hashes</a>${parts.join("")}</html>`, { flag: "wx" });
  } finally {
    clearInterval(probe);
    clearTimeout(timer);
    stop.abort();
    try { if (chrome) await closeChrome(chrome, 20000); }
    finally { await server?.close(); }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await capture(process.argv.slice(2));

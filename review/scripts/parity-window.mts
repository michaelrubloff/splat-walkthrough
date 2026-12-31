// node review/scripts/parity-window.mts <request.json>
// One side of the review-window check that tools/parity.py runs: opens a served project in headless Chrome, saves the
// exact Final frames as PNG, and writes the film's keys, the backend and, when asked, frame times as JSON.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FilmDoc } from "../src/film-types.ts";
import { closeChrome, headlessChrome, launchChrome, type Chrome } from "./cdp.mts";
import { inspect, openPage } from "./liveWindow.mts";

type Request = { port: number; project: string; frames: number[]; backend: "webgpu" | "webgl2"; bench: number; out: string; result: string };
const request = JSON.parse(readFileSync(process.argv[2], "utf8")) as Request;
const stop = new AbortController();
let timer: NodeJS.Timeout | undefined;
const limit = (label: string) => {
  clearTimeout(timer);
  timer = setTimeout(() => stop.abort(Error("Timed out waiting for " + label)), 240_000);
};
const keys = ["engineKey", "compileKey", "viewKey", "sceneKey", "fxKey", "walkKey"] as const satisfies readonly (keyof FilmDoc)[];

let chrome: Chrome | undefined;
let open = false;
try {
  limit("the served film");
  const info = await inspect(request.port, stop.signal, request.project);
  const extraArgs = ["--disable-background-networking"];
  if (process.env.SPLAT_PARITY_SINGLE_PROCESS === "1") {
    extraArgs.push("--single-process", "--in-process-gpu", "--enable-gpu",
      "--js-flags=--no-opt --no-maglev --no-sparkplug");
  }
  chrome = launchChrome(headlessChrome(), "about:blank", { extraArgs }) as Chrome;
  chrome.child.once("error", err => stop.abort(err));
  chrome.child.once("exit", code => stop.abort(Error("Chrome ended with exit code " + code)));
  const page = await openPage(chrome, stop, info, [], false, "", limit);
  open = true;
  if (request.backend === "webgl2") {
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: 'Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined, configurable: true });',
    });
  }
  await page.fresh(info.state);
  if (page.backend() !== request.backend) throw Error(`Expected ${request.backend}, got ${page.backend()}`);
  for (const frame of request.frames) writeFileSync(join(request.out, frame + ".png"), await page.png(frame));

  let frameMs: number[] = [];
  if (request.bench) {
    limit("frame times");
    const step = Math.max(1, Math.floor(info.film.track.frames.length / request.bench));
    await page.evaluate("window.__review.bench(0, 10, 1)"); // the first frames build pipelines
    ({ frameMs } = await page.evaluate<{ frameMs: number[] }>(`window.__review.bench(0, ${request.bench}, ${step})`));
    if (frameMs?.length !== request.bench) throw Error("The window returned no frame times");
  }
  const film = info.film as unknown as Record<string, unknown>;
  writeFileSync(request.result, JSON.stringify({
    keys: Object.fromEntries(keys.map(key => [key, film[key] ?? null])), backend: page.backend(), frameMs,
  }));
} catch (err) {
  // tools/paritylib/jobs.py looks for this line. Nothing of the film was loaded yet, so another try cannot hide a fault of it.
  if (!open) console.error("[parity] the review window or its browser did not start");
  console.error(stop.signal.aborted ? stop.signal.reason : err);
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  stop.abort();
  if (chrome) await closeChrome(chrome, 20_000).catch(err => console.error(err));
}
// The process ends by itself: process.exit() right after a fetch can end Node 24 on Windows with 0xC0000409 in place of
// the exit code. The requests, the event stream and the DevTools socket ended with `stop`, the browser is closed. Should
// something still hold on, this says so and ends the process late.
setTimeout(() => {
  process.stderr.write("[parity] something was still open 10 s after the end, so the process was stopped\n", () => process.exit());
}, 10_000).unref();

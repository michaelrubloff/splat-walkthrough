import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { MeasureResult } from "../src/page/measure.ts";
import type { ReviewState } from "../src/page/main.ts";
import { closeChrome, connect, headlessChrome, launchChrome, type Chrome } from "./cdp.mts";
import { inspect } from "./liveWindow.mts";
import {
  median, parseSpeedOptions, plan, rowLine, stats, table, usage, type Row, type SpeedOptions, type SpeedRun, type WindowName,
} from "./speed-cases.mts";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0];

export type Opened = Awaited<ReturnType<typeof connect>> & {
  marks: Record<string, number>; console: string[]; settled: (want?: ReviewState["exact"][]) => Promise<ReviewState>;
};
type OpenOptions = Pick<SpeedOptions, "browser" | "headed" | "timeout"> & { profile?: string };

/** Open one window in its own Chrome, do `work`, and close that Chrome whatever happens. */
export async function withPage<T>(url: string, o: OpenOptions, run: AbortSignal,
  work: (page: Opened, limit: (label: string) => void) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const { signal } = stop;
  const interrupt = () => stop.abort(run.reason);
  run.throwIfAborted();
  run.addEventListener("abort", interrupt, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const limit = (label: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(Error("Timed out waiting for " + label)), o.timeout);
  };
  let chrome: Chrome | undefined;
  try {
    limit("Chrome");
    chrome = launchChrome(headlessChrome(o.browser), "about:blank", { profile: o.profile, headed: o.headed }) as Chrome;
    chrome.child.once("error", err => stop.abort(err));
    chrome.child.once("exit", code => stop.abort(Error("Chrome exited: " + code)));
    const marks: Record<string, number> = {}, lines: string[] = [];
    const page = await connect(chrome, "about:blank", stop, (step, _, ms) => {
      if (step.startsWith("open:")) marks[step.slice(5)] ??= ms;
    }, line => lines.push(line));
    await page.send("Page.enable");
    limit("the window to open");
    await page.send("Page.navigate", { url });
    const settled: Opened["settled"] = async (want = ["exact"]) => {
      for (;; await sleep(50, undefined, { signal })) {
        let state: ReviewState | undefined;
        try {
          state = await page.evaluate<ReviewState | undefined>("window.__review?.state()");
        } catch (err) {
          if (!/context (was destroyed|with specified id|not found)|navigated or closed/i.test(String(err))) throw err;
        }
        if (state?.error) throw Error(state.error);
        if (state?.render?.render.status === "running") throw Error("The window is rendering: wait until it is idle");
        if (state?.ready && state.exact === "close") throw Error("The window draws in software, so its times mean nothing");
        if (state?.ready && !state.playing && want.includes(state.exact)) return state;
      }
    };
    return await work({ ...page, marks, console: lines, settled }, limit);
  } catch (err) {
    throw signal.aborted ? signal.reason : err;
  } finally {
    clearTimeout(timer);
    run.removeEventListener("abort", interrupt);
    stop.abort();
    if (chrome) await closeChrome(chrome, o.timeout);
  }
}

/** Click a window size and wait until it is drawn. */
export async function pickSize(page: Opened, size: string) {
  const button = `document.querySelector('[data-size="${size}"]')`;
  if (!await page.evaluate(`!!${button}`)) throw Error("This project's window cannot change size");
  await page.evaluate(button + ".click()");
  while (!await page.evaluate(`${button}.getAttribute("aria-pressed") === "true" && !${button}.disabled`)) await sleep(50);
  await page.settled();
}

async function gpuBusy() {
  try {
    const { stdout } = await promisify(execFile)("nvidia-smi", ["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
      { windowsHide: true, timeout: 10_000 });
    const values = stdout.trim().split(/\r?\n/).map(Number);
    return values.every(Number.isFinite) ? Math.max(...values) : null;
  } catch {
    return null; // No NVIDIA card or tool.
  }
}

async function measureRun(run: SpeedRun, o: SpeedOptions, base: string, signal: AbortSignal, profile?: string): Promise<Partial<Row>> {
  return withPage(`${base}/app?${run.query}`, { ...o, profile }, signal, async (page, limit) => {
    const version = await page.call<{ product?: string }>("Browser.getVersion");
    const about = async () => ({ browser: version.product, adapter: (await page.settled(["exact", "sharpening"])).gl,
      backend: page.console.map(line => /^\[review\] gpu: (\w+)/.exec(line)?.[1]).find(Boolean) });
    if (!run.spec) {
      limit("the scan to open");
      const end = run.query.includes("rest=hold") ? "first-frame" : "exact-frame";
      while (page.marks[end] === undefined) {
        await page.settled(["exact", "sharpening"]);
        await sleep(20);
      }
      const copies = page.console.filter(line => line.startsWith("[timing] open:cache "));
      if (!copies.length || copies.some(line => line.endsWith(" miss"))) {
        throw Error("no saved copy of the scan was used: open the window once, wait until review/out/scan-cache is written, and run this case again");
      }
      return { ...await about(), marks: page.marks };
    }
    await page.settled();
    if (!await page.evaluate("typeof window.__review.measure === 'function'")) throw Error("This window's page has no measuring hook");
    limit("the window size");
    await pickSize(page, run.size);
    limit("the frames");
    const profiled = run.id === "A8";
    if (profiled) {
      await page.call("Profiler.enable");
      await page.call("Profiler.start");
    }
    const { frameMs, updateMs, switchMs, gpu, splats, reference, backend, adapter } =
      await page.evaluate<MeasureResult>(`window.__review.measure(${JSON.stringify(run.spec)})`);
    const found = { splats, reference, backend, adapter, browser: version.product };
    if (switchMs) return { ...found, switchMs };
    if (!profiled) return { ...found, frames: run.spec.frames.length, ...stats(frameMs), updateMedianMs: median(updateMs.flat()), gpu };
    const { profile: cpu } = await page.call<{ profile: unknown }>("Profiler.stop");
    const cpuProfile = o.out.replace(/\.jsonl$/i, "") + "-A8.cpuprofile";
    writeFileSync(cpuProfile, JSON.stringify(cpu));
    // Only the frame after each jump counts.
    const landed = frameMs.map(pass => pass[1]);
    return { ...found, frames: landed.length, firstMs: [landed[0]], medianMs: median(landed), p90Ms: Math.max(...landed),
      updateMedianMs: median(updateMs.map(pass => pass[1])), cpuProfile };
  });
}

export async function run(o: SpeedOptions) {
  const { runs, skipped } = plan(o);
  if (o.list) {
    for (const r of runs) console.log([r.id, "#" + r.run, r.window, r.size, r.label].join("  "));
    for (const line of skipped) console.log(line);
    return [];
  }
  const stop = new AbortController();
  const interrupt = () => stop.abort(Error("Interrupted"));
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const profiles = new Map<WindowName, string>();
  const warmed = new Set<string>();
  const rows: Row[] = [];
  try {
    // Refuse a wrong window before anything is timed.
    const bases = new Map<WindowName, string>();
    for (const name of new Set(runs.map(r => r.window))) {
      const info = await inspect(o.ports[name]!, AbortSignal.any([stop.signal, AbortSignal.timeout(o.timeout)]));
      const total = info.film.track.frames.length;
      const needs = runs.some(r => r.window === name && r.spec);
      if (needs && total < o.from + 60) {
        throw Error(`Window ${name} has ${total} frames and the cases need ${o.from} to ${o.from + 59}` +
          (total >= 60 ? `: use --from ${total - 60} or less` : ": use a longer film"));
      }
      bases.set(name, info.base);
    }
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, "", { flag: "wx" }); // never over an earlier run
    for (const r of runs) {
      stop.signal.throwIfAborted();
      const row: Row = { case: r.id, run: r.run, window: r.window, size: r.size, settings: r.label };
      try {
        const base = bases.get(r.window)!;
        let profile: string | undefined;
        if (r.profile === "used") {
          profile = profiles.get(r.window);
          if (!profile) profiles.set(r.window, profile = mkdtempSync(join(tmpdir(), "speed-profile-")));
          // One open that is not recorded, so the browser holds this window's compiled GPU programs.
          const key = r.window + r.query;
          if (!warmed.has(key)) await measureRun(r, o, base, stop.signal, profile);
          warmed.add(key);
        }
        row.busy = await gpuBusy();
        if (row.busy !== null && row.busy > 10) console.warn(`${r.id}: something else is using ${row.busy}% of the graphics card`);
        Object.assign(row, await measureRun(r, o, base, stop.signal, profile));
      } catch (err) {
        stop.signal.throwIfAborted();
        row.error = message(err);
      }
      rows.push(row);
      appendFileSync(o.out, rowLine(row));
      console.log(table([row]));
    }
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    for (const dir of profiles.values()) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      } catch (err) {
        console.warn("Could not delete the browser profile " + dir + ": " + message(err));
      }
    }
    if (rows.length) console.log("\nMilliseconds\n" + table(rows));
    for (const line of skipped) console.log(line);
  }
  return rows;
}

if (import.meta.main) {
  try {
    if (process.argv.includes("--help")) console.log(usage);
    else if ((await run(parseSpeedOptions(process.argv.slice(2)))).some(row => row.error)) process.exitCode = 1;
  } catch (err) {
    console.error(message(err));
    process.exitCode = 1;
  }
}

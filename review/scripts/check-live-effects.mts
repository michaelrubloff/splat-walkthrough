import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { shapeSize } from "../../core/src/shape.ts";
import type { FilmDoc } from "../src/film-types.ts";
import type { ReviewState } from "../src/page/main.ts";
import type { Request } from "../src/requests.mts";
import { shownFilm } from "../src/page/lookPreview.ts";
import { autoFrames, lookCycle, lookSkip, lookSource, defaultCases, dropTime, editSource, parseCases, parseOptions, usage, type Case, type Options } from "./cases.mts";
import { closeChrome, headlessChrome, json, launchChrome, type Chrome } from "./cdp.mts";
import { blockingEdits, closeRequest, draftBackup, makeDraft } from "./edits.mts";
import { compare, compareCaptures, decode, encode } from "./frames.mts";
import { idle, inspect, openPage, published, type Page, type Step, type WindowInfo } from "./liveWindow.mts";

type Result = {
  name: string; status: "pass" | "fail" | "skipped"; reason?: string; steps: Step[];
  numbers: Record<string, unknown>; expect?: string; matched?: boolean; backend?: string;
};
type Job = {
  name: string; info: WindowInfo; look?: string; skip?: string; variant?: Case;
  fault?: "throw" | "validation"; apply?: "unchanged" | "fitted";
};
type Context = {
  job: Job; result: Result; page: Page; options: Options; prefix: string;
  edits: ReturnType<typeof blockingEdits>; drafts?: ReturnType<typeof draftBackup>;
  signal: AbortSignal; limit: (label: string) => void; caller: string;
};
const message = (err: unknown) => err instanceof Error ? err.message : String(err);
// Publish complete files. Never follow an existing output link into the project.
function output(path: string, data: Buffer | string) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, data, { flag: "wx" });
  renameSync(temp, path);
}
const requireSwap = (step: Step) => {
  if (step.decisions.join() !== "swap") throw Error(step.name + " expected one swap, got " + step.decisions.join(", "));
};

async function parity(ctx: Context, film: FilmDoc, state: ReviewState, frames: number[], write?: () => Promise<ReviewState>) {
  const { page, result, prefix } = ctx;
  const [width, height] = shapeSize(film.track.shape ?? "16:9");
  const live = new Map<number, Buffer>();
  for (const frame of new Set(frames)) {
    if (frame >= film.track.frames.length) throw Error("Frame outside film: " + frame);
    live.set(frame, await page.png(frame, state));
  }
  const expected = write ? await write() : state;
  const fresh = await page.fresh(expected, expected.reloads);
  const rows: (ReturnType<typeof compare>["metrics"] & { frame: number; pngBytesEqual: boolean; fullSize: boolean; files: string[] })[] = [];
  result.numbers.frames = rows;
  for (const [frame, a] of live) {
    const b = await page.png(frame, fresh);
    const left = decode(a), right = decode(b);
    const { metrics, diff } = compareCaptures(left, right);
    const fullSize = [left, right].every(img => img.width === width && img.height === height);
    const files = [];
    if (!metrics.equalBytes || !fullSize) {
      for (const [suffix, data] of [["live", a], ["fresh", b], ["diff", encode(diff)]] as const) {
        const file = prefix + "-frame-" + frame + "-" + suffix + ".png";
        output(join(ctx.options.out, file), data);
        files.push(file);
      }
    }
    rows.push({ frame, ...metrics, pngBytesEqual: a.equals(b), fullSize, files });
  }
  const failed = rows.filter(row => !row.pass || !row.fullSize);
  if (failed.length) throw Error("Frame mismatch or wrong resolution at " + failed.map(row => row.frame).join(", "));
}

async function checkCase(ctx: Context, variant: Case, source: string, initial: FilmDoc) {
  const next = editSource(source, variant.change, initial);
  const { film, state, step } = await ctx.page.change("change", () => { ctx.edits.write(next); }, source !== next);
  if (variant.expect) {
    ctx.result.expect = variant.expect;
    ctx.result.matched = step.decisions.join() === variant.expect;
  }
  await parity(ctx, film, state, variant.frames === "auto" ? autoFrames(film) : variant.frames);
  if (ctx.result.matched === false) throw Error("Expected decision " + variant.expect + ", got " + (step.decisions.join(", ") || "no event"));
  if (step.decisions.length > 1 && step.decisions.includes("reload")) throw Error("In-place change fell back to reload");
}

async function drop(ctx: Context, name = "drop") {
  const { job: { info }, page, options, drafts, signal } = ctx;
  const draft = makeDraft(info.film, "night", dropTime(info.film));
  drafts!.own(draft.key!);
  let request: Request | undefined;
  const change = await page.change(name, async () => {
    signal.throwIfAborted();
    // Allow both 15 s server validation paths to finish even if interrupted.
    const posted = await json<{ request: Request }>(info.api + "/drafts",
      AbortSignal.timeout(Math.max(options.timeout, 35_000)), draft);
    request = posted.request;
  });
  const id = request!.id;
  const preview = change.film.drafts.find(d => "d" + d.id === id);
  if (preview?.preview !== "playing") throw Error("Draft did not play: " + (preview?.why ?? id));
  return { ...change, request: request! };
}

async function pick(ctx: Context) {
  const { page, result } = ctx;
  const { step, state, film } = await drop(ctx);
  requireSwap(step);
  const [w, h] = shapeSize(film.track.shape ?? "16:9");
  const points = [[0.4, 0.55], [0.5, 0.6], [0.6, 0.55]].map(([x, y]) => [Math.round(w * x), Math.round(h * y)]);
  const frame = autoFrames(film).at(-1)!;
  const sample = async () => {
    await page.seek(frame);
    const hits = [];
    for (const [x, y] of points) {
      hits.push(await page.evaluate<number[] | null>(`window.__review.pick(${x},${y}).then(hit => hit?.world ?? null)`));
    }
    return hits;
  };
  const live = await sample();
  await page.fresh(state, state.reloads);
  const fresh = await sample();
  result.numbers = { frame, points, live, fresh };
  if (live.includes(null) || fresh.includes(null)) throw Error("Missing hit at a fixed point");
  if (JSON.stringify(live) !== JSON.stringify(fresh)) throw Error("Picked world coordinates differ");
}

const limitsMiB = { gpu: 256, heap: 32 };
async function preview(ctx: Context, id: string | null) {
  ctx.limit("preview " + id);
  const start = performance.now();
  await ctx.page.evaluate(`window.__review.tryLook(${JSON.stringify(id)})`);
  const state = await ctx.page.ready();
  if (state.look !== id) throw Error("Expected preview " + id);
  return { state, ms: performance.now() - start };
}

async function checkLook(ctx: Context, film: FilmDoc, source: string, id: string) {
  const look = film.looks!.find(l => l.id === id)!;
  const shown = shownFilm(film, id);
  ctx.result.numbers.firstMs = (await preview(ctx, id)).ms;
  await preview(ctx, null);
  const repeat = await preview(ctx, id);
  ctx.result.numbers.repeatMs = repeat.ms;
  const next = lookSource(source, film, look);
  await parity(ctx, shown, repeat.state, autoFrames(shown), async () => {
    const applied = await ctx.page.change("write look", () => { ctx.edits.write(next); }, next !== source);
    if (applied.film.fxKey !== look.fxKey) throw Error("Written look has a different effect key");
    return applied.state;
  });
}

async function memory(ctx: Context) {
  const { page, job: { info }, result, signal, options } = ctx;
  const samples: { swap: number; gpuMiB: number[]; heapBytes: number }[] = [];
  result.numbers = { samples, limitsMiB };
  let id = "";
  let addedKey: string | undefined;
  const looks = lookCycle(info.film);
  if (options.withLooks && !looks.length) throw Error("No usable looks to switch");
  for (let swap = 1; swap <= 50; swap++) {
    if (options.withLooks) {
      await preview(ctx, looks[(swap - 1) % looks.length]);
    } else if (swap % 2) {
      const added = await drop(ctx, "add " + swap);
      requireSwap(added.step);
      addedKey ??= added.film.fxKey;
      if (added.film.fxKey !== addedKey || addedKey === info.film.fxKey) throw Error("Unexpected effect stack after drop");
      id = added.request.id;
    } else {
      const removed = await page.change("remove " + swap, () =>
        json(info.api + "/drafts/" + id, signal, undefined, "DELETE"));
      requireSwap(removed.step);
      if (removed.film.drafts.length || removed.film.fxKey !== info.film.fxKey) throw Error("Removal did not restore effects");
    }
    if (swap % 10) continue;
    ctx.limit("memory sample " + swap);
    await page.send("HeapProfiler.collectGarbage");
    const heapBytes = await page.evaluate<number>("performance.memory.usedJSHeapSize");
    const { stdout } = await promisify(execFile)("nvidia-smi",
      ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { windowsHide: true, signal, timeout: options.timeout });
    const lines = stdout.trim().split(/\r?\n/);
    if (!lines.every(s => /^\d+$/.test(s.trim())) || !Number.isFinite(heapBytes)) throw Error("Invalid memory reading");
    samples.push({ swap, gpuMiB: lines.map(Number), heapBytes });
  }
  const first = samples[0], last = samples.at(-1)!;
  if (samples.some(s => s.gpuMiB.length !== first.gpuMiB.length)) throw Error("GPU count changed");
  const deltas = samples.map(s => ({ swap: s.swap, heap: (s.heapBytes - first.heapBytes) / 2 ** 20,
    gpu: s.gpuMiB.map((n, i) => n - first.gpuMiB[i]) }));
  result.numbers.deltasMiB = deltas;
  const growth = deltas.at(-1)!;
  if (growth.heap > limitsMiB.heap || growth.gpu.some(n => n > limitsMiB.gpu)) {
    throw Error("Memory growth from swap 10 to " + last.swap + " exceeded threshold");
  }
}

async function failure(ctx: Context) {
  const { page, job, result } = ctx;
  if (job.fault === "validation" && page.backend() !== "webgpu") {
    result.status = "skipped";
    result.reason = "WebGPU validation requires the WebGPU backend";
    return;
  }
  const selected = () => page.evaluate<string>('window.frames[0].document.querySelector("[data-size][aria-pressed=true]")?.dataset.size');
  // Change the stored preference so falling back to the startup size cannot pass.
  await page.evaluate(`window.frames[0].document.querySelector('[data-size="720p"]').click()`);
  while (await selected() !== "720p") await page.tick();
  const frame = Math.floor(job.info.film.track.frames.length / 2);
  if (!frame) throw Error("Session test requires at least two frames");
  const before = await page.seek(frame);
  const size = await selected();
  const { state, step } = await drop(ctx);
  const restored = await selected();
  result.numbers = { before: { frame, size, reloads: before.reloads },
    after: { frame: state.frame, size: restored, reloads: state.reloads } };
  if (!step.timing.some(t => t.step === "test-" + job.fault) || step.decisions.join() !== "swap,reload" ||
    (job.fault === "validation" && !step.timing.some(t => t.step === "warm-done")) ||
    state.reloads !== before.reloads + 1 || state.frame !== frame || restored !== size) {
    throw Error("Expected forced swap failure, one reload and restored frame and size");
  }
}

async function legacy(ctx: Context) {
  const { page, job: { info }, result } = ctx;
  const frame = Math.min(info.film.track.frames.length - 1,
    Math.round((dropTime(info.film) + 1) * info.film.timeline.fps));
  const before = await page.png(frame);
  const { step, film } = await drop(ctx);
  if (step.decisions.join() !== "reload") throw Error("Legacy drop did not take decision:reload");
  if (!step.timing.some(t => t.step === "frame-in-window")) throw Error("Reload did not draw the added effect window");
  const after = await page.png(frame);
  const { metrics } = compare(decode(before), decode(after));
  result.numbers = { frame, beforeAfter: metrics, effects: film.track.fx?.items.length };
  if (metrics.equalBytes) throw Error("Legacy drop had no visible effect");
}

async function apply(ctx: Context) {
  const { job: { info, apply }, page, edits, signal, caller } = ctx;
  const { request, step } = await drop(ctx);
  const { id, cue } = request;
  if (!cue) throw Error("Missing draft cue");
  requireSwap(step);
  ctx.limit("submit and take");
  await json(info.api + "/requests/submit", signal, { ids: [id] });
  const { requests } = await json<{ requests: Request[] }>(info.api + "/requests", signal);
  if (requests.length !== 1 || requests[0].id !== id) throw Error("Request queue changed before take");
  const taken = await json<{ request?: Request }>(info.api + "/requests/take", signal, { caller });
  if (taken.request?.id !== id) throw Error("Could not take " + id);
  const fitted = apply === "fitted" ? { ...cue, fall: 1.25 } : cue;
  const edit = await page.change("edit", () => { edits.apply(fitted); });
  if (!edit.film.drafts.length) throw Error("Draft missing during apply");
  await sleep(500, undefined, { signal });
  const { film, state } = await page.change("close", () =>
    closeRequest(info.api, caller, id, "Applied " + apply + " night", signal));
  if (film.drafts.length) throw Error("Draft still present after close");
  await parity(ctx, film, state, autoFrames(film));
}

async function execute(ctx: Context, initial: FilmDoc, source: string) {
  const { job } = ctx;
  if (job.look) return checkLook(ctx, initial, source, job.look);
  if (job.variant) return checkCase(ctx, job.variant, source, initial);
  if (job.apply) return apply(ctx);
  if (job.fault) return failure(ctx);
  if (job.name === "pick") return pick(ctx);
  if (job.name === "memory") return memory(ctx);
  return legacy(ctx);
}

function jobs(options: Options, main: WindowInfo, legacy?: WindowInfo) {
  const planned: Job[] = [];
  const multi = (main.film.track.film?.places.length ?? 1) > 1;
  const noSwap = main.engineKind === "spark" ? "Spark uses the legacy path" :
    main.film.track.fx?.items.some(i => i.kind === "morph") ? "Morph films remount" : undefined;
  for (const check of options.checks) {
    const job: Job = { name: check, info: main, skip: noSwap };
    if (check === "memory" && options.withLooks && main.engineKind !== "spark") {
      planned.push({ name: check, info: main });
    } else if (check === "looks") {
      if (!main.film.looks?.length) planned.push({ ...job, skip: "No looks" });
      for (const look of main.film.looks ?? []) planned.push({ ...job, name: "looks/" + look.id, look: look.id,
        skip: lookSkip(main.source, look) ?? (main.engineKind === "spark" ? noSwap : undefined) });
    } else if (check === "cases") {
      if (multi && !options.cases) {
        planned.push({ ...job, skip: "Supply --cases for multiple places" });
        continue;
      }
      const list = options.cases ? parseCases(JSON.parse(readFileSync(options.cases, "utf8"))) : defaultCases(main.film, main.source);
      for (const variant of list) planned.push({ name: "cases/" + variant.name, info: main, variant, skip: variant.skip });
    } else if (check === "legacy") {
      planned.push(legacy ? { name: check, info: legacy } : { ...job, skip: "Supply --legacy-port" });
    } else if (check === "failure") {
      for (const fault of ["throw", "validation"] as const) planned.push({ ...job, fault, name: "failure/" + fault });
    } else if (check === "apply") {
      for (const apply of ["unchanged", "fitted"] as const) planned.push({ ...job, apply, name: "apply/" + apply });
    } else planned.push(job);
  }
  return planned;
}

async function runJob(job: Job, result: Result, options: Options, prefix: string, run: AbortController) {
  const { info } = job;
  const stop = new AbortController();
  const { signal } = stop;
  const interrupt = () => stop.abort(run.signal.reason);
  run.signal.addEventListener("abort", interrupt, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const limit = (label: string) => {
    signal.throwIfAborted();
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(Error("Timed out waiting for " + label)), options.timeout);
  };
  const caller = "check-live-" + randomUUID();
  let chrome: Chrome | undefined, drafts: ReturnType<typeof draftBackup> | undefined;
  let edits: ReturnType<typeof blockingEdits> | undefined;
  const errors: string[] = [];
  try {
    limit("idle project and setup");
    await idle(info.api, signal);
    edits = blockingEdits(info.project);
    if (edits.backup !== info.source) throw Error("Project changed since preflight");
    if (!job.variant) drafts = draftBackup(info.project);
    const source = editSource(info.source, job.variant?.setup ?? [], info.film);
    const version = source === info.source ? info.version : edits.write(source);
    const initial = await published(info, version, signal);
    limit("Chrome startup");
    chrome = launchChrome(headlessChrome(options.browser), "about:blank", {
      dxc: options.dxc, extraArgs: ["--enable-precise-memory-info"],
    }) as Chrome;
    chrome.child.once("error", err => stop.abort(err));
    chrome.child.once("exit", code => stop.abort(Error("Chrome exited: " + code)));
    const page = await openPage(chrome, stop, info, result.steps, !!job.apply, job.fault ?? "", limit);
    await page.fresh(initial.state);
    result.backend = page.backend() || info.engineKind;
    await execute({ job, result, page, options, prefix, edits, drafts, signal, limit, caller }, initial.film, source);
    signal.throwIfAborted();
  } catch (err) {
    errors.push(message(signal.reason ?? err));
  } finally {
    clearTimeout(timer);
    stop.abort();
    run.signal.removeEventListener("abort", interrupt);
    const cleanup = async (task: () => unknown) => {
      try { await task(); } catch (err) {
        const reason = "Cleanup failed: " + message(err);
        errors.push(reason);
        run.abort(Error(reason));
      }
    };
    if (chrome) await cleanup(() => closeChrome(chrome!, options.timeout));
    if (edits) await cleanup(edits.restore);
    if (drafts) await cleanup(drafts.restore);
    if (job.apply && result.steps.length) await cleanup(() =>
      json(info.api + "/agent/checkout", AbortSignal.timeout(options.timeout), { caller }));
    if (edits && !run.signal.aborted) await cleanup(async () => {
      const signal = AbortSignal.timeout(options.timeout);
      const restored = await published(info, info.version, signal, true);
      if (restored.film.engineKey !== info.film.engineKey || restored.state.bundleHash !== info.state.bundleHash) {
        throw Error("Restored film differs from original");
      }
      await idle(info.api, signal);
    });
  }
  if (errors.length) {
    result.status = "fail";
    result.reason = errors.join(" | ");
  }
}

export async function run(options: Options) {
  const run = new AbortController();
  const interrupt = () => run.abort(Error("Interrupted"));
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const results: Result[] = [];
  try {
    const bounded = () => AbortSignal.any([run.signal, AbortSignal.timeout(options.timeout)]);
    const main = await inspect(options.port, bounded(), options.project);
    const second = options.legacyPort && options.checks.includes("legacy") ? await inspect(options.legacyPort, bounded()) : undefined;
    if (second?.project === main.project) throw Error("Legacy window must serve a separate project");
    if (second && /\breplaceEffects\b/.test(readFileSync(join(second.project, "src/phone.ts"), "utf8"))) {
      throw Error("Expected a legacy project without replaceEffects");
    }
    const planned = jobs(options, main, second);
    const report = join(options.out, "results.json");
    if (options.cases && resolve(options.cases) === report) throw Error("Keep the case file separate from results.json");
    mkdirSync(options.out, { recursive: true });
    const save = () => output(report, JSON.stringify(results, null, 2) + "\n");
    save();
    for (const job of planned) {
      const skip = job.skip ?? (run.signal.aborted ? message(run.signal.reason) : undefined);
      const result: Result = { name: job.name, status: skip ? "skipped" : "pass", reason: skip, steps: [], numbers: {} };
      results.push(result);
      if (!skip) await runJob(job, result, options, String(results.length).padStart(3, "0"), run);
      const decisions = result.steps.flatMap(s => s.decisions);
      const chain = decisions.length > 5 ? decisions.length + " decisions" : decisions.join(" -> ");
      console.log([result.status, result.name, chain, result.reason].filter(Boolean).join("  ").replace(/[\r\n]+/g, " "));
      save();
    }
    run.signal.throwIfAborted();
    return results;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

if (import.meta.main) {
  try {
    if (process.argv.includes("--help")) console.log(usage);
    else if ((await run(parseOptions(process.argv.slice(2)))).some(r => r.status === "fail")) process.exitCode = 1;
  } catch (err) {
    console.error(message(err));
    process.exitCode = 1;
  }
}

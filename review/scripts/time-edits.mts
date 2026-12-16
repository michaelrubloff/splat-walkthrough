import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadDrafts } from "../src/drafts.mts";
import type { FilmDoc } from "../src/film-types.ts";
import type { Request } from "../src/requests.mts";
import { closeChrome, connect, headlessChrome, json, launchChrome, listen, type Chrome, type FilmEvent } from "./cdp.mts";
import { blockingEdits, closeRequest, makeDraft } from "./edits.mts";

export { appendEffect, blockingEdits, makeDraft } from "./edits.mts";

const usage = `Usage: node scripts/time-edits.mts <project> --port <n> --rounds <n> --item <library id> --t <seconds> --out <file.jsonl>
       [--browser <path>] [--timeout <seconds>] [--apply-gap <seconds>] [--dxc]

Start the review window at 1080p on a throwaway project first. Leave its request queue idle.
Appends JSON lines. Use a non-point effect (night or snow). Each phase defaults to a 120 s timeout.
--apply-gap waits between editing blocking.ts and closing the request (default 0).
--dxc leaves Chrome's default DXC setting enabled.
Chrome defaults to HYPERFRAMES_BROWSER_PATH or the HyperFrames installation.`;

export function parseOptions(args: string[]) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    port: { type: "string" }, rounds: { type: "string" }, item: { type: "string" },
    t: { type: "string" }, out: { type: "string" }, browser: { type: "string" },
    timeout: { type: "string", default: "120" },
    "apply-gap": { type: "string", default: "0" }, dxc: { type: "boolean", default: false },
  } });
  const port = Number(values.port), rounds = Number(values.rounds), t = Number(values.t);
  const timeout = Number(values.timeout) * 1000;
  const applyGap = Number(values["apply-gap"]) * 1000;
  if (positionals.length !== 1 || !values.item || !values.out || !values.t?.trim()
    || !values["apply-gap"].trim() || !Number.isFinite(applyGap) || applyGap < 0 || applyGap > 2 ** 31 - 1
    || !Number.isInteger(port) || port < 1 || port > 65535 || !Number.isSafeInteger(rounds) || rounds < 1
    || !Number.isFinite(t) || t < 0 || !Number.isInteger(timeout) || timeout < 1 || timeout > 2 ** 31 - 1) {
    throw Error(usage);
  }
  return { project: resolve(positionals[0]), port, rounds, item: values.item, t, out: values.out, browser: values.browser,
    timeout, applyGap, dxc: values.dxc };
}

type Phase = "drop" | "apply" | "remove";
export function jsonLine(round: number, phase: Phase, start: number, step: string, wallMs: number, data = {}) {
  return JSON.stringify({ round, phase, step, wallMs, msFromStart: wallMs - start, ...data }) + "\n";
}

type PageState = Pick<FilmDoc, "engineKey" | "compileKey" | "viewKey" | "sceneKey" | "fxKey"> &
  { ready: boolean; error: string | null; bundleHash: string };

async function run(options: ReturnType<typeof parseOptions>) {
  const { project, port, rounds, item, t, out, browser, timeout } = options;
  const base = `http://127.0.0.1:${port}`;
  const api = base + "/api/v1";
  const url = base + "/?timing=1";
  const stop = new AbortController();
  const { signal } = stop;
  const caller = "time-edits-" + randomUUID();
  const interrupt = () => stop.abort(Error("Interrupted"));
  const fail = (err: unknown) => stop.abort(err);
  let deadline: NodeJS.Timeout;
  function limit(label: string) {
    clearTimeout(deadline);
    deadline = setTimeout(() => fail(Error(`Timed out after ${timeout} ms waiting for ${label}`)), timeout);
  }
  let round = 0, start = 0, lastFilm = 0;
  let phase: Phase = "drop";
  let latest: FilmEvent | undefined;
  const endings = new Set(["scan-loaded", "decision:none", "warm-done", "resize-done", "remount-done"]);
  let ended: string | undefined;
  let inWindow = false;
  function record(step: string, wallMs = Date.now(), data = {}) {
    if (round) appendFileSync(out, jsonLine(round, phase, start, step, wallMs, { item, t, ...data }));
  }
  function begin(next: Phase, step: string) {
    signal.throwIfAborted();
    phase = next;
    latest = undefined;
    ended = undefined;
    inWindow = false;
    start = Date.now();
    limit(`round ${round} ${phase} (${phase === "drop" ? "frame-in-window" : "settled film"})`);
    record(step, start);
  }
  const edits = blockingEdits(project);
  let chrome: Chrome | undefined;
  let draftKey: string | undefined;
  const close = (id: string, reply: string, s: AbortSignal) =>
    closeRequest(api, caller, id, reply, s);

  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  limit("Chrome and the initial frame");
  try {
    const hello = await json<{ projectDir: string }>(api + "/hello", signal);
    if (realpathSync.native(hello.projectDir) !== realpathSync.native(project)) throw Error("Port serves another project");
    if (existsSync(out) && realpathSync.native(out) === realpathSync.native(join(project, "src/blocking.ts"))) {
      throw Error("Choose a separate output file");
    }
    appendFileSync(out, "");
    const film = await json<FilmDoc>(base + "/api/film", signal);
    const events = await fetch(base + "/api/events", { signal });
    if (!events.ok || !events.body) throw Error("Cannot open /api/events: " + events.status);
    void listen(events.body, ev => {
      lastFilm = Date.now();
      latest = ev;
      record("film", lastFilm, { timings: ev.timings, engineKey: ev.engineKey });
    }).catch(fail);

    chrome = launchChrome(headlessChrome(browser), url, { dxc: options.dxc }) as Chrome;
    chrome.child.once("error", fail);
    chrome.child.once("exit", code => fail(Error("Chrome exited: " + code)));
    const { evaluate } = await connect(chrome, url, stop, (step, wallMs, ms) => {
      record(step, wallMs, { ms });
      if (step === "event" || step === "reload-start" || step.startsWith("decision:")) ended = undefined;
      // swap-done is followed by warm-done. Never settle while warm draws are pending.
      if (endings.has(step)) ended = step;
      if (step === "frame-in-window") inWindow = true;
    });
    async function ready() {
      const state = await evaluate<PageState | undefined>("window.__review?.state()");
      if (state?.error) throw Error(state.error);
      return state?.ready ? state : undefined;
    }
    const tick = () => sleep(50, undefined, { signal });
    while (!await ready()) await tick();
    if (await evaluate<string>("window.__REVIEW__.res") !== "1080p") throw Error("Start the window with --res 1080p");

    // A second export can land while Chrome reloads, before the new page subscribes.
    // Match the last SSE film to the mounted page, whose ready flag follows drawExact.
    async function settle() {
      while (true) {
        await tick();
        if (!latest || !ended) continue;
        const state = await ready();
        if (!state || !ended || state.bundleHash !== latest.bundleHash) continue;
        if (state.compileKey !== (latest.compileKey ?? latest.engineKey)) continue;
        if (state.engineKey !== latest.engineKey || state.viewKey !== latest.viewKey ||
            state.sceneKey !== latest.sceneKey || state.fxKey !== latest.fxKey) continue;
        if (Date.now() - lastFilm >= 3000) break;
      }
      record("settled");
    }

    for (round = 1; round <= rounds; round++) {
      limit("idle queue and seek");
      const { requests } = await json<{ requests: Request[] }>(api + "/requests", signal);
      if (requests.some(r => r.stage !== "draft")) throw Error("Another request is submitted or taken");
      const draft = makeDraft(film, item, t);
      // A frame just before the cue can round to --t. Use the first frame inside in that case.
      let frame = draft.frame;
      if (frame / film.timeline.fps + film.track.camera.readout / 2 <= draft.t) frame++;
      if (frame >= film.track.frames.length) throw Error("Choose --t earlier so a frame falls inside the effect");
      await evaluate(`window.__review.seek(${frame})`);

      begin("drop", "draft-post");
      draftKey = draft.key;
      // Finish the bounded POST even on Ctrl+C so cleanup sees the draft after server validation.
      const { request } = await json<{ request: Request }>(api + "/drafts", AbortSignal.timeout(timeout), draft);
      signal.throwIfAborted();
      const { id, cue } = request;
      if (!cue) throw Error("Draft has no cue");
      while (!inWindow || !latest) await tick();
      limit("submit and take " + id);
      await json(api + "/requests/submit", signal, { ids: [id] });
      const taken = await json<{ request?: Request }>(api + "/requests/take", signal, { caller });
      if (taken.request?.id !== id) throw Error("Could not take " + id);

      begin("apply", "edit");
      edits.apply(cue);
      if (options.applyGap) {
        // Keep both event streams running. A settled edit during the gap can't
        // stand in for the film published by closing the still-open draft.
        clearTimeout(deadline!);
        await sleep(options.applyGap, undefined, { signal });
        latest = undefined;
        limit(`round ${round} apply (settled film after close)`);
      }
      await close(id, "Applied " + item + " for timing", signal);
      draftKey = undefined;
      record("closed");
      await settle();

      begin("remove", "restore");
      edits.restore();
      await settle();
    }
  } catch (err) {
    throw signal.reason ?? err;
  } finally {
    clearTimeout(deadline!);
    stop.abort();
    try {
      edits.restore();
    } finally {
      try {
        // The POST may have succeeded even if its response never arrived.
        const open = draftKey && loadDrafts(project).find(d => d.key === draftKey && d.status === "open");
        if (open) {
          const id = "d" + open.id;
          const cleanup = AbortSignal.timeout(timeout);
          if (open.stage === "taken" && open.takenBy === caller) {
            await close(id, "Timing interrupted, restored original effects", cleanup);
          } else {
            if (open.stage === "submitted") await json(api + "/requests/" + id + "/withdraw", cleanup, {});
            await json(api + "/drafts/" + id, cleanup, undefined, "DELETE");
          }
        }
      } finally {
        try {
          if (chrome) await closeChrome(chrome, timeout);
        } finally {
          process.off("SIGINT", interrupt);
          process.off("SIGTERM", interrupt);
        }
      }
    }
  }
}

if (import.meta.main) {
  try {
    if (process.argv.includes("--help")) console.log(usage);
    else await run(parseOptions(process.argv.slice(2)));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileVersion } from "../src/filmEdit.mts";
import type { FilmDoc } from "../src/film-types.ts";
import type { ServerState } from "../src/page/api.ts";
import type { ReviewState } from "../src/page/main.ts";
import type { Request } from "../src/requests.mts";
import { connect, json, listen, type Chrome, type FilmEvent } from "./cdp.mts";

export async function idle(api: string, signal: AbortSignal) {
  const { requests } = await json<{ requests: Request[] }>(api + "/requests", signal);
  if (requests.length) throw Error("Refusing a project with open requests or drafts");
}

export async function inspect(port: number, signal: AbortSignal, expected?: string) {
  const base = "http://127.0.0.1:" + port;
  const api = base + "/api/v1";
  const hello = await json<{ projectDir: string }>(api + "/hello", signal);
  const project = realpathSync.native(hello.projectDir);
  if (expected && project !== realpathSync.native(expected)) throw Error("Port serves another project");
  await idle(api, signal);
  const html = await (await fetch(base + "/app", { signal })).text();
  const config = /window\.__REVIEW__ = (\{.*?\});/.exec(html);
  if (!config) throw Error("Missing review config on port " + port);
  const { res, engineKind } = JSON.parse(config[1]);
  if (res !== "1080p") throw Error("Start the window with --res 1080p");
  const source = readFileSync(join(project, "src/blocking.ts"), "utf8");
  const version = fileVersion(project, "src/blocking.ts");
  const film = await json<FilmDoc>(base + "/api/film", signal);
  const state = await json<ServerState>(base + "/api/state", signal);
  if (state.error) throw Error(state.error);
  if (film.drafts.length || film.sourceVersions?.["src/blocking.ts"] !== version || !matches(film, state)) {
    throw Error("Served film does not match the idle project");
  }
  return { project, api, base, source, version, film, engineKind, state };
}
export type WindowInfo = Awaited<ReturnType<typeof inspect>>;

function matches(a: Omit<ServerState, "error" | "bundleHash">, b: Omit<ServerState, "error">) {
  return a.engineKey === b.engineKey && (a.compileKey ?? a.engineKey) === (b.compileKey ?? b.engineKey)
    && a.viewKey === b.viewKey && a.sceneKey === b.sceneKey && a.fxKey === b.fxKey;
}

// Setup and restoration can change only the source version. Either way wait
// for the actual published film, including removal of the last open draft.
export async function published(info: WindowInfo, version: string, signal: AbortSignal, restoring = false) {
  for (;;) {
    signal.throwIfAborted();
    const film = await json<FilmDoc>(info.base + "/api/film", signal);
    const state = await json<ServerState>(info.base + "/api/state", signal);
    if (state.error && !restoring) throw Error("Film setup failed: " + state.error);
    if (!state.error && film.sourceVersions?.["src/blocking.ts"] === version && !film.drafts.length &&
        matches(film, state)) return { film, state };
    await sleep(150, undefined, { signal });
  }
}

const programs = ["createShaderModule", "createRenderPipeline", "createRenderPipelineAsync",
  "createComputePipeline", "createComputePipelineAsync"];
// Stream increments over CDP so a navigation cannot discard the first document's counts.
export const counterScript = `(() => {
  const proto = globalThis.GPUDevice?.prototype;
  if (!proto) return;
  for (const method of ${JSON.stringify(programs)}) {
    const original = proto[method];
    if (typeof original !== "function") throw Error("Missing GPUDevice." + method);
    proto[method] = function(...args) {
      console.debug("[build] " + method);
      return Reflect.apply(original, this, args);
    };
  }
  globalThis.__countingPrograms = true;
})();`;

export type Step = {
  name: string; decisions: string[]; timing: { step: string; ms: number }[];
  builds?: Record<string, number>; noEvent?: string;
};

export function chainEnded(steps: string[]) {
  const last = steps.findLastIndex(s => s === "event" || s.startsWith("decision:") || s === "reload-start");
  if (last < 0) return false;
  const end: Record<string, string> = {
    "decision:swap": "warm-done", "decision:resize": "resize-done",
    "decision:remount": "remount-done", "reload-start": "scan-loaded",
  };
  return steps[last] === "decision:none" || steps.slice(last + 1).includes(end[steps[last]]);
}

export async function openPage(chrome: Chrome, stop: AbortController, info: WindowInfo,
  steps: Step[], count: boolean, fault: "" | "throw" | "validation", limit: (label: string) => void) {
  const { signal } = stop;
  const tick = () => sleep(70, undefined, { signal });
  let active: Step | undefined;
  let latest: FilmEvent | undefined;
  const lastEvent = () => latest;
  let versions = false;
  let backend = "";
  let changedAt = 0;
  const { evaluate, send } = await connect(chrome, "about:blank", stop, (step, _, ms) => {
    if (!active) return;
    active.timing.push({ step, ms });
    if (step.startsWith("decision:")) active.decisions.push(step.slice(9));
    changedAt = Date.now();
  }, line => {
    const gpu = /^\[review\] gpu: (\w+)/.exec(line);
    if (gpu) backend = gpu[1];
    const method = line.slice(8);
    if (active?.builds && line.startsWith("[build] ") && programs.includes(method)) active.builds[method]++;
  });
  await send("Page.enable");
  if (count) await send("Page.addScriptToEvaluateOnNewDocument", { source: counterScript });
  const events = await fetch(info.base + "/api/events", { signal });
  if (!events.ok || !events.body) throw Error("Cannot open /api/events");
  void listen(events.body, ev => {
    latest = ev;
    changedAt = Date.now();
  }, () => { versions = true; }).catch(err => stop.abort(err));

  async function readState() {
    try {
      const state = await evaluate<ReviewState | undefined>("window.__review?.state()");
      if (state?.error) throw Error(state.error);
      if (state?.ready && !state.playing && state.exact === "exact") return state;
      if (state?.ready && state.exact === "close") throw Error("Software renderer cannot verify exact frames");
    } catch (err) {
      if (!/context (was destroyed|with specified id|not found)|navigated or closed/i.test(String(err))) throw err;
    }
  }
  const ready = async () => {
    for (;;) {
      const state = await readState();
      if (state) return state;
      await tick();
    }
  };
  const finalButton = 'window.frames[0].document.querySelector(".look-group .look-switch button:last-child")';
  async function selectFinal() {
    await evaluate(finalButton + ".click()");
    const state = await ready();
    if (!await evaluate(`${finalButton}.getAttribute("aria-pressed") === "true" && window.__REVIEW__.res === "1080p"`)) {
      throw Error("Expected Final look in a 1080p window");
    }
    return state;
  }
  async function fresh(expected: ServerState, previous = 0) {
    limit("fresh page");
    const url = info.base + "/?timing=1" + (fault ? "&test-fail-swap=1" : "") +
      (fault === "validation" ? "&test-validation=1" : "");
    if (previous) await send("Page.reload", { ignoreCache: true });
    else await send("Page.navigate", { url });
    for (;;) {
      await tick();
      const state = await readState();
      if (!state || state.reloads <= previous) continue;
      if (!matches(state, expected) || state.bundleHash !== expected.bundleHash) throw Error("Fresh load mounted a different film");
      if (count && !await evaluate("globalThis.__countingPrograms")) throw Error("WebGPU counters unavailable");
      return selectFinal();
    }
  }

  async function change(name: string, action: () => Promise<unknown> | void, sourceChanged = true) {
    limit(name);
    const before = await ready();
    latest = undefined;
    versions = false;
    const step: Step = { name, decisions: [], timing: [] };
    if (count) step.builds = Object.fromEntries(programs.map(p => [p, 0]));
    steps.push(step);
    active = step;
    try {
      await action();
      signal.throwIfAborted();
      const version = fileVersion(info.project, "src/blocking.ts");
      for (;;) {
        await tick();
        const event = lastEvent();
        const quiet = !event && (versions || !sourceChanged);
        if (!quiet && (!event || !chainEnded(step.timing.map(s => s.step)) || Date.now() - changedAt < 250)) continue;
        const state = await readState();
        if (!state || event !== lastEvent()) continue;
        if (event && (!matches(state, event) || state.bundleHash !== event.bundleHash ||
            (step.decisions.includes("reload") ? state.reloads <= before.reloads :
              state.reloads !== before.reloads || state.updates <= before.updates))) continue;
        const film = await json<FilmDoc>(info.base + "/api/film", signal);
        const server = await json<ServerState>(info.base + "/api/state", signal);
        if (server.error) throw Error(server.error);
        if (event !== lastEvent() || !matches(film, server) || !matches(state, server) ||
          state.bundleHash !== server.bundleHash || film.sourceVersions?.["src/blocking.ts"] !== version) continue;
        if (quiet) step.noEvent = versions ? "Source versions only" : "Identical source";
        return { film, state, step };
      }
    } finally {
      active = undefined;
    }
  }

  async function draw(frame: number, capture: boolean) {
    limit("exact frame " + frame);
    // Stay in the same browser turn. The drawing buffer can be discarded
    // when a WebGPU canvas is composited between two DevTools commands.
    return evaluate<{ state: ReviewState; data: string }>(`(async () => {
      const review = window.__review;
      await review.seek(${frame});
      const state = review.state();
      if (!state.ready || state.error || state.playing || state.frame !== ${frame} || state.exact !== "exact" ||
          ${finalButton}.getAttribute("aria-pressed") !== "true") throw Error("Expected exact Final frame ${frame}");
      const data = ${capture} ? await review.canvasPng() : "";
      const after = review.state();
      if (after.updates !== state.updates || after.frame !== state.frame || after.exact !== "exact" || after.playing)
        throw Error("Unstable frame ${frame}");
      return { state, data };
    })()`);
  }
  const seek = async (frame: number) => (await draw(frame, false)).state;
  async function png(frame: number, expected?: ReviewState) {
    const { data, state } = await draw(frame, true);
    if (expected && (state.reloads !== expected.reloads || state.updates !== expected.updates ||
      !matches(state, expected) || state.bundleHash !== expected.bundleHash)) throw Error("Film changed during capture");
    if (!data.startsWith("data:image/png;base64,")) throw Error("Missing PNG at frame " + frame);
    return Buffer.from(data.slice(data.indexOf(",") + 1), "base64");
  }
  return { fresh, ready, change, seek, png, send, evaluate, tick, backend: () => backend };
}

export type Page = Awaited<ReturnType<typeof openPage>>;

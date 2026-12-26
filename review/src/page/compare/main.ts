import * as compareDraw from "@project/compareDraw.ts";
import * as phone from "@project/phone.ts";
import { fetchFilm, fetchState, scanWorkerOptions, type ChangeEvent } from "../api.ts";
import { enginePathFor } from "../enginePath.ts";
import { createPlayer } from "../player.ts";
import { createScanCache } from "../scanCache.ts";
import { createResizeQueue } from "../resizeQueue.ts";
import { previewFilm, windowSizePx, type WindowSize } from "../previewShape.ts";
import { createView } from "../view.ts";
import { choices, address, eventsUrl, filmChange, lookProblems, onlyFilm, parseAddress, refusal } from "./compareState.ts";
import { pictureRunner, type CompareHook } from "./compareView.ts";

const element = (id: string) => document.getElementById(id)!;
const menu = (id: string) => element(id) as HTMLSelectElement;
const message = element("message"), picture = element("picture"), line = element("line");
const left = menu("a"), right = menu("b"), resolution = menu("size");
const memoryHelp = "Close the review tab to free GPU memory, then reopen this page.";
const filmHelp = "Fix the film in the review window and save it again.";

class PageError extends Error {}

function failure(cause: unknown) {
  console.error("[compare]", cause);
  if (cause instanceof PageError) return cause.message;
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (/out[- ]of[- ]memory|exceeds the available GPU memory|WebGL error 1285\b/i.test(detail) ||
      (cause instanceof Error && cause.name === "GPUOutOfMemoryError")) return memoryHelp;
  if (/Damaged air\.json/.test(detail)) return "The air map, air.json, is damaged. Run tools/airmap.py to build it again.";
  if (/plyStream|\.ply\b|scan file/i.test(detail)) return "Check that the scan file exists and can be read, then reload this page.";
  if (/shader|WGSL|GLSL|validation/i.test(detail)) return "Check the shader error in the browser console and try another look.";
  if (/effect|look/i.test(detail)) return "Check the effect settings in the review window and try another look.";
  return "The comparison failed. Check the browser console for details and reopen this page.";
}

const search = location.search;
const params = new URLSearchParams(search);

async function start() {
  const [server, original] = await Promise.all([fetchState(), fetchFilm()]);
  const engine = enginePathFor(phone);
  const unsupported = refusal(original, engine, typeof compareDraw.createComparison === "function");
  if (unsupported) throw new PageError(unsupported);
  if (server.error || !original.track.frames.length) throw new PageError("Fix the film in the review window and reload this page.", { cause: server.error });

  const tier = params.get("size");
  const size: WindowSize = tier === "4K" || tier === "720p" ? tier : "1080p";
  resolution.value = size;
  const shape = params.get("shape");
  // Benchmark either orientation without editing the walk.
  const project = (doc: typeof original) => shape === "9:16" || shape === "16:9" ? previewFilm(doc, shape) : doc;
  let film = project(original);
  const pixels = windowSizePx(film.track.shape ?? "16:9", size);
  picture.style.setProperty("--ratio", String(pixels[0] / pixels[1]));
  const { fps, frames } = film.track;
  const player = createPlayer({ fps, frames: frames.length, now: () => performance.now() });
  let versions = choices(film);
  const initial = parseAddress(film, search);
  let { a, b, at } = initial;
  let note = initial.message, error: string | null = null, watchError: string | null = null;
  let problems: string[] = [];
  function checkLooks(doc: typeof film) {
    const found = lookProblems(doc);
    for (const problem of found) if (!problems.includes(problem)) console.error("[compare]", problem);
    const changed = found.join("\n") !== problems.join("\n");
    problems = found;
    return changed;
  }
  checkLooks(film);
  player.seek(initial.frame);
  const cache = createScanCache(await import("@project/plyStream.ts"), server, search);
  const workers = scanWorkerOptions({ ...server, search, hardwareConcurrency: navigator.hardwareConcurrency });
  message.textContent = "Loading the scan…";
  const view = await createView(element("scan"), { ...film, background: null, track: { ...film.track, fx: undefined } },
    pixels, () => player.state().playing, {
      compare: compareDraw, exactOnly: true, scanWorkers: workers, scanCache: cache,
      backend: params.get("backend") === "webgl2" ? "webgl2" : undefined,
    }).catch(cause => { cache?.dispose(); throw cause; });
  const comparison = view.compare!;
  const request = pictureRunner(comparison);
  function setVersions(defs: typeof versions) {
    request.invalidate();
    return comparison.set(defs);
  }
  let sample = 0, started = 0, animation = 0, saveTimer = 0;
  const selection = () => ({ a, b, at, frame: player.state().frame });
  const state: CompareHook["state"] = () => ({
    ...selection(), playing: player.state().playing, fps, frames: frames.length, size: pixels, backend: view.backend, error: watchError ?? error,
  });
  function save() {
    clearTimeout(saveTimer);
    const next = new URLSearchParams(address(selection(), fps, versions.length === 1));
    for (const key of ["size", "shape", "workers", "backend", "cache"]) {
      if (params.has(key)) next.set(key, params.get(key)!);
    }
    const url = "?" + next;
    if (url !== location.search) history.replaceState(null, "", url);
  }
  const find = (id: string) => versions.find(v => v.id === id);
  const fogShows = () => [a, b].some(id => id && find(id)?.fx?.items.some(it => it.kind === "fog"));
  function controls() {
    for (const select of [left, right]) select.replaceChildren(...versions.map(v => new Option(v.label, v.id)));
    left.value = a;
    right.value = b ?? "";
    line.hidden = b === null;
    right.hidden = versions.length < 2;
    element("left").textContent = find(a)?.label ?? "";
    element("right").textContent = b ? find(b)?.label ?? "" : "";
    const exposure = [a, b].some(id => id && id !== "film" &&
      JSON.stringify(find(id)?.background) !== JSON.stringify(film.background));
    message.textContent = watchError ?? [error ?? note, ...problems, ...(error ? [] : [
      view.backend === "webgl2" && "This browser has no WebGPU. Dragging the line works. Playing is slow.",
      view.backend === "webgl2" && fogShows() && "Fog needs WebGPU, so it is not drawn here.",
      view.hasGraphics && "Graphics are hidden on this page.",
      (view.hasNonSplatGraphics ?? view.hasGraphics) && fogShows() && "This film cannot be rendered with both fog and graphics.",
      exposure && "Both versions use the film's exposure. A separate render may differ in brightness.",
    ])].filter(Boolean).join("\n");
  }
  function position() {
    picture.style.setProperty("--at", String(at));
    line.ariaValueNow = String(Math.round(at * 100));
    line.ariaValueText = line.ariaValueNow + "% from the left";
    element("clock").textContent = (player.state().frame / fps).toFixed(2) + " s";
    element("play").textContent = player.state().playing ? "Pause" : "Play";
    if (!player.state().playing) element("rate").textContent = "";
  }
  function pause() {
    cancelAnimationFrame(animation);
    player.pause();
    position();
  }
  async function fallback(cause: unknown) {
    pause();
    error = failure(cause);
    if (error === memoryHelp && b !== null) {
      error = "Close the review tab to free memory and try another look.";
      b = null;
      try {
        await setVersions([find(a)!]);
        await request(player.state().frame, at);
      } catch (retry) { error = failure(retry); }
    }
    controls();
    position();
    save();
  }
  async function show() {
    try {
      if (!await request(player.state().frame, at)) return;
    } catch (cause) { return fallback(cause); }
    position();
    if (!player.state().playing) {
      clearTimeout(saveTimer);
      saveTimer = window.setTimeout(save, 120);
    }
  }
  async function select(first: string, second: string | null) {
    const va = find(first), vb = second && find(second);
    if (!va || first === second || (second !== null && !vb)) throw Error("Choose two available versions.");
    a = first;
    b = second;
    error = null;
    try { await setVersions(vb ? [va, vb] : [va]); }
    catch (cause) { return fallback(cause); }
    controls();
    await show();
    save();
  }
  function animate() {
    const previous = player.state().frame;
    if (player.tick() !== previous) void show();
    const elapsed = performance.now() - started;
    if (elapsed >= 1000) {
      const rate = Math.min(fps, Math.round(1000 * (request.pictures() - sample) / elapsed));
      element("rate").textContent = rate + " of " + fps + " pictures a second. Every picture is exact.";
      sample = request.pictures();
      started = performance.now();
      save();
    }
    if (player.state().playing) animation = requestAnimationFrame(animate);
    else { position(); save(); }
  }
  function toggle() {
    if (player.state().playing) {
      pause();
      void show();
      return;
    }
    if (player.state().frame === frames.length - 1) { player.seek(0); void show(); }
    player.play();
    sample = request.pictures();
    started = performance.now();
    position();
    animate();
  }
  async function seek(frame: number) {
    pause();
    player.seek(frame);
    await show();
  }
  async function setCut(value: number) {
    if (!Number.isFinite(value)) throw Error("Choose a line position between zero and one.");
    at = Math.min(1, Math.max(0, value));
    await show();
  }
  const ready = select(a, b);
  window.__compare = {
    ready, state, seek, setCut,
    setVersions: (first, second) => select(first, second),
    only: id => select(id, null),
    png: () => view.canvasPng(),
    stats() {
      const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      return { draws: comparison.draws, pictures: request.pictures(), heapBytes: memory?.usedJSHeapSize ?? null, gpuBytes: comparison.gpuBytes() };
    },
    async bench(indices) {
      pause();
      const times: number[] = [];
      for (const frame of indices) {
        player.seek(frame);
        const start = performance.now();
        await request(player.state().frame, at, true);
        times.push(performance.now() - start);
      }
      position();
      save();
      return times;
    },
  };
  const changes = createResizeQueue();
  const update = () => void changes.run(async () => {
    await ready;
    const [latest, current] = await Promise.all([fetchFilm(), fetchState()]);
    if (current.error) {
      watchError = filmHelp;
      controls();
      return;
    }
    if (watchError) {
      watchError = null;
      controls();
    }
    const next = project(latest);
    if (filmChange(film, next, server.bundleHash, current.bundleHash) === "reload" || refusal(next, engine, true)) {
      save();
      location.reload();
      return;
    }
    const changed = checkLooks(next);
    if (JSON.stringify(choices(next)) === JSON.stringify(versions)) {
      if (changed) {
        if (versions.length === 1) note = onlyFilm(next);
        controls();
      }
      return;
    }
    const alone = versions.length === 1;
    film = next;
    versions = choices(film);
    view.setFilm(film);
    if (!find(a) || (b && !find(b)) || (!b && versions.length > 1 && !error && (alone || !params.has("single")))) {
      if (!b) {
        const defaults = parseAddress(film, "");
        b = defaults.b;
      }
      save();
      location.reload();
      return;
    }
    note = versions.length === 1 ? onlyFilm(film) : "";
    await select(a, b);
  }).catch(cause => {
    watchError = failure(cause);
    controls();
  });
  const events = new EventSource(eventsUrl);
  events.onmessage = event => {
    let change: ChangeEvent;
    try { change = JSON.parse(event.data); } catch { return; }
    if (change?.type === "film") update();
    // The map is part of the fog pass both versions share. Without fog the next foggy version reads the new one.
    if (change?.type === "air" && fogShows()) {
      save();
      location.reload();
    }
    if (change?.type === "error") {
      console.error("[compare]", change.message);
      watchError = filmHelp;
      controls();
    }
  };
  // Recheck edits made while the scan was loading or the stream disconnected.
  events.onopen = update;
  window.addEventListener("pagehide", () => {
    clearTimeout(saveTimer);
    cancelAnimationFrame(animation);
    events.close();
    void view.dispose();
  }, { once: true });
  await ready;
  void cache?.firstFrame();
  element("controls").hidden = false;
  element("play").onclick = toggle;
  resolution.onchange = () => {
    params.set("size", resolution.value);
    save();
    location.reload();
  };
  left.onchange = () => { note = ""; void select(left.value, left.value === b ? a : b); };
  right.onchange = () => {
    if (right.value === a && !b) { right.value = ""; return; }
    note = "";
    void select(right.value === a ? b! : a, right.value);
  };
  const drag = (event: PointerEvent) => {
    const bounds = picture.getBoundingClientRect();
    void setCut((event.clientX - bounds.left) / bounds.width);
  };
  line.onpointerdown = event => { line.setPointerCapture(event.pointerId); drag(event); };
  line.onpointermove = event => { if (line.hasPointerCapture(event.pointerId)) drag(event); };
  line.onpointerup = event => { if (line.hasPointerCapture(event.pointerId)) drag(event); };
  window.onkeydown = event => {
    const bracket = event.key === "[" || event.key === "]";
    if (event.metaKey || event.target instanceof HTMLSelectElement ||
        ((event.altKey || event.ctrlKey) && !(bracket && event.getModifierState("AltGraph")))) return;
    const slider = event.target === line;
    const frame = player.state().frame;
    switch (event.key) {
      case " ": if (!event.repeat) toggle(); break;
      case "ArrowUp": case "ArrowRight": void (slider ? setCut(at + 0.01) : seek(frame + 1)); break;
      case "ArrowDown": case "ArrowLeft": void (slider ? setCut(at - 0.01) : seek(frame - 1)); break;
      case "Home": void (slider ? setCut(0) : seek(0)); break;
      case "End": void (slider ? setCut(1) : seek(frames.length - 1)); break;
      case "[": void setCut(at - 0.01); break;
      case "]": void setCut(at + 0.01); break;
      default: return;
    }
    event.preventDefault();
  };
}

void start().catch(cause => {
  message.textContent = failure(cause);
  message.dataset.failed = "true";
});

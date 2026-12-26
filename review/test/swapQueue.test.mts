import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { FilmDoc } from "../src/film-types.ts";
import { createResizeQueue } from "../src/page/resizeQueue.ts";
import { createFxSwap, runFilmEvent } from "../src/page/remount.ts";
import { setItemValue } from "../src/page/liveValues.ts";

const opts = { timeout: 30_000 };
const film = (id: number) => ({
  track: { fx: { items: [{ kind: "pattern", settings: { frequency: id } }] } },
  timeline: { durationS: 10 }, fxWindows: [[id, id + 4]],
}) as unknown as FilmDoc;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

function fakeView(warming = Promise.resolve(), scopeError = false) {
  const queue = createResizeQueue();
  const order: string[] = [];
  const device = {
    pushErrorScope() {},
    async popErrorScope() { return scopeError ? { message: "validation" } : null; },
  };
  const engine = {
    gpu: { backend: "webgpu" }, pending: undefined as Promise<void> | undefined,
    renderer: { getContext: () => ({ getConfiguration: () => ({ device }) }) },
  };
  let liveFx: FilmDoc["track"]["fx"];
  let installed: typeof liveFx;
  const swap = createFxSwap({
    engine: engine as never, enqueue: queue.run,
    replace: (_, fx) => { installed = fx; order.push("replace"); },
    setLive: fx => { liveFx = fx; },
    warm: async (_, times) => { order.push("warm " + times.join()); await warming; },
    redraw: async () => { order.push("draw"); },
  });
  return { ...queue, order, swap, engine, live: () => liveFx, installed: () => installed };
}

test("two swaps back to back end on the second film", opts, async () => {
  const warming = gate(), v = fakeView(warming.wait);
  const second = film(2);
  const both = Promise.all([v.swap(film(1)), v.swap(second)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(v.order, ["replace", "warm 2"]);
  warming.open();
  await both;
  assert.deepEqual(v.order, ["replace", "warm 2", "draw", "replace", "warm 3", "draw"]);
  assert.deepEqual(v.live(), second.track.fx);
  assert.equal(v.live(), v.installed());
  assert.notEqual(v.live(), second.track.fx);
  assert.ok(setItemValue(v.live()!.items[0], "frequency", 42));
  assert.deepEqual(second, film(2));
});

test("a swap waits for an in-flight draw and engine.pending", opts, async () => {
  const draw = gate(), pending = gate(), v = fakeView();
  v.engine.pending = pending.wait;
  const painting = v.run(async () => { await draw.wait; v.order.push("painted"); });
  const swapping = v.swap(film(1));
  await Promise.resolve();
  assert.deepEqual(v.order, []);
  draw.open();
  await painting;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(v.order, ["painted"]);
  pending.open();
  await swapping;
  assert.deepEqual(v.order, ["painted", "replace", "warm 2", "draw"]);
});

test("a failed lens-only resize redraws the previous film", opts, async t => {
  // Run the real view queue with a fake phone and a resize that fails after drawing the trial film.
  const phone = `
    export const ENGINE_KIND = "radix", reviewOptics = {}, GFX = { items: [] };
    export const needsFit = () => false, buildGfx = null, resolveGfx = null;
    export const createEngine = ({ host }) => ({
      host, gpu: {}, renderer: { domElement: { style: {}, remove() {} } }
    });
    export const renderFrame = (engine, frame) => engine.host.push(frame);
    export const checkAllocation = null, useLiveLight = () => false;
    export const createRadixResize = (_, optics, redraw) => ({
      async resize(size, next, previous) {
        await redraw(next);
        await redraw(previous);
        throw Error("failed allocation");
      },
      dispose() {}
    });
  `;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith("@project/") && specifier !== "./radixResize.ts") return next(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(phone) };
  } });
  t.after(() => hooks.deregister());
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { search: "" }, setTimeout } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const { createView } = await import("../src/page/view.ts");
  const doc = (hFov: number) => ({ background: null, track: {
    shape: "16:9", camera: { hFov }, fps: 30, frames: [{ frame: 0 }],
  } } as FilmDoc);
  const before = doc(64), next = doc(72);
  const draws: unknown[] = [];
  const view = await createView(draws as never, before, [1920, 1080], () => false);
  try {
    await assert.rejects(view.resize!([1920, 1080], next), /failed allocation/);
    assert.equal(draws[0], next.track.frames[0]);
    assert.equal(draws[1], before.track.frames[0]);
  } finally {
    await view.dispose();
  }
});

test("the viewer may name the first scan, and without a name the engine gets what it always got", opts, async t => {
  const phone = `
    export const ENGINE_KIND = "radix", GFX = { items: [] };
    export const needsFit = () => false, buildGfx = null, resolveGfx = null, renderFrame = null, reviewOptics = undefined;
    export const createEngine = options => { options.host.push(options); throw Error("stop here"); };
  `;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith("@project/")) return next(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(phone) };
  } });
  t.after(() => hooks.deregister());
  const { createView } = await import("../src/page/view.ts?scan-file" as "../src/page/view.ts");
  const doc = { background: null, track: { shape: "16:9", scene: {}, camera: { hFov: 64 }, fps: 30, frames: [{ frame: 0 }] } } as unknown as FilmDoc;
  const seen: Record<string, unknown>[] = [];
  for (const extra of [undefined, {}, { scanFile: "scene.spz" }]) {
    await assert.rejects(createView(seen as never, doc, [1280, 720], () => false, extra), /stop here/);
  }
  assert.deepEqual(seen.map(o => o.plyUrl), ["scan/scene.ply", "scan/scene.ply", "scan/scene.spz"]);
  const keys = ["width", "height", "host", "plyUrl", "fileUrl", "scene", "cam", "film", "fx", "fit", "hasGraphics", "onGpu"];
  for (const o of seen) assert.deepEqual(Object.keys(o), keys);
});

test("a resize and a swap run in arrival order", opts, async () => {
  const v = fakeView();
  const resize = () => v.run(async () => { v.order.push("resize"); });
  await Promise.all([resize(), v.swap(film(1)), resize()]);
  assert.deepEqual(v.order, ["resize", "replace", "warm 2", "draw", "resize"]);
});

test("a rejected swap asks for a reload once", opts, async () => {
  const v = fakeView(Promise.resolve(), true);
  let reloads = 0;
  await runFilmEvent(Promise.resolve(), () => v.swap(film(1)), () => { reloads++; });
  assert.equal(reloads, 1);
  assert.deepEqual(v.order, ["replace", "warm 2", "draw"]);
});

test("WebGL2 skips WebGPU scopes and a thrown warm-up still rejects", opts, async () => {
  const v = fakeView(Promise.resolve(), true);
  v.engine.gpu.backend = "webgl2";
  await v.swap(film(1));
  assert.deepEqual(v.order, ["replace", "warm 2", "draw"]);
  const failed = fakeView(Promise.reject(new Error("warm failed")));
  await assert.rejects(failed.swap(film(2)), /warm failed/);
  assert.deepEqual(failed.order, ["replace", "warm 3"]);
});

test("a film event during the first load waits for it", opts, async () => {
  const init = gate(), v = fakeView();
  let decided = false;
  const event = runFilmEvent(init.wait, () => { decided = true; return v.swap(film(1)); }, () => assert.fail());
  await Promise.resolve();
  assert.equal(decided, false);
  init.open();
  await event;
  assert.equal(decided, true);
  assert.deepEqual(v.live(), film(1).track.fx);
});

test("removing the whole stack swaps to undefined, warms no windows and redraws", opts, async () => {
  const v = fakeView();
  await v.swap(film(1));
  const empty = film(2);
  empty.track.fx = undefined;
  empty.fxWindows = [];
  await v.swap(empty);
  assert.equal(v.live(), undefined);
  assert.equal(v.installed(), undefined);
  assert.deepEqual(v.order.slice(-3), ["replace", "warm ", "draw"]);
});

test("fog notices follow each swap including clearing the reason", opts, async () => {
  const engine = { gpu: { backend: "webgl2" }, weatherProblem: undefined as string | undefined };
  const seen: (string | undefined)[] = [];
  const swap = createFxSwap({
    engine: engine as never, enqueue: operation => operation(),
    replace: () => {}, setLive: () => {}, warm: async () => {}, redraw: async () => {},
    onWeatherProblem: reason => seen.push(reason),
  });
  for (const reason of ["WebGL2 has no depth output", "graphics present", undefined]) {
    engine.weatherProblem = reason;
    await swap(film(1));
  }
  assert.deepEqual(seen, ["WebGL2 has no depth output", "graphics present", undefined]);
});

test("air change releases the cached pass and redraws only an active weather frame", opts, async () => {
  const { refreshAir } = await import("../src/page/remount.ts");
  let disposals = 0, draws = 0;
  const redraw = async () => { draws++; };
  const cached = () => ({ air: {}, weather: { dispose() { disposals++; } } });
  const e = { ...cached(), effects: { weather: (t: number) => t > 2 ? {} : undefined } };
  await refreshAir(e as never, 1, redraw);
  assert.equal(e.air, undefined);
  assert.equal(e.weather, undefined);
  assert.equal(draws, 0);
  Object.assign(e, cached());
  await refreshAir(e as never, 3, redraw);
  await refreshAir(e as never, 3, redraw);
  await refreshAir({} as never, 3, redraw);
  assert.equal(draws, 1);
  assert.equal(disposals, 2);
});

import { test } from "node:test";
import assert from "node:assert/strict";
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

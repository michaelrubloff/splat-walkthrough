import assert from "node:assert/strict";
import { test } from "node:test";
import { createSharpener } from "../src/page/sharpen.ts";
import { createResizeQueue } from "../src/page/resizeQueue.ts";
import { exactStatus } from "../src/page/sharpen.ts";

const bounded = { timeout: 30_000 };
const later = (ms = 10) => new Promise<void>(resolve => setTimeout(resolve, ms));

// The view's real queue, with a stage of `slices` steps. `log` holds what ran, in order.
function rig(slices = 3) {
  const log: string[] = [];
  const queue = createResizeQueue();
  let finish!: () => void, fail!: (error: Error) => void;
  const loaded = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  loaded.catch(() => {});
  let left = slices;
  const stage = {
    loaded,
    get done() { return left === 0; },
    step() {
      if (left) log.push("slice " + --left);
      return left === 0;
    },
  };
  let paused = async () => {};
  const sharpener = createSharpener({
    stage, enqueue: queue.run, pause: () => paused(),
    redraw: async () => { log.push(stage.done ? "full redraw" : "base redraw"); },
  });
  const draw = (name = "draw") => queue.run(async () => {
    log.push(name);
    sharpener.drawn();
  });
  return { log, queue, stage, sharpener, draw, finish, fail, setPause: (fn: () => Promise<void>) => { paused = fn; } };
}

test("nothing is uploaded before run, and a queued draw gets in between two slices", bounded, async () => {
  const r = rig();
  r.finish();
  await r.draw("first");
  await later();
  assert.deepEqual(r.log, ["first"]);
  r.setPause(async () => { if (r.log.at(-1) === "slice 2") void r.draw("seek"); });
  await r.sharpener.run();
  await r.queue.idle();
  assert.deepEqual(r.log, ["first", "slice 2", "seek", "slice 1", "slice 0"]);
  assert.equal(r.sharpener.sharpening, true); // The picture on screen still lacks SH.
  await r.draw("last");
  assert.equal(r.sharpener.sharpening, false);
});

test("a capture asked for at the first picture waits, and three of them share one redraw", bounded, async () => {
  const r = rig();
  await r.draw("first");
  const reads = [1, 2, 3].map(n => r.sharpener.complete(async () => {
    r.log.push("read " + n);
    return n;
  }));
  const run = r.sharpener.run();
  await later();
  assert.deepEqual(r.log, ["first"]);
  r.finish();
  assert.deepEqual(await Promise.all(reads), [1, 2, 3]);
  await run;
  assert.deepEqual(r.log, ["first", "slice 2", "slice 1", "slice 0", "full redraw", "read 1", "read 2", "read 3"]);
  assert.equal(r.sharpener.sharpening, false);
  assert.equal(await r.sharpener.complete(async () => 4), 4);
  assert.equal(r.log.filter(s => s === "full redraw").length, 1);
});

test("a hidden first picture is not redrawn for a capture", bounded, async () => {
  const r = rig(1);
  assert.equal(r.sharpener.sharpening, true);
  r.finish();
  await r.sharpener.run();
  assert.equal(r.sharpener.sharpening, false);
  await r.sharpener.complete(async () => {});
  assert.deepEqual(r.log, ["slice 0"]);
});

for (const when of ["before the scan is read", "between slices"]) {
  test(`stop ${when} queues nothing further and turns away a waiting capture`, bounded, async () => {
    const r = rig();
    await r.draw("first");
    const capture = assert.rejects(r.sharpener.complete(async () => assert.fail("read a stopped view")),
      { message: "The scan is reloading. Try again." });
    const run = r.sharpener.run();
    if (when === "between slices") {
      r.setPause(async () => r.sharpener.stop());
      r.finish();
    } else {
      r.sharpener.stop();
      r.fail(Error("aborted"));
    }
    await capture;
    await run; // A stopped view is not a failure.
    await later();
    assert.deepEqual(r.log, when === "between slices" ? ["first", "slice 2"] : ["first"]);
    await assert.rejects(r.sharpener.complete(async () => {}), /reloading/);
    assert.equal(r.sharpener.sharpening, true);
  });
}

test("a failed read rejects run once, and the picture never counts as complete", bounded, async t => {
  const unhandled = t.mock.fn();
  process.on("unhandledRejection", unhandled);
  t.after(() => process.off("unhandledRejection", unhandled));
  const r = rig();
  await r.draw("first");
  const run = r.sharpener.run();
  const capture = r.sharpener.complete(async () => assert.fail("read a base picture"));
  r.fail(Error("scanCache: unusable short response"));
  await assert.rejects(run, /short response/);
  await assert.rejects(capture, /reloading/);
  await r.draw();
  await later();
  assert.equal(r.sharpener.sharpening, true);
  assert.deepEqual(r.log, ["first", "draw"]);
  assert.equal(unhandled.mock.callCount(), 0);
});

test("without a stage a read goes straight to the queue, with no wait and no draw", bounded, async () => {
  const queued: unknown[] = [];
  const sharpener = createSharpener({
    stage: undefined, redraw: () => assert.fail(), pause: () => assert.fail(),
    enqueue: async fn => { queued.push(fn); return fn(); },
  });
  sharpener.drawn();
  assert.equal(sharpener.sharpening, false);
  const read = async () => "png";
  const result = sharpener.complete(read);
  assert.deepEqual(queued, [read]);
  assert.equal(await result, "png");
  await sharpener.run();
  sharpener.stop();
  assert.equal(await sharpener.complete(read), "png");
  assert.equal(queued.length, 2);
});

test("the badge says sharpening instead of exact or close, and never hides an unsettled picture", bounded, () => {
  assert.equal(exactStatus("exact", false, false), "exact");
  assert.equal(exactStatus("exact", true, false), "close");
  assert.equal(exactStatus("exact", false, true), "sharpening");
  assert.equal(exactStatus("exact", true, true), "sharpening");
  assert.equal(exactStatus("unsettled", false, false), "unsettled");
  assert.equal(exactStatus("live", false, false), "live");
  assert.equal(exactStatus("live", true, false), "live");
  assert.equal(exactStatus("live", false, true), "sharpening");
});

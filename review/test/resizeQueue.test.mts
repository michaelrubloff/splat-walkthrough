import { test } from "node:test";
import assert from "node:assert/strict";
import { createResizeQueue } from "../src/page/resizeQueue.ts";

const opts = { timeout: 1500 };
test("consecutive resizes and an exact draw run in order", opts, async () => {
  const queue = createResizeQueue();
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = queue.resize([1920, 1080], async () => {
    calls.push("first");
    await gate;
  }, async () => {});
  const second = queue.resize([2160, 3840], async () => { calls.push("second"); }, async () => {});
  const exact = queue.run(async () => { calls.push("draw frame 18"); });
  await Promise.resolve();
  assert.deepEqual(calls, ["first"]);
  release();
  await Promise.all([first, second, exact]);
  assert.deepEqual(calls, ["first", "second", "draw frame 18"]);
});

test("a failed allocation restores the canvas before another draw", opts, async () => {
  const queue = createResizeQueue();
  const canvas = { width: 1920, height: 1080 };
  const attempt = queue.resize([3840, 2160], async () => {
    Object.assign(canvas, { width: 3840, height: 2160 });
    throw Error("out of memory");
  }, async () => { Object.assign(canvas, { width: 1920, height: 1080 }); });
  const draw = queue.run(async () => [canvas.width, canvas.height]);
  await assert.rejects(attempt, /^Error: could not draw at 3840 x 2160/);
  assert.deepEqual(await draw, [1920, 1080]);
});

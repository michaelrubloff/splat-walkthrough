import assert from "node:assert/strict";
import { test } from "node:test";
import { SWIPE_KEYS, swipeAt, targetRow, versionAt, visible } from "../src/compare.ts";

test("the swipe splits pixel centers, including ties and subpixel edges", { timeout: 5000 }, () => {
  const cut = (at: number) => ({ kind: "swipe" as const, at });
  for (const [at, expected] of [[0, "11111"], [0.1, "11111"], [0.1001, "01111"], [0.5, "00111"],
    [0.9, "00001"], [0.91, "00000"], [1, "00000"]] as const) {
    for (const y of [0, 1, 2]) {
      assert.equal(Array.from({ length: 5 }, (_, x) => versionAt(cut(at), x, y, 5, 3)).join(""), expected);
    }
    assert.deepEqual(visible(cut(at), 5), [...new Set([...expected].map(Number))]);
  }
  assert.deepEqual(visible(cut(0.5)), [0, 1]);
  assert.deepEqual(visible(cut(0)), [1]);
  assert.deepEqual(visible(cut(1)), [0]);
});

test("the same canvas rows read opposite raw rows on WebGL2", { timeout: 5000 }, () => {
  assert.deepEqual([0, 1, 2].map(y => targetRow(y, 3, "webgpu")), [0, 1, 2]);
  assert.deepEqual([0, 1, 2].map(y => targetRow(y, 3, "webgl2")), [2, 1, 0]);
});

test("the second side eases through the swipe independent of seek order", { timeout: 5000 }, () => {
  const samples = [...SWIPE_KEYS, [-1, 0], [0.5, 0], [1.5, 0.15625], [2, 0.5], [4, 1], [5.25, 0.75], [7, 0.5], [9, 0.5]];
  for (const [time, expected] of [...samples, ...samples.reverse()]) assert.equal(swipeAt(time), expected);
});

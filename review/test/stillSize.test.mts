import assert from "node:assert/strict";
import { test } from "node:test";
import { cappedSize, thumbSize } from "../src/page/stillSize.ts";

const T = { timeout: 10_000 };

test("cappedSize caps the long side, keeps the aspect ratio and never enlarges", T, () => {
  assert.deepEqual(cappedSize(3840, 2160, 1600), [1600, 900]);
  assert.deepEqual(cappedSize(2160, 3840, 1600), [900, 1600]);
  assert.deepEqual(cappedSize(1920, 1080, 1600), [1600, 900]);
  assert.deepEqual(cappedSize(1280, 720, 1600), [1280, 720]);
  assert.deepEqual(cappedSize(1600, 1600, 1600), [1600, 1600]);
  assert.deepEqual(cappedSize(10000, 1, 1600), [1600, 1]);
});

test("thumbSize is the target width at the source's aspect ratio", T, () => {
  assert.deepEqual(thumbSize(1920, 1080, 320), [320, 180]);
  assert.deepEqual(thumbSize(1080, 1920, 320), [320, 569]);
  assert.deepEqual(thumbSize(0, 0, 0), [1, 1]);
});

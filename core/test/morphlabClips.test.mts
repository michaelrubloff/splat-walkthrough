import assert from "node:assert/strict";
import { test } from "node:test";
import { clipSample, parseClip } from "../tools/morphlab-stills/clip.ts";

test("clip arguments default to stills and quantize duration to whole frames", { timeout: 2000 }, () => {
  assert.equal(parseClip("pattern"), undefined);
  assert.deepEqual(parseClip("pattern", "3"), { fps: 24, frames: 72, seconds: 3, poster: 43 });
  assert.deepEqual(parseClip("pattern", "1.26", "10"), { fps: 10, frames: 13, seconds: 1.3, poster: 8 });
  for (const bad of ["", "-1", "0", "NaN", "Infinity", "3s", "0.01"]) assert.throws(() => parseClip("pattern", bad), /--clip/);
  for (const bad of ["", "0", "-1", "1.5", "fast"]) assert.throws(() => parseClip("morph", "3", bad), /--fps/);
  assert.throws(() => parseClip("morph", "0.6"), /morph holds/);
  assert.throws(() => parseClip("morph", "3", "2"), /morph holds/);
});

test("pattern clip eases over the first 40 percent then holds as elapsed time advances", { timeout: 2000 }, () => {
  const clip = parseClip("pattern", "3")!;
  for (const [elapsed, expected] of [[0, 0], [0.3, 0.15625], [0.6, 0.5], [1.2, 1], [1.8, 1], [71 / 24, 1]]) {
    assert.ok(Math.abs(clipSample("pattern", clip, elapsed).progress - expected) < 1e-12);
  }
});

test("morph clip holds each place for 0.3 seconds around Morph Lab's once curve", { timeout: 2000 }, () => {
  const clip = parseClip("morph", "3")!;
  for (const t of [0, 7 / 24, 0.3]) assert.deepEqual(clipSample("morph", clip, t), { progress: 0, side: "source" });
  for (const [t, expected] of [[0.9, 0.15625], [1.5, 0.5], [2.1, 0.84375]]) {
    const sample = clipSample("morph", clip, t);
    assert.equal(sample.side, "blend");
    assert.ok(Math.abs(sample.progress - expected) < 1e-12);
  }
  for (const t of [2.7, 71 / 24]) assert.deepEqual(clipSample("morph", clip, t), { progress: 1, side: "target" });
});

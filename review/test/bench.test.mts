import { test } from "node:test";
import assert from "node:assert/strict";
import { runRadixBench, runSparkBench } from "../src/page/bench.ts";

const makeFrame = (frame: number) => ({
  frame,
  pos: [0, 1.6, 0] as [number, number, number],
  quat: [0, 0, 0, 1] as [number, number, number, number],
  focus: 3,
  pupilMm: 0,
  qTab: Array.from({ length: 64 }, () => 0),
  ev: 0,
  wb: [1, 1, 1] as [number, number, number],
});

test("runRadixBench returns frames, per-frame timings, backend, and adapter", async () => {
  let t = 100;
  const durations = [12, 18, 15];
  const drawn: number[] = [];
  const gfxTimes: number[] = [];
  const fakeEngine = {
    gpu: { backend: "webgpu" as const, adapter: "Fake GPU", software: false },
  };

  const result = await runRadixBench({
    engine: fakeEngine,
    frames: [0, 10, 20],
    mode: "meter",
    fps: 30,
    frameInput: (f) => makeFrame(f),
    gfxUpdate: (timeS) => gfxTimes.push(timeS),
    renderFrame: async (_e, inp) => {
      drawn.push(inp.frame);
      t += durations[drawn.length - 1];
    },
    now: () => t,
  });

  assert.deepEqual(result, {
    frames: [0, 10, 20],
    frameMs: [12, 18, 15],
    backend: "webgpu",
    adapter: "Fake GPU",
  });
  assert.deepEqual(drawn, [0, 10, 20]);
  assert.deepEqual(gfxTimes, [0, 10 / 30, 20 / 30]);
});

test("runSparkBench returns median drawMs, sortMs, exactMs, and frame count", async () => {
  let t = 0;
  const fakeEngine = {
    sortTries: 4 as number | undefined,
    scene: {},
    refCam: {},
    spark: {
      sorting: false,
      sortDirty: false,
      update: async () => {
        t += 20;
      },
    },
    beforeSortUpdate: undefined as ((spark: unknown) => void) | undefined,
  };
  let renderCalls = 0;
  const drawStep = [5, 7, 9];
  const exactStep = [30, 40, 50];

  const result = await runSparkBench({
    engine: fakeEngine,
    frames: [0, 10, 20],
    mode: "final",
    fps: 30,
    frameInput: (f) => makeFrame(f),
    renderFrame: async () => {
      const idx = Math.floor(renderCalls / 2);
      const isDraw = renderCalls % 2 === 0;
      renderCalls += 1;
      t += isDraw ? drawStep[idx] : exactStep[idx];
    },
    gpuSync: () => {
      t += 1;
    },
    now: () => t,
    sleep: async () => undefined,
  });

  assert.deepEqual(result, {
    frames: 3,
    drawMs: 8,
    sortMs: 20,
    exactMs: 41,
  });
  assert.equal(fakeEngine.sortTries, 4);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createResizeQueue } from "../src/page/resizeQueue.ts";
import { createRadixResize } from "../src/page/radixResize.ts";
import type { FilmDoc } from "../src/film-types.ts";

const opts = { timeout: 1500 };

test("a disposal error after commit keeps the new optics and releases the other targets", opts, async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const disposed: string[] = [];
  const target = (name: string) => ({
    width: 10, height: 10, texture: {}, setSize() {}, clone: () => target("new " + name),
    dispose: () => { disposed.push(name); },
  });
  const pass = () => ({ quad: { material: { dispose() {} } } });
  const engine = {
    rtA: target("sensor"), rtRef: target("ref"), passA: pass(), passB: pass(), dof: {}, cam: {},
    glow: { dispose: () => { throw Error("dispose failed"); } },
    refCam: { updateProjectionMatrix() {} }, splats: { objectParams: {} },
    renderer: { setSize() {}, getContext: () => ({ getConfiguration: () => ({
      device: { pushErrorScope() {}, popErrorScope: async () => null },
    }) }) },
  };
  const optics = { createSensorPass: pass, createIspPass: pass, makeDof: () => ({}),
    refTargetSize: () => ({ refW: 20, refH: 20, refTan: [1, 1], outTan: [1, 1] }),
    maxSplatRadius: () => 1, createBloom: () => ({ dispose() {} }) };
  const film = { track: { camera: {} } } as FilmDoc;
  const oldSensor = engine.rtA;
  let commits = 0, draws = 0;
  const resize = createRadixResize(engine as unknown as Parameters<typeof createRadixResize>[0],
    optics as unknown as Parameters<typeof createRadixResize>[1], createResizeQueue(), async () => { draws++; });
  await resize.resize([20, 20], film, () => film, () => { commits++; });
  assert.equal(commits, 1);
  assert.equal(draws, 1);
  assert.notEqual(engine.rtA, oldSensor);
  assert.deepEqual(disposed.sort(), ["ref", "sensor"]);
  assert.equal(warnings.mock.callCount(), 1);
  resize.dispose();
  assert.ok(disposed.includes("new sensor"));
});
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

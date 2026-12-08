import { test } from "node:test";
import assert from "node:assert/strict";
import { createResizeQueue, resizeWithRollback } from "../src/page/resizeQueue.ts";
import { createRadixResize, useLiveLight } from "../src/page/radixResize.ts";
import { SHAPE_LIST, shapeSize } from "../../core/src/shape.ts";
import type { FilmDoc } from "../src/film-types.ts";

const opts = { timeout: 10000 };

const setup = () => {
  const disposed: string[] = [];
  const cameras: FilmDoc["track"]["camera"][] = [];
  const target = (name: string) => ({
    width: 10, height: 10, texture: {}, setSize() {}, clone: () => target("new " + name),
    dispose: () => { disposed.push(name); },
  });
  const pass = () => ({ quad: { material: { dispose() {} } } });
  const engine = {
    rtA: target("sensor"), rtRef: target("ref"), passA: pass(), passB: pass(), dof: {}, cam: {},
    glow: { dispose() {} },
    refCam: { updateProjectionMatrix() {} }, splats: { objectParams: {} },
    renderer: { setSize() {}, getContext: () => ({ getConfiguration: () => ({
      device: { pushErrorScope() {}, popErrorScope: async () => null },
    }) }) },
  };
  const optics = { createSensorPass: pass, createIspPass: pass, makeDof: () => ({}),
    refTargetSize: (cam: FilmDoc["track"]["camera"]) => {
      cameras.push(cam);
      return { refW: 20, refH: 20, refTan: [1, 1], outTan: [1, 1] };
    },
    maxSplatRadius: () => 1, createBloom: () => ({ dispose() {} }) };
  const film = { track: { camera: { supersample: 1.7, overscanDeg: 9, k1: 0.08, ca: 0.002 } } } as FilmDoc;
  return { disposed, cameras, engine, film, create: (redraw: () => Promise<void>) =>
    createRadixResize(engine as unknown as Parameters<typeof createRadixResize>[0],
      optics as unknown as Parameters<typeof createRadixResize>[1], redraw) };
};

test("a disposal error after commit keeps the new optics and releases the other targets", opts, async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const { engine, disposed, film, create } = setup();
  engine.glow.dispose = () => { throw Error("dispose failed"); };
  const oldSensor = engine.rtA;
  let draws = 0;
  const resize = create(async () => { draws++; });
  await resize.resize([20, 20], film, film, false);
  assert.equal(draws, 1);
  assert.notEqual(engine.rtA, oldSensor);
  assert.deepEqual(disposed.sort(), ["ref", "sensor"]);
  assert.equal(warnings.mock.callCount(), 1);
  resize.dispose();
  assert.ok(disposed.includes("new sensor"));
});

test("only playing Radix at the 4K size uses live light in every shape", opts, () => {
  for (const shape of SHAPE_LIST) {
    for (const tier of ["720p", "1080p", "4K"] as const) {
      const size = shapeSize(shape, tier);
      for (const playing of [false, true]) {
        assert.equal(useLiveLight("radix", size, playing), playing && tier === "4K");
        assert.equal(useLiveLight("spark", size, playing), false);
      }
    }
  }
});

test("4K play and pause switch once each, and a settled scrub uses the project's optics", opts, async () => {
  const { create, film, engine, cameras } = setup();
  const size = shapeSize("16:9", "4K");
  const camera = film.track.camera;
  const resize = create(async () => assert.fail("the transition should paint the requested frame"));
  const drawn: number[] = [];
  const draw = (playing: boolean, frame: number) =>
    resize.draw(size, film, useLiveLight("radix", size, playing), async () => { drawn.push(frame); });
  await draw(false, 17);
  await draw(true, 18);
  const liveTarget = engine.rtRef;
  await draw(true, 19);
  assert.equal(engine.rtRef, liveTarget);
  assert.equal(resize.liveLight, true);
  await draw(false, 19);
  const exactTarget = engine.rtRef;
  await draw(false, 75);
  assert.equal(engine.rtRef, exactTarget);
  assert.notEqual(exactTarget, liveTarget);
  assert.equal(resize.liveLight, false);
  assert.deepEqual(cameras, [{ ...camera, supersample: 1, overscanDeg: 0 }, camera]);
  assert.equal(cameras[1], camera);
  assert.deepEqual(drawn, [17, 18, 19, 19, 75]);
  resize.dispose();
});

test("a failed first light frame restores the exact target and releases the trial targets", opts, async () => {
  const { create, film, engine, disposed } = setup();
  const original = engine.rtRef;
  const resize = create(async () => {
    assert.equal(engine.rtRef, original);
    assert.equal(resize.liveLight, false);
  });
  await assert.rejects(resize.draw(shapeSize("4:5", "4K"), film, true, async () => {
    assert.equal(resize.liveLight, true);
    throw Error("allocation failed");
  }), /Restored the previous size/);
  assert.equal(engine.rtRef, original);
  assert.equal(resize.liveLight, false);
  assert.deepEqual(disposed.sort(), ["new ref", "new sensor"]);
});

test("consecutive resizes and an exact draw run in order", opts, async () => {
  const queue = createResizeQueue();
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = queue.run(() => resizeWithRollback([1920, 1080], async () => {
    calls.push("first");
    await gate;
  }, async () => {}));
  const second = queue.run(() => resizeWithRollback([2160, 3840], async () => { calls.push("second"); }, async () => {}));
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
  const attempt = queue.run(() => resizeWithRollback([3840, 2160], async () => {
    Object.assign(canvas, { width: 3840, height: 2160 });
    throw Error("out of memory");
  }, async () => { Object.assign(canvas, { width: 1920, height: 1080 }); }));
  const draw = queue.run(async () => [canvas.width, canvas.height]);
  await assert.rejects(attempt, /^Error: could not draw at 3840 x 2160/);
  assert.deepEqual(await draw, [1920, 1080]);
});

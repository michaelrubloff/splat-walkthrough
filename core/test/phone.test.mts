import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { dofRadius } from "../src/dof.ts";
import { PHONE, backendPlan, refTargetSize } from "../src/track.ts";
import { frameHFov } from "../src/shape.ts";

test("the engine opts into the second projection and reference attachment together", { timeout: 10000 }, async (t) => {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  t.after(() => hook.deregister());
  const { enginePlan } = await import("../src/phone.ts");
  for (const backend of ["webgl2", "webgpu"] as const) for (const fit of [undefined, false, true]) {
    assert.deepEqual(enginePlan({ fit } as Parameters<typeof enginePlan>[0], backend), fit && backend === "webgpu"
      ? { projection: "splat-walkthrough-phone-fit", colorTargets: 3 }
      : { projection: "splat-walkthrough-phone", colorTargets: 1 });
  }
});

test("depth of field keeps the focus band sharp", () => {
  assert.equal(dofRadius(2, 2, 0.02, 0.1), 0);
  assert.equal(dofRadius(4, 3, 0.02, 0.25), 0);
  assert.ok(Math.abs(dofRadius(4, 2, 0.02, 0.1) - 4 * Math.tan(0.01) * 0.4) < 1e-12);
  assert.equal(dofRadius(0, 2, 0.02, 0.1), 0);
  assert.equal(dofRadius(4, 2, 0, 0.1), 0);
});

test("each backend uses its own sort plan", () => {
  assert.equal(backendPlan({ backend: "webgpu", adapter: "", software: false }), "in-frame");
  assert.equal(backendPlan({ backend: "webgl2", adapter: "", software: false }), "exact-wait");
});

test("debug.backend requests the preserved WebGL2 canvas even when WebGPU is available", async (t) => {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  t.after(() => hook.deregister());
  const { createEngine } = await import("../src/phone.ts");
  const browser = Object.assign(Object.create(navigator), { gpu: {} });
  t.mock.getter(globalThis, "navigator", () => browser);
  const getContext = t.mock.fn(() => null);
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ getContext }) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  await assert.rejects(createEngine({ debug: { backend: "webgl2" } } as Parameters<typeof createEngine>[0]),
    /WebGL2 context creation failed/);
  assert.deepEqual(getContext.mock.calls[0].arguments, ["webgl2", { preserveDrawingBuffer: true, antialias: false, alpha: true }]);
});

for (const [width, height] of [[1920, 1080], [1080, 1920], [3840, 2160]]) {
  test(`reference size matches the starter camera at ${width} x ${height}`, () => {
    const cam = { ...PHONE, hFov: frameHFov(64, width, height) };
    const x = Math.tan((cam.hFov / 2) * (Math.PI / 180));
    const y = x * height / width;
    const rx = Math.tan(Math.atan(x * (1 + 0.035 + 0.0011)) + 7 * Math.PI / 180);
    const ry = Math.tan(Math.atan(y * (1 + 0.035 * 0.4)) + 7 * Math.PI / 180);
    const pixels = width / (2 * x) * 1.3;
    assert.deepEqual(refTargetSize(cam, width, height), {
      refW: Math.round(2 * rx * pixels), refH: Math.round(2 * ry * pixels),
      refTan: [rx, ry], outTan: [x, y],
    });
  });
}

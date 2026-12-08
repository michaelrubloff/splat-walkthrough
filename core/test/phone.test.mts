import assert from "node:assert/strict";
import { test } from "node:test";
import { dofRadius } from "../src/dof.ts";
import { PHONE, backendPlan, refTargetSize } from "../src/track.ts";
import { frameHFov } from "../src/shape.ts";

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

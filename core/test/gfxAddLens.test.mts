import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { frameInputs, PHONE, refTargetSize } from "../src/track.ts";
import { frameHFov } from "../src/shape.ts";
import { fragment } from "./tslNumbers.ts";

async function load() {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(id, context, next) {
    if (id === "three/tsl" || id === "three/webgpu") return next(new URL("./tslNumbers.ts", import.meta.url).href, context);
    if (id === "three") return next(id, { ...context, parentURL: review });
    if (id === "./scene.json" || id.startsWith("./generated/")) {
      return next(new URL("../../review/test/fixtures/radix-room/src/" + id, import.meta.url).href, context);
    }
    return next(id, context);
  } });
  try {
    return { ...await import("three"), ...await import("../src/camera-sim.tsl.ts"),
      ...await import("../src/gfxResolve.ts"), ...await import("../src/filmLens.ts") };
  } finally { hook.deregister(); }
}
const { Quaternion, Vector3, Euler, createSensorPass, filmPixel, projectPoint } = await load();
const timeout = { timeout: 30_000 };
const pose = new Quaternion().setFromEuler(new Euler(0.1, -0.4, 0.2));
const motion = {
  FPS: 30, camPositionAt: () => new Vector3(3, 1.7, -5), virtQuatAt: () => pose.clone(),
  focusAt: () => 4, pupilAt: () => 2,
};
const tables = {
  still: () => pose.clone(),
  turn: (t: number) => pose.clone().multiply(new Quaternion().setFromEuler(new Euler(0, t * Math.PI / 3, 0))),
  shake: (t: number) => pose.clone().multiply(new Quaternion().setFromEuler(
    new Euler(0.012 * Math.sin(55*t), -0.015 * Math.sin(44*t), 0.02 * Math.cos(50*t)))),
};
const shapes: [number, number][] = [[1920, 1080], [1080, 1920]];
for (const size of shapes) for (const [name, rawQuatAt] of Object.entries(tables)) {
  const [w, h] = size;
  // At the normal shutter the ten taps share a random offset up to 1/20 of
  // the exposure (about a pixel in the turn). Also check a short exposure
  // where this physical difference from the midpoint is below 0.1 px.
  for (const exposure of [1 / 1600, PHONE.exposure]) test(size.join("x") + " " + name +
    " inverts the real sensor's green samples at 1/" + 1 / exposure + " s", timeout, t => {
    const hFov = frameHFov(64, w, h);
    const cam = { ...PHONE, hFov, exposure };
    const frame = frameInputs(0, { ...motion, rawQuatAt }, cam);
    const { refTan, outTan } = refTargetSize(cam, w, h);
    const pass = createSensorPass(cam, w, h, {} as never, refTan, outTan);
    pass.table.forEach((q, i) => q.fromArray(frame.qTab, 4*i));
    // Keep the full tabWindow and table. With only the exposure uniform
    // closed, all ten taps measure exactly the midpoint that filmPixel solves.
    const midpoint = createSensorPass(cam, w, h, {} as never, refTan, outTan);
    midpoint.table.forEach((q, i) => q.fromArray(frame.qTab, 4 * i));
    (midpoint.uniforms.exposure as unknown as { v: number[] }).v[0] = 0;
    let worst = 0, middle = 0, plain = 0, noRow = 0;
    const grid = (n: number) => Array.from({ length: 7 }, (_, i) => 2 + (n - 4) * i / 6);
    const through = (quad: typeof pass.quad, x: number, y: number) => {
      const samples = fragment(quad, x, y, w, h);
      assert.equal(samples.length, 32); // ten RGB triplets and two glare taps
      const green = samples.slice(0, 30).filter((_, i) => i % 3 === 1);
      const mean = (i: number) => green.reduce((s, uv) => s + uv[i], 0) / green.length;
      return new Vector3((2 * mean(0) - 1) * refTan[0], (1 - 2 * mean(1)) * refTan[1], -1)
        .multiplyScalar(4).applyQuaternion(pose).add(motion.camPositionAt()).toArray();
    };
    for (const x of grid(w)) for (const y of grid(h)) {
      const p = through(pass.quad, x, y);
      const error = (q: { x: number; y: number } | null) => Math.hypot(q!.x - x, q!.y - y);
      worst = Math.max(worst, error(filmPixel(p, frame, cam, size)));
      middle = Math.max(middle, error(filmPixel(through(midpoint.quad, x, y), frame, cam, size)));
      plain = Math.max(plain, error(projectPoint(p, frame, { frameSize: size, hFov })));
      if (y === 2) noRow = Math.max(noRow, error(filmPixel(p, frame, { ...cam, rsCorrection: 1 }, size)));
    }
    t.diagnostic(JSON.stringify({ worst, middle, plain, noRow }));
    assert.ok(middle < 0.001, String(middle));
    if (name === "turn") assert.ok(noRow > 2);
    if (name === "still" && w > h) {
      // Start at the plain frame corner. Starting at a bent output corner samples beyond it.
      const p = new Vector3(outTan[0], outTan[1], -1).multiplyScalar(4).applyQuaternion(pose)
        .add(motion.camPositionAt()).toArray();
      const a = projectPoint(p, frame, { frameSize: size, hFov })!, b = filmPixel(p, frame, cam, size)!;
      const miss = Math.hypot(a.x - b.x, a.y - b.y);
      t.diagnostic("plain corner miss " + miss);
      assert.ok(miss > 34 && miss < 36);
    }
    assert.ok(worst < (exposure === PHONE.exposure && name !== "still" ? 1 : 0.1), String(worst));
  });
}
test("zero bend and shutter agree with the plain lens, including depth and behind", timeout, () => {
  const cam = { ...PHONE, hFov: 64, k1: 0, readout: 0, exposure: 0 };
  const frame = frameInputs(0, { ...motion, rawQuatAt: tables.shake }, cam);
  for (const size of shapes) for (const z of [-4, -1, 1]) {
    const p = new Vector3(0.7, -0.8, z).applyQuaternion(pose).add(motion.camPositionAt()).toArray();
    const a = projectPoint(p, frame, { frameSize: size, hFov: cam.hFov }), b = filmPixel(p, frame, cam, size);
    if (!a) assert.equal(b, null);
    else assert.ok(b && Math.hypot(a.x-b.x, a.y-b.y, a.d-b.d) < 0.001);
  }
});

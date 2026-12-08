import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Vector3 } from "three/webgpu";
import type { Engine, PlaceObject } from "../src/phone.ts";

const dependencies = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: dependencies } : context);
} });
const THREE = await import("three/webgpu");
const { Splats } = await import("@sparkjsdev/radix/core");
const { pickCapture } = await import("../src/phone.ts");
hook.deregister();

type Capture = Extract<PlaceObject, { kind: "capture" }>;

// The original linear picker is the independent reference for the grid.
function linear(capture: Capture, origin: Vector3, dir: Vector3) {
  if (dir.lengthSq() === 0) return null;
  const axis = dir.clone().normalize();
  const delta = new THREE.Vector3();
  const row = Splats.makeExtSplat();
  const decode = Splats.decoder(Splats.get(capture.data).bundle);
  const scale = capture.matrix.getMaxScaleOnAxis();
  let nearest = Infinity;
  for (let i = 0; i < capture.object.count; i++) {
    decode(capture.leaves ? capture.leaves[i] : i, row);
    delta.set(row.center.x, row.center.y, row.center.z).applyMatrix4(capture.matrix).sub(origin);
    const distance = delta.dot(axis);
    if (distance < 0 || distance >= nearest) continue;
    const radius = scale * Math.max(row.scales.x, row.scales.y, row.scales.z);
    if (delta.addScaledVector(axis, -distance).lengthSq() <= radius * radius) nearest = distance;
  }
  return Number.isFinite(nearest) ? { point: origin.clone().addScaledVector(axis, nearest), distance: nearest } : null;
}

function fixture(data: Capture["data"], matrix = new THREE.Matrix4(), leaves?: Uint32Array) {
  const capture = { kind: "capture", data, matrix, leaves, object: { count: leaves?.length ?? data.count } } as Capture;
  const engine = { layers: [[capture]] } as Engine;
  return { capture, pick: (o: Vector3, d: Vector3) => pickCapture(engine, o, d) };
}

test("indexed picks match 200 linear rays through 200,000 transformed splats", t => {
  let seed = 173;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const vector = (span: number) => new THREE.Vector3((random() - 0.5) * span, (random() - 0.5) * span, (random() - 0.5) * span);
  const data = Splats.make(200_000);
  const encode = Splats.encoder(data.bundles.extSplats);
  const row = Splats.makeExtSplat();
  for (let i = 0; i < data.count; i++) {
    const p = vector(40);
    Object.assign(row.center, p);
    row.scales.x = random() * 0.3;
    row.scales.y = random() * 0.2;
    row.scales.z = random() * 0.1;
    encode(i, row);
  }
  const matrix = new THREE.Matrix4().compose(new THREE.Vector3(4, -7, 11),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 1.1, -0.7)), new THREE.Vector3(1.2, 1.7, 2.3));
  const { capture, pick } = fixture(data, matrix);
  const rays = Array.from({ length: 200 }, () => ({ o: vector(80).applyMatrix4(matrix), d: vector(3) }));
  pick(rays[0].o, rays[0].d);
  const start = performance.now();
  const hits = rays.map(({ o, d }) => pick(o, d));
  const ms = (performance.now() - start) / rays.length;
  let found = 0;
  rays.forEach(({ o, d }, i) => {
    assert.deepEqual(hits[i], linear(capture, o, d), `ray ${i}`);
    if (hits[i]) found++;
  });
  assert.ok(found > 0 && found < rays.length);
  t.diagnostic(`${found} hits, ${rays.length - found} misses, ${ms.toFixed(3)} ms per warm pick`);
  assert.ok(ms < 20);
});

test("rays outside the center bounds, large radii, flat bounds and leaf remaps", () => {
  const data = Splats.make(256);
  const encode = Splats.encoder(data.bundles.extSplats);
  const row = Splats.makeExtSplat();
  for (let i = 0; i < data.count; i++) {
    row.center.x = i;
    row.scales.x = i === 120 ? 90 : 2;
    encode(i, row);
  }
  const leaves = Uint32Array.from({ length: 128 }, (_, i) => i * 2);
  for (const layout of ["extSplats", "covSplats", "packedSplats"] as const) {
    const { pick, capture } = fixture(Splats.convert(data, { layout }), undefined, leaves);
    for (const [o, d] of [
      [[-3, 1, 0], [1, 0, 0]], [[259, 1, 0], [-1, 0, 0]], [[120, 60, 8], [0, 0, -1]],
      [[5, 2, 0], [1, 0, 0]], [[120, 200, 2], [0, 0, -1]], [[3, 0, 0], [0, 0, 0]],
    ]) {
      const origin = new THREE.Vector3().fromArray(o), dir = new THREE.Vector3().fromArray(d);
      assert.deepEqual(pick(origin, dir), linear(capture, origin, dir));
    }
  }
});

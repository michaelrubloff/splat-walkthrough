import assert from "node:assert/strict";
import { test } from "node:test";
import { box, lathe, link, merged, placed, slab, tube, type Part } from "../src/kinds/parts.ts";
import { problemsOf, volumeOf } from "./partChecks.mts";

const limit = { timeout: 10_000 };
type V3 = [number, number, number];
const ball: [number, number][] = Array.from({ length: 25 }, (_, i) => {
  const a = -Math.PI / 2 + (i / 24) * Math.PI;
  return [i === 0 || i === 24 ? 0 : Math.cos(a), Math.sin(a)];
});
const near = (a: number, b: number, share: number, what: string) => assert.ok(Math.abs(a - b) <= share * b, `${what}: ${a}, expected ${b}`);

test("every part is closed, faces outward and has unit normals, whole triangles and its solid's volume", limit, () => {
  const parts: [string, Part, number][] = [
    ["box", box([1, 2, 3], [0.2, 0.3, 0.4]), 0.024],
    ["cylinder", lathe([[0, 0], [1, 0], [1, 2], [0, 2]], 32), 2 * Math.PI],
    ["ball", lathe(ball, 32), 4 * Math.PI / 3],
    ["cone", lathe([[0, 0], [1, 0], [0, 1.5]], 32), Math.PI / 2],
    ["ring (a profile that closes on itself)", lathe([[1, 0], [1.2, 0], [1.2, 0.5], [1, 0.5], [1, 0]], 32), Math.PI * 0.44 * 0.5],
    ["four flat sides", lathe([[0, 0], [1, 0], [1, 1], [0, 1]], 4, true), 2],
    ["rod", tube([[0, 0, 0], [0, 0, 2]], 0.1, 32), Math.PI * 0.02],
    ["slanted slab", slab([[0, 0, 0], [1, 0, 0], [1, 1, 0.5], [0, 1, 0.5]], 0.02), 0.02 * Math.hypot(1, 0.5)],
    // its wire has six sides and each bend six steps
    ["chain link", link(0.05, 0.03, 0.004), 1.5 * Math.sqrt(3) * 0.002 ** 2 * (2 * 0.02 + 24 * 0.013 * Math.sin(Math.PI / 12))],
  ];
  for (const [name, part, volume] of parts) {
    assert.deepEqual(problemsOf(part), [], name);
    near(volumeOf(part), volume, 0.03, `${name} volume`);
  }
});

test("a tube stays its radius from a straight path, and a prefix of its index draws a prefix of its path", limit, () => {
  const path: V3[] = Array.from({ length: 11 }, (_, i) => [0.1 * i, 0.2 * i, -0.1 * i]);
  const n = 8, part = tube(path, 0.02, n), axis = [1, 2, -1].map(v => v / Math.sqrt(6));
  for (let i = 0; i < part.position.length; i += 3) {
    const p = part.position.slice(i, i + 3), along = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
    const off = Math.hypot(...p.map((v, k) => v - along * axis[k]));
    if (off > 1e-6) near(off, 0.02, 0.02, "radius"); // the caps' middles are on the path
  }
  for (const k of [1, 4, 10]) {
    const reach = Math.max(...part.index.slice(0, 6 * n * k).map(i => part.position[3 * i]));
    assert.ok(reach >= 0.1 * k - 1e-9 && reach < 0.1 * k + 0.021, `${k} segments reach ${reach}`);
  }
});

test("a repeated point or a sharp turn does not twist or break a tube", limit, () => {
  const paths: V3[][] = [
    [[0, 0, 0], [0, 0, 0], [1, 0, 0], [1, 0, 0], [2, 0.1, 0]],
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
    [[0, 0, 0], [0, -1, 0], [0.02, -1.4, 0]],
    [[0, 0, 0], [1, 0, 0], [0.2, 0.02, 0]],
  ];
  for (const path of paths) {
    const part = tube(path, 0.01, 8);
    assert.deepEqual(problemsOf(part), [], JSON.stringify(path));
    assert.ok(volumeOf(part) > 0);
  }
  assert.throws(() => tube([[1, 1, 1], [1, 1, 1]], 0.01, 8), /two different points/);
});

test("placed and merged leave their inputs unchanged", limit, () => {
  const a = box([0, 0, 0], [1, 1, 1]), b = link(0.05, 0.03, 0.004);
  const before = JSON.stringify([a, b]);
  const turned = placed(a, [5, 0, 0], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]);
  const all = merged([turned, b]);
  assert.equal(JSON.stringify([a, b]), before);
  assert.deepEqual(problemsOf(all), []);
  near(volumeOf(all), 1 + volumeOf(b), 1e-6, "volume");
  assert.equal(all.position.length, a.position.length + b.position.length);
  assert.ok(Math.min(...turned.position.filter((_, i) => i % 3 === 0)) > 4.4);
});

// The light pieces throw on the scan ([spill], src/lightBudget.ts): plain numbers, no GPU.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import {
  SPILL_FLOOR, SPILL_MAX, SPILL_SOFT, SPILL_WRAP, budgetLights, lightGap, lightLine, lightPower, lightReach, nearestOnLight, spillColor,
  spillGain, spillIrradiance, spillShade, spillTint, type PieceLight,
} from "../src/lightBudget.ts";
import type { V3 } from "../src/gfxPlan.ts";

const limit = { timeout: 10_000 };
const luma = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-12);

test("a point light falls with the square of the distance, faces its surfaces, and ends at its radius", limit, () => {
  const light = { at: [0, 0, 0] as V3, radius: 6 };
  const facing = (d: number) => spillIrradiance(light, [d, 0, 0], [-1, 0, 0]);
  // E = cos / (d^2 + soft^2)^(3/2) * d ... a surface facing it squarely, well inside the reach
  for (const d of [0.5, 1, 2]) {
    const r2 = d * d + SPILL_SOFT * SPILL_SOFT;
    const fade = (1 - (d / 6) ** 4) ** 2;
    assert.ok(close(facing(d), d / r2 ** 1.5 * fade, 1e-9), `${d} m`);
  }
  assert.ok(facing(1) / facing(2) > 3.5, "inverse square");
  // one edge-on gets only the part that ignores its normal; one turned away what that part outweighs (a splat's normal
  // is rough: a surface whose shortest axes point away may face the light)
  const edgeOn = spillIrradiance(light, [1, 0, 0], [0, 1, 0]);
  assert.ok(close(edgeOn, SPILL_WRAP * facing(1), 1e-9));
  assert.ok(close(spillIrradiance(light, [1, 0, 0], [1, 0, 0]), Math.max(0, 2 * SPILL_WRAP - 1) * facing(1), 1e-9));
  assert.ok(spillIrradiance(light, [1, 0, 0], [1, 0, 0]) < 0.5 * facing(1));
  // it fades smoothly to nothing at the radius
  assert.ok(facing(5.9) < 0.05 * facing(5.9 * 0.5));
  assert.equal(facing(6), 0);
  assert.equal(facing(7), 0);
});

test("the far side of a thin wall takes at most SPILL_WRAP of the light where it stands, and none past the reach", limit, () => {
  // No occlusion. The far side of a 0.2 m wall a piece hangs on (z = 0, its light 0.3 m out) takes the share of the
  // light that ignores the normal, less what its turned-away normal takes off: at most SPILL_WRAP (0.7) of what a
  // surface facing the light there takes, 2 SPILL_WRAP - 1 (0.4) with the light square behind it; and it ends where
  // the light does. Pinned here, it is what the far side of a wall shows (0.6 of its front 1 m along, 0.8 2 m along).
  for (const light of [{ at: [0, 2, 0.3] as V3, radius: 3 }, { at: [0, 2, 0.3] as V3, span: [1.2, 0, 0] as V3, radius: 4 }]) {
    for (const x of [0, 0.4, 1, 2, 2.8, 3.5, 5]) {
      const p: V3 = [x, 2, -0.2], q = nearestOnLight(light, p);
      const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      const facing = spillIrradiance(light, p, [(q[0] - p[0]) / d, (q[1] - p[1]) / d, (q[2] - p[2]) / d]);
      const back = spillIrradiance(light, p, [0, 0, -1]);
      assert.ok(back <= SPILL_WRAP * facing + 1e-12, `behind at ${x} m: ${back} vs ${facing} facing the light`);
      if (x === 0 && !light.span) assert.ok(close(back, (2 * SPILL_WRAP - 1) * facing, 1e-9), "square behind");
      if (d >= light.radius) assert.equal(back, 0, `behind at ${x} m, past the reach`);
    }
    const front = (x: number) => spillIrradiance(light, [x, 2, 0], [0, 0, 1]);
    const back = (x: number) => spillIrradiance(light, [x, 2, -0.2], [0, 0, -1]);
    if (!light.span) for (const [x, share] of [[1, 0.62], [2, 0.78]]) assert.ok(close(back(x) / front(x), share, 0.03), `${x}: ${back(x) / front(x)}`);
  }
});

test("a piece's shadow keeps the place's light off the scan, not the pieces' own", limit, () => {
  // in linear light: a surface the spill draws 1 + g times as bright, in a shade s, ends s + g times as bright
  for (const s of [0.34, 0.5, 0.68, 0.9]) for (const g of [0.05, 0.2, 1.5]) {
    const shade = spillShade(s, [g, g / 2, 0]);
    assert.ok(close(shade[0] * (1 + g), s + g, 1e-12) && close(shade[1] * (1 + g / 2), s + g / 2, 1e-12));
    assert.equal(shade[2], s, "a channel no light reaches keeps the shade");
    assert.ok(shade[0] > s && shade[0] < 1);
  }
  // unshaded, or unlit: the shade itself, exactly
  assert.deepEqual(spillShade(1, [0.3, 2, 9]), [1, 1, 1]);
  assert.deepEqual(spillShade(0.42, [0, 0, 0]), [0.42, 0.42, 0.42]);
  // the gain is held to SPILL_MAX, as the spill holds it
  assert.deepEqual(spillShade(0.5, [99, 99, 99]), spillShade(0.5, [SPILL_MAX, SPILL_MAX, SPILL_MAX]));
  // so the gain a shaded surface shows over its unlit self is g / s, not g: the share of its light the piece's is
  const shown = (s: number, g: number) => spillShade(s, [g, g, g])[0] * (1 + g) / s - 1;
  assert.ok(close(shown(0.75, 0.15), 0.2, 1e-12));
});

test("a line light is a point far off, and near its middle falls only with the distance", limit, () => {
  const line = { at: [0, 0, 0] as V3, span: [1, 0, 0] as V3, radius: 50 };
  const point = { at: [0, 0, 0] as V3, radius: 50 };
  const at = (d: number): V3 => [0, d, 0];
  const down: V3 = [0, -1, 0];
  assert.ok(close(spillIrradiance(line, at(20), down), spillIrradiance(point, at(20), down), 0.01), "far off");
  // near a 2 m line: E ~ power / length * 2 / d, so halving the distance doubles it (not four times)
  const near = spillIrradiance(line, at(0.25), down) / spillIrradiance(line, at(0.5), down);
  assert.ok(near > 1.6 && near < 2.4, `${near}`);
  // the closed form matches the line's integral of softened inverse squares (per meter of its 2 m), for a surface's
  // normal and for the direction to the line's nearest point (the share that ignores the normal)
  const integral = (p: V3, m: V3) => {
    const parts = 4000;
    let sum = 0;
    for (let k = 0; k < parts; k++) {
      const v = [-1 + (k + 0.5) * 2 / parts - p[0], -p[1], -p[2]];
      sum += (m[0] * v[0] + m[1] * v[1] + m[2] * v[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2 + SPILL_SOFT ** 2) ** 1.5 / parts;
    }
    return sum;
  };
  for (const [p, n] of [[[0.3, 0.6, 0.2], [0, -1, 0]], [[1.4, 0.3, -0.2], [-0.6, -0.8, 0]], [[0, 0.15, 0], [0, -0.6, 0.8]]] as [V3, V3][]) {
    const q = nearestOnLight(line, p), d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    const toward: V3 = [(q[0] - p[0]) / d, (q[1] - p[1]) / d, (q[2] - p[2]) / d];
    const expected = Math.max(0, (1 - SPILL_WRAP) * integral(p, n) + SPILL_WRAP * integral(p, toward)) * (1 - (d / 50) ** 4) ** 2;
    assert.ok(close(spillIrradiance(line, p, n), expected, 1e-4), `${p}: ${spillIrradiance(line, p, n)} vs ${expected}`);
  }
  // past its end, a surface facing along it is lit by the end it faces
  assert.ok(spillIrradiance(line, [1.5, 0, 0], [-1, 0, 0]) > spillIrradiance(line, [1.5, 0, 0], [1, 0, 0]));
  assert.deepEqual(nearestOnLight(line, [3, 1, 0]), [1, 0, 0]);
  assert.deepEqual(nearestOnLight(line, [0.4, 1, 0]), [0.4, 0, 0]);
});

test("a light's power is its glowing area times its glow over the local white, its reach where it falls to 2 %", limit, () => {
  // a 1 m2 face as bright as a white of albedo 0.85: it adds 0.85 / pi of the place's light 1 m away
  assert.ok(close(lightPower(1, 1), 0.85 / Math.PI, 1e-12));
  assert.ok(close(lightPower(2, 1.3), 2 * 1.3 * 0.85 / Math.PI, 1e-12));
  assert.equal(lightPower(-1, 1), 0);
  assert.ok(close(lightReach(0.5), Math.sqrt(0.5 / SPILL_FLOOR), 1e-12));
  assert.equal(lightReach(0), 0.6);
  assert.equal(lightReach(100), 6);
});

test("a light's tint brightens a gray surface by its power in luminance, a deep color held to 4 on a channel", limit, () => {
  for (const color of [[1, 1, 1], [1, 0.6, 0.2], [0.4, 0.7, 1], [0.9, 0.85, 0.7]]) {
    assert.ok(close(luma(spillTint(color)), 1, 1e-9), `${color}`);
  }
  for (const deep of [[1, 0, 0], [0.2, 0.5, 1], [0, 0, 1]]) {
    const tint = spillTint(deep);
    assert.ok(close(Math.max(...tint), 4, 1e-9) && luma(tint) < 1, `${deep}: ${tint}`);
  }
  assert.equal(spillTint([1, 0, 0])[1], 0);
  assert.ok(close(spillTint([0.5, 0.5, 0.5])[0], 1, 1e-9));
});

// The kinds' lights, as their builders make them (src/kinds/*.ts helpers), placed as their pieces stand.
// three from the review app's packages; a project's own files (its scene, its surveys) as plain stand-ins
const review = new URL("../../review/package.json", import.meta.url).href;
const coreSrc = new URL("../src/", import.meta.url).href;
const stubs: Record<string, string> = {
  "stub:scene.json": JSON.stringify({ scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: { C: [0, 0], A: [1, 0], N: [0, 1] } }),
  "stub:floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "stub:floors.json": "[]",
  "stub:afdepth.json": '{"depth":[]}',
};
const stubOf: Record<string, string> = { "./scene.json": "stub:scene.json", "./generated/floor.json": "stub:floor.json",
  "./generated/floors.json": "stub:floors.json", "./generated/afdepth.json": "stub:afdepth.json" };
registerHooks({
  resolve(name, context, next) {
    if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) return next(name, { ...context, parentURL: review });
    if (context.parentURL?.startsWith(coreSrc) && stubOf[name]) return { url: stubOf[name], shortCircuit: true };
    return next(name, context);
  },
  load(url, context, next) {
    return url in stubs ? { format: "json", source: stubs[url], shortCircuit: true } : next(url, context);
  },
});
const { lightboxLight } = await import("../src/kinds/sign.ts");
const { bladeLight } = await import("../src/kinds/blade.ts");
const { neonLight } = await import("../src/kinds/neon.ts");
const { tickerLight } = await import("../src/kinds/ticker.ts");
const { CALLOUT_LIGHT } = await import("../src/kinds/label.ts");
const { LIGHT_STRIP_FLOOR, LIGHT_STRIP_GLOW } = await import("../src/kinds/paint.ts");

/**
 * The mean gain on a wall (the plane z = 0, facing +z) over its points within 0.5 m of a piece's lit part (the segment
 * from a to b), sampled every 2 cm.
 */
function nearGain(light: PieceLight, a: V3, b: V3) {
  let sum = 0, n = 0;
  for (let x = -3; x <= 3; x += 0.02) for (let y = 0.5; y <= 3.5; y += 0.02) {
    const p: V3 = [x, y, 0];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    const k = L2 > 0 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2)) : 0;
    if (Math.hypot(ap[0] - k * ab[0], ap[1] - k * ab[1], ap[2] - k * ab[2]) > 0.5) continue;
    sum += spillGain([light], p, [0, 0, 1], 0);
    n++;
  }
  return sum / n;
}

test("every lit kind brightens the scan within 0.5 m of its lit parts by at least 15 %, and not at all past its reach", limit, () => {
  // Each piece as it stands on (or out from) a wall, the plane z = 0 facing +z, its light where its builder puts it.
  const cases: { name: string; light: PieceLight; a: V3; b: V3 }[] = [];
  const box = lightboxLight({ w: 1.8, h: 0.45 }, 1); // hung 0.3 m in front of a wall
  cases.push({ name: "sign lightbox", a: [-0.86, 2, 0.3], b: [0.86, 2, 0.3],
    light: { at: [0, 2, 0.5], span: [0.86, 0, 0], color: [1, 0.95, 0.85], radius: box.radius, power: () => box.power } });
  for (const design of ["lightbox", "edgeLit"] as const) {
    const blade = bladeLight({ w: 0.7, h: 0.5 }, design, 1); // square to the wall, 0.12 m to 0.82 m out
    cases.push({ name: `blade ${design}`, a: [0, 2, 0.12], b: [0, 2, 0.82],
      light: { at: [0, 2, 0.47], span: [0, 0, 0.31], color: [1, 0.9, 0.8], radius: blade.radius, power: () => blade.power } });
  }
  const neon = neonLight(5); // "Chambers" at 0.35 m capitals: about 5 m of tube over 2.5 m, on the wall
  cases.push({ name: "neon", a: [-1.25, 2, 0.03], b: [1.25, 2, 0.03],
    light: { at: [0, 2, 0.3], span: [1.25, 0, 0], color: [1, 0.3, 0.6], radius: neon.radius, power: () => neon.power } });
  const ticker = tickerLight(4, 0.25, false); // on the wall
  cases.push({ name: "ticker", a: [-2, 2, 0.08], b: [2, 2, 0.08],
    light: { at: [0, 2, 0.25], span: [2, 0, 0], color: [1, 0.5, 0.15], radius: ticker.radius, power: () => ticker.power } });
  cases.push({ name: "callout", a: [0, 2, 0.02], b: [0, 2, 0.02], // its dot on the object
    light: { at: [0, 2, 0.12], color: [0.85, 0.48, 0.16], radius: CALLOUT_LIGHT.radius, power: () => CALLOUT_LIGHT.power } });
  for (const { name, light, a, b } of cases) {
    const near = nearGain(light, a, b);
    assert.ok(near >= 0.15, `${name}: ${(near * 100).toFixed(0)} % within 0.5 m`);
    // past its reach: nothing
    const end = Math.max(Math.abs(a[0]), Math.abs(b[0]));
    assert.equal(spillGain([light], [end + light.radius + 0.01, 2, 0], [0, 0, 1], 0), 0, `${name} past its reach`);
    // not a wash: 2 m along the wall past its end, a small share of the near value
    const far = spillGain([light], [end + 2, 2, 0], [0, 0, 1], 0);
    assert.ok(far < 0.2 * near, `${name}: ${far} 2 m past its end vs ${near}`);
  }
});

test("a light strip lights the floor round it a little, along its length, not a pool 2 m wide", limit, () => {
  // the inscription of the Chambers check: 5.38 m across at 1.6 m capitals, on a floor (y = 0) facing up
  const width = 5.38, cap = 1.6, full = lightPower(width * cap * 0.4, LIGHT_STRIP_GLOW);
  const half = width / 2 - cap / 4;
  const strip: PieceLight = { name: "strip", at: [0, 0.0049, 0], span: [half, 0, 0], color: [1, 1, 1],
    radius: lightReach(full * LIGHT_STRIP_FLOOR), power: () => full * LIGHT_STRIP_FLOOR };
  const floor = (x: number, z: number) => spillGain([strip], [x, 0, z], [0, 1, 0], 0);
  // a faint pool along it: 5 to 20 % within 0.3 m of its middle, a few percent 1 m off, under 2 % at 2 m
  for (const x of [-1.5, 0, 1.5]) {
    assert.ok(floor(x, 0.3) > 0.05 && floor(x, 0.3) < 0.2, `${x}: ${floor(x, 0.3)} at 0.3 m`);
    assert.ok(floor(x, 1) < 0.06, `${x}: ${floor(x, 1)} at 1 m`);
    assert.ok(floor(x, 2) < 0.02, `${x}: ${floor(x, 2)} at 2 m`);
  }
  assert.equal(floor(0, strip.radius + 0.01), 0);
  // where the old light, all its power at a point 9 cm over the floor, lit the floor 1-2 m off by 40 % and more
  const point: PieceLight = { ...strip, at: [0, 0.09, 0], span: undefined, radius: lightReach(full), power: () => full };
  assert.ok(spillGain([point], [0, 0, 1.5], [0, 1, 0], 0) > 0.4);
  assert.ok(floor(0, 1.5) < 0.1 * spillGain([point], [0, 0, 1.5], [0, 1, 0], 0));
});

test("a merged light runs from the one to the other, so each keeps a light as near as its own", limit, () => {
  const a: PieceLight = { name: "a", at: [0, 0, 0], span: [0.5, 0, 0], color: [1, 1, 1], radius: 2, power: () => 1 };
  const b: PieceLight = { name: "b", at: [3, 0, 0], color: [1, 1, 1], radius: 3, power: () => 2 };
  const [merged] = budgetLights([a, b], 1).lights;
  assert.deepEqual(merged.at, [1.25, 0, 0]);
  assert.deepEqual(merged.span, [1.75, 0, 0]);
  assert.equal(merged.radius, 3);
  assert.equal(merged.power(0), 3);
  assert.match(lightLine(merged), /^gfx-light-spill "a\+b" at \[1\.250, 0\.000, 0\.000\] span \[1\.750, 0\.000, 0\.000\] radius 3\.00 m$/);
});

test("two lights farther apart than their reach do not light the space between them when they merge", limit, () => {
  // two callouts 6 m apart along a wall (z = 0, facing +z), their lights 0.1 m off it
  const a: PieceLight = { name: "a", at: [0, 1.5, 0.1], color: [1, 0.5, 0.2], radius: CALLOUT_LIGHT.radius, power: () => CALLOUT_LIGHT.power };
  const b: PieceLight = { name: "b", at: [6, 1.5, 0.1], color: [0.2, 0.5, 1], radius: CALLOUT_LIGHT.radius * 1.1, power: () => CALLOUT_LIGHT.power * 1.2 };
  assert.ok(close(lightGap(a, b), 6, 1e-9));
  const { lights: [merged], merged: names } = budgetLights([a, b], 1);
  assert.deepEqual(names, [["a", "b"]]);
  const wall = (x: number) => spillGain([merged], [x, 1.5, 0], [0, 0, 1], 0);
  assert.equal(wall(3), 0, "the middle of the gap stays dark");
  // the one that reaches further keeps exactly its own light; the other throws none
  for (const x of [5.6, 6, 6.4]) assert.equal(wall(x), spillGain([b], [x, 1.5, 0], [0, 0, 1], 0));
  assert.equal(wall(0), 0);
  assert.deepEqual([merged.at, merged.radius, merged.power(0), merged.colorAt!(0)], [b.at, b.radius, b.power(0), b.color]);
  // lines: the gap is between their nearest ends
  assert.ok(close(lightGap({ at: [0, 0, 0], span: [1, 0, 0] }, { at: [4, 1, 0], span: [0.5, 0, 0] }), Math.hypot(2.5, 1), 1e-9));
  assert.ok(lightGap({ at: [0, 0, 0], span: [2, 0, 0] }, { at: [0, 0, 1], span: [0, 0, 2] }) < 1e-9, "crossing");
  // within reach of each other they still share a line from end to end
  const near = budgetLights([a, { ...b, at: [1.2, 1.5, 0.1] }], 1).lights[0];
  assert.deepEqual(near.span, [0.6, 0, 0]);
  assert.ok(close(near.power(0), a.power(0) + b.power(0), 1e-12));
});

// ------------------------------------------------------------------------------------------------ the shader's twin
// The spill's shader (src/fxlib.ts) built from fixed inputs and evaluated here, node by node, against its CPU twin.
const THREE = await import("three/webgpu");
const { TSL } = await import("@sparkjsdev/radix");
const { spillColorNode, spillIrradianceNode, spillShadeNode, withSpill } = await import("../src/fxlib.ts");
const { setPieceLights } = await import("../src/fitShade.ts");

type Node = { value?: number | { toArray(): number[] }; node?: Node; nodes?: Node[]; op?: string; method?: string;
  aNode?: Node; bNode?: Node; cNode?: Node; components?: string; condNode?: Node; ifNode?: Node; elseNode?: Node };
/** Channel i of a TSL expression of the arithmetic the spill uses (a scalar reads the same on every channel). */
function evaluate(e: Node, i: number): number {
  const read = (n: Node, j = i) => evaluate(n, j);
  if (e.value !== undefined) return typeof e.value === "number" ? e.value : e.value.toArray()[i];
  if (e.condNode) return read(e.condNode, 0) ? read(e.ifNode!) : read(e.elseNode!);
  if (e.components) {
    const c = e.components.length === 1 ? e.components : e.components[i];
    return read(e.node!, Math.max("xyzw".indexOf(c), "rgba".indexOf(c)));
  }
  if (e.nodes) return read(e.nodes[Math.min(i, e.nodes.length - 1)], 0);
  if (!e.op && !e.method && e.node) return read(e.node); // a variable, or a scalar made a vector
  const a = () => read(e.aNode!), b = () => read(e.bNode!), c = () => read(e.cNode!);
  const sum3 = (f: (k: number) => number) => f(0) + f(1) + f(2);
  switch (e.op ?? e.method) {
    case "+": return a() + b();
    case "-": return a() - b();
    case "*": return a() * b();
    case "/": return a() / b();
    case ">=": return a() >= b() ? 1 : 0;
    case "<": return a() < b() ? 1 : 0;
    case ">": return a() > b() ? 1 : 0;
    case "min": return Math.min(a(), b());
    case "max": return Math.max(a(), b());
    case "clamp": return Math.min(Math.max(a(), b()), c());
    case "sqrt": return Math.sqrt(a());
    case "pow": return a() ** b();
    case "mix": return a() + (b() - a()) * c();
    case "step": return b() >= a() ? 1 : 0;
    case "dot": return sum3(k => read(e.aNode!, k) * read(e.bNode!, k));
    case "length": return Math.sqrt(sum3(k => read(e.aNode!, k) ** 2));
    default: throw new Error(`unexpected node ${e.op ?? e.method}`);
  }
}

test("the shader's light is its CPU twin's at points and lines, near, far, facing and turned away", limit, () => {
  const { vec3 } = TSL;
  const lights: { at: V3; span?: V3; radius: number }[] = [
    { at: [0.2, 1.5, -0.3], radius: 1.7 },
    { at: [0, 2, 0.3], span: [1.25, 0, 0], radius: 3.2 },
    { at: [-9.4, 5.3, -8.2], span: [-0.075, 0, 0.656], radius: 3.06 },
    { at: [1, 1, 1], span: [0.0005, 0, 0], radius: 2 }, // too short for a line: a point
  ];
  const points: V3[] = [[0.4, 1.1, 0.2], [0, 2, 0], [1.6, 2.3, -0.1], [-9.9, 5.0, -8.9], [-8.6, 4.2, -7.9], [2.5, 0, 3], [0.9, 1.2, 0.6]];
  const normals: V3[] = [[0, 0, 1], [0, 1, 0], [-0.6, 0.48, 0.64], [0.8, 0, -0.6], [0, -1, 0]];
  let lit = 0;
  for (const light of lights) {
    const slot = { sphere: TSL.uniform(new THREE.Vector4(...light.at, light.radius)), span: TSL.uniform(new THREE.Vector3(...(light.span ?? [0, 0, 0]))) };
    for (const p of points) for (const n of normals) {
      const node = spillIrradianceNode(slot, vec3(...p), vec3(...n)) as Node;
      const gpu = evaluate(node, 0), cpu = spillIrradiance(light, p, n);
      assert.ok(Math.abs(gpu - cpu) <= 1e-9 * Math.max(1, cpu), `${JSON.stringify(light)} at ${p} facing ${n}: shader ${gpu}, twin ${cpu}`);
      if (cpu > 0) lit++;
    }
  }
  assert.ok(lit > 40, `${lit} lit cases`);
});

test("the shader lights a stored color as its CPU twin does, and leaves it as stored where no light reaches", limit, () => {
  const { vec3 } = TSL;
  for (const stored of [[0.5, 0.2, 0.9], [0.02, 0.04045, 0.0031], [1, 1.2, -0.05], [0, 0.6, 0.3]] as V3[]) {
    for (const gain of [[0.25, 0.25, 0.25], [1.2, 0.4, 0.05], [9, 0.5, 2]] as V3[]) {
      const node = spillColorNode(vec3(...stored), vec3(...gain)) as Node;
      const cpu = spillColor(stored, gain);
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(evaluate(node, i) - cpu[i]) < 1e-9, `${stored} by ${gain}, channel ${i}: ${evaluate(node, i)} vs ${cpu[i]}`);
      }
    }
  }
  // linear light: a mid-gray lit by 0.25 is 1.25 times as bright in linear light, held at 1 + SPILL_MAX
  const decode = (c: number) => ((c + 0.055) / 1.055) ** 2.4;
  assert.ok(close(decode(spillColor([0.5, 0.5, 0.5], [0.25, 0.25, 0.25])[0]), 1.25 * decode(0.5), 1e-12));
  assert.ok(close(decode(spillColor([0.5, 0.5, 0.5], [99, 99, 99])[0]), (1 + SPILL_MAX) * decode(0.5), 1e-12));
  assert.deepEqual(spillColor([0.31, -0.2, 0.7], [0, 0, 0]), [0.31, -0.2, 0.7]);
});

test("the composite's shade spares the pieces' light as its CPU twin does", limit, () => {
  const { vec3, float } = TSL;
  for (const shade of [1, 0.9, 0.68, 0.34]) for (const gain of [[0, 0, 0], [0.15, 0.4, 0.02], [9, 0.5, 2]] as V3[]) {
    const node = spillShadeNode(vec3(float(shade)), vec3(...gain)) as Node;
    const cpu = spillShade(shade, gain);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(evaluate(node, i) - cpu[i]) < 1e-12, `${shade} by ${gain}, channel ${i}: ${evaluate(node, i)} vs ${cpu[i]}`);
    }
  }
});

test("a film without lit pieces draws its captures untouched ([gfx-idle])", limit, () => {
  const source = { generator: {}, count: 1 } as unknown as Parameters<typeof withSpill>[0];
  const e = {} as Parameters<typeof setPieceLights>[0];
  setPieceLights(e, [], 0);
  assert.equal(e.pieceLights, undefined);
  for (const lights of [e.pieceLights, false, undefined] as const) assert.equal(withSpill(source, "capture", lights), source);
  setPieceLights(e, [{ name: "n", at: [0, 0, 0], color: [1, 1, 1], radius: 1, power: () => 0 }], 0);
  assert.ok(e.pieceLights);
  assert.equal(withSpill(source, "effect", e.pieceLights), source, "only the scan's captures take the light");
  assert.notEqual(withSpill(source, "capture", e.pieceLights), source);
  assert.equal(withSpill(source, "capture", e.pieceLights), withSpill(source, "capture", e.pieceLights), "wrapped once");
});

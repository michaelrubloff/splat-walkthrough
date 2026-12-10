// The light pieces throw on the scan ([spill], src/lightBudget.ts): plain numbers, no GPU.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import {
  SPILL_FLOOR, SPILL_SOFT, budgetLights, lightLine, lightPower, lightReach, nearestOnLight, spillGain, spillIrradiance,
  spillTint, type PieceLight,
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
  // a surface turned away gets nothing, one edge-on only the part that ignores its normal
  assert.equal(spillIrradiance(light, [1, 0, 0], [1, 0, 0]), 0);
  const edgeOn = spillIrradiance(light, [1, 0, 0], [0, 1, 0]);
  assert.ok(edgeOn > 0.2 * facing(1) && edgeOn < 0.4 * facing(1));
  // it fades smoothly to nothing at the radius
  assert.ok(facing(5.9) < 0.05 * facing(5.9 * 0.5));
  assert.equal(facing(6), 0);
  assert.equal(facing(7), 0);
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
  // the closed form matches a sum of points along the line
  const parts = 400;
  let sum = 0;
  for (let k = 0; k < parts; k++) {
    const x = -1 + (k + 0.5) * 2 / parts;
    sum += spillIrradiance({ at: [x, 0, 0], radius: 50 }, [0.3, 0.6, 0.2], [0, -1, 0]) / parts;
  }
  // (the sum's wrap uses each point's own direction; compare the part that follows the normal: both near 0.7 of it)
  assert.ok(close(spillIrradiance(line, [0.3, 0.6, 0.2], [0, -1, 0]), sum, 0.08), `${spillIrradiance(line, [0.3, 0.6, 0.2], [0, -1, 0])} vs ${sum}`);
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

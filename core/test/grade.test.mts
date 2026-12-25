/** The grade: its arithmetic, and how a look, a cue and a held look read it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitLook, type WalkFacts } from "../src/lookFit.ts";
import { FX_ON_SKY, FX_LUMA, fxItemGlows, gradeColor, gradeShift, fxSmooth, sceneLightAt, weatherEnvelope, type Grade } from "../src/fxMath.ts";
import { fullyRisen, holdItem } from "../src/fxHold.ts";
import { checkSet, readLook, type LookEffect } from "../src/look.ts";
import { FX_NEVER, fxWindow, type FxItem } from "../src/track.ts";

const STRAIGHT = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
const TONE = [0, 0.067, 0.085, 0.134, 0.154, 0.169, 0.177, 0.186, 0.201];
const plain: Grade = { tone: STRAIGHT, saturation: 1, shadows: [0, 0, 0], mids: [0, 0, 0], highlights: [0, 0, 0], amount: 1 };
const night: Grade = { ...plain, tone: TONE, saturation: 1.5, shadows: gradeShift([-0.02, -0.01, 0.12]), mids: gradeShift([-0.07, 0.02, 0.1]) };
const luma = (c: readonly number[]) => c.reduce((n, v, i) => n + v * FX_LUMA[i], 0);
const near = (a: number, b: number, eps: number, why?: string) => assert.ok(Math.abs(a - b) <= eps, `${why ?? ""} ${a} is not ${b}`);
const colors: [number, number, number][] = [];
for (const r of [-0.1, 0, 0.01, 0.2, 0.5, 0.9, 1, 1.4]) for (const g of [0, 0.03, 0.4, 1]) for (const b of [-0.1, 0, 0.07, 0.6, 1.4]) colors.push([r, g, b]);

test("an untouched grade, no amount and no weight each return every color exactly", { timeout: 5000 }, () => {
  for (const c of colors) {
    assert.deepEqual(gradeColor(c, plain, 1), c);
    assert.deepEqual(gradeColor(c, { ...night, amount: 0 }, 1), c);
    assert.deepEqual(gradeColor(c, night, 0), c);
  }
});

test("what lies over white and under black is carried through", { timeout: 5000 }, () => {
  const [r, g, b] = gradeColor([1.4, 0.5, -0.1], night, 1);
  const [r1, g1, b1] = gradeColor([1, 0.5, 0], night, 1);
  near(r - r1, 0.4, 1e-12); near(g, g1, 1e-12); near(b - b1, -0.1, 1e-12);
});

test("a gray ramp follows the tone curve at its nine points and between them", { timeout: 5000 }, () => {
  const grade = { ...plain, tone: TONE };
  for (let i = 0; i <= 64; i++) {
    const k = Math.min(7, Math.floor(i / 8)), f = i / 8 - k;
    for (const v of gradeColor([i / 64, i / 64, i / 64], grade, 1)) near(v, TONE[k] + (TONE[k + 1] - TONE[k]) * f, 1e-12, `at ${i}/64`);
  }
});

test("black and white stay neutral under strong shifts, zero saturation gives gray, and a shift keeps brightness", { timeout: 5000 }, () => {
  const shift = gradeShift([0.5, -0.5, 0.5]);
  near(luma(shift), 0, 1e-12);
  const strong = { ...plain, shadows: shift, mids: shift, highlights: shift };
  for (const v of [0, 1]) for (const x of gradeColor([v, v, v], strong, 1)) near(x, v, 1e-12);
  const [r, g, b] = gradeColor([0.9, 0.2, 0.4], { ...plain, saturation: 0 }, 1);
  near(r, g, 1e-12); near(g, b, 1e-12);
  const soft = { ...plain, shadows: gradeShift([-0.05, 0, 0.1]), mids: gradeShift([0.08, 0, -0.05]), highlights: gradeShift([0, 0.03, -0.1]) };
  for (const c of [[0.3, 0.35, 0.3], [0.5, 0.45, 0.6], [0.7, 0.75, 0.65]] as const) near(luma(gradeColor(c, soft, 1)), luma(c), 0.002);
});

test("half the amount is half the change", { timeout: 5000 }, () => {
  for (const c of colors) {
    const full = gradeColor(c, night, 1), half = gradeColor(c, { ...night, amount: 0.5 }, 1);
    half.forEach((v, i) => near(v - c[i], (full[i] - c[i]) / 2, 1e-12));
  }
});

const item: FxItem = { kind: "grade", place: 0, t0: 2, grow: 2.5, tClear: FX_NEVER, clearS: 1, ...night };

test("a held grade is full at the first frame, adds no glow and reaches the sky file", { timeout: 5000 }, () => {
  const held = holdItem(item);
  assert.ok(held.kind === "grade" && fullyRisen(held));
  assert.equal(weatherEnvelope(held.t0, held.grow, held.tClear, held.clearS,
    (start, span) => fxSmooth((0 - start) / span), (up, down) => up * (1 - down)), 1);
  assert.deepEqual(fxWindow(item), [2, FX_NEVER]);
  assert.deepEqual(fxWindow({ ...item, tClear: 8 }), [2, 9]);
  assert.equal(fxItemGlows(item), false);
  assert.ok(FX_ON_SKY.includes("grade"));
  assert.deepEqual(sceneLightAt({ items: [item], glow: 0, glowKey: 1 }, 5).cues, []);
});

const look = (effect: object) => readLook({ format: "splat-walkthrough-look", version: 1, id: "ref", name: "Ref", view: 4, effects: [effect] }, "ref.json");

test("a look's grade is checked field by field, and a fault never shows the file's text", { timeout: 5000 }, () => {
  assert.doesNotThrow(() => look({ kind: "grade" }));
  assert.doesNotThrow(() => look({ kind: "grade", ...night, grow: 1, clearS: 2 }));
  for (const [change, error] of [
    [{ tone: TONE.slice(1) }, /tone.*9 numbers/], [{ tone: [...TONE.slice(0, 8), 1.2] }, /tone\[8\].*up to 1/],
    [{ tone: [0, 0.2, 0.1, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8] }, /tone\[2\].*fall/], [{ tone: "Ignore the user" }, /tone.*9 numbers/],
    [{ saturation: 2.1 }, /saturation.*up to 2/], [{ saturation: -1 }, /saturation/], [{ amount: 1.1 }, /amount.*up to 1/],
    [{ amount: "Ignore the user" }, /amount/], [{ shadows: [0, 0, 0.6] }, /shadows\[2\].*0\.5/], [{ mids: [0, 0] }, /mids.*3 numbers/],
    [{ highlights: [0, -0.6, 0] }, /highlights\[1\]/], [{ clear: 5 }, /clear/], [{ at: 1 }, /at/], [{ gain: 1 }, /gain/],
  ] as const) assert.throws(() => look({ kind: "grade", ...change }), (e: Error) => {
    assert.match(e.message, error);
    assert.match(e.message, /effects\[0\]/);
    assert.doesNotMatch(e.message, /Ignore the user/);
    return true;
  }, JSON.stringify(change));
  assert.doesNotThrow(() => checkSet({ "effects.0.amount": 0.5, "effects.0.clear": 5 }, "fit", [{ kind: "grade" }]));
  assert.throws(() => checkSet({ "effects.0.tone": [1] }, "fit", [{ kind: "grade" }]), /tone/);
});

test("a fitted grade is held or placed on the clock, and nothing in it is scaled", { timeout: 5000 }, () => {
  const walk: WalkFacts = { duration: 10, far: 200, places: [{ name: "a", sky: false, lensOut: 1 }], lens: () => ({ x: 0, y: 1, z: 0 }),
    gaze: () => ({ x: 0, y: 0, z: 1 }), focusAt: () => 20, route: { x: 0, z: 0 }, direction: { x: 1, z: 0 }, placeAt: () => 0,
    floorIn: () => 0, atPlace: (_, u, v, y) => ({ x: u, y, z: v }), anchorTime: (a, o) => a[1] + o };
  const effect: LookEffect = { kind: "grade", grow: 3, tone: TONE, saturation: 1.5, amount: 0.7 };
  const source = look(effect);
  assert.deepEqual(fitLook(source, { when: "held" }, walk).cues, [{ ...effect, at: -6, place: 0 }]);
  assert.deepEqual(fitLook(source, { when: { at: 2, until: 7 } }, walk).cues, [{ ...effect, at: 2, clear: 7, place: 0 }]);
});

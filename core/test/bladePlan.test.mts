import assert from "node:assert/strict";
import { test } from "node:test";
import type { BladeItem } from "../src/gfxPlan.ts";
import {
  BLADE_CLEAR, BLADE_H, BLADE_MAX_W, BLADE_OUT, BLADE_SETTLE, BLADE_W, bladeAngle, bladeCheck, bladeDefaults, bladeLean, bladeLettering,
  bladeLit, bladePanel, bladeSize, bladeSway, edgeEtchLevels,
} from "../src/kinds/bladePlan.ts";
import { signCapHeight } from "../src/kinds/signSize.ts";

const timeout = { timeout: 10_000 };
const base: BladeItem = { kind: "blade", name: "chemist", t0: 1, at: { u: 0, v: 0, y: 2.4 }, normal: { u: 0, v: 1 }, text: "Chemist" };
const bad = (change: Record<string, unknown>) => ({ ...base, ...change }) as BladeItem;

test("a letter over adjacent dead LEDs keeps at least 40 percent of its all-live etching", timeout, () => {
  // bands() blends these levels with positive Gaussian weights, including at the ends of the glass.
  assert.deepEqual(edgeEtchLevels([true, true, false, true]), [0.4, 0.4, 1, 0.4]);
  assert.deepEqual(edgeEtchLevels([false, false]), [1, 1]);
});

test("the swing is 0 at t0, 90 +- 0.5 degrees from t0 + 1.5 and never above 100", timeout, () => {
  assert.equal(bladeAngle(0), 0);
  assert.equal(bladeAngle(-1), 0);
  let peak = 0;
  for (let s = 0; s <= 12; s += 0.001) {
    const a = bladeAngle(s);
    assert.ok(a >= 0 && a <= 100, `${s}: ${a}`);
    peak = Math.max(peak, a);
    if (s >= BLADE_SETTLE) assert.ok(Math.abs(a - 90) <= 0.5, `${s}: ${a}`);
  }
  assert.equal(BLADE_SETTLE, 1.5);
  assert.ok(peak > 90.5 && peak < 98, `it overshoots a little: ${peak}`);
  assert.equal(bladeAngle(2.2), bladeAngle(2.2));
});

test("the swing out reaches 90 degrees at about 0.7 s and is farthest at 0.9 s", timeout, () => {
  const first = Array.from({ length: 2000 }, (_, k) => k / 1000).find(s => bladeAngle(s) >= 90)!;
  assert.ok(first > 0.5 && first < 0.9, `${first}`);
  let top = 0, at = 0;
  for (let s = 0; s < 2; s += 0.001) if (bladeAngle(s) > top) { top = bladeAngle(s); at = s; }
  assert.ok(Math.abs(at - 0.9) < 0.01, `${at}`);
  assert.ok(bladeAngle(0.3) < bladeAngle(0.6) && bladeAngle(0.6) < bladeAngle(0.85), "rising to the far point");
});

test("a lit sign strikes on after the swing, with a seeded stutter, and stays lit from 1.5 s", timeout, () => {
  for (const seed of [1, 7, 40021, 913345]) {
    for (const s of [-1, 0, 0.5, 0.89]) assert.equal(bladeLit(seed, s), 0, `${seed} at ${s}`);
    for (const s of [1.5, 2, 9]) assert.equal(bladeLit(seed, s), 1, `${seed} at ${s}`);
    const seen = new Set<number>();
    for (let s = 0.9; s < 1.5; s += 0.005) seen.add(bladeLit(seed, s));
    assert.ok(seen.size >= 3, `${seed}: ${[...seen].join()}`);
    assert.equal(bladeLit(seed, 1.2), bladeLit(seed, 1.2));
  }
});

test("the wrought-iron sway is closed form, seeded, held to its amplitude, and larger when neglected", timeout, () => {
  const trace = (swing: number, seed: number, wild: boolean) => Array.from({ length: 1200 }, (_, k) => bladeSway(swing, seed, k * 0.01, wild));
  const peak = (values: number[]) => Math.max(...values.map(Math.abs));
  for (const seed of [3, 40021, 913345, 305419896]) {
    const calm = trace(3, seed, false), wild = trace(3, seed, true);
    assert.ok(peak(calm) <= 3 + 1e-9 && peak(calm) > 1, `${seed}: calm ${peak(calm)}`);
    assert.ok(peak(wild) > peak(calm) * 1.4 && peak(wild) <= 6 + 1e-9, `${seed}: wild ${peak(wild)} vs calm ${peak(calm)}`);
    assert.deepEqual(trace(3, seed, false), calm, "repeatable");
    for (let s = 0; s < 1.2; s += 0.05) assert.ok(bladeSway(3, seed, s, false) === 0, "still while it swings out");
  }
  assert.notDeepEqual(trace(3, 1, false), trace(3, 2, false), "each seed sways its own way");
  assert.equal(peak(trace(0, 1, true)), 0);
  assert.ok(peak(trace(6, 5, false)) > 1.9 * peak(trace(3, 5, false)) * 0.95, "the swing setting scales it");
  assert.equal(bladeDefaults(base).swing, 3);
});

test("a neglected blade hangs 1 to 2 degrees off true, seeded; others hang true", timeout, () => {
  const seen = new Set<number>();
  for (const seed of [11, 40021, 913345, 2845611, 71231111, 305419896]) {
    assert.equal(bladeLean(seed, false), 0);
    const lean = Math.abs(bladeLean(seed, true));
    assert.ok(lean >= 1 - 1e-9 && lean <= 2 + 1e-9, `${seed}: ${lean}`);
    assert.equal(bladeLean(seed, true), bladeLean(seed, true));
    seen.add(+lean.toFixed(4));
  }
  assert.ok(seen.size >= 5);
});

test("defaults: out 0.9 m, w 0.7 m, h 0.5 m, and the sign's near edge stands clear of the wall", timeout, () => {
  assert.deepEqual(bladeDefaults(base), { out: 0.9, w: 0.7, h: 0.5, swing: 3 });
  for (const design of ["enamelShop", "lightbox", "wroughtIron", "edgeLit"] as const) {
    const panel = bladePanel(base, design);
    assert.ok(Math.abs(panel.zFar - 0.9) < 1e-12 && Math.abs(panel.zNear - 0.2) < 1e-12);
    assert.ok(panel.zNear >= BLADE_CLEAR && panel.zNear >= 0.08);
    assert.ok(panel.top <= 0.25 + 1e-12 && panel.h > 0.3);
  }
});

test("a blade that cannot be drawn is refused with its name", timeout, () => {
  bladeCheck(base);
  bladeCheck(bad({ sub: "Since 1904", out: 1.5, w: 1.2, h: 0.8, swing: 0 }));
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ text: "" }, /graphic "chemist" \(blade\): needs text/],
    [{ text: "  " }, /graphic "chemist" \(blade\): needs text/],
    [{ w: 0.1 }, /graphic "chemist" \(blade\): w must be between 0\.3 and 2\.4, not 0\.1/],
    [{ h: 3 }, /graphic "chemist" \(blade\): h must be between 0\.2 and 1\.6, not 3/],
    [{ swing: 40 }, /graphic "chemist" \(blade\): swing must be between 0 and 15, not 40/],
    [{ swing: NaN }, /graphic "chemist" \(blade\): swing must be between 0 and 15/],
    [{ out: 0.75 }, /graphic "chemist" \(blade\): out 0\.75 must be at least w \+ 0\.12 \(0\.82\)/],
    [{ normal: { u: 0, v: 0 } }, /graphic "chemist" \(blade\): normal must be a direction out of the wall/],
    [{ at: { u: 0, v: NaN, y: 1 } }, /graphic "chemist" \(blade\): at must be a point on the wall/],
  ];
  for (const [change, message] of cases) assert.throws(() => bladeCheck(bad(change)), message);
});

test("a note sizes the blade so its capitals read: at least the defaults, growing with the words and the distance", timeout, () => {
  const near = bladeSize("Bar", undefined, signCapHeight(2, 70));
  assert.deepEqual([near.w, near.h, near.out], [BLADE_W, BLADE_H, BLADE_OUT], "short words up close keep the defaults");
  assert.equal(near.fits, true);
  for (const design of ["enamelShop", "lightbox", "wroughtIron", "edgeLit"] as const) {
    assert.equal(bladeSize("Bar", undefined, signCapHeight(2, 70), design).h, BLADE_H, design);
  }
  const far = bladeSize("Bar", undefined, signCapHeight(20, 70));
  assert.ok(far.h > BLADE_H && far.w >= near.w && far.out >= far.w + BLADE_CLEAR, JSON.stringify(far));
  const long = bladeSize("Chemist", undefined, signCapHeight(2, 70));
  assert.ok(long.w > BLADE_W && long.out > BLADE_OUT);
  // the lettering the builder will fit is as tall as was asked for whenever the blade could be grown to carry it
  for (const [text, sub, distance] of [["Chemist", undefined, 2], ["Chemist", "Since 1904", 8], ["Bar", undefined, 25], ["Bar", "Ales and stout", 8]] as const) {
    const cap = signCapHeight(distance, 70), size = bladeSize(text, sub, cap);
    const lettering = bladeLettering({ ...base, text, sub, ...(size.w > BLADE_W && { w: size.w }), ...(size.h > BLADE_H && { h: size.h }), out: size.out }, "enamelShop");
    assert.ok(size.fits, `${text}/${sub} at ${distance} m`);
    assert.ok(lettering.cap >= cap - 0.004, `${text}/${sub} at ${distance} m: ${lettering.cap} for ${cap}`);
    assert.ok(size.out - size.w >= BLADE_CLEAR);
  }
});

test("words too long for the widest blade are flagged and keep the widest blade", timeout, () => {
  const size = bladeSize("The Old Apothecary Dispensing Chemist", undefined, 0.3);
  assert.equal(size.fits, false);
  assert.equal(size.w, BLADE_MAX_W);
  const lettering = bladeLettering({ ...base, text: "The Old Apothecary Dispensing Chemist", w: size.w, h: size.h, out: size.out }, "enamelShop");
  assert.equal(lettering.limited, true);
  assert.ok(lettering.cap < 0.3);
});

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { FX_HOLD, holdItem } from "../src/fxHold.ts";
import { FX_SAVE, fxNightStarFade, fxSkyAt, fxSnowFlakeWindow, sceneLightAt } from "../src/fxMath.ts";
import { FIELD_CLASS } from "../src/lookFields.ts";
import { PATTERN_DEFAULTS } from "../src/morphlab/defaults.ts";
import { FX_NEVER, PHONE, type FxItem } from "../src/track.ts";

test("every kind has hold, field and save rules", { timeout: 1000 }, () => {
  // a formation belongs to a graphic: no look has fields for one
  for (const [table, others] of [[FX_HOLD, 11], [FIELD_CLASS, 10], [FX_SAVE, 11]] as const) {
    const { morph, ...rest } = table;
    assert.ok(morph);
    // @ts-expect-error Omitting a kind must not compile.
    const incomplete: Record<FxItem["kind"], unknown> = rest;
    assert.equal(Object.keys(incomplete).length, others);
  }
  assert.equal(FIELD_CLASS.night["pick.reach"], "sized");
  assert.equal(FX_SAVE.snow.save, "partly");
});

test("held built snow stays at full depth", () => {
  const held = holdItem({ kind: "builtSnow", place: 0, t0: 2, grow: 3, tMelt: 8, melt: 1 });
  assert.ok(held.kind === "builtSnow");
  assert.deepEqual([held.t0, held.tMelt], [-6, FX_NEVER]);
  assert.equal(FX_SAVE.builtSnow.save, "no");
});

test("held weather, stars, sky, flakes and pattern are fully up at both frame clocks", { timeout: 10000 }, async t => {
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three|@sparkjsdev)/.test(name)
      ? { ...context, parentURL: new URL("../../review/package.json", import.meta.url).href } : context);
  } });
  t.after(() => hook.deregister());
  const { createPatternUniforms, setPatternUniforms } = await import("../src/morphlab/uniforms.ts");
  const base = { place: 0, t0: 2 };
  const dark = [0, 0, 0], light = [1, 1, 1];
  const items: FxItem[] = [
    { ...base, kind: "night", fall: 3, rise: 1, tDawn: 5, stars: { count: 42, radius: 80 }, pick: null,
      sky: { day: [light, light], night: [dark, dark] } },
    { ...base, kind: "snow", grow: 2, tMelt: 6, melt: 2, fog: 0, flakes: 20, box: [2, 2, 2], ground: 0 },
    { ...base, kind: "pattern", ramp: 4, tBack: 7, mode: 22, center: dark, settings: PATTERN_DEFAULTS },
  ];
  const before = structuredClone(items);
  const [night, snow, pattern] = items.map(holdItem);
  assert.deepEqual(items, before);
  assert.ok(night.kind === "night" && snow.kind === "snow" && pattern.kind === "pattern");
  assert.deepEqual([night.t0, snow.t0, pattern.t0], [-6, -4, -8]);
  assert.deepEqual([night.tDawn, snow.tMelt, pattern.tBack], Array(3).fill(FX_NEVER));
  const uniforms = createPatternUniforms();
  const fx = { items: [night, snow, pattern], glow: 0, glowKey: 1 };
  for (const clock of [PHONE.readout / 2, 367 / 30 + PHONE.readout / 2]) {
    assert.deepEqual(sceneLightAt(fx, clock).cues.map(c => c.weight), [1, 1]);
    assert.equal(fxNightStarFade(clock, night.t0, night.fall, night.tDawn, night.rise), 1);
    assert.deepEqual(fxSkyAt(fx, clock), { top: dark, low: dark });
    assert.equal(fxSnowFlakeWindow(clock, snow.t0, snow.grow, snow.tMelt, snow.melt), 1);
    setPatternUniforms(uniforms, pattern, clock);
    assert.equal(uniforms.progress.value, 1);
  }
});

test("passing kinds and morph refuse a hold by name", { timeout: 1000 }, () => {
  for (const kind of ["dissolve", "scan", "ripple", "unroll", "morph", "formation"]) {
    assert.throws(() => holdItem({ kind } as FxItem), new RegExp(kind));
  }
});

test("held fog has full weight at zero and cannot be saved", { timeout: 5000 }, async () => {
  const { weatherAt } = await import("../src/weatherMath.ts");
  const item = holdItem({ kind: "fog", t0: 1, place: 0, grow: 4, tClear: 5, clearS: 2, amount: 1, low: 0.5,
    reach: 60, top: 1.8, halo: 0.3, drift: 0, ground: 0, u: [1, 0] });
  assert.equal(weatherAt({ items: [item], glow: 0, glowKey: 2 }, 0)?.weight, 1);
  assert.equal(FX_SAVE.fog.save, "no");
  assert.equal(FIELD_CLASS.fog.reach, "sized");
});

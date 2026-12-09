import { test } from "node:test";
import assert from "node:assert/strict";
import type { FxItem } from "../../core/src/track.ts";
import { applyItemValues, filmChangeNeedsReload, fxIndexOfSegment, setItemValue } from "../src/page/liveValues.ts";

const pattern = () =>
  ({ kind: "pattern", place: 0, t0: 1, tBack: 1e9, ramp: 4, mode: 3, center: [0, 0, 0],
    settings: { radiusMeters: 12, frequency: 4, axis: "y" } }) as unknown as FxItem;
const morph = () =>
  ({ kind: "morph", place: 0, to: 1, via: 0, t0: 1, dur: 2, mask: 1, style: 0, center: [0, 0, 0], radius: 10, softness: 0.5 }) as unknown as FxItem;

test("setItemValue changes the item in place, only for live keys", () => {
  const p = pattern();
  const settings = (p as { settings: object }).settings;
  assert.equal(setItemValue(p, "radiusMeters", 30), true);
  assert.equal((p as { settings: { radiusMeters: number } }).settings.radiusMeters, 30);
  assert.equal((p as { settings: object }).settings, settings, "the same settings object the engine reads");
  assert.equal(setItemValue(p, "ramp", 9), false);
  assert.equal(setItemValue(p, "nope", 1), false);
  const m = morph();
  assert.equal(setItemValue(m, "softness", 2), true);
  assert.equal((m as { softness: number }).softness, 2);
  assert.equal(setItemValue(m, "dur", 5), false, "dur moves the portal timing; it needs a reload");
  assert.equal(setItemValue(undefined, "radius", 1), false);
  assert.equal(setItemValue(m, "radius", Number.NaN), false);
});

test("applyItemValues copies the live values and nothing else", () => {
  const target = [pattern(), morph()];
  const next = [
    { ...pattern(), t0: 99, settings: { radiusMeters: 40, frequency: 5, axis: "x" } },
    { ...morph(), radius: 77, softness: 1.5, style: 2, dur: 99 },
  ] as unknown as FxItem[];
  const first = target[0];
  applyItemValues(target, next);
  assert.equal(target[0], first);
  assert.deepEqual((target[0] as { settings: object }).settings, { radiusMeters: 40, frequency: 5, axis: "x" });
  assert.equal((target[0] as { t0: number }).t0, 1);
  const m = target[1] as unknown as { radius: number; softness: number; style: number; dur: number };
  assert.deepEqual([m.radius, m.softness, m.style, m.dur], [77, 1.5, 2, 2]);
  applyItemValues(target, [morph(), pattern()]); // kinds differ: left alone
  assert.equal((target[0] as { settings: { radiusMeters: number } }).settings.radiusMeters, 40);
});

test("fxIndexOfSegment: only an EFFECTS block has a live item", () => {
  const seg = (ref: unknown) => ({ t0: 0, t1: 1, label: "x", ref }) as never;
  assert.equal(fxIndexOfSegment(seg({ list: "EFFECTS", index: 2 })), 2);
  assert.equal(fxIndexOfSegment(seg({ list: "LOOKS", index: 2 })), undefined);
  assert.equal(fxIndexOfSegment({ t0: 0, t1: 1, label: "x" }), undefined);
});

test("filmChangeNeedsReload: the compile key or the bundle, not the engine key", () => {
  const cur = { compileKey: "c", bundleHash: "b" };
  assert.equal(filmChangeNeedsReload(cur, { engineKey: "e2", compileKey: "c", bundleHash: "b" }), false);
  assert.equal(filmChangeNeedsReload(cur, { engineKey: "e", compileKey: "c2", bundleHash: "b" }), true);
  assert.equal(filmChangeNeedsReload(cur, { engineKey: "e", compileKey: "c", bundleHash: "b2" }), true);
  assert.equal(filmChangeNeedsReload({ compileKey: "e", bundleHash: "b" }, { engineKey: "e", bundleHash: "b" }), false, "an older film event has no compile key");
});

test("the reveal field (settings.pattern) and non-numeric settings are never set live", () => {
  const p = pattern();
  (p as { settings: Record<string, unknown> }).settings.pattern = "girihTiles";
  assert.equal(setItemValue(p, "pattern", 3), false);
  assert.equal(setItemValue(p, "axis", 3), false);
  applyItemValues([p], [{ ...pattern(), settings: { radiusMeters: 1, pattern: "other" } } as unknown as FxItem]);
  const s = (p as { settings: Record<string, unknown> }).settings;
  assert.equal(s.pattern, "girihTiles");
  assert.equal(s.radiusMeters, 1);
});

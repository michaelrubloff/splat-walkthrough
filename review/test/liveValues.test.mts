import { test } from "node:test";
import assert from "node:assert/strict";
import type { FxItem } from "../../core/src/track.ts";
import { fxKeyOf } from "../src/film.mts";
import { decideFilmChange, filmChangeFor, hasFilmKeys, warmTimes, type FilmKeys } from "../src/page/liveValues.ts";
import { applyItemValues, filmChangeNeedsReload, fxIndexOfSegment, setItemValue } from "../src/page/liveValues.ts";

const pattern = () =>
  ({ kind: "pattern", place: 0, t0: 1, tBack: 1e9, ramp: 4, mode: 3, center: [0, 0, 0],
    settings: { radiusMeters: 12, frequency: 4, axis: "y" } }) as unknown as FxItem;
const morph = () =>
  ({ kind: "morph", place: 0, to: 1, via: 0, t0: 1, dur: 2, mask: 1, style: 0, center: [0, 0, 0], radius: 10, softness: 0.5 }) as unknown as FxItem;

const keys = { bundleHash: "b", viewKey: "v", sceneKey: "s", fxKey: "f", walkKey: "w" };
const can = { swap: true, resize: true, remount: true, hasGraphics: false };
const cases: [Partial<FilmKeys>, Partial<typeof can>, string][] = [
  [{}, {}, "none"],
  [{ bundleHash: "x", sceneKey: "x" }, {}, "reload"],
  [{ sceneKey: "x" }, {}, "remount"],
  [{ sceneKey: "x" }, { remount: false }, "reload"],
  [{ walkKey: "x" }, { hasGraphics: true }, "remount"],
  [{ viewKey: "x" }, { hasGraphics: true }, "remount"],
  [{ walkKey: "x", fxKey: "x" }, { hasGraphics: true }, "remount"],
  [{ walkKey: "x" }, { hasGraphics: true, remount: false }, "reload"],
  [{ walkKey: "x", bundleHash: "x" }, { hasGraphics: true }, "reload"],
  [{ walkKey: "x" }, {}, "none"],
  [{ walkKey: "x", fxKey: "x" }, {}, "swap"],
  [{ walkKey: "x", viewKey: "x" }, {}, "resize"],
  [{ viewKey: "x", fxKey: "x" }, {}, "remount"],
  [{ viewKey: "x", fxKey: "x" }, { remount: false }, "reload"],
  [{ viewKey: "x" }, {}, "resize"],
  [{ viewKey: "x" }, { resize: false }, "remount"],
  [{ viewKey: "x" }, { resize: false, remount: false }, "reload"],
  [{ fxKey: "x" }, {}, "swap"],
  [{ fxKey: "x" }, { swap: false }, "remount"],
  [{ fxKey: "x" }, { swap: false, remount: false }, "reload"],
];
for (const [change, flags, result] of cases) {
  test(`decideFilmChange ${JSON.stringify(change)} with ${JSON.stringify(flags)} gives ${result}`, { timeout: 30_000 }, () => {
    assert.equal(decideFilmChange(keys, { ...keys, ...change }, { ...can, ...flags }), result);
  });
}

test("hasFilmKeys still accepts versions without a walkKey", { timeout: 30_000 }, () => {
  assert.ok(hasFilmKeys({ engineKey: "e", bundleHash: "b", viewKey: "v", sceneKey: "s", fxKey: "f" }));
});

test("a draft then the same item applied decides none", { timeout: 30_000 }, () => {
  const key = (item: FxItem) => fxKeyOf({ fx: { items: [item] } } as never);
  const draft = { ...pattern(), draft: true, draftId: 3 };
  assert.equal(decideFilmChange({ ...keys, fxKey: key(draft) }, { ...keys, fxKey: key(pattern()) }, can), "none");
});

test("morph on either side prevents swapping and older keys follow the compile key", { timeout: 30_000 }, () => {
  const current = { ...keys, compileKey: "c", engineKey: "e" };
  const next = { ...current, fxKey: "other" };
  assert.equal(filmChangeFor(current, next, can, [morph()], []), "remount");
  assert.equal(filmChangeFor(current, next, can, [], [morph()]), "remount");
  assert.equal(filmChangeFor(current, { ...next, viewKey: undefined }, can), "none");
  assert.equal(filmChangeFor(current, { ...next, sceneKey: undefined, compileKey: "new" }, can), "reload");
});

test("warm all distinct windows strictly inside the film, including a clipped last window", { timeout: 30_000 }, () => {
  const times = warmTimes([[1, 9], [1, 9], [3, 4], [4.9, 9], [5, 7], [3, 3], [-2, -1], [NaN, 4]], 5);
  assert.deepEqual(times.slice(0, 2), [2, 3.5]);
  assert.equal(times.length, 3);
  assert.ok(times[2] > 4.9 && times[2] < 5);
  assert.deepEqual(warmTimes(undefined, 5), []);
});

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

test("all fog sliders and times reach the existing item without changing either key", { timeout: 10000 }, async () => {
  const { compileKeyOf, engineKeyOf } = await import("../src/film.mts");
  const item = { kind: "fog", place: 0, t0: 1, tClear: 8, clearS: 2, grow: 2, amount: 1, reach: 60, low: 0.5,
    top: 1.8, drift: 0.2, halo: 0.3, ground: 0, u: [1, 0] } as FxItem;
  const track = (items: FxItem[]) => ({ fx: { items, glowKey: 2, glow: 0 } }) as Parameters<typeof fxKeyOf>[0];
  const both = (it: FxItem) => [fxKeyOf(track([it])), compileKeyOf(track([it]), null)];
  const initial = both(item);
  for (const [key, value] of Object.entries({ t0: 2, tClear: 10, clearS: 4, grow: 3, amount: 2, reach: 99,
    low: 1, top: 2, drift: 0, halo: 1, color: [1, 0.6, 0.5] })) {
    assert.ok(setItemValue(item, key, value), key);
    assert.deepEqual(Reflect.get(item, key), value);
    assert.deepEqual(both(item), initial);
  }
  assert.ok(!setItemValue(item, "halo", 3));
  assert.ok(!setItemValue(item, "unknown", 3));
  applyItemValues([item], [{ ...item, amount: 0.2, color: undefined } as FxItem]);
  assert.equal(Reflect.get(item, "amount"), 0.2);
  assert.equal(Reflect.get(item, "color"), undefined);
  both(morph()).forEach((key, i) => assert.notEqual(initial[i], key));
  assert.equal(compileKeyOf(track([]), null), engineKeyOf(track([]), null));
});

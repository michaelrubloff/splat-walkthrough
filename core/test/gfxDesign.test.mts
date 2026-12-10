import assert from "node:assert/strict";
import { test } from "node:test";
import { designOf, designsOf, itemSeed, rankDesigns, registerDesigns, type DesignInfo } from "../src/gfxDesign.ts";
import type { GfxItem } from "../src/gfxPlan.ts";
import { NEUTRAL_LIGHT, readPlace } from "../src/place.ts";
import { treatmentsFor } from "../src/themes.ts";

const timeout = { timeout: 10_000 };

test("old kinds keep today's seeds", timeout, () => {
  assert.equal(itemSeed("p", { kind: "sign", name: "a" } as GfxItem, 2), 40 + 17 * 2);
  assert.notEqual(itemSeed("p", { kind: "sign", name: "a", design: "lightbox" } as GfxItem, 2), 74);
  assert.equal(itemSeed("p", { kind: "route", name: "r", seed: 9 } as GfxItem, 0), 9);
  const arrow = { kind: "arrow", name: "x" } as unknown as GfxItem;
  assert.notEqual(itemSeed("p1", arrow, 0), itemSeed("p2", arrow, 0));
  assert.equal(itemSeed("p1", { ...arrow, design: "foldedMetal" }, 0), itemSeed("p1", arrow, 0));
  for (const kind of ["sign", "label", "ticker", "title", "dimension", "route"] as const) {
    const item = { kind, name: "marker" } as GfxItem;
    const design = kind === "route" ? "ribbon" : "classic";
    assert.equal(itemSeed("p", item, 5), 125);
    assert.equal(itemSeed("p", { ...item, design }, 5), 125);
  }
  const named = { kind: "paint", name: "café" } as GfxItem;
  assert.equal(itemSeed("p", named, 5), 0xffc744e6);
  assert.equal(itemSeed("p", { ...named, seed: 0 }, 5), 0);
});

test("unknown design lists the valid ones", timeout, () => {
  assert.throws(() => designOf({ kind: "route", name: "r", design: "nope" } as GfxItem), {
    message: 'graphic "r": no design "nope" for route; try: ribbon',
  });
  for (const kind of ["sign", "label", "ticker", "title", "dimension", "route"] as const) {
    assert.equal(designOf({ kind, name: "a" } as GfxItem).id, kind === "route" ? "ribbon" : "classic");
  }
});

test("theme words", timeout, () => {
  assert.deepEqual(treatmentsFor("Winter, early evening").treatments, ["frost", "snowCap"]);
  assert.deepEqual(treatmentsFor("cyberpunk winter").unknown, ["cyberpunk"]);
  assert.deepEqual(treatmentsFor(undefined), { treatments: [], unknown: [] });
  assert.deepEqual(treatmentsFor("horror", ["frost"]).treatments, ["frost"]);
  assert.deepEqual(treatmentsFor("winter Snow winter, constructor CONSTRUCTOR"), {
    treatments: ["frost", "snowCap"], unknown: ["constructor"],
  });
  assert.deepEqual(treatmentsFor("horror", []).treatments, []);
});

test("a default place sheet still ranks designs", timeout, () => {
  const p = readPlace({ name: "", measured: null });
  assert.ok(rankDesigns("route", p, []).length >= 1);
  assert.throws(() => readPlace({ name: 3 }), /name/);
});

test("registration keeps order and ranking counts each matching tag", timeout, () => {
  const first: DesignInfo = { kind: "label", id: "wood", name: "Wood", tags: {} };
  const second: DesignInfo = { ...first, id: "tile", tags: { materials: ["tile"] } };
  const updated = { ...first, tags: { era: ["modern"], setting: ["station"], materials: ["oak", "tile"], themes: ["rust"] } } satisfies DesignInfo;
  registerDesigns("label", [first, second]);
  registerDesigns("label", [updated, { ...second, id: "mosaic" }]);
  assert.deepEqual(designsOf("label").map(d => d.id), ["classic", "wood", "tile", "mosaic"]);
  assert.equal(designOf({ kind: "label", design: "wood" } as GfxItem), updated);
  const place = readPlace({ name: "Stop", era: "modern", setting: "station", materials: ["oak", "tile"], measured: null });
  assert.deepEqual(rankDesigns("label", place, ["rust"]).filter(d => d.id !== "classic"), [
    { id: "wood", score: 5 }, { id: "tile", score: 1 }, { id: "mosaic", score: 1 },
  ]);
});

test("place fields and measured light are validated by name", timeout, () => {
  assert.deepEqual(NEUTRAL_LIGHT, { brightness: 0.5, kelvin: 5600, keyLight: null });
  const measured = { palette: ["#726f70"], brightness: 0.6, kelvin: 5400, keyLight: [1, 0, -1] };
  const sheet = { name: "Station", location: "Central", materials: ["steel"], measured };
  assert.deepEqual(readPlace(sheet), sheet);
  assert.throws(() => readPlace({ ...sheet, materials: ["steel", 3] }), /materials/);
  assert.throws(() => readPlace({ name: "" }), /measured/);
  for (const [field, value] of Object.entries({ palette: [1], brightness: "dim", kelvin: NaN, keyLight: [0, 1] })) {
    assert.throws(() => readPlace({ ...sheet, measured: { ...measured, [field]: value } }), new RegExp(`measured\\.${field}`));
  }
});

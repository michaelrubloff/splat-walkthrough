import assert from "node:assert/strict";
import { test } from "node:test";
import { designOf } from "../src/gfxDesign.ts";
import type { GfxItem, PaintGround } from "../src/gfxPlan.ts";
import "../src/kinds/designs.ts";
import { entrySource, NOT_FROM_NOTE, RECIPES, SHARED_FIELDS } from "../src/kinds/recipes.ts";
import { signSize } from "../src/kinds/signSize.ts";

const timeout = { timeout: 10_000 };
const note = { name: "note1-arrow", t0: 3.5, anchor: { u: 2, v: -1 }, ground: -0.2 };
const line = { from: note.anchor, to: { u: 2, v: 3 } };
const faceToward = { u: -3, v: 2 };
const strip = { ...note, name: "note2-route", line, groundImport: "note2RouteGround" };
const grid: PaintGround = {
  name: strip.name, place: "first", note: "flat strip", from: [2, -1], to: [2, 3],
  origin: [2, -1], along: [0, 1], across: [-1, 0], step: 4, ns: 2, nd: 2,
  hMed: Array(4).fill(note.ground), hTop: Array(4).fill(note.ground),
  light: Array(12).fill(1), sun: [0, 0, 0, 0], holes: [],
};

test("arrow recipe puts the arrow 1.3 m over the measured ground", timeout, () => {
  const { item } = RECIPES.arrow.build(note);
  assert.deepEqual(item.at, { ...note.anchor, y: note.ground + 1.3 });
  assert.equal(item.ground, note.ground);
  assert.equal(item.target, "nextTurn");
  assert.deepEqual(RECIPES.arrow.build({ ...note, target: line.to }).item.target, line.to);
});

test("title recipe refuses without text", timeout, () => {
  assert.throws(() => RECIPES.title.build({ ...note, faceToward }), /text/);
  assert.throws(() => RECIPES.dimension.build({ ...note, underside: 3, faceToward }), /text/);
});

test("title and dimension require and use faceToward", timeout, () => {
  const input = { ...note, underside: 3.2, text: ["West hall"] };
  for (const recipe of [RECIPES.title, RECIPES.dimension]) {
    assert.throws(() => recipe.build(input), /faceToward/);
    const { item } = recipe.build({ ...input, faceToward });
    assert.deepEqual(item.at, note.anchor);
    assert.deepEqual(item.faceToward, faceToward);
    if (recipe.kind === "title") {
      assert.deepEqual(item.lines, input.text);
      assert.equal(item.base, note.ground);
      assert.equal(item.cap, 0.65);
      assert.match(recipe.fields.cap, /0\.65/);
    } else {
      assert.equal(item.caption, input.text[0]);
      assert.equal(item.ground, note.ground);
      assert.equal(item.top, input.underside);
    }
  }
});

test("paint recipe needs text or glyphs", timeout, () => {
  assert.throws(() => RECIPES.paint.build({ ...strip, text: [], glyphs: [] }), /text.*glyph/);
  const text = ["LOOK", "LEFT"];
  const glyphs = ["left"];
  assert.deepEqual(RECIPES.paint.build({ ...strip, text }).item.lines, text);
  assert.deepEqual(RECIPES.paint.build({ ...strip, glyphs }).item.glyphs, glyphs);
  assert.equal(RECIPES.paint.build({ ...strip, glyphs, text: [" "] }).item.lines, undefined);
  assert.throws(() => RECIPES.paint.build({ ...strip, glyphs: ["back"] }), /glyph/);
  assert.throws(() => RECIPES.paint.build({ ...strip, text, set: { glyphs: ["back"] } }), /glyph/);
  const { item } = RECIPES.paint.build({ ...strip, text, glyphs });
  assert.deepEqual(item.lines, text);
  assert.deepEqual(item.glyphs, glyphs);
  assert.deepEqual(item.ground, { $import: strip.groundImport });
  assert.deepEqual(item.at, { u: 2, v: 1 });
  assert.deepEqual(item.along, { u: 0, v: 1 });
});

test("route recipe carries the ground import", timeout, () => {
  const built = RECIPES.route.build({ ...strip, design: "paintedLane" });
  assert.deepEqual(built.item.from, line.from);
  assert.deepEqual(built.item.to, line.to);
  assert.deepEqual(built.item.ground, { $import: strip.groundImport });
  assert.deepEqual(built.imports, [{ name: strip.groundImport, path: "./generated/paint_note2-route.json" }]);
  assert.match(entrySource(built), /\bground: note2RouteGround\b/);
  assert.equal(built.item.lane, 0.5);
  assert.equal(RECIPES.route.build({ ...strip, design: "ribbon" }).item.lane, undefined);
  assert.throws(() => RECIPES.route.build({ ...strip, line: { from: line.from, to: { ...line.from } } }), /distinct/);
});

test("set overrides apply last", timeout, () => {
  const at = { ...note.anchor, y: 9 };
  const { item } = RECIPES.arrow.build({ ...note, set: { t0: 0, at } });
  assert.equal(item.t0, 0);
  assert.deepEqual(item.at, at);
  const built = RECIPES.route.build({ ...strip, design: "paintedLane", set: { lane: 0.8 } });
  assert.equal(built.item.lane, 0.8);
  const replaced = RECIPES.route.build({ ...strip, set: { ground: grid } });
  assert.deepEqual(replaced.imports, []);
  assert.equal(replaced.item.ground, grid);
});

test("recipes reject nonfinite anchor, ground and underside", timeout, () => {
  for (const key of ["u", "v"]) {
    assert.throws(() => RECIPES.arrow.build({ ...note, anchor: { ...note.anchor, [key]: NaN } }), /anchor/);
  }
  assert.throws(() => RECIPES.arrow.build({ ...note, ground: Infinity }), /ground/);
  assert.throws(() => RECIPES.dimension.build({ ...note, faceToward, text: ["Gap"], underside: NaN }), /underside/);
});

test("every recipe's built entry passes designOf", timeout, () => {
  for (const recipe of Object.values(RECIPES)) {
    const input = { ...strip, underside: 3, faceToward, text: ["West hall"] };
    const { item } = recipe.build(input);
    assert.equal(item.kind, recipe.kind);
    assert.equal(item.name, input.name);
    assert.equal(item.t0, input.t0);
    if (recipe.usesLine) {
      assert.deepEqual(item.ground, { $import: strip.groundImport });
      item.ground = grid;
    }
    assert.equal(designOf(item as GfxItem).kind, recipe.kind);
  }
});

test("only lightTube arrows, lightStrip paint and lightbox signs are self-lit", timeout, () => {
  for (const recipe of Object.values(RECIPES)) {
    assert.equal(recipe.selfLit("lightTube"), recipe.kind === "arrow");
    assert.equal(recipe.selfLit("lightStrip"), recipe.kind === "paint");
    assert.equal(recipe.selfLit("lightbox"), recipe.kind === "sign");
    assert.equal(recipe.selfLit(undefined), false);
  }
});

test("NOT_FROM_NOTE names label and ticker", timeout, () => {
  assert.deepEqual(Object.keys(NOT_FROM_NOTE).sort(), ["label", "ticker"]);
  for (const line of Object.values(NOT_FROM_NOTE)) assert.match(line, /guide-graphics-reference\.md/);
  assert.deepEqual(Object.keys(SHARED_FIELDS).sort(), ["design", "fx", "name", "seed", "t0", "treat", "wake"]);
});

test("today's recipes build the same piece with or without the note's point and a wall fit", timeout, () => {
  const wall = { at: { u: 2, v: -1, y: 1.5 }, normal: { u: 0, v: 1 }, along: { u: 1, v: 0 },
    ground: 0.1, width: 3, top: 3, rms: 0.01 };
  for (const recipe of Object.values(RECIPES)) {
    const input = { ...strip, underside: 3, faceToward, text: ["West hall"] };
    assert.deepEqual(recipe.build({ ...input, at: { ...note.anchor, y: 1.5 }, wall }), recipe.build(input), recipe.kind);
  }
});

test("a recipe that measures the wall says how wide and how high its piece is", timeout, () => {
  // Checked by gfx-add against the measured wall (wallWarnings). No kind measures the wall yet; the signage tasks add them.
  for (const recipe of Object.values(RECIPES)) {
    if (recipe.measures.includes("wall")) assert.equal(typeof recipe.wallSpan, "function", recipe.kind);
    else assert.equal(recipe.wallSpan, undefined, recipe.kind);
  }
});

test("sign recipe hangs the plate 0.45 m under the measured underside, sized to its words", timeout, () => {
  const input = { ...note, name: "note3-sign", underside: 3.6, faceToward, text: ["Platform", "9"] };
  const { item } = RECIPES.sign.build({ ...input, design: "enamel" });
  assert.equal(item.kind, "sign");
  assert.equal(item.design, "enamel");
  assert.equal(item.hangTo, 3.6);
  assert.ok(Math.abs((item.at as { y: number }).y - 3.15) < 1e-12);
  assert.deepEqual({ ...(item.at as object), y: 0 }, { ...note.anchor, y: 0 });
  assert.deepEqual(item.faceToward, faceToward);
  assert.equal(item.text, "Platform 9");
  assert.deepEqual([item.w, item.h], [signSize("Platform 9").w, signSize("Platform 9").h]);
  assert.equal(designOf(item as GfxItem).id, "enamel");
  // Longer words make a wider plate, within limits.
  assert.ok(signSize("Exit").w >= 1.2 && signSize("Exit").w < signSize("Departures and arrivals").w);
  assert.equal(signSize("x".repeat(80)).w, 3.6);
  assert.deepEqual(Object.keys(RECIPES.sign.fields).sort(), ["at", "h", "hangTo", "rods", "text", "w"]);
});

test("sign recipe stops when nothing hangs overhead", timeout, () => {
  const input = { ...note, anchor: { u: 2.5, v: -1.25 }, faceToward, text: ["Exit"] };
  for (const underside of [undefined, NaN, Infinity]) {
    assert.throws(() => RECIPES.sign.build({ ...input, underside }),
      { message: "nothing to hang from above 2.50,-1.25: choose a spot under a ceiling or beam" });
  }
  assert.throws(() => RECIPES.sign.build({ ...input, underside: 3, text: [] }), /text/);
  assert.throws(() => RECIPES.sign.build({ ...input, underside: 3, faceToward: undefined }), /faceToward/);
});

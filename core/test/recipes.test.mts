import assert from "node:assert/strict";
import { test } from "node:test";
import { designOf } from "../src/gfxDesign.ts";
import type { GfxItem, PaintGround } from "../src/gfxPlan.ts";
import "../src/kinds/designs.ts";
import { entrySource, NOT_FROM_NOTE, RECIPES, SHARED_FIELDS } from "../src/kinds/recipes.ts";
import { signCapHeight, signSize } from "../src/kinds/signSize.ts";
import { labelSize } from "../src/kinds/labelSize.ts";
import * as neonPlan from "../src/kinds/neonPlan.ts";
import { marqueeCapPx, marqueeSpan } from "../src/kinds/marqueePlan.ts";
import { bladeDefaults, bladeLettering, BLADE_H, BLADE_OUT, BLADE_PLATE_W, BLADE_W } from "../src/kinds/bladePlan.ts";
import { PYLON_CAP_DEFAULT, pylonProblems } from "../src/kinds/pylonPlan.ts";
import type { PylonItem } from "../src/gfxPlan.ts";
import { wallWarnings } from "../src/gfxAdd.ts";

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
    if (recipe.measures.includes("wall")) continue; // a wall recipe needs the wall fit
    const input = { ...strip, underside: 3, faceToward, text: ["West hall"], at: { ...note.anchor, y: 1.3 }, end: { u: 5, v: -1, y: 1.3 } };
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

test("only lightTube arrows, lightStrip paint, lightbox signs, callout labels, every neon, lit blades, every screen and the lit ticker designs are self-lit", timeout, () => {
  for (const recipe of Object.values(RECIPES)) {
    assert.equal(recipe.selfLit("lightTube"), recipe.kind === "arrow");
    assert.equal(recipe.selfLit("lightStrip"), recipe.kind === "paint");
    assert.equal(recipe.selfLit("lightbox"), recipe.kind === "sign" || recipe.kind === "blade");
    assert.equal(recipe.selfLit("edgeLit"), recipe.kind === "blade");
    for (const design of ["enamelShop", "wroughtIron"]) assert.equal(recipe.selfLit(design), false, design);
    assert.equal(recipe.selfLit("callout"), recipe.kind === "label");
    assert.equal(recipe.selfLit("placard"), false);
    assert.equal(recipe.selfLit("fullColor"), recipe.kind === "ticker");
    assert.equal(recipe.selfLit("newsCrawl"), recipe.kind === "ticker");
    assert.equal(recipe.selfLit("classic"), false);
    for (const design of ["glassTube", "ledFlex", "bareTube"]) assert.equal(recipe.selfLit(design), recipe.kind === "neon", design);
    assert.equal(recipe.selfLit(undefined), recipe.kind === "neon" || recipe.kind === "marquee" || recipe.kind === "screen"); // a neon's, a marquee's or a screen's first design lights the scan
    assert.equal(recipe.selfLit("digital"), recipe.kind === "pylon"); // only a screen lights the scan
    for (const design of ["transitEnamel", "parkTimber", "glassSteel"]) assert.equal(recipe.selfLit(design), false, design);
    for (const design of ["theater", "carnival", "cagedIndustrial"]) assert.equal(recipe.selfLit(design), recipe.kind === "marquee", design);
    for (const design of ["ledWall", "bezel", "crtStack"]) assert.equal(recipe.selfLit(design), recipe.kind === "screen", design);
  }
});

test("every kind has a recipe now, so NOT_FROM_NOTE is empty", timeout, () => {
  assert.deepEqual(Object.keys(NOT_FROM_NOTE), []);
  assert.ok(Object.keys(RECIPES).includes("ticker"));
  assert.deepEqual(Object.keys(SHARED_FIELDS).sort(), ["design", "fx", "name", "seed", "t0", "treat", "wake"]);
});

test("today's recipes build the same piece with or without the note's point and a wall fit", timeout, () => {
  const wall = { at: { u: 2, v: -1, y: 1.5 }, normal: { u: 0, v: 1 }, along: { u: 1, v: 0 },
    ground: 0.1, width: 3, top: 3, rms: 0.01 };
  for (const recipe of Object.values(RECIPES)) {
    if (recipe.kind === "label" || recipe.kind === "ticker") continue; // built on the clicked points themselves
    if (recipe.measures.includes("wall")) continue; // a wall recipe needs the wall fit
    const input = { ...strip, underside: 3, faceToward, text: ["West hall"], at: { ...note.anchor, y: 1.3 } };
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
  assert.equal(signSize("x".repeat(80)).w, 8);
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

const pin = { ...note, name: "note4-label", at: { u: 2, v: -1, y: 1.35 }, faceToward: { u: 2, v: 3 }, text: ["Column 7", "Cast iron, 1904"] };

test("label recipe sits the plate 0.5 m toward the walker and 0.25 m up, the pin on the object", timeout, () => {
  const { item } = RECIPES.label.build({ ...pin, design: "callout" });
  assert.equal(item.kind, "label");
  assert.equal(item.design, "callout");
  assert.deepEqual(item.anchor, pin.at);
  const at = item.at as { u: number; v: number; y: number };
  assert.ok(Math.abs(at.u - 2) < 1e-12 && Math.abs(at.v - -0.5) < 1e-12, `${at.u},${at.v}`); // faceToward is straight along +v
  assert.ok(Math.abs(at.y - 1.6) < 1e-12);
  assert.deepEqual(item.faceToward, pin.faceToward);
  assert.equal(item.text, "Column 7");
  assert.equal(item.sub, "Cast iron, 1904");
  assert.equal(item.post, undefined);
  const size = labelSize("Column 7", "Cast iron, 1904", "callout");
  assert.deepEqual([item.w, item.h], [size.w, size.h]);
  // an oblique walker: still 0.5 m away in the plane
  const slant = RECIPES.label.build({ ...pin, faceToward: { u: -1, v: 3 } }).item.at as { u: number; v: number };
  assert.ok(Math.abs(Math.hypot(slant.u - 2, slant.v - -1) - 0.5) < 1e-12);
  // one line is just the text
  const one = RECIPES.label.build({ ...pin, text: ["Column 7"] }).item;
  assert.equal(one.text, "Column 7");
  assert.equal("sub" in one, false);
  assert.equal(designOf(item as GfxItem).id, "callout");
});

test("label recipe: a post (the flag, or the placard design) puts the plate 1.1 m above the measured ground", timeout, () => {
  for (const input of [{ ...pin, post: true }, { ...pin, design: "placard" }, { ...pin, set: { design: "placard" } }]) {
    const { item } = RECIPES.label.build(input);
    assert.deepEqual(item.post, { floor: note.ground });
    assert.equal(item.anchor, undefined);
    const at = item.at as { u: number; v: number; y: number };
    assert.ok(Math.abs(at.y - (note.ground + 1.1)) < 1e-12);
    assert.ok(Math.abs(Math.hypot(at.u - 2, at.v - -1) - 0.5) < 1e-12);
  }
  assert.equal(RECIPES.label.build({ ...pin, design: "callout" }).item.post, undefined);
  assert.equal(RECIPES.label.build(pin).item.post, undefined);
});

test("label recipe asks for what it lacks", timeout, () => {
  assert.throws(() => RECIPES.label.build({ ...pin, at: undefined }), /note4-label needs the note's clicked point/);
  assert.throws(() => RECIPES.label.build({ ...pin, at: { u: 2, v: -1, y: NaN } }), /clicked point/);
  assert.throws(() => RECIPES.label.build({ ...pin, text: [] }), /text/);
  assert.throws(() => RECIPES.label.build({ ...pin, faceToward: undefined }), /faceToward/);
  assert.throws(() => RECIPES.label.build({ ...pin, text: ["a", "b", "c"] }), /note4-label takes one or two lines of text, not 3/);
  assert.deepEqual(Object.keys(RECIPES.label.fields).sort(), ["anchor", "at", "attach", "h", "post", "sub", "text", "w"]);
  assert.deepEqual(RECIPES.label.measures, ["ground"]);
});

test("labelSize fits the plate to its words, within limits per design", timeout, () => {
  assert.ok(labelSize("Pillar", undefined, "classic").w < labelSize("A much longer label for a column", undefined, "classic").w);
  assert.equal(labelSize("x".repeat(200), undefined, "classic").w, 3);
  assert.ok(labelSize("Pillar", "Cast iron", "classic").h > labelSize("Pillar", undefined, "classic").h);
  assert.ok(labelSize("Pillar", "Cast iron", "placard").w <= 1.1);
  assert.ok(labelSize("Pillar", "Cast iron", "placard").h < labelSize("Pillar", "Cast iron", "callout").h);
  assert.ok(labelSize("", undefined, "callout").w >= 0.9);
});

test("sign capitals are sized from the reading distance: 24 px at 1080p, 0.35 m at most", timeout, () => {
  const hFov = 70, focal = 960 / Math.tan(hFov / 2 * Math.PI / 180);
  const px = (cap: number, d: number) => cap * focal / d;
  assert.ok(px(signCapHeight(6, hFov), 6) >= 24 - 1e-9);
  assert.ok(signCapHeight(15, hFov) > 0.18, "taller than the default 0.6 m plate's when far");
  assert.equal(signCapHeight(30, hFov), 0.35);
  assert.equal(signCapHeight(1, hFov), 0.6 * 0.3, "near, the default size");
  const input = { ...note, name: "note3-sign", underside: 3.6, faceToward, text: ["Exit"] };
  const near = RECIPES.sign.build(input).item, far = RECIPES.sign.build({ ...input, viewer: { u: 2, v: 14, hFov } }).item;
  assert.equal(near.h, 0.6);
  const cap = (far.h as number) * 0.3;
  assert.ok(px(cap, 15) >= 24 - 0.1 && cap > 0.18, `${cap}`);
  assert.ok((far.w as number) > (near.w as number));
  const none = RECIPES.sign.build({ ...input, viewer: { u: 2, v: 35, hFov } }).item;
  assert.ok(Math.abs((none.h as number) * 0.3 - 0.35) < 0.002);
});

const wall = { at: { u: 2, v: -1, y: 1.6 }, normal: { u: 0, v: 1 }, along: { u: 1, v: 0 }, ground: 0.1, width: 3, top: 3.1, rms: 0.01 };

test("neon recipe puts the tubes 0.01 m off the wall's visible front at the pinned height, facing the walker", timeout, () => {
  const input = { ...note, name: "note4-neon", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"], design: "bareTube" };
  const { item } = RECIPES.neon.build(input);
  assert.equal(item.kind, "neon");
  assert.equal(item.design, "bareTube");
  assert.deepEqual(item.at, { u: 2, v: -0.99, y: 1.6 });
  assert.deepEqual(item.normal, wall.normal);
  assert.equal(item.text, "Open");
  assert.equal(item.shape, undefined);
  assert.equal(designOf(item as GfxItem).id, "bareTube");
  const slanted = RECIPES.neon.build({ ...input, wall: { ...wall, normal: { u: 0.6, v: -0.8 } }, text: ["Open", "24 h"] }).item;
  assert.ok(Math.abs((slanted.at as { u: number }).u - (2 + 0.006)) < 1e-12 && Math.abs((slanted.at as { v: number }).v - (-1 - 0.008)) < 1e-12);
  assert.equal(slanted.text, "Open 24 h");
  const arrow = RECIPES.neon.build({ ...input, text: undefined, glyphs: ["arrowLeft"] }).item;
  assert.equal(arrow.shape, "arrowLeft");
  assert.equal(arrow.text, undefined);
  assert.deepEqual(Object.keys(RECIPES.neon.fields).sort(), ["at", "cap", "chase", "color", "normal", "shape", "text"]);
  assert.deepEqual(RECIPES.neon.measures, ["wall"]);
});

test("neon recipe stops without the wall, without text or a shape, or with both", timeout, () => {
  const input = { ...note, name: "note4-neon", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"] };
  assert.throws(() => RECIPES.neon.build({ ...input, wall: undefined }), /note4-neon needs the wall at its point/);
  assert.throws(() => RECIPES.neon.build({ ...input, text: undefined }), /note4-neon needs text or a shape/);
  assert.throws(() => RECIPES.neon.build({ ...input, text: [" "] }), /note4-neon needs text or a shape/);
  assert.throws(() => RECIPES.neon.build({ ...input, glyphs: ["heart"] }), /note4-neon takes text or a shape, not both/);
  assert.throws(() => RECIPES.neon.build({ ...input, text: undefined, glyphs: ["circle"] }), /note4-neon needs a shape from arrowLeft/);
  assert.throws(() => RECIPES.neon.build({ ...input, text: undefined, glyphs: ["heart", "star"] }), /note4-neon takes one shape/);
});

test("neon says how wide and how high it stands, for the wall check", timeout, () => {
  const built = RECIPES.neon.build({ ...note, name: "note4-neon", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"] }).item;
  const { w, top } = RECIPES.neon.wallSpan!(built);
  const { neonSpan } = neonPlan;
  assert.equal(w, neonSpan(built as never).w);
  assert.ok(w > 0.5 && w < 1.5, `${w}`);
  assert.ok(Math.abs(top - (1.6 + neonSpan(built as never).h / 2)) < 1e-12);
  assert.deepEqual(wallWarnings(wall, w, top), []);
  assert.match(wallWarnings({ ...wall, width: w - 0.1 }, w, top)[0], /^wider than the flat wall here/);
  const tall = RECIPES.neon.build({ ...note, name: "note4-neon", at: { u: 2, v: -1, y: 1.6 }, wall, text: undefined, glyphs: ["arrowUp"],
    set: { cap: 1.6 } }).item;
  assert.match(wallWarnings(wall, 0.1, RECIPES.neon.wallSpan!(tall).top)[0], /^taller than the wall here/);
});

test("marquee recipe puts the letters 0.01 m off the wall's visible front at the pinned height, facing the walker", timeout, () => {
  const input = { ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Now showing"], design: "carnival" };
  const { item } = RECIPES.marquee.build(input);
  assert.equal(item.kind, "marquee");
  assert.equal(item.design, "carnival");
  assert.deepEqual(item.at, { u: 2, v: -0.99, y: 1.6 });
  assert.deepEqual(item.normal, wall.normal);
  assert.equal(item.text, "Now showing");
  assert.equal(item.cap, undefined, "the default capital height (0.6 m) is the item's, not written");
  assert.equal(designOf(item as GfxItem).id, "carnival");
  const slanted = RECIPES.marquee.build({ ...input, wall: { ...wall, normal: { u: 0.6, v: -0.8 } }, text: ["Now", "showing"] }).item;
  assert.ok(Math.abs((slanted.at as { u: number }).u - (2 + 0.006)) < 1e-12 && Math.abs((slanted.at as { v: number }).v - (-1 - 0.008)) < 1e-12);
  assert.equal(slanted.text, "Now showing");
  assert.deepEqual(Object.keys(RECIPES.marquee.fields).sort(), ["at", "bulbColor", "cap", "chase", "normal", "text"]);
  assert.deepEqual(RECIPES.marquee.measures, ["wall"]);
  assert.equal(RECIPES.marquee.needsText, true);
});

test("marquee recipe stops without the wall or without text", timeout, () => {
  const input = { ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"] };
  assert.throws(() => RECIPES.marquee.build({ ...input, wall: undefined }), /note4-marquee needs the wall at its point/);
  assert.throws(() => RECIPES.marquee.build({ ...input, text: undefined }), /note4-marquee needs text/);
  assert.throws(() => RECIPES.marquee.build({ ...input, text: [" "] }), /note4-marquee needs text/);
});

test("marquee says how wide and how high it stands, for the wall check: wider than the wall warns, it does not fail", timeout, () => {
  const built = RECIPES.marquee.build({ ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"] }).item;
  const { w, top } = RECIPES.marquee.wallSpan!(built);
  assert.equal(w, marqueeSpan(built as never).w);
  assert.ok(w > 2.5 && w < 3.5, `${w}`);
  assert.ok(Math.abs(top - (1.6 + marqueeSpan(built as never).h / 2)) < 1e-12);
  assert.deepEqual(wallWarnings({ ...wall, width: 4 }, w, top), []);
  assert.match(wallWarnings({ ...wall, width: 2.5 }, w, top)[0], /^wider than the flat wall here \(2\.50 m\): make it narrower or move it/);
  const long = RECIPES.marquee.build({ ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Now showing all week"] }).item;
  assert.match(wallWarnings(wall, RECIPES.marquee.wallSpan!(long).w, top)[0], /^wider than the flat wall here \(3\.00 m\)/);
  assert.equal(RECIPES.marquee.build({ ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Now showing all week"] }).item.text, "Now showing all week");
});

test("marquee warns when its capitals come to under 24 px at the note's distance, and never resizes them", timeout, () => {
  const hFov = 70;
  const input = { ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"], viewer: { u: 2, v: 39, hFov } };
  const built = RECIPES.marquee.build(input);
  const [warning] = RECIPES.marquee.warn!(built.item, input);
  assert.match(warning, /^capitals 0\.60 m tall come to about 2\d px on a 1920x1080 frame from 40\.0 m \(24 px is the least\): /);
  assert.match(warning, /--set note4-marquee\.cap=0\.\d\d or pin the note nearer$/);
  assert.equal(built.item.cap, undefined, "the piece stays as pinned");
  assert.ok(marqueeCapPx(0.6, 40, hFov) < 24);
  assert.deepEqual(RECIPES.marquee.warn!(built.item, { ...input, viewer: { u: 2, v: 4, hFov } }), []);
  assert.deepEqual(RECIPES.marquee.warn!(built.item), [], "no camera, no warning");
  assert.deepEqual(RECIPES.marquee.warn!(RECIPES.marquee.build({ ...input, set: { cap: 1.2 } }).item, input), [], "a taller one reads");
});

test("blade recipe puts the bracket plate 0.01 m off the wall's visible front at the pinned height, with the wall's normal", timeout, () => {
  const input = { ...note, name: "note4-blade", at: { u: 2, v: -1, y: 2.6 }, wall: { ...wall, at: { u: 2, v: -1, y: 2.6 } }, text: ["Bar"], design: "lightbox" };
  const { item } = RECIPES.blade.build(input);
  assert.equal(item.kind, "blade");
  assert.equal(item.design, "lightbox");
  assert.deepEqual(item.at, { u: 2, v: -0.99, y: 2.6 });
  assert.deepEqual(item.normal, wall.normal);
  assert.equal(item.text, "Bar");
  assert.equal(item.sub, undefined);
  for (const key of ["out", "w", "h"]) assert.equal(item[key], undefined, `${key}: a short word up close keeps the default`);
  assert.equal(designOf(item as GfxItem).id, "lightbox");
  const two = RECIPES.blade.build({ ...input, text: [" Chemist ", "Since 1904"] }).item;
  assert.equal(two.text, "Chemist");
  assert.equal(two.sub, "Since 1904");
  const slanted = RECIPES.blade.build({ ...input, wall: { ...wall, at: input.at, normal: { u: 0.6, v: -0.8 } } }).item;
  assert.ok(Math.abs((slanted.at as { u: number }).u - (2 + 0.006)) < 1e-12 && Math.abs((slanted.at as { v: number }).v - (-1 - 0.008)) < 1e-12);
  assert.deepEqual(Object.keys(RECIPES.blade.fields).sort(), ["at", "h", "normal", "out", "sub", "swing", "text", "w"]);
  assert.deepEqual(RECIPES.blade.measures, ["wall"]);
  assert.equal(RECIPES.blade.needsText, true);
});

test("blade recipe stops without the wall, without text, or with more than two lines", timeout, () => {
  const input = { ...note, name: "note4-blade", at: { u: 2, v: -1, y: 2.6 }, wall, text: ["Bar"] };
  assert.throws(() => RECIPES.blade.build({ ...input, wall: undefined }), /note4-blade needs the wall at its point/);
  assert.throws(() => RECIPES.blade.build({ ...input, text: undefined }), /note4-blade needs text/);
  assert.throws(() => RECIPES.blade.build({ ...input, text: [" ", ""] }), /note4-blade needs text/);
  assert.throws(() => RECIPES.blade.build({ ...input, text: ["a", "b", "c"] }), /note4-blade takes one or two lines of text, not 3/);
});

test("blade recipe sizes the sign so its words read from the note's camera, growing past the defaults and saying so", timeout, () => {
  const hFov = 70, focal = 960 / Math.tan(hFov / 2 * Math.PI / 180);
  const input = { ...note, name: "note4-blade", at: { u: 2, v: -1, y: 2.6 }, wall: { ...wall, at: { u: 2, v: -1, y: 2.6 } }, text: ["Chemist"] };
  const near = RECIPES.blade.build({ ...input, text: ["Bar"], viewer: { u: 2, v: 1, hFov } }).item;
  assert.deepEqual([near.w, near.h, near.out], [undefined, undefined, undefined]);
  assert.deepEqual(RECIPES.blade.warn!(near), []);
  const far = RECIPES.blade.build({ ...input, text: ["Bar"], viewer: { u: 2, v: 15, hFov } }).item;
  const { w, h, out } = bladeDefaults(far as never);
  assert.ok(h > BLADE_H && out >= w + 0.12, JSON.stringify(far));
  // the lettering is 24 px tall at 1080p from where it was pinned (16 m away)
  const cap = bladeLettering(far as never, "enamelShop").cap;
  assert.ok(cap * focal / 16 >= 24 - 0.1, `${cap * focal / 16} px`);
  const long = RECIPES.blade.build({ ...input, viewer: { u: 2, v: 5, hFov } }).item;
  assert.ok((long.w as number) > BLADE_W && (long.out as number) > BLADE_OUT, JSON.stringify(long));
  assert.match(RECIPES.blade.warn!(long)[0], /^the blade is [\d.]+ x [\d.]+ m, out to [\d.]+ m \(defaults 0\.7 x 0\.5, out to 0\.9 m\)$/);
  // a design with a hung frame is a little taller for the same words
  const hung = RECIPES.blade.build({ ...input, text: ["Bar"], design: "wroughtIron", viewer: { u: 2, v: 20, hFov } }).item;
  assert.ok((hung.h as number) >= (RECIPES.blade.build({ ...input, text: ["Bar"], design: "lightbox", viewer: { u: 2, v: 20, hFov } }).item.h as number));
  // words too long for the widest blade keep it and say how small the lettering is
  const huge = RECIPES.blade.build({ ...input, text: ["The Old Apothecary Dispensing Chemist"], viewer: { u: 2, v: 12, hFov } }).item;
  assert.equal(huge.w, 1.4);
  assert.ok(RECIPES.blade.warn!(huge).some(line => /too long for a blade: the lettering is \d+ cm high on a sign 1\.4 m wide/.test(line)), RECIPES.blade.warn!(huge).join("|"));
});

test("blade says how wide and how high it stands, for the wall check: its bracket plate, and the sign's top", timeout, () => {
  const input = { ...note, name: "note4-blade", at: { u: 2, v: -1, y: 2.6 }, wall: { ...wall, at: { u: 2, v: -1, y: 2.6 } }, text: ["Bar"] };
  const built = RECIPES.blade.build(input).item;
  const { w, top } = RECIPES.blade.wallSpan!(built);
  assert.equal(w, BLADE_PLATE_W);
  assert.equal(w, 0.2);
  assert.ok(Math.abs(top - (2.6 + 0.5 / 2)) < 1e-12);
  assert.deepEqual(wallWarnings(wall, w, top), []);
  assert.match(wallWarnings({ ...wall, width: 0.15 }, w, top)[0], /^wider than the flat wall here/);
  assert.match(wallWarnings({ ...wall, top: 2.7 }, w, top)[0], /^taller than the wall here \(clear to 2\.70 m\)/);
  const tall = RECIPES.blade.build({ ...input, set: { h: 0.9 } }).item;
  assert.ok(Math.abs(RECIPES.blade.wallSpan!(tall).top - (2.6 + 0.45)) < 1e-12);
});

// A ticker runs between two pinned notes: `at` is the first's point, `end` the second's.
const run = { ...note, name: "note5-ticker", at: { u: 2, v: -1, y: 2.4 }, end: { u: 7, v: -1, y: 2.5 }, faceToward: { u: 4, v: 3 },
  text: ["Main hall"], underside: 3.1 };

test("ticker recipe runs from the first note's point to the second's, at their mean height, facing the first's walker", timeout, () => {
  const { item } = RECIPES.ticker.build(run);
  assert.equal(item.kind, "ticker");
  assert.deepEqual(item.from, { u: 2, v: -1 });
  assert.deepEqual(item.to, { u: 7, v: -1 });
  assert.ok(Math.abs((item.y as number) - 2.45) < 1e-12);
  assert.deepEqual(item.faceToward, run.faceToward);
  assert.equal(item.message, "Main hall * ");
  assert.equal(item.design, undefined);
  assert.equal(item.label, undefined);
  assert.equal(RECIPES.ticker.build({ ...run, text: ["Main hall", "Gate 4"] }).item.message, "Main hall * Gate 4 * ");
  assert.equal(designOf(item as GfxItem).id, "classic");
  assert.deepEqual(Object.keys(RECIPES.ticker.fields).sort(),
    ["bullets", "color", "from", "label", "message", "module", "pitch", "rods", "rows", "scroll", "to", "y"]);
  assert.equal(RECIPES.ticker.usesEnd, true);
  assert.equal(RECIPES.ticker.usesLine, false);
  assert.deepEqual(RECIPES.ticker.measures, ["midspan"]);
});

test("ticker recipe hangs rods from the underside at the middle when it is within 1.5 m above", timeout, () => {
  const toY = (underside: number | undefined) => (RECIPES.ticker.build({ ...run, underside }).item.rods as { toY: number } | undefined)?.toY;
  assert.equal(toY(3.1), 3.1);
  assert.deepEqual(RECIPES.ticker.build(run).item.rods, { toY: 3.1, every: 2 });
  assert.equal(toY(3.95), 3.95, "exactly 1.5 m up still counts");
  assert.equal(toY(3.96), undefined);
  for (const none of [undefined, NaN, Infinity, 2.3, 2.45]) assert.equal(toY(none), undefined, String(none));
  assert.equal(toY(2.45 + 0.37), undefined, "under the housing's top, where no rod fits");
  assert.equal(toY(3.05), 3.05);
  // the report says what to do when it floats
  assert.match(RECIPES.ticker.warn!(RECIPES.ticker.build({ ...run, underside: undefined }).item)[0], /floats at the pins.*--set <name>\.rods=/);
  assert.deepEqual(RECIPES.ticker.warn!(RECIPES.ticker.build(run).item), []);
});

test("ticker recipe stops with each refusal", timeout, () => {
  const refuses = (change: Record<string, unknown>, message: RegExp) =>
    assert.throws(() => RECIPES.ticker.build({ ...run, ...change } as typeof run), message);
  refuses({ end: { u: 2.9, v: -1, y: 2.4 } }, /the two notes are 0\.90 m apart: a ticker needs at least 1 m between them/);
  refuses({ end: { u: 2, v: -1.99, y: 2.4 } }, /0\.99 m apart/);
  refuses({ end: { u: 7, v: -1, y: 2.71 } }, /the two notes differ by 0\.31 m in height \(limit 0\.3 m\): pin both on the same run/);
  refuses({ end: { u: 7, v: -1, y: 2.09 } }, /differ by 0\.31 m/);
  refuses({ end: undefined }, /note5-ticker needs the second note's clicked point/);
  refuses({ at: undefined }, /note5-ticker needs the first note's clicked point/);
  refuses({ end: { u: NaN, v: 0, y: 1 } }, /second note's clicked point/);
  refuses({ text: [] }, /needs text/);
  refuses({ text: ["  "] }, /needs text/);
  refuses({ faceToward: undefined }, /faceToward/);
  refuses({ text: ["Gate #4"] }, /no glyph for "#"/);
  refuses({ text: ["Gate {#12}"] }, /not a \{#rrggbb\} color mark/);
  refuses({ text: ["Gate {ab}"] }, /not a \{X\} bullet/);
  assert.doesNotThrow(() => RECIPES.ticker.build({ ...run, end: { u: 7, v: -1, y: 2.7 } }), "exactly 0.3 m is allowed");
  assert.doesNotThrow(() => RECIPES.ticker.build({ ...run, end: { u: 3, v: -1, y: 2.4 } }), "exactly 1 m is allowed");
  assert.doesNotThrow(() => RECIPES.ticker.build({ ...run, text: ["{#00ff00}Open {#ff0000}Closed {A}"] }));
});

test("a newsCrawl note takes its label from the first of two lines and a slimmer band", timeout, () => {
  const { item } = RECIPES.ticker.build({ ...run, design: "newsCrawl", text: ["Live", "Trains running", "Gate 4 open"] });
  assert.equal(item.design, "newsCrawl");
  assert.equal(item.label, "Live");
  assert.equal(item.message, "Trains running * Gate 4 open * ");
  assert.deepEqual([item.pitch, item.rows], [0.05, 9]);
  assert.deepEqual(item.rods, { toY: 3.1, every: 2 });
  // a single line is the crawl, with no label; the board keeps the original band size
  const plain = RECIPES.ticker.build({ ...run, design: "newsCrawl", text: ["Trains running"] }).item;
  assert.equal(plain.label, undefined);
  assert.equal(plain.message, "Trains running * ");
  const board = RECIPES.ticker.build({ ...run, design: "fullColor", text: ["Live", "Trains running"] }).item;
  assert.equal(board.label, undefined);
  assert.equal(board.pitch, undefined);
  assert.equal(board.message, "Live * Trains running * ");
  assert.throws(() => RECIPES.ticker.build({ ...run, design: "newsCrawl", text: ["Gate #4", "Open"] }), /no glyph for "#"|label/);
  // --set wins last
  assert.equal(RECIPES.ticker.build({ ...run, set: { scroll: 30, design: "newsCrawl", label: "Late" } }).item.label, "Late");
  assert.equal(RECIPES.ticker.build({ ...run, set: { scroll: 30 } }).item.scroll, 30);
  // the housing's reach grows with the slimmer band: rods fit sooner
  assert.deepEqual(RECIPES.ticker.build({ ...run, design: "newsCrawl", underside: 2.9 }).item.rods, { toY: 2.9, every: 2 });
  assert.equal(RECIPES.ticker.build({ ...run, underside: 2.9 }).item.rods, undefined, "the taller board has no room yet");
});

test("board recipe on a wall: 0.01 m off the visible front at the pinned height, facing the walker, flipping as the camera nears", timeout, () => {
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], design: "splitFlap", mount: "wall" as const };
  const { item } = RECIPES.board.build(input);
  assert.equal(item.kind, "board");
  assert.equal(item.design, "splitFlap");
  assert.equal(item.mount, "wall");
  assert.deepEqual(item.at, { u: 2, v: -0.99, y: 1.6 });
  assert.deepEqual(item.normal, wall.normal);
  assert.deepEqual(item.message, ["Gate 7"]);
  assert.deepEqual(item.wake, { within: 6 }, "ruling R3: the recipe writes the wake");
  assert.equal(item.hangTo, undefined);
  assert.equal(designOf(item as GfxItem).id, "splitFlap");
  // the wall is the default mount when it is measured and nothing overhead is
  assert.equal(RECIPES.board.build({ ...input, mount: undefined }).item.mount, "wall");
  const slanted = RECIPES.board.build({ ...input, wall: { ...wall, normal: { u: 0.6, v: -0.8 } }, text: ["A", "B"] }).item;
  assert.ok(Math.abs((slanted.at as { u: number }).u - (2 + 0.006)) < 1e-12 && Math.abs((slanted.at as { v: number }).v - (-1 - 0.008)) < 1e-12);
  assert.deepEqual(slanted.message, ["A", "B"]);
  assert.deepEqual(Object.keys(RECIPES.board.fields).sort(), ["at", "cols", "faceToward", "hangTo", "message", "mount", "normal", "rows"]);
  assert.deepEqual(RECIPES.board.measures, ["wall", "underside"]);
  assert.equal(RECIPES.board.needsText, true);
});

test("board recipe hung: 0.45 m under what it hangs from, facing where it is read, from rods", timeout, () => {
  const input = { ...note, name: "note4-board", underside: 3.4, faceToward, text: ["Gate 7"], mount: "hang" as const, ground: 0.05 };
  const { item } = RECIPES.board.build(input);
  assert.equal(item.mount, "hang");
  assert.deepEqual(item.at, { u: 2, v: -1, y: 2.95 });
  assert.equal(item.hangTo, 3.4);
  assert.deepEqual(item.faceToward, faceToward);
  assert.equal(item.normal, undefined);
  assert.deepEqual(item.wake, { within: 6 });
  assert.equal(RECIPES.board.build({ ...input, mount: undefined }).item.mount, "hang", "no wall measured: hung");
  assert.throws(() => RECIPES.board.build({ ...input, underside: undefined }), /nothing to hang from above 2\.00,-1\.00: choose a spot under a ceiling or beam, or use --mount wall/);
  assert.throws(() => RECIPES.board.build({ ...input, faceToward: undefined }), /note4-board needs faceToward/);
  // a board that would reach the floor stops, with the ways out
  assert.throws(() => RECIPES.board.build({ ...input, design: "discWall", underside: 2.4 }),
    /note4-board would hang down to -0\.18 m, below the floor \(0\.05 m\): use --mount wall, fewer rows \(--set <name>\.rows=N\) or a higher spot/);
  assert.equal(RECIPES.board.build({ ...input, design: "discWall", underside: 2.4, set: { rows: 8 }, ground: -1 }).item.rows, 8);
});

test("board recipe stops without text, without its wall, or with a message too long, naming the board", timeout, () => {
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], mount: "wall" as const };
  assert.throws(() => RECIPES.board.build({ ...input, text: undefined }), /note4-board needs text/);
  assert.throws(() => RECIPES.board.build({ ...input, text: ["  "] }), /note4-board needs text/);
  assert.throws(() => RECIPES.board.build({ ...input, wall: undefined }), /note4-board needs the wall at its point/);
  assert.throws(() => RECIPES.board.build({ ...input, text: ["Departures today"] }), { message: 'board "note4-board": line 1 has 16 characters, the board fits 9' });
  assert.throws(() => RECIPES.board.build({ ...input, design: "splitFlap", text: ["A destination far too long for it"] }),
    { message: 'board "note4-board": line 1 has 33 characters, the board fits 20' });
  assert.throws(() => RECIPES.board.build({ ...input, text: ["a", "b", "c"] }), /board "note4-board": 3 lines need 21 rows, the board has 14/);
  assert.deepEqual(RECIPES.board.build({ ...input, text: ["NINE CHAR"] }).item.message, ["NINE CHAR"]);
  // --set <name>.mount=hang asks for the other mount
  assert.throws(() => RECIPES.board.build({ ...input, set: { mount: "hang" } }), /nothing to hang from above/);
  assert.equal(RECIPES.board.build({ ...input, underside: 3.4, faceToward, ground: 0.05, set: { mount: "hang" } }).item.mount, "hang");
});

test("a board says how wide and how high it stands, for the wall check, and no design is lit from within", timeout, () => {
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], mount: "wall" as const };
  for (const [design, w, h] of [["flipDot", 2.0, 0.55], ["splitFlap", 1.4, 0.5], ["discWall", 4.2, 2.1]] as const) {
    const built = RECIPES.board.build({ ...input, design }).item;
    const { w: width, top } = RECIPES.board.wallSpan!(built);
    assert.ok(Math.abs(width - w) < 0.1, `${design}: ${width}`);
    assert.ok(Math.abs(top - (1.6 + h / 2)) < 0.06, `${design}: ${top}`);
    assert.equal(RECIPES.board.selfLit(design), false);
  }
  assert.equal(RECIPES.board.selfLit(undefined), false);
  const wide = RECIPES.board.build({ ...input, design: "discWall" }).item;
  assert.match(wallWarnings(wall, RECIPES.board.wallSpan!(wide).w, RECIPES.board.wallSpan!(wide).top)[0], /^wider than the flat wall here \(3\.00 m\)/);
  assert.match(wallWarnings({ ...wall, top: 2 }, 1, RECIPES.board.wallSpan!(wide).top).join(), /taller than the wall here/);
});

// A pylon stands on the ground at the note's point, facing where the walker stood.
const totem = { ...note, name: "note6-pylon", faceToward: { u: 2, v: 6 }, text: ["Exit", "Hall 4"], glyphs: ["left", "up"] };

test("pylon recipe stands on the measured ground at the note's point, facing the walker, its capitals sized to read", timeout, () => {
  const hFov = 70, focal = 960 / Math.tan(hFov / 2 * Math.PI / 180);
  const viewer = { u: 2, v: 14, hFov }; // 15 m from the pin at (2, -1)
  const { item } = RECIPES.pylon.build({ ...totem, viewer });
  assert.equal(item.kind, "pylon");
  assert.deepEqual(item.at, note.anchor);
  assert.equal(item.ground, note.ground);
  assert.deepEqual(item.faceToward, totem.faceToward);
  assert.deepEqual(item.lines, ["Exit", "Hall 4"]);
  assert.deepEqual(item.arrows, ["left", "up"]);
  assert.equal(item.cap, signCapHeight(15, hFov));
  assert.ok((item.cap as number) * focal / 15 >= 24 - 1e-9, "24 px at 1080p from where it was pinned");
  assert.equal(item.h, undefined, "2.4 m unless asked");
  assert.equal(RECIPES.pylon.build(totem).item.cap, undefined, "no camera known: the builder's default");
  assert.equal(PYLON_CAP_DEFAULT, 0.18);
  assert.equal(designOf(item as GfxItem).id, "transitEnamel");
  assert.equal(RECIPES.pylon.build({ ...totem, design: "digital" }).item.design, "digital");
  assert.deepEqual(Object.keys(RECIPES.pylon.fields).sort(), ["arrows", "at", "cap", "faceToward", "ground", "h", "lines"]);
  // a ground piece: it measures the ground, not a wall (no standoff), and has no wall span
  assert.deepEqual(RECIPES.pylon.measures, ["ground"]);
  assert.equal(RECIPES.pylon.wallSpan, undefined);
  assert.equal(RECIPES.pylon.needsText, true);
  assert.equal(RECIPES.pylon.usesLine, false);
  // a line may have no arrow in the list: fewer arrows than lines is fine
  assert.deepEqual(RECIPES.pylon.build({ ...totem, glyphs: ["right"] }).item.arrows, ["right"]);
  assert.equal("arrows" in RECIPES.pylon.build({ ...totem, glyphs: undefined }).item, false);
  assert.deepEqual(RECIPES.pylon.build({ ...totem, text: [" Exit ", "", "Hall 4"], glyphs: ["left", "none", "up"] }).item.lines, ["Exit", "Hall 4"],
    "blank lines go, and their arrows with them");
  assert.deepEqual(RECIPES.pylon.build({ ...totem, text: [" Exit ", "", "Hall 4"], glyphs: ["left", "none", "up"] }).item.arrows, ["left", "up"]);
  assert.equal(RECIPES.pylon.build({ ...totem, set: { h: 3, arrows: ["none", "none"] } }).item.h, 3);
});

test("pylon recipe stops without words or a facing, arrows past the lines or an unknown arrow, naming the piece", timeout, () => {
  assert.throws(() => RECIPES.pylon.build({ ...totem, text: [] }), /note6-pylon needs text/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, text: undefined }), /text/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, faceToward: undefined }), /faceToward/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, glyphs: ["left", "up", "right"] }), /note6-pylon has 3 arrows for 2 lines/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, glyphs: ["down"] }), /note6-pylon needs arrows from left, right, up, none, not "down"/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, text: Array(9).fill("x") }), /note6-pylon takes at most 8 lines, not 9/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, ground: NaN }), /ground/);
  assert.throws(() => RECIPES.pylon.build({ ...totem, anchor: { u: NaN, v: 1 } }), /anchor/);
});

test("pylon recipe warns when the words do not fit and leaves the piece as it is", timeout, () => {
  const viewer = { u: 2, v: 14, hFov: 70 };
  const near = { u: 2, v: 7, hFov: 70 }; // 8 m from the pin: capitals of 0.18 m
  const fits = RECIPES.pylon.build({ ...totem, viewer: near, text: ["Exit"], glyphs: ["left"] });
  assert.deepEqual(RECIPES.pylon.warn!(fits.item), []);
  const wide = RECIPES.pylon.build({ ...totem, viewer, text: ["Platform four and the river exit"], glyphs: ["left"] });
  const warnings = RECIPES.pylon.warn!(wide.item);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /wider than the 1\.4 m a pylon panel can be/);
  assert.deepEqual(warnings, pylonProblems(wide.item as unknown as PylonItem));
  assert.equal(wide.item.cap, signCapHeight(15, 70), "never resized");
  assert.deepEqual(wide.item.lines, ["Platform four and the river exit"]);
  const tall = RECIPES.pylon.build({ ...totem, viewer, text: ["a", "b", "c", "d", "e", "f", "g"], glyphs: undefined });
  assert.match(RECIPES.pylon.warn!(tall.item).join("\n"), /7 lines need [\d.]+ m of panel, this one has [\d.]+ m/);
});

const screenWall = { ...note, name: "note6-screen", at: { u: 2, v: -1, y: 1.6 }, wall, src: "note6-screen", aspect: 9 / 16 };

test("screen recipe on a wall: 0.01 m off the visible front at the pinned height, 1.6 m wide, its height from the clip", timeout, () => {
  const { item } = RECIPES.screen.build({ ...screenWall, mount: "wall" });
  assert.equal(item.kind, "screen");
  assert.equal(item.mount, "wall");
  assert.deepEqual(item.at, { u: 2, v: -0.99, y: 1.6 });
  assert.deepEqual(item.normal, wall.normal);
  assert.equal(item.w, 1.6);
  assert.equal(item.h, 0.9);
  assert.equal(item.src, "note6-screen");
  assert.equal(item.hangTo, undefined);
  assert.equal(item.wake, undefined, "it powers on at the note's time");
  assert.equal(designOf(item as GfxItem).id, "ledWall");
  assert.equal(RECIPES.screen.build({ ...screenWall, mount: undefined }).item.mount, "wall", "a measured wall is the default");
  // a square picture, a width of the user's, and a crtStack (sized by its width alone)
  assert.equal(RECIPES.screen.build({ ...screenWall, aspect: 1, set: { w: 2 } }).item.h, 2);
  assert.equal(RECIPES.screen.build({ ...screenWall, design: "crtStack" }).item.h, undefined);
  assert.equal(RECIPES.screen.build({ ...screenWall, set: { design: "crtStack" } }).item.h, undefined);
  assert.equal(RECIPES.screen.build({ ...screenWall, aspect: undefined }).item.h, undefined, "no clip read yet: the render takes the clip's");
  assert.deepEqual(Object.keys(RECIPES.screen.fields).sort(), ["at", "faceToward", "h", "hangTo", "loop", "mount", "normal", "src", "w"]);
  assert.deepEqual(RECIPES.screen.measures, ["wall", "underside"]);
  assert.equal(RECIPES.screen.needsText, false);
});

test("screen recipe hung: 0.45 m under what it hangs from, facing where it is watched", timeout, () => {
  const input = { ...note, name: "note6-screen", underside: 3.4, faceToward, mount: "hang" as const, ground: 0.05, src: "note6-screen", aspect: 9 / 16 };
  const { item } = RECIPES.screen.build(input);
  assert.equal(item.mount, "hang");
  assert.deepEqual(item.at, { u: 2, v: -1, y: 2.95 });
  assert.equal(item.hangTo, 3.4);
  assert.deepEqual(item.faceToward, faceToward);
  assert.equal(item.normal, undefined);
  assert.equal(RECIPES.screen.build({ ...input, mount: undefined }).item.mount, "hang", "no wall measured: hung");
  assert.throws(() => RECIPES.screen.build({ ...input, underside: undefined }), /nothing to hang from above 2\.00,-1\.00: choose a spot under a ceiling or beam, or use --mount wall/);
  assert.throws(() => RECIPES.screen.build({ ...input, design: "ledWall", underside: 2.4, set: { w: 4 } }),
    /note6-screen would hang down to -0\.[0-9]+ m, below the floor \(0\.05 m\): use --mount wall, a smaller w \(--set <name>\.w=<m>\) or a higher spot/);
});

test("screen recipe needs its clip and a wall to stand on, and stops on a size it cannot draw, naming the screen", timeout, () => {
  assert.throws(() => RECIPES.screen.build({ ...screenWall, src: undefined }), /note6-screen needs --src <clip or image>: the user's own footage or picture/);
  assert.throws(() => RECIPES.screen.build({ ...screenWall, mount: "wall", wall: undefined }), /note6-screen needs the wall at its point: pin a note on the wall itself/);
  assert.throws(() => RECIPES.screen.build({ ...screenWall, set: { w: 40 } }), { message: 'screen "note6-screen": w must be from 0.4 to 12 m for ledWall, not 40' });
  assert.equal(RECIPES.screen.build({ ...screenWall, set: { src: "other", loop: true } }).item.src, "other");
});

test("a screen says how wide and how high it stands, for the wall check, warns on a narrow wall and is lit from within", timeout, () => {
  for (const design of ["ledWall", "bezel", "crtStack"]) {
    const built = RECIPES.screen.build({ ...screenWall, design }).item;
    const { w, top } = RECIPES.screen.wallSpan!(built);
    assert.ok(w > 1.5 && w < 1.7, `${design}: ${w}`);
    assert.ok(top > 1.6 + 0.4 && top < 1.6 + 0.7, `${design}: ${top}`);
    assert.equal(RECIPES.screen.selfLit(design), true);
  }
  const wide = RECIPES.screen.build({ ...screenWall, set: { w: 4 } }).item;
  const span = RECIPES.screen.wallSpan!(wide);
  assert.match(wallWarnings(wall, span.w, span.top)[0], /^wider than the flat wall here \(3\.00 m\): make it narrower or move it/);
  assert.equal(wide.w, 4, "it stays as asked: a warning, never a resize");
});

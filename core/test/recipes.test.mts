import assert from "node:assert/strict";
import { test } from "node:test";
import { designOf } from "../src/gfxDesign.ts";
import type { GfxItem, PaintGround, PaintItem } from "../src/gfxPlan.ts";
import "../src/kinds/designs.ts";
import { entrySource, NOT_FROM_NOTE, RECIPES, SHARED_FIELDS } from "../src/kinds/recipes.ts";
import { signCapHeight, signSize } from "../src/kinds/signSize.ts";
import { labelSize } from "../src/kinds/labelSize.ts";
import * as neonPlan from "../src/kinds/neonPlan.ts";
import { marqueeCapPx, marqueeSpan } from "../src/kinds/marqueePlan.ts";
import { bladeCheck, bladeDefaults, bladeLettering, BLADE_H, BLADE_OUT, BLADE_PLATE_W, BLADE_W } from "../src/kinds/bladePlan.ts";
import { PYLON_CAP_DEFAULT, pylonProblems } from "../src/kinds/pylonPlan.ts";
import { boardCap, boardGrid, boardSpan } from "../src/kinds/boardPlan.ts";
import { screenSpan } from "../src/kinds/screenPlan.ts";
import type { FestoonItem, LanternItem, PylonItem } from "../src/gfxPlan.ts";
import { festoonLayout } from "../src/kinds/festoonPlan.ts";
import { LANTERN_DESIGN_IDS, lanternLayout } from "../src/kinds/lanternPlan.ts";
import { applySet, rebuildInput, wallWarnings } from "../src/gfxAdd.ts";

const timeout = { timeout: 10_000 };
const note = { name: "note1-arrow", t0: 3.5, anchor: { u: 2, v: -1 }, ground: -0.2 };
const line = { from: note.anchor, to: { u: 2, v: 3 } };
const faceToward = { u: -3, v: 2 };
// hand: the room frame's handedness, which the paint recipe reads from the project's scene when it is not given.
const strip = { ...note, name: "note2-route", line, groundImport: "note2RouteGround", hand: 1 as const };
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
  assert.deepEqual(item.along, { u: -1, v: 0 }); // across the strip, which runs along +v
});

test("paint reads across its strip toward the walker: straight points along it, right and left mirror with the room's handedness", timeout, () => {
  // The strip runs from the pin (where the walker comes from) along d; the page's top is ahead.
  const from = { u: 1, v: 2 }, to = { u: 4, v: 6 }, d = { u: 0.6, v: 0.8 };
  const paint = (hand: 1 | -1) => RECIPES.paint.build({ ...strip, name: "note2-paint", anchor: from, line: { from, to }, hand,
    glyphs: ["straight", "right", "left"] }).item as unknown as PaintItem;
  for (const hand of [1, -1] as const) {
    const { along, at } = paint(hand);
    assert.deepEqual(at, { u: 2.5, v: 4 }, "centred halfway along the strip");
    // paintLayout: the page's right is `along`, its bottom hand * perp(along) (perp(p) = (-p.v, p.u)).
    const down = { u: -hand * along.v, v: hand * along.u };
    const near = (a: { u: number; v: number }, b: { u: number; v: number }, what: string) =>
      assert.ok(Math.hypot(a.u - b.u, a.v - b.v) < 1e-9, `hand ${hand}: ${what} ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);
    near({ u: -down.u, v: -down.v }, d, "a straight glyph (the page's top) points");
    near(down, { u: -d.u, v: -d.v }, "the page's bottom (toward the walker) points");
    near(along, { u: -hand * d.v, v: hand * d.u }, "the reading direction (where a right glyph points) is");
  }
  // In the room frame the two handednesses mirror each other: the same strip reads the other way round.
  const right = paint(1).along, left = paint(-1).along;
  assert.deepEqual({ u: right.u + left.u, v: right.v + left.v }, { u: 0, v: 0 });
  assert.throws(() => RECIPES.paint.build({ ...strip, glyphs: ["left"], hand: 0 as unknown as 1 }), /handedness/);
});

test("paint with no hand is refused, naming `hand`: the recipe loads no room of its own", timeout, () => {
  // gfx-add passes the room's handedness; the recipe never loads src/gfxPlan.ts (CI's Node 22 cannot require a .ts)
  const { hand: _, ...input } = { ...strip, name: "note2-paint", text: ["EXIT"] };
  assert.throws(() => RECIPES.paint.build(input), (error: Error) => {
    assert.equal(error.message, "note2-paint needs the room's handedness: pass hand (1 or -1), roomHand() of src/gfxPlan.ts, "
      + "as gfx-add does");
    assert.equal(error.cause, undefined, "nothing was loaded");
    return true;
  });
});

test("paint lettering longer along the walk than its strip warns with both lengths and the capitals that fit, and stays as built", timeout, () => {
  // EXIT over a straight glyph: two rows, 1.6 + 1.45 x 1.6 = 3.92 m along the walk; a level change cut the Chambers
  // Street strip to 2.45 m.
  const from = { u: 0, v: 0 }, cut = { from, to: { u: 0, v: 2.45 } };
  const input = { ...strip, name: "note2-paint", anchor: from, line: cut, text: ["EXIT"], glyphs: ["straight"] };
  const { item } = RECIPES.paint.build(input);
  assert.deepEqual(RECIPES.paint.warn!(item, input), ["the lettering runs 3.92 m along the walk, past the ends of its 2.45 m "
    + "strip: offer capitals of 1 m (--set note2-paint.cap=1), fewer lines or a longer strip"]); // 1.6 x 2.45 / 3.92
  assert.equal(item.cap, undefined, "not resized");
  // the capitals it offers fit, and so does a strip as long as the lettering
  const small = { ...input, set: { cap: 1 } };
  assert.deepEqual(RECIPES.paint.warn!(RECIPES.paint.build(small).item, small), []);
  const long = { ...input, line: { from, to: { u: 0, v: 3.92 } } };
  assert.deepEqual(RECIPES.paint.warn!(RECIPES.paint.build(long).item, long), []);
  // EXIT alone is one row, 1.6 m along the strip: its 5.38 m across the walk is the lane gfx-add measures, not a fault
  const words = { ...input, glyphs: undefined };
  assert.deepEqual(RECIPES.paint.warn!(RECIPES.paint.build(words).item, words), []);
  // one row of glyphs has no lines to drop
  const arrows = { ...input, text: undefined, glyphs: ["left"], line: { from, to: { u: 0, v: 1.2 } } };
  assert.deepEqual(RECIPES.paint.warn!(RECIPES.paint.build(arrows).item, arrows), ["the lettering runs 1.60 m along the walk, past "
    + "the ends of its 1.20 m strip: offer capitals of 1.2 m (--set note2-paint.cap=1.2) or a longer strip"]);
});

test("--fields route and arrow give their defaults, and say gfx-add measures a route's ground", timeout, () => {
  // src/gfxPlan.ts routeDefaults; the arrow recipe's 1.3 m
  const route = RECIPES.route.fields;
  for (const [field, value] of [["s0", "0"], ["width", "1.2"], ["arrowLen", "3.3"], ["arrowW", "3.4"], ["draw", "2.1"], ["flow", "1.6"], ["dot", "0.9"]]) {
    assert.match(route[field], new RegExp(`Defaults to ${value.replace(".", "\\.")}\\b`), field);
  }
  assert.match(route.lane, /Defaults to the width; a note's paintedLane gets 0\.5\b/);
  assert.match(route.ground, /gfx-add measures it/);
  assert.doesNotMatch(route.ground, /--name crossing/);
  assert.match(RECIPES.arrow.fields.at, /1\.3 m over the measured ground/);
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
    assert.equal(recipe.selfLit(undefined), recipe.kind === "neon" || recipe.kind === "marquee" || recipe.kind === "screen" || recipe.kind === "festoon" || recipe.kind === "lantern"); // set dressing's, a neon's, a marquee's or a screen's first design lights the scan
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
    if (recipe.kind === "label" || recipe.kind === "ticker" || recipe.kind === "festoon") continue; // built on the clicked points themselves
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
  assert.deepEqual(Object.keys(RECIPES.sign.fields).sort(), ["at", "color", "h", "hangTo", "rods", "text", "w"]);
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

test("label recipe refuses a post or placard when saved with unmeasured ground, while legacy entries without the flag still work", timeout, () => {
  const unmeasured = { ...pin, design: "callout", groundUnmeasured: true } as Parameters<typeof RECIPES.label.build>[0];
  assert.equal(RECIPES.label.build(unmeasured).item.post, undefined, "callout without a post still builds");
  for (const change of [
    { design: "placard" },
    { set: { design: "placard" } },
    { post: true },
    { set: { post: { floor: 0.2 } } },
  ]) {
    assert.throws(() => RECIPES.label.build({ ...unmeasured, ...change }), /no measured ground.*--ground/);
  }
  // Saved pieces without the flag behave as before.
  assert.deepEqual(RECIPES.label.build({ ...pin, design: "callout", set: { design: "placard" } }).item.post, { floor: note.ground });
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

test("marquee sizes its capitals to read from where it is read: never under 0.6 m, at most 2 m, warning when they come out small", timeout, () => {
  const hFov = 70;
  const input = { ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"], viewer: { u: 2, v: 39, hFov } };
  const built = RECIPES.marquee.build(input);
  assert.ok(marqueeCapPx(0.6, 40, hFov) < 24);
  const cap = built.item.cap as number;
  assert.ok(cap > 0.6 && marqueeCapPx(cap, 40, hFov) >= 24 - 1e-9 && marqueeCapPx(cap, 40, hFov) < 25, `${cap}`);
  assert.deepEqual(RECIPES.marquee.warn!(built.item, input), [], "it reads");
  assert.equal(RECIPES.marquee.build({ ...input, viewer: { u: 2, v: 4, hFov } }).item.cap, undefined, "near: the default, not written");
  // capitals the user set smaller warn, with the height that reads
  const small = RECIPES.marquee.build({ ...input, set: { cap: 0.6 } });
  const [warning] = RECIPES.marquee.warn!(small.item, input);
  assert.match(warning, /^capitals 0\.60 m tall come to about 2\d px on a 1920x1080 frame from 40\.0 m \(24 px is the least\): /);
  assert.match(warning, /--set note4-marquee\.cap=0\.\d\d or pin the note nearer$/);
  assert.deepEqual(RECIPES.marquee.warn!(small.item), [], "no camera, no warning");
  // past 2 m they stop at 2 m and say so
  const far = { ...input, viewer: { u: 2, v: -1, hFov, read: 200 } };
  const huge = RECIPES.marquee.build(far);
  assert.equal(huge.item.cap, 2);
  assert.match(RECIPES.marquee.warn!(huge.item, far).join("\n"), /capitals 2\.00 m tall come to about \d+ px .*from 200\.0 m.*2 m at most.*pin the note nearer/);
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
  assert.deepEqual(Object.keys(RECIPES.blade.fields).sort(), ["at", "color", "h", "normal", "out", "sub", "swing", "text", "w"]);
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
  assert.deepEqual(RECIPES.ticker.measures, ["midspan", "ends"]); // the wall at each end, for a corner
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
  assert.deepEqual(Object.keys(RECIPES.board.fields).sort(), ["at", "cols", "faceToward", "hangTo", "message", "mount", "normal", "rows", "scale"]);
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
  assert.throws(() => RECIPES.board.build({ ...input, design: "discWall", underside: 2.4, set: { rows: 32 } }),
    /note4-board would hang down to -0\.18 m, below the floor \(0\.05 m\): use --mount wall, fewer rows \(--set <name>\.rows=N\) or a higher spot/);
  assert.equal(RECIPES.board.build({ ...input, design: "discWall", underside: 2.4, set: { rows: 8 }, ground: -1 }).item.rows, 8);
});

test("board recipe stops without text, without its wall, or with a message too long, naming the board", timeout, () => {
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], mount: "wall" as const };
  assert.throws(() => RECIPES.board.build({ ...input, text: undefined }), /note4-board needs text/);
  assert.throws(() => RECIPES.board.build({ ...input, text: ["  "] }), /note4-board needs text/);
  assert.throws(() => RECIPES.board.build({ ...input, wall: undefined }), /note4-board needs the wall at its point/);
  // with no cols a board widens to its longest line, up to 128 columns
  assert.throws(() => RECIPES.board.build({ ...input, text: ["Departures today, all of them"] }), { message: 'board "note4-board": line 1 has 29 characters, the board fits 21' });
  assert.throws(() => RECIPES.board.build({ ...input, text: ["Departures today"], set: { cols: 56 } }), { message: 'board "note4-board": line 1 has 16 characters, the board fits 9' });
  assert.throws(() => RECIPES.board.build({ ...input, design: "splitFlap", text: ["A destination far too long for it"], set: { cols: 20 } }),
    { message: 'board "note4-board": line 1 has 33 characters, the board fits 20' });
  assert.throws(() => RECIPES.board.build({ ...input, text: ["a", "b", "c"] }), /board "note4-board": 3 lines need 21 rows, the board has 14/);
  assert.deepEqual(RECIPES.board.build({ ...input, text: ["NINE CHAR"] }).item.message, ["NINE CHAR"]);
  // --set <name>.mount=hang asks for the other mount
  assert.throws(() => RECIPES.board.build({ ...input, set: { mount: "hang" } }), /nothing to hang from above/);
  assert.equal(RECIPES.board.build({ ...input, underside: 3.4, faceToward, ground: 0.05, set: { mount: "hang" } }).item.mount, "hang");
});

test("a board says how wide and how high it stands, for the wall check, and no design is lit from within", timeout, () => {
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], mount: "wall" as const };
  for (const [design, w, h] of [["flipDot", 2.0, 0.55], ["splitFlap", 1.4, 0.16], ["discWall", 4.2, 2.1]] as const) {
    const built = RECIPES.board.build({ ...input, design }).item; // one line: one row of flaps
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

test("a board the walk never surely comes within 6 m of flips at t0 and says so; one it comes near flips as it comes", timeout, () => {
  // nearest: how near the walk comes to the note's pin from t0 on (gfx-add measures it on the walk).
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], mount: "wall" as const };
  const far = { ...input, nearest: 9 };
  const { item } = RECIPES.board.build(far);
  assert.equal(item.wake, undefined, "no wake that never happens");
  assert.equal(item.t0, note.t0);
  assert.ok(RECIPES.board.warn!(item, far).some(line =>
    /after t0 the walk comes no nearer than 9\.00 m to the pin, so a 6 m wake might never happen: it flips at t0 \(3\.5 s\)/.test(line)));
  for (const nearest of [4, 5.98, undefined]) { // undefined: the review Library, or an input made by hand
    const near = { ...input, ...(nearest === undefined ? {} : { nearest }) };
    const built = RECIPES.board.build(near).item;
    assert.deepEqual(built.wake, { within: 6 }, `nearest ${nearest}`);
    assert.ok(!RECIPES.board.warn!(built, near).some(line => /flips at t0/.test(line)), `nearest ${nearest}`);
  }
  // The board stands 0.01 m off the pin (wall.at is the pin here): at 5.995 m from the pin the walk may pass 6.005 m
  // from the board, where resolveGfx measures the wake, so it is not written.
  assert.equal(RECIPES.board.build({ ...input, nearest: 5.995 }).item.wake, undefined);
  const hung = { ...note, name: "note4-board", underside: 3.4, faceToward, text: ["Gate 7"], mount: "hang" as const, ground: 0.05, nearest: 12 };
  assert.equal(RECIPES.board.build(hung).item.wake, undefined);
  assert.deepEqual(RECIPES.board.build({ ...far, set: { wake: { inView: true } } }).item.wake, { inView: true }, "--set still sets one");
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
  assert.deepEqual(Object.keys(RECIPES.pylon.fields).sort(), ["arrows", "at", "cap", "color", "faceToward", "ground", "h", "lines"]);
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

// ------------------------------------------------------------------------------------- lettering sized to read
// gfx-add measures how far each piece is read from on the walk (the farthest the camera is while it is finished and wholly
// in frame, where the check judges its capitals) and passes it as viewer.read; the recipes size the lettering from it.
const lens = 70, focalAt = (width = 1920) => width / 2 / Math.tan(lens / 2 * Math.PI / 180);
const pxOf = (cap: number, distance: number, width = 1920) => cap * focalAt(width) / distance;
const readFrom = (read: number, width?: number) => ({ u: 2, v: -1, hFov: lens, read, ...(width && { width }) }); // the camera on the pin: only `read` can size it
const wallAt = { ...wall, at: { u: 2, v: -1, y: 2.6 } };
const capOf = {
  sign: (it: Record<string, unknown>) => (it.h as number) * 0.3,
  label: (it: Record<string, unknown>) => (it.h as number) * (it.sub ? 0.25 : 0.32),
  blade: (it: Record<string, unknown>) => bladeLettering(it as never, ((it.design as string) ?? "enamelShop") as never).cap,
  pylon: (it: Record<string, unknown>) => (it.cap as number | undefined) ?? PYLON_CAP_DEFAULT,
  marquee: (it: Record<string, unknown>) => (it.cap as number | undefined) ?? 0.6,
  board: (it: Record<string, unknown>) => boardCap(it as never),
};
const reading = {
  sign: { ...note, name: "note3-sign", underside: 3.6, faceToward, text: ["Exit"] },
  label: { ...pin, text: ["Column 7"] },
  labelSub: { ...pin },
  placard: { ...pin, design: "placard" },
  blade: { ...note, name: "note4-blade", at: wallAt.at, wall: wallAt, text: ["Bar"] },
  pylon: { ...totem, text: ["Exit"], glyphs: ["left"] },
  marquee: { ...note, name: "note4-marquee", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Open"] },
  splitFlap: { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], design: "splitFlap", mount: "wall" as const },
  flipDot: { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, text: ["Gate 7"], design: "flipDot", mount: "wall" as const },
};
const kindOf = (key: string) => (key.startsWith("label") || key === "placard" ? "label" : key === "splitFlap" || key === "flipDot" ? "board" : key) as keyof typeof capOf;

test("a measured reading distance sizes the lettering in place of the note's camera, for every kind that reads", timeout, () => {
  for (const [key, input] of Object.entries(reading)) {
    const kind = kindOf(key), d = key === "marquee" ? 40 : 15; // a marquee's 0.6 m capitals read from 15 m already
    const at = RECIPES[kind].build(input as never).item;
    const near = capOf[kind](at), far = capOf[kind](RECIPES[kind].build({ ...input, viewer: readFrom(d) } as never).item);
    assert.ok(pxOf(far, d) >= 24 - 0.1, `${key}: ${pxOf(far, d).toFixed(1)} px from ${d} m`);
    assert.ok(far > near, `${key}: ${far} > ${near}`);
    // the same from where the note was pinned when nothing was measured on the walk (a label's plate stands 0.5 m nearer it)
    const pinned = RECIPES[kind].build({ ...input, viewer: { u: 2, v: d - 1, hFov: lens } } as never).item;
    assert.ok(pxOf(capOf[kind](pinned), d - 0.5) >= 24 - 0.1, `${key}: from the note's camera`);
    // up close it keeps its own size
    assert.equal(capOf[kind](RECIPES[kind].build({ ...input, viewer: readFrom(1) } as never).item), near, `${key}: near`);
    // none of them warns when it reads
    assert.deepEqual((RECIPES[kind].warn?.(RECIPES[kind].build({ ...input, viewer: readFrom(8) } as never).item, { ...input, viewer: readFrom(8) } as never) ?? [])
      .filter(line => /px/.test(line)), [], key);
  }
  // a frame 1080 px wide (a vertical film) needs capitals 16/9 as tall for the same 24 px
  const wide = capOf.sign(RECIPES.sign.build({ ...reading.sign, viewer: readFrom(11) }).item);
  const tall = capOf.sign(RECIPES.sign.build({ ...reading.sign, viewer: readFrom(11, 1080) }).item);
  assert.ok(Math.abs(pxOf(tall, 11, 1080) - 24) < 0.1 && tall > wide * 1.7, `${wide} ${tall}`);
  // a pylon's capitals are the sign's, and a board's scale is written only when it grows
  assert.equal(RECIPES.pylon.build({ ...totem, viewer: readFrom(15) }).item.cap, signCapHeight(15, lens));
  assert.equal(RECIPES.board.build(reading.splitFlap).item.scale, undefined);
  assert.equal(RECIPES.board.build({ ...reading.splitFlap, design: "discWall", viewer: readFrom(15) }).item.scale, undefined, "a disc wall's words read already");
});

test("each kind keeps its largest lettering and says so when that still comes to under 24 px where it is read", timeout, () => {
  const most: Record<string, RegExp> = {
    sign: /0\.35 m at most/, label: /0\.35 m at most/, labelSub: /0\.35 m at most/, placard: /0\.35 m at most/,
    blade: /1\.4 m wide at most/, pylon: /0\.35 m at most/, marquee: /2 m at most/, splitFlap: /0\.35 m at most/, flipDot: /0\.35 m at most/,
  };
  for (const [key, input] of Object.entries(reading)) {
    const kind = kindOf(key), d = key === "marquee" ? 200 : 60;
    const far = { ...input, viewer: readFrom(d), ...(key === "blade" && { text: ["Dispensing chemist"] }) };
    const item = RECIPES[kind].build(far as never).item;
    const warnings = RECIPES[kind].warn!(item, far as never).join("\n");
    const px = Math.round(pxOf(capOf[kind](item), d));
    assert.ok(px < 24, `${key}: ${px} px`);
    assert.match(warnings, new RegExp(`capitals [\\d.]+ m tall come to about ${px} px .*from ${d}\\.0 m`), `${key}: ${warnings}`);
    assert.match(warnings, most[key], `${key}: ${warnings}`);
    assert.match(warnings, /pin the note nearer/, key);
  }
  // a sign at its largest: 0.35 m capitals on a plate of 1.17 m
  const sign = RECIPES.sign.build({ ...reading.sign, viewer: readFrom(60) }).item;
  assert.ok(Math.abs(capOf.sign(sign) - 0.35) < 0.002);
  // a board at its largest: capitals of 0.35 m
  assert.ok(Math.abs(boardCap(RECIPES.board.build({ ...reading.splitFlap, viewer: readFrom(60) }).item as never) - 0.35) < 0.002);
});

test("a hung board grows no lower than 2.1 m over the floor under it, and says so", timeout, () => {
  // review minor 10: grown to read, a split-flap board reached the floor; a walker passes beneath a hung board
  const hung = { ...note, name: "note4-board", underside: 4.5, faceToward, text: ["Gate 7", "On time", "Boarding"], design: "splitFlap",
    mount: "hang" as const, ground: 0.05 };
  const far = { ...hung, viewer: readFrom(40) };
  const item = RECIPES.board.build(far).item;
  const bottom = 4.5 - 0.45 - boardSpan(item as never).h;
  assert.ok(bottom >= 0.05 + 2.1 - 1e-9 && bottom < 0.05 + 2.1 + 0.01, `${bottom}`);
  assert.ok((item.scale as number) > 2 && boardCap(item as never) < 0.35, `${item.scale}`);
  assert.match(RECIPES.board.warn!(item, far).join("\n"),
    /come to about \d+ px .*hung here, any larger it would hang lower than 2\.1 m over the floor: pin the note nearer the walk, or pin it under something higher, or use --mount wall/);
  // under a 2.5 m ceiling it cannot keep 2.1 m at its own size: it does not grow, and says where its bottom is
  const low = { ...hung, underside: 2.5, viewer: readFrom(40) };
  const under = RECIPES.board.build(low).item;
  assert.equal(under.scale, undefined);
  const lowest = 2.5 - 0.45 - boardSpan(under as never).h - 0.05;
  assert.ok(RECIPES.board.warn!(under, low).includes(`hung here its bottom is ${lowest.toFixed(2)} m over the floor, under the 2.1 m a walker `
    + "passes beneath: pin it under something higher, or use --mount wall"), RECIPES.board.warn!(under, low).join("\n"));
  // with room to grow and read, neither line
  const near = { ...hung, viewer: readFrom(8) };
  assert.deepEqual(RECIPES.board.warn!(RECIPES.board.build(near).item, near).filter(line => /2\.1 m/.test(line)), []);
});

test("a split-flap note gets a row for each line, its flaps sized to read", timeout, () => {
  const one = RECIPES.board.build({ ...reading.splitFlap, viewer: readFrom(15) }).item;
  assert.equal(boardGrid(one as never).rows, 1);
  assert.equal(one.rows, undefined, "the default, not written");
  assert.ok(pxOf(boardCap(one as never), 15) >= 24 - 0.1);
  const three = RECIPES.board.build({ ...reading.splitFlap, text: ["Gate 7", "On time", "Boarding"] }).item;
  assert.equal(boardGrid(three as never).rows, 3);
});

// ------------------------------------------------------------------------------------- a ticker round a corner
// Two pins on two faces of a pillar's corner: face 1 is the plane u = 0 facing +u, face 2 the plane v = 0 facing +v, the
// pillar where u < 0 and v < 0. The walker stands out at (4, 4).
const fit = (at: { u: number; v: number; y: number }, normal: { u: number; v: number }) =>
  ({ at, normal, along: { u: normal.v, v: -normal.u }, ground: 0, width: 0.6, top: 4, rms: 0.01 });
const corner = { ...note, name: "note5-ticker", text: ["Main hall"], faceToward: { u: 4, v: 4 },
  at: { u: 0, v: -0.8, y: 2.4 }, end: { u: -0.8, v: 0, y: 2.4 } };
const onFaces = { ...corner, wall: fit(corner.at, { u: 1, v: 0 }), endWall: fit(corner.end, { u: 0, v: 1 }) };
/** The housing's footprint, from the item: its LEDs on the line from-to, `back` behind them, `rim` past each end. */
const housing = (it: Record<string, unknown>, back: number, rim: number) => {
  const from = it.from as { u: number; v: number }, to = it.to as { u: number; v: number };
  const len = Math.hypot(to.u - from.u, to.v - from.v), d = { u: (to.u - from.u) / len, v: (to.v - from.v) / len };
  const mid = { u: (from.u + to.u) / 2, v: (from.v + to.v) / 2 };
  let n = { u: -d.v, v: d.u };
  const face = it.faceToward as { u: number; v: number };
  if (n.u * (face.u - mid.u) + n.v * (face.v - mid.v) < 0) n = { u: -n.u, v: -n.v };
  const points: { u: number; v: number }[] = [];
  for (let s = -len / 2 - rim; s <= len / 2 + rim + 1e-9; s += (len + 2 * rim) / 200) {
    for (const t of [0, back / 2, back]) points.push({ u: mid.u + s * d.u - t * n.u, v: mid.v + s * d.v - t * n.v });
  }
  return points;
};

/** The --set values a ticker's corner warning offers (ruling R23: it stays at its pins until the user moves it). */
const offered = (warning: string) => Object.fromEntries([...warning.matchAll(/--set '[\w-]+\.(from|to)=(\{[^']+\})'/g)]
  .map(m => [m[1], JSON.parse(m[2]) as { u: number; v: number }]));

test("a ticker pinned on two faces of a corner stays at its pins and offers the --set that stands it 0.08 m clear of each", timeout, () => {
  const { item } = RECIPES.ticker.build(onFaces);
  assert.deepEqual([item.from, item.to], [{ u: 0, v: -0.8 }, { u: -0.8, v: 0 }], "ruling R23: no move it was not asked for");
  const [warning, ...more] = RECIPES.ticker.warn!(item, onFaces).filter(line => /corner/.test(line));
  assert.deepEqual(more, []);
  assert.match(warning, /^the two notes are on faces 90 degrees apart \(a corner\): the band's housing cuts into the corner or comes within 0\.08 m of a face\. To clear both faces by 0\.08 m, move it (\d+\.\d\d) m out: --set 'note5-ticker\.from=\{[^']+\}' --set 'note5-ticker\.to=\{[^']+\}'\. Or pin both notes on one face$/);
  // what it offers: both ends moved alike along the faces' bisector, by the distance it gives, out of the pillar by
  // 0.08 m everywhere and only just
  const { from, to } = offered(warning);
  const shift = { u: from.u - corner.at.u, v: from.v - corner.at.v };
  assert.ok(Math.abs(shift.u - shift.v) < 1e-6 && shift.u > 0, JSON.stringify(shift));
  assert.ok(Math.abs(to.u - corner.end.u - shift.u) < 1e-6 && Math.abs(to.v - corner.end.v - shift.v) < 1e-6);
  assert.equal(Math.hypot(shift.u, shift.v).toFixed(2), /move it (\d+\.\d\d) m out/.exec(warning)![1]);
  const moved = { ...onFaces, set: { from, to } };
  const clear = housing(RECIPES.ticker.build(moved).item, 0.124, 0.04).map(p => Math.max(p.u, p.v));
  assert.ok(Math.min(...clear) >= 0.08 - 1e-6 && Math.min(...clear) < 0.09, `${Math.min(...clear)}`);
  // once moved there it says nothing more
  assert.equal(RECIPES.ticker.warn!(RECIPES.ticker.build(moved).item, moved).some(line => /corner/.test(line)), false);
  // a slimmer newsCrawl housing needs less
  const newsInput = { ...onFaces, design: "newsCrawl" };
  const news = offered(RECIPES.ticker.warn!(RECIPES.ticker.build(newsInput).item, newsInput).find(line => /corner/.test(line))!);
  assert.ok(news.from.u < from.u);
  const newsMoved = { ...newsInput, set: { from: news.from, to: news.to } };
  assert.ok(Math.min(...housing(RECIPES.ticker.build(newsMoved).item, 0.079, 0.05).map(p => Math.max(p.u, p.v))) >= 0.08 - 1e-6);
  // faces 30 degrees apart or less are one run: nothing to say
  const gentle = { ...onFaces, endWall: fit(corner.end, { u: Math.cos(Math.PI / 6), v: Math.sin(Math.PI / 6) }) };
  assert.deepEqual(RECIPES.ticker.build(gentle).item.from, { u: 0, v: -0.8 });
  assert.equal(RECIPES.ticker.warn!(RECIPES.ticker.build(gentle).item, gentle).some(line => /corner/.test(line)), false);
  assert.deepEqual(RECIPES.ticker.build(corner).item.from, { u: 0, v: -0.8 }, "no walls measured");
  assert.equal(RECIPES.ticker.warn!(RECIPES.ticker.build(corner).item, corner).some(line => /corner/.test(line)), false);
  assert.deepEqual(RECIPES.ticker.build({ ...onFaces, endWall: undefined }).item.from, { u: 0, v: -0.8 }, "one wall is not a corner");
});

test("a ticker pinned on the two walls of an inside corner stays at its pins and offers the move that clears both", timeout, () => {
  // the walls u = 0 (facing +u) and v = 0 (facing +v) meet at an inside corner; the room is where u > 0 and v > 0
  const inside = { ...corner, at: { u: 0, v: 1.2, y: 2.4 }, end: { u: 1.2, v: 0, y: 2.4 } };
  const input = { ...inside, wall: fit(inside.at, { u: 1, v: 0 }), endWall: fit(inside.end, { u: 0, v: 1 }) };
  const { item } = RECIPES.ticker.build(input);
  assert.deepEqual([item.from, item.to], [{ u: 0, v: 1.2 }, { u: 1.2, v: 0 }]);
  const warning = RECIPES.ticker.warn!(item, input).find(line => /corner/.test(line))!;
  assert.match(warning, /faces 90 degrees apart \(a corner\)/);
  const moved = { ...input, set: offered(warning) };
  const clear = housing(RECIPES.ticker.build(moved).item, 0.124, 0.04).map(p => Math.min(p.u, p.v));
  assert.ok(Math.min(...clear) >= 0.08 - 1e-6 && Math.min(...clear) < 0.09, `${Math.min(...clear)}`);
  assert.equal(RECIPES.ticker.warn!(RECIPES.ticker.build(moved).item, moved).some(line => /corner/.test(line)), false);
  // two faces turned away from each other (the two sides of a thin wall) cannot carry one band
  assert.throws(() => RECIPES.ticker.build({ ...input, endWall: fit(inside.end, { u: -1, v: 0 }) }),
    /note5-ticker: the two notes are on faces 180 degrees apart: pin both on the same side/);
});

// ------------------------------------------------------------------------------------- hung signs and screens keep 2.1 m
test("a hung sign grows no lower than 2.1 m over the floor, and says so", timeout, () => {
  // round 4: a sign sized to read from far off hung with its underside at about eye height
  const hung = { ...note, name: "note3-sign", underside: 3.4, ground: 0, faceToward, text: ["Exit"] };
  const far = { ...hung, viewer: readFrom(40) };
  const item = RECIPES.sign.build(far).item;
  const bottom = 3.4 - 0.45 - (item.h as number);
  assert.ok(bottom >= 2.1 - 1e-9 && bottom < 2.1 + 0.01, `${bottom}`);
  assert.match(RECIPES.sign.warn!(item, far).join("\n"),
    /hung here, any larger it would hang lower than 2\.1 m over the floor: pin the note nearer the walk, or pin it under something higher/);
  // under a 2.9 m underside even the default 0.6 m plate hangs lower: it keeps that plate and says where its bottom is
  const low = { ...hung, underside: 2.9 };
  const under = RECIPES.sign.build(low).item;
  assert.equal(under.h, 0.6);
  assert.ok(RECIPES.sign.warn!(under, low).includes("hung here its bottom is 1.85 m over the floor, under the 2.1 m a walker passes "
    + "beneath: pin it under something higher"), RECIPES.sign.warn!(under, low).join("\n"));
  // with room, neither line
  const near = { ...hung, viewer: readFrom(6) };
  assert.deepEqual(RECIPES.sign.warn!(RECIPES.sign.build(near).item, near).filter(line => /2\.1 m/.test(line)), []);
});

test("a hung screen narrows until its bottom is 2.1 m over the floor, and says so; one that cannot fit keeps its size and says where", timeout, () => {
  // round 4: a 1.6 m LED wall hung from 2.45 m with its bottom at about 1.1 m across the turnstiles
  const hung = { ...note, name: "note6-screen", underside: 3.4, ground: 0.05, faceToward, mount: "hang" as const, src: "note6-screen", aspect: 9 / 16 };
  for (const design of ["ledWall", "bezel", "crtStack"]) {
    const input = { ...hung, design };
    const item = RECIPES.screen.build(input).item;
    const bottom = 3.4 - 0.45 - screenSpan(item as never, 9 / 16).h;
    assert.ok(bottom >= 0.05 + 2.1 - 1e-9, `${design} ${bottom}`);
    assert.ok((item.w as number) < 1.6, `${design} ${item.w}`);
    assert.ok(RECIPES.screen.warn!(item, input).some(line => line.startsWith(`narrowed to ${item.w} m wide so its bottom stays 2.1 m over the floor`)),
      RECIPES.screen.warn!(item, input).join("\n"));
  }
  // with room it stays 1.6 m wide and says nothing about it
  const tall = { ...hung, underside: 4.5 };
  const roomy = RECIPES.screen.build(tall).item;
  assert.equal(roomy.w, 1.6);
  assert.deepEqual(RECIPES.screen.warn!(roomy, tall).filter(line => /2\.1 m/.test(line)), []);
  // under 2.45 m nothing fits: it keeps 1.6 m and says where its bottom is
  const low = { ...hung, underside: 2.45, ground: 0.02 };
  const under = RECIPES.screen.build(low).item;
  assert.equal(under.w, 1.6);
  const lowest = 2.45 - 0.45 - screenSpan(under as never, 9 / 16).h - 0.02;
  assert.ok(RECIPES.screen.warn!(under, low).includes(`hung here its bottom is ${lowest.toFixed(2)} m over the floor, under the 2.1 m a walker `
    + "passes beneath: pin it under something higher, or use --mount wall"), RECIPES.screen.warn!(under, low).join("\n"));
  // the user's own w stays, and warns the same way
  const set = { ...hung, set: { w: 1.6 } };
  assert.equal(RECIPES.screen.build(set).item.w, 1.6);
  assert.ok(RECIPES.screen.warn!(RECIPES.screen.build(set).item, set).some(line => /under the 2\.1 m a walker passes beneath/.test(line)));
});

// ------------------------------------------------------------------------------------- board defaults
test("with no cols a board fits its longest line: UPTOWN 2 MIN on a dot board, a long destination on a split-flap one", timeout, () => {
  // round 4: "UPTOWN 2 MIN" (12 characters) was refused against a flipDot's 9-character default
  const input = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, mount: "wall" as const };
  const dots = RECIPES.board.build({ ...input, text: ["UPTOWN 2 MIN"] }).item;
  assert.equal(dots.cols, 71);
  assert.equal(boardGrid(dots as never).rows, 14);
  const flaps = RECIPES.board.build({ ...input, design: "splitFlap", text: ["Gate 7", "A destination far too long"] }).item;
  assert.equal(flaps.cols, 26);
  const discs = RECIPES.board.build({ ...input, design: "discWall", text: ["UPTOWN 2 MIN"] }).item;
  assert.equal(discs.cols, 71);
  // what the default holds keeps the default, unwritten
  assert.equal(RECIPES.board.build({ ...input, text: ["NINE CHAR"] }).item.cols, undefined);
  assert.equal(RECIPES.board.build({ ...input, design: "splitFlap", text: ["Gate 7"] }).item.cols, undefined);
  // a shape is not lettering
  assert.equal(RECIPES.board.build({ ...input, text: ["shape: heart"] }).item.cols, undefined);
});

test("a hung disc wall takes its rows from the drop under the hang, to 2.1 m over the floor, and never reaches below it", timeout, () => {
  // round 4: under a 2.45 m underside the 32-row default reached -0.13 m, below the floor
  const hung = { ...note, name: "note4-board", faceToward, text: ["UPTOWN"], design: "discWall", mount: "hang" as const, ground: 0.02 };
  const low = { ...hung, underside: 2.45 };
  const item = RECIPES.board.build(low).item;
  assert.equal(item.rows, 7, "the lettering's seven rows: less would not fit it");
  const bottom = 2.45 - 0.45 - boardSpan(item as never).h;
  assert.ok(bottom > 0.02, `${bottom}`);
  assert.ok(RECIPES.board.warn!(item, low).some(line => /^hung here its bottom is 1\.45 m over the floor, under the 2\.1 m/.test(line)),
    RECIPES.board.warn!(item, low).join("\n"));
  // with a drop, as many rows as keep 2.1 m, to the 32 of the default
  const mid = { ...hung, underside: 4.5 };
  const rows = RECIPES.board.build(mid).item;
  assert.equal(rows.rows, 28);
  const over = 4.5 - 0.45 - boardSpan(rows as never).h - 0.02;
  assert.ok(over >= 2.1 - 1e-9 && over < 2.1 + 0.064, `${over}`);
  assert.equal(RECIPES.board.build({ ...hung, underside: 7 }).item.rows, undefined, "the default, unwritten");
  // the user's rows stay
  assert.equal(RECIPES.board.build({ ...mid, set: { rows: 32 } }).item.rows, 32);
  // on a wall, the default
  assert.equal(RECIPES.board.build({ ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall, mount: "wall" as const,
    text: ["UPTOWN"], design: "discWall" }).item.rows, undefined);
});

// ------------------------------------------------------------------------------------- a saved entry keeps its size
test("a saved hung screen or disc wall rebuilt by --set keeps its size and only warns; a first write fixes what it chose", timeout, () => {
  // review r4, Important 1: a --set of loop narrowed a saved 1.6 m screen; any --set took a saved disc wall to 21 rows
  const screen = { ...note, name: "note6-screen", underside: 3.4, ground: 0.05, faceToward, mount: "hang" as const, src: "note6-screen", aspect: 1 };
  const old = { ...screen, set: { loop: true }, rebuild: true as const }; // saved before the 2.1 m rule: no sized
  const kept = RECIPES.screen.build(old).item;
  assert.equal(kept.w, 1.6);
  assert.equal(kept.loop, true);
  assert.ok(RECIPES.screen.warn!(kept, old).some(line => /^hung here its bottom is [\d.]+ m over the floor, under the 2\.1 m/.test(line)));
  assert.ok(!RECIPES.screen.warn!(kept, old).some(line => /narrowed/.test(line)));
  // first written it narrows, and says what a rebuild keeps
  const first = RECIPES.screen.build(screen).item;
  assert.ok((first.w as number) < 1.6);
  const sized = RECIPES.screen.sized!(first, screen);
  assert.deepEqual(sized, { w: first.w });
  const savedScreen = { ...screen, sized };
  const bezel = rebuildInput(RECIPES.screen, savedScreen, applySet(savedScreen, "design", "bezel"));
  assert.equal(RECIPES.screen.build(bezel).item.w, first.w, "a new housing keeps the fitted picture width");
  assert.equal(RECIPES.screen.build({ ...screen, sized, set: { loop: true }, rebuild: true }).item.w, first.w);
  assert.equal(RECIPES.screen.sized!(RECIPES.screen.build({ ...screen, underside: 6 }).item, { ...screen, underside: 6 }), undefined);

  const disc = { ...note, name: "note4-board", faceToward, text: ["UPTOWN"], design: "discWall", mount: "hang" as const, ground: 0.02, underside: 4 };
  const saved = { ...disc, set: { t0: 5 }, rebuild: true as const };
  const wall = RECIPES.board.build(saved).item;
  assert.equal(wall.rows, undefined, "its saved 32 rows");
  assert.equal(boardGrid(wall as never).rows, 32);
  assert.ok(RECIPES.board.warn!(wall, saved).some(line => /^hung here its bottom is 1\.40 m over the floor/.test(line)), RECIPES.board.warn!(wall, saved).join("\n"));
  const fresh = RECIPES.board.build(disc).item;
  assert.equal(fresh.rows, 21);
  assert.deepEqual(RECIPES.board.sized!(fresh, disc), { rows: 21, scale: 1 });
  assert.equal(RECIPES.board.build({ ...disc, sized: { rows: 21 }, set: { t0: 5 }, rebuild: true }).item.rows, 21);
  // a board widened to its line keeps its columns; a saved one never widens
  const flat = { ...note, name: "note4-board", at: { u: 2, v: -1, y: 1.6 }, wall: { at: { u: 2, v: -1, y: 1.6 }, normal: { u: 0, v: 1 },
    along: { u: 1, v: 0 }, ground: 0.1, width: 3, top: 3.1, rms: 0.01 }, mount: "wall" as const, text: ["UPTOWN 2 MIN"] };
  assert.deepEqual(RECIPES.board.sized!(RECIPES.board.build(flat).item, flat), { cols: 71, scale: 1 });
  assert.throws(() => RECIPES.board.build({ ...flat, rebuild: true }), /the board fits 9/);
  // a sign capped at 2.1 m keeps its plate height on a rebuild, its width refitted to its words
  const sign = { ...note, name: "note3-sign", underside: 3.4, ground: 0, faceToward, text: ["Exit"], viewer: readFrom(40) };
  const capped = RECIPES.sign.build(sign).item;
  const signSized = RECIPES.sign.sized!(capped, sign);
  assert.deepEqual(signSized, { h: capped.h, w: capped.w });
  const again = RECIPES.sign.build({ ...sign, sized: signSized, set: { rods: "chains" }, rebuild: true }).item;
  assert.deepEqual([again.h, again.w], [capped.h, capped.w]);
  const near = { ...sign, viewer: readFrom(6) };
  assert.deepEqual(RECIPES.sign.sized!(RECIPES.sign.build(near).item, near), signSize("Exit"));
});

test("changing a saved board's design refits its columns and rows in the new units", timeout, () => {
  const board = RECIPES.board;
  const dots = { ...reading.flipDot, text: ["UPTOWN 2 MIN"], sized: { cols: 71 } }; // also covers old pieces.json
  const swap = rebuildInput(board, dots, applySet(dots, "design", "splitFlap"));
  const flaps = board.build(swap).item;
  assert.equal(boardGrid(flaps as never).cols, 20);
  const saved = { ...swap, sized: board.sized!(flaps, swap) };
  const again = rebuildInput(board, saved, applySet(saved, "design", "flipDot"));
  assert.equal(board.build(again).item.cols, 71);
  assert.equal(board.build({ ...again, set: { ...again.set, cols: 90 } }).item.cols, 90);

  const long = { ...reading.splitFlap, text: ["A line much too long to fit"], sized: { cols: 27 } };
  const reverse = rebuildInput(board, long, applySet(long, "design", "flipDot"));
  assert.throws(() => board.build(reverse), /line 1 has 27 characters, the board fits 21$/); // 128 dot columns
  const disc = { ...note, faceToward, text: ["GATE"], design: "discWall", mount: "hang" as const, underside: 4, sized: { rows: 21 } };
  const flipped = rebuildInput(board, disc, applySet(disc, "design", "flipDot"));
  assert.equal(boardGrid(board.build(flipped).item as never).rows, 14);
});

test("a board saved at scale one and an uncapped sign keep their sizes and offer the new reading's fit", timeout, () => {
  for (const [recipe, input] of [[RECIPES.board, reading.splitFlap], [RECIPES.sign, reading.sign]] as const) {
    const near = { ...input, viewer: readFrom(2) }, far = { ...input, viewer: readFrom(15) };
    const original = recipe.build(near).item, wanted = recipe.build(far).item;
    const saved = { ...near, sized: recipe.sized!(original, near) };
    const edited = rebuildInput(recipe, saved, applySet({ ...saved, viewer: far.viewer }, "t0", 5));
    const kept = recipe.build(edited).item;
    const offers = recipe.warn!(kept, edited).join("\n");
    const fields = recipe.kind === "board" ? ["scale"] : ["w", "h"];
    let accepted = edited;
    for (const k of fields) {
      assert.equal(kept[k], original[k] ?? 1);
      assert.notEqual(kept[k], wanted[k]);
      assert.ok(offers.includes(`--set ${input.name}.${k}=${wanted[k]}`), offers);
      accepted = applySet(accepted, k, wanted[k]);
      assert.equal(recipe.build({ ...edited, sized: undefined }).item[k], wanted[k], "legacy reading");
    }
    const applied = recipe.build(accepted).item;
    for (const k of fields) assert.equal(applied[k], wanted[k]);
    assert.doesNotMatch(recipe.warn!(applied, accepted).join("\n"), /current reading would choose/);
  }
});

for (const [kind, fields] of [
  ["label", ["w", "h"]], ["blade", ["w", "h", "out"]], ["pylon", ["cap"]], ["marquee", ["cap"]],
] as const) {
  test(`a ${kind} keeps its reading-derived dimensions across a timing edit`, timeout, () => {
    const recipe = RECIPES[kind];
    for (const [before, after] of [[2, 45], [45, 2]]) {
      const first = { ...reading[kind], viewer: readFrom(before) };
      const sized = recipe.sized!(recipe.build(first).item, first)!;
      assert.deepEqual(Object.keys(sized).sort(), [...fields].sort(), "save even the unwritten defaults");
      const saved = { ...first, sized };
      const edit = rebuildInput(recipe, saved, applySet({ ...saved, viewer: readFrom(after) }, "t0", 5));
      const kept = recipe.build(edit).item;
      const fresh = { ...edit, rebuild: false, sized: undefined };
      const wanted = recipe.sized!(recipe.build(fresh).item, fresh)!;
      const offer = recipe.warn!(kept, edit).find(line => line.includes("kept the saved size"));
      assert.ok(offer);
      let accepted = edit;
      for (const field of fields) {
        assert.equal(kept[field], sized[field]);
        assert.notEqual(wanted[field], sized[field]);
        assert.ok(offer.includes(`--set ${first.name}.${field}=${wanted[field]}`), offer);
        accepted = applySet(accepted, field, wanted[field]);
      }
      const applied = recipe.build(accepted).item;
      for (const field of fields) assert.equal(applied[field], wanted[field]);
      assert.equal(recipe.sized!(applied, accepted), undefined, "all dimensions explicitly set");
      assert.doesNotMatch(recipe.warn!(applied, accepted).join("\n"), /kept the saved size/);
      const legacy = { ...edit, sized: undefined };
      assert.deepEqual(recipe.build(legacy).item, recipe.build(fresh).item, "legacy entry follows the reading");
    }
  });
}

test("a sign keeps its saved plate across designs and omits dimensions the user set", timeout, () => {
  const recipe = RECIPES.sign;
  const first = { ...reading.sign, viewer: readFrom(2) };
  const plate = recipe.build(first).item;
  const saved = { ...first, sized: recipe.sized!(plate, first) };
  const edit = rebuildInput(recipe, saved, applySet({ ...saved, viewer: readFrom(15) }, "design", "lightbox"));
  const lightbox = recipe.build(edit).item;
  assert.deepEqual([lightbox.design, lightbox.w, lightbox.h], ["lightbox", plate.w, plate.h]);
  assert.match(recipe.warn!(lightbox, edit).join("\n"), /kept the saved size/);
  assert.deepEqual(recipe.sized!(plate, applySet(first, "w", 3)), { h: plate.h });
  assert.equal(recipe.sized!(plate, { ...first, set: { h: 1, w: 3 } }), undefined);
});

test("a blade's suggested fit clears the wall when its reach or width is already set", timeout, () => {
  const recipe = RECIPES.blade;
  for (const [field, before, after] of [["out", 2, 45], ["w", 45, 2]] as const) {
    const first = { ...reading.blade, viewer: readFrom(before) };
    const sized = recipe.sized!(recipe.build(first).item, first)!;
    const saved = applySet({ ...first, sized }, field, sized[field]);
    let edit = rebuildInput(recipe, saved, applySet({ ...saved, viewer: readFrom(after) }, "t0", 5));
    const offer = recipe.warn!(recipe.build(edit).item, edit).find(line => line.includes("kept the saved size"));
    assert.ok(offer);
    assert.ok(!offer.includes(`--set ${first.name}.${field}=`), offer);
    for (const [, key, value] of offer.matchAll(/--set [\w-]+\.(\w+)=([\d.]+)/g)) {
      edit = applySet(edit, key, Number(value));
    }
    const item = recipe.build(edit).item;
    assert.equal(item[field], sized[field]);
    bladeCheck(item as never);
  }
});

test("a fit warning ignores a change within two percent or five millimeters", timeout, () => {
  const recipe = RECIPES.pylon;
  const first = { ...reading.pylon, viewer: readFrom(11) };
  const sized = recipe.sized!(recipe.build(first).item, first)!;
  const cap = sized.cap as number;
  for (const [change, warn] of [[0.001, false], [0.0045, false], [0.006, true]] as const) {
    const edit = { ...first, sized, rebuild: true, viewer: readFrom(11 * (cap + change) / cap) };
    const lines = recipe.warn!(recipe.build(edit).item, edit);
    assert.equal(lines.some(line => line.includes("kept the saved size")), warn);
  }
  const sign = RECIPES.sign;
  const signInput = { ...reading.sign, viewer: readFrom(15) };
  const plate = sign.sized!(sign.build(signInput).item, signInput);
  const edit = { ...signInput, sized: plate, rebuild: true, viewer: readFrom(15 * 1.01) };
  assert.doesNotMatch(sign.warn!(sign.build(edit).item, edit).join("\n"), /kept the saved size/);
});

test("a hung board wider than 3 m stays as built and warns, naming its width and the --set that narrows it", timeout, () => {
  // review r4, Important 3: "UPTOWN 2 MIN" as a hung disc wall came out 4.62 m wide with no warning
  const hung = { ...note, name: "note4-board", faceToward, mount: "hang" as const, ground: 0.02, underside: 6 };
  const disc = { ...hung, design: "discWall", text: ["UPTOWN 2 MIN"] };
  const wide = RECIPES.board.build(disc).item;
  assert.equal(wide.cols, 71, "as built: no silent resize");
  const width = boardSpan(wide as never).w;
  assert.ok(RECIPES.board.warn!(wide, disc).includes(`hung, it is ${width.toFixed(2)} m wide, wider than the 3 m a hung board keeps to: `
    + `narrow it with --set note4-board.scale=${Math.floor(3 / width * 100) / 100}, or fewer characters on its longest line`),
    RECIPES.board.warn!(wide, disc).join("\n"));
  // where fewer columns still hold the longest line, it offers them first
  const dots = { ...hung, text: ["GATE 7"], set: { cols: 128 } };
  const long = RECIPES.board.build(dots).item;
  assert.ok(RECIPES.board.warn!(long, dots).some(line => line.startsWith("hung, it is 4.49 m wide, wider than the 3 m a hung board keeps to: "
    + "narrow it with --set note4-board.cols=84, or --set note4-board.scale=0.66")), RECIPES.board.warn!(long, dots).join("\n"));
  // 3 m or less, and any wall board, says nothing of it
  const small = { ...hung, text: ["UPTOWN"] };
  assert.deepEqual(RECIPES.board.warn!(RECIPES.board.build(small).item, small).filter(line => /a hung board keeps to/.test(line)), []);
});

test("first-write pylon shrinks below 0.18 m to fit 1.4 m down to 24 px (never under 0.10 m), else keeps size and warns", timeout, () => {
  const uptown = { ...totem, text: ["Uptown"], glyphs: ["left"] };
  // Read from 8 m: fits in 1.4 m with capitals >= 24 px and >= 0.10 m
  const at8 = { ...uptown, viewer: readFrom(8) };
  const near = RECIPES.pylon.build(at8).item;
  assert.ok((near.cap as number) < 0.18 && (near.cap as number) >= 0.10, `cap=${near.cap}`);
  assert.deepEqual(pylonProblems(near as unknown as PylonItem), []);
  assert.ok(pxOf(near.cap as number, 8) >= 24 - 0.05, `${pxOf(near.cap as number, 8)} px`);
  assert.deepEqual(RECIPES.pylon.warn!(near, at8), []);
  // Read from 18 m: 24 px needs ~0.315 m so shrinking cannot fit; keeps today's size and warns
  const at18 = { ...uptown, viewer: readFrom(18) };
  const far = RECIPES.pylon.build(at18).item;
  assert.equal(far.cap, signCapHeight(18, lens));
  assert.ok(RECIPES.pylon.warn!(far, at18).some(w => /wider than the 1\.4 m a pylon panel can be/.test(w)));
  // Very long line read up close: would need under 0.10 m, so keeps today's size and warns
  const huge = { ...totem, text: ["Platform four and the river exit"], glyphs: ["left"], viewer: readFrom(1) };
  const kept = RECIPES.pylon.build(huge).item;
  assert.equal(kept.cap, signCapHeight(1, lens));
  assert.ok(RECIPES.pylon.warn!(kept, huge).some(w => /wider than the 1\.4 m/.test(w)));
  // Legacy rebuild without sized never shrinks
  const legacy = RECIPES.pylon.build({ ...at8, rebuild: true }).item;
  assert.equal(legacy.cap, signCapHeight(8, lens));
});

test("pylon drafts first-write fit from --set lines and arrows and offers the new cap without changing a saved size", timeout, () => {
  const uptown = { ...totem, text: ["Uptown"], glyphs: ["left"], viewer: readFrom(8) };
  const built = RECIPES.pylon.build(uptown).item;
  assert.equal(built.cap, 0.164);
  const saved = { ...uptown, sized: RECIPES.pylon.sized!(built, uptown) };

  // Shortening words via --set keeps saved 0.164 m and offers 0.18 m
  const toExit = rebuildInput(RECIPES.pylon, saved, applySet(saved, "lines", ["Exit"]));
  const keptExit = RECIPES.pylon.build(toExit).item;
  assert.equal(keptExit.cap, 0.164, "saved size must not change by itself");
  assert.deepEqual(keptExit.lines, ["Exit"]);
  const exitWarn = RECIPES.pylon.warn!(keptExit, toExit);
  assert.ok(exitWarn.some(w => /words now fit at 0\.18 m/.test(w) && w.includes(`--set ${totem.name}.cap=0.18`)), exitWarn.join("\n"));
  // Taking the offer sets 0.18 m and clears the offer
  const accepted = applySet(toExit, "cap", 0.18);
  const grown = RECIPES.pylon.build(accepted).item;
  assert.equal(grown.cap, 0.18);
  assert.deepEqual(RECIPES.pylon.warn!(grown, accepted), []);

  // Dropping the arrow via --set also lets "Uptown" fit at 0.18 m: keeps 0.164 m and offers 0.18 m
  const noArrow = rebuildInput(RECIPES.pylon, saved, applySet(saved, "arrows", ["none"]));
  const keptNoArrow = RECIPES.pylon.build(noArrow).item;
  assert.equal(keptNoArrow.cap, 0.164);
  const noArrowWarn = RECIPES.pylon.warn!(keptNoArrow, noArrow);
  assert.ok(noArrowWarn.some(w => /words now fit at 0\.18 m/.test(w) && w.includes(`--set ${totem.name}.cap=0.18`)), noArrowWarn.join("\n"));

  // Lengthening words via --set keeps saved 0.18 m, reports the width problem, and offers 0.164 m
  const exitFirst = { ...totem, text: ["Exit"], glyphs: ["left"], viewer: readFrom(8) };
  const exitBuilt = RECIPES.pylon.build(exitFirst).item;
  assert.equal(exitBuilt.cap, 0.18);
  const exitSaved = { ...exitFirst, sized: RECIPES.pylon.sized!(exitBuilt, exitFirst) };
  const toUptown = rebuildInput(RECIPES.pylon, exitSaved, applySet(exitSaved, "lines", ["Uptown"]));
  const keptUptown = RECIPES.pylon.build(toUptown).item;
  assert.equal(keptUptown.cap, 0.18);
  const uptownWarn = RECIPES.pylon.warn!(keptUptown, toUptown);
  assert.ok(uptownWarn.some(w => /wider than the 1\.4 m/.test(w)), uptownWarn.join("\n"));
  assert.ok(uptownWarn.some(w => /words now fit at 0\.164 m/.test(w) && w.includes(`--set ${totem.name}.cap=0.164`)), uptownWarn.join("\n"));

  // Same-command --set lines on first write drafts from the set lines
  const sameCmdShort = RECIPES.pylon.build(applySet(uptown, "lines", ["Exit"])).item;
  assert.equal(sameCmdShort.cap, 0.18);
  const sameCmdLong = RECIPES.pylon.build(applySet(exitFirst, "lines", ["Uptown"])).item;
  assert.equal(sameCmdLong.cap, 0.164);
});

test("first-write hung board picks the largest scale within 3 m if capitals still reach 24 px, else keeps size and warns", timeout, () => {
  const hung = { ...note, name: "note4-board", faceToward, mount: "hang" as const, ground: 0.02, underside: 6,
    design: "discWall", text: ["UPTOWN 2 MIN"] };
  // Read from 4 m: shrinks to <= 3 m wide while capitals stay >= 24 px
  const at4 = { ...hung, viewer: readFrom(4) };
  const near = RECIPES.board.build(at4).item;
  const nearW = boardSpan(near as never).w;
  assert.ok(nearW <= 3 + 1e-9, `width ${nearW} m`);
  assert.ok(pxOf(boardCap(near as never), 4) >= 24 - 0.05, `${pxOf(boardCap(near as never), 4)} px`);
  assert.deepEqual(RECIPES.board.warn!(near, at4), []);
  // Read from 18 m: at <= 3 m wide capitals fall under 24 px, so keeps today's size and warns
  const at18 = { ...hung, viewer: readFrom(18) };
  const far = RECIPES.board.build(at18).item;
  assert.equal(far.scale, undefined);
  assert.ok(boardSpan(far as never).w > 3);
  assert.ok(RECIPES.board.warn!(far, at18).some(w => /wider than the 3 m a hung board keeps to/.test(w)));
  // A --set t0 on saved shrunk pylon, label and board leaves every size field equal
  const savedBoard = { ...at4, sized: RECIPES.board.sized!(near, at4) };
  const editBoard = rebuildInput(RECIPES.board, savedBoard, applySet(savedBoard, "t0", 7));
  const rebuiltBoard = RECIPES.board.build(editBoard).item;
  assert.deepEqual([rebuiltBoard.scale, rebuiltBoard.cols, rebuiltBoard.rows], [near.scale, near.cols, near.rows]);
  assert.deepEqual(RECIPES.board.warn!(rebuiltBoard, editBoard), []);
  // Legacy rebuild without sized never shrinks
  const legacyBoard = RECIPES.board.build({ ...at4, text: ["UPTOWN"], rebuild: true }).item;
  assert.equal(legacyBoard.scale, undefined);
  assert.ok(boardSpan(legacyBoard as never).w > 3);
});

// -------------------------------------------------------------------------------------------------- set dressing
const span = (floor: number | null, sag = 0.3, hits: { what: "cable" | "bulbs"; from: number; to: number }[] = []) =>
  ({ held: [40, 60] as [number, number], hits, floor, unmeasured: floor === null ? 12 : 2, samples: 12, sag });
const string = { ...note, ground: 0, name: "note1-festoon" };
/** Three spans measured in real captures: a signal pole to a column, column to column, and a column to a tiled wall. */
const spans = {
  poleToColumn: { ...string, at: { u: -5.09, v: 13, y: 3.5 }, end: { u: -0.24, v: 10.66, y: 3.5 } },
  columnToColumn: { ...string, at: { u: 0, v: 0.22, y: 3.2 }, end: { u: -0.2, v: 10.18, y: 3.5 } },
  columnToWall: { ...string, at: { u: 6.4, v: 3.92, y: 2.6 }, end: { u: 6.4, v: 9.6, y: 2.6 } },
};
const RF = RECIPES.festoon, RL = RECIPES.lantern;
const layoutOf = (item: Record<string, unknown>) => festoonLayout({ ...item } as unknown as FestoonItem);

test("nightDownReach stays optional and accepts only 0.1 to 6 meters for strings and lanterns", timeout, () => {
  const lamp = { ...note, name: "note1-lantern", ground: 0, faceToward, mount: "hang" as const, underside: 4.8,
    design: "opalGlobe", set: { size: 0.45 } };
  for (const [recipe, input] of [[RF, spans.columnToWall], [RL, lamp]] as const) {
    assert.match(recipe.fields.nightDownReach, /straight down/);
    const { item } = recipe.build(input);
    assert.ok(!Object.hasOwn(item, "nightDownReach"), "keep the design and size dependent default");
    const setReach = (value: unknown) => recipe.build(applySet(input, "nightDownReach", value)).item;
    for (const nightDownReach of [0.1, 3.5, 6]) assert.deepEqual(setReach(nightDownReach), { ...item, nightDownReach });
    for (const value of [0, 0.099, 6.001, NaN, Infinity, "3.5", null]) {
      assert.throws(() => setReach(value), /nightDownReach must be between 0\.1 and 6 m/);
    }
  }
});

test("a string of lights hangs 6 % of its run, flatter where a walker passes beneath, and says when even that is low", timeout, () => {
  // 5.385 m and 9.966 m at 6 % hang 0.32 and 0.60 m: their lowest glass is well over 2.1 m
  for (const [input, sag] of [[spans.poleToColumn, 0.32], [spans.columnToColumn, 0.6]] as const) {
    const { item } = RF.build({ ...input, span: span(0.05) });
    assert.equal(item.sag, sag);
    assert.deepEqual([item.from, item.to], [input.at, input.end]);
    assert.ok(layoutOf(item).low > 2.15);
    assert.deepEqual(RF.warn!(item, { ...input, span: span(0.05) }), []);
  }
  // 2.6 m up over 5.68 m: 0.34 m of sag and 0.21 m of drop leave 2.05 m, so it is pulled flatter by the centimeter
  const low = { ...spans.columnToWall, span: span(0) }, { item } = RF.build(low);
  assert.ok((item.sag as number) < 0.34 && (item.sag as number) >= 0.25, `${item.sag}`);
  assert.ok(layoutOf(item).low >= 2.1 && layoutOf({ ...item, sag: (item.sag as number) + 0.01 }).low < 2.1);
  assert.equal(RF.build(spans.columnToWall).item.sag, 0.34, "nothing measured: the default");
  // over a floor 0.4 m higher not even 2 % clears it
  const high = { ...low, span: span(0.4) }, flat = RF.build(high).item;
  assert.ok(Math.abs((flat.sag as number) - 0.02 * 5.68) < 0.01, `${flat.sag}`);
  assert.match(RF.warn!(flat, high).join("\n"), /lowest glass is 1\.\d\d m over the ground, under the 2\.1 m a walker passes beneath: pin both ends 0\.\d\d m higher$/);
  // the user's own sag stays, with the smaller one that would clear it
  const own = { ...low, set: { sag: 0.6 } }, kept = RF.build(own).item, [line] = RF.warn!(kept, own);
  assert.equal(kept.sag, 0.6);
  const offered = Number(/--set note1-festoon\.sag=(0\.\d+) clears it/.exec(line)![1]);
  assert.ok(layoutOf({ ...kept, sag: offered }).low >= 2.1 - 1e-9);
});

test("a string pinned low says how low its ends are, and one on a level surface says that", timeout, () => {
  const pinned = (y: number, floor: number) => ({ ...string, at: { u: 6.4, v: 3.92, y }, end: { u: 6.4, v: 9.6, y: y + 0.1 }, span: span(floor) });
  const low = pinned(1.4, 0), { item } = RF.build(low), lines = RF.warn!(item, low);
  assert.ok(Math.abs((item.sag as number) - 0.02 * 5.68) < 0.01, `as flat as it goes: ${item.sag}`);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^its ends are pinned 1\.40 and 1\.50 m over the ground and its lowest glass is 1\.\d\d m over it, under the 2\.1 m a walker passes beneath: pin both ends (\d\.\d\d) m higher$/);
  const up = Number(/(\d\.\d\d) m higher/.exec(lines[0])![1]), raised = pinned(1.4 + up, 0);
  assert.deepEqual(RF.warn!(RF.build(raised).item, raised), [], "the offered height clears it");
  // on the floor, or against a ceiling with nothing captured under it: the sag is left alone
  for (const floor of [0, 0.05]) {
    const on = pinned(0, floor), flat = RF.build(on).item, said = RF.warn!(flat, on);
    assert.equal(flat.sag, 0.34);
    assert.equal(said.length, 1);
    assert.match(said[0], /^it hangs at the height of a level surface \(0\.0\d m\) with no ground captured under that: if that is the floor, pin both ends 3 m up or more/);
  }
});

test("a string warns when most of the ground under it was not captured", timeout, () => {
  const input = (unmeasured: number, floor: number | null = 0.05) => ({ ...spans.poleToColumn, span: { ...span(floor), unmeasured, samples: 13 } });
  const said = (it: ReturnType<typeof input>) => RF.warn!(RF.build(it).item, it);
  assert.deepEqual(said(input(6)), []);
  assert.deepEqual(said(input(7)), ["the ground under it was captured at only 6 of 13 places: check in the stills that a walker clears the bulbs"]);
  assert.match(said(input(12)).join("\n"), /only 1 of 13 places/);
  assert.equal(said(input(13, null)).length, 1, "none at all is one warning");
});

test("a string warns of what it meets and of ground nobody captured, and a rebuild keeps its sag and plates", timeout, () => {
  const walls: [null, { u: number; v: number }] = [null, { u: 0, v: -1 }];
  const input = { ...spans.columnToWall, walls, span: span(0, 0.3, [{ what: "bulbs", from: 2.1, to: 2.4 }]) };
  const { item } = RF.build(input);
  assert.deepEqual(item.walls, walls);
  assert.match(RF.warn!(item, input).join("\n"), /something in the scan is in the way of the bulbs 2\.1 to 2\.4 m from the first end: look at the stills there, or pin an end elsewhere/);
  assert.match(RF.warn!(item, { ...input, span: span(null) }).join("\n"), /the ground under it is not captured/);
  assert.equal(RF.build({ ...input, walls: [null, null] }).item.walls, undefined);
  const saved = { ...input, sized: RF.sized!(item, input) };
  const again = RF.build(rebuildInput(RF, saved, applySet({ ...saved, span: span(-1) }, "t0", 8))).item;
  assert.deepEqual([again.sag, again.walls, again.t0], [item.sag, walls, 8]);
  assert.throws(() => RF.build({ ...input, end: undefined }), /note1-festoon needs the second note's clicked point: pin it on the structure/);
  assert.throws(() => RF.build({ ...input, end: { u: 6.4, v: 40, y: 2.6 } }), /the run between its two ends must be between 1 and 15 m/);
});

test("a hung lantern shortens its chain to clear a walker and a wall one stands on the wall it was measured on", timeout, () => {
  const under = (underside: number, more: Record<string, unknown> = {}) => ({ ...note, name: "note1-lantern", ground: 0, faceToward, mount: "hang" as const, underside, ...more });
  const layout = (item: Record<string, unknown>) => lanternLayout(item as unknown as LanternItem);
  for (const design of LANTERN_DESIGN_IDS) {
    const free = RL.build(under(4.8, { design })).item;
    assert.equal(free.drop, undefined, "the design's own, not written");
    assert.deepEqual(free.at, { ...note.anchor, y: 4.8 });
    const tight = under(2.9, { design }), { item } = RL.build(tight);
    assert.ok(layout(item).bottom >= 2.1, `${design}: ${layout(item).bottom}`);
    assert.deepEqual(RL.warn!(item, tight), []);
    if (item.drop !== undefined) {
      const saved = { ...tight, sized: RL.sized!(item, tight) };
      assert.equal(RL.build(rebuildInput(RL, saved, applySet({ ...saved, underside: 4.8 }, "t0", 8))).item.drop, item.drop);
    }
  }
  assert.equal(typeof RL.build(under(2.9)).item.drop, "number", "0.45 m of lantern does not hang 0.6 m under 2.9 m");
  const low = under(2.4), short = RL.build(low).item;
  assert.match(RL.warn!(short, low).join("\n"), /hung here its bottom is 1\.\d\d m over the floor, under the 2\.1 m a walker passes beneath: .*--set note1-lantern\.size=<m>, or use --mount wall/);
  assert.throws(() => RL.build(under(NaN)), /nothing to hang from above 2\.00,-1\.00/);
  const fit = { ...wall, at: { u: 2, v: -1, y: 1.9 } };
  const input = { ...note, name: "note1-lantern", wall: fit }, onWall = RL.build(input).item;
  assert.deepEqual([onWall.mount, onWall.at, onWall.normal], ["wall", fit.at, fit.normal]);
  // a wall one stands out over the way too: its bottom is measured, not its pin
  const wallAt = (y: number, more: Record<string, unknown> = {}) => {
    const pinned = { ...input, ...more, ground: 0, wall: { ...fit, at: { ...fit.at, y } } }, { item } = RL.build(pinned);
    return { lines: RL.warn!(item, pinned), bottom: layout(item).bottom };
  };
  for (const design of LANTERN_DESIGN_IDS) for (const y of [1.6, 1.9]) {
    const { lines, bottom } = wallAt(y, { design });
    assert.ok(bottom < 2.1);
    assert.deepEqual(lines, [`on the wall here its bottom is ${bottom.toFixed(2)} m over the floor, under the 2.1 m a walker passes beneath: `
      + `pin it ${(Math.ceil((2.1 - bottom) * 100 - 1e-6) / 100).toFixed(2)} m higher`]);
    assert.deepEqual(wallAt(y + Number(/pin it (\d\.\d\d) m/.exec(lines[0])![1]), { design }).lines, []);
  }
  const near = wallAt(2.45);
  assert.match(near.lines.join("\n"), /pin it 0\.\d\d m higher, or make it smaller with --set note1-lantern\.size=<m>$/, "offered where the smallest one clears");
  assert.ok(wallAt(2.45, { set: { size: 0.2 } }).bottom >= 2.1);
  assert.deepEqual(RL.warn!(onWall, { ...input, ground: NaN }), [], "no ground measured: nothing to say it from");
  assert.ok(RL.wallSpan!(onWall).top > 1.9 && RL.wallSpan!(onWall).w < 0.5);
  assert.throws(() => RL.build({ ...input, wall: undefined, mount: "wall" }), /needs the wall at its point/);
});

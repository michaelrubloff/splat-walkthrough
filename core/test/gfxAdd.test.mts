import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  anchorOf, applySet, chooseDesign, engineRefusal, insertEntries, parseArgs, pieceName,
  preconditionWarnings, readNotes, SENTINEL,
} from "../src/gfxAdd.ts";
import { entrySource, NOT_FROM_NOTE, RECIPES } from "../src/kinds/recipes.ts";

const timeout = { timeout: 10_000 };
const pin = { id: 1, t: 2.5, frame: 75, text: "here", point: { u: 3, v: -1, y: 10 }, where: { u: -4, v: 5 } };
const sheet = { name: "Station", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null } };
const approved = "- Approved by the user: motion v3, script";
const starter = new URL("../src/gfxItems.ts", import.meta.url);

test("parseArgs groups flags by piece", timeout, () => {
  const req = parseArgs("--note 1 --kind arrow --note 2 --kind route --design paintedLane --along-walk 6".split(" "));
  assert.deepEqual(req, {
    pieces: [{ note: 1, kind: "arrow" }, { note: 2, kind: "route", design: "paintedLane", alongWalk: 6 }],
    dryRun: false, stillsOnly: false, noStills: false, set: [],
  });
  const at = parseArgs("--at 2,-4 --kind title --ground -0.3 --text West --text Hall --dry-run".split(" "));
  assert.deepEqual(at.pieces, [{ at: { u: 2, v: -4 }, kind: "title", ground: -0.3, text: ["West", "Hall"] }]);
  assert.equal(at.dryRun, true);
  assert.equal(pieceName(3, "title", 0), "note3-title");
  assert.equal(pieceName(undefined, "arrow", 0), "at1-arrow");
  assert.throws(() => parseArgs(["--at", "2,", "--kind", "arrow"]), /--at/);
});

test("a null point asks instead of anchoring", timeout, () => {
  const result = anchorOf(readNotes({ notes: [{ ...pin, point: null }] }), 1);
  assert.ok("ask" in result && result.ask.includes("?"));
});

test("an unknown note id asks", timeout, () => {
  const result = anchorOf(readNotes({ notes: [pin] }), 9);
  assert.ok("ask" in result && result.ask.includes("9") && result.ask.includes("?"));
});

test("anchor uses point, not where", timeout, () => {
  assert.deepEqual(anchorOf(readNotes({ notes: [pin] }), 1), { anchor: { u: 3, v: -1 }, t: 2.5 });
});

test("warns when the walk is not approved", timeout, () => {
  for (const state of ["", "motion v2\n- Approved by the user: nothing yet", "Approved by the user: script"]) {
    assert.match(preconditionWarnings(state, {}).join(" "), /walk.*approved/i);
  }
  assert.deepEqual(preconditionWarnings(approved, {}), []);
});

test("warns on placeholder brand colours", timeout, () => {
  assert.match(preconditionWarnings(approved, { PLACEHOLDER: "" }).join(" "), /placeholder/i);
});

test("PlayCanvas refuses paint and arrow before writing", timeout, () => {
  for (const kind of ["paint", "arrow"]) assert.match(engineRefusal("playcanvas", kind, undefined, false)!, /PlayCanvas/);
  assert.match(engineRefusal("playcanvas", "route", "paintedLane", false)!, /PlayCanvas/);
  assert.match(engineRefusal("playcanvas", "title", undefined, true)!, /PlayCanvas/);
  assert.equal(engineRefusal("playcanvas", "title", undefined, false), null);
  assert.equal(engineRefusal("remotion", "paint", "lightStrip", true), null);
});

test("sign, label and ticker are refused with their NOT_FROM_NOTE line", timeout, () => {
  for (const [kind, line] of Object.entries(NOT_FROM_NOTE)) assert.equal(engineRefusal("remotion", kind, undefined, false), line);
});

test("a given design wins; with no place description the default design is used and said", timeout, () => {
  assert.deepEqual(chooseDesign("arrow", "lightTube", sheet, []), { design: "lightTube" });
  const fallback = chooseDesign("arrow", undefined, sheet, ["festive"]);
  assert.equal(fallback.design, "foldedMetal");
  assert.match(fallback.note!, /foldedMetal/);
  assert.deepEqual(chooseDesign("arrow", undefined, { ...sheet, setting: "theater" }, []), { design: "lightTube" });
});

test("--set rebuilds the saved piece with the override", timeout, () => {
  const saved = { name: "note2-route", t0: 3, anchor: pin.where, ground: 0, design: "paintedLane",
    line: { from: pin.where, to: pin.point }, groundImport: "routeGround", set: { draw: 4 } };
  const req = parseArgs(["--set", "note2-route.lane=0.8", "--stills-only"]);
  assert.deepEqual(req.set, [{ name: saved.name, field: "lane", value: 0.8 }]);
  const changed = applySet(saved, req.set[0].field, req.set[0].value);
  assert.deepEqual(changed.set, { draw: 4, lane: 0.8 });
  assert.equal(RECIPES.route.build(changed).item.lane, 0.8);
  assert.equal(RECIPES.route.build(saved).item.lane, 0.5);
});

const source = ["// user's file", "export const GFX = {", "  items: [", "    " + SENTINEL, "  ],", "};", ""].join("\r\n");
const input = { name: "note1-arrow", t0: 2, anchor: pin.where, ground: -0.2 };
const entry = { name: input.name, src: entrySource(RECIPES.arrow.build(input)) };
const imp = 'import note2_route_ground from "./generated/paint_note2-route.json" with { type: "json" };';

test("insertEntries puts entries above the sentinel", timeout, () => {
  const result = insertEntries(source, [entry], [imp]);
  assert.ok("text" in result);
  assert.ok(result.text.indexOf(imp) < result.text.indexOf("export const"));
  assert.ok(result.text.indexOf(entry.name) < result.text.indexOf(SENTINEL));
  assert.doesNotMatch(result.text, /(?<!\r)\n/);
});

test("a second run replaces the entry with the same name", timeout, () => {
  const first = insertEntries(source, [entry], [imp]);
  assert.ok("text" in first);
  const second = insertEntries(first.text, [{ ...entry, src: entrySource(RECIPES.arrow.build({ ...input, t0: 8 })) }], [imp]);
  assert.ok("text" in second);
  assert.equal(second.text.split('name: "note1-arrow"').length, 2);
  assert.equal(second.text.split(imp).length, 2);
  assert.match(second.text, /t0: 8,/);
  assert.doesNotMatch(second.text, /t0: 2,/);
});

test("replacing a ground import preserves unrelated source and drops the unused import", timeout, () => {
  const route = { ...input, name: "note2-route", groundImport: "note2_route_ground", line: { from: pin.where, to: pin.point } };
  const original = "// hand edit\n" + source;
  const first = insertEntries(original, [{ name: route.name, src: entrySource(RECIPES.route.build(route)) }], [imp]);
  assert.ok("text" in first);
  const updated = RECIPES.route.build(applySet(route, "ground", { ns: 2, nd: 2 }));
  const second = insertEntries(first.text, [{ name: route.name, src: entrySource(updated) }], []);
  assert.ok("text" in second);
  assert.ok(second.text.startsWith("// hand edit\n// user's file\r\n"));
  assert.ok(!second.text.includes(imp));
});

test("no sentinel gives a paste block and leaves the text unchanged", timeout, () => {
  const result = insertEntries("export const GFX = { items: [] };", [entry], [imp]);
  assert.ok("paste" in result && !("text" in result));
  assert.ok(result.paste.includes(imp) && result.paste.includes(entry.name));
});

test("the starter gfxItems.ts has the sentinel and an empty items list", timeout, async () => {
  try {
    const { GFX } = await import(starter.href);
    assert.equal(GFX.items.length, 0);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND" && /\.json/.test(error.message))) throw error;
  }
  assert.ok(readFileSync(starter, "utf8").replaceAll("\r\n", "\n").includes("  items: [\n    " + SENTINEL + "\n  ],"));
});

test("CLI previews, writes, and edits from saved inputs without measuring again", { timeout: 40_000 }, t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [pin, { ...pin, id: 2, point: { u: 1, v: 2, y: 11 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  writeFileSync(join(root, "STATE.md"), approved);
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/gfx-add.mts", ...args], { cwd: root, encoding: "utf8", timeout: 8000 });
  const items = () => readFileSync(join(root, "src/gfxItems.ts"), "utf8");
  const savedPath = join(root, "tools/out/gfx/pieces.json");
  const args = ["--note", "1", "--kind", "title", "--ground", "-0.3", "--text", "West"];
  const before = items();
  const fields = run("--fields", "paint");
  assert.equal(fields.status, 0, fields.stderr);
  assert.match(fields.stdout, /glyphs.*left/);
  const dry = run(...args, "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /token estimate/i);
  assert.match(dry.stdout, /\(not measured yet\)/);
  assert.equal(items(), before);
  assert.equal(existsSync(savedPath), false);
  const at = run("--at", "3,-1", "--kind", "title", "--text", "West", "--ground", "0", "--dry-run");
  assert.equal(at.status, 0, at.stderr);
  assert.match(at.stdout, /faceToward: \{"u":3,"v":-4\}/);
  const batch = run("--note", "1", "--kind", "arrow", "--ground", "0", "--target-note", "2",
    "--note", "2", "--kind", "route", "--design", "paintedLane", "--along-walk", "6", "--ground", "-0.1", "--dry-run");
  assert.equal(batch.status, 0, batch.stderr);
  assert.match(batch.stdout, /target: \{"u":1,"v":2\}/);
  assert.match(batch.stdout, /import note2_route_ground from "\.\/generated\/paint_note2-route\.json"/);
  assert.match(batch.stdout, /lane: 0\.5/);
  assert.equal(items(), before);
  assert.equal(existsSync(savedPath), false);
  const add = run("--note", "9", "--kind", "arrow", ...args, "--no-stills");
  assert.equal(add.status, 1);
  assert.match(add.stderr, /9.*\?/);
  const saved = JSON.parse(readFileSync(savedPath, "utf8"))["note1-title"];
  assert.deepEqual(saved.faceToward, pin.where);
  assert.deepEqual(saved.anchor, { u: 3, v: -1 });
  assert.equal(saved.t0, pin.t);
  write("review/notes.json", { notes: [] });
  const set = run("--set", "note1-title.cap=1.2", "--stills-only");
  assert.equal(set.status, 0, set.stderr);
  assert.match(items(), /cap: 1\.2/);
  assert.equal(JSON.parse(readFileSync(savedPath, "utf8"))["note1-title"].set.cap, 1.2);
  assert.doesNotMatch(set.stdout, /ground and underside|road surface|walk direction/);
  const after = items();
  const stills = run("--stills-only");
  assert.equal(stills.status, 0, stills.stderr);
  assert.equal(items(), after);
  const legacy = before.replace(SENTINEL, "// existing project");
  writeFileSync(join(root, "src/gfxItems.ts"), legacy);
  const savedBeforePaste = readFileSync(savedPath, "utf8");
  const paste = run("--at", "1,1", "--kind", "arrow", "--ground", "0");
  assert.equal(paste.status, 1);
  assert.match(paste.stdout, /name: "at1-arrow"/);
  assert.match(paste.stderr, /paste.*GFX\.items/i);
  assert.equal(items(), legacy);
  assert.equal(readFileSync(savedPath, "utf8"), savedBeforePaste);
  write("package.json", { name: "fixture", dependencies: { playcanvas: "*" } });
  const refused = run("--at", "1,1", "--kind", "arrow", "--ground", "0");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /PlayCanvas/);
  assert.equal(items(), legacy);
  write("src/place.json", { name: "", measured: null });
  const noSheet = run("--at", "1,1", "--kind", "title", "--ground", "0");
  assert.match(noSheet.stderr, /python -I tools\/placesheet.py/);
  assert.equal(items(), legacy);
});

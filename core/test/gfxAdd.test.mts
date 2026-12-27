import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  anchorOf, applySet, chooseDesign, engineRefusal, insertEntries, parseArgs, pieceName,
  preconditionWarnings, readNotes, readWallFit, SENTINEL, wallInputs, wallPoint, wallWarnings,
} from "../src/gfxAdd.ts";
import type { WallFit } from "../src/gfxPlan.ts";
import { entrySource, NOT_FROM_NOTE, RECIPES } from "../src/kinds/recipes.ts";
import * as measure from "../src/gfxAdd.ts";

const timeout = { timeout: 10_000 };
/**
 * A fixture's answer to gfx-add's probe of one piece before it is written (gfxcover --projection, where it is read from):
 * nothing in front of it, or, with HIDDEN="a-b", the scan in front of it from a s until b s. Not recorded as a call.
 */
const PROBE_ANSWER = `if (args[1] === "tools/gfxcover.py" && args[2] === "--projection") {
  const fs = require("node:fs"), p = JSON.parse(fs.readFileSync(args[3], "utf8")), it = p.items[0];
  const step = Math.max(1, Math.round(p.fps / 4)), [a, b] = (process.env.HIDDEN || "0-0").split("-").map(Number), rows = [];
  for (let f = it.done; f < it.f1; f += step) if (it.inFrame[f]) rows.push([f / p.fps, f / p.fps >= a && f / p.fps < b ? 1 : 0]);
  fs.writeFileSync(args[5], JSON.stringify({ fps: p.fps, step, items: [{ name: it.name, kind: it.kind, ground: false, rows }] }));
  return "";
}`;
const pin = { id: 1, t: 2.5, frame: 75, text: "here", point: { u: 3, v: -1, y: 10 }, where: { u: -4, v: 5 } };
const sheet = { name: "Station", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null } };
const approved = "- Approved by the user: motion v3, script";
const starter = new URL("../src/gfxItems.ts", import.meta.url);

test("ground points within 3 cm agree", timeout, () => {
  const agreed = measure.groundAgreement([4.30, 4.32, 4.33]);
  assert.ok(agreed.ok && agreed.ground >= 4.30 && agreed.ground <= 4.33);
});

test("5 cm apart stop the piece", timeout, () => {
  assert.equal(measure.groundAgreement([0, 0.02, 0.05]).ok, false);
});

test("ground that disagrees round a note (a stair head) stops with the walk's floor offered as the fix", timeout, () => {
  // Chambers note 3: the tiled column at the stair head, probes 0.41 to 0.98 m, the walk on the floor at 0
  const message = measure.groundDisagreement([0.41, 0.98, 0.62], 0, 312);
  assert.match(message, /^Ground samples differ by 0\.570 m \(limit 0\.03 m\): 0\.41, 0\.98, 0\.62 m round the note/);
  assert.match(message, /The walk's floor at frame 312 is 0\.000 m: pass --ground 0\.000 if the piece stands on that floor/);
});

function strip(): measure.PaintGrid {
  return { ns: 13, nd: 5, from: [0, 0], to: [5, 0], origin: [-0.5, -1], step: 0.5,
    hMed: Array(65).fill(0), hTop: Array(65).fill(0), captured: Array(65).fill(1) };
}

test("coverage counts filled cells inside the lane and locates a 2.5 m span", timeout, () => {
  const grid = strip();
  grid.captured!.fill(0, 0, grid.ns); // outside the lane
  grid.captured!.fill(0, 2 * grid.ns + 4, 2 * grid.ns + 9);
  const result = measure.groundQuality(grid, 0.5);
  assert.equal(result.coverage, 6 / 11);
  assert.deepEqual(result.uncaptured, [[1.25, 3.75]]);
  delete grid.captured;
  assert.equal(measure.groundQuality(grid, 0.5).coverage, null);
});

test("outliers and their median use only cells inside both lane bounds", timeout, () => {
  const grid = strip();
  grid.hMed.fill(0.5);
  grid.hMed.fill(0, 2 * grid.ns + 1, 2 * grid.ns + 12);
  grid.hMed[2 * grid.ns + 4] = 0.051;
  grid.hMed[2 * grid.ns + 5] = 0.05;
  assert.equal(measure.groundQuality(grid, 0.5).outlierCells, 1);
  delete grid.captured;
  assert.equal(measure.groundQuality(grid, 0.5).outlierCells, 1);
});

const origin = { u: 0, v: 0 };
const bend = [origin, { u: 0, v: 2 }, { u: -2, v: 2 }];
test("alongWalk on a curved fixture walk reports stray", timeout, () => {
  const result = measure.alongWalk(bend, { u: 5, v: 1 }, 3);
  assert.deepEqual(result.to, { u: 4, v: 3 });
  assert.ok(Math.abs(result.stray - 2 / Math.sqrt(5)) < 1e-9);
});

test("alongWalk past the end extends along the last heading", timeout, () => {
  const result = measure.alongWalk(bend.slice(1), origin, 6);
  assert.equal(result.followed, 2);
  assert.equal(result.extended, 4);
  assert.deepEqual(result.to, { u: -6, v: 0 });
  assert.ok(result.note);
});

test("lastHeading of a walk that ends heading -u is (-1, 0)", timeout, () => {
  assert.deepEqual(measure.lastHeading([...bend, bend[2]]), { u: -1, v: 0 });
});

test("a captured centre-line step at 2.30 m cuts the lane at 2.15 m regardless of walker lead", timeout, () => {
  const path = [origin, { u: 0, v: 8 }], start = { u: 0, v: 2 };
  const { to } = measure.alongWalk(path, start, 4);
  const ns = 61, nd = 5;
  for (const sign of [1, -1]) {
    const grid: measure.PaintGrid = { ns, nd, step: 0.1, from: [start.u, start.v], to: [to.u, to.v], origin: [0.2, 1],
      hMed: Array(ns * nd).fill(5), hTop: [], captured: Array(ns * nd).fill(1) };
    const row = 2 * ns;
    grid.hMed.fill(4.3 + sign * 0.1, row + 10, row + 33);
    grid.hMed.fill(4.3 + sign * 0.11, row + 33, row + ns);
    grid.hMed[row + 17] = 6; // a filled gap is not evidence of a level change
    grid.captured![row + 17] = 0;
    const cut = measure.laneLevelCut(grid, 4.3)!;
    assert.ok(Math.abs(cut.change - 2.3) < 1e-9);
    assert.ok(Math.abs(cut.stop - 2.15) < 1e-9);
    grid.captured!.fill(0, row + 33, row + 51);
    assert.equal(measure.laneLevelCut(grid, 4.3), undefined);
    grid.origin = [0.25, 1]; // centre falls between rows 2 and 3
    grid.captured!.fill(0, 3 * ns, 4 * ns);
    grid.captured![row + 33] = 1;
    assert.deepEqual(measure.laneLevelCut(grid, 4.3), cut);
  }
});

test("nextTurn skips waypoints behind or within 2 m along the walk from the arrow", timeout, () => {
  const walk = [0, 1, 4, 4.5, 6, 9].map((u, frame) => ({ u, v: 0, frame }));
  const future = walk.slice(2);
  assert.deepEqual(measure.nextTurnTarget(walk, { u: 4, v: 0.5 }, future), { u: 6, v: 0 });
  assert.equal(measure.nextTurnTarget(walk, origin, future), "nextTurn");
  assert.equal(measure.nextTurnTarget(walk, origin, []), undefined);
  assert.equal(measure.nextTurnTarget(walk, { u: 8, v: 0 }, future), undefined);
  const curve = [origin, { u: 1, v: 0 }, { u: 1, v: 1 }];
  assert.equal(measure.nextTurnTarget(curve, origin, [{ ...curve[2], frame: 2 }]), "nextTurn");
});

test("parseArgs groups flags by piece", timeout, () => {
  assert.throws(() => parseArgs(["--at", "0,0", "--kind", "paint", "--kind", "arrow"]), /--kind/);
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
  assert.throws(() => parseArgs(["--at", "1,2"]), /needs --kind/);
  for (const kind of ["arrow", "route", "paint"]) {
    assert.throws(() => parseArgs(["--note", "1", "--kind", kind, "--note", "2"]),
      kind === "arrow" ? /needs --kind.*--target-note/ : /needs --kind.*--to-note/);
  }
});

test("parseArgs takes --post for the piece it follows", timeout, () => {
  const req = parseArgs("--note 1 --kind label --design placard --post --text Pillar --text Iron --note 2 --kind label".split(" "));
  assert.deepEqual(req.pieces, [{ note: 1, kind: "label", design: "placard", post: true, text: ["Pillar", "Iron"] },
    { note: 2, kind: "label" }]);
  assert.throws(() => parseArgs(["--post", "--note", "1", "--kind", "label"]), /Start a piece with --note or --at before --post/);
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

const wall: WallFit = { at: { u: 3, v: -1.02, y: 1.6 }, normal: { u: 0, v: 1 }, along: { u: 1, v: 0 },
  ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.25 };
const wallJson = JSON.stringify({ at: [3, -1.02, 1.6], normal: [0, 1], along: [1, 0], ground: 0.05, width: 2.4,
  top: 3.1, rms: 0.012, r: 0.25 });

test("wallWarnings: a 3.5 m piece on a 2.4 m wall gets the width line only; a piece above the wall the height line", timeout, () => {
  assert.deepEqual(wallWarnings(wall, 3.5, 2.5), ["wider than the flat wall here (2.40 m): make it narrower or move it"]);
  assert.deepEqual(wallWarnings(wall, 2.4, 3.1), []);
  assert.deepEqual(wallWarnings(wall, 1, 3.4), ["taller than the wall here (clear to 3.10 m): make it smaller or move it"]);
  assert.equal(wallWarnings(wall, 3.5, 3.4).length, 2);
});

test("a wall piece needs a note with a point on the scan", timeout, () => {
  const notes = readNotes({ notes: [{ ...pin, point: null }, { ...pin, id: 2 }] });
  assert.throws(() => wallPoint(notes, { note: 1, kind: "neon" }),
    { message: "note 1 has no point on the scan: pin it on the wall itself" });
  assert.throws(() => wallPoint(notes, { note: 9, kind: "neon" }), /There is no note 9\..*\?/);
  assert.throws(() => wallPoint(notes, { kind: "neon" }), /^Error: neon goes on a wall: start it with --note N/);
  assert.deepEqual(wallPoint(notes, { note: 2, kind: "neon" }), pin.point);
});

test("readWallFit reads wallat --json with the radius it fitted within", timeout, () => {
  assert.deepEqual(readWallFit("loading splats\n" + wallJson + "\n"), wall);
  const { r: _, ...withoutRadius } = wall;
  assert.deepEqual(readWallFit(wallJson.replace(',"r":0.25', "")), withoutRadius);
  for (const bad of ["", "no wall", wallJson.replace('"normal":[0,1]', '"normal":[0]'), wallJson.replace('"rms":0.012', '"rms":"x"'),
    wallJson.replace('"ground":0.05', '"ground":null'), wallJson.replace('"r":0.25', '"r":null')]) {
    assert.throws(() => readWallFit(bad), /wallat/);
  }
});

test("a recipe that measures the wall gets the note point and the wall fitted there; others only the point", timeout, () => {
  const args: string[][] = [];
  const wallat = (a: string[]) => { args.push(a); return wallJson; };
  const point = { u: 3, v: -1, y: 1.6 };
  assert.deepEqual(wallInputs({ measures: ["ground"] }, point, pin.where, wallat), { at: point });
  assert.deepEqual(wallInputs({ measures: ["ground"] }, null, pin.where, wallat), {});
  assert.deepEqual(args, []);
  assert.deepEqual(wallInputs({ measures: ["wall"] }, point, pin.where, wallat), { at: point, wall });
  assert.deepEqual(args, [["3,-1,1.6", "--toward", "-4,5", "--json"]]);
  assert.throws(() => wallInputs({ measures: ["wall"] }, null, pin.where, wallat), /wall/);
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

test("PlayCanvas refuses fitted sign designs and takes the classic one", timeout, () => {
  assert.match(engineRefusal("playcanvas", "sign", "lightbox", false)!, /PlayCanvas cannot draw sign \(lightbox\)/);
  assert.match(engineRefusal("playcanvas", "sign", "enamel", false)!, /PlayCanvas/);
  assert.equal(engineRefusal("playcanvas", "sign", "classic", false), null);
  assert.equal(engineRefusal("remotion", "sign", "lightbox", false), null);
});

test("PlayCanvas refuses fitted label designs and takes the classic one", timeout, () => {
  assert.match(engineRefusal("playcanvas", "label", "callout", false)!, /PlayCanvas cannot draw label \(callout\)/);
  assert.match(engineRefusal("playcanvas", "label", "placard", false)!, /PlayCanvas/);
  assert.equal(engineRefusal("playcanvas", "label", "classic", false), null);
  assert.equal(engineRefusal("remotion", "label", "callout", false), null);
});

test("PlayCanvas refuses fitted ticker designs and takes the classic one", timeout, () => {
  for (const design of ["fullColor", "newsCrawl"]) {
    assert.equal(engineRefusal("playcanvas", "ticker", design, false), `PlayCanvas cannot draw ticker (${design}) with fitting. Use Radix in Remotion or HyperFrames.`);
    assert.equal(engineRefusal("remotion", "ticker", design, false), null);
  }
  assert.equal(engineRefusal("playcanvas", "ticker", "classic", false), null);
  assert.equal(engineRefusal("playcanvas", "ticker", undefined, false), null);
  assert.deepEqual(Object.keys(NOT_FROM_NOTE), [], "every kind comes from a note now");
  assert.equal(engineRefusal("remotion", "ticker", undefined, false), null);
});

test("--to-note also ends a ticker, and the hint for a stray second note says so", timeout, () => {
  const req = parseArgs("--note 1 --kind ticker --design fullColor --text Hall --to-note 2".split(" "));
  assert.deepEqual(req.pieces, [{ note: 1, kind: "ticker", design: "fullColor", text: ["Hall"], toNote: 2 }]);
  assert.throws(() => parseArgs("--note 1 --kind ticker --note 2".split(" ")), /Use --to-note <N> to end the previous piece/);
});

test("a given design wins; with no place description the default design is used and said", timeout, () => {
  assert.deepEqual(chooseDesign("arrow", "lightTube", sheet, []), { design: "lightTube" });
  const fallback = chooseDesign("arrow", undefined, sheet, ["festive"]);
  assert.equal(fallback.design, "foldedMetal");
  assert.match(fallback.note!, /foldedMetal/);
  assert.match(fallback.note!, /guide-graphics-reference\.md#place-sheet/);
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

test("no sentinel asks for the one marker line", timeout, () => {
  assert.throws(() => insertEntries("export const GFX = { items: [] };", [entry], [imp]),
    /inside items: \[ in src\/gfxItems\.ts:\n    \/\/ gfx-add: new entries go above this line\nthen rerun/);
});

test("the starter gfxItems.ts has the sentinel and an empty items list", timeout, async () => {
  try {
    const { GFX } = await import(starter.href);
    assert.equal(GFX.items.length, 0);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND" && /\.json/.test(error.message))) throw error;
  }
  assert.ok(readFileSync(starter, "utf8").replaceAll("\r\n", "\n").includes("  items: [\n    " + SENTINEL + "\n  ],"));
  assert.match(readFileSync(starter, "utf8"), / \* Add pieces with/);
});

test("an existing gfx-add lock gives recovery instructions and stays in place", timeout, t => {
  const root = mkdtempSync(join(tmpdir(), "gfx-add-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src"));
  const lock = "src/gfxItems.ts.gfx-add.lock";
  writeFileSync(join(root, lock), "owned by another process");
  const cli = fileURLToPath(new URL("../scripts/gfx-add.mts", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--at", "0,0", "--kind", "arrow"],
    { cwd: root, encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), `another gfx-add is running; delete ${lock} if not`);
  assert.equal(readFileSync(join(root, lock), "utf8"), "owned by another process");
});

test("SIGINT and SIGTERM release the acquired gfx-add lock", timeout, t => {
  const root = mkdtempSync(join(tmpdir(), "gfx-add-signal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", dependencies: { remotion: "*" } }));
  writeFileSync(join(root, "src/place.json"), JSON.stringify(sheet));
  writeFileSync(join(root, "src/brand.json"), "{}");
  const cli = fileURLToPath(new URL("../scripts/gfx-add.mts", import.meta.url));
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    // Importing the project config happens while the lock is held. Deliver the Node signal event on all platforms.
    writeFileSync(join(root, "src/gfxItems.ts"), `${SENTINEL}\nprocess.emit("${signal}"); throw Error("signal ignored");`);
    const result = spawnSync(process.execPath, [cli, "--at", "0,0", "--kind", "arrow"],
      { cwd: root, encoding: "utf8", timeout: 4000 });
    assert.equal(result.status, code, result.stderr);
    assert.equal(existsSync(join(root, "src/gfxItems.ts.gfx-add.lock")), false);
  }
});

test("CLI measures the wall for a recipe that measures it; a note with no point or no wall there writes nothing", { timeout: 40_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-wall-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  const point = { u: 1, v: 2, y: 1.6 };
  write("review/notes.json", { notes: [{ ...pin, point: null }, { ...pin, id: 2, point },
    { ...pin, id: 3, point, where: undefined }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  // No real kind measures the wall yet: this project's copy of the recipes gains a test-only one. Its piece is a
  // title standing where the wall fit says, 3.5 m wide and 2 m tall.
  appendFileSync(join(root, "src/kinds/recipes.ts"), `
Object.assign(RECIPES, { testWall: {
  kind: "testWall", fields: {}, measures: ["wall"], needsText: false, usesLine: false, selfLit: () => false,
  wallSpan: item => ({ w: 3.5, top: item.base + 2 }),
  build: input => ({ imports: [], item: { kind: "title", name: input.name, t0: input.t0, lines: ["WALL"], cap: 0.65,
    at: { u: input.wall.at.u, v: input.wall.at.v }, base: input.ground,
    faceToward: { u: input.wall.at.u + input.wall.normal.u, v: input.wall.at.v + input.wall.normal.v } } }),
} });
`);
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const fs = require("node:fs");
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
      if (python !== "fixture-python" || args[0] !== "-I" || args[1] !== "tools/wallat.py") throw Error("Unexpected " + args[1]);
      if (fs.existsSync("wallat-refuses.txt")) {
        // As execFileSync reports a tool that exits 2: the command line in the message, its stderr on the error.
        throw Object.assign(new Error("Command failed: fixture-python " + args.join(" ")),
          { status: 2, stdout: "", stderr: fs.readFileSync("wallat-refuses.txt", "utf8") });
      }
      return JSON.stringify({ at: [1.01, 2.02, 1.6], normal: [0.994, -0.11], along: [-0.11, -0.994], ground: 0.05,
        width: 2.4, top: 3.1, rms: 0.012, r: 0.25 }) + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 8000, env: { ...process.env, PYTHON: "fixture-python" } });
  const calls = () => existsSync(join(root, "calls.jsonl"))
    ? readFileSync(join(root, "calls.jsonl"), "utf8").trimEnd().split("\n").map(s => JSON.parse(s) as string[]) : [];
  const items = () => readFileSync(join(root, "src/gfxItems.ts"), "utf8");
  const before = items();
  const savedPath = join(root, "tools/out/gfx/pieces.json");

  const refusal = "note1-testWall  note 1 has no point on the scan: pin it on the wall itself";
  for (const mode of ["--dry-run", "--no-stills"]) {
    const refused = run("--note", "1", "--kind", "testWall", mode);
    assert.equal(refused.status, 1, mode);
    assert.equal(refused.stderr.trim(), refusal, mode);
    assert.equal(refused.stdout, "", mode);
    assert.equal(items(), before);
    assert.equal(existsSync(savedPath), false);
    assert.deepEqual(calls(), []);
  }
  const at = run("--at", "1,2", "--kind", "testWall", "--dry-run");
  assert.equal(at.status, 1);
  assert.match(at.stderr, /^at1-testWall {2}testWall goes on a wall: start it with --note N/);
  assert.deepEqual(calls(), []);

  // wallat finds no wall there: the piece stops with wallat's own line and nothing is written.
  writeFileSync(join(root, "wallat-refuses.txt"), "wallat: rms 0.080 m within 0.5 m is above 0.04 m; fitting again "
    + "within 0.25 m\nno wall at 1.00,2.00,1.50: rms above 0.04 m (0.080 m)\n");
  for (const mode of ["--dry-run", "--no-stills"]) {
    const noWall = run("--note", "2", "--kind", "testWall", mode);
    assert.equal(noWall.status, 1, mode);
    assert.equal(noWall.stderr.trim(), "note2-testWall  no wall at 1.00,2.00,1.50: rms above 0.04 m (0.080 m)", mode);
    // A dry run still ends with its estimate line; no entry is previewed.
    assert.equal(noWall.stdout.trim(), mode === "--dry-run" ? "estimate: about 30k tokens per piece with a note; without "
      + "a note expect about 45k (finding the spot); a new design is far more" : "", mode);
    assert.equal(items(), before);
    assert.equal(existsSync(savedPath), false);
    assert.equal(existsSync(join(root, "src/gfxItems.ts.gfx-add.lock")), false);
  }
  assert.equal(calls().length, 2);
  rmSync(join(root, "wallat-refuses.txt"));

  const measured = run("--note", "2", "--kind", "testWall", "--dry-run");
  assert.equal(measured.status, 0, measured.stderr);
  assert.deepEqual(calls().slice(2), [["-I", "tools/wallat.py", "1,2,1.6", "--toward", "-4,5", "--json"]]);
  assert.match(measured.stdout, /^note2-testWall {2}wall: rms 0\.012 m, faces \(0\.99, -0\.11\), flat 2\.40 m wide, clear to 3\.10 m, r 0\.25 m$/m);
  // The piece is built from the wall fit; its ground is the fit's (no vclear call above).
  assert.ok(measured.stdout.includes('at: {"u":1.01,"v":2.02}'), measured.stdout);
  assert.ok(measured.stdout.includes("base: 0.05"), measured.stdout);
  assert.equal(measured.stderr.trim(), "note2-testWall  wider than the flat wall here (2.40 m): make it narrower or move it");
  assert.equal(items(), before);

  // A note without `where` faces the camera position at the note's frame.
  const projectModule = (file: string) => import(pathToFileURL(join(root, "src", file)).href);
  const [motion, track, room] = await Promise.all(["motion.ts", "track.ts", "room.ts"].map(projectModule));
  const eye = track.frameInputs(pin.frame, motion, track.PHONE).pos;
  const [u, v] = room.worldToRoom(eye[0], eye[2]);
  const noWhere = run("--note", "3", "--kind", "testWall", "--dry-run");
  assert.equal(noWhere.status, 0, noWhere.stderr);
  assert.deepEqual(calls().at(-1), ["-I", "tools/wallat.py", "1,2,1.6", "--toward", `${u},${v}`, "--json"]);
});

test("CLI previews, writes, and edits from saved inputs without measuring again", { timeout: 40_000 }, async t => {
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
  // Note 7 is pinned on the floor: a floor piece measured there stands within 0.3 m of its pin.
  const floorPin = { ...pin, id: 7, point: { u: 3, v: -1, y: 0 } };
  write("review/notes.json", { notes: [pin, { ...pin, id: 2, point: { u: 1, v: 2, y: 11 } }, { ...pin, id: 3, where: undefined },
    { ...pin, id: 4, point: { u: 6, v: -1, y: 10.1 } }, { ...pin, id: 5, point: { u: 6, v: -1, y: 10.5 } },
    { ...pin, id: 6, point: { u: 3.5, v: -1, y: 10 } }, floorPin] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  writeFileSync(join(root, "STATE.md"), approved);
  // Exercise the normal CLI and file lifecycle using the tools' stdout and JSON contracts.
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const fs = require("node:fs");
    const cp = require("node:child_process");
    const record = args => fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      const fixture = JSON.parse(fs.readFileSync("measure.json", "utf8"));
      record(args);
      if (args[1] === "scripts/export-gfx.mts" || args[1] === "tools/gfxcover.py") {
        const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
        const items = names.map(name => ({name, kind:name.split("-").pop(), f0:0, done:6, f1:20,
          inFrame:Array.from({length:20}, (_, f) => Number(!fixture.later || f !== 10)),
          ground:/-(route|paint)$/.test(name), rows:fixture.later ? [[0.2,0], [14/30,1]] : fixture.fail ? [[0.2,1]] : []}));
        if (args[1] === "scripts/export-gfx.mts") {
          if (python !== process.execPath) throw Error("Wrong Node invocation");
          fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({fps:30, frames:20, items}));
          return items.map(it => it.kind + ' "' + it.name + '": draws 0.00-0.20 s\\n' +
            (fixture.smallCaps ? "  capitals about 17-30 px on a 1920x1080 frame while it can be read   <-- under 18 px: move it"
              : "  capitals about 28-30 px on a 1920x1080 frame while it can be read")).join("\\n");
        }
        if (JSON.stringify(args) !== JSON.stringify(["-I","tools/gfxcover.py","--json","tools/out/gfx_cover.json"])) throw Error("Wrong cover args");
        fs.writeFileSync(args[3], JSON.stringify({fps:30, step:8, items}));
        return "";
      }
      if (python !== "fixture-python" || args[0] !== "-I") throw Error("Wrong Python invocation");
      if (args[1] === "tools/vclear.py" && args.includes("--nearby")) return JSON.stringify(fixture.nearby ?? null);
      if (args[1] === "tools/vclear.py") return fixture.samples.map((g, i) =>
        "UV (" + args[2+i*2] + ", " + args[3+i*2] + ") r 0.35: 100 splats; ground " + g +
        (fixture.noOverhead ? " m; nothing dense overhead above 2.5 m" :
          " m; underside overhead " + (fixture.underside ?? "7.20") + " m; clear 2.90 m; opacity in the gap 0.0 (near 0 = nothing hangs between)")
      ).join("\\n");
      if (args[1] !== "tools/roadsurface.py") throw Error("Unexpected " + args[1]);
      const name = args[args.indexOf("--name") + 1];
      const from = args[2].split(",").map(Number), to = args[3].split(",").map(Number);
      const du = to[0]-from[0], dv = to[1]-from[1], len = Math.hypot(du, dv), step = 0.1;
      const half = +args[args.indexOf("--half")+1], ns = Math.ceil(len / step)+1, nd = Math.ceil(2*half/step)+1;
      const origin = [from[0]+half*dv/len, from[1]-half*du/len];
      const h = Array(ns*nd).fill(fixture.floor ?? 0);
      if (fixture.edge) h[(Math.round(half/step)-1)*ns+1] += 0.1;
      if (fixture.stepAt !== undefined) {
        for (let k = 0; k < h.length; k++) if (k%ns * step >= fixture.stepAt - 1e-9) h[k] += 0.16;
      }
      const captured = h.map((_, k) => Number(!fixture.empty && (fixture.stepAt !== undefined || k%ns < ns/2)));
      const grid = { from, to, origin, step, ns, nd, along:[du/len,dv/len], across:[-dv/len,du/len],
        hMed:h, hTop:h, holes:[], captured:fixture.legacy ? undefined : captured };
      fs.writeFileSync("src/generated/paint_" + name + ".json", JSON.stringify(grid));
      return "wrote src/generated/paint_" + name + ".json (1 KB): " + ns + "x" + nd + " at 0.1 m, " +
        "y=[+0.000..+0.000] m, holes=0, filled h:0 light:0";
    };
    cp.spawn = (python, args) => {
      if (python !== "fixture-python" || args[0] !== "-I" || args[1] !== "tools/gfxstills.py" ||
          args[2] !== "--tiles-file" || args[4] !== "--out" || args[5] !== "tools/out/gfx/sheet.jpg") throw Error("Wrong stills invocation");
      const text = fs.readFileSync(args[3], "utf8");
      record([...args.slice(0, 3), text, ...args.slice(4)]); // the tiles themselves, as the tests read them
      const tiles = JSON.parse(text);
      const lines = ["expected 44 s", "sheet tools/out/gfx/sheet.jpg (" + tiles.length + " tiles)"];
      for (const t of tiles.filter(t => t.gfx && t.check)) {
        if (t.check === "light") fs.writeFileSync("tools/out/gfx/light-checked.json", "{}");
        lines.push("changed " + t.label + " 42 px");
        if (t.check === "ground") lines.push("warning: " + t.piece + " may not read (42 px changed)");
      }
      const child = new (require("node:events").EventEmitter)();
      child.stdout = require("node:stream").Readable.from([lines.join("\\n")+"\\n"]);
      child.stdout.on("end", () => setImmediate(() => child.emit("close", 0)));
      return child;
    };
    require("node:module").syncBuiltinESMExports();`);
  write("measure.json", { edge: true, samples: ["-0.030", "-0.031", "-0.032"] });
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 8000, env: { ...process.env, PYTHON: "fixture-python" } });
  const calls = () => readFileSync(join(root, "calls.jsonl"), "utf8").trimEnd().split("\n").map(s => JSON.parse(s) as string[]);
  const items = () => readFileSync(join(root, "src/gfxItems.ts"), "utf8");
  const savedPath = join(root, "tools/out/gfx/pieces.json");
  const args = ["--note", "1", "--kind", "title", "--ground", "-0.3", "--text", "West"];
  const before = items();
  write("package.json", { name: "fixture", type: "module", dependencies: { playcanvas: "*" } });
  const refusedBatch = run("--note", "1", "--kind", "title", "--text", "West", "--note", "2", "--kind", "arrow");
  assert.equal(refusedBatch.status, 1);
  assert.match(refusedBatch.stderr, /PlayCanvas/);
  assert.equal(items(), before);
  assert.equal(existsSync(savedPath), false);
  assert.equal(existsSync(join(root, "calls.jsonl")), false);
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  const fields = run("--fields", "paint");
  assert.equal(fields.status, 0, fields.stderr);
  assert.match(fields.stdout, /glyphs.*left/);
  const dry = run(...args, "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.stdout.trimEnd().split("\n").at(-1),
    "estimate: about 30k tokens per piece with a note; without a note expect about 45k (finding the spot); a new design is far more");
  assert.equal(existsSync(join(root, "calls.jsonl")), false);
  assert.equal(items(), before);
  assert.equal(existsSync(savedPath), false);
  const help = run("--help").stdout;
  assert.match(help, /use this height instead of measuring/);
  assert.match(help, /^--fields <kind> +list a kind's fields \(defaults where set\)$/m, "as guide-graphics.md says");
  assert.deepEqual(help.split(/\r?\n/).flatMap(line => line.match(/^--[\w-]+/) ?? []).sort(),
    "--help --at --note --kind --design --post --mount --src --text --glyph --along-walk --target --target-note --to --to-note --ground --t0 --fields --set --dry-run --no-stills --stills-only --python".split(" ").sort());
  const at = run("--at", "3,-1", "--kind", "title", "--text", "West", "--ground", "0", "--t0", "1", "--dry-run");
  assert.equal(at.status, 0, at.stderr);
  const projectModule = (file: string) => import(pathToFileURL(join(root, "src", file)).href);
  const [motion, track, room] = await Promise.all(["motion.ts", "track.ts", "room.ts"].map(projectModule));
  const { measureFootprint, otherPieceBoxes } = await projectModule("gfxAddFootprint.ts");
  const cam = { frames: 4, frameSize: [1920,1080], hFov: 90,
    pose: (f: number) => ({ pos: [f === 3 ? 40 : 0, [2.2, 1, 2, 2.2][f], 0], quat: [0,0,0,1] }) };
  const route = { kind: "route", from: {u:0,v:-4}, to: {u:0,v:-8}, lane:2, step:4, h:[0,0] };
  await t.test("a finished route grows then leaves frame; the maximum supplies the still and its mask", timeout, () => {
    const footprint = measureFootprint(route, cam, 1, 4);
    assert.equal(footprint.frame, 2);
    assert.deepEqual(footprint.box.map(Math.round), [720,780,1200,1020]);
    assert.ok(Math.abs(footprint.area - 86400) < 1e-6);
    assert.deepEqual(footprint, measureFootprint(route, cam, 2, 3));
    assert.ok(measureFootprint(route, cam, 1, 2).area < footprint.area);
    assert.deepEqual(measureFootprint(route, cam, 3, 4), { frame: 3, area: 0, box: [0,0,0,0], poly: [] });
    assert.deepEqual(measureFootprint(route, cam, 4, 4), { frame: undefined, area: 0, box: [0,0,0,0], poly: [] });
  });
  const arrow = { kind:"arrow", name:"turn", t0:0, until:2, at:{u:0,v:-5,y:1}, ground:0, target:{u:1,v:-5}, drop:1 };
  const staticCam = { ...cam, fps:30, frames:90, pose:() => cam.pose(1) };
  const boxAt = (f: number) => otherPieceBoxes([{ ...route, name:"lane" }, arrow], "lane", f, staticCam, motion);
  assert.equal(boxAt(30).length, 1);
  assert.notDeepEqual(boxAt(0), boxAt(30));
  assert.deepEqual(boxAt(60), []);
  const crossing = measureFootprint({ ...route, from: {u:0,v:1}, to: {u:0,v:-4} }, cam, 1, 2);
  assert.deepEqual(crossing.box.map(Math.round), [420,780,1500,1080]);
  assert.ok(Math.abs(crossing.area - 234000) < 0.01);
  const flat = { origin:[0,-8], along:[1,0], across:[0,1], ns:2, nd:2, step:8,
    hTop:[0,0,0,0], light:Array(12).fill(1), sun:[0,0,0,0] };
  const paint = { kind:"paint", ground:flat, at:{u:0,v:-6}, along:{u:1,v:0}, glyphs:["left"], cap:2 };
  assert.deepEqual(measureFootprint(paint, cam, 1, 2).box.map(Math.round), [768,677,1152,732]);
  assert.equal(measureFootprint(paint, cam, 1, 4).frame, 2);
  const { pos } = track.frameInputs(motion.FPS, motion, track.PHONE);
  const [u, v] = room.worldToRoom(pos[0], pos[2]);
  assert.ok(at.stdout.includes("faceToward: " + JSON.stringify({ u, v })));
  const noteEye = track.frameInputs(pin.frame, motion, track.PHONE).pos;
  const [nu, nv] = room.worldToRoom(noteEye[0], noteEye[2]);
  for (const kind of ["title", "dimension"]) {
    const noWhere = run("--note", "3", "--kind", kind, "--text", "West", "--ground", "0", "--t0", "1", "--dry-run");
    assert.equal(noWhere.status, 0, noWhere.stderr);
    assert.ok(noWhere.stdout.includes("faceToward: " + JSON.stringify({ u: nu, v: nv })));
  }
  const beforeBatch = calls().length;
  const batch = run("--note", "7", "--kind", "arrow", "--target-note", "2",
    "--note", "2", "--kind", "route", "--design", "paintedLane", "--along-walk", "6", "--ground", "0", "--dry-run");
  assert.equal(batch.status, 0, batch.stderr);
  assert.match(batch.stdout, /target: \{"u":1,"v":2\}/);
  assert.match(batch.stdout, /import note2_route_ground from "\.\/generated\/paint_note2-route\.json"/);
  assert.match(batch.stdout, /lane: 0\.5/);
  assert.match(batch.stderr, /uncaptured along/);
  assert.match(batch.stderr, /shorter or moved/);
  assert.equal(batch.stderr.trim().split(/\r?\n/).filter(s => /roadsurface reruns|uncaptured along/.test(s)).length, 1);
  assert.match(batch.stderr, /roadsurface reruns: --half 0\.50.*--half 0\.45.*--half 0\.40/);
  assert.match(batch.stdout, /extended.*last heading/);
  const [clear, ...roads] = calls().slice(beforeBatch);
  assert.equal(clear[1], "tools/vclear.py");
  assert.equal(clear.length, 9);
  assert.equal(clear.at(-1), "--profile", "the whole profile, not the line cut for people");
  for (const i of [4, 6]) assert.ok(Math.abs(Math.hypot(+clear[i]-3, +clear[i+1]+1) - 0.25) < 1e-9);
  assert.deepEqual(roads.map(a => a[a.indexOf("--half") + 1]), ["0.55", "0.5", "0.45", "0.4"]);
  assert.ok(roads.slice(1).every(a => a[a.indexOf("--slab") + 1] === "-0.06,0.08"));
  assert.equal(existsSync(join(root, "src/generated/paint_note2-route.json")), false);
  assert.equal(items(), before);
  assert.equal(existsSync(savedPath), false);
  write("measure.json", { stepAt: 2.3 });
  const beforeCut = calls().length;
  const truncated = run("--note", "1", "--kind", "route", "--along-walk", "6", "--ground", "0", "--dry-run");
  assert.equal(truncated.status, 0, truncated.stderr);
  assert.match(truncated.stderr, /the floor changes level after 2\.30 m; the lane stops at 2\.15 m/, "a warning");
  assert.doesNotMatch(truncated.stdout, /extended/);
  const cutCalls = calls().slice(beforeCut);
  assert.equal(cutCalls.length, 2);
  const [endU, endV] = cutCalls[1][3].split(",").map(Number);
  assert.ok(Math.abs(Math.hypot(endU - pin.point.u, endV - pin.point.v) - 2.15) < 1e-8);
  assert.ok(truncated.stdout.includes("to: " + JSON.stringify({ u: endU, v: endV })));
  write("measure.json", { stepAt: 1.1 });
  const short = run("--note", "1", "--kind", "route", "--along-walk", "6", "--ground", "0", "--no-stills");
  assert.equal(short.status, 1);
  assert.match(short.stderr, /the floor changes level after 1\.10 m; the lane stops at 0\.95 m \(under 1 m\)/);
  assert.equal(calls().length, beforeCut + 3);
  assert.equal(items(), before);
  write("measure.json", { samples: ["+0.000", "+0.030", "+0.050"] });
  const disagree = run("--note", "1", "--kind", "dimension", "--text", "Clearance", "--no-stills");
  assert.equal(disagree.status, 1);
  assert.match(disagree.stderr, /differ by 0\.050/);
  assert.equal(items(), before);
  write("measure.json", { samples: ["+0.000", "+0.005", "+0.010"] });
  const dimension = run("--note", "7", "--kind", "dimension", "--text", "Clearance", "--no-stills");
  assert.equal(dimension.status, 0, dimension.stderr);
  assert.match(items(), /top: 7\.2/);
  // A sign pinned on what it hangs from (the click is overhead) hangs from the click, with no vclear underside needed.
  const beforeSign = items();
  const sign = run("--note", "1", "--kind", "sign", "--design", "lightbox", "--text", "Exit", "--no-stills");
  assert.equal(sign.status, 0, sign.stderr);
  assert.match(items(), /kind: "sign"/);
  assert.match(items(), /hangTo: 10\b/);
  assert.match(items(), /design: "lightbox"/);
  assert.match(items(), /"y":9\.55/);
  assert.match(sign.stdout, /hangs from 10\.00 m \(the clicked point\)/);
  // A click below the structure: the measured underside, 0.45 m above the plate's top edge.
  const notes = (point: unknown) => write("review/notes.json", { notes: [{ ...pin, point }, { ...pin, id: 2, point: { u: 1, v: 2, y: 11 } }, { ...pin, id: 3, where: undefined }] });
  notes({ u: 3, v: -1, y: 1.2 });
  write("measure.json", { samples: ["+0.000", "+0.005", "+0.010"], underside: "3.40" });
  const low = run("--note", "1", "--kind", "sign", "--text", "Exit", "--no-stills");
  assert.equal(low.status, 0, low.stderr);
  assert.match(items(), /hangTo: 3\.4\b/);
  assert.match(items(), /"y":2\.95/);
  // More than 6 m above the ground is too high to hang from: it stops, saying why.
  write("measure.json", { samples: ["+0.000", "+0.005", "+0.010"] });
  const lofty = run("--note", "1", "--kind", "sign", "--text", "Exit", "--no-stills");
  assert.equal(lofty.status, 1);
  assert.match(lofty.stderr, /the nearest underside is 7\.\d\d m above the ground \(more than 6 m\).*nothing to hang from above/);
  assert.match(items(), /hangTo: 3\.4\b/, "nothing written");
  // With nothing overhead the recipe stops and nothing is written.
  notes({ u: 0.811, v: -2.247, y: -0.099 });
  write("measure.json", { samples: ["-0.105", "-0.116", "-0.099"], noOverhead: true,
    nearby: { u: 0.211, v: -2.247, y: 4.65 } });
  const sizeBefore = items();
  const noRoof = run("--note", "1", "--kind", "sign", "--text", "Exit", "--no-stills");
  assert.equal(noRoof.status, 1);
  assert.match(noRoof.stderr, /nothing to hang from above [-\d.]+,[-\d.]+: choose a spot under a ceiling or beam/);
  assert.ok(noRoof.stderr.includes("(0.211, -2.247), 0.60 m away (-0.60 m in U), underside at y=4.65 m"));
  assert.equal(items(), sizeBefore);
  assert.notEqual(items(), beforeSign);
  write("review/notes.json", { notes: [pin, { ...pin, id: 2, point: { u: 1, v: 2, y: 11 } }, { ...pin, id: 3, where: undefined }] });
  write("measure.json", { samples: ["+0.000", "+0.005", "+0.010"] });
  // A label sits 0.5 m from the pin toward where the walker stood and 0.25 m up; with a post, 1.1 m over the ground.
  const callout = run("--note", "1", "--kind", "label", "--design", "callout", "--text", "Pillar", "--text", "Cast iron", "--no-stills");
  assert.equal(callout.status, 0, callout.stderr);
  assert.match(items(), /kind: "label"/);
  assert.match(items(), /design: "callout"/);
  assert.match(items(), /anchor: \{"u":3,"v":-1,"y":10\}/);
  assert.match(items(), /sub: "Cast iron"/);
  assert.match(items(), /"y":10\.25/);
  const placard = run("--note", "2", "--kind", "label", "--design", "placard", "--text", "Pillar", "--no-stills");
  assert.equal(placard.status, 0, placard.stderr);
  assert.match(items(), /post: \{"floor":0\.005\}/);
  assert.match(items(), /"y":1\.105/);
  const stray = run("--note", "1", "--kind", "title", "--post", "--text", "Hall", "--no-stills");
  assert.equal(stray.status, 1);
  assert.match(stray.stderr, /--post only applies to a label/);
  // A ticker runs between two notes at their mean height, with rods up to the underside at the middle of the band.
  write("review/notes.json", { notes: [pin, { ...pin, id: 2, point: { u: 1, v: 2, y: 11 } }, { ...pin, id: 3, where: undefined },
    { ...pin, id: 4, point: { u: 6, v: -1, y: 10.1 } }, { ...pin, id: 5, point: { u: 6, v: -1, y: 10.5 } },
    { ...pin, id: 6, point: { u: 3.5, v: -1, y: 10 } }, floorPin] });
  write("measure.json", { samples: ["+0.000", "+0.005", "+0.010"], underside: "11.00" });
  const beforeTicker = calls().length;
  const ticker = run("--note", "1", "--kind", "ticker", "--design", "newsCrawl", "--text", "Live", "--text", "Trains running",
    "--to-note", "4", "--no-stills");
  assert.equal(ticker.status, 0, ticker.stderr);
  assert.match(items(), /kind: "ticker"/);
  assert.match(items(), /design: "newsCrawl"/);
  assert.match(items(), /label: "Live"/);
  assert.match(items(), /message: "Trains running \* "/);
  assert.match(items(), /from: \{"u":3,"v":-1\}/);
  assert.match(items(), /to: \{"u":6,"v":-1\}/);
  assert.match(items(), /y: 10\.05/);
  assert.match(items(), /rods: \{"toY":11,"every":2\}/);
  assert.match(ticker.stdout, /underside 11\.00 m at the middle of the band/);
  const [middle] = calls().slice(beforeTicker).filter(a => a[1] === "tools/vclear.py");
  assert.deepEqual([middle[2], middle[3], ...middle.slice(-3)], ["4.5", "-1", "--above", "10.05", "--profile"]);
  assert.equal(calls().slice(beforeTicker).filter(a => a[1] === "tools/vclear.py").length, 1, "no ground reading for a band");
  assert.doesNotMatch(ticker.stdout, /ground/);
  write("measure.json", { samples: ["+0.000", "+0.005", "+0.010"], noOverhead: true });
  const floating = run("--note", "1", "--kind", "ticker", "--text", "Live", "--to-note", "4", "--no-stills");
  assert.equal(floating.status, 0, floating.stderr);
  assert.match(floating.stdout + floating.stderr, /nothing overhead at the middle of the band/);
  assert.match(floating.stdout + floating.stderr, /floats at the pins.*--set <name>\.rods=/);
  assert.doesNotMatch(items().slice(items().indexOf("gfx-add: begin note1-ticker")), /rods/);
  for (const [args, message] of [
    [["--to-note", "5"], /differ by 0\.50 m in height \(limit 0\.3 m\)/],
    [["--to-note", "6"], /the two notes are 0\.50 m apart: a ticker needs at least 1 m/],
    [[], /ticker runs between two notes: add --to-note N \(the other end\), after --note 1/],
    [["--to", "5,5"], /ticker runs between two notes|takes its other end from --to-note only/],
    [["--to-note", "4", "--to", "5,5"], /takes its other end from --to-note only/],
    [["--to-note", "4", "--along-walk", "3"], /takes its other end from --to-note only/],
  ] as [string[], RegExp][]) {
    const refused = run("--note", "1", "--kind", "ticker", "--text", "Live", ...args, "--no-stills");
    assert.equal(refused.status, 1, args.join(" "));
    assert.match(refused.stderr, message, args.join(" "));
  }
  write("src/generated/floor.json", { x0: -100, z0: -100, res: 200, nx: 1, nz: 1, h: [4.3] });
  write("measure.json", { samples: ["+nan", "+nan", "+nan"], floor: 4.3, stepAt: 2.3 });
  const upper = run("--note", "2", "--kind", "route", "--along-walk", "6", "--no-stills");
  assert.equal(upper.status, 0, upper.stderr);
  assert.match(upper.stdout, /walk floor at frame 75: 4\.30/);
  assert.match(upper.stdout, /Ground footprint \d+ px2/);
  assert.ok(upper.stdout.trim().split(/\r?\n/).length <= 6);
  // The slab is relative to the mapped 4.3 m floor at the anchor.
  const mappedArgs = calls().filter(a => a[1] === "tools/roadsurface.py").at(-1)!;
  const bounds = mappedArgs[mappedArgs.indexOf("--slab") + 1].split(",").map(Number);
  assert.ok(Math.abs(bounds[0] + 0.06) < 0.01 && Math.abs(bounds[1] - 0.08) < 0.01);
  // Only wall recipes take the ground from wallat: every other kind still falls back to the walk's floor at the note's
  // frame when vclear finds no ground (an upper level), and says so.
  write("measure.json", { samples: ["+nan", "+nan", "+nan"], floor: 4.3 });
  for (const extra of [["arrow"], ["route", "--to", "1,4"], ["paint", "--glyph", "left", "--to", "1,4"],
    ["dimension", "--text", "Clearance"], ["title", "--text", "Hall"]]) {
    const kind = extra[0], beforeFallback = calls().length;
    const fallback = run("--note", "2", "--kind", ...extra, "--dry-run");
    assert.equal(fallback.status, 0, `${kind}: ${fallback.stderr}`);
    assert.match(fallback.stdout,
      new RegExp(`^note2-${kind} {2}vclear ground \\+nan; using the walk floor at frame 75: 4\\.30\\d m\\.$`, "m"), kind);
    const used = calls().slice(beforeFallback).map(a => a[1]);
    assert.ok(used.includes("tools/vclear.py") && !used.includes("tools/wallat.py"), `${kind}: ${used}`);
  }
  const unmapped = run("--at", "300,300", "--kind", "title", "--text", "Hall", "--dry-run");
  assert.equal(unmapped.status, 0, unmapped.stderr);
  const probeArgs = calls().at(-1)!;
  const absoluteBounds = probeArgs[probeArgs.indexOf("--slab") + 1].split(",").map(Number);
  assert.ok(Math.abs(absoluteBounds[0] - 4.24) < 0.01 && Math.abs(absoluteBounds[1] - 4.38) < 0.01);
  assert.equal(existsSync(join(root, "src/generated/paint_at1-title.json")), false);
  const surfaceFile = join(root, "src/generated/paint_note2-route.json");
  const prior = readFileSync(surfaceFile, "utf8");
  const shortened = JSON.parse(readFileSync(savedPath, "utf8"))["note2-route"].line;
  assert.ok(Math.abs(Math.hypot(shortened.to.u - shortened.from.u, shortened.to.v - shortened.from.v) - 2.15) < 1e-8);
  assert.deepEqual(JSON.parse(prior).to, [shortened.to.u, shortened.to.v]);
  rmSync(surfaceFile);
  const missingGrid = run("--set", "note2-route.lane=1.2", "--no-stills");
  assert.equal(missingGrid.status, 1);
  assert.match(missingGrid.stderr, /Missing ground import.*paint_note2-route\.json/);
  assert.doesNotMatch(missingGrid.stderr, /ENOENT/);
  writeFileSync(surfaceFile, prior);
  write("measure.json", { samples: ["+nan", "+nan", "+nan"], floor: 4.3, empty: true });
  const empty = run("--note", "2", "--kind", "route", "--to", "1,4", "--no-stills");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /No captured floor splats/);
  assert.equal(readFileSync(surfaceFile, "utf8"), prior);
  const upperArrow = run("--at", "0,0", "--t0", "100", "--kind", "arrow", "--dry-run");
  assert.equal(upperArrow.status, 1);
  assert.match(upperArrow.stdout, /aiming 3 m along the last heading/);
  assert.match(upperArrow.stderr, /No captured floor splats/);
  const hold = run("--at", "3,4", "--t0", "100", "--kind", "route", "--along-walk", "6", "--ground", "4.3", "--dry-run");
  assert.equal(hold.status, 0, hold.stderr);
  assert.match(hold.stdout, /Followed 0\.00 m of walk, extended 6\.00 m/);
  write("measure.json", { samples: ["+0.000", "+0.000", "+0.000"], legacy: true });
  const legacyGrid = run("--note", "7", "--kind", "paint", "--glyph", "left", "--to", "1,4", "--dry-run");
  assert.equal(legacyGrid.status, 0, legacyGrid.stderr);
  assert.match(legacyGrid.stdout, /coverage unknown/);
  const beforeBadNote = items();
  const savedBeforeBadNote = readFileSync(savedPath, "utf8");
  const callsBeforeBadNote = calls();
  write("package.json", { name: "fixture", type: "module", dependencies: { playcanvas: "*" } });
  const refusedEdit = run(...args, "--set", "note2-route.design=paintedLane");
  assert.equal(refusedEdit.status, 1);
  assert.match(refusedEdit.stderr, /PlayCanvas/);
  assert.equal(items(), beforeBadNote);
  assert.equal(readFileSync(savedPath, "utf8"), savedBeforeBadNote);
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  for (const invalid of [["--note", "9", "--kind", "arrow"], ["--at", "0,0", "--kind", "arrow", "--target-note", "9"],
    ["--at", "0,0", "--kind", "route", "--to-note", "9"]]) {
    const badNote = run(...args, ...invalid, "--no-stills");
    assert.equal(badNote.status, 1);
    assert.match(badNote.stderr, /9.*\?/);
    assert.equal(items(), beforeBadNote);
    assert.equal(readFileSync(savedPath, "utf8"), savedBeforeBadNote);
    assert.deepEqual(calls(), callsBeforeBadNote);
  }
  const add = run(...args, "--no-stills");
  assert.equal(add.status, 0, add.stderr);
  const saved = JSON.parse(readFileSync(savedPath, "utf8"))["note1-title"];
  assert.deepEqual(saved.faceToward, pin.where);
  assert.deepEqual(saved.anchor, { u: 3, v: -1 });
  assert.equal(saved.t0, pin.t);
  write("review/notes.json", { notes: [] });
  write("measure.json", { fail: true });
  const callsBeforeSet = calls().length;
  const set = run("--set", "note1-title.cap=1.2", "--stills-only");
  assert.equal(set.status, 1, set.stderr);
  assert.match(set.stdout, /FAIL - covered while read/);
  assert.match(items(), /cap: 1\.2/);
  assert.equal(JSON.parse(readFileSync(savedPath, "utf8"))["note1-title"].set.cap, 1.2);
  assert.doesNotMatch(set.stdout, /ground and underside|road surface|walk direction/);
  assert.match(set.stdout, /expected 44 s[\s\S]*visible: 42 px in its footprint; may not read/);
  assert.match(set.stdout.trimEnd(), /sheet tools\/out\/gfx\/sheet.jpg \(\d+ tiles\); project light: 42 px changed$/);
  assert.doesNotMatch(set.stdout, /[—·²]/);
  const [exportCall, coverCall, sheetCall, ...other] = calls().slice(callsBeforeSet);
  assert.deepEqual(exportCall, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/export-gfx.mts"]);
  assert.deepEqual(coverCall, ["-I", "tools/gfxcover.py", "--json", "tools/out/gfx_cover.json"]);
  assert.deepEqual(other, []);
  const tiles: ReturnType<typeof import("../src/gfxAddReport.ts").buildTiles> = JSON.parse(sheetCall[3]);
  assert.equal(tiles.filter(t => t.check === "light").length, 2);
  assert.ok(tiles.some(t => t.piece === "note1-title" && t.role === "cover" && t.frame === 6));
  const ground = tiles.filter(t => t.check === "ground");
  assert.equal(ground.length, 2);
  const groundDone = tiles.find(t => t.piece === ground[0].piece && t.role === "done")!.frame;
  assert.ok(groundDone >= 6 && groundDone < 20);
  assert.ok(ground.every(t => t.frame === groundDone && t.box?.length === 4 && t.box.every(Number.isFinite)));
  assert.ok(ground.every(t => Array.isArray(t.poly) && Array.isArray(t.exclude)));
  const { settled } = await projectModule("gfxPlan.ts");
  const title = { kind: "title", t0: pin.t, lines: ["West"], cap: 1.2 };
  assert.equal(tiles.find(t => t.piece === "note1-title" && t.role === "draws")?.frame,
    Math.round((pin.t + settled(title) / 2) * motion.FPS));
  writeFileSync(join(root, "src/gfxItems.ts"), items().replace(SENTINEL,
    '{ kind: "title", name: "hand", t0: 0, at: {u:2,v:0}, faceToward:{u:0,v:0}, cap:30, base:-10, lines:["Hall"] },\n    ' + SENTINEL));
  const after = items();
  const savedBeforeStills = readFileSync(savedPath, "utf8");
  const beforeStills = calls().length;
  const stills = run("--stills-only");
  assert.equal(stills.status, 1, stills.stderr);
  assert.match(stills.stdout, /not in pieces\.json: hand \(left as is\)/);
  assert.match(stills.stdout, /FAIL - covered while read/);
  const rerender = calls().slice(beforeStills);
  assert.deepEqual(rerender.map(a => a[1]), ["scripts/export-gfx.mts", "tools/gfxcover.py", "tools/gfxstills.py"]);
  const rerenderTiles: typeof tiles = JSON.parse(rerender[2][3]);
  assert.ok(rerenderTiles.filter(t => t.check === "ground").every(t => t.frame === groundDone));
  assert.ok(rerenderTiles.every(t => t.check !== "light" && t.piece !== "hand"));
  assert.ok(rerenderTiles.some(t => t.check === "ground" && t.exclude?.length === 1), JSON.stringify(rerenderTiles));
  assert.equal(readFileSync(savedPath, "utf8"), savedBeforeStills);
  assert.equal(items(), after);
  write("measure.json", { smallCaps: true });
  const beforePlainSet = calls().length;
  const plainSet = run("--set", "note1-title.cap=0.7");
  assert.equal(plainSet.status, 1, plainSet.stderr);
  assert.match(plainSet.stdout, /FAIL - capitals under 18 px/);
  assert.match(items(), /cap: 0\.7/);
  const editedCalls = calls().slice(beforePlainSet);
  assert.deepEqual(editedCalls.map(a => a[1]),
    ["scripts/export-gfx.mts", "tools/gfxcover.py", "tools/gfxstills.py"]);
  assert.ok((JSON.parse(editedCalls[2][3]) as typeof tiles).every(t => t.piece === "note1-title"));
  write("measure.json", { later: true });
  const eye = track.frameInputs(6, motion, track.PHONE).pos;
  const [nearU, nearV] = room.worldToRoom(eye[0] + 0.1, eye[2]);
  const later = run("--set", `note1-title.at=${JSON.stringify({u:nearU,v:nearV})}`,
    "--set", "note1-title.t0=0", "--set", `note1-title.base=${eye[1] + 4.3 - 0.35}`, "--no-stills");
  assert.equal(later.status, 0, later.stderr);
  assert.match(later.stdout, /covered later at 0\.47 s \(in passing\)/);
  assert.match(later.stdout, /the walk passes 0\.\d+ m from it at .* s; ask the user before moving it/);
  assert.doesNotMatch(later.stdout, /FAIL/);
  const legacy = before.replace(SENTINEL, "// existing project");
  writeFileSync(join(root, "src/gfxItems.ts"), legacy);
  const savedBeforeMarker = readFileSync(savedPath, "utf8"), beforeMarkerCalls = calls().length;
  for (const kind of ["route", "paint"]) {
    const missing = run("--at", "1,1", "--kind", kind, "--to", "5,1");
    assert.equal(missing.status, 1);
    assert.equal(missing.stderr.trimEnd().replaceAll("\r\n", "\n"),
      "Add this line inside items: [ in src/gfxItems.ts:\n    // gfx-add: new entries go above this line\nthen rerun");
    assert.equal(missing.stdout, "");
    assert.equal(calls().length, beforeMarkerCalls);
    assert.equal(items(), legacy);
    assert.equal(readFileSync(savedPath, "utf8"), savedBeforeMarker);
  }
  writeFileSync(join(root, "src/gfxItems.ts"), before);
  write("package.json", { name: "fixture", dependencies: { playcanvas: "*" } });
  const refused = run("--at", "1,1", "--kind", "arrow", "--ground", "0");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /PlayCanvas/);
  assert.equal(items(), before);
  write("src/place.json", { name: "", measured: null });
  const noSheet = run("--at", "1,1", "--kind", "title", "--ground", "0");
  assert.match(noSheet.stderr, /python -I tools\/placesheet.py/);
  assert.equal(items(), before);
});

test("a sign hangs from the clicked point when it is overhead, else from the lowest dense layer", timeout, async () => {
  const { signHang, denseLayers } = await import("../src/gfxAdd.ts");
  // (a) the click is 2.2 m or more above the ground: that is what it hangs from, whatever vclear found
  assert.equal(signHang(0, { y: 3.4 }, [{ underside: 2.5 }, { underside: NaN }, { underside: NaN }]), 3.4);
  assert.equal(signHang(0, { y: 2.3 }, []), 2.3);
  assert.notEqual(signHang(0.1, { y: 2.2 }, [{ underside: 5 }]), 2.2, "2.1 m above the ground is not overhead");
  // the profile line lists splat counts per 0.1 m: a sparse layer at 2.5 m (cables) is skipped for the vault at 2.9 m
  const profile = "   opacity by height above 2 m: 2.5:9 2.9:310 3.0:420 3.4:380 3.9:60";
  assert.deepEqual(denseLayers(profile), [2.9, 3.0, 3.4]);
  // (b) two of three points agree on the dense vault within 0.3 m: its height, not the first thin layer
  const layers = denseLayers(profile);
  assert.equal(signHang(0, { y: 1.5 }, [{ underside: 2.5, layers }, { underside: 2.5, layers: [3.0, 3.4] }, { underside: 2.5, layers: [2.9] }]), 2.9);
  assert.equal(signHang(0, null, [{ underside: 2.5 }, { underside: 2.55 }, { underside: 4.9 }]), 2.525, "without profiles, the reported layers");
  // girders: the points disagree, so the clicked point's own (the first sample) is used, not an average
  assert.equal(signHang(-0.1, { y: 1.6 }, [{ underside: 4.7 }, { underside: 5.4 }, { underside: 6.2 }]), 4.7);
  assert.equal(signHang(-0.1, { y: 1.6 }, [{ underside: 4.7, layers: [4.7] }, { underside: 4.8, layers: [4.8] }, { underside: 6.2 }]), 4.75);
  assert.equal(signHang(0, null, [{ underside: NaN }, { underside: NaN }, { underside: NaN }]), undefined);
});

test("CLI makes a neon from a note pinned on a wall: 0.01 m off the visible front, facing the walker, warning when too wide", { timeout: 40_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-neon-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ ...pin, point: null }, { ...pin, id: 2, point: { u: 1, v: 2, y: 1.6 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (python !== "fixture-python" || args[1] !== "tools/wallat.py") throw Error("Unexpected " + args[1]);
      return JSON.stringify({ at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.25 }) + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 15_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const word = run("--note", "2", "--kind", "neon", "--design", "bareTube", "--text", "Open", "--dry-run");
  assert.equal(word.status, 0, word.stderr);
  assert.match(word.stdout, /kind: "neon"/);
  assert.match(word.stdout, /design: "bareTube"/);
  assert.match(word.stdout, /at: \{"u":1\.01,"v":2\.01,"y":1\.6\}/); // 0.01 m out of the wall along its normal
  assert.match(word.stdout, /normal: \{"u":0,"v":-1\}/);
  assert.match(word.stdout, /text: "Open"/);
  assert.equal(word.stderr.trim(), "", "a short word fits the wall");
  const heart = run("--note", "2", "--kind", "neon", "--glyph", "heart", "--dry-run");
  assert.equal(heart.status, 0, heart.stderr);
  assert.match(heart.stdout, /shape: "heart"/);
  const long = run("--note", "2", "--kind", "neon", "--text", "Open all night every night", "--dry-run");
  assert.equal(long.status, 0, long.stderr);
  assert.match(long.stderr, /note2-neon {2}wider than the flat wall here \(2\.40 m\): make it narrower or move it/);
  assert.match(long.stdout, /text: "Open all night every night"/, "it stays at the pin");
  const none = run("--note", "2", "--kind", "neon", "--dry-run");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /note2-neon {2}note2-neon needs text or a shape/);
  const air = run("--note", "1", "--kind", "neon", "--text", "Open", "--dry-run");
  assert.equal(air.status, 1);
  assert.equal(air.stderr.trim(), "note1-neon  note 1 has no point on the scan: pin it on the wall itself");
  const both = run("--note", "2", "--kind", "neon", "--text", "Open", "--glyph", "star", "--dry-run");
  assert.equal(both.status, 1);
  assert.match(both.stderr, /takes text or a shape, not both/);
});


test("CLI makes a marquee from a note pinned on a wall: 0.01 m off the visible front, facing the walker, warning when too wide", { timeout: 40_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-marquee-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ ...pin, point: null }, { ...pin, id: 2, point: { u: 1, v: 2, y: 1.6 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (python !== "fixture-python" || args[1] !== "tools/wallat.py") throw Error("Unexpected " + args[1]);
      return JSON.stringify({ at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.25 }) + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 15_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const word = run("--note", "2", "--kind", "marquee", "--design", "carnival", "--text", "Open", "--dry-run");
  assert.equal(word.status, 0, word.stderr);
  assert.match(word.stdout, /kind: "marquee"/);
  assert.match(word.stdout, /design: "carnival"/);
  assert.match(word.stdout, /at: \{"u":1\.01,"v":2\.01,"y":1\.6\}/); // 0.01 m out of the wall along its normal
  assert.match(word.stdout, /normal: \{"u":0,"v":-1\}/);
  assert.match(word.stdout, /text: "Open"/);
  assert.doesNotMatch(word.stdout, /cap:/, "the capital height is the default, not written");
  assert.match(word.stderr, /note2-marquee {2}wider than the flat wall here \(2\.40 m\): make it narrower or move it/, "OPEN in 0.6 m capitals is 2.8 m");
  const short = run("--note", "2", "--kind", "marquee", "--text", "A", "--dry-run");
  assert.equal(short.status, 0, short.stderr);
  assert.match(short.stdout, /kind: "marquee"/);
  assert.doesNotMatch(short.stderr, /wider than/);
  const none = run("--note", "2", "--kind", "marquee", "--dry-run");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /note2-marquee {2}.*needs (text|words)/);
  const air = run("--note", "1", "--kind", "marquee", "--text", "Open", "--dry-run");
  assert.equal(air.status, 1);
  assert.equal(air.stderr.trim(), "note1-marquee  note 1 has no point on the scan: pin it on the wall itself");
  const small = run("--note", "2", "--kind", "marquee", "--text", "Open", "--set", "note2-marquee.cap=0.15", "--dry-run");
  assert.equal(small.status, 0, small.stderr);
  assert.match(small.stdout, /cap: 0\.15/, "--set changes the capitals, and the piece is rebuilt with them");
});
test("CLI makes a blade from a note pinned on a wall: the plate 0.01 m off the visible front, the sign sized to read, warning when the wall is too narrow for its plate", { timeout: 40_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-blade-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ ...pin, point: null }, { ...pin, id: 2, point: { u: 1, v: 2, y: 1.6 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (python !== "fixture-python" || args[1] !== "tools/wallat.py") throw Error("Unexpected " + args[1]);
      return JSON.stringify({ at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.25 }) + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 15_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const one = run("--note", "2", "--kind", "blade", "--design", "wroughtIron", "--text", "Bar", "--dry-run");
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /kind: "blade"/);
  assert.match(one.stdout, /design: "wroughtIron"/);
  assert.match(one.stdout, /at: \{"u":1\.01,"v":2\.01,"y":1\.6\}/); // 0.01 m out of the wall along its normal, at the pinned height
  assert.match(one.stdout, /normal: \{"u":0,"v":-1\}/);
  assert.match(one.stdout, /text: "Bar"/);
  assert.doesNotMatch(one.stdout, /\b(out|w|h):/, "a short word keeps the defaults");
  assert.equal(one.stderr.trim(), "", "a plate 0.2 m wide fits the wall");
  const two = run("--note", "2", "--kind", "blade", "--text", "Chemist", "--text", "Since 1904", "--dry-run");
  assert.equal(two.status, 0, two.stderr);
  assert.match(two.stdout, /text: "Chemist"/);
  assert.match(two.stdout, /sub: "Since 1904"/);
  assert.match(two.stdout, /\bw: 1\.\d+/);
  assert.match(two.stderr, /note2-blade {2}the blade is 1\.\d+ x [\d.]+ m, out to 1\.\d+ m \(defaults 0\.7 x 0\.5, out to 0\.9 m\)/);
  assert.doesNotMatch(two.stderr, /wider than the flat wall/);
  const tall = run("--note", "2", "--kind", "blade", "--text", "Bar", "--set", "note2-blade.h=3.4", "--dry-run");
  assert.equal(tall.status, 0, tall.stderr);
  assert.match(tall.stderr, /note2-blade {2}taller than the wall here \(clear to 3\.10 m\): make it smaller or move it/);
  assert.match(tall.stdout, /h: 3\.4/, "it stays at the pin");
  const none = run("--note", "2", "--kind", "blade", "--dry-run");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /note2-blade {2}note2-blade needs text/);
  const air = run("--note", "1", "--kind", "blade", "--text", "Bar", "--dry-run");
  assert.equal(air.status, 1);
  assert.equal(air.stderr.trim(), "note1-blade  note 1 has no point on the scan: pin it on the wall itself");
  const three = run("--note", "2", "--kind", "blade", "--text", "a", "--text", "b", "--text", "c", "--dry-run");
  assert.equal(three.status, 1);
  assert.match(three.stderr, /takes one or two lines of text, not 3/);
});

test("CLI makes a board hung when an underside is within 6 m above the ground at the note, else on the wall, as --mount says", { timeout: 60_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-board-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ ...pin, point: null }, { ...pin, id: 2, point: { u: 1, v: 2, y: 1.6 } }, { ...pin, id: 3, point: { u: 1, v: 2, y: 3.1 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  // vclear says the ground is 0.05 m and, when UNDERSIDE is set, that there is a ceiling at that height; wallat fits a flat wall 2.4 m wide
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (python !== "fixture-python") throw Error("Unexpected " + python);
      if (args[1] === "tools/wallat.py") {
        if (process.env.NOWALL) throw Error("no wall at " + args[2] + ": the plane fit is 0.31 m off");
        return JSON.stringify({ at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.25 }) + "\\n";
      }
      if (args[1] !== "tools/vclear.py") throw Error("Unexpected " + args[1]);
      const under = process.env.UNDERSIDE;
      if (args.includes("--nearby")) return JSON.stringify({ u: 1.3, v: 1.6, y: 4.75 });
      const lines = [];
      for (let k = 0; k < 3; k++) {
        lines.push("UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + "); ground +0.050 m; " +
          (under ? "underside overhead " + under + " m; clear 3.0 m; opacity in the gap 0.0" : "nothing dense overhead above 2.5 m"));
      }
      return lines.join("\\n") + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (under: string | undefined, ...args: string[]) => runWith({}, under, ...args);
  const runWith = (extra: Record<string, string>, under: string | undefined, ...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 30_000, env: { ...process.env, PYTHON: "fixture-python", ...(under ? { UNDERSIDE: under } : { UNDERSIDE: "" }), ...extra } });
  const board = (under: string | undefined, ...more: string[]) =>
    run(under, "--note", "2", "--kind", "board", "--text", "Gate 7", ...more, "--dry-run");
  const floor = (under: string | undefined, ...more: string[]) =>
    runWith({ NOWALL: "1" }, under, "--note", "2", "--kind", "board", "--text", "Gate 7", ...more, "--dry-run");

  // 3.35 m above the ground: hung, from the underside, 0.45 m of rod, facing where the note was read from
  const hung = floor("3.40");
  assert.equal(hung.status, 0, hung.stderr);
  assert.match(hung.stdout, /kind: "board"/);
  assert.match(hung.stdout, /mount: "hang"/);
  assert.match(hung.stdout, /hangTo: 3\.4\b/);
  assert.match(hung.stdout, /at: \{"u":1,"v":2,"y":2\.95\}/);
  assert.match(hung.stdout, /faceToward: \{"u":-4,"v":5\}/);
  assert.match(hung.stdout, /message: \["Gate 7"\]/);
  assert.match(hung.stdout, /wake: \{"within":6\}/, "ruling R3: it flips as the camera comes within 6 m");
  assert.match(hung.stderr + hung.stdout, /mount hang: an underside 3\.40 m is 3\.35 m above the ground/);
  // ruling R15: a click wallat accepts is a wall, even under a 3.4 m ceiling
  const underCeiling = board("3.40");
  assert.equal(underCeiling.status, 0, underCeiling.stderr);
  assert.match(underCeiling.stdout, /mount: "wall"/);
  assert.match(underCeiling.stderr + underCeiling.stdout, /mount wall: wallat accepts the click as a wall/);
  // a floor click (wallat refuses) under a 2.9 m ceiling hangs; with nothing overhead it fails with wallat's own message
  assert.match(floor("2.90").stdout, /mount: "hang"/);
  const bare = floor(undefined);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /no wall at 1,2,1\.6: the plane fit is 0\.31 m off; it does not hang either: nothing to hang from overhead/);
  assert.ok(bare.stderr.includes("0.50 m away (+0.30 m in U, -0.40 m in V)"));
  // the Queensboro deck, 4.95 m over a floor click, hangs it; past 6 m nothing does
  assert.match(floor("5.00").stdout, /mount: "hang"/);
  const high6 = floor("6.10");
  assert.equal(high6.status, 1);
  assert.match(high6.stderr, /no wall at .*; it does not hang either: the nearest underside is 6\.05 m above the ground \(more than 6 m\)/);
  // 3.4 m above it: the wall, 0.01 m off its visible front, facing the walker
  const high = board("5.00");
  assert.equal(high.status, 0, high.stderr);
  assert.match(high.stdout, /mount: "wall"/);
  assert.match(high.stdout, /at: \{"u":1\.01,"v":2\.01,"y":1\.6\}/);
  assert.match(high.stdout, /normal: \{"u":0,"v":-1\}/);
  assert.doesNotMatch(high.stdout, /hangTo/);
  assert.match(high.stderr + high.stdout, /mount wall: wallat accepts the click as a wall/);
  assert.equal(board(undefined).status, 0);
  assert.match(board(undefined).stdout, /mount: "wall"/, "nothing overhead: the wall");
  assert.match(floor("3.40", "--mount", "wall").stderr, /no wall at/, "--mount wall with no wall stops");
  // a click overhead is its own underside
  const overhead = runWith({ NOWALL: "1" }, "3.40", "--note", "3", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(overhead.status, 0, overhead.stderr);
  assert.match(overhead.stdout, /mount: "hang"/);
  assert.match(overhead.stdout, /hangTo: 3\.1\b/);
  // --mount decides
  assert.match(board("3.40", "--mount", "wall").stdout, /mount: "wall"/);
  const forced = floor(undefined, "--mount", "hang");
  assert.equal(forced.status, 1);
  assert.ok(forced.stderr.includes("0.50 m away (+0.30 m in U, -0.40 m in V)"));
  assert.match(forced.stderr, /nothing to hang from above [-\d.]+,[-\d.]+: choose a spot under a ceiling or beam, or use --mount wall/);
  assert.equal(run("3.4", "--note", "2", "--kind", "board", "--text", "X", "--mount", "sideways", "--dry-run").status, 1);
  // a message too long for the columns stops, naming the board and the limit
  const long = board("3.40", "--text", "A line much too long to fit");
  assert.equal(long.status, 1);
  assert.match(long.stderr, /board "note2-board": line 2 has 27 characters, the board fits 21/); // widened to 128 columns, the most
  const wide = board("5.00", "--design", "discWall", "--text", "WIDE");
  assert.equal(wide.status, 0, wide.stderr);
  assert.match(wide.stderr, /note2-board {2}wider than the flat wall here \(2\.40 m\): make it narrower or move it/);
  assert.match(wide.stdout, /design: "discWall"/);
  assert.equal(run("3.40", "--kind", "board", "--at", "1,2", "--text", "Gate", "--mount", "wall", "--dry-run").status, 1);
});

test("a board goes where it was asked, else on a wall wallat accepts, else hung under an underside within 6 m above the ground", { timeout: 10_000 }, () => {
  assert.deepEqual(measure.boardMount("wall", { y: 1.6 }, 0, 3.4), { mount: "wall", why: "--mount wall" });
  assert.equal(measure.boardMount("hang", { y: 1.6 }, 0, undefined).mount, "hang");
  // notes are mostly clicked on the floor: the Chambers ceiling at 2.5 m and the Queensboro deck at 4.75 m both hang it
  assert.deepEqual(measure.boardMount(undefined, { y: 0.02 }, 0.016, 2.5), { mount: "hang", why: "an underside 2.50 m is 2.48 m above the ground" });
  assert.equal(measure.boardMount(undefined, { y: -0.099 }, -0.105, 4.75).mount, "hang");
  assert.equal(measure.boardMount(undefined, null, 0, 4.75).mount, "hang", "no point: the ground decides");
  assert.equal(measure.boardMount(undefined, { y: 0 }, 0.05, 6.05).mount, "hang"); // exactly 6 m
  assert.deepEqual(measure.boardMount(undefined, { y: 0 }, 0.05, 6.06),
    { mount: "wall", why: "the nearest underside is 6.01 m above the ground (more than 6 m)" });
  assert.deepEqual(measure.boardMount(undefined, { y: 7.5 }, 0, 7.5), { mount: "hang", why: "the click is overhead" }, "however high");
  assert.deepEqual(measure.boardMount(undefined, { y: 1.6 }, 0.05, undefined), { mount: "wall", why: "nothing to hang from overhead" });
  assert.equal(measure.boardMount(undefined, { y: 1.6 }, 0.05, 3.4, true).mount, "wall"); // R15: wallat said yes
  assert.equal(measure.boardMount(undefined, { y: 1.6 }, 0.05, 3.4, false).mount, "hang");
  assert.equal(measure.boardMount("hang", { y: 1.6 }, 0.05, 3.4, true).mount, "hang");
  assert.deepEqual(measure.parseArgs(["--note", "2", "--kind", "board", "--mount", "hang"]).pieces[0].mount, "hang");
  assert.throws(() => measure.parseArgs(["--note", "2", "--kind", "board", "--mount", "up"]), /--mount needs wall or hang/);
});

test("a sign, a board or a screen hangs from the click overhead, or from an underside at most 6 m above the ground", timeout, () => {
  assert.equal(measure.HANG_WITHIN, 6);
  assert.deepEqual(measure.hangReach(0.016, { y: 0.02 }, 2.9), { ok: true, why: "an underside 2.90 m is 2.88 m above the ground" });
  assert.deepEqual(measure.hangReach(0, { y: 0 }, 6.2), { ok: false, why: "the nearest underside is 6.20 m above the ground (more than 6 m)" });
  assert.deepEqual(measure.hangReach(0, { y: 8.1 }, 8.1), { ok: true, why: "the click is overhead" });
  assert.equal(measure.hangReach(0, { y: 1.6 }, 6.2).ok, false, "a click under it is not overhead");
  assert.equal(measure.hangReach(4.3, null, 9.8).ok, true, "on an upper floor, from that floor");
});

test("vclear's full profile is read, not its line cut for people", timeout, () => {
  const line = "   profile: [[2.05, 9.1], [2.9, 310.4], [3.0, 420.0], [3.4, 380.2], [3.9, 60.0], [4.75, 1200.5]]";
  assert.deepEqual(measure.profileBins(line), [[2.05, 9.1], [2.9, 310.4], [3.0, 420.0], [3.4, 380.2], [3.9, 60.0], [4.75, 1200.5]]);
  assert.equal(measure.profileBins("   opacity by height above 2 m: 2.5:9 2.9:310"), undefined);
  assert.equal(measure.profileBins(undefined), undefined);
  assert.throws(() => measure.profileBins("   profile: [[2.05, 9.1], [2.9]]"), /vclear printed a profile that is not \[height, opacity\] pairs/);
  // the same dense layers from pairs as from the old text
  assert.deepEqual(measure.denseLayers([[2.5, 9], [2.9, 310], [3.0, 420], [3.4, 380], [3.9, 60]]), [2.9, 3.0, 3.4]);
  // a deck far above a run of thin layers is the densest, so it is the layer
  assert.deepEqual(measure.denseLayers([...Array.from({ length: 60 }, (_, i) => [2 + i * 0.05, 30] as [number, number]), [4.75, 600]]), [4.75]);
});

test("CLI makes a pylon from a note pinned on the ground: its point, the measured ground, facing where the walker stood, capitals sized to read", { timeout: 40_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-pylon-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ ...pin, id: 2, point: { u: 1, v: 2, y: 0.05 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (python !== "fixture-python" || args[1] !== "tools/vclear.py") throw Error("Unexpected " + args[1]);
      return [0, 1, 2].map(i => "UV (" + args[2 + i * 2] + ", " + args[3 + i * 2] + ") r 0.35: 100 splats; ground +0.050 m; nothing dense overhead above 2.5 m").join("\\n");
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 15_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const word = run("--note", "2", "--kind", "pylon", "--design", "digital", "--text", "Exit", "--text", "Lift", "--glyph", "left", "--glyph", "up", "--dry-run");
  assert.equal(word.status, 0, word.stderr);
  assert.match(word.stdout, /kind: "pylon"/);
  assert.match(word.stdout, /design: "digital"/);
  assert.match(word.stdout, /at: \{"u":1,"v":2\}/); // the note's point, no standoff: it stands on the ground
  assert.match(word.stdout, /ground: 0\.05\b/);
  assert.match(word.stdout, /faceToward: \{"u":-4,"v":5\}/); // where the walker stood
  assert.match(word.stdout, /lines: \["Exit","Lift"\]/);
  assert.match(word.stdout, /arrows: \["left","up"\]/);
  const cap = Number(/cap: ([\d.]+)/.exec(word.stdout)?.[1]);
  assert.ok(cap >= 0.18 && cap <= 0.35, `capitals ${cap}`);
  assert.equal(word.stderr.trim(), "", "short words fit the panel");
  const crowded = run("--note", "2", "--kind", "pylon", "--text", "Platform four and the river exit", "--dry-run");
  assert.equal(crowded.status, 0, crowded.stderr);
  assert.match(crowded.stderr, /note2-pylon {2}the words need a panel [\d.]+ m wide, wider than the 1\.4 m a pylon panel can be/);
  assert.match(crowded.stdout, /lines: \["Platform four and the river exit"\]/, "it stays as asked");
  const extra = run("--note", "2", "--kind", "pylon", "--text", "Exit", "--glyph", "left", "--glyph", "right", "--dry-run");
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /note2-pylon has 2 arrows for 1 lines/);
  const none = run("--note", "2", "--kind", "pylon", "--dry-run");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /note2-pylon needs text/);
});

test("CLI makes a screen from the user's clip: --src extracts it at the film's rate into public/screens/<piece>/, on the wall or hung", { timeout: 90_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-screen-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ ...pin, id: 2, point: { u: 1, v: 2, y: 1.6 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  writeFileSync(join(root, "clip.mp4"), "a clip of the user's");
  // wallat fits a wall 2.4 m wide (or refuses, NOWALL); vclear finds the ground and, with UNDERSIDE, a ceiling;
  // screenframes reads the clip as 1024x576 (or SQUARE) and writes its manifest; export-gfx, gfxcover and the stills answer as the real ones do
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const fs = require("node:fs");
    const cp = require("node:child_process");
    const record = args => fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
    cp.execFileSync = (cmd, args) => {
      if (cmd === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (args[1] === "scripts/export-gfx.mts" || args[1] === "tools/gfxcover.py") {
        const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
        const items = names.map(name => ({ name, kind: "screen", f0: 0, done: 6, f1: 20, inFrame: Array(20).fill(1), ground: false, rows: [] }));
        if (args[1] === "scripts/export-gfx.mts") {
          fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: 30, frames: 20, items }));
          return items.map(it => 'screen "' + it.name + '": draws 0.00-0.60 s').join("\\n");
        }
        fs.writeFileSync(args[3], JSON.stringify({ fps: 30, step: 8, items }));
        return "";
      }
      if (cmd !== "fixture-python") throw Error("Unexpected " + cmd);
      record(args.slice(1));
      if (args[1] === "tools/wallat.py") {
        if (process.env.NOWALL) throw Error("no wall at " + args[2] + ": the plane fit is 0.31 m off");
        return JSON.stringify({ at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.25 }) + "\\n";
      }
      if (args[1] === "tools/screenframes.py") {
        const [w, h] = process.env.SQUARE ? [512, 512] : [1024, 576];
        if (args.includes("--probe")) return JSON.stringify({ w, h }) + "\\n";
        const name = args[args.indexOf("--name") + 1], fps = Number(args[args.indexOf("--fps") + 1]);
        fs.mkdirSync("public/screens/" + name, { recursive: true });
        fs.writeFileSync("public/screens/" + name + "/manifest.json", JSON.stringify({ fps, count: 3, w, h, avg: [[0.1, 0.2, 0.3], [0.2, 0.2, 0.2], [0.3, 0.2, 0.1]] }));
        return "Added /public/screens/ to .gitignore before extracting the footage.\\n"
          + "public/screens/" + name + "/: 3 frames at " + fps + " fps, " + w + "x" + h + " (from clip.mp4)\\n";
      }
      if (args[1] !== "tools/vclear.py") throw Error("Unexpected " + args[1]);
      const under = process.env.UNDERSIDE;
      return [0, 1, 2].map(k => "UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + "); ground +0.050 m; " +
        (under ? "underside overhead " + under + " m; clear 3.0 m; opacity in the gap 0.0" : "nothing dense overhead above 2.5 m")).join("\\n") + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (extra: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 30_000, env: { ...process.env, PYTHON: "fixture-python", UNDERSIDE: "", ...extra } });
  const calls = () => existsSync(join(root, "calls.jsonl")) ? readFileSync(join(root, "calls.jsonl"), "utf8").trimEnd().split("\n").map(s => JSON.parse(s) as string[]) : [];
  const frames = (args: string[]) => args[0] === "tools/screenframes.py";

  // a dry run reads the clip's size and writes nothing
  const ignore = join(root, ".gitignore"), legacy = "/public/scan/\r\n/tools/out/";
  writeFileSync(ignore, legacy);
  const dry = run({}, "--note", "2", "--kind", "screen", "--src", "clip.mp4", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /kind: "screen"/);
  assert.match(dry.stdout, /mount: "wall"/);
  assert.match(dry.stdout, /at: \{"u":1\.01,"v":2\.01,"y":1\.6\}/);
  assert.match(dry.stdout, /w: 1\.6,\n {2}h: 0\.9,\n {2}src: "note2-screen"/);
  assert.match(dry.stderr + dry.stdout, /mount wall: wallat accepts the click as a wall/);
  assert.deepEqual(calls().filter(frames), [["tools/screenframes.py", join(root, "clip.mp4"), "--probe"]]);
  assert.equal(existsSync(join(root, "public/screens")), false, "a dry run extracts nothing");
  assert.equal(readFileSync(ignore, "utf8"), legacy);
  // no clip, a clip on another kind, a clip that is not there
  assert.match(run({}, "--note", "2", "--kind", "screen", "--dry-run").stderr, /note2-screen needs --src <clip or image>: the user's own footage or picture/);
  assert.match(run({}, "--note", "2", "--kind", "neon", "--text", "Open", "--src", "clip.mp4", "--dry-run").stderr, /--src only applies to a screen/);
  assert.match(run({}, "--note", "2", "--kind", "screen", "--src", "nothing.mp4", "--dry-run").stderr, /--src nothing\.mp4: no such file/);
  // hung when wallat refuses and a ceiling is near; a square clip makes a square picture, narrowed so its bottom stays
  // 2.1 m over the floor
  const hung = run({ NOWALL: "1", UNDERSIDE: "3.40", SQUARE: "1" }, "--note", "2", "--kind", "screen", "--design", "bezel", "--src", "clip.mp4", "--dry-run");
  assert.equal(hung.status, 0, hung.stderr);
  assert.match(hung.stdout, /mount: "hang"/);
  assert.match(hung.stdout, /hangTo: 3\.4/);
  assert.match(hung.stdout, /w: 0\.76,\n {2}h: 0\.76,/);
  assert.match(hung.stderr + hung.stdout, /note2-screen {2}narrowed to 0\.76 m wide so its bottom stays 2\.1 m over the floor/);
  // the real run extracts the clip at the film's frame rate into the piece's folder, then writes the entry
  const real = run({}, "--note", "2", "--kind", "screen", "--src", "clip.mp4", "--no-stills");
  assert.equal(real.status, 0, real.stderr + real.stdout);
  assert.deepEqual(calls().filter(frames).at(-1), ["tools/screenframes.py", join(root, "clip.mp4"), "--name", "note2-screen", "--fps", "30"]);
  assert.ok(existsSync(join(root, "public/screens/note2-screen/manifest.json")));
  assert.match(real.stdout, /Added \/public\/screens\/ to \.gitignore/);
  assert.match(real.stdout, /3 frames at 30 fps/);
  const items = () => readFileSync(join(root, "src/gfxItems.ts"), "utf8").replace(/\r\n/g, "\n"); // CRLF in a Windows checkout
  assert.match(items(), /src: "note2-screen"/);
  assert.match(items(), /h: 0\.9/);
  // a rebuild takes its height from the folder's manifest; it extracts nothing again
  const before = calls().filter(frames).length;
  const wider = run({}, "--set", "note2-screen.w=2", "--no-stills");
  assert.equal(wider.status, 0, wider.stderr + wider.stdout);
  assert.match(items(), /w: 2,\n\s+h: 1\.125/);
  assert.equal(calls().filter(frames).length, before);
  assert.match(run({}, "--help").stdout, /--src <clip or image>/);
  // review r4, Important 1: hung, the first write narrows it and saves that; a --set of another field keeps the size
  const square = { NOWALL: "1", UNDERSIDE: "3.40", SQUARE: "1" };
  const first = run(square, "--note", "2", "--kind", "screen", "--design", "bezel", "--src", "clip.mp4", "--no-stills");
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.match(items(), /w: 0\.76,/);
  const pieces = join(root, "tools/out/gfx/pieces.json");
  assert.deepEqual(JSON.parse(readFileSync(pieces, "utf8"))["note2-screen"].sized, { w: 0.76 });
  const loop = run(square, "--set", "note2-screen.loop=true", "--no-stills");
  assert.equal(loop.status, 0, loop.stderr + loop.stdout);
  assert.match(items(), /w: 0\.76,/);
  assert.match(items(), /loop: true/);
  // an entry saved before the 2.1 m rule (no sized) keeps its 1.6 m and only warns
  const old = JSON.parse(readFileSync(pieces, "utf8"));
  delete old["note2-screen"].sized;
  writeFileSync(pieces, JSON.stringify(old, null, 2) + "\n");
  const kept = run(square, "--set", "note2-screen.loop=false", "--no-stills");
  assert.equal(kept.status, 0, kept.stderr + kept.stdout);
  assert.match(items(), /w: 1\.6,/);
  assert.doesNotMatch(kept.stderr + kept.stdout, /narrowed/);
});

test("CLI reads vclear's whole profile, hangs from a deck over a floor click, sizes lettering where it is read, and offers to stand a corner ticker out", { timeout: 90_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-measure-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  // The fixture walk heads along +u from u 0.32 to 2.32, looking +u, for 9.6 s. Note 7 is a floor click 20 m ahead (its
  // note read late, at 9 s); 8 a floor click 7 m ahead; 9 and 10 the two faces of a pillar's corner, 12 m ahead.
  const where = { u: 2.32, v: 0 };
  write("review/notes.json", { notes: [
    { id: 7, t: 9, frame: 270, text: "deck", point: { u: 20, v: 0, y: -0.099 }, where },
    { id: 8, t: 6, frame: 180, text: "board", point: { u: 7, v: 0.3, y: 0.05 }, where },
    { id: 9, t: 6, frame: 180, text: "corner a", point: { u: 12, v: 1.3, y: 2.4 }, where },
    { id: 10, t: 6, frame: 180, text: "corner b", point: { u: 12.8, v: 0.5, y: 2.4 }, where },
  ] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  // vclear as at Queensboro (DECK): the clicked point sees nothing dense, the two beside it a deck at 4.7 and 4.8 m over a
  // long run of thin layers, so its line for people stops before the deck; --profile prints all of it. With CEILING,
  // every point sees an underside at that height. wallat finds the pillar's two faces (u = 12 facing -u, v = 0.5 facing
  // -v) and nothing else.
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const fs = require("node:fs");
    const cp = require("node:child_process");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
      ${PROBE_ANSWER}
      if (python !== "fixture-python") throw Error("Unexpected " + python);
      fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
      if (args[1] === "tools/wallat.py") {
        const [u, v, y] = args[2].split(",").map(Number);
        if (Math.abs(u - 12) < 1e-6) return JSON.stringify({ at: [12, v, y], normal: [-1, 0], along: [0, 1], ground: 0, width: 1, top: 4, rms: 0.01 }) + "\\n";
        if (Math.abs(v - 0.5) < 1e-6) return JSON.stringify({ at: [u, 0.5, y], normal: [0, -1], along: [-1, 0], ground: 0, width: 1, top: 4, rms: 0.01 }) + "\\n";
        throw Error("no wall at " + args[2] + ": more than 20 degrees from vertical (88 degrees)");
      }
      if (args[1] !== "tools/vclear.py") throw Error("Unexpected " + args[1]);
      const profile = args.includes("--profile"), lines = [];
      for (let k = 0; k < 3; k++) {
        const at = "UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + ") r 0.35: 900 splats; ";
        let bins;
        if (process.env.CEILING) {
          const c = Number(process.env.CEILING);
          lines.push(at + "ground +0.050 m; underside overhead " + c.toFixed(2) + " m; clear 2.85 m; opacity in the gap 0.0");
          bins = [[c, 300]];
        } else {
          const peak = [undefined, 2.3, 3.4][k];
          // three-digit thin layers every 0.05 m up to 4.65 m fill the 400 characters before the deck
          bins = Array.from({ length: 54 }, (_, i) => [+(2 + 0.05 * i).toFixed(2), Math.abs(2 + 0.05 * i - peak) < 0.01 ? 500 : 100]);
          if (k === 1) bins.push([4.7, 2100], [4.75, 2000]);
          if (k === 2) bins.push([4.8, 2200]);
          lines.push(at + "ground -0.105 m; " + (k ? "underside overhead " + (k === 1 ? "4.70" : "4.80") + " m; clear 4.9 m; opacity in the gap 9.0"
            : "nothing dense overhead above 2.5 m"));
        }
        const people = bins.map(([h, c]) => h.toFixed(1) + ":" + c).join(" "); // as vclear prints them, cut at 400
        lines.push("   opacity by height above 2 m: " + (people.length > 400 ? people.slice(0, 400) + " ..." : people));
        if (profile) lines.push("   profile: " + JSON.stringify(bins));
      }
      return lines.join("\\n") + "\\n";
    };
    require("node:module").syncBuiltinESMExports();`);
  const run = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, PYTHON: "fixture-python", CEILING: "", ...env } });
  const calls = () => existsSync(join(root, "calls.jsonl")) ? readFileSync(join(root, "calls.jsonl"), "utf8").trimEnd().split("\n").map(l => JSON.parse(l) as string[]) : [];
  /** The last entry a dry run previews, after any --set in the batch. Its fields are JSON after their names. */
  const entry = (stdout: string, kind: string) => {
    const pattern = new RegExp(`^\\{\\n  kind: "${kind}"[\\s\\S]*?\\n\\}$`, "gm");
    const block = [...stdout.replaceAll("\r\n", "\n").matchAll(pattern)].at(-1);
    assert.ok(block, stdout);
    return JSON.parse(block[0].replace(/^ {2}(\w+): /gm, '  "$1": '));
  };
  const projectModule = (file: string) => import(pathToFileURL(join(root, "src", file)).href);
  const [motion, gfxResolve, gfxReading, gfxPlan] = await Promise.all(["motion.ts", "gfxResolve.ts", "gfxReading.ts", "gfxPlan.ts"].map(projectModule));
  const cam = gfxResolve.filmCamFromMotion(motion);
  const focal = cam.frameSize[0] / 2 / Math.tan(cam.hFov / 2 * Math.PI / 180);
  /** How far the check reads the written piece from, and its capitals' height there in px. */
  const check = (item: Record<string, unknown>) => {
    const resolved = gfxResolve.resolveGfx({ items: [item], light: { exposure: 1, wb: [1, 1, 1] }, textured: false,
      fonts: { head: "Archivo", headWeight: 800, body: "Archivo", bodyWeight: 400 }, colors: { plate: "#000000", accent: "#ffffff", ink: "#ffffff", inkDim: "#cccccc" } }, cam).items[0];
    const seen = gfxReading.readingDistance(resolved, cam);
    assert.ok(seen, `${item.name} is seen finished and whole`);
    return { ...seen, px: gfxPlan.faceOf(resolved).capM * focal / seen.distance };
  };

  // (a) Queensboro: the deck is only in the whole profile. The clicked point sees nothing dense and the thin layers beside
  // it disagree, so the line for people would leave it nothing to hang from.
  const sign = run({}, "--note", "7", "--kind", "sign", "--text", "Exit", "--t0", "1", "--dry-run");
  assert.equal(sign.status, 0, sign.stderr);
  assert.match(sign.stdout, /note7-sign {2}hangs from 4\.75 m\./);
  const plate = entry(sign.stdout, "sign");
  assert.equal(plate.hangTo, 4.75);
  assert.ok(calls().filter(a => a[1] === "tools/vclear.py").every(a => a.includes("--profile")));
  // (c) sized to read where the check reads it: the farthest it is finished and whole (about 19.4 m, just after 3.3 s),
  // not from the note's camera 17.7 m off at 9 s
  const read = check(plate);
  assert.ok(read.distance > 19 && read.distance < 20, `${read.distance}`);
  assert.ok(read.px >= 24 - 0.1 && read.px < 25.5, `${read.px} px from ${read.distance} m`);
  assert.match(sign.stdout, new RegExp(`note7-sign {2}reading distance ${read.distance.toFixed(1)} m, the farthest it is seen finished and whole with nothing in front \\(3\\.\\d\\d s\\)\\.`));
  assert.ok((plate.h as number) * 0.3 * focal / 17.68 > 25, "larger than the note's camera asked for");
  // the probe asked gfxcover about this piece before it was written: where it is read, the face it shows from the front
  const probe = JSON.parse(readFileSync(join(root, "tools/out/gfx/reading-probe.json"), "utf8"));
  assert.equal(probe.items[0].name, "note7-sign");
  assert.equal(probe.cam.length, cam.frames);
  // (e) the scan in front of it from 3 to 4 s (a stair, a column): those frames are not where it is read, however far;
  // it is sized from the farthest frame nothing hides it on, nearer, so it is smaller
  const hidden = run({ HIDDEN: "3-4" }, "--note", "7", "--kind", "sign", "--text", "Exit", "--t0", "1", "--dry-run");
  assert.equal(hidden.status, 0, hidden.stderr);
  const moment = /note7-sign {2}reading distance ([\d.]+) m, the farthest it is seen finished and whole with nothing in front \((\d+\.\d\d) s\)\./.exec(hidden.stdout);
  assert.ok(moment, hidden.stdout);
  assert.ok(Number(moment[2]) >= 4 && Number(moment[1]) < read.distance, moment[0]);
  assert.ok((entry(hidden.stdout, "sign").h as number) < (plate.h as number), "sized for nearer");
  // hidden the whole time it is finished: today's fallback, the note's camera, and its line
  const never = run({ HIDDEN: "0-99" }, "--note", "7", "--kind", "sign", "--text", "Exit", "--t0", "1", "--dry-run");
  assert.equal(never.status, 0, never.stderr);
  assert.match(never.stdout, /note7-sign {2}never seen finished, whole and clear of the scan on the walk: using the note's camera for the reading distance\./);

  // (b) a board clicked on the floor under a 2.9 m ceiling, where wallat finds no wall: it hangs; its one line is one row
  // of flaps, grown to read from where it is read once it wakes and flips
  const board = run({ CEILING: "2.9" }, "--note", "8", "--kind", "board", "--design", "splitFlap", "--text", "Gate 7", "--dry-run");
  assert.equal(board.status, 0, board.stderr);
  const flaps = entry(board.stdout, "board");
  assert.equal(flaps.mount, "hang");
  assert.equal(flaps.hangTo, 2.9);
  assert.equal(flaps.rows, undefined, "a row for its one line: the default");
  assert.ok((flaps.scale as number) > 1, JSON.stringify(flaps));
  const flapRead = check(flaps);
  assert.ok(flapRead.px >= 24 - 0.1, `${flapRead.px} px`);
  assert.match(board.stdout, /mount hang: an underside 2\.90 m is 2\.85 m above the ground/);
  // A timing edit in the same batch rebuilds the saved first write at a different reading distance.
  const laterSign = run({}, "--note", "7", "--kind", "sign", "--text", "Exit", "--t0", "1", "--set", "note7-sign.t0=5", "--dry-run");
  assert.equal(laterSign.status, 0, laterSign.stderr);
  const keptPlate = entry(laterSign.stdout, "sign");
  assert.deepEqual([keptPlate.t0, keptPlate.w, keptPlate.h], [5, plate.w, plate.h]);
  assert.match(laterSign.stderr, /current reading would choose .*--set note7-sign\.h=[\d.]+/);
  const laterBoard = run({ CEILING: "2.9" }, "--note", "8", "--kind", "board", "--design", "splitFlap", "--text", "Gate 7",
    "--set", "note8-board.t0=8", "--dry-run");
  assert.equal(laterBoard.status, 0, laterBoard.stderr);
  const keptBoard = entry(laterBoard.stdout, "board");
  assert.deepEqual([keptBoard.t0, keptBoard.scale], [8, flaps.scale]);
  assert.match(laterBoard.stderr, /current reading would choose .*--set note8-board\.scale=[\d.]+/);
  // more than 6 m up, nothing hangs it and wallat's refusal says so
  const lofty = run({ CEILING: "6.2" }, "--note", "8", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(lofty.status, 1);
  assert.match(lofty.stderr, /no wall at .*; it does not hang either: the nearest underside is 6\.15 m above the ground \(more than 6 m\)/);

  // (d) a ticker from one face of the pillar's corner to the other stays at its pins (ruling R23), and warns with the
  // --set of `from` and `to` that stands it out along the faces' bisector, its housing 0.08 m clear of each face; the
  // underside for its rods is measured where it stands
  const before = calls().length;
  const ticker = run({ CEILING: "3.6" }, "--note", "9", "--kind", "ticker", "--text", "Main hall", "--to-note", "10", "--dry-run");
  assert.equal(ticker.status, 0, ticker.stderr);
  const band = entry(ticker.stdout, "ticker");
  assert.deepEqual([band.from, band.to], [{ u: 12, v: 1.3 }, { u: 12.8, v: 0.5 }]);
  const warning = /^note9-ticker {2}(the two notes are on faces 90 degrees apart \(a corner\): .*)$/m.exec(ticker.stderr)?.[1];
  assert.ok(warning, ticker.stderr);
  const offer = Object.fromEntries([...warning.matchAll(/--set 'note9-ticker\.(from|to)=(\{[^']+\})'/g)].map(m => [m[1], JSON.parse(m[2])]));
  const shift = { u: offer.from.u - 12, v: offer.from.v - 1.3 };
  assert.ok(shift.u < -0.3 && Math.abs(shift.u - shift.v) < 1e-6, JSON.stringify(offer));
  assert.ok(Math.abs(offer.to.u - 12.8 - shift.u) < 1e-6 && Math.abs(offer.to.v - 0.5 - shift.v) < 1e-6);
  assert.match(warning, new RegExp(`move it ${Math.hypot(shift.u, shift.v).toFixed(2)} m out`));
  const used = calls().slice(before);
  assert.deepEqual(used.filter(a => a[1] === "tools/wallat.py").map(a => [a[2], a[4]]), [["12,1.3,2.4", "2.32,0"], ["12.8,0.5,2.4", "2.32,0"]]);
  const middle = used.find(a => a[1] === "tools/vclear.py")!;
  assert.ok(Math.abs(Number(middle[2]) - 12.4) < 1e-6 && Math.abs(Number(middle[3]) - 0.9) < 1e-6, middle.join(" "));
  assert.deepEqual(band.rods, { toY: 3.6, every: 2 });
});

test("parseArgs takes --src for the piece it follows", timeout, () => {
  assert.equal(parseArgs(["--note", "2", "--kind", "screen", "--src", "C:/clips/a.mp4"]).pieces[0].src, "C:/clips/a.mp4");
  assert.throws(() => parseArgs(["--src", "a.mp4"]), /Start a piece with --note or --at before --src/);
});

test("CLI lets an unposted label write on uneven ground using the walk floor in its heading, while a placard or --post stops; --set t0 keeps saved sizes", { timeout: 120_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-task3-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  const note1 = { id: 1, t: 2.5, frame: 75, text: "object", point: { u: 3, v: -1, y: 1.5 }, where: { u: -4, v: 5 } };
  const note2 = { id: 2, t: 2.5, frame: 75, text: "floor", point: { u: 3, v: -1, y: 0 }, where: { u: -4, v: 5 } };
  write("review/notes.json", { notes: [note1, note2] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), "- Approved by the user: motion v3, script");
  writeFileSync(join(root, "tools-fixture.cjs"), `
const fs = require("node:fs");
const cp = require("node:child_process");
const cfg = () => JSON.parse(fs.readFileSync("measure.json", "utf8"));
cp.execFileSync = (cmd, args) => {
  if (cmd === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return "";
  ${PROBE_ANSWER}
  const f = cfg();
  if (args[1] === "scripts/export-gfx.mts") {
    const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
    const items = names.map(name => ({ name, kind: name.split("-").pop(), f0: 0, done: 6, f1: 20, inFrame: Array(20).fill(1) }));
    fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: 30, frames: 20, items }));
    return items.map(it => it.kind + ' "' + it.name + '": draws 0.00-0.20 s\\n  capitals about 28-30 px on a 1920x1080 frame while it can be read').join("\\n");
  }
  if (args[1] === "tools/gfxcover.py") {
    const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
    const items = names.map(name => ({ name, kind: name.split("-").pop(), ground: false, rows: [[0.2, 0]] }));
    fs.writeFileSync(args[3], JSON.stringify({ fps: 30, step: 8, items }));
    return "";
  }
  if (args[1] === "tools/wallat.py") throw Object.assign(new Error("no wall"), { status: 2, stderr: "no wall\\n" });
  if (args[1] === "tools/vclear.py") {
    const s = f.samples;
    const overhead = f.underside ? "underside overhead " + f.underside + " m; clear 2.90 m; opacity in the gap 0.0" : "nothing dense overhead above 2.5 m";
    return [0, 1, 2].map(k => "UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + ") r 0.35: 100 splats; ground " + s[k] + " m; " + overhead).join("\\n") + "\\n";
  }
  throw Error("Unexpected " + args.join(" "));
};
require("node:module").syncBuiltinESMExports();
`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const items = () => readFileSync(join(root, "src/gfxItems.ts"), "utf8");
  const saved = () => JSON.parse(readFileSync(join(root, "tools/out/gfx/pieces.json"), "utf8"));

  // Uneven ground (0.98, 0.98, 0.21): callout writes an entry and notes walk floor in heading (not stderr warning)
  write("measure.json", { samples: ["+0.980", "+0.980", "+0.210"] });
  // Same-command switch to placard over uneven ground must stop and write nothing
  const sameCmdPlacard = run("--note", "1", "--kind", "label", "--design", "callout", "--text", "Column", "--set", "note1-label.design=placard", "--no-stills");
  assert.equal(sameCmdPlacard.status, 1, "same-command placard over uneven ground must stop");
  assert.doesNotMatch(items(), /note1-label/, "nothing written when same-command placard stops");
  const callout = run("--note", "1", "--kind", "label", "--design", "callout", "--text", "Column", "--no-stills");
  assert.equal(callout.status, 0, callout.stderr);
  assert.match(items(), /name: "note1-label"/);
  assert.match(callout.stdout.split(/\r?\n/)[0], /walk floor/, "reported in the piece heading");
  assert.doesNotMatch(callout.stderr, /Ground samples differ/);
  assert.equal(saved()["note1-label"].groundUnmeasured, true, "records unmeasured ground flag");
  // Later --set to placard or adding a post on an unmeasured label must stop and leave files untouched
  const beforeSwitch = items();
  const toPlacard = run("--set", "note1-label.design=placard", "--no-stills");
  assert.equal(toPlacard.status, 1, "later --set design=placard must stop");
  assert.match(toPlacard.stderr, /no measured ground.*--ground/);
  assert.equal(items(), beforeSwitch);
  const toPost = run("--set", 'note1-label.post={"floor":0.2}', "--no-stills");
  assert.equal(toPost.status, 1, "later --set post must stop");
  assert.match(toPost.stderr, /no measured ground.*--ground/);
  assert.equal(items(), beforeSwitch);
  // Rerunning with --ground succeeds and clears the unmeasured flag
  const withGround = run("--note", "1", "--kind", "label", "--design", "placard", "--text", "Column", "--ground", "0.2", "--dry-run");
  assert.equal(withGround.status, 0, withGround.stderr);
  assert.match(withGround.stdout, /post: \{"floor":0\.2\}/);
  // Same uneven ground stops a placard and stops a --post label
  const placard = run("--note", "1", "--kind", "label", "--design", "placard", "--text", "Column", "--dry-run");
  assert.equal(placard.status, 1);
  assert.match(placard.stderr, /Ground samples differ by 0\.770 m/);
  const posted = run("--note", "1", "--kind", "label", "--text", "Column", "--post", "--dry-run");
  assert.equal(posted.status, 1);
  assert.match(posted.stderr, /Ground samples differ by 0\.770 m/);

  // Add a pylon ("Uptown" + left arrow) and a hung discWall ("UPTOWN 2 MIN") on even ground, then --set t0 on all three
  write("measure.json", { samples: ["+0.000", "+0.000", "+0.000"], underside: "6.00" });
  const addBoth = run(
    "--note", "2", "--kind", "pylon", "--text", "Uptown", "--glyph", "left",
    "--note", "2", "--kind", "board", "--design", "discWall", "--text", "UPTOWN 2 MIN",
    "--no-stills",
  );
  assert.equal(addBoth.status, 0, addBoth.stderr);
  const loadGfxItems = async (tag: string) => {
    const { GFX } = await import(`${pathToFileURL(join(root, "src/gfxItems.ts")).href}?${tag}`);
    return Object.fromEntries(GFX.items.map((it: Record<string, unknown>) => [it.name as string, it])) as Record<string, Record<string, unknown>>;
  };
  const writtenBefore = await loadGfxItems("before");
  const sizesOf = (byName: Record<string, Record<string, unknown>>) => ({
    label: { w: byName["note1-label"].w, h: byName["note1-label"].h },
    pylon: { cap: byName["note2-pylon"].cap },
    board: { scale: byName["note2-board"].scale, cols: byName["note2-board"].cols, rows: byName["note2-board"].rows },
  });
  const sizesBefore = sizesOf(writtenBefore);
  assert.ok(typeof sizesBefore.pylon.cap === "number", `expected written pylon cap, got ${JSON.stringify(sizesBefore.pylon)}`);
  assert.ok(typeof sizesBefore.board.scale === "number" || typeof sizesBefore.board.cols === "number",
    `expected written board size, got ${JSON.stringify(sizesBefore.board)}`);
  const retime = run(
    "--set", "note1-label.t0=4",
    "--set", "note2-pylon.t0=4",
    "--set", "note2-board.t0=4",
    "--no-stills",
  );
  assert.equal(retime.status, 0, retime.stderr);
  const writtenAfter = await loadGfxItems("after");
  assert.deepEqual(sizesOf(writtenAfter), sizesBefore);
  for (const name of ["note1-label", "note2-pylon", "note2-board"]) {
    assert.deepEqual(writtenAfter[name], { ...writtenBefore[name], t0: 4 });
  }
});

test("CLI skips roadsurface probe for an unposted label when all vclear ground samples are +nan", { timeout: 60_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-nan-label-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  const note1 = { id: 1, t: 2.5, frame: 75, text: "upper object", point: { u: 3, v: -1, y: 1.5 }, where: { u: -4, v: 5 } };
  write("review/notes.json", { notes: [note1] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), "- Approved by the user: motion v3, script");
  writeFileSync(join(root, "tools-fixture.cjs"), `
const fs = require("node:fs");
const cp = require("node:child_process");
cp.execFileSync = (cmd, args) => {
  if (cmd === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return "";
  ${PROBE_ANSWER}
  fs.appendFileSync("calls.log", JSON.stringify(args) + "\\n");
  if (args[1] === "scripts/export-gfx.mts") {
    const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
    const items = names.map(name => ({ name, kind: name.split("-").pop(), f0: 0, done: 6, f1: 20, inFrame: Array(20).fill(1) }));
    fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: 30, frames: 20, items }));
    return items.map(it => it.kind + ' "' + it.name + '": draws 0.00-0.20 s\\n  capitals about 28-30 px on a 1920x1080 frame while it can be read').join("\\n");
  }
  if (args[1] === "tools/gfxcover.py") {
    const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
    const items = names.map(name => ({ name, kind: name.split("-").pop(), ground: false, rows: [[0.2, 0]] }));
    fs.writeFileSync(args[3], JSON.stringify({ fps: 30, step: 8, items }));
    return "";
  }
  if (args[1] === "tools/wallat.py") throw Object.assign(new Error("no wall"), { status: 2, stderr: "no wall\\n" });
  if (args[1] === "tools/vclear.py") {
    return [0, 1, 2].map(k => "UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + ") r 0.35: 0 splats; ground +nan m; nothing dense overhead above 2.5 m").join("\\n") + "\\n";
  }
  if (args[1] === "tools/roadsurface.py") {
    throw Object.assign(new Error("no ground splats found"), { status: 1, stderr: "no ground splats found\\n" });
  }
  throw Error("Unexpected " + args.join(" "));
};
require("node:module").syncBuiltinESMExports();
`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const calls = () => readFileSync(join(root, "calls.log"), "utf8").trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l) as string[]);
  const saved = () => JSON.parse(readFileSync(join(root, "tools/out/gfx/pieces.json"), "utf8"));

  const callout = run("--note", "1", "--kind", "label", "--design", "callout", "--text", "Column", "--no-stills");
  assert.equal(callout.status, 0, callout.stderr);
  assert.ok(!calls().some(a => a[1] === "tools/roadsurface.py"), "must not run roadsurface probe for an unposted label");
  assert.equal(saved()["note1-label"].groundUnmeasured, true, "records unmeasured ground when vclear returned +nan");

  const toPlacard = run("--set", "note1-label.design=placard", "--no-stills");
  assert.equal(toPlacard.status, 1, "cannot switch unmeasured +nan label to placard");
  assert.match(toPlacard.stderr, /no measured ground.*--ground/);

  const placard = run("--note", "1", "--kind", "label", "--design", "placard", "--text", "Column", "--dry-run");
  assert.equal(placard.status, 1, "placard must still run roadsurface probe and stop");
  assert.match(placard.stderr, /No captured floor splats/);
  const posted = run("--note", "1", "--kind", "label", "--text", "Column", "--post", "--dry-run");
  assert.equal(posted.status, 1, "--post label must still run roadsurface probe and stop");
  assert.match(posted.stderr, /No captured floor splats/);
});

test("CLI --stills-only runs export-gfx and gfxcover, exits 1 on FAIL, checks hand-edited gfxItems.ts, and leaves it byte-equal", { timeout: 120_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-task5-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: [{ id: 1, t: 2.5, frame: 75, text: "here", point: { u: 3, v: -1, y: 0 }, where: { u: -4, v: 5 } }] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), "- Approved by the user: motion v3, script");
  writeFileSync(join(root, "tools-fixture.cjs"), `
const fs = require("node:fs");
const cp = require("node:child_process");
const record = args => fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
cp.execFileSync = (cmd, args) => {
  if (cmd === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return "";
  ${PROBE_ANSWER}
  record(args);
  const cfg = fs.existsSync("measure.json") ? JSON.parse(fs.readFileSync("measure.json", "utf8")) : {};
  if (args[1] === "scripts/export-gfx.mts") {
    const src = fs.readFileSync("src/gfxItems.ts", "utf8");
    const t0Match = /t0:\\s*([\\d.]+)/.exec(src);
    const t0 = t0Match ? Number(t0Match[1]) : 0;
    const seen = t0 < 8;
    const frames = 60;
    const item = {
      name: "note1-title", kind: "title", f0: 0, done: 6, f1: frames,
      inFrame: Array(frames).fill(seen ? 1 : 0),
      ...(cfg.focusEdit ? { settle: 0.2, caps: Array(frames).fill(40), blurPx: Array.from({ length: frames }, (_, f) => f >= 20 && f < 40 ? 1 : 6) } : {}),
    };
    fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({
      fps: 30, frames, ...(cfg.focusEdit ? { focus: Array(frames).fill(8) } : {}), items: [item],
    }));
    return 'title "note1-title": draws 0.00-0.20 s\\n  capitals about 28-30 px on a 1920x1080 frame while it can be read';
  }
  if (args[1] === "tools/gfxcover.py") {
    const cfg = fs.existsSync("measure.json") ? JSON.parse(fs.readFileSync("measure.json", "utf8")) : {};
    const items = [{
      name: "note1-title", kind: "title", ground: false,
      rows: Array.from({ length: 60 }, (_, f) => [f / 30, 0]),
      ...(cfg.focusEdit ? { sharpClearRuns: [[20, 40]] } : {}),
    }];
    fs.writeFileSync(args[3], JSON.stringify({ fps: 30, step: 1, items }));
    return "";
  }
  if (args[1] === "tools/vclear.py") {
    return [0, 1, 2].map(k => "UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + ") r 0.35: 100 splats; ground +0.000 m; nothing dense overhead above 2.5 m").join("\\n") + "\\n";
  }
  throw Error("Unexpected " + args.join(" "));
};
cp.spawn = (cmd, args) => {
  record(args);
  const child = new (require("node:events").EventEmitter)();
  child.stdout = require("node:stream").Readable.from(["expected 44 s\\nsheet tools/out/gfx/sheet.jpg (2 tiles)\\n"]);
  child.stdout.on("end", () => setImmediate(() => child.emit("close", 0)));
  return child;
};
require("node:module").syncBuiltinESMExports();
`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, PYTHON: "fixture-python" } });
  const calls = () => readFileSync(join(root, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as string[]);

  const added = run("--note", "1", "--kind", "title", "--text", "West", "--ground", "0", "--no-stills");
  assert.equal(added.status, 0, added.stderr);
  const itemsPath = join(root, "src/gfxItems.ts");
  const piecesPath = join(root, "tools/out/gfx/pieces.json");

  // Hand-edit src/gfxItems.ts so the saved piece is never seen finished (t0: 9)
  const editedFail = readFileSync(itemsPath, "utf8").replace(/t0:\s*[\d.]+/, "t0: 9");
  writeFileSync(itemsPath, editedFail);
  const bytesFail = readFileSync(itemsPath);
  const piecesBefore = readFileSync(piecesPath, "utf8");
  const beforeCalls = calls().length;

  const failed = run("--stills-only");
  assert.equal(failed.status, 1, `expected exit 1 on FAIL:\n${failed.stdout}\n${failed.stderr}`);
  assert.match(failed.stdout, /FAIL - never seen finished from the front/);
  assert.ok(failed.stdout.indexOf("FAIL - never seen finished") < failed.stdout.indexOf("expected 44 s"), "report prints before stills");
  assert.deepEqual(calls().slice(beforeCalls).map(a => a[1]), ["scripts/export-gfx.mts", "tools/gfxcover.py", "tools/gfxstills.py"]);
  assert.equal(Buffer.compare(readFileSync(itemsPath), bytesFail), 0, "src/gfxItems.ts is byte-equal");
  assert.equal(readFileSync(piecesPath, "utf8"), piecesBefore, "pieces.json unchanged without focusTiming change");

  // Hand-edit src/gfxItems.ts back so the piece is seen finished (t0: 1): checked as edited and exits 0
  const editedPass = readFileSync(itemsPath, "utf8").replace(/t0:\s*[\d.]+/, "t0: 1");
  writeFileSync(itemsPath, editedPass);
  const bytesPass = readFileSync(itemsPath);
  write("measure.json", { focusEdit: true });
  const passed = run("--stills-only");
  assert.equal(passed.status, 0, `expected exit 0 after hand edit:\n${passed.stdout}\n${passed.stderr}`);
  assert.doesNotMatch(passed.stdout, /FAIL/);
  assert.equal(Buffer.compare(readFileSync(itemsPath), bytesPass), 0, "src/gfxItems.ts stays byte-equal");
  // focusTiming may update, while original saved fields stay intact
  const savedAfter = JSON.parse(readFileSync(piecesPath, "utf8"));
  assert.equal(savedAfter["note1-title"].t0, 2.5, "saved input not rewritten");
  assert.ok(savedAfter["note1-title"].focusTiming, "focusTiming updated as in a normal run");
});

test("CLI hangs a string of lights between two notes and a lantern from one, and refuses an end in the air", { timeout: 90_000 }, async t => {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-dressing-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  const at = (id: number, u: number, v: number, y: number) => ({ ...pin, id, point: { u, v, y } });
  write("review/notes.json", { notes: [at(1, 0, 0, 3), at(2, 6, 0, 3), at(3, 6, 1, 3), { ...pin, id: 4, point: null }, at(5, 2, 2, 3.4)] });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", { ...sheet, setting: "station" });
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), approved);
  // a wall at the second end only; note 3 is in the air; the ground is at 0.1 m
  writeFileSync(join(root, "tools-fixture.cjs"), `
    const cp = require("node:child_process"), fs = require("node:fs");
    cp.execFileSync = (python, args) => {
      if (python === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return "";
      const [u, v] = String(args[2]).split(",").map(Number);
      if (args[1] === "tools/wallat.py") {
        if (u !== 6) throw Object.assign(Error("no wall"), { stderr: "no wall at " + args[2] });
        return JSON.stringify({ at: [5.98, v, 3], normal: [-1, 0], along: [0, 1], ground: 0.1, width: 2.4, top: 3.6, rms: 0.012 }) + "\\n";
      }
      if (args[1] === "tools/spanclear.py") {
        fs.appendFileSync("spans.txt", args.slice(2).join(" ") + "\\n");
        const air = String(args[3]).split(",")[1] === "1";
        const hits = [{ what: "bulbs", from: 2.1, to: 2.4 }];
        return JSON.stringify({ held: [30, air ? 0.2 : 44], hits, floor: Number(process.env.FLOOR || 0.1), unmeasured: 1, samples: 13, sag: Number(args[5]) }) + "\\n";
      }
      if (args[1] === "scripts/export-gfx.mts" || args[1] === "tools/gfxcover.py") {
        const items = [{ name: "note1-festoon", kind: "festoon", f0: 0, done: 6, f1: 20, inFrame: Array(20).fill(1), rows: [] }];
        const file = args[1] === "scripts/export-gfx.mts" ? "tools/out/gfx_projection.json" : args[3];
        fs.writeFileSync(file, JSON.stringify({ fps: 30, frames: 20, step: 8, items }));
        return "";
      }
      if (args[1] === "tools/vclear.py") return args.slice(2, 8).reduce((s, _, i, l) => i % 2 ? s : s
        + "UV (" + l[i] + ", " + l[i + 1] + ") r 0.35: 900 splats; ground +0.100 m; underside overhead 3.40 m; clear 3.30 m; opacity in the gap 0.0 (near 0 = nothing hangs between)\\n"
        + "   opacity by height above 2 m: 3.4:60\\n", "");
      throw Error("Unexpected " + args[1]);
    };
    require("node:module").syncBuiltinESMExports();`);
  let FLOOR = "0.1";
  const cli = (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 30_000, env: { ...process.env, PYTHON: "fixture-python", FLOOR } });
  const run = (...args: string[]) => cli(...args, "--dry-run");
  const string = run("--note", "1", "--kind", "festoon", "--to-note", "2", "--design", "opal");
  assert.equal(string.status, 0, string.stderr);
  assert.match(string.stdout, /kind: "festoon"/);
  assert.match(string.stdout, /from: \{"u":0,"v":0,"y":3\}/);
  assert.match(string.stdout, /to: \{"u":5\.98,"v":0,"y":3\}/, "on the wall's visible front");
  assert.match(string.stdout, /walls: \[null,\{"u":-1,"v":0\}\]/);
  assert.match(string.stdout, /sag: 0\.36/);
  assert.match(string.stdout, /note1-festoon {2}ends hold on 30 and 44 \(5 is the least\); highest ground 0\.100 m \(12 of 13 samples\)\./);
  // measured at 6 %, then once more at the sag it keeps when a walker needs the room
  const spans = () => readFileSync(join(root, "spans.txt"), "utf8").trim().split("\n").map(line => Number(line.split(" ")[3]));
  assert.deepEqual(spans(), [0.36]);
  FLOOR = "0.5";
  const low = run("--note", "1", "--kind", "festoon", "--to-note", "2", "--design", "shaded", "--set", "note1-festoon.on=4");
  assert.equal(low.status, 0, low.stderr);
  assert.match(low.stdout, /on: 4/);
  for (const result of [string, low, run("--note", "1", "--kind", "festoon", "--to-note", "2", "--set", "note1-festoon.t0=1")]) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.match(/ends hold on/g)?.length, 1);
    assert.equal(result.stderr.match(/something in the scan is in the way of the bulbs/g)?.length, 1);
    assert.equal(result.stdout.match(/kind: "festoon"/g)?.length, 1);
  }
  const sag = Number(/sag: (0\.\d+)/.exec(low.stdout)![1]);
  assert.ok(sag < 0.36);
  assert.ok(spans().includes(sag), `${spans()} has ${sag}`);
  const air = run("--note", "1", "--kind", "festoon", "--to-note", "3");
  assert.equal(air.status, 1);
  assert.match(air.stderr, /note 3 holds on nothing here: pin it on the wall, column or beam itself/);
  assert.doesNotMatch(air.stdout, /kind: "festoon"/);
  assert.match(run("--note", "1", "--kind", "festoon").stderr, /festoon runs between two notes: add --to-note N/);
  assert.match(run("--note", "1", "--kind", "festoon", "--to-note", "4").stderr, /Note 4 has no clicked point\. Could you pin the spot/);
  assert.match(run("--at", "1,1", "--kind", "festoon", "--to-note", "2").stderr, /festoon runs between two notes: start it with --note N, not --at/);
  const lamp = run("--note", "5", "--kind", "lantern", "--design", "opalGlobe");
  assert.equal(lamp.status, 0, lamp.stderr);
  assert.match(lamp.stdout, /mount hang/);
  assert.match(lamp.stdout, /at: \{"u":2,"v":2,"y":3\.4\}/);
  assert.match(lamp.stdout, /mount: "hang"/);
  const bracket = run("--note", "2", "--kind", "lantern");
  assert.equal(bracket.status, 0, bracket.stderr);
  assert.match(bracket.stdout, /at: \{"u":5\.98,"v":0,"y":3\},\n {2}mount: "wall",\n {2}normal: \{"u":-1,"v":0\}/);
  assert.match(run("--note", "4", "--kind", "lantern").stderr, /a lantern needs one\. Pin the note on the wall itself/);

  const items = () => readFileSync(join(root, "src/gfxItems.ts"), "utf8");
  const before = items();
  const edit = (field: string, mode: string) =>
    cli("--note", "1", "--kind", "festoon", "--to-note", "2", "--set", "note1-festoon." + field, mode);
  const preview = edit("bogus=4", "--dry-run");
  const invalid = edit("wind=2", "--dry-run");
  assert.equal(items(), before);
  const saved = edit("bogus=4", "--no-stills");
  assert.equal(items().match(/kind: "festoon"/g)?.length, 1);
  assert.doesNotMatch(items(), /bogus/);
  for (const result of [preview, invalid]) {
    assert.equal(result.stdout.match(/kind: "festoon"/g)?.length, 1);
    assert.doesNotMatch(result.stdout, /wind: 2/);
  }
  for (const result of [saved, preview, invalid]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, result === invalid ? /wind must be between/ : /Unknown festoon field "bogus"/);
  }
  const success = edit("on=4", "--no-stills");
  assert.equal(success.status, 0, success.stderr);
  assert.match(items(), /on: 4/);
  for (const result of [saved, preview, invalid, success]) {
    const output = result.stdout + result.stderr;
    for (const line of [/ends hold on 30 and 44/g, /anchor \(/g, /something in the scan is in the way of the bulbs/g]) {
      assert.equal(output.match(line)?.length, 1, output);
    }
  }
});

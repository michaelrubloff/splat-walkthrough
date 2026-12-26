// gfx-add's guards and report: the ground at the pin, --set types, the PlayCanvas pick, roadsurface's warnings, flags a
// kind does not take, the report's lists and its order, the light check's frame and the hung board's one measurement.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  chooseDesign, endOnWall, flagRefusal, groundDisagreement, groundStop, paintGroundWarning, paintLane, parseArgs, readNotes, readSpan, readWallFit,
  setValueProblem, spanArgs, spanRefusal, wallPoint, wallWarnings,
} from "../src/gfxAdd.ts";
import { copyLogo } from "../src/gfxAddLogo.ts";
import { formatReport, hasWords, onGround } from "../src/gfxAddReport.ts";
import type { GfxItem } from "../src/gfxPlan.ts";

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
const sheet = { name: "Station", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null } };
const station = { ...sheet, setting: "station" };

test("ground that agrees round the note but lies far from the pin (stray splats under stairs) stops, offering the pin's height", timeout, () => {
  // Chambers Street stairs: vclear builds a ground from a few stray splats under the step, the three probes agree
  // within 26 mm, and the note is pinned on the step at 1.5 m.
  const stop = groundStop([0.088, 0.062, 0.081], () => 0, 312, 1.5);
  assert.ok(stop);
  assert.match(stop, /^Ground measured at 0\.081 m round the note is 1\.42 m below the pinned point \(1\.500 m\)/);
  assert.match(stop, /pass --ground 1\.500 if the piece stands where the note is pinned, or pin the note over even floor/);
  assert.equal(groundStop([0.088, 0.062, 0.081], () => 0, 312, 0.38), undefined, "0.30 m apart is within the limit");
  assert.equal(groundStop([0.088, 0.062, 0.081], () => 0, 312), undefined, "no pin (--at): nothing to compare");
  assert.match(groundStop([4.3, 4.31, 4.3], () => 4.3, 1, 3.9)!, /0\.40 m above the pinned point \(3\.900 m\)/);
  // A stair head beside the note: the samples disagree, and the stop is fix-light's, with the walk's floor offered.
  assert.equal(groundStop([0.41, 0.98, 0.62], () => 0, 312, 0.5), groundDisagreement([0.41, 0.98, 0.62], 0, 312));
});

test("--set refuses a value of another type than the field's, naming the type", timeout, () => {
  assert.equal(setValueProblem("note1-title", "lines", ["West"], ["East", "Hall"]), undefined);
  assert.equal(setValueProblem("note1-title", "lines", ["West"], "East"),
    'note1-title.lines takes a list of strings (JSON, like ["West"]), not "East". In PowerShell 5.1 write each inner quote as \\"');
  assert.match(setValueProblem("note1-title", "lines", ["West"], [1])!, /takes a list of strings/);
  assert.match(setValueProblem("note1-title", "cap", 0.65, "big")!, /^note1-title\.cap takes a number \(like 0\.65\), not "big"/);
  assert.match(setValueProblem("note1-title", "cap", 0.65, Infinity)!, /takes a number/);
  assert.equal(setValueProblem("note1-title", "cap", 0.65, 1.2), undefined);
  // a point needs finite u and v, and y when the field has one
  assert.match(setValueProblem("note1-title", "at", { u: 3, v: -1 }, "{u:3.5,v:-1}")!, /takes a point \(JSON, like \{"u":3,"v":-1\}\)/);
  assert.equal(setValueProblem("note1-title", "at", { u: 3, v: -1 }, { u: 3.5, v: -1 }), undefined);
  assert.match(setValueProblem("note1-arrow", "at", { u: 3, v: -1, y: 1.3 }, { u: 3.5, v: -1 })!, /takes a point .*"y":1\.3/);
  assert.match(setValueProblem("note2-sign", "design", "lightbox", 3)!, /takes words \(a string, like "lightbox"\), not 3/);
  assert.match(setValueProblem("note2-board", "rods", { toY: 3, every: 2 }, [3, 2])!, /takes an object/);
  assert.match(setValueProblem("note2-screen", "loop", false, "yes")!, /takes true or false/);
  // a field the piece does not have yet is checked only where its type is known
  assert.equal(setValueProblem("note2-screen", "loop", undefined, true), undefined);
  assert.match(setValueProblem("note1-title", "until", undefined, "soon")!, /takes a number/);
  assert.match(setValueProblem("note1-title", "t0", undefined, "soon")!, /takes a number/);
  // an arrow aims at the next turn or at a point, whichever it has now
  assert.equal(setValueProblem("note1-arrow", "target", "nextTurn", { u: 1, v: 2 }), undefined);
  assert.equal(setValueProblem("note1-arrow", "target", { u: 1, v: 2 }, "nextTurn"), undefined);
  assert.match(setValueProblem("note1-arrow", "target", "nextTurn", 3)!, /takes words/);
});

test("on PlayCanvas the helper picks a design PlayCanvas draws: ribbon for a route at a station", timeout, () => {
  // Radix (any other engine) keeps the place's best design
  assert.equal(chooseDesign("route", undefined, station, []).design, "chevronLane");
  const route = chooseDesign("route", undefined, station, [], "playcanvas", false);
  assert.equal(route.design, "ribbon");
  assert.match(route.note!, /PlayCanvas draws ribbon of the route designs; chevronLane suits the place best/);
  assert.equal(chooseDesign("sign", undefined, station, [], "playcanvas", false).design, "classic");
  assert.equal(chooseDesign("label", undefined, station, [], "playcanvas", false).design, "classic");
  assert.deepEqual(chooseDesign("route", undefined, station, [], "remotion", false), { design: "chevronLane" });
  assert.deepEqual(chooseDesign("route", "lightPath", station, [], "playcanvas", false), { design: "lightPath" }, "a given design is the user's");
  // with fitting on, PlayCanvas draws no design: the pick stays and the engine check refuses it
  assert.equal(chooseDesign("route", undefined, station, [], "playcanvas", true).design, "chevronLane");
  assert.equal(chooseDesign("paint", undefined, station, [], "playcanvas", false).design, "lightStrip");
});

test("a flag the kind does not take is refused, as --post and --src always were", timeout, () => {
  const refusal = (args: string) => flagRefusal(parseArgs(args.split(" ")).pieces[0]);
  assert.equal(refusal("--note 1 --kind title --post"), "--post only applies to a label");
  assert.equal(refusal("--note 1 --kind neon --src a.mp4"), "--src only applies to a screen");
  assert.equal(refusal("--note 1 --kind title --text Hall --mount wall"), "--mount only applies to a board, a screen or a lantern");
  assert.equal(refusal("--note 1 --kind arrow --to-note 2"),
    "--to-note only applies to a route, a paint strip, a ticker or a festoon. Use --target <u,v> or --target-note <N> to aim an arrow.");
  assert.equal(refusal("--note 1 --kind route --target-note 2"),
    "--target-note only applies to an arrow. Use --to <u,v>, --to-note <N> or --along-walk <m> to end a path.");
  assert.match(refusal("--note 1 --kind ticker --text Live --to 5,5")!, /^--to only applies to a route or a paint strip\. A ticker takes its other end from --to-note only\.$/);
  assert.match(refusal("--note 1 --kind ticker --text Live --to-note 2 --along-walk 3")!, /^--along-walk only applies to a route or a paint strip\. A ticker/);
  assert.equal(refusal("--note 1 --kind title --text Hall --glyph left"), "--glyph only applies to a paint strip, a neon or a pylon");
  assert.equal(refusal("--note 1 --kind arrow --text Hi"), "an arrow takes no --text");
  assert.equal(refusal("--note 1 --kind screen --src a.mp4 --text Hi"), "a screen takes no --text: it shows the clip given with --src");
  assert.equal(refusal("--note 1 --kind neon --text Open --ground 0"), "a neon takes no --ground: it goes on the wall at the pin");
  assert.equal(refusal("--note 1 --kind festoon --to-note 2 --text Hi"), "a festoon takes no --text");
  assert.equal(refusal("--note 1 --kind lantern --text Hi"), "a lantern takes no --text");
  assert.equal(refusal("--note 1 --kind festoon --to-note 2 --ground 0"), "a festoon takes no --ground: it runs between its two notes' points");
  assert.equal(refusal("--note 1 --kind festoon --to 5,5"), "--to only applies to a route or a paint strip. A festoon takes its other end from --to-note only.");
  assert.equal(refusal("--note 1 --kind lantern --mount hang --ground 0"), undefined);
  assert.equal(refusal("--note 1 --kind ticker --text Live --to-note 2 --ground 0"), "a ticker takes no --ground: it runs between its two notes' points");
  for (const fine of ["--note 1 --kind arrow --target-note 2 --ground 0 --t0 1 --design lightTube", "--note 1 --kind paint --text Exit --glyph left --to-note 2",
    "--note 1 --kind board --text Gate --mount hang --ground 0", "--note 1 --kind screen --src a.mp4 --mount wall", "--note 1 --kind label --text A --post",
    "--note 1 --kind route --along-walk 6", "--note 1 --kind pylon --text Exit --glyph left", "--note 1 --kind ticker --text Live --to-note 2"]) {
    assert.equal(refusal(fine), undefined, fine);
  }
  assert.equal(refusal("--note 1 --kind gizmo --mount wall"), undefined, "an unknown kind is the engine check's to refuse");
  // the showpieces' flags: no kind the helper adds takes them yet, and it says so rather than naming one it would refuse
  assert.equal(refusal("--note 1 --kind neon --text Open --logo a.png"),
    "--logo is for a gather, a projection or a swarm, which this helper does not add yet");
  assert.equal(refusal("--note 1 --kind sign --text Open --source-note 2"), "--source-note is for a gather, which this helper does not add yet");
});

test("--source-note and --logo are read for the piece they follow, and a bad note number is refused", timeout, () => {
  const [a, b] = parseArgs("--note 1 --kind gather --text Up --source-note 4 --note 2 --kind swarm --logo mark.svg --glyph star".split(" ")).pieces;
  assert.deepEqual(a, { note: 1, kind: "gather", text: ["Up"], sourceNote: 4 });
  assert.deepEqual(b, { note: 2, kind: "swarm", logo: "mark.svg", glyphs: ["star"] });
  assert.throws(() => parseArgs(["--note", "1", "--source-note", "0"]), /--source-note needs a positive note ID/);
  assert.throws(() => parseArgs(["--source-note", "2"]), /Start a piece with --note or --at before --source-note/);
  assert.throws(() => parseArgs(["--note", "1", "--logo"]), /--logo needs a value/);
});

test("a logo is copied into public/logos under its piece's name, after the folder is git-ignored, and nowhere else", timeout, t => {
  const root = mkdtempSync(join(tmpdir(), "gfx-logo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...p: string[]) => join(root, ...p);
  writeFileSync(at("Mark One.PNG"), "picture bytes");
  writeFileSync(at(".gitignore"), "node_modules\r\nout");
  assert.equal(copyLogo(at("Mark One.PNG"), "note3-gather", root), "note3-gather.png");
  assert.equal(readFileSync(at("public/logos/note3-gather.png"), "utf8"), "picture bytes");
  assert.equal(readFileSync(at(".gitignore"), "utf8"), "node_modules\r\nout\r\n/public/logos/\r\n", "its own line ends");
  assert.equal(statSync(at("public/logos/note3-gather.png")).nlink, 1, "a copy, not a link to the user's file");
  copyLogo(at("Mark One.PNG"), "note3-gather", root); // a rerun replaces it and adds no second line
  assert.equal(readFileSync(at(".gitignore"), "utf8").match(/logos/g)!.length, 1);
  assert.equal(copyLogo(at("public/logos/note3-gather.png"), "note3-gather", root), "note3-gather.png", "the copy itself, given again");
  assert.equal(readFileSync(at("public/logos/note3-gather.png"), "utf8"), "picture bytes");
  rmSync(at(".gitignore"));
  writeFileSync(at("logo.svg"), "<svg/>");
  assert.equal(copyLogo(at("logo.svg"), "at1-swarm", root), "at1-swarm.svg");
  assert.equal(readFileSync(at(".gitignore"), "utf8"), "/public/logos/\n");
  // refused before anything is written
  const before = readdirSync(at("public/logos"));
  writeFileSync(at("photo.jpg"), "x");
  assert.throws(() => copyLogo(at("photo.jpg"), "note3-gather", root), /--logo needs a \.png, \.webp or \.svg/);
  assert.throws(() => copyLogo(at("gone.png"), "note3-gather", root), /no such file/);
  assert.throws(() => copyLogo(at("public"), "note3-gather", root), /--logo/);
  assert.throws(() => copyLogo(at("logo.svg"), "../out", root), /piece/);
  assert.deepEqual(readdirSync(at("public/logos")), before);
});

test("a board or a screen whose note has no point is refused, naming the kind and what to pass", timeout, () => {
  const notes = readNotes({ notes: [{ id: 3, t: 1, frame: 30, text: "here", point: null }] });
  // --at in place of --note: any --note to a board or a screen needs the note's point, so --note with --at cannot pass
  assert.throws(() => wallPoint(notes, { note: 3, kind: "board" }),
    { message: "note 3 has no point on the scan: a board needs one. Pin the note on the wall itself, or on the floor under what it hangs from; or start the piece with --at <u,v> --t0 1 --mount hang instead of --note 3 to hang it there" });
  assert.throws(() => wallPoint(notes, { note: 3, kind: "screen" }), /^Error: note 3 has no point on the scan: a screen needs one\./);
  assert.throws(() => wallPoint(notes, { note: 3, kind: "neon" }), { message: "note 3 has no point on the scan: pin it on the wall itself" });
});

const words = (it: Record<string, unknown>) => hasWords(it as unknown as GfxItem);
test("the report reads every kind's words from one table, and every upright kind for how near the walk passes", timeout, () => {
  assert.equal(words({ kind: "neon", text: "Open" }), true);
  assert.equal(words({ kind: "neon", shape: "heart" }), false, "a shape has no capitals");
  assert.equal(words({ kind: "blade", text: "Chemist" }), true);
  assert.equal(words({ kind: "marquee", text: "OPEN" }), true);
  assert.equal(words({ kind: "ticker", message: "Trains running * " }), true);
  assert.equal(words({ kind: "board", message: ["Gate 7"] }), true);
  assert.equal(words({ kind: "board", message: ["shape: heart"] }), false);
  assert.equal(words({ kind: "label", text: " ", sub: "Cast iron" }), true);
  assert.equal(words({ kind: "paint", glyphs: ["left"] }), false, "a row of glyphs alone");
  assert.equal(words({ kind: "dimension", caption: "" }), false);
  for (const kind of ["arrow", "route", "screen", "festoon", "lantern"]) assert.equal(words({ kind }), false, kind);
  assert.deepEqual(["arrow", "route", "paint", "dimension", "title", "sign", "label", "neon", "board", "blade", "pylon", "marquee", "ticker", "screen", "festoon", "lantern"]
    .filter(kind => onGround({ kind } as GfxItem)), ["route", "paint"]);
});

test("a piece never wholly in frame reads so in the report", timeout, () => {
  const line = { name: "lane", inFrame: "never", covered: "no", warnings: [] };
  const report = formatReport([line], {});
  assert.match(report, /^lane\n {2}never wholly in frame$/m);
  assert.doesNotMatch(report, /In frame never/);
  assert.match(formatReport([{ ...line, inFrame: "1.00-2.25 s" }], {}), /In frame 1\.00-2\.25 s/);
});

// ---- the helper itself, on a project whose Python tools and renders answer from measure.json ----

const pin = { t: 2.5, frame: 75, text: "here", where: { u: -4, v: 5 } };
const NOTES = [
  { ...pin, id: 1, point: { u: 3, v: -1, y: 0 } }, // on the floor
  { ...pin, id: 2, point: { u: 3, v: -1, y: 1.5 } }, // on a step of the stairs, over stray splats at the floor
  { ...pin, id: 3, point: null },
  { ...pin, id: 4, point: { u: 1, v: 2, y: 1.6 } }, // on a wall
];
const fixtureTools = `
const fs = require("node:fs");
const cp = require("node:child_process");
const record = args => fs.appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
const config = () => fs.existsSync("measure.json") ? JSON.parse(fs.readFileSync("measure.json", "utf8")) : {};
cp.execFileSync = (cmd, args, opts) => {
  if (cmd === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return ""; // gfx-add's check
  ${PROBE_ANSWER}
  const fixture = config();
  record(args);
  if (args[1] === "scripts/export-gfx.mts" || args[1] === "tools/gfxcover.py") {
    const names = Object.keys(JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json")));
    const frames = fixture.frames ?? 20;
    const items = names.map(name => ({ name, kind: name.split("-").pop(), f0: 0, done: 6, f1: frames, inFrame: Array(frames).fill(1),
      ground: /-(route|paint)$/.test(name), rows: fixture.covered ? [[0.2, 1]] : Array.from({ length: frames }, (_, f) => [f / 30, 0]),
      ...(fixture.projection?.[name] ?? {}) }));
    if (args[1] === "scripts/export-gfx.mts") {
      fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: 30, frames, ...(fixture.focus ? { focus: fixture.focus } : {}), items }));
      return items.map(it => it.kind + ' "' + it.name + '": draws 0.00-0.20 s\\n' + (fixture.smallCaps
        ? "  capitals about 17-30 px on a 1920x1080 frame while it can be read   <-- under 18 px: make it larger or bring it nearer"
        : "  capitals about 28-30 px on a 1920x1080 frame while it can be read")).join("\\n");
    }
    fs.writeFileSync(args[3], JSON.stringify({ fps: 30, step: fixture.step ?? 8, items }));
    return "";
  }
  if (cmd !== "fixture-python" || args[0] !== "-I") throw Error("Unexpected " + cmd);
  if (args[1] === "tools/vclear.py") return [0, 1, 2].map(k => "UV (" + args[2 + 2 * k] + ", " + args[3 + 2 * k] + ") r 0.35: 100 splats; ground "
    + fixture.samples[k] + " m; " + (fixture.underside ? "underside overhead " + fixture.underside + " m; clear 2.90 m; opacity in the gap 0.0"
    : "nothing dense overhead above 2.5 m")).join("\\n") + "\\n";
  if (args[1] === "tools/wallat.py") {
    // What wallat says on stderr goes where execFileSync sends it: to a file descriptor given as stdio[2]; when piped, it
    // is dropped on success and is the error's stderr on failure.
    const says = (fixture.wallatSays ?? []).map(line => line + "\\n").join("");
    const stderr = (text, error) => {
      if (typeof opts?.stdio?.[2] === "number") fs.writeSync(opts.stdio[2], text);
      else if (error) error.stderr = text;
      return error;
    };
    const fit = fixture.walls?.[args[2]] ?? fixture.wall; // a wall at this point only, or everywhere
    if (!fit) throw stderr(says + "no wall at " + args[2] + ": the plane fit is 0.31 m off\\n", Object.assign(new Error("Command failed"), { status: 2, stdout: "" }));
    stderr(says);
    return JSON.stringify(fit) + "\\n";
  }
  if (args[1] === "tools/screenframes.py" && args[3] === "--probe") return JSON.stringify({ w: 1920, h: 1080 }) + "\\n";
  if (args[1] !== "tools/roadsurface.py") throw Error("Unexpected " + args[1]);
  const name = args[args.indexOf("--name") + 1];
  const from = args[2].split(",").map(Number), to = args[3].split(",").map(Number);
  const du = to[0] - from[0], dv = to[1] - from[1], len = Math.hypot(du, dv), step = 0.1;
  const half = +args[args.indexOf("--half") + 1], ns = Math.ceil(len / step) + 1, nd = Math.ceil(2 * half / step) + 1;
  const h = Array(ns * nd).fill(0);
  if (fixture.stepAt !== undefined) for (let k = 0; k < h.length; k++) if (k % ns * step >= fixture.stepAt - 1e-9) h[k] += 0.16;
  const slab = args.includes("--slab") ? args[args.indexOf("--slab") + 1] : "-0.45,0.45";
  const grid = { from, to, origin: [from[0] + half * dv / len, from[1] - half * du / len], step, ns, nd, along: [du / len, dv / len],
    across: [-dv / len, du / len], hMed: h, hTop: h, holes: [], captured: h.map(() => 1), light: h.flatMap(() => [1, 1, 1]), sun: h.map(() => 0),
    note: "Ground surface (pad 0 m, half " + half + " m, step 0.1 m, slab " + slab + " m relative to floor; tools/roadsurface.py)" };
  fs.writeFileSync("src/generated/paint_" + name + ".json", JSON.stringify(grid));
  return ["wrote src/generated/paint_" + name + ".json (1 KB): " + ns + "x" + nd + " at 0.1 m, y=[+0.000..+0.000] m, holes=0, filled h:0 light:0",
    ...(fixture.roadWarnings ?? []).map(w => "  WARNING: " + w)].join("\\n") + "\\n";
};
cp.spawn = (cmd, args) => {
  if (cmd !== "fixture-python" || args[1] !== "tools/gfxstills.py" || args[2] !== "--tiles-file" || args[4] !== "--out"
      || args[5] !== "tools/out/gfx/sheet.jpg") throw Error("Wrong stills invocation " + JSON.stringify(args));
  const fixture = config();
  const tiles = JSON.parse(fs.readFileSync(args[3], "utf8"));
  record([...args, tiles]);
  const lines = ["expected 44 s", "sheet tools/out/gfx/sheet.jpg (" + tiles.length + " tiles)"];
  for (const t of tiles.filter(t => t.gfx && t.check)) {
    const px = t.check === "light" && fixture.darkLight ? 0 : 42;
    lines.push("changed " + t.label + " " + px + " px");
    if (t.check === "ground") lines.push("warning: " + t.piece + " may not read (42 px changed)");
    if (t.check === "light" && !px) lines.push("warning: light not checked: the pair changed 0 px at frame " + t.frame + "; the next run checks it again");
  }
  const child = new (require("node:events").EventEmitter)();
  child.stdout = require("node:stream").Readable.from([lines.join("\\n") + "\\n"]);
  child.stdout.on("end", () => setImmediate(() => child.emit("close", 0)));
  return child;
};
require("node:module").syncBuiltinESMExports();
`;

/** A project with core's sources and gfx-add, the fixture room, these notes, and fake tools that answer from measure.json. */
function project(t: TestContext, name: string) {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, `.gfx-add-${name}-test-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  mkdirSync(join(root, "review"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("review/notes.json", { notes: NOTES });
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  const { PLACEHOLDER: _, ...brand } = JSON.parse(readFileSync(join(root, "src/brand.json"), "utf8"));
  write("src/brand.json", brand);
  writeFileSync(join(root, "STATE.md"), "- Approved by the user: motion v3, script");
  writeFileSync(join(root, "tools-fixture.cjs"), fixtureTools);
  const file = (path: string) => existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;
  return {
    root, write, file,
    measure: (value: Record<string, unknown>) => write("measure.json", value),
    run: (...args: string[]) => spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "scripts/gfx-add.mts", ...args],
      { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, PYTHON: "fixture-python" } }),
    calls: () => (file("calls.jsonl") ?? "").split("\n").filter(Boolean).map(line => JSON.parse(line) as unknown[]),
    items: () => file("src/gfxItems.ts")!,
    saved: () => file("tools/out/gfx/pieces.json"),
  };
}
const stairs = ["+0.088", "+0.062", "+0.081"];

test("CLI stops a floor piece whose measured ground is far from its pin, and says to pass --ground", { timeout: 120_000 }, async t => {
  const p = project(t, "pin");
  p.measure({ samples: stairs });
  const before = p.items();
  for (const kind of [["arrow"], ["title", "--text", "Exit"]]) {
    const stopped = p.run("--note", "2", "--kind", ...kind, "--no-stills");
    assert.equal(stopped.status, 1, kind[0]);
    assert.match(stopped.stderr, new RegExp(`^note2-${kind[0]} {2}.*Ground measured at 0\\.081 m round the note is 1\\.42 m below the pinned point \\(1\\.500 m\\).*pass --ground 1\\.500`, "m"));
    assert.equal(p.items(), before, "nothing written");
    assert.equal(p.saved(), undefined);
  }
  // with the pin's height it goes on; a piece pinned on the floor there, and a label pinned on an object, are not stopped
  assert.equal(p.run("--note", "2", "--kind", "arrow", "--ground", "1.5", "--dry-run").status, 0);
  const floor = p.run("--note", "1", "--kind", "arrow", "--dry-run");
  assert.equal(floor.status, 0, floor.stderr);
  const label = p.run("--note", "2", "--kind", "label", "--text", "Step", "--dry-run");
  assert.equal(label.status, 0, label.stderr);
});

test("CLI refuses --set lines=East for a title, naming the field's type, and writes nothing", { timeout: 120_000 }, async t => {
  const p = project(t, "set-type");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"] });
  const added = p.run("--note", "1", "--kind", "title", "--text", "West", "--no-stills");
  assert.equal(added.status, 0, added.stderr);
  const [items, saved] = [p.items(), p.saved()];
  const refused = p.run("--set", "note1-title.lines=East", "--no-stills");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^note1-title {2}note1-title\.lines takes a list of strings \(JSON, like \["West"\]\), not "East"/m);
  assert.doesNotMatch(refused.stderr, /is not a function/);
  assert.equal(p.items(), items);
  assert.equal(p.saved(), saved);
  const fixed = p.run("--set", 'note1-title.lines=["East"]', "--no-stills");
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(p.items(), /lines: \["East"\]/);
  // a project that saved "East" before this check: the type is the recipe's own, so the repair goes in
  const broken = JSON.parse(p.saved()!);
  broken["note1-title"].set = { lines: "East" };
  p.write("tools/out/gfx/pieces.json", broken);
  const repaired = p.run("--set", 'note1-title.lines=["Hall"]', "--no-stills");
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(p.items(), /lines: \["Hall"\]/);
});

test("CLI on PlayCanvas with a station's place sheet draws a route as ribbon instead of refusing the batch", { timeout: 120_000 }, async t => {
  const p = project(t, "playcanvas");
  p.write("package.json", { name: "fixture", type: "module", dependencies: { playcanvas: "*" } });
  p.write("src/place.json", station);
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"] });
  const batch = p.run("--note", "1", "--kind", "route", "--to", "6,-1", "--ground", "0", "--note", "4", "--kind", "title", "--text", "Hall", "--ground", "0", "--dry-run");
  assert.equal(batch.status, 0, batch.stderr);
  assert.match(batch.stdout, /design: "ribbon"/);
  assert.doesNotMatch(batch.stderr, /PlayCanvas cannot draw/);
  assert.match(batch.stdout + batch.stderr, /PlayCanvas draws ribbon of the route designs/);
  assert.match(batch.stdout, /kind: "title"/, "the batch goes on");
});

test("CLI passes roadsurface's warnings on as the piece's warnings, with the half width and slab it used", { timeout: 120_000 }, async t => {
  const p = project(t, "roadwarn");
  const hole = "low-confidence hole at (+4.000, -1.000) (cue=dark, score=0.31 < 0.5); confirm in --debug road_holes_log.txt / road_luma_map.png, or specify --hole u,v,r (or --no-detect)";
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"], roadWarnings: [hole] });
  const dry = p.run("--note", "1", "--kind", "route", "--to", "6,-1", "--ground", "0", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  const lines = dry.stderr.split(/\r?\n/).filter(line => line.includes("roadsurface:"));
  assert.equal(lines.length, 1, dry.stderr);
  const road = p.calls().filter(call => call[1] === "tools/roadsurface.py") as string[][];
  assert.equal(road.length, 1);
  const used = (flag: string) => road[0][road[0].indexOf(flag) + 1];
  assert.equal(lines[0], `note1-route  roadsurface: ${hole} (gfx-add ran it with --half ${used("--half")} --slab ${used("--slab")})`);
  const real = p.run("--note", "1", "--kind", "route", "--to", "6,-1", "--ground", "0", "--no-stills");
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /^ {2}roadsurface: low-confidence hole at \(\+4\.000, -1\.000\)/m);
});

test("CLI refuses a flag the kind does not take before measuring or writing anything", { timeout: 120_000 }, async t => {
  const p = project(t, "flags");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"] });
  const before = p.items();
  for (const [args, message] of [
    [["--note", "1", "--kind", "title", "--text", "Hall", "--mount", "wall"], /--mount only applies to a board, a screen or a lantern/],
    [["--note", "1", "--kind", "arrow", "--to-note", "4"], /--to-note only applies to a route, a paint strip, a ticker or a festoon\. Use --target/],
    [["--note", "1", "--kind", "route", "--along-walk", "6", "--target", "1,1"], /--target only applies to an arrow/],
    [["--note", "1", "--kind", "arrow", "--text", "Hi"], /an arrow takes no --text/],
    [["--note", "1", "--kind", "title", "--text", "Hall", "--logo", "mark.png"], /--logo is for a gather/],
  ] as [string[], RegExp][]) {
    const refused = p.run(...args, "--no-stills");
    assert.equal(refused.status, 1, args.join(" "));
    assert.match(refused.stderr, message, args.join(" "));
  }
  assert.equal(p.items(), before);
  assert.deepEqual(p.calls(), [], "nothing measured");
  // --at with no --t0 starts at 0 s, and says so
  const at = p.run("--at", "3,-1", "--kind", "title", "--text", "Hall", "--ground", "0", "--dry-run");
  assert.equal(at.status, 0, at.stderr);
  assert.match(at.stderr, /^at1-title {2}no --t0: it starts at 0 s, facing where the walker is then; give --t0 <s> to start it later$/m);
});

test("CLI refuses a board or a screen whose note has no point, naming the kind and what to pass", { timeout: 120_000 }, async t => {
  const p = project(t, "nopoint");
  writeFileSync(join(p.root, "clip.mp4"), "a clip of the user's");
  for (const [kind, more] of [["board", ["--text", "Gate 7"]], ["screen", ["--src", "clip.mp4"]]] as const) {
    const refused = p.run("--note", "3", "--kind", kind, ...more, "--dry-run");
    assert.equal(refused.status, 1, kind);
    assert.match(refused.stderr, new RegExp(`note 3 has no point on the scan: a ${kind} needs one\\. `));
    assert.deepEqual(p.calls(), []);
    // what it says to do instead, with a spot the user chooses under a 3.4 m ceiling, goes through
    const offered = /start the piece with (--at <u,v> .*) instead of --note 3 to hang it there$/m.exec(refused.stderr);
    assert.ok(offered, refused.stderr);
    p.measure({ samples: ["+0.050", "+0.050", "+0.050"], underside: "3.40" });
    const flags = offered[1].replace("<u,v>", "1,2").split(" ");
    const hung = p.run(...flags, "--kind", kind, ...more, "--dry-run");
    assert.equal(hung.status, 0, `${flags.join(" ")}: ${hung.stderr}`);
    assert.match(hung.stdout, /mount: "hang"/);
    assert.match(hung.stdout, /hangTo: 3\.4\b/);
    assert.match(hung.stdout, new RegExp(`t0: ${pin.t}\\b`), "at the note's moment");
    rmSync(join(p.root, "calls.jsonl"), { force: true });
    rmSync(join(p.root, "measure.json"));
  }
});

test("CLI fails a neon's small capitals and says when the walk passes close to it", { timeout: 120_000 }, async t => {
  const p = project(t, "lists");
  const projectModule = (file: string) => import(pathToFileURL(join(p.root, "src", file)).href);
  const [motion, gfxResolve, room] = await Promise.all(["motion.ts", "gfxResolve.ts", "room.ts"].map(projectModule));
  const lens = gfxResolve.filmCamFromMotion(motion).pose(10).pos;
  const [u, v] = room.worldToRoom(lens[0], lens[2]);
  // the wall wallat fits is 0.4 m beside the lens at frame 10
  p.measure({ smallCaps: true, wall: { at: [u, v + 0.4, lens[1]], normal: [0, -1], along: [-1, 0], ground: lens[1] - 1.5, width: 4, top: lens[1] + 2, rms: 0.01 } });
  const neon = p.run("--note", "4", "--kind", "neon", "--text", "Open", "--no-stills");
  assert.match(neon.stdout, /FAIL - capitals under 18 px while read/);
  assert.match(neon.stdout, /the walk passes 0\.\d\d m from it at \d+\.\d\d s; ask the user before moving it/);
  assert.equal(neon.status, 1);
});

test("CLI prints the check report before the stills, passes the tiles in a file, and says when the light check saw nothing", { timeout: 120_000 }, async t => {
  const p = project(t, "order");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"], covered: true, darkLight: true });
  const run = p.run("--note", "1", "--kind", "route", "--to", "6,-1", "--ground", "0", "--note", "4", "--kind", "title", "--text", "Hall", "--ground", "0");
  assert.equal(run.status, 1, run.stderr);
  const out = run.stdout;
  assert.ok(out.indexOf("FAIL - covered while read") >= 0 && out.indexOf("FAIL - covered while read") < out.indexOf("expected 44 s"), out);
  assert.ok(out.indexOf("expected 44 s") < out.indexOf("note1-route  visible: 42 px in its footprint; may not read"), out);
  const last = out.trimEnd().split(/\r?\n/).at(-1)!;
  assert.match(last, /^sheet tools\/out\/gfx\/sheet\.jpg \(\d+ tiles\); project light: 0 px changed; light not checked: the pair changed 0 px at frame \d+; the next run checks it again$/);
  const stills = p.calls().find(call => call[1] === "tools/gfxstills.py")!;
  assert.deepEqual(stills.slice(0, 6), ["-I", "tools/gfxstills.py", "--tiles-file", "tools/out/gfx/tiles.json", "--out", "tools/out/gfx/sheet.jpg"]);
  const tiles = stills[6] as { piece: string; check?: string; frame: number; role: string }[];
  assert.deepEqual(JSON.parse(p.file("tools/out/gfx/tiles.json")!), tiles);
  // the project's light pair is the route's (the first piece), on the frame where its footprint is
  const footprint = tiles.find(tile => tile.check === "ground")!.frame;
  assert.deepEqual(tiles.filter(tile => tile.check === "light").map(tile => tile.frame), [footprint, footprint]);
});

test("CLI warns when a lane stops short of a level change", { timeout: 120_000 }, async t => {
  const p = project(t, "cut");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"], stepAt: 2.3 });
  const cut = p.run("--note", "1", "--kind", "route", "--along-walk", "6", "--ground", "0", "--dry-run");
  assert.equal(cut.status, 0, cut.stderr);
  assert.match(cut.stderr, /^note1-route {2}Warning - the floor changes level after 2\.30 m; the lane stops at 2\.15 m$/m);
  assert.doesNotMatch(cut.stdout, /the floor changes level/);
});

test("CLI adds a board pinned where the walk never comes within 6 m: no wake, it flips at its t0 and says so", { timeout: 120_000 }, async t => {
  const p = project(t, "far-board");
  const projectModule = (file: string) => import(pathToFileURL(join(p.root, "src", file)).href);
  const [motion, track, room] = await Promise.all(["motion.ts", "track.ts", "room.ts"].map(projectModule));
  const walk = Array.from({ length: motion.DURATION_IN_FRAMES }, (_, f) => {
    const pos = track.frameInputs(f, motion, { ...track.PHONE, hFov: motion.FRAME_HFOV }).pos;
    const [u, v] = room.worldToRoom(pos[0], pos[2]);
    return { u, v };
  });
  // A wall 9 m past the farthest the walk goes; the note was taken at 2.5 s.
  const far = { u: Math.max(...walk.map(q => q.u)) + 9, v: walk[0].v, y: 1.6 };
  p.write("review/notes.json", { notes: [...NOTES, { ...pin, id: 5, point: far }] });
  const wallAt = (q: { u: number; v: number }) => ({ at: [q.u, q.v, 1.6], normal: [-1, 0], along: [0, -1], ground: 0.05, width: 4, top: 3.1, rms: 0.01 });
  p.measure({ wall: wallAt(far) });
  const dry = p.run("--note", "5", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /mount: "wall"/);
  assert.doesNotMatch(dry.stdout, /wake/);
  assert.match(dry.stderr, /^note5-board {2}after t0 the walk comes no nearer than 9\.\d\d m to the pin, so a 6 m wake might never happen: it flips at t0 \(2\.5 s\)$/m);
  // how near the walk comes from t0's frame on (where resolveGfx starts looking), to the mm and never nearer
  const from = Math.ceil(pin.t * motion.FPS - 1e-9);
  const nearest = Math.min(...walk.slice(from).map(q => Math.hypot(q.u - far.u, q.v - far.v)));
  const real = p.run("--note", "5", "--kind", "board", "--text", "Gate 7", "--no-stills");
  assert.equal(real.status, 0, real.stderr);
  assert.equal(JSON.parse(p.saved()!)["note5-board"].nearest, Math.ceil(nearest * 1000) / 1000);
  assert.doesNotMatch(p.items(), /wake/);
  // a board on a wall the walk passes within 6 m of keeps its wake
  p.measure({ wall: wallAt(NOTES[3].point!) });
  const near = p.run("--note", "4", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(near.status, 0, near.stderr);
  assert.match(near.stdout, /wake: \{"within":6\}/);
  assert.doesNotMatch(near.stderr, /flips at t0/);
});

test("a paint's lane is the extent of its page across the strip, whichever way the page lies", timeout, () => {
  // src/gfxPlan.ts paintLayout: the page's right is `along`, its bottom hand * perp(along) (perp(p) = (-p.v, p.u)).
  const layout = (at: { u: number; v: number }, along: { u: number; v: number }, width: number, height: number, hand = 1) => ({
    width, height, room: (x: number, y: number): [number, number] => [at.u + along.u * x - hand * along.v * y, at.v + along.v * x + hand * along.u * y],
  });
  const line = { from: { u: 0, v: 0 }, to: { u: 0, v: 3 } }, at = { u: 0, v: 1.5 };
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  for (const hand of [1, -1]) {
    close(paintLane(layout(at, { u: -hand, v: 0 }, 5.376, 1.6, hand), line), 5.376); // the words across the walk
    close(paintLane(layout(at, { u: 0, v: 1 }, 5.376, 1.6, hand), line), 1.6); // the words along it (before H3)
  }
  // off the line (a --set at) the far side counts
  close(paintLane(layout({ u: 0.5, v: 1.5 }, { u: -1, v: 0 }, 2, 1), line), 3);
});

test("CLI measures a paint strip's ground across the whole width of its words", { timeout: 120_000 }, async t => {
  const p = project(t, "paint-lane");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"] });
  const dry = p.run("--note", "1", "--kind", "paint", "--text", "EXIT", "--to", "6,-1", "--ground", "0", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /along: \{"u":0,"v":-?1\}/, "the words run across the strip, which runs along u");
  const [road] = p.calls().filter(call => call[1] === "tools/roadsurface.py") as string[][];
  const half = Number(road[road.indexOf("--half") + 1]);
  const words = 4 * 1.6 * 0.84; // EXIT at the default capitals (src/kinds/paintPlan.ts)
  assert.ok(half >= words / 2 + 0.05, `--half ${half}: the letters reach ${(words / 2).toFixed(3)} m from the strip's line`);
  assert.equal(half, +(words / 2 + 0.3).toFixed(5));
});

test("a paint's words wider than the floor measured for them warn with both widths and the roadsurface run that measures it again", timeout, () => {
  // EXIT at the default 1.6 m capitals is 5.376 m across; gfx-add measured 0.3 m more each side of the strip's line
  // (half 2.988 m: roadsurface's origin is `pad` before `from` and `half` to the right, its rows rounded up).
  const grid = { from: [3, -1] as [number, number], to: [6, -1] as [number, number], origin: [2, -3.988] as [number, number],
    step: 0.1, ns: 51, nd: 61, hMed: [], hTop: [],
    note: "Ground surface (pad 1 m, half 2.988 m, step 0.1 m, slab -0.0625,0.0775 m relative to floor; tools/roadsurface.py)",
    holes: [{ u: 4, v: -1.2, r: 0.3, source: "given" }, { u: 5, v: -0.5, r: 0.4, source: "detected", cue: "rim", score: 9, fit: 0.1 }] };
  assert.equal(paintGroundWarning("note1-paint", 5.376, grid, "python"), undefined, "the words as measured for");
  assert.equal(paintGroundWarning("note1-paint", 5.976, grid, "python"), undefined, "out to the grid's edge");
  assert.equal(paintGroundWarning("note1-paint", 6.048, grid, "python"), "the words are 6.05 m across the walk, wider than the "
    + "5.98 m of floor measured for them when the note was added: the outer letters take the edge's height and light, and no "
    + "cover cutouts. To measure the floor as wide as the words: python -I tools/roadsurface.py 3,-1 6,-1 --name note1-paint "
    + "--half 3.324 --slab -0.0625,0.0775 --hole 4,-1.2,0.3; then node scripts/gfx-add.mts --stills-only");
  // an older grid, with no origin and no note: centered on the line, and roadsurface's own slab
  const { origin: _, note: __, holes: ___, ...older } = grid;
  assert.match(paintGroundWarning("note1-paint", 8.06, older, "py")!, /^the words are 8\.06 m across the walk, wider than the 6\.00 m .*: py -I tools\/roadsurface\.py 3,-1 6,-1 --name note1-paint --half 4\.33; then/);
});

test("CLI warns when a --set makes a paint's words wider than the floor measured for them, and offers the run that measures it again", { timeout: 120_000 }, async t => {
  const p = project(t, "paint-wide");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"] });
  const added = p.run("--note", "1", "--kind", "paint", "--text", "EXIT", "--to", "6,-1", "--ground", "0", "--no-stills");
  assert.equal(added.status, 0, added.stderr);
  assert.doesNotMatch(added.stdout + added.stderr, /measured for them/);
  const [road] = p.calls().filter(call => call[1] === "tools/roadsurface.py") as string[][];
  // the default capitals (1.6 m): EXIT is 5.376 m across the walk, within the 5.976 m measured for it
  const same = p.run("--set", "note1-paint.cap=1.6", "--no-stills");
  assert.equal(same.status, 0, same.stderr);
  assert.doesNotMatch(same.stdout + same.stderr, /measured for them/);
  // 1.8 m capitals: 4 x 1.8 x 0.84 = 6.048 m across, past it
  const wider = p.run("--set", "note1-paint.cap=1.8", "--dry-run");
  assert.equal(wider.status, 0, wider.stderr);
  const warning = /^note1-paint {2}(the words are 6\.05 m across the walk, wider than the 5\.98 m of floor measured for them when the note was added: .*)$/m.exec(wider.stderr)?.[1];
  assert.ok(warning, wider.stderr);
  const offered = /To measure the floor as wide as the words: (.+); then node scripts\/gfx-add\.mts --stills-only$/.exec(warning)?.[1];
  assert.ok(offered, warning);
  const [exe, ...args] = offered.split(" ");
  assert.equal(exe, "fixture-python", "the Python gfx-add runs the tools with");
  assert.deepEqual(args.slice(0, 4), road.slice(0, 4), "the same strip");
  const flag = (list: string[], name: string) => list[list.indexOf(name) + 1];
  assert.equal(flag(args, "--name"), "note1-paint");
  assert.equal(flag(args, "--slab"), flag(road, "--slab"), "the slab the floor was measured in");
  assert.equal(Number(flag(args, "--half")), +(6.048 / 2 + 0.3).toFixed(3), "half the words' width and 0.3 m, as gfx-add measures");
  // the edit is written as asked, and the warning is the piece's
  const real = p.run("--set", "note1-paint.cap=1.8", "--no-stills");
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /^ {2}the words are 6\.05 m across the walk, wider than the 5\.98 m/m);
  assert.match(p.items(), /cap: 1\.8\b/);
  // measured again as offered (the fixture's roadsurface stands in for it), the same edit no longer warns
  const remeasure = spawnSync(process.execPath, ["--require", "./tools-fixture.cjs", "-e",
    `require("node:child_process").execFileSync(${JSON.stringify(exe)}, ${JSON.stringify(args)})`], { cwd: p.root, encoding: "utf8" });
  assert.equal(remeasure.status, 0, remeasure.stderr);
  const again = p.run("--set", "note1-paint.cap=1.8", "--no-stills");
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout + again.stderr, /measured for them/);
});

test("CLI passes the project room's handedness to paint, mirrored room or not, and to a saved paint that lacks it", { timeout: 120_000 }, async t => {
  const p = project(t, "paint-hand");
  p.measure({ samples: ["+0.000", "+0.005", "+0.010"] });
  const scene = JSON.parse(p.file("src/scene.json")!);
  // the strip runs along +u from note 1; the words read to the walker's right, hand * (0, 1) in the room (gfxPlan roomHand)
  for (const N of [[0, 1], [0, -1]]) {
    p.write("src/scene.json", { ...scene, room: { ...scene.room, N } });
    const A = scene.room.A, hand = A[0] * N[1] - A[1] * N[0] < 0 ? -1 : 1;
    const paint = p.run("--note", "1", "--kind", "paint", "--text", "EXIT", "--to", "6,-1", "--ground", "0", "--no-stills");
    assert.equal(paint.status, 0, paint.stderr);
    assert.ok(p.items().includes(`along: ${JSON.stringify({ u: 0, v: hand })}`), `hand ${hand}: ${p.items()}`);
    assert.equal(JSON.parse(p.saved()!)["note1-paint"].hand, hand);
  }
  // saved before gfx-add passed it: an edit takes the room's
  const saved = JSON.parse(p.saved()!);
  delete saved["note1-paint"].hand;
  p.write("tools/out/gfx/pieces.json", saved);
  const edit = p.run("--set", "note1-paint.cap=1.2", "--no-stills");
  assert.equal(edit.status, 0, edit.stderr);
  assert.match(p.items(), /along: \{"u":0,"v":-1\}/);
});

test("CLI keeps a corner ticker at its pins and warns with the --set that moves it clear; that --set goes through", { timeout: 120_000 }, async t => {
  const p = project(t, "corner");
  // a pillar where u > 5 and v < 0: one face the plane u = 5 facing -u, the other v = 0 facing +v; the walker is at (-4, 5)
  const a = { u: 5, v: -0.8, y: 2.4 }, b = { u: 5.8, v: 0, y: 2.4 };
  p.write("review/notes.json", { notes: [...NOTES, { ...pin, id: 5, point: a }, { ...pin, id: 6, point: b }] });
  const face = (q: typeof a, normal: number[]) => ({ at: [q.u, q.v, q.y], normal, along: [normal[1], -normal[0]], ground: 0, width: 0.6, top: 4, rms: 0.01 });
  p.measure({ samples: ["+0.000", "+0.000", "+0.000"], underside: "3.40", walls: { "5,-0.8,2.4": face(a, [-1, 0]), "5.8,0,2.4": face(b, [0, 1]) } });
  const added = p.run("--note", "5", "--kind", "ticker", "--text", "Main hall", "--to-note", "6", "--no-stills");
  assert.equal(added.status, 0, added.stderr);
  assert.match(p.items(), /from: \{"u":5,"v":-0\.8\}/);
  assert.match(p.items(), /to: \{"u":5\.8,"v":0\}/);
  const middle = p.calls().find(call => call[1] === "tools/vclear.py") as string[];
  assert.deepEqual(middle.slice(2, 4).map(Number), [5.4, -0.4], "the underside is measured where the band stands");
  const warning = /^ {2}(the two notes are on faces 90 degrees apart \(a corner\): .*)$/m.exec(added.stdout)?.[1];
  assert.ok(warning, added.stdout);
  const distance = Number(/move it (\d+\.\d\d) m out/.exec(warning)![1]);
  const sets = [...warning.matchAll(/--set '([^']+)'/g)].map(m => ["--set", m[1]]).flat();
  assert.equal(sets.length, 4, warning);
  // as the warning gives them, without a shell: the band moves out of the pillar along the bisector (-1, 1)
  const moved = p.run(...sets, "--no-stills");
  assert.equal(moved.status, 0, moved.stderr);
  const entry = p.items().slice(p.items().indexOf("gfx-add: begin note5-ticker"));
  const ends = ["from", "to"].map(end => JSON.parse(new RegExp(`\\b${end}: (\\{[^}]+\\})`).exec(entry)![1]) as { u: number; v: number });
  for (const [end, pinned] of [[ends[0], a], [ends[1], b]] as const) {
    const du = end.u - pinned.u, dv = end.v - pinned.v;
    assert.ok(du < 0 && Math.abs(du + dv) < 1e-5 && Math.abs(Math.hypot(du, dv) - distance) < 0.006, JSON.stringify(ends));
  }
  assert.doesNotMatch(moved.stdout, /a corner/);
});

test("wallat's clutter is kept, fields a later wallat adds are let through, and the warning about clutter is wallat's own", timeout, () => {
  const fit = { at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.012, r: 0.5 };
  const wall = readWallFit("wallat: splats stand 0.31 m in front of the wall\n" + JSON.stringify({ ...fit, clutter: 0.31 }));
  assert.equal(wall.clutter, 0.31);
  assert.equal(readWallFit(JSON.stringify(fit)).clutter, undefined, "an older wallat prints none");
  assert.throws(() => readWallFit(JSON.stringify({ ...fit, clutter: "far" })), /wallat printed no wall fit/);
  assert.deepEqual(readWallFit(JSON.stringify({ ...fit, clutter: 0.31, proud: 0.06, warnings: ["wallat: ..."], next: { a: 1 } })), wall);
  // gfx-add passes wallat's stderr on (the CLI test below), so it does not say the clutter a second time
  for (const clutter of [0.31, 0.05, -0.2, undefined]) assert.deepEqual(wallWarnings({ ...wall, clutter }, 1, 2), [], `clutter ${clutter}`);
});

test("CLI passes wallat's own warnings on as the piece's, once each, for the walls it is measured on", { timeout: 120_000 }, async t => {
  const p = project(t, "wallat-says");
  const wall = { at: [1.01, 2.02, 1.6], normal: [0, -1], along: [-1, 0], ground: 0.05, width: 2.4, top: 3.1, rms: 0.031, r: 0.25 };
  const says = [
    "wallat: rms 0.062 m within 0.5 m is above 0.04 m (a corner or an edge in the circle?); fitting again within 0.25 m",
    "wallat: splats stand 0.31 m in front of the wall within 0.25 m of the point (a pipe, a lamp, a sign?); `at` is on the wall itself",
    "wallat: the splats taken for the wall stand 0.06 m in front of its fitted plane within 0.25 m of the point (a rough wall, a curved one such as a column, or a conduit, a ledge or a frame close to it); `at` is on their front",
  ];
  // a field this gfx-add does not know (a later wallat's) is let through
  p.measure({ wall: { ...wall, clutter: 0.31, proud: 0.06 }, wallatSays: [...says, "RuntimeWarning: numpy says something"] });
  const once = (text: string, prefix: string) => says.every(said => text.split(/\r?\n/).filter(line => line === prefix + said).length === 1);
  const dry = p.run("--note", "4", "--kind", "neon", "--text", "Open", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(once(dry.stderr, "note4-neon  "), dry.stderr);
  assert.doesNotMatch(dry.stderr, /numpy|something stands/, "only wallat's own lines, and the clutter once");
  const real = p.run("--note", "4", "--kind", "neon", "--text", "Open", "--no-stills");
  assert.equal(real.status, 0, real.stderr);
  assert.ok(once(real.stdout, "  "), real.stdout);
  assert.equal(JSON.parse(p.saved()!)["note4-neon"].wall.clutter, 0.31);
  // a board on the wall says them too
  const board = p.run("--note", "4", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(board.status, 0, board.stderr);
  assert.match(board.stdout, /mount: "wall"/);
  assert.ok(once(board.stderr, "note4-board  "), board.stderr);
  // a ticker measures a wall at each of its notes: what both say is said once
  const a = { u: 0.5, v: 2, y: 2.4 }, b = { u: 2.5, v: 2, y: 2.4 };
  p.write("review/notes.json", { notes: [...NOTES, { ...pin, id: 5, point: a }, { ...pin, id: 6, point: b }] });
  const face = (q: typeof a) => ({ ...wall, at: [q.u, q.v, q.y], normal: [0, 1], along: [1, 0], ground: 0 }); // toward the walker
  p.measure({ samples: ["+0.000", "+0.000", "+0.000"], underside: "3.40", walls: { "0.5,2,2.4": face(a), "2.5,2,2.4": face(b) }, wallatSays: says });
  const ticker = p.run("--note", "5", "--kind", "ticker", "--text", "Main hall", "--to-note", "6", "--dry-run");
  assert.equal(ticker.status, 0, ticker.stderr);
  assert.equal(p.calls().filter(call => call[1] === "tools/wallat.py" && call[2] !== "1,2,1.6").length, 2);
  assert.ok(once(ticker.stderr, "note5-ticker  "), ticker.stderr);
  // a board that wallat refuses hangs, and what wallat said about the wall it did not take is not the board's
  p.measure({ samples: ["+0.050", "+0.050", "+0.050"], underside: "3.40", wallatSays: says });
  const hung = p.run("--note", "1", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(hung.status, 0, hung.stderr);
  assert.match(hung.stdout, /mount: "hang"/);
  assert.doesNotMatch(hung.stdout + hung.stderr, /wallat:/);
  // and a wall piece wallat refuses stops with its last line, as before
  const refused = p.run("--note", "4", "--kind", "neon", "--text", "Open", "--dry-run");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^note4-neon {2}.*no wall at 1,2,1\.6: the plane fit is 0\.31 m off$/m);
  assert.doesNotMatch(refused.stderr, /fitting again/);
});

test("CLI measures overhead once for a hung board", { timeout: 120_000 }, async t => {
  const p = project(t, "hang-once");
  p.measure({ samples: ["+0.050", "+0.050", "+0.050"], underside: "3.40" });
  const hung = p.run("--note", "1", "--kind", "board", "--text", "Gate 7", "--dry-run");
  assert.equal(hung.status, 0, hung.stderr);
  assert.match(hung.stdout, /mount: "hang"/);
  assert.match(hung.stdout, /hangTo: 3\.4\b/);
  assert.match(hung.stdout, /^note1-board {2}ground 0\.050 m, three points within 0 mm\.$/m);
  assert.match(hung.stdout, /^note1-board {2}hangs from 3\.40 m\.$/m);
  assert.equal(p.calls().filter(call => call[1] === "tools/vclear.py").length, 1);
});

test("CLI done and self-lit tiles pick the sharpest clear frame, ground keeps footprint, and focus stays a warning", { timeout: 120_000 }, async t => {
  const p = project(t, "focus-tile");
  const frames = 60;
  // Soft at first clear frame (6), sharp 1 s later (36); blade lightbox is self-lit, route is on the ground.
  const bladeCaps = Array(frames).fill(45);
  const bladeBlur = Array.from({ length: frames }, (_, f) => f >= 36 ? 2.2 : 4.4);
  const softCaps = Array(frames).fill(45);
  const softBlur = Array(frames).fill(4.4);
  p.measure({
    frames, step: 1, focus: Array(frames).fill(8),
    samples: ["+0.000", "+0.000", "+0.000"],
    wall: { at: [1, 2, 1.6], normal: [0, -1], along: [-1, 0], ground: 0, width: 4, top: 4, rms: 0.01 },
    projection: {
      "note4-blade": { caps: bladeCaps, blurPx: bladeBlur },
      "note1-title": { caps: softCaps, blurPx: softBlur },
    },
  });
  const run = p.run(
    "--note", "4", "--kind", "blade", "--design", "lightbox", "--text", "Exit",
    "--note", "1", "--kind", "title", "--text", "Soft", "--ground", "0",
    "--note", "1", "--kind", "route", "--to", "6,-1", "--ground", "0",
  );
  assert.equal(run.status, 0, `focus warning must not fail exit code:\n${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /WARNING - lettering lacks 0\.5 s of continuous sharp, clear reading time/);
  const stills = p.calls().find(call => call[1] === "tools/gfxstills.py")!;
  const tiles = stills[6] as { piece: string; role: string; frame: number; check?: string }[];
  const bladeDone = tiles.find(tile => tile.piece === "note4-blade" && tile.role === "done")!.frame;
  const bladeSelfLit = tiles.filter(tile => tile.piece === "note4-blade" && tile.role === "selflit").map(tile => tile.frame);
  assert.equal(bladeDone, 36, "blade done tile picks the sharpest clear frame (earliest on tie)");
  assert.deepEqual(bladeSelfLit, [36, 36], "blade self-lit pair uses the same frame");
  const routeDone = tiles.find(tile => tile.piece === "note1-route" && tile.role === "done")!.frame;
  const routeGround = tiles.find(tile => tile.piece === "note1-route" && tile.role === "ground")!.frame;
  assert.equal(routeDone, routeGround, "ground piece keeps its footprint frame");
});

test("a string's end holds on something or is refused by its note, and takes a plate only on a wall it leaves squarely", timeout, () => {
  const span = { held: [40, 0.4], hits: [{ what: "cable", from: 1, to: 1.2 }], floor: null, unmeasured: 3, samples: 9, sag: 0.3 };
  const fit = readSpan("spanclear says\n" + JSON.stringify({ ...span, extra: 1 }) + "\n");
  assert.deepEqual(fit, span);
  assert.equal(spanRefusal(fit, ["note 3", "note 4"]), "note 4 holds on nothing here: pin it on the wall, column or beam itself");
  assert.equal(spanRefusal({ ...fit, held: [4.9, 0] }, ["note 3", "note 4"]), "note 3 and note 4 hold on nothing here: pin it on the wall, column or beam itself");
  assert.equal(spanRefusal({ ...fit, held: [5, 15] }, ["note 3", "note 4"]), undefined);
  for (const bad of ["", "{}", JSON.stringify({ ...span, held: [1] }), JSON.stringify({ ...span, hits: [{ what: "x" }] })]) assert.throws(() => readSpan(bad), /spanclear printed no span/);
  assert.deepEqual(spanArgs({ u: 0, v: 1, y: 3 }, { u: 5, v: 1, y: 3.2 }, 0.3, 0.18), ["0,1,3", "5,1,3.2", "--sag", "0.3", "--drop", "0.18", "--json"]);
  const pin = { u: 0, v: 0, y: 3 }, wall = (angle: number, u = 0.03) => ({ at: { u, v: 0.01, y: 3 }, normal: { u: Math.cos(angle * Math.PI / 180), v: Math.sin(angle * Math.PI / 180) },
    along: { u: 0, v: 1 }, ground: 0, width: 3, top: 4, rms: 0.01 });
  assert.deepEqual(endOnWall(pin, { u: 5, v: 0, y: 3 }, wall(50)), { at: { u: 0.03, v: 0.01, y: 3 }, normal: wall(50).normal });
  assert.equal(endOnWall(pin, { u: 5, v: 0, y: 3 }, wall(70)), undefined, "along the wall");
  assert.equal(endOnWall(pin, { u: 5, v: 0, y: 3 }, wall(0, 0.2)), undefined, "the wall is not at the pin");
});

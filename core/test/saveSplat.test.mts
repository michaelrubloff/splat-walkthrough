import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { directorFixture, removeTempProject } from "../../review/test/helpers.mts";
import { FX_SAVE, gradeColor, gradeShift } from "../src/fxMath.ts";
import { PATTERN_DEFAULTS } from "../src/morphlab/defaults.ts";
import type { FxItem } from "../src/track.ts";
import { plyFingerprint, readLayout } from "../scripts/plyRows.mts";
import { splatPlan, type PlanFilm } from "../scripts/splatPlan.mts";

// ---- The plan: what is saved, and what is not ----
const at = { place: 0, t0: 1 }, NEVER = 1e9, zero = [0, 0, 0];
const night: Extract<FxItem, { kind: "night" }> = { ...at, kind: "night", fall: 1, tDawn: 6, rise: 1, pick: null, stars: null, sky: null };
const snow: Extract<FxItem, { kind: "snow" }> = { ...at, kind: "snow", grow: 1, tMelt: 6, melt: 1, fog: 0.1, flakes: 10, box: [9, 9, 9], ground: 0 };
const grade = { kind: "grade" as const, grow: 2, amount: 0.7, saturation: 1.25,
  tone: [0, 0.08, 0.21, 0.34, 0.44, 0.59, 0.72, 0.82, 0.95],
  shadows: [-0.02, 0, 0.08], mids: [0.03, 0.01, 0], highlights: zero };
const pattern: Extract<FxItem, { kind: "pattern" }> = { ...at, kind: "pattern", tBack: NEVER, ramp: 1, mode: 22, center: zero, settings: PATTERN_DEFAULTS };
const morph: Extract<FxItem, { kind: "morph" }> = { ...at, kind: "morph", to: 1, via: 0, dur: 2, mask: 0, style: 0, center: zero, radius: 5, softness: 1 };
const dissolve: Extract<FxItem, { kind: "dissolve" }> = { ...at, kind: "dissolve", tBack: NEVER, anchor: zero, speed: 2, reach: 6, minY: -NEVER, edge: 1 };
const film = (items: FxItem[], more: Partial<PlanFilm> = {}): PlanFilm => ({ fx: { items, glow: 0, glowKey: 1.4 }, background: null,
  labels: items.map((_, i) => `EFFECTS[${i}]`), places: ["hall", "annex"], sky: true, graphics: 0, ...more });
const SKY = "the place's sky file, which these effects do not change";
const CAMERA = "the camera's lens, blur, exposure and grain";

test("each kind is saved, partly saved or left out with the engine's own sentence", { timeout: 5000 }, () => {
  const ripple: FxItem = { ...at, kind: "ripple", anchor: zero, speed: 1, amp: 1, wave: 1, life: 5 };
  const scan: FxItem = { ...at, kind: "scan", from: zero, dir: [1, 0, 0], speed: 1, reach: 9, depth: 1, low: zero, high: zero };
  const unroll: FxItem = { ...at, kind: "unroll", from: zero, dir: [1, 0, 0], speed: 1, lead: 1, zone: 1, twist: 1, reach: 9 };
  const stars = { ...night, stars: { count: 9, radius: 30 } };
  const graded = { ...at, ...grade, tClear: NEVER, clearS: 1 };
  const plan = splatPlan(film([dissolve, scan, unroll, ripple, pattern, stars, snow, graded]), 3, 0);
  assert.deepEqual(plan.effects.map(e => [e.kind, e.state, e.sentence]), [
    ...(["dissolve", "scan", "unroll", "ripple", "pattern"] as const).map(k => [k, "saved", FX_SAVE[k].sentence]),
    ["night", "partly", FX_SAVE.night.sentence], ["snow", "partly", FX_SAVE.snow.sentence], ["grade", "saved", FX_SAVE.grade.sentence],
  ]);
  assert.equal(plan.scan.length, 8);
  assert.deepEqual(plan.sky, [stars, snow, graded]);
  const skyless = splatPlan(film([stars], { sky: false }), 3, 0);
  assert.deepEqual([skyless.sky, skyless.leftOut], [[], ["the stars", CAMERA]]);
  assert.deepEqual([plan.refused, plan.leftOut], [[], ["the stars", "the haze", "the falling snow", CAMERA]]);
  // A night without stars or a sky, and snow without flakes or haze, lose nothing.
  assert.deepEqual(splatPlan(film([night, { ...snow, fog: 0, flakes: 0 }]), 3, 0).effects.map(e => e.state), ["saved", "saved"]);
  assert.equal(splatPlan(film([{ ...night, sky: { day: [zero, zero], night: [zero, zero] } }]), 3, 0).effects[0].state, "partly");
});

test("a night speaks of its lit pick only when it has one", { timeout: 5000 }, () => {
  const stars = { count: 9, radius: 30 };
  const pick = { rgb: zero, tol: 0.3, minY: -NEVER, at: zero, normal: null, half: 3, lit: zero, gain: 3, reach: 8 };
  const said = (item: FxItem) => splatPlan(film([item]), 3, 0).effects[0].sentence;
  assert.equal(said({ ...night, stars }), "The night color stays. Stars and the sky cannot be saved.");
  assert.equal(said({ ...night, stars, pick }), "The night color stays, and so does the lit pick. Stars and the sky cannot be saved.");
});

test("the left-out list names every part of an effect that the file will not hold", { timeout: 5000 }, () => {
  const stars = { count: 9, radius: 30 }, sky: typeof night.sky = { day: [zero, zero], night: [zero, zero] };
  const lost = (...items: FxItem[]) => splatPlan(film(items, { sky: false }), 3, 0).leftOut.slice(0, -1);
  assert.deepEqual(lost({ ...night, stars }), ["the stars"]);
  assert.deepEqual(lost({ ...night, sky }), ["the night's sky"]);
  assert.deepEqual(lost({ ...snow, flakes: 0 }), ["the haze"]);
  assert.deepEqual(lost({ ...snow, fog: 0 }), ["the falling snow"]);
  assert.deepEqual(lost({ ...night, stars, sky }, snow, { ...night, stars }), ["the stars", "the night's sky", "the haze", "the falling snow"], "each part once");
  assert.deepEqual(lost(dissolve, night, { ...snow, fog: 0, flakes: 0 }, pattern), [], "nothing of these is lost");
  assert.deepEqual(lost({ ...night, stars, t0: 5 }, { ...snow, place: 1 }), [], "not in this picture");
  // Whatever the Effect lines call left out or partly saved has its part in the list.
  assert.deepEqual(splatPlan(film([morph], { sky: false }), 2, 0).leftOut, ["the morph", CAMERA]);
  assert.deepEqual(lost({ ...pattern, layout: "volumetricKaleidoscope" }), ["the copies of the scan"]);
  assert.deepEqual(lost({ ...pattern, mode: 0 }), ["a pattern that changes nothing"]);
});

test("fog stays out of the saved scan and sky without blocking other effects", { timeout: 5000 }, () => {
  const fog: FxItem = { ...at, kind: "fog", grow: 1, tClear: 6, clearS: 1, amount: 1, reach: 60, low: 0.5,
    top: 1.8, drift: 0, halo: 0.3, ground: 0, u: [1, 0] };
  const plan = splatPlan(film([fog, night, { ...fog, place: 1 }, { ...fog, t0: 5 }]), 3, 0);
  assert.deepEqual(plan.effects.map(e => e.state), ["left out", "saved", "elsewhere", "idle"]);
  assert.equal(plan.effects[0].sentence, FX_SAVE.fog.sentence);
  assert.deepEqual([plan.scan, plan.sky, plan.refused, plan.leftOut], [[night], [night], [], ["the fog and mist", CAMERA]]);
  assert.deepEqual(splatPlan(film([fog]), 8, 0).leftOut, [SKY, CAMERA]);
  const word: FxItem = { ...at, kind: "formation", name: "word", until: 7, design: "calmLift", seed: 1, count: 40,
    figure: { lines: ["UPTOWN"] }, center: zero, right: [1, 0, 0], w: 2, h: 1, source: { center: zero, radius: 2 } };
  const gathered = splatPlan(film([night, fog, word], { graphics: 1 }), 3, 0);
  assert.deepEqual(gathered.scan, [night]);
  assert.equal(gathered.effects[2].sentence, FX_SAVE.formation.sentence);
  assert.ok(gathered.leftOut.includes("the gathered splats"));
});

test("an effect at rest or in another place is listed and not saved", { timeout: 5000 }, () => {
  const plan = splatPlan(film([night, { ...snow, place: 1 }, { ...night, t0: 5 }]), 3, 0);
  assert.deepEqual(plan.effects.map(e => e.state), ["saved", "elsewhere", "idle"]);
  assert.match(plan.effects[1].sentence, /annex/);
  assert.deepEqual(plan.scan, [night]);
});

test("a morph stops the save only while it plays, and copies are not supported yet", { timeout: 5000 }, () => {
  assert.deepEqual([0.5, 1, 2, 3, 4].map(t => splatPlan(film([night, morph]), t, 0).refused.length), [0, 0, 1, 0, 0]);
  assert.match(splatPlan(film([morph]), 2, 0).refused[0], /A morph shows two scans/);
  assert.equal(splatPlan(film([morph]), 5, 0).effects[0].state, "idle");
  const copies: FxItem = { ...pattern, mode: 0, layout: "volumetricKaleidoscope" };
  assert.match(splatPlan(film([copies]), 3, 0).refused[0], /not supported yet/);
  assert.deepEqual(splatPlan(film([copies]), 0.5, 0).refused, []);
  const still = splatPlan(film([{ ...pattern, mode: 0 }]), 3, 0);
  assert.deepEqual([still.scan, still.effects[0].state, still.effects[0].sentence], [[], "left out", FX_SAVE.pattern.passthrough.sentence]);
});

test("a kind the shader does not draw stops the tool instead of passing as saved", { timeout: 5000 }, () => {
  assert.throws(() => splatPlan(film([{ ...at, kind: "repaint" } as unknown as FxItem]), 3, 0), /EFFECTS\[0\].*repaint/);
});

test("everything drawn outside the scan is named", { timeout: 5000 }, () => {
  const all = splatPlan(film([dissolve], { fx: { items: [dissolve], glow: 0.5, glowKey: 1.4 }, background: { color: [0, 0, 0] }, graphics: 2, ring: { glow: 0.4, glowKey: 1.05 } }), 3, 0);
  assert.deepEqual(all.leftOut, ["glow", "background", "the portal rings and their light", "2 graphics with their light and shade", SKY, CAMERA]);
  assert.equal(all.glowKey, 1.05, "a glowing ring sets the key, as in the picture");
  const dull = splatPlan(film([dissolve], { fx: { items: [dissolve], glow: 0.5, glowKey: 1.4 }, ring: { glow: 0, glowKey: 1.05 } }), 3, 0);
  assert.deepEqual([dull.glowKey, dull.leftOut[0]], [1.4, "glow"], "under a ring without glow the effects' own glow is drawn");
  assert.deepEqual(splatPlan({ ...film([]), fx: undefined, sky: false }, 3, 0).leftOut, [CAMERA]);
});

// ---- The command, on a copy of the director's test project with a small made-up scan ----
type Row = { p: number[]; rgb?: number[]; a?: number };
const COLUMNS = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ");
function ply(rows: Row[]) {
  const head = ["ply", "format binary_little_endian 1.0", `element vertex ${rows.length}`, ...COLUMNS.map(c => `property float ${c}`), "end_header", ""].join("\n");
  const data = rows.flatMap(({ p, rgb = [0.6, 0.5, 0.4], a = 0.9 }) => [...p, ...rgb.map(v => (v - 0.5) / 0.28209479177387814), Math.log(a / (1 - a)), -4, -4.5, -5, 1, 0, 0, 0]);
  return Buffer.concat([Buffer.from(head), Buffer.from(new Float32Array(data).buffer)]);
}
const grid = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ p: [(i % 20) * 0.6 - 6, (i % 7) * 0.4, Math.floor(i / 20) % 20 * 0.6 - 6] }));
const NIGHT = { format: "splat-walkthrough-look", version: 1, id: "blue", name: "Blue", view: 4, effects: [{ kind: "night", fall: 2, stars: { count: 20 } }] };

async function project(t: TestContext, { rows = grid(400), effects }: { rows?: Row[]; effects?: string } = {}) {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const file = (...f: string[]) => join(dir, ...f);
  unlinkSync(file("public/scene.ply"));
  writeFileSync(file("public/scene.ply"), ply(rows));
  mkdirSync(file("src/looks"));
  writeFileSync(file("src/looks/blue.json"), JSON.stringify(NIGHT));
  if (effects !== undefined) {
    const source = readFileSync(file("src/blocking.ts"), "utf8"), start = source.indexOf("export const EFFECTS"), end = source.indexOf("\n];", start) + 3;
    assert.ok(start > 0 && end > start);
    writeFileSync(file("src/blocking.ts"), source.slice(0, start) + `export const EFFECTS: FxCue[] = [${effects}];` + source.slice(end));
  }
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, ["scripts/save-splat.mts", ...args], { cwd: dir, encoding: "utf8", timeout: 60000 });
    assert.ifError(result.error);
    return result;
  };
  const pass = (...args: string[]) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  };
  const refuse = (message: RegExp, ...args: string[]) => {
    const result = run(...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /\n\s+at /, "a refusal is a sentence, not a stack");
  };
  const saved = () => existsSync(file("out/splats")) ? readdirSync(file("out/splats")).sort() : [];
  return { dir, file, run, pass, refuse, saved };
}

test("a look is saved beside the film as a new scan with a record, and the scan stays as it was", { timeout: 120000 }, async t => {
  const { dir, file, pass, saved } = await project(t);
  const scan = file("public/scene.ply"), before = readFileSync(scan), { mtimeMs } = statSync(scan);
  const text = pass("--look", "blue", "--held", "--time", "1.5");
  const base = saved()[0].replace(/_v1\.ply$/, "");
  assert.deepEqual(saved(), [`${base}_v1.ply`, `${base}_v1.ply.json`]);
  assert.match(base, /_blue_1\.5s$/);
  assert.ok(readFileSync(scan).equals(before));
  assert.equal(statSync(scan).mtimeMs, mtimeMs);
  assert.match(text, /partly.*Stars and the sky cannot be saved/);
  assert.match(text, /400 -> 400 \(0 dropped, 400 changed/);
  assert.match(text, /Original unchanged/);
  assert.match(text, /^Left out: the stars, .*camera's lens/m);
  assert.match(text, /^Next .*Remove EFFECTS\[0\] \(dissolve\) from it/m, "the film's own effect was saved with the look; the look is not in the film");

  const out = file("out/splats", `${base}_v1.ply`), record = JSON.parse(readFileSync(out + ".json", "utf8"));
  const { count, stride, body } = await readLayout(out);
  assert.deepEqual([count, stride], [400, 56]);
  // Night darkens every splat to blue: worked by hand from FX_NIGHT for the one color of this scan.
  const luma = 0.299 * 0.6 + 0.587 * 0.5 + 0.114 * 0.4;
  const row = readFileSync(out).subarray(body);
  [[0.1, 0.05, 0.6], [0.14, 0.06, 0.5], [0.3, 0.1, 0.4]].forEach(([tint, keep, c], k) => {
    assert.ok(Math.abs(0.5 + 0.28209479177387814 * row.readFloatLE(12 + 4 * k) - (luma * tint + c * keep)) < 1e-5);
  });
  assert.deepEqual(record.source, plyFingerprint(scan));
  assert.deepEqual(record.file, plyFingerprint(out));
  assert.equal(record.format, "splat-walkthrough-saved-splat");
  assert.equal(record.version, 1);
  assert.deepEqual([record.time, record.place, record.moved, record.look.id, record.lens.length], [1.5, { index: 0, name: "hall" }, false, "blue", 3]);
  assert.match(record.look.hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(record).includes(JSON.stringify(dir).slice(1, -1)), "the record holds no path of this machine");

  // The next save never takes the first one's place, and one save of a saved file says so.
  pass("--look", "blue", "--held", "--time", "1.5");
  assert.equal(saved().length, 4);
  writeFileSync(scan, readFileSync(out));
  assert.match(pass("--look", "blue", "--held", "--time", "1.5"), /already a saved splat/);
});

test("a reference grade after night saves the engine's colors on both the scan and the sky", { timeout: 60000 }, async t => {
  const { file, pass } = await project(t, { effects: "" });
  const scene = JSON.parse(readFileSync(file("src/scene.json"), "utf8"));
  writeFileSync(file("src/scene.json"), JSON.stringify({ ...scene, sky: "dome.ply" }));
  writeFileSync(file("public/dome.ply"), ply(grid(10)));
  writeFileSync(file("src/looks/blue.json"), JSON.stringify({ ...NIGHT, effects: [{ kind: "night", fall: 2 }, grade] }));
  const text = pass("--look", "blue", "--held", "--time", "1.5", "--out", "graded.ply");
  assert.match(text, /grade .*saved/);
  assert.ok(text.includes(FX_SAVE.grade.sentence));
  const lum = 0.299 * 0.6 + 0.587 * 0.5 + 0.114 * 0.4;
  const expected = gradeColor([lum * 0.1 + 0.6 * 0.05, lum * 0.14 + 0.5 * 0.06, lum * 0.3 + 0.4 * 0.1],
    { ...grade, shadows: gradeShift(grade.shadows), mids: gradeShift(grade.mids) }, 1);
  for (const name of ["graded.ply", "graded_sky.ply"]) {
    const { body } = await readLayout(file(name));
    const row = readFileSync(file(name)).subarray(body);
    expected.forEach((value, k) => assert.ok(Math.abs(0.5 + 0.28209479177387814 * row.readFloatLE(12 + 4 * k) - value) < 1e-5));
  }
});

test("the film as it is: moved splats, dropped splats and graphics' neighbors in the list", { timeout: 60000 }, async t => {
  const { pass, saved, file } = await project(t, { effects:
    `{ kind: "dissolve", at: 0, from: [0, 0, 1], speed: 8, reach: 9 }, { kind: "ripple", at: 9, from: [0, 0, 0], speed: 1, amp: 0.1, wave: 1, life: 2 }, { kind: "snow", at: 0, grow: 1, place: 1 }, { kind: "fog", at: 0 }` });
  const text = pass("--time", "1");
  assert.match(text, /dissolve \(EFFECTS\[0\]\): saved/);
  assert.match(text, /ripple \(EFFECTS\[1\]\): not playing/);
  assert.match(text, /snow \(EFFECTS\[2\]\): in another place.*annex/);
  assert.match(text, /fog \(EFFECTS\[3\]\): left out/);
  assert.match(text, /^Left out: the fog and mist, /m);
  assert.match(text, /portal rings/);
  assert.match(text, /^Next .*EFFECTS\[0\].*src\/blocking\.ts.*twice/m);
  assert.doesNotMatch(text, /^Next .*EFFECTS\[[123]\]/m, "only what was saved");
  const [name] = saved(), record = JSON.parse(readFileSync(file("out/splats", name + ".json"), "utf8"));
  assert.match(name, /_film_1s_v1\.ply$/);
  assert.equal(record.moved, true);
  assert.equal(record.look, null);
  assert.ok(record.counts.dropped > 50);
  assert.equal(record.counts.written, 400 - record.counts.dropped);
  // The other place, asked for by name.
  assert.match(pass("--time", "1", "--place", "annex", "--out", file("annex.ply")), /snow \(EFFECTS\[2\]\): partly/);
  assert.equal(JSON.parse(readFileSync(file("annex.ply.json"), "utf8")).place.index, 1);
});

test("a dry run lists the plan and writes nothing", { timeout: 60000 }, async t => {
  const { pass, file } = await project(t);
  const text = pass("--look", "blue", "--held", "--time", "1.5", "--dry-run");
  assert.match(text, /night .*partly/);
  assert.match(text, /^Left out: the stars, /m);
  assert.match(text, /At most 400 splats/);
  writeFileSync(file("src/looks/white.json"), JSON.stringify({ ...NIGHT, id: "white", effects: [{ kind: "snow", grow: 1 }] }));
  assert.match(pass("--look", "white", "--held", "--time", "1.5", "--dry-run"), /^Left out: the haze, the falling snow, /m);
  assert.ok(!existsSync(file("out/splats")));
});

test("a look on a film without effects leaves nothing to remove", { timeout: 60000 }, async t => {
  const { pass } = await project(t, { effects: "" });
  assert.doesNotMatch(pass("--look", "blue", "--held", "--time", "1.5"), /^Next/m);
});

test("nothing to save writes nothing and says so", { timeout: 60000 }, async t => {
  const { refuse, saved } = await project(t, { effects: `{ kind: "dissolve", at: 0.5, from: [400, 400, 1], speed: 1, reach: 1 }` });
  refuse(/no effect.*at 0\.2 s/i, "--time", "0.2");
  refuse(/change no splat/i, "--time", "1");
  assert.deepEqual(saved(), []);
});

test("what cannot be done is refused before anything is written", { timeout: 180000 }, async t => {
  const { file, refuse, saved, run } = await project(t);
  const look = ["--look", "blue", "--held"], time = ["--time", "1.5"];
  refuse(/--time/, ...look);
  refuse(/--time/, ...look, "--time", "soon");
  refuse(/film.*0 to/, ...look, "--time", "900");
  refuse(/film.*0 to/, ...look, "--time", "-1");
  refuse(/Unknown option --fast/, ...time, "--fast");
  refuse(/--at.*--look/, ...time, "--at", "2");
  refuse(/no place.*cellar/, ...look, ...time, "--place", "cellar");
  refuse(/\.ply/, ...look, ...time, "--out", file("out/look.spz"));
  refuse(/public/, ...look, ...time, "--out", file("public/new.ply"));
  refuse(/public/, ...look, ...time, "--out", file("public/deeper/new.ply"));
  assert.ok(!existsSync(file("public/deeper")));
  // Through a folder link, and over a name that is a hard link to the scan.
  symlinkSync(file("public"), file("elsewhere"), "junction");
  refuse(/public/, ...look, ...time, "--out", file("elsewhere/new.ply"));
  const before = readFileSync(file("public/scene.ply"));
  linkSync(file("public/scene.ply"), file("linked.ply"));
  refuse(/already exists/, ...look, ...time, "--out", file("linked.ply"));
  writeFileSync(file("kept.ply.json"), "{}");
  refuse(/already exists/, ...look, ...time, "--out", file("kept.ply"));
  assert.ok(!existsSync(file("kept.ply")));
  assert.ok(readFileSync(file("public/scene.ply")).equals(before));
  assert.deepEqual(readdirSync(file("public")), ["scene.ply"]);
  unlinkSync(file("elsewhere"));
  writeFileSync(file("public/scene.ply"), before.subarray(0, -8));
  refuse(/cut short/, ...look, ...time);
  assert.deepEqual(saved(), []);
  assert.equal(run("--help").status, 0);
});

test("a full disk, a stop and a scan that changes leave no file behind", { timeout: 120000 }, async t => {
  const { dir, file, saved } = await project(t);
  // Loaded from the project copy, so that its three, its walk and its scan are used.
  const { saveSplat } = await import(pathToFileURL(file("scripts/save-splat.mts")).href) as typeof import("../scripts/save-splat.mts");
  const args = ["--look", join(dir, "src/looks/blue.json"), "--held", "--time", "1.5"];
  const quiet = { say: () => {} };
  await assert.rejects(saveSplat(args, { ...quiet, free: () => 1000 }), /disk space/);
  const stopped = AbortSignal.abort(new Error("Stopped."));
  await assert.rejects(saveSplat(args, { ...quiet, signal: stopped }), /Stopped/);
  await assert.rejects(saveSplat(args, { ...quiet, onProgress: () => writeFileSync(file("public/scene.ply"), ply(grid(399))) }), /scan changed/);
  assert.deepEqual(saved(), []);
});

test("a killed save leaves no finished file", { timeout: 120000 }, async t => {
  const { dir, file, saved } = await project(t, { rows: grid(600_000) });
  const child = spawn(process.execPath, ["scripts/save-splat.mts", "--look", "blue", "--held", "--time", "1.5"], { cwd: dir, stdio: "ignore" });
  const ended = new Promise(done => child.on("exit", done));
  t.after(() => { child.kill("SIGKILL"); });
  const until = Date.now() + 60000;
  while (!saved().length && child.exitCode === null && Date.now() < until) await new Promise(done => setTimeout(done, 5));
  child.kill("SIGKILL");
  await ended;
  assert.ok(existsSync(file("out/splats")));
  assert.deepEqual(saved().filter(f => !f.startsWith(".")), []);
});

test("two saves at once take two names", { timeout: 120000 }, async t => {
  const { dir, saved } = await project(t);
  const codes = await Promise.all([0, 1, 2].map(() => new Promise(done => {
    const child = spawn(process.execPath, ["scripts/save-splat.mts", "--look", "blue", "--held", "--time", "1.5"], { cwd: dir, stdio: "ignore" });
    t.after(() => { child.kill(); });
    child.on("exit", done);
  })));
  assert.deepEqual(codes, [0, 0, 0]);
  assert.deepEqual(saved().filter(f => f.endsWith(".ply")).map(f => /_v\d+/.exec(f)![0]), ["_v1", "_v2", "_v3"]);
  assert.equal(saved().length, 6);
});

test("night saves only a real sky and leaves out installed snow even without a cue", { timeout: 120000 }, async t => {
  const { file, pass } = await project(t, { effects: `{ kind: "night", at: 0, fall: 1 }` });
  const scene = { ...JSON.parse(readFileSync(file("src/scene.json"), "utf8")), added: ["snow.ply"] };
  writeFileSync(file("public/snow.ply"), ply(grid(10)));
  writeFileSync(file("src/scene.json"), JSON.stringify(scene));
  const text = pass("--time", "1.5", "--out", "first.ply");
  assert.match(text, /Left out: .*the place's added files/);
  assert.doesNotMatch(text, /sky file/);
  assert.ok(!existsSync(file("first_sky.ply")));
  const first = JSON.parse(readFileSync(file("first.ply.json"), "utf8"));
  assert.equal(first.sky, undefined);
  assert.ok(first.leftOut.includes("the place's added files"));

  writeFileSync(file("public/dome.ply"), ply(grid(40)));
  writeFileSync(file("src/scene.json"), JSON.stringify({ ...scene, sky: "dome.ply" }));
  assert.match(pass("--time", "1.5", "--out", "second.ply"), /Left out: .*the place's added files/);
  const second = JSON.parse(readFileSync(file("second.ply.json"), "utf8"));
  assert.deepEqual(second.sky.source, plyFingerprint(file("public/dome.ply")));
  assert.equal((await readLayout(file("second_sky.ply"))).count, 40);
});

test("an idle or playing builtSnow cue lets night save", { timeout: 120000 }, async t => {
  const { file, pass } = await project(t, { effects: `{ kind: "night", at: 0, fall: 0.3 }, { kind: "builtSnow", at: 1, grow: 2 }` });
  const scene = JSON.parse(readFileSync(file("src/scene.json"), "utf8"));
  writeFileSync(file("src/scene.json"), JSON.stringify({ ...scene, added: ["snow.ply"] }));
  writeFileSync(file("public/snow.ply"), ply(grid(10)));
  assert.match(pass("--time", "0.5", "--out", "idle.ply"), /builtSnow .*not playing/);
  assert.match(pass("--time", "1.5", "--out", "up.ply"), /builtSnow .*left out/);
  const up = JSON.parse(readFileSync(file("up.ply.json"), "utf8"));
  assert.equal(up.effects[1].sentence, FX_SAVE.builtSnow.sentence);
  assert.ok(up.leftOut.includes("the built snow"));
  assert.ok(up.leftOut.includes("the place's added files"));
});

test("a sky file is saved too, and takes the night but not the dissolve", { timeout: 120000 }, async t => {
  const { file, pass, saved, refuse } = await project(t, { effects: `{ kind: "dissolve", at: 0, from: [0, 0, 1], speed: 8, reach: 9 }, { kind: "night", at: 1, fall: 0.3 }` });
  writeFileSync(file("public/scene_sky.ply"), ply(grid(40)));
  const scene = JSON.parse(readFileSync(file("src/scene.json"), "utf8"));
  writeFileSync(file("src/scene.json"), JSON.stringify({ ...scene, sky: "scene_sky.ply" }));
  assert.match(pass("--time", "1.5"), /Sky .*_sky\.ply/);
  const [main, record, sky] = saved();
  assert.deepEqual([record, sky], [main + ".json", main.replace(".ply", "_sky.ply")]);
  assert.equal((await readLayout(file("out/splats", sky))).count, 40);
  assert.deepEqual(JSON.parse(readFileSync(file("out/splats", record), "utf8")).sky.file, plyFingerprint(file("out/splats", sky)));
  // Only the dissolve, before the night falls: the sky is left as it is and the list says so.
  const early = pass("--time", "0.5", "--out", file("early.ply"), "--dry-run");
  assert.match(early, /Left out: .*sky file/);
  writeFileSync(file("public/scene_sky.ply"), "not a scan");
  refuse(/scene_sky\.ply: not a PLY/, "--time", "1.5", "--out", file("second.ply"));
  assert.ok(!existsSync(file("second.ply")) && !existsSync(file("second_sky.ply")));
});

test("an older film without a BACKGROUND line saves, and a save changes nothing a render reads", { timeout: 120000 }, async t => {
  const { dir, file, pass } = await project(t);
  const source = readFileSync(file("src/blocking.ts"), "utf8");
  writeFileSync(file("src/blocking.ts"), source.replace(/^export const BACKGROUND.*\n/m, "").replace("type Background, ", ""));
  const track = () => {
    const result = spawnSync(process.execPath, ["scripts/export-track.mts", "--out", "track.json"], { cwd: dir, encoding: "utf8", timeout: 60000 });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(file("track.json"));
  };
  const before = track();
  pass("--time", "3");
  assert.ok(track().equals(before));
});

test("clean.py keeps saved splats", { timeout: 60000 }, async t => {
  const { dir, pass, saved } = await project(t);
  pass("--look", "blue", "--held", "--time", "1.5");
  const python = spawnSync(process.platform === "win32" ? "python" : "python3", ["-I", join(import.meta.dirname, "../../tools/clean.py"), dir, "--frames", "--caches", "--drafts", "--apply"], { encoding: "utf8", timeout: 30000 });
  assert.equal(python.status, 0, python.stderr + python.stdout);
  assert.equal(saved().length, 2);
});

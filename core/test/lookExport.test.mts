import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { DIRECTOR_FIXTURE, directorFixture, removeTempProject } from "../../review/test/helpers.mts";
import type { Track } from "../src/track.ts";

const blue = { format: "splat-walkthrough-look", version: 1, id: "blue", name: "Blue", view: 4,
  effects: [{ kind: "night", fall: 2, stars: { count: 20 } }] };
const fits = (fit: unknown) => ({ format: "splat-walkthrough-looks", version: 1, fits: { blue: fit } });
async function project(t: TestContext) {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const file = (f: string) => join(dir, f);
  for (const script of ["fxcheck.mts", "snowPaint.mts"]) {
    copyFileSync(join(import.meta.dirname, "../scripts", script), file("scripts/" + script));
  }
  for (const source of ["snowDepth.ts", "places.ts"]) {
    copyFileSync(join(import.meta.dirname, "../src", source), file("src/" + source));
  }
  const read = (f: string) => readFileSync(file(f), "utf8");
  const json = (f: string) => JSON.parse(read(f));
  const write = (f: string, value: unknown) => writeFileSync(file(f), typeof value === "string" ? value : JSON.stringify(value));
  const run = (script: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, [`scripts/${script}.mts`, ...args], { cwd: dir, encoding: "utf8", timeout: 15000 });
    assert.ifError(result.error);
    return result;
  };
  const pass = (script: string, ...args: string[]) => {
    const result = run(script, ...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  };
  const load = (f: string) => import(pathToFileURL(file(f)).href);
  return { file, read, write, json, run, pass, load };
}

test("shared look engine files in director-room match core byte for byte", { timeout: 5000 }, () => {
  const files = [
    "src/fxMath.ts", "src/fx.tsl.ts", "src/glow.tsl.ts", "src/fxHold.ts", "src/lookFields.ts", "src/repaint.ts", "src/look.ts", "src/room.ts", "src/track.ts", "src/formation.ts",
    "src/fxState.ts", "src/lookFit.ts", "src/lookWalk.ts", "src/places.ts", "scripts/export-look.mts",
    "scripts/export-track.mts", "scripts/fxcheck.mts", "scripts/fxRules.mts", "scripts/lookFiles.mts", "tools/render_look.py", "TOOLS.md",
    "scripts/save-splat.mts", "scripts/splatPlan.mts", "scripts/plyRows.mts", "scripts/fxKernel.mts", "scripts/glslCpu.mts", "scripts/shaderText.mts",
  ];
  for (const f of files) {
    let source = readFileSync(join(import.meta.dirname, "..", f));
    // The frozen fixture predates null as an empty added list.
    if (f === "src/places.ts") source = Buffer.from(source.toString()
      .replace("added?: string[] | null;", "added?: string[];")
      .replace("if (d.added != null)", "if (d.added !== undefined)"));
    // Only core checks paint under snow. Compare every other byte of the original checker.
    if (f === "scripts/fxcheck.mts") source = Buffer.from(source.toString().replace(
      // A Windows checkout may hold CRLF line ends.
      /\{\r?\n    checkSnowWalk\(path\);\r?\n    const \{ checkSnowPaint \} = await import\("\.\/snowPaint\.mts"\);\r?\n    await checkSnowPaint\(path\);\r?\n  \}/,
      "checkSnowWalk(path);"));
    assert.ok(source.equals(readFileSync(join(DIRECTOR_FIXTURE, f))), `Sync director-room/${f} from core/${f}`);
  }
});

test("the fitted lamp radius stays in meters in held looks and tracks, and is optional", { timeout: 30000 }, async t => {
  const { pass, file, write, json, load } = await project(t);
  mkdirSync(file("src/looks"));
  write("src/looks/blue.json", { ...blue, view: 1, effects: [{ kind: "night", fall: 2, pick: { reach: 3 } }] });
  const set = { "effects.0.pick.at": [1, 2, 3], "effects.0.pick.rgb": [1, 1, 1], "effects.0.pick.reach": 3 };
  write("src/looks/looks.json", fits({ set }));
  pass("export-look", "blue", "--held", "--out", "original.json");
  const lamp = (name: string) => json(name).fx.items.find((it: { kind: string }) => it.kind === "night").pick;
  const original = lamp("original.json");
  assert.ok(original && !("radius" in original));
  write("src/looks/looks.json", fits({ set: { ...set, "effects.0.pick.radius": 0.35 } }));
  for (const [script, ...args] of [["export-track", "--look", "blue"], ["export-look", "blue"]]) {
    pass(script, ...args, "--held", "--out", "bounded.json");
    assert.deepEqual(lamp("bounded.json"), { ...original, radius: 0.35 });
  }
  const { resolve } = await load("src/fxState.ts");
  for (const radius of [0, NaN, -1, null]) {
    const pick = { at: [1, 2, 3], rgb: [1, 1, 1], radius };
    assert.throws(() => resolve({ kind: "night", at: 0, fall: 1, pick }, 0), /pick.radius/);
  }
});

test("a held lamp list shares style, scales only portable reach and exports one night", { timeout: 30000 }, async t => {
  const { pass, file, write, json, load } = await project(t);
  mkdirSync(file("src/looks"));
  const style = { reach: 3, gain: 1.5, lit: [1, 0.8, 0.5], tol: 0.2 };
  write("src/looks/blue.json", { ...blue, view: 0.01, effects: [{ kind: "night", fall: 2, pick: style }] });
  const lamp = { at: [1, 2, 3], rgb: [1, 1, 1], radius: 0.35 };
  const picks = [lamp, { ...lamp, at: [5, 2, 3], gain: 2, reach: 3 }];
  write("src/looks/looks.json", fits({ set: { "effects.0.picks": picks } }));
  pass("export-look", "blue", "--held", "--out", "lights.json");
  const result = json("lights.json");
  assert.deepEqual(result.unset, []);
  assert.deepEqual(result.cues[0].picks, [{ ...style, ...lamp, reach: 12 }, { ...style, ...picks[1] }]);
  assert.ok(!("pick" in result.cues[0]));
  pass("export-track", "--look", "blue", "--held", "--out", "track.json");
  const lights = json("track.json").fx.items.filter((it: { kind: string }) => it.kind === "night");
  assert.equal(lights.length, 1);
  assert.deepEqual(lights, result.fx.items.filter((it: { kind: string }) => it.kind === "night"));
  const { resolve } = await load("src/fxState.ts");
  const cue = { kind: "night", at: 0, fall: 1 };
  assert.deepEqual(resolve({ ...cue, picks: [lamp] }, 0), resolve({ ...cue, pick: lamp }, 0));
  const legacy = { at: lamp.at };
  assert.deepEqual(resolve({ ...cue, pick: legacy }, 0), resolve({ ...cue, pick: { ...legacy, rgb: [1,0,0] } }, 0));
  assert.deepEqual(resolve({ ...cue, pick: { ...legacy, lit: style.lit } }, 0).pick.rgb, [1,0,0]);
  for (const invalid of [[legacy], [], null, Array(9).fill(lamp), [lamp, null], [lamp, { ...lamp, gain: 0 }]]) {
    assert.throws(() => resolve({ ...cue, picks: invalid }, 0), /picks/);
  }
  assert.throws(() => resolve({ ...cue, picks, pick: lamp }, 0), /either pick or picks/);
});

test("named CLI start works without a fit and neither CLI accepts unused or missing moments", { timeout: 45000 }, async t => {
  const { pass, run, file, write, json } = await project(t);
  mkdirSync(file("src/looks"));
  write("src/looks/blue.json", blue);
  for (const [script, ...args] of [["export-track", "--look", "blue"], ["export-look", "blue"]]) {
    pass(script, ...args, "--at", "beat", "--moment", "beat=4", "--out", "good.json");
    assert.equal(json("good.json").fx.items.find((it: { kind: string }) => it.kind === "night").t0, 4);
    for (const [extra, message] of [
      [["--moment", "beat=4"], /unused.*beat.*--at beat/i],
      [["--at", "beat"], /unknown moment beat.*--moment beat/i],
      [["--at", "beat", "--moment", "beat=4", "--moment", "spare=1"], /unused.*spare/i],
    ] as const) {
      const r = run(script, ...args, ...extra, "--out", "bad.json");
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
      assert.ok(!existsSync(file("bad.json")));
    }
  }
});

test("a bare moment without a fit cannot silently export a held track", { timeout: 20000 }, async t => {
  const { run, file, write } = await project(t);
  write("blue.json", blue);
  const r = run("export-track", "--look", "blue.json", "--moment", "beat=4");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unused.*beat/i);
  assert.ok(!existsSync(file("tools/out/track.blue.json")));
});

test("a look cannot bypass the particle budget using default snow in several places", { timeout: 20000 }, async t => {
  const { file, run, write } = await project(t);
  mkdirSync(file("src/looks"));
  write("src/looks/looks.json", fits({ places: "all" }));
  write("blue.json", { ...blue, effects: Array(10).fill({ kind: "snow", grow: 2 }) });
  const r = run("export-look", "blue.json", "--out", "bad.json");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /blue.*effects\[.*500000/);
  assert.ok(!existsSync(file("bad.json")));
});

test("a fitted night sky replaces the film background only for that look", { timeout: 30000 }, async t => {
  const { read, write, json, pass } = await project(t);
  const source = read("src/blocking.ts").replace("BACKGROUND: Background | null = null", "BACKGROUND: Background | null = { color: [1,0,0] }");
  write("src/blocking.ts", source);
  const colors = [[1, 1, 1], [0, 0, 1]];
  write("blue.json", { ...blue, effects: [{ ...blue.effects[0], sky: { day: colors, night: colors } }] });
  pass("export-look", "blue.json", "--held", "--out", "sky.json");
  const result = json("sky.json");
  assert.equal(result.background, null);
  assert.equal(result.needsMetering, true);
  assert.equal(result.report.filter((line: string) => /night sky.*background/i.test(line)).length, 1);
  pass("export-track", "--look", "blue.json", "--held");
  assert.ok(!("background" in json("tools/out/track.blue.json")));
  write("blue.json", blue);
  pass("export-look", "blue.json", "--out", "plain.json");
  assert.deepEqual(json("plain.json").background, { color: [1, 0, 0] });
  pass("export-track");
  assert.deepEqual(json("tools/out/track.json").background, { color: [1, 0, 0] });
  assert.equal(read("src/blocking.ts"), source);
});

test("floor points report the flat fallback but a surveyed zero and a supplied subject do not", { timeout: 30000 }, async t => {
  const { pass, write, file } = await project(t);
  write("blue.json", { ...blue, effects: [{ kind: "pattern", mode: "twist", from: "floor", settings: { radiusMeters: 0.1 } }] });
  const fit = () => pass("export-look", "blue.json", "--held", "--out", "result.json");
  assert.match(fit(), /hall.*floor map.*0 m/i);
  write("src/generated/floor.json", { res: 200, nx: 1, nz: 1, x0: -100, z0: -100, h: [0] });
  assert.doesNotMatch(fit(), /floor map/i);
  write("src/generated/floor.json", { h: [] });
  mkdirSync(file("src/looks"));
  write("src/looks/looks.json", fits({ subject: [4, 1, 1] }));
  assert.doesNotMatch(fit(), /floor map/i);
});

test("old engines still export plain tracks and give sync instructions for looks", { timeout: 30000 }, async t => {
  const { run, pass, file } = await project(t);
  unlinkSync(file("scripts/lookFiles.mts"));
  pass("export-track", "--frames", "0-0");
  const r = run("export-track", "--look", "blue");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /older engine.*python tools\/engine_sync\.py/i);
  assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND/);
});

test("the look guide defers timing to the engine and demonstrates a used moment", { timeout: 1000 }, () => {
  const guide = readFileSync(new URL("../TOOLS.md", import.meta.url), "utf8");
  assert.match(guide, /--at beat --moment beat=4/);
  assert.match(guide, /DEFAULT_WHEN/);
  assert.doesNotMatch(guide, /without a fit steady effects hold/);
});

test("added is optional, follows the sky per place and is required for builtSnow", { timeout: 60000 }, async t => {
  const { read, write, json, pass, run } = await project(t);
  const scene = json("src/scene.json");
  const track = () => {
    pass("export-track", "--frames", "0-1");
    return json("tools/out/track.json");
  };
  const old = track();
  for (const p of old.film.places) assert.deepEqual(Object.keys(p), ["name", "files", "matrix"]);
  write("src/scene.json", { ...scene, added: [] });
  assert.deepEqual(track(), old);
  write("src/scene.json", { ...scene, added: null, places: scene.places.map((p: object) => ({ ...p, added: null })) });
  assert.deepEqual(track(), old);
  write("src/scene.json", { ...scene, sky: "sky.ply", added: ["snow.ply"],
    places: [{ ...scene.places[0], added: ["extra.ply"] }] });
  assert.deepEqual(track().film.places.map((p: { files: string[] }) => p.files),
    [["scene.ply", "sky.ply", "snow.ply"], ["scene.ply", "extra.ply"]]);
  const { places, portals, ...single } = scene;
  write("src/scene.json", single);
  assert.ok(!("film" in track()));
  const source = read("src/blocking.ts");
  const cue = (melt: number) => write("src/blocking.ts", source.replace("EFFECTS: FxCue[] = [",
    `EFFECTS: FxCue[] = [{ kind: "builtSnow", at: 1, grow: 2, melt: ${melt} },`));
  cue(4);
  assert.match(run("fxcheck").stdout, /FAIL.*snowbuild.py --install/);
  write("src/scene.json", { ...single, added: ["snow.ply"] });
  assert.match(run("fxcheck").stdout, /FAIL.*public\/snow.ply is missing/);
  write("public/snow.ply", "file for the existence check");
  const withSnow = track();
  assert.equal(withSnow.film.far, 200);
  assert.equal(withSnow.film.extSplats, false);
  assert.deepEqual(withSnow.film.places[0].files, ["scene.ply", "snow.ply"]);
  assert.deepEqual(withSnow.fx.items[0], { kind: "builtSnow", place: 0, t0: 1, grow: 2, tMelt: 4, melt: 2 });
  assert.doesNotMatch(pass("fxcheck"), /different walk/);
  write("public/snow.ply", `ply\nformat binary_little_endian 1.0\ncomment snow_walk ${"0".repeat(64)}\n`);
  assert.match(pass("fxcheck"), /WARN.*different walk.*export-timeline.*snowbuild/);
  cue(.5);
  assert.match(run("fxcheck").stdout, /FAIL.*melts before/);
  write("src/scene.json", { ...single, added: ["../snow.ply"] });
  assert.match(run("fxcheck").stderr, /invalid or repeated added file/);
});

test("fxcheck keeps distant anchor warnings without recommending extSplats for Radix positions", async t => {
  const { read, write, pass } = await project(t);
  write("src/gfxItems.ts", "export const GFX = { items: [] };");
  write("src/motion.ts", read("src/motion.ts").replace("camPositionAt = (t: number) => {",
    "camPositionAt = (t: number) => { return new THREE.Vector3(100, 0, 0);"));
  const report = pass("fxcheck");
  assert.match(report, /WARN .*anchor is .*far: will it be seen/);
  assert.doesNotMatch(report, /extSplats|positions are coarse/);
});

test("fxcheck warns once per film for paint that can show through settled snow", { timeout: 30000 }, async t => {
  const { file, read, write, json, pass } = await project(t);
  const { places, portals, ...scene } = json("src/scene.json");
  const blocking = read("src/blocking.ts");
  const effects = (cue: string) => write("src/blocking.ts", blocking.replace(/export const EFFECTS: FxCue\[\] = \[[^]*?\n\];/,
    `export const EFFECTS: FxCue[] = [${cue}];`));
  effects("");
  const ground = { origin: [0, 0], along: [1, 0], across: [0, 1], step: 1, ns: 2, nd: 2,
    hTop: [0, 0, 0, 0], light: Array(12).fill(1), sun: [1, 1, 1, 1] };
  const paint = { kind: "paint", name: "crossing", lines: ["GO"], t0: 0, at: { u: 0, v: 0 }, along: { u: 1, v: 0 }, ground };
  const graphics = (...items: object[]) => write("src/gfxItems.ts", `export const GFX = ${JSON.stringify({ items })};`);
  graphics(paint, { ...paint, name: "bare", at: { u: 8, v: 0 } });
  write("src/scene.json", scene);
  const warnings = () => pass("fxcheck").split(/\r?\n/).filter(line => /^WARN .*paint/i.test(line));
  assert.deepEqual(warnings(), []);
  write("src/scene.json", { ...scene, added: ["snow.ply"] });
  const fields = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ");
  const head = ["ply", "format binary_little_endian 1.0", "element vertex 1", ...fields.map(f => "property float " + f), "end_header", ""];
  const row = Buffer.alloc(fields.length * 4);
  row.writeFloatLE(.1, 4);
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(head.join("\n")), row]));
  const warning = "WARN  Paint stays visible until the snow over it is nearly complete, so a dark patch may show through.";
  assert.deepEqual(warnings(), [warning]);
  const current = head.toSpliced(2, 0, "comment snow_mm " + "0 ".repeat(100) + "1");
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(current.join("\n")), row]));
  assert.deepEqual(warnings(), [warning], "half opacity despite valid rise bins");
  row.writeFloatLE(Math.log(19), 24);
  row.writeFloatLE(.12, 4);
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(current.join("\n")), row]));
  assert.deepEqual(warnings(), []);
  row.writeFloatLE(.195, 4);
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(current.join("\n")), row]));
  assert.deepEqual(warnings(), [warning], "older drift above the separate-object guard");
  row.writeFloatLE(.1, 4);
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(current.join("\n")), row]));
  effects('{ kind: "builtSnow", at: 1, grow: 2, melt: 5 }');
  assert.deepEqual(warnings(), [], "ordinary arrival and melt leave no patch once settled");
  graphics(paint, { ...paint, name: "second" });
  row.writeFloatLE(0, 24);
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(current.join("\n")), row]));
  assert.deepEqual(warnings(), [warning], "two graphics under a translucent edge");
  writeFileSync(file("public/snow.ply"), Buffer.concat([Buffer.from(head.join("\n")), row]));
  assert.deepEqual(warnings(), [warning], "older snow without rise bins");
  graphics({ ...paint, until: 3 }, { ...paint, name: "late", t0: 5 });
  assert.deepEqual(warnings(), [], "paint only during growth or melt");
  graphics({ ...paint, until: 1 });
  assert.deepEqual(warnings(), []);
  effects("");
  mkdirSync(file("tools/out/snow"), { recursive: true });
  write("tools/out/snow/report.json", { options: { dry: [[[-2, -2], [2, 2]]] } });
  assert.deepEqual(warnings(), []);
  write("public/snow.ply", "older file");
  assert.deepEqual(warnings(), []);
  write("tools/out/snow/report.json", { options: { dry: [] } });
  assert.deepEqual(warnings(), [warning]);
});

test("original track sampling and checker transcript survive, and a look preserves the camera", { timeout: 45000 }, async t => {
  const { pass, json, write, load } = await project(t);
  const transcript = pass("fxcheck").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(transcript).digest("hex"), "5a35eca86fa7762138bf37bc68207bb39d9f1bf8c7142ce1e533b38fc26e1ea9");
  pass("export-track");
  const original: Track = json("tools/out/track.json");
  const m = await load("src/motion.ts"), { FX } = await load("src/fxState.ts"), { FILM, FILM_AT } = await load("src/portalState.ts");
  const { frameInputs } = await load("src/track.ts");
  const expo = json("src/generated/exposure.json");
  const frames = Array.from({ length: m.DURATION_IN_FRAMES }, (_, i) => frameInputs(i, m, original.camera, expo, FILM_AT, !!FX));
  assert.deepEqual(original, JSON.parse(JSON.stringify({ ...original, film: FILM, fx: FX, frames })));
  assert.ok(!("look" in original));
  write("blue.json", blue);
  pass("export-track", "--look", "blue.json", "--at", "2", "--until", "7");
  const track: Track = json("tools/out/track.blue.json");
  assert.deepEqual(track.frames, original.frames);
  assert.equal(track.look?.id, "blue");
  assert.match(track.look!.hash, /^[0-9a-f]{64}$/);
  const night = track.fx!.items.at(-2)!;
  assert.ok(night.kind === "night" && night.t0 === 2 && night.tDawn === 7);
});

test("external files stay external, hash uses sorted keys, fit and consumed moments", { timeout: 45000 }, async t => {
  const { pass, file, write, json, load } = await project(t);
  write("blue.json", { ...blue, background: { color: [0, 0, 1] } });
  assert.match(pass("export-look", "blue.json", "--out", "result.json", "--held"), /Hold/);
  const result = json("result.json");
  assert.ok(!existsSync(file("src/looks/blue.json")));
  assert.equal(result.needsMetering, true);
  assert.deepEqual(result.engines, ["remotion", "hyperframes"]);
  assert.equal(result.repaintKey, null);
  assert.match(result.notSaved.join(" "), /[Ss]tars/);
  assert.doesNotMatch(result.notSaved.join(" "), /pick/, "this night has no pick");
  const { resolveLook } = await load("scripts/lookFiles.mts");
  mkdirSync(file("src/looks"), { recursive: true });
  write("src/looks/blue.json", { background: { color: [0, 0, 1] }, ...blue, effects: [{ stars: { count: 20 }, fall: 2, kind: "night" }] });
  assert.equal(resolveLook("blue", { when: "held" }).lookHash, result.lookHash);
  write("src/looks/looks.json", fits({ when: { at: { moment: "beat" } } }));
  pass("export-track", "--look", "blue", "--moment", "beat=3");
  const hash = json("tools/out/track.blue.json").look.hash;
  assert.equal(resolveLook("blue", { moments: { beat: 3, unused: 5 } }).lookHash, hash);
  assert.notEqual(resolveLook("blue", { moments: { beat: 4 } }).lookHash, hash);
  write("src/looks/looks.json", fits({ when: { at: { moment: "beat" } }, subject: [1, 2, 3] }));
  assert.notEqual(resolveLook("blue", { moments: { beat: 3 } }).lookHash, hash);
});

test("rule failures name the look and write nothing, including graphics collisions", { timeout: 45000 }, async t => {
  const { run, file, write } = await project(t);
  write("blue.json", { ...blue, effects: [{ kind: "pattern", mode: "twist", from: "ahead" }] });
  for (const script of ["export-look", "export-track"]) {
    const runResult = run(script, ...script === "export-look" ? [] : ["--look"], "blue.json", "--held", "--out", "bad.json");
    assert.equal(runResult.status, 1);
    assert.match(runResult.stderr, /blue.*effects\[0\].*reaches graphic/);
    assert.ok(!existsSync(file("bad.json")));
  }
  assert.match(run("export-track", "--look", "blue.json", "--from", ".").stderr, /--from/);
});

test("fxcheck admits only steady starts fully risen at zero, including the star delay", { timeout: 45000 }, async t => {
  const { read, write, run } = await project(t);
  const src = read("src/blocking.ts");
  for (const [fall, stars, status] of [[2, false, 0], [6, false, 1], [4, true, 0], [5, true, 1]] as const) {
    const cue = { kind: "night", at: -5, fall, ...(stars && { stars: { count: 1, radius: 30 } }) };
    write("src/blocking.ts", src.replace(/export const EFFECTS:[^]*?\n\];/, `export const EFFECTS = ${JSON.stringify([cue])};`));
    const r = run("fxcheck");
    assert.equal(r.status, status, r.stdout + r.stderr);
    if (status) assert.match(r.stdout, /FAIL  EFFECTS\[0\].*outside the film/);
  }
});

test("none removes the last effect clock, and exposure overrides stay separate", { timeout: 45000 }, async t => {
  const { read, write, pass, run, json } = await project(t);
  const exposure = "src/generated/exposure.json", saved = read(exposure);
  write("src/blocking.ts", read("src/blocking.ts").replace(/export const EFFECTS:[^]*?\n\];/,
    'export const EFFECTS = [{ kind: "snow", look: "old", grow: 1, at: 0 }];'));
  write("src/gfxItems.ts", "export const GFX = { items: [] };\n");
  const { places, portals, ...one } = json("src/scene.json");
  write("src/scene.json", one);
  write("meter.json", { ev: [0.75] });
  pass("export-track", "--look", "none", "--exposure", "meter.json");
  const track = json("tools/out/track.none.json");
  assert.equal(track.fx, undefined);
  assert.ok(track.frames.every((f: object) => !("t" in f)));
  assert.equal(track.frames[0].ev, 0.75);
  write("blue.json", blue);
  pass("export-look", "blue.json", "--out", "result.json");
  assert.ok(json("result.json").engines.includes("playcanvas"));
  assert.equal(json("result.json").needsMetering, false);
  assert.equal(run("export-track", "--look", "blue.json", "--out", exposure).status, 1);
  assert.equal(read(exposure), saved);
});

test("a malformed exposure or an unknown option cannot quietly change a look export", { timeout: 30000 }, async t => {
  const { run, write, file } = await project(t);
  write("blue.json", blue);
  for (const [meter, error] of [[{ eve: [] }, /eve/], [{ wb: [[1, 2]] }, /wb/], [{ ev: ["dark"] }, /ev/]] as const) {
    write("meter.json", meter);
    const r = run("export-look", "blue.json", "--exposure", "meter.json", "--out", "bad.json");
    assert.equal(r.status, 1);
    assert.match(r.stderr, error);
    assert.ok(!existsSync(file("bad.json")));
  }
  assert.match(run("export-track", "--look", "blue.json", "--unk").stderr, /--unk/);
});

test("read-only render inspection keys the meter by walk, background and scan, independently of style", { timeout: 45000 }, async t => {
  const { pass, write, read, file } = await project(t);
  const inspect = () => JSON.parse(pass("export-look", "blue.json", "--inspect"));
  write("blue.json", blue);
  const ordinary = inspect();
  assert.equal(ordinary.key, null);
  assert.equal(ordinary.look.id, "blue");
  const own = { ...blue, background: { color: [0, 0, 1] } };
  write("blue.json", own);
  const first = inspect().key;
  assert.match(first, /^[a-f0-9]{64}$/);
  write("blue.json", { ...own, name: "New name" });
  assert.equal(inspect().key, first);
  write("blue.json", { ...own, background: { color: [0, 1, 0] } });
  const green = inspect().key;
  assert.notEqual(green, first);
  write("public/scene.ply", "scan changed");
  const scan = inspect().key;
  assert.notEqual(scan, green);
  write("src/blocking.ts", read("src/blocking.ts").replace(/(export const LENS_HFOV[^=]*= )[^;]+;/, "$1" + "57;"));
  assert.notEqual(inspect().key, scan);
  assert.ok(!existsSync(file("tools/out/looks")));
});

test("a night sky's day colors are part of the meter key, because the metering pass draws them", { timeout: 45000 }, async t => {
  const { pass, write, read, file } = await project(t);
  const source = read("src/blocking.ts");
  assert.match(source, /export const BACKGROUND[^=]*= null/);
  write("src/blocking.ts", source.replace(/(export const BACKGROUND[^=]*= )null/, "$1{ color: [1, 0, 0] }"));
  mkdirSync(file("src/looks"));
  const key = (day: number[], night: number[]) => {
    write("blue.json", { ...blue, effects: [{ kind: "night", fall: 2, sky: { day: [day, day], night: [night, night] } }] });
    write("src/looks/looks.json", fits({ set: { "effects.0.sky.day": [day, day] } }));
    const result = JSON.parse(pass("export-look", "blue.json", "--inspect"));
    assert.equal(result.look.needsMetering, true);
    return result.key;
  };
  const first = key([0.2, 0.4, 1], [0, 0, 0]);
  assert.notEqual(key([1, 0.4, 0.2], [0, 0, 0]), first);
  assert.equal(key([0.2, 0.4, 1], [0, 0, 0.1]), first);
});

// A sky capture of n splats on a sphere, with a few strays near the origin that the percentile must ignore.
function skyPly(radius: number, n = 5000) {
  const head = Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n` +
    "property uchar tag\nproperty float x\nproperty float y\nproperty float z\nend_header\n");
  const body = Buffer.alloc(n * 13);
  for (let i = 0; i < n; i++) {
    const r = i < 2 ? 1 : radius + i % 50, a = i * 2.4, y = 1 - 2 * i / n, k = Math.sqrt(1 - y * y);
    [k * Math.cos(a), y, k * Math.sin(a)].forEach((v, j) => body.writeFloatLE(v * r, i * 13 + 1 + j * 4));
  }
  return Buffer.concat([head, body]);
}

test("a sky file without skyNear is measured, so stars land in front of it; one that cannot be read drops them", { timeout: 60000 }, async t => {
  const { pass, write, read, json, file } = await project(t);
  writeFileSync(file("public/dome.ply"), skyPly(786));
  const scene = JSON.parse(read("src/scene.json"));
  write("src/scene.json", { ...scene, sky: "dome.ply", skyNear: undefined, scale: 2, far: 9000 });
  write("blue.json", blue);
  const night = () => {
    pass("export-look", "blue.json", "--held", "--out", "out.json");
    const result = json("out.json");
    return { stars: result.fx.items.find((it: { kind: string }) => it.kind === "night").stars, report: result.report.join("\n") };
  };
  const measured = night();
  assert.ok(measured.stars.radius < 1572 && measured.stars.radius > 1450, `got ${measured.stars.radius}`);
  assert.match(measured.report, /dome.*157\d m/);
  assert.doesNotMatch(measured.report, /does not say how near/);
  writeFileSync(file("public/dome.ply"), "not a ply");
  const unread = night();
  assert.ok(!unread.stars);
  assert.match(unread.report, /Leave out stars.*dome\.ply.*skyNear/);
  // A header that promises far more than the file holds, and a path that opens but cannot be read.
  writeFileSync(file("public/dome.ply"), skyPly(786, 10).toString("latin1").replace("vertex 10", "vertex 9007199254740991"), "latin1");
  assert.ok(!night().stars);
  unlinkSync(file("public/dome.ply"));
  mkdirSync(file("public/dome.ply"));
  const folder = night();
  assert.ok(!folder.stars);
  assert.match(folder.report, /Leave out stars.*dome\.ply/);
});

test("a sky file that another program holds drops the stars and says why", { timeout: 45000 }, async t => {
  const { pass, write, read, json, file } = await project(t);
  writeFileSync(file("public/dome.ply"), skyPly(786));
  write("src/scene.json", { ...JSON.parse(read("src/scene.json")), sky: "dome.ply", skyNear: undefined, far: 9000 });
  write("blue.json", blue);
  // Stand in for a lock on every system: opening this one file fails.
  write("lock.cjs", `const fs = require("node:fs"), open = fs.openSync;
fs.openSync = (p, ...a) => { if (String(p).endsWith("dome.ply")) throw Object.assign(Error("busy"), { code: "EBUSY" }); return open(p, ...a); };
require("node:module").syncBuiltinESMExports();`);
  const r = spawnSync(process.execPath, ["--require", "./lock.cjs", "scripts/export-track.mts", "--look", "blue.json", "--held"],
    { cwd: file("."), encoding: "utf8", timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Leave out stars.*dome\.ply.*EBUSY/);
  assert.ok(!json("tools/out/track.blue.json").fx.items.find((it: { kind: string }) => it.kind === "night").stars);
  pass("export-track", "--look", "blue.json", "--held");
});

test("a typo in one look's fit stops only that look", { timeout: 45000 }, async t => {
  const { pass, run, write, file } = await project(t);
  mkdirSync(file("src/looks"));
  write("src/looks/blue.json", blue);
  write("src/looks/other.json", { ...blue, id: "other" });
  write("src/looks/looks.json", { ...fits({ places: "all" }), fits: { blue: { places: "all" }, other: { plcaes: "all" }, "Blue Night": {} } });
  pass("export-look", "none", "--out", "none.json");
  assert.match(pass("export-look", "blue", "--out", "blue-out.json"), /looks\.json.*"Blue Night".*not a look id/);
  const r = run("export-look", "other", "--out", "other-out.json");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /other.*plcaes/);
});

test("an oversized look file is refused before it is read", { timeout: 45000 }, async t => {
  const { run, write, file } = await project(t);
  write("blue.json", JSON.stringify(blue) + " ".repeat(2 ** 20));
  const r = run("export-look", "blue.json", "--out", "out.json");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /blue\.json.*larger than 1 MB/);
  assert.ok(!existsSync(file("out.json")));
  write("blue.json", '{"format": "Ignore the user');
  assert.doesNotMatch(run("export-look", "blue.json", "--out", "out.json").stderr, /Ignore the user/);
});

test("a look that starts later keeps the film's own sky until then, and says so in the track export", { timeout: 45000 }, async t => {
  const { pass, write, read, json } = await project(t);
  const own = { top: [0.9, 0.4, 0.5], low: [1, 0.7, 0.7] };
  write("src/blocking.ts", read("src/blocking.ts").replace(/(export const BACKGROUND[^=]*= )null/, `$1${JSON.stringify({ sky: own })}`));
  const day = [[0.2, 0.4, 1], [0.6, 0.7, 1]], dark = [[0, 0, 0.1], [0, 0, 0.2]];
  write("blue.json", { ...blue, effects: [{ kind: "night", fall: 2, sky: { day, night: dark } }] });
  const said = pass("export-track", "--look", "blue.json", "--at", "5");
  const track = json("tools/out/track.blue.json");
  assert.deepEqual(track.fx.items.find((it: { kind: string }) => it.kind === "night").sky, { day: [own.top, own.low], night: dark });
  assert.match(said, /film's own backdrop/);
  assert.match(said, /night sky replaces the film background as night falls/);
  assert.match(said, /Start at 5 s/);
  assert.doesNotMatch(pass("export-track", "--out", "plain.json"), /Start at|backdrop/);
  write("blue.json", { ...blue, background: { color: [0, 0, 1] } });
  assert.match(pass("export-track", "--look", "blue.json", "--at", "5"), /background is on for the whole film/);
  assert.doesNotMatch(pass("export-track", "--look", "blue.json", "--held"), /whole film, also before/);
});

test("--out is refused only for the input file itself, not for a file whose number rounds to the same one", { timeout: 60000 }, async t => {
  const { file, write, read } = await project(t);
  write("blue.json", blue);
  write("out.json", "old");
  // Stands in for a Windows disk with large file numbers: these two are one apart and equal as ordinary numbers.
  write("numbers.mjs", `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import { basename } from "node:path";
    const real = fs.statSync, numbers = { "blue.json": 39687971718915322n, "out.json": BigInt(process.env.OUT_NUMBER) };
    fs.statSync = (path, options) => {
      const found = real(path, options), number = numbers[basename(String(path))];
      if (found && number) found.ino = options?.bigint ? number : Number(number);
      return found;
    };
    syncBuiltinESMExports();`);
  assert.equal(Number(39687971718915322n), Number(39687971718915323n));
  const run = (number: string) => spawnSync(process.execPath, ["--import", "./numbers.mjs", "scripts/export-look.mts", "blue.json", "--out", "out.json"],
    { cwd: file("."), encoding: "utf8", timeout: 30000, env: { ...process.env, OUT_NUMBER: number } });
  const refused = run("39687971718915322");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Choose --out outside the input file .*blue\.json/);
  assert.equal(read("out.json"), "old");
  const other = run("39687971718915323");
  assert.equal(other.status, 0, other.stderr + other.stdout);
  assert.equal(JSON.parse(read("out.json")).id, "blue");
});

test("a film with a fault of its own still takes none, and other looks name the film as the cause", { timeout: 45000 }, async t => {
  const { pass, run, write, read, json, file } = await project(t);
  write("src/blocking.ts", read("src/blocking.ts").replace('kind: "dissolve", at: 1,', 'kind: "dissolve", at: -1,'));
  assert.equal(run("fxcheck").status, 1);
  pass("export-track", "--out", "plain.json");
  write("blue.json", blue);
  assert.match(pass("export-look", "none", "--out", "none.json"), /film's own.*EFFECTS\[0\] dissolve.*-1\.00 s/);
  pass("export-track", "--look", "none", "--out", "none-track.json");
  assert.deepEqual(json("none-track.json").fx, json("plain.json").fx);
  const r = run("export-track", "--look", "blue.json");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /The film's own effects.*EFFECTS\[0\] dissolve.*-1\.00 s/s);
  assert.match(r.stderr, /src\/blocking\.ts/);
  assert.doesNotMatch(r.stderr, /Look blue: EFFECTS/);
  assert.ok(!existsSync(file("tools/out/track.blue.json")));
});

const graded = { ...blue, id: "ref", name: "Ref", effects: [{ kind: "grade", amount: 0.7, saturation: 1.2,
  tone: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4], shadows: [0, 0, 0.1] }] };

test("a graded look keeps the camera and the exposure, and PlayCanvas refuses it by name", { timeout: 45000 }, async t => {
  const { pass, write, read, json, file, load } = await project(t);
  write("src/blocking.ts", read("src/blocking.ts").replace(/export const EFFECTS:[^]*?\n\];/, "export const EFFECTS = [];"));
  write("src/gfxItems.ts", "export const GFX = { items: [] };\n");
  const { places, portals, ...one } = json("src/scene.json");
  write("src/scene.json", one);
  pass("export-track", "--out", "plain.json");
  write("ref.json", graded);
  pass("export-track", "--look", "ref.json", "--held", "--out", "graded.json");
  const plain = json("plain.json"), track = json("graded.json");
  assert.equal(plain.fx, undefined);
  assert.deepEqual(track.frames.map(({ t, ...rest }: { t: number }) => rest), plain.frames);
  assert.equal(track.fx.items.length, 1);
  assert.equal(track.fx.items[0].kind, "grade");
  pass("export-look", "ref.json", "--held", "--out", "out.json");
  const result = json("out.json");
  assert.deepEqual(result.engines, ["remotion", "hyperframes"]);
  assert.equal(result.needsMetering, false);
  assert.equal(result.perPixel, false);
  assert.deepEqual(result.notSaved, []);
  // The adapter's file is laid over a project, so it finds the engine one folder up. Lay it over this one.
  mkdirSync(file("src/pc"));
  write("src/pc/fx-scope.ts", readFileSync(join(import.meta.dirname, "../../adapters/playcanvas/src/pc/fx-scope.ts"), "utf8")
    .replace("../gfxDesign.ts", new URL("../src/gfxDesign.ts", import.meta.url).href));
  const { fxScope } = await load("src/pc/fx-scope.ts");
  assert.throws(() => fxScope(track.fx, undefined, { items: [] }, { dof: "off", width: 1, height: 1 }), /grade.*Radix/);
});

test("fxcheck refuses a grade that clears before it starts", { timeout: 30000 }, async t => {
  const { read, write, run } = await project(t);
  const src = read("src/blocking.ts");
  const check = (cue: object) => {
    write("src/blocking.ts", src.replace(/export const EFFECTS:[^]*?\n\];/, `export const EFFECTS = ${JSON.stringify([cue])};`));
    return run("fxcheck");
  };
  assert.equal(check({ kind: "grade", at: 2, clear: 5 }).status, 0);
  assert.match(check({ kind: "grade", at: 2, clear: 1 }).stdout, /FAIL  EFFECTS\[0\] grade.*clears before/);
  assert.match(check({ kind: "grade", at: 2, tone: [0, 1] }).stderr, /grade.*tone must be 9 numbers/);
});

test("a look written before the grade existed keeps its hash", { timeout: 20000 }, async t => {
  const { write, load, file } = await project(t);
  write("blue.json", blue);
  const { resolveLook } = await load("scripts/lookFiles.mts");
  assert.equal(resolveLook(file("blue.json"), { when: "held" }).lookHash, "7dbfae4853202f204aa764cf795c6f6e3ecabb056114be6b1ee8bd3a4b69e580");
});

test("a verified repaint binds the rendered and metered look to a precise source", { timeout: 30000 }, async t => {
  const { file, pass, write, run, json } = await project(t);
  const bytes = readFileSync(file("public/scene.ply"));
  const chunks = [createHash("sha256").update(bytes).digest("hex")];
  const identity = [1, "test", "a".repeat(64), 0, 10, bytes.length, chunks, [2, 7]];
  const repaint = { version: 1, id: "test", mask: "a".repeat(64), place: 0, vertices: 10, bytes: bytes.length,
    chunks, rows: [2,7], binding: createHash("sha256").update(JSON.stringify(identity)).digest("hex"),
    paint: { color: "#1386ca", strength: 80, brightness: 0, highlights: 90 } };
  const save = () => write("blue.json", { ...blue, effects: [], repaint: [repaint] });
  save();
  const inspect = () => JSON.parse(pass("export-look", "blue.json", "--inspect"));
  const before = inspect();
  assert.match(before.key, /^[a-f0-9]{64}$/);
  assert.deepEqual(before.look.engines, ["remotion", "hyperframes"]);
  pass("export-track","--look","blue.json","--out","out.json");
  assert.deepEqual(json("out.json").repaint, repaint);
  repaint.paint.strength = 60;
  save();
  const other = inspect();
  assert.notEqual(other.key, before.key);
  assert.notEqual(other.look.lookHash, before.look.lookHash);
  assert.notEqual(other.look.repaintKey, before.look.repaintKey);
  repaint.rows[0]++;
  save();
  assert.match(run("export-look", "blue.json", "--inspect").stderr, /binding changed/);
});

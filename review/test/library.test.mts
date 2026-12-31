import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import type { FilmDoc, TimelineRow } from "../src/film-types.ts";
import { cueFromExample, libraryForFilm, readCatalog, readCatalogCopy, type Library } from "../src/library.mts";
import { cueFromExample as cueFromExamplePure } from "../src/cueFromExample.ts";
import { readSchema } from "../src/librarySchema.mts";
import { filterEntry } from "../src/page/libraryFilter.ts";
import { SENTINEL } from "../../core/src/gfxAdd.ts";
import { NOT_FROM_NOTE, RECIPES } from "../../core/src/kinds/recipes.ts";
import { flagRefusal, parseArgs } from "../../core/src/gfxAdd.ts";
import { designsOf } from "../../core/src/gfxDesign.ts";
import { festoonCheck } from "../../core/src/kinds/festoonPlan.ts";
import { lanternCheck } from "../../core/src/kinds/lanternPlan.ts";
import { MASK_FAMILY, MASK_LABEL, PATTERN_FAMILY, PATTERN_LABEL } from "../../core/src/morphlab/modes.ts";
import { PATTERN_DEFAULTS, PATTERN_SHOWCASE } from "../../core/src/morphlab/defaults.ts";
import { SLOW, removeTempProject, serve, stubPageBuild } from "./helpers.mts";

const review = resolve(import.meta.dirname, "..");
const core = resolve(review, "../core/src");

test("every Graphics catalog entry has a recipe or a not-from-note line, and no recipe lacks a catalog entry", { timeout: 10_000 }, () => {
  const graphics = readCatalogCopy().entries.filter(entry => entry.group === "Graphics");
  assert.deepEqual([...Object.keys(RECIPES), ...Object.keys(NOT_FROM_NOTE)].sort(), graphics.map(entry => entry.id).sort());
});

test("the graphics guide and its showpieces and set dressing pages keep to their lengths and have a kinds-table row for every Graphics catalog entry", { timeout: 10_000 }, () => {
  const page = (name: string, limit: number) => {
    const text = readFileSync(resolve(review, "..", name), "utf8").replace(/\r\n/g, "\n"); // a Windows checkout has CRLF; count the text as committed
    assert.ok(text.length < limit, `${name} is ${text.length} characters`);
    return text;
  };
  const guide = page("guide-graphics.md", 7500), showpieces = page("guide-graphics-showpieces.md", 4000);
  assert.ok(guide.includes("(guide-graphics-showpieces.md)"), "the guide points to the page");
  const dressing = page("guide-graphics-dressing.md", 4000);
  assert.ok(guide.includes("(guide-graphics-dressing.md)"), "the guide points to the page");
  const kindsIn = (text: string) => [...text.matchAll(/^\| `([a-z]+)` \|/gm)].map(match => match[1]);
  // the page says which showpieces the helper adds: exactly those with a recipe
  for (const [, kind, status] of showpieces.matchAll(/^\| `([a-z]+)` \|.*\| (yes|not yet) \|$/gm)) assert.equal(status === "yes", Object.hasOwn(RECIPES, kind), kind);
  assert.deepEqual(kindsIn(showpieces), ["gather", "projection", "flock", "swarm"]);
  assert.deepEqual(kindsIn(dressing), readCatalogCopy().entries.filter(entry => entry.family === "Set dressing").map(entry => entry.id));
  const all = [...kindsIn(guide), ...kindsIn(showpieces), ...kindsIn(dressing)], rows = new Set(all);
  assert.equal(rows.size, all.length, "one row a kind");
  // the page's commands are ones the helper takes, and it names every design
  const commands = [...dressing.matchAll(/^node scripts\/gfx-add\.mts (.+)$/gm)].map(match => parseArgs(match[1].split(" ")));
  assert.deepEqual(commands.map(c => c.pieces[0].kind), kindsIn(dressing));
  for (const c of commands) assert.equal(flagRefusal(c.pieces[0]), undefined);
  for (const kind of kindsIn(dressing)) for (const { id } of designsOf(kind)) assert.ok(dressing.includes("`" + id + "`"), id);
  const missing = readCatalogCopy().entries.filter(entry => entry.group === "Graphics" && !rows.has(entry.id)).map(entry => entry.id);
  assert.deepEqual(missing, [], `kinds table lacks rows for: ${missing.join(", ")}`);
});

test("a recipe's fields match its catalog settings keys", { timeout: 10_000 }, () => {
  const graphics = readCatalogCopy().entries.filter(entry => entry.group === "Graphics");
  for (const recipe of Object.values(RECIPES)) {
    const entry = graphics.find(entry => entry.id === recipe.kind);
    assert.ok(entry, recipe.kind);
    assert.deepEqual(Object.keys(recipe.fields).sort(), Object.keys(entry.settings).sort(), recipe.kind);
  }
});

test("Graphics families list and filter registered designs without requiring a thumbnail", { timeout: 10_000 }, () => {
  const entries = libraryForFilm({ timeline: { fps: 30, durationS: 0, frames: 0, rows: [] },
    move: "walk", track: {} as FilmDoc["track"], background: null }, join(review, "test/fixtures/spark-minimal")).entries;
  for (const id of ["paint", "arrow", "route", "sign", "label", "ticker", "title", "dimension"]) {
    const entry = entries.find(e => e.group === "Graphics" && e.id === id)!;
    const path = ["paint", "arrow", "route"].includes(id);
    assert.equal(entry.family, path ? "Arrows and paths" : "Signage", id);
    assert.ok(entry.designs && entry.designs.length >= (path ? 3 : 1), id);
    for (const design of entry.designs) {
      assert.ok(design.id && design.name);
      assert.equal(filterEntry(entry, entry.family), entry);
      assert.ok(filterEntry(entry, design.name)?.designs?.some(d => d.id === design.id));
    }
  }
  const paint = entries.find(e => e.id === "paint")!;
  const designs = filterEntry(paint, "paint stencil")?.designs;
  assert.deepEqual(designs?.map(d => d.id), ["sprayStencil"]);
  assert.equal(designs?.[0].thumb, undefined);
  assert.ok(filterEntry(paint, "steel")?.designs?.some(d => d.id === "sprayStencil"));
});

test("the set dressing entries list their settings with the real defaults, their examples hold, and words find them", { timeout: 20_000 }, () => {
  const entries = readCatalog(), of = (id: string) => entries.find(e => e.id === id)!;
  const setting = (id: string, name: string) => of(id).settings.find(s => s.name === name);
  for (const id of ["festoon", "lantern"]) {
    assert.equal(of(id).family, "Set dressing");
    for (const { name, description } of of(id).settings) assert.notEqual(description, "Not described yet", `${id} ${name}`);
    const item = new Function(of(id).example.replace("export const", "const").replace(/ satisfies [^;]+/, "") + `; return ${id}Graphic;`)();
    if (id === "festoon") festoonCheck(item); else lanternCheck(item);
  }
  assert.equal(setting("festoon", "sag")?.default, "6 % of the run, at least 0.15");
  assert.equal(setting("sign", "GFX.darkWear")?.default, "false");
  assert.equal(setting("festoon", "every")?.default, "0.6, 0.9 or 0.45 by design");
  assert.equal(setting("lantern", "drop")?.default, "0.6, 0.4 or 0.5 by design");
  assert.equal(setting("lantern", "size")?.default, "0.45, 0.3 or 0.4 by design");
  assert.equal(setting("lantern", "mount")?.type, '"wall" | "hang"');
  assert.equal(setting("lantern", "normal")?.default, 'Required with mount "wall"');
  assert.equal(setting("lantern", "faceToward")?.default, 'Required with mount "hang"');
  assert.equal(of("lantern").settings.filter(s => s.name === "mount").length, 1);
  const listed = libraryForFilm({ timeline: { fps: 30, durationS: 0, frames: 0, rows: [] },
    move: "walk", track: {} as FilmDoc["track"], background: null }, join(review, "test/fixtures/spark-minimal")).entries;
  const found = (query: string) => listed.filter(e => filterEntry(e, query)).map(e => e.id);
  assert.ok(found("string lights").includes("festoon"));
  assert.ok(found("lantern").includes("lantern"));
  assert.deepEqual(found("Set dressing").sort(), ["festoon", "lantern"]);
});

test("the board entry lists the fields of both mounts, with its own defaults", { timeout: 20_000 }, () => {
  const entry = readCatalog().find(e => e.id === "board")!;
  const setting = (name: string) => entry.settings.find(s => s.name === name);
  assert.equal(entry.family, "Signage");
  assert.deepEqual(entry.designs?.map(d => d.id), ["flipDot", "splitFlap", "discWall"]);
  for (const field of ["at", "message", "cols", "rows", "scale", "mount", "normal", "hangTo", "faceToward"]) assert.ok(setting(field), field);
  assert.equal(setting("mount")?.type, '"wall" | "hang"');
  assert.equal(setting("normal")?.default, 'Required with mount "wall"');
  assert.equal(setting("hangTo")?.default, 'Required with mount "hang"');
  assert.equal(setting("rows")?.default, "14, a row for each line, or 32 by design");
  assert.equal(setting("scale")?.default, "1 (a note grows it to read)");
  assert.equal(entry.settings.filter(s => s.name === "mount").length, 1);
  assert.match(entry.example, /kind: "board"/);
});

test("the night entry keeps the common pick defaults beside the lamp list", () => {
  const fields = readSchema().Effects.get("night")!;
  const setting = (name: string) => fields.find(s => s.name === name)?.default;
  assert.equal(setting("picks"), "Omitted");
  assert.equal(setting("pick.rgb"), "Required");
  assert.equal(setting("pick.lit"), "pick.rgb");
  assert.equal(setting("pick.gain"), "3.0");
});

test("the screen entry lists the fields of both mounts, with its own defaults", { timeout: 20_000 }, () => {
  const entry = readCatalog().find(e => e.id === "screen")!;
  const setting = (name: string) => entry.settings.find(s => s.name === name);
  assert.equal(entry.group, "Graphics");
  assert.equal(entry.family, "Signage");
  assert.deepEqual(entry.designs?.map(d => d.id), ["ledWall", "bezel", "crtStack"]);
  for (const field of ["at", "w", "h", "src", "loop", "mount", "normal", "hangTo", "faceToward"]) assert.ok(setting(field), field);
  assert.equal(setting("mount")?.type, '"wall" | "hang"');
  assert.equal(setting("normal")?.default, 'Required with mount "wall"');
  assert.equal(setting("hangTo")?.default, 'Required with mount "hang"');
  assert.equal(setting("w")?.default, "Required (a note gives 1.6)");
  assert.equal(setting("h")?.default, "w times the clip's aspect");
  assert.equal(setting("loop")?.default, "false (the last frame holds)");
  assert.equal(entry.settings.filter(s => s.name === "mount").length, 1);
  assert.match(entry.example, /kind: "screen"/);
  assert.match(entry.example, /src: "/);
});

test("catalog IDs match the core kind declarations in both directions", () => {
  const copy = readCatalogCopy();
  const entries = readCatalog(copy);
  const schema = readSchema();
  for (const [group, kinds] of Object.entries(schema)) {
    assert.deepEqual(copy.entries.filter(e => e.group === group).map(e => e.id).sort(), [...kinds.keys()].sort(), group);
  }
  assert.equal(new Set(copy.entries.map(e => e.id)).size, copy.entries.length);
  assert.equal(copy.entries.length, entries.length);
  for (const e of entries) {
    assert.ok(existsSync(resolve(review, "..", e.lesson)));
    assert.ok(e.example && e.description && e.settings.length > 0);
    assert.notEqual(e.description, "Not described yet", e.id);
    for (const s of e.settings) {
      assert.ok(s.name && s.type && s.default && s.description);
      assert.notEqual(s.description, "Not described yet", `${e.id}.${s.name}`);
    }
  }
  // Also catch a new renderer kind that has not yet been exposed in the authoring union.
  const track = readFileSync(join(core, "track.ts"), "utf8");
  const source = ts.createSourceFile("track.ts", track, ts.ScriptTarget.Latest, true);
  const definition = source.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === "FxItem");
  assert.ok(definition && ts.isTypeAliasDeclaration(definition) && ts.isUnionTypeNode(definition.type));
  const kinds = definition.type.types.map(type => {
    assert.ok(ts.isTypeLiteralNode(type));
    const kind = type.members.find(m => m.name?.getText() === "kind");
    assert.ok(kind && ts.isPropertySignature(kind) && kind.type && ts.isLiteralTypeNode(kind.type));
    assert.ok(ts.isStringLiteral(kind.type.literal));
    return kind.type.literal.text;
  });
  // a formation is a graphic's own effect (GatherItem), never written in EFFECTS
  assert.deepEqual(entries.filter(e => e.group === "Effects").map(e => e.id).sort(), kinds.filter(kind => kind !== "formation").sort());
});

test("missing catalog copy leaves the kind and its settings available", () => {
  const copy = readCatalogCopy();
  copy.entries = copy.entries.filter(e => e.id !== "snow");
  delete copy.entries.find(e => e.id === "dissolve")!.settings.edge;
  const entries = readCatalog(copy);
  assert.equal(entries.find(e => e.id === "snow")?.description, "Not described yet");
  assert.equal(entries.find(e => e.id === "snow")?.settings.find(s => s.name === "grow")?.type, "number");
  assert.equal(entries.find(e => e.id === "dissolve")?.settings.find(s => s.name === "edge")?.description, "Not described yet");
  assert.ok(entries.find(e => e.id === "walk")?.example);
});

test("settings include resolver defaults, formulas, starter values and required inputs", () => {
  const entries = readCatalog();
  const setting = (id: string, field: string) => entries.find(e => e.id === id)?.settings.find(s => s.name === field);
  assert.equal(setting("snow", "meltS")?.default, "grow");
  assert.equal(setting("dissolve", "edge")?.default, "0.7");
  assert.equal(setting("pattern", "ramp")?.default, "4");
  assert.equal(setting("grade", "grow")?.default, "2.5");
  assert.equal(setting("grade", "clearS")?.default, "grow");
  assert.equal(setting("grade", "tone")?.default, "[0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]");
  assert.equal(setting("morph", "radius")?.default, "1000");
  assert.equal(setting("morph", "softness")?.default, "0.5");
  assert.equal(setting("morph", "style")?.default, "clean");
  assert.equal(setting("label", "faceToward")?.type, "UV");
  assert.equal(setting("label", "attach")?.default, "0.9");
  assert.equal(setting("label", "text")?.default, "Required");
  assert.equal(setting("title", "gap")?.default, "cap * 0.38");
  assert.equal(setting("route", "ground")?.default, "Omitted");
  assert.equal(setting("route", "h")?.default, "Required without ground");
  assert.equal(setting("portal", "PORTAL_LOOK.ring")?.default, "11000");
  assert.equal(setting("glide", "GLIDE.height")?.default, "1.5");
  for (const e of entries.filter(entry => entry.group === "Effects")) {
    for (const field of ["FX_LOOK.glow", "FX_LOOK.glowKey"]) {
      assert.equal(!!setting(e.id, field), ["dissolve", "scan", "night", "unroll"].includes(e.id));
    }
  }
  assert.match(setting("night", "FX_LOOK.glow")!.description, /pick or stars/);
  assert.match(setting("dimension", "plate")!.default, /H = top - ground/);
  const brand = JSON.parse(readFileSync(join(core, "brand.json"), "utf8"));
  for (const [field, key] of Object.entries({ plate: "ground", accent: "accent", ink: "light", inkDim: "body" })) {
    assert.equal(setting("label", "GFX.colors." + field)?.default, `${brand.colors[key]} (BRAND.colors.${key})`);
  }
});

test("joins project rows and exposes searchable families, IDs and examples for every mode", { timeout: 10_000 }, () => {
  const rows: TimelineRow[] = [
    { kind: "segments", id: "effects", label: "Effects", segments: [
      { t0: 7, t1: 10, label: "snow", detail: "Yard" }, { t0: 1, t1: 3, label: "snow", detail: "Hall" },
    ] },
    { kind: "segments", id: "graphics", label: "Graphics", segments: [{ t0: 3, t1: 10, label: "West door", detail: "sign" }] },
    { kind: "segments", id: "walk", label: "Walk", segments: [
      { t0: 0, t1: 2, label: "stop 0" }, { t0: 2, t1: 8, label: "glide 0.80 m/s" },
    ] },
    { kind: "marks", id: "steps", label: "Steps", marks: [{ t: 1, label: "step" }] },
    { kind: "marks", id: "marks:Ghost", label: "Ghost", marks: [{ t: 7.25, label: "Gone" }, { t: 3, label: "Appears" }] },
    { kind: "marks", id: "marks:Marks", label: "Marks", marks: [{ t: 0, label: "Opening" }] },
  ];
  const film = {
    timeline: { fps: 30, durationS: 10, frames: 300, rows }, move: "glide" as const,
    track: { film: { places: [{ name: "Hall" }, { name: "Yard" }], portals: [
      { from: 0, to: 1, clock: { ignite: 2, openS: 1, close: 8, closeS: 1 } },
    ] } } as FilmDoc["track"], background: { sky: { top: [0, 0, 0], low: [1, 1, 1] } } as FilmDoc["background"],
  };
  const result = libraryForFilm(film);
  assert.deepEqual(result.entries.find(e => e.id === "pattern")?.patternDefaults, PATTERN_DEFAULTS);
  assert.deepEqual(result.entries.filter(e => e.group === "Effects").map(e => e.id),
    // Fog follows night in the catalog.
    ["dissolve", "scan", "night", "fog", "builtSnow", "snow", "grade", "unroll", "ripple", "pattern", "morph"]);
  for (const [id, labels, families] of [["pattern", PATTERN_LABEL, PATTERN_FAMILY], ["morph", MASK_LABEL, MASK_FAMILY]] as const) {
    const entry = result.entries.find(e => e.id === id)!;
    const modes = entry.modeGroups!.flatMap(g => g.modes.map(m => ({ ...m, family: g.family })));
    assert.deepEqual(Object.fromEntries(modes.map(m => [m.id, m.label])), labels);
    assert.deepEqual(Object.fromEntries(modes.map(m => [m.id, m.family])), families);
    for (const m of modes) assert.ok(m.example.includes((id === "pattern" ? "mode" : "mask") + ': "' + m.id + '"'));
    if (id === "pattern") {
      for (const m of modes) {
        // Parse the actual pasteable cue (its field names are unquoted TypeScript identifiers).
        const cue = JSON.parse(m.example.replace(/,$/, "").replace(/([{,]\s*)(\w+):/g, '$1"$2":'));
        assert.deepEqual(cue.settings, PATTERN_SHOWCASE[m.id as keyof typeof PATTERN_SHOWCASE], m.id);
      }
    }
    const sample = modes.find(m => m.id === "lyapunovGarden")!;
    for (const query of [sample.label, sample.id.toUpperCase(), sample.family.replaceAll("-", " "), id + " lyapunov"]) {
      const match = filterEntry(entry, query);
      assert.ok(match?.modeGroups?.some(g => g.modes.some(m => m.id === sample.id)), query);
    }
    assert.equal(filterEntry(entry, "no such effect"), undefined);
    assert.equal(filterEntry(entry, "lyapunov")!.modeGroups!.flatMap(g => g.modes).length, 1);
  }
  const uses = (id: string) => result.entries.find(e => e.id === id)!.uses;
  assert.deepEqual(uses("snow"), [{ t: 1, label: "Hall" }, { t: 7, label: "Yard" }]);
  assert.deepEqual(uses("sign"), [{ t: 3, label: "West door" }]);
  assert.deepEqual(uses("portal"), [{ t: 2, label: "Hall to Yard" }]);
  assert.deepEqual(uses("glide").map(m => m.t), [2]);
  assert.deepEqual(uses("sky").map(m => m.t), [0]);
  for (const id of ["walk", "black", "color", "ripple", "ticker"]) assert.deepEqual(uses(id), []);
  assert.deepEqual(result.filmRows, [
    { name: "Ghost", moments: [{ t: 3, label: "Appears" }, { t: 7.25, label: "Gone" }] },
    { name: "Marks", moments: [{ t: 0, label: "Opening" }] },
  ]);
  for (const [bg, id] of [[null, "black"], [{ color: [0, 0, 0] }, "color"]] as const) {
    const next = libraryForFilm({ ...film, background: bg as FilmDoc["background"], move: "walk", timeline: { ...film.timeline, rows: [] } });
    assert.equal(next.entries.find(e => e.id === id)?.uses.length, 1);
    assert.equal(next.entries.find(e => e.id === "walk")?.uses[0].t, 0);
    assert.deepEqual(next.filmRows, []);
  }
});

test("localhost serves the library for an exported starter film and only serves JPEG thumbnail paths", SLOW, async t => {
  const project = mkdtempSync(join(tmpdir(), "library-test-"));
  symlinkSync(join(review, "node_modules"), join(project, "node_modules"), "junction");
  const pictures = join(project, "pictures");
  mkdirSync(pictures);
  mkdirSync(join(pictures, "modes"));
  for (const file of ["pattern-girihDecagon.jpg", "morph-girihTiles.jpg", "pattern-unknown.jpg", "pattern-girihDecagon.png"]) {
    writeFileSync(join(pictures, "modes", file), "mode bytes");
  }
  writeFileSync(join(pictures, "snow.jpg"), "test bytes");
  writeFileSync(join(pictures, "arrow-foldedmetal.jpg"), "design bytes");
  const src = join(project, "src");
  cpSync(core, src, { recursive: true });
  mkdirSync(join(src, "generated"), { recursive: true });
  writeFileSync(join(project, "package.json"), '{"name":"library-test","type":"module"}');
  const place = { scale: 1, floor: 0, rot: [0,0,0], flipX: false, room: { C: [0,0], A: [1,0], N: [0,1] } };
  writeFileSync(join(src, "scene.json"), JSON.stringify({
    ...place, added: ["snow.ply"],
    places: [{ ...place, file: "target.ply" }],
    portals: [{ from: 0, to: 1, radius: 2, center: 1.5, entry: { at: [4, 0], face: [-1, 0] }, exit: { at: [0, 0], see: [1, 0] } }],
  }));
  writeFileSync(join(src, "generated/afdepth.json"), '{"fps":30,"frames":0,"checksum":0,"depth":[]}');
  writeFileSync(join(src, "generated/floor.json"), '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}');
  writeFileSync(join(src, "generated/floors.json"), "[]");
  writeFileSync(join(src, "generated/paint_crossing.json"), JSON.stringify({
    name: "crossing", place: "first", from: [-4, 0], to: [4, 0], origin: [-4, -4],
    along: [1, 0], across: [0, 1], step: 8, ns: 2, nd: 2, hMed: [0, 0, 0, 0], hTop: [0, 0, 0, 0],
    light: Array(12).fill(1), sun: [0, 0, 0, 0], holes: [], note: "flat test crossing",
  }));
  writeFileSync(join(src, "reviewMarks.ts"), 'export const REVIEW_MARKS = [{ row: "Ghost", t: 1.5, label: "First glimpse" }];');
  // Use the examples exactly as an author would, including the graphics registration.
  const catalog = readCatalog();
  const graphics = catalog.filter(e => e.group === "Graphics");
  const names = graphics.map(e => e.id + "Graphic").join(", ");
  const effects = catalog.filter(e => e.group === "Effects").map(e => e.example).join("\n");
  const blocking = readFileSync(join(src, "blocking.ts"), "utf8")
    .replace("EFFECTS: FxCue[] = []", `EFFECTS: FxCue[] = [\n${effects}\n]`);
  writeFileSync(join(src, "blocking.ts"), [blocking, ...graphics.map(e => e.example)].join("\n"));
  const items = readFileSync(join(src, "gfxItems.ts"), "utf8").replace(SENTINEL, `${names},`);
  writeFileSync(join(src, "gfxItems.ts"), `import { ${names} } from "./blocking.ts";\n${items}`);
  const server = await serve(t, { projectDir: project, res: "preview", open: false, libraryPicturesDir: pictures, pageBuild: stubPageBuild() },
    () => removeTempProject(project));
  const get = (path: string, init?: RequestInit) => fetch(server.url + path, init);
    const before = readFileSync(join(src, "blocking.ts"));
    const res = await get("/api/library");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /application\/json/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const payload: Library = await res.json();
    const arrow = payload.entries.find(e => e.id === "arrow")!;
    const thumb = arrow.designs!.find(d => d.id === "foldedMetal")!.thumb!;
    assert.equal(thumb, "/library/thumbs/arrow-foldedmetal.jpg");
    assert.equal(await (await get(thumb)).text(), "design bytes");
    assert.equal(arrow.designs!.find(d => d.id === "lightTube")!.thumb, undefined);
    for (const [kind, id] of [["pattern", "girihDecagon"], ["morph", "girihTiles"]]) {
      const modes = payload.entries.find(e => e.id === kind)!.modeGroups!.flatMap(g => g.modes);
      const path = modes.find(m => m.id === id)!.thumbnail!;
      assert.equal(path, "/library/thumbs/modes/" + kind + "-" + id + ".jpg");
      assert.equal(modes.find(m => m.id === "lyapunovGarden")!.thumbnail, null);
      const image = await get(path);
      assert.equal(image.headers.get("content-type"), "image/jpeg");
      assert.equal(await image.text(), "mode bytes");
      assert.equal((await get(path, { method: "HEAD" })).status, 200);
    }
    assert.deepEqual(payload.filmRows, [{ name: "Ghost", moments: [{ t: 1.5, label: "First glimpse" }] }]);
    assert.ok(payload.entries.find(e => e.id === "walk")?.uses.length);
    for (const e of payload.entries) {
      if (e.group === "Graphics" || e.group === "Effects") assert.equal(e.uses.length, 1, e.id);
      assert.equal(e.thumbnail, e.id === "snow" ? "/library/thumbs/snow.jpg" : null);
    }
    assert.equal((await get("/api/library", { method: "POST", headers: { "content-type": "application/json" } })).status, 404);
    assert.deepEqual(readFileSync(join(src, "blocking.ts")), before);
    assert.equal(existsSync(join(project, "review/notes.json")), false);
    for (const path of ["missing.jpg", "..%2Fcatalog.json", "sub/fake.jpg", "catalog.json",
      "modes/pattern-unknown.jpg", "modes/pattern-girihDecagon.png", "modes/..%2Fsnow.jpg"]) {
      assert.equal((await get("/library/thumbs/" + path)).status, 404);
    }
    const jpg = await get("/library/thumbs/snow.jpg");
    assert.equal(jpg.status, 200);
    assert.equal(jpg.headers.get("content-type"), "image/jpeg");
    assert.equal(jpg.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await jpg.text(), "test bytes");
    const head = await get("/library/thumbs/snow.jpg", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
});

test("cueFromExample parses dissolve, every Effects catalog entry, and edge cases", { timeout: 20_000 }, () => {
  assert.equal(cueFromExample, cueFromExamplePure);
  const copy = readCatalogCopy();
  const effects = copy.entries.filter(e => e.group === "Effects");
  assert.equal(effects.length, 11);
  assert.deepEqual(cueFromExample(effects.find(e => e.id === "builtSnow")!.example), { kind: "builtSnow", at: .5, grow: 3 });

  const dissolve = effects.find(e => e.id === "dissolve")!;
  assert.deepEqual(cueFromExample(dissolve.example), {
    kind: "dissolve",
    at: 2,
    from: [2, 0, 3],
    speed: 4,
    reach: 12,
    back: 7,
  });

  for (const entry of effects) {
    const cue = cueFromExample(entry.example);
    assert.equal(cue.kind, entry.id, `expected kind === ${entry.id}`);
  }

  // Negatives, decimals, booleans, null, nested objects, arrays, trailing commas, comments
  assert.deepEqual(
    cueFromExample(`// comment with { fake: 1 }\n/* block { fake: 2 } */\n{ a: -3.5, b: true, c: null, d: [1, -2.25,], e: { x: "hi\\n", }, },`),
    { a: -3.5, b: true, c: null, d: [1, -2.25], e: { x: "hi\n" } },
  );

  // Example with no object literal returns an empty object
  assert.deepEqual(cueFromExample('// Replace MOVE\nexport const MOVE: Move = "walk";'), {});
  assert.deepEqual(cueFromExample(""), {});

  // Non-literal values inside an object literal are refused
  assert.throws(() => cueFromExample('{ kind: "dissolve", speed: someVar }'), /literal/i);
  assert.throws(() => cueFromExample('{ kind: "dissolve", speed: fn() }'), /literal/i);
  assert.throws(() => cueFromExample('{ kind: "dissolve"'), /unclosed/i);

  // Strings before the object literal containing braces are skipped; empty object parses
  assert.deepEqual(cueFromExample('const s = "ignore {this}"; const x = {};'), {});
  assert.deepEqual(cueFromExample(`{ 'quoted-key': 'val}', n: 1.5e-2 }`), { "quoted-key": "val}", n: 0.015 });
});

test("fog fields match the Library descriptions and resolver defaults", { timeout: 10000 }, async () => {
  const fields = readSchema().Effects.get("fog");
  assert.ok(fields);
  const entry = readCatalogCopy().entries.find(it => it.id === "fog")!;
  const { WEATHER_FIELDS } = await import("../../core/src/weatherFields.ts");
  const { FIELD_CLASS } = await import("../../core/src/lookFields.ts");
  // The Library covers the entire cue, including controls which require a fresh compilation.
  const cue = Object.keys(FIELD_CLASS.fog).filter(k => !["kind", "place", "at", "look"].includes(k));
  assert.deepEqual(Object.keys(entry.settings).sort(), cue.sort());
  const compileOnly = cue.filter(k => !Object.hasOwn(WEATHER_FIELDS, k));
  assert.deepEqual(compileOnly, ["rain", "sun", "wet"]);
  assert.deepEqual(cue.filter(k => !compileOnly.includes(k)), Object.keys(WEATHER_FIELDS).filter(k => k !== "at").sort());
  for (const [name, value] of Object.entries({ grow: 4, reach: 60, low: 0.5, top: 1.8, drift: 0.25, amount: 1, halo: 0.3, clearS: "grow" })) {
    assert.equal(fields.find(f => f.name === name)?.default, String(value));
  }
  for (const key of Object.keys(entry.settings)) assert.ok(entry.settings[key] && fields.some(f => f.name === key));
});

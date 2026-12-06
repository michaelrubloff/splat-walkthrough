import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import type { FilmDoc, TimelineRow } from "../src/film-types.ts";
import { libraryDir, libraryForFilm, readCatalog, type Library } from "../src/library.mts";
import { readSchema } from "../src/librarySchema.mts";
import { startServer } from "../src/server.mts";
import { removeTempProject } from "./helpers.mts";

const review = resolve(import.meta.dirname, "..");
const core = resolve(review, "../core/src");

test("catalog IDs match the core kind declarations in both directions", () => {
  const entries = readCatalog();
  const schema = readSchema();
  for (const [group, kinds] of Object.entries(schema)) {
    assert.deepEqual(entries.filter(e => e.group === group).map(e => e.id).sort(), [...kinds.keys()].sort(), group);
  }
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
  for (const e of entries) {
    assert.ok(existsSync(resolve(review, "..", e.lesson)));
    assert.ok(e.example && e.description && e.settings.length > 0);
    for (const s of e.settings) assert.ok(s.name && s.type && s.default && s.description);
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
  assert.deepEqual(entries.filter(e => e.group === "Effects").map(e => e.id).sort(), kinds.sort());
});

test("settings include resolver defaults, formulas, starter values and required inputs", () => {
  const entries = readCatalog();
  const setting = (id: string, field: string) => entries.find(e => e.id === id)?.settings.find(s => s.name === field);
  assert.equal(setting("snow", "meltS")?.default, "grow");
  assert.equal(setting("dissolve", "edge")?.default, "0.7");
  assert.equal(setting("label", "faceToward")?.type, "UV");
  assert.equal(setting("label", "attach")?.default, "0.9");
  assert.equal(setting("label", "text")?.default, "Required");
  assert.equal(setting("title", "gap")?.default, "cap * 0.38");
  assert.equal(setting("portal", "PORTAL_LOOK.ring")?.default, "11000");
  assert.equal(setting("glide", "GLIDE.height")?.default, "1.5");
});

test("joins every occurrence and keeps named and unnamed project rows separate from built-in rows", () => {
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

test("localhost serves the library for an exported starter film and only serves JPEG thumbnail paths", async t => {
  // Keep the fixture under review so Node resolves its dependencies from the installed review packages.
  const project = mkdtempSync(join(review, ".library-test-"));
  t.after(() => removeTempProject(project));
  const src = join(project, "src");
  cpSync(core, src, { recursive: true });
  mkdirSync(join(src, "generated"), { recursive: true });
  writeFileSync(join(project, "package.json"), '{"name":"library-test","type":"module"}');
  writeFileSync(join(src, "scene.json"), JSON.stringify({ scale: 1, floor: 0, rot: [0,0,0], flipX: false, room: { C: [0,0], A: [1,0], N: [0,1] } }));
  writeFileSync(join(src, "generated/afdepth.json"), '{"fps":30,"frames":0,"checksum":0,"depth":[]}');
  writeFileSync(join(src, "generated/floor.json"), '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}');
  writeFileSync(join(src, "generated/floors.json"), "[]");
  writeFileSync(join(src, "reviewMarks.ts"), 'export const REVIEW_MARKS = [{ row: "Ghost", t: 1.5, label: "First glimpse" }];');
  // Use the examples exactly as an author would, including the graphics registration.
  const catalog = readCatalog();
  const graphics = catalog.filter(e => e.group === "Graphics");
  const names = graphics.map(e => e.id + "Graphic").join(", ");
  const effects = catalog.filter(e => e.group === "Effects").map(e => e.example).join("\n");
  const blocking = readFileSync(join(src, "blocking.ts"), "utf8")
    .replace("EFFECTS: FxCue[] = []", `EFFECTS: FxCue[] = [\n${effects}\n]`);
  writeFileSync(join(src, "blocking.ts"), [blocking, ...graphics.map(e => e.example)].join("\n"));
  const items = readFileSync(join(src, "gfxItems.ts"), "utf8").replace("items: []", `items: [${names}]`);
  writeFileSync(join(src, "gfxItems.ts"), `import { ${names} } from "./blocking.ts";\n${items}`);
  const server = await startServer({ projectDir: project, res: "preview", open: false });
  try {
    const get = (path: string, init?: RequestInit) => fetch(server.url + path, init);
    const before = readFileSync(join(src, "blocking.ts"));
    const res = await get("/api/library");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /application\/json/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const payload: Library = await res.json();
    assert.deepEqual(payload.filmRows, [{ name: "Ghost", moments: [{ t: 1.5, label: "First glimpse" }] }]);
    assert.ok(payload.entries.find(e => e.id === "walk")?.uses.length);
    for (const e of payload.entries) {
      if (e.group === "Graphics" || e.group === "Effects") assert.equal(e.uses.length, 1, e.id);
      assert.equal(e.thumbnail, existsSync(join(libraryDir, "thumbs", e.id + ".jpg")) ? `/library/thumbs/${e.id}.jpg` : null);
    }
    assert.equal((await get("/api/library", { method: "POST", headers: { "content-type": "application/json" } })).status, 404);
    assert.deepEqual(readFileSync(join(src, "blocking.ts")), before);
    assert.equal(existsSync(join(project, "review/notes.json")), false);
    for (const path of ["missing.jpg", "..%2Fcatalog.json", "sub/fake.jpg", "catalog.json"]) {
      assert.equal((await get("/library/thumbs/" + path)).status, 404);
    }
    // Exercise the shared static-file response with temporary bytes, independent of the controller's images.
    const name = "test-" + randomUUID() + ".jpg";
    const path = join(libraryDir, "thumbs", name);
    writeFileSync(path, "test bytes", { flag: "wx" });
    try {
      const jpg = await get("/library/thumbs/" + name);
      assert.equal(jpg.status, 200);
      assert.equal(jpg.headers.get("content-type"), "image/jpeg");
      assert.equal(jpg.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await jpg.text(), "test bytes");
      const head = await get("/library/thumbs/" + name, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
    } finally {
      unlinkSync(path);
    }
  } finally {
    await server.close();
  }
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { buildFilm } from "../src/film.mts";
import { applyEdit, applyToSources, EditConflictError, EditRefusedError, editProjectFile, filesFor, fileVersion } from "../src/filmEdit.mts";
import type { EntryRef, FilmSources, JsonValue } from "../src/filmEdit-types.ts";
import { directorFixture, removeTempProject } from "./helpers.mts";

const blocking = "src/blocking.ts";
const gfx = "src/gfxItems.ts";
const scene = "src/scene.json";
const effect = { list: "EFFECTS", index: 0 } as const;
const sign = { list: "GFX", index: 0, name: "Hanging sign" } as const;
const cueText = [
  "export const EFFECTS: FxCue[] = [",
  "  { kind: 'dissolve', speed: 4 },",
  "  // Keep this note and both sets of quotes.",
  "  { kind: 'snow',",
  '    at: { a: ["dep", 0], o: 0.5 },',
  "    grow: 2,",
  "  },",
  "];",
  "",
].join("\r\n");
const declaration = "export const signGraphic = { name: 'Hanging sign', design: 'classic' } satisfies import('./gfxPlan.ts').GfxItem;";
const importLine = "import { signGraphic } from './blocking.ts';";
const graphics = {
  [blocking]: declaration + "\nexport const LOOKS = [];\n",
  [gfx]: importLine + "\nexport const GFX = { theme: readTheme(), items: [signGraphic, { name: 'Inline', seed: 3 }, { name: 'Third', wake: true, seed: 1 }] };\n",
};
const removedSign = { op: "delete", ref: sign } as const;
const refused = (err: unknown) => err instanceof EditRefusedError && err.message.endsWith("Send it to the agent instead.");

function project(t: TestContext, sources: FilmSources = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), "review-film-edit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(join(dir, "src"));
  for (const [file, source] of Object.entries(sources)) fs.writeFileSync(join(dir, file), source);
  return dir;
}

test("nested effect set changes just the value bytes in hand-formatted source", () => {
  const original = Object.freeze({ [blocking]: cueText });
  const result = applyToSources(original, { op: "set", ref: { ...effect, index: 1 }, path: ["at", "o"], value: 2 });
  assert.equal(result.sources[blocking], cueText.replace("o: 0.5", "o: 2"));
  assert.equal(original[blocking], cueText);
  const speed = applyToSources(original, { op: "set", ref: effect, path: ["speed"], value: 6 });
  assert.equal(speed.label, "dissolve speed 4 \u2192 6");
});

test("a director fixture copy preserves the ripple source and builds after graphic edits", { timeout: 60_000 }, async t => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const blockingPath = join(dir, blocking);
  const gfxPath = join(dir, gfx);
  const original = fs.readFileSync(blockingPath, "utf8");
  const offset = "at: { a: ['dep', 0], o: 0.5 }";
  assert.ok(original.includes(offset));
  assert.ok(original.includes("\r\n"));
  const expected = original.replace(offset, "at: { a: ['dep', 0], o: 0.9 }");
  const ripple = applyEdit(dir, {
    op: "set", ref: { list: "EFFECTS", index: 1 }, path: ["at", "o"], value: 0.9,
  }, { [blocking]: fileVersion(dir, blocking) });
  assert.deepEqual(fs.readFileSync(blockingPath), Buffer.from(expected));

  const seed = applyEdit(dir, {
    op: "set", ref: { list: "GFX", index: 1, name: "Pedestal label" }, path: ["seed"], value: 11,
  }, ripple.versions);
  const seeded = fs.readFileSync(gfxPath, "utf8");
  assert.match(seeded, /name: "Pedestal label"[^\r\n]*seed: 11\b/);

  const design = applyEdit(dir, { op: "set", ref: sign, path: ["design"], value: "classic" }, seed.versions);
  assert.deepEqual(design.files, [blocking]);
  assert.match(fs.readFileSync(blockingPath, "utf8"), /export const signGraphic = \{[^;]*\bdesign: "classic"/);
  assert.equal(fs.readFileSync(gfxPath, "utf8"), seeded);

  assert.match(seeded, /name: "Panel label"[^\r\n]*wake: \{ within: 4 \},/);
  applyEdit(dir, {
    op: "unset", ref: { list: "GFX", index: 2, name: "Panel label" }, path: ["wake"],
  }, design.versions);
  assert.doesNotMatch(fs.readFileSync(gfxPath, "utf8"), /\bwake\s*:/);
  const film = await buildFilm(dir);
  assert.ok(film.track.fx);
});

test("nonliteral or ambiguous edits refuse with the agent handoff", () => {
  for (const expr of ["{ ...base, speed: 4 }", "{ [key]: 3, speed: 4 }", "{ speed: fn() }", "{ speed: SPEED }",
    "{ speed: `v${n}` }", "{ speed: 1, speed: 2 }", "makeCue()", "...others, { speed: 1 }"]) {
    assert.throws(() => applyToSources({ [blocking]: `export const EFFECTS = [${expr}];` },
      { op: "set", ref: effect, path: ["speed"], value: 6 }), refused, expr);
  }
});

test("set refuses non-JSON values at any depth and preserves the file", t => {
  const dir = project(t, { [blocking]: cueText });
  const base = { [blocking]: fileVersion(dir, blocking) };
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  const values = [undefined, NaN, Infinity, -Infinity, { speed: undefined }, [undefined],
    { nested: [NaN] }, () => 4, Symbol("speed"), 4n, cyclic];
  for (const value of values) {
    assert.throws(() => applyEdit(dir, {
      op: "set", ref: effect, path: ["speed"], value: value as JsonValue,
    }, base), (err: unknown) => refused(err) && err instanceof Error && !/[\r\n]/.test(err.message));
    assert.deepEqual(fs.readFileSync(join(dir, blocking)), Buffer.from(cueText));
  }
});

test("set refuses when the replacement and surrounding TypeScript no longer parse", () => {
  // A string can touch the 'as' keyword. A number in the same span would produce '4as'.
  const sources = { [blocking]: "export const EFFECTS = [{ speed: 'fast'as const }];" };
  assert.throws(() => applyToSources(sources, { op: "set", ref: effect, path: ["speed"], value: 4 }), refused);
});

test("named graphics resolve by the item name and inline items use only gfxItems.ts", () => {
  assert.deepEqual(new Set(filesFor(graphics, sign)), new Set([blocking, gfx]));
  const result = applyToSources(graphics, { op: "set", ref: sign, path: ["design"], value: "neon" });
  assert.deepEqual(result.sources, { ...graphics, [blocking]: graphics[blocking].replace("'classic'", '"neon"') });
  const inline: EntryRef = { list: "GFX", index: 1, name: "Inline" };
  assert.deepEqual(filesFor(graphics, inline), [gfx]);
  assert.equal(applyToSources(graphics, { op: "set", ref: inline, path: ["seed"], value: 8 }).sources[gfx],
    graphics[gfx].replace("seed: 3", "seed: 8"));
  for (const ref of [{ ...sign, name: "signGraphic" }, { ...inline, name: "Third" }]) {
    assert.throws(() => applyToSources(graphics, { op: "delete", ref }), refused);
  }
});

test("unset removes a property and its comma", () => {
  const result = applyToSources(graphics, { op: "unset", ref: { list: "GFX", index: 2, name: "Third" }, path: ["wake"] });
  assert.match(result.sources[gfx]!, /name: 'Third',\s*seed: 1/);
  assert.doesNotMatch(result.sources[gfx]!, /wake/);
});

test("scene theme set preserves every other byte and supports a missing theme", () => {
  const source = '{\r\n    "name": "summer",\r\n    "theme": "summer"\r\n}\r\n';
  const ref = { list: "SCENE", key: "theme" } as const;
  const change = (src: string) => applyToSources({ [scene]: src }, { op: "set", ref, path: [], value: "winter, dusk" }).sources[scene]!;
  assert.equal(change(source), source.replace('"theme": "summer"', '"theme": "winter, dusk"'));
  assert.deepEqual(JSON.parse(change('{ "name": "summer" }')), { name: "summer", theme: "winter, dusk" });
});

test("LOOKS deletion consumes the entry and comma and preserves neighboring comments", () => {
  const source = "export const LOOKS = [{ o: 0 }, /* first */ { o: 1 }, /* last */ { o: 2 },];";
  const next = applyToSources({ [blocking]: source }, { op: "delete", ref: { list: "LOOKS", index: 1 } }).sources[blocking];
  assert.match(next!, /\{ o: 0 \}, \/\* first \*\/\s*\/\* last \*\/ \{ o: 2 \},/);
});

test("named deletion removes the declaration, import, and array entry only", () => {
  const next = applyToSources(graphics, removedSign).sources;
  assert.equal(next[blocking]!.trim(), "export const LOOKS = [];");
  assert.equal(next[gfx]!.trim(), graphics[gfx].replace(importLine, "").replace(/signGraphic,\s*/, "").trim());
  const shared = { ...graphics, [gfx]: graphics[gfx].replace("{ signGraphic }", "{ left, signGraphic, right }") };
  assert.match(applyToSources(shared, removedSign).sources[gfx]!, /import \{ left,\s*right \}/);
  const withDefault = { ...graphics, [gfx]: graphics[gfx].replace("{ signGraphic }", "settings,{ signGraphic }") };
  assert.match(applyToSources(withDefault, removedSign).sources[gfx]!, /import settings from '\.\/blocking\.ts'/);
  for (const file of [blocking, gfx] as const) {
    assert.throws(() => applyToSources({ ...graphics, [file]: graphics[file] + "use(signGraphic);" }, removedSign), refused);
  }
});

test("missing property can be set and array elements can be updated", () => {
  const next = applyToSources({ [blocking]: cueText }, { op: "set", ref: effect, path: ["back"], value: 7 }).sources;
  assert.match(next[blocking]!, /speed: 4,\s*"?back"?: 7/);
  const array = applyToSources(next, { op: "set", ref: { ...effect, index: 1 }, path: ["at", "a", 1], value: 2 });
  assert.equal(array.sources[blocking], next[blocking]!.replace('["dep", 0]', '["dep", 2]'));
});

test("general writer hashes the bytes, creates, detects stale versions, and deletes", t => {
  const dir = project(t);
  const rel = "src/other.txt";
  assert.equal(fileVersion(dir, rel), "");
  const version = editProjectFile(dir, rel, src => { assert.equal(src, null); return "original\r\n"; }, "");
  assert.equal(version, createHash("sha256").update("original\r\n").digest("hex"));
  assert.equal(fileVersion(dir, rel), version);
  assert.throws(() => editProjectFile(dir, rel, () => null, ""), EditConflictError);
  assert.equal(fs.readFileSync(join(dir, rel), "utf8"), "original\r\n");
  assert.equal(editProjectFile(dir, rel, () => null, version), "");
  assert.equal(fs.existsSync(join(dir, rel)), false);
});

test("on a drive without hard links (exFAT, FAT32) a file is still created only if absent: it is copied instead of linked", t => {
  const dir = project(t);
  const rel = "src/other.txt";
  let refused = 0;
  const links = t.mock.method(fs, "linkSync", () => {
    refused++;
    throw Object.assign(new Error("EISDIR: illegal operation on a directory, link"), { code: "EISDIR" });
  });
  syncBuiltinESMExports();
  try {
    const version = editProjectFile(dir, rel, () => "made\n", "");
    assert.equal(refused, 1, "the link was tried first");
    assert.equal(fs.readFileSync(join(dir, rel), "utf8"), "made\n");
    assert.equal(version, createHash("sha256").update("made\n").digest("hex"));
    assert.deepEqual(fs.readdirSync(join(dir, "src")).filter((name) => name.endsWith(".tmp")), [], "no temp file left");
    // created only if absent: a file that appears first is a conflict, not overwritten
    const late = "src/late.txt";
    assert.throws(() => editProjectFile(dir, late, () => {
      fs.writeFileSync(join(dir, late), "theirs");
      return "mine";
    }), EditConflictError);
    assert.equal(fs.readFileSync(join(dir, late), "utf8"), "theirs");
  } finally {
    links.mock.restore();
    syncBuiltinESMExports();
  }
});

test("applyEdit checks both versions before writing and returns fresh versions", t => {
  const dir = project(t, graphics);
  const base = { [blocking]: fileVersion(dir, blocking), [gfx]: fileVersion(dir, gfx) };
  for (const file of [blocking, gfx] as const) {
    assert.throws(() => applyEdit(dir, removedSign, { ...base, [file]: "stale" }), EditConflictError);
    assert.equal(fs.readFileSync(join(dir, blocking), "utf8"), graphics[blocking]);
    assert.equal(fs.readFileSync(join(dir, gfx), "utf8"), graphics[gfx]);
  }
  const result = applyEdit(dir, removedSign, base);
  assert.deepEqual(new Set(result.files), new Set([blocking, gfx]));
  assert.deepEqual(result.versions, { [blocking]: fileVersion(dir, blocking), [gfx]: fileVersion(dir, gfx), [scene]: "" });
});

test("file edits stay within the project through directory links and relative paths", t => {
  const dir = project(t);
  const other = project(t);
  fs.symlinkSync(other, join(dir, "linked"), "junction");
  for (const rel of ["linked/new/setting", "../outside", join(other, "setting")]) {
    assert.throws(() => editProjectFile(dir, rel, () => "new"), refused);
  }
  assert.deepEqual(fs.readdirSync(other), ["src"]);
});

test("a named set detects a concurrent list change and rolls back only its own write", t => {
  const dir = project(t, graphics);
  const base = { [blocking]: fileVersion(dir, blocking), [gfx]: fileVersion(dir, gfx) };
  const external = graphics[gfx].replace("items: [signGraphic, ", "items: [");
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    rename(...args);
    fs.writeFileSync(join(dir, gfx), external);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => applyEdit(dir, { op: "set", ref: sign, path: ["design"], value: "neon" }, base), EditConflictError);
    assert.equal(fs.readFileSync(join(dir, blocking), "utf8"), graphics[blocking]);
    assert.equal(fs.readFileSync(join(dir, gfx), "utf8"), external);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a failed second rename restores the first file and cleans up temporary files", t => {
  const dir = project(t, graphics);
  const base = { [blocking]: fileVersion(dir, blocking), [gfx]: fileVersion(dir, gfx) };
  const rename = fs.renameSync;
  let calls = 0;
  const mock = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    if (++calls === 2) throw new Error("second write failed");
    rename(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => applyEdit(dir, removedSign, base), /second write failed/);
    assert.equal(fs.readFileSync(join(dir, blocking), "utf8"), graphics[blocking]);
    assert.equal(fs.readFileSync(join(dir, gfx), "utf8"), graphics[gfx]);
    assert.deepEqual(fs.readdirSync(join(dir, "src")).sort(), ["blocking.ts", "gfxItems.ts"]);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

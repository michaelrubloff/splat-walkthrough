import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { addDraft } from "../src/drafts.mts";
import { formatExchange, writeExchange } from "../src/exchange.mts";
import type { Exchange, ExchangeField } from "../src/exchange-types.ts";
import { runExportChild } from "../src/watch.mts";
import { directorFixture, RADIX_FIXTURE, removeTempProject, SAMPLE_NOTE, SPARK_FIXTURE, stripBackgroundExport, tempProject } from "./helpers.mts";

const T = { timeout: 60_000 };
const sample = JSON.parse(readFileSync(join(import.meta.dirname, "contract", "exchange.json"), "utf8")) as Exchange;

const project = (t: TestContext, from: string, edit?: (blocking: string) => string): string => {
  const dir = tempProject(from, { name: "exchange" });
  t.after(() => removeTempProject(dir));
  const file = join(dir, "src", "blocking.ts");
  if (edit) {
    const text = readFileSync(file, "utf8");
    const next = edit(text);
    assert.notEqual(next, text);
    writeFileSync(file, next);
  }
  return dir;
};
const field = (doc: Exchange, list: string, id: number | string, path: string): ExchangeField | undefined =>
  doc.fields.find((f) => f.ref.list === list && (("index" in f.ref && f.ref.index === id) || ("name" in f.ref && f.ref.name === id)) && f.path.join(".") === path);

/** Every difference: numbers within `within`, all else exact. */
const differences = (a: unknown, b: unknown, within: number, at = "$"): string[] => {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= within ? [] : [`${at}: ${a} and ${b}`];
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => differences(Reflect.get(a, k), Reflect.get(b, k), within, `${at}.${k}`));
  }
  return a === b ? [] : [`${at}: ${JSON.stringify(a)} and ${JSON.stringify(b)}`];
};

test("the director project's exchange file matches the committed sample, and no draft is in it", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  addDraft(dir, {
    item: { group: "Effects", id: "snow", name: "Snow" }, cue: { kind: "snow", at: 3, grow: 1 }, text: "", t: 3, frame: 90, anchor: null,
    where: SAMPLE_NOTE.where, point: null, active: SAMPLE_NOTE.active,
  });
  const drafts = (await runExportChild(dir)).film.timeline.rows.flatMap((r) => (r.kind === "segments" ? r.segments : [])).filter((s) => s.draftId !== undefined);
  assert.equal(drafts.length, 1); // the window's own film shows it
  rmSync(join(dir, "review", "out", "film.json"));
  const { file, doc } = await writeExchange(dir);
  assert.equal(file, join(dir, "review", "out", "exchange.json"));
  const text = readFileSync(file, "utf8");
  assert.equal(text, formatExchange(doc));
  assert.ok(text.endsWith("}\n") && !text.includes("\r") && text.charCodeAt(0) !== 0xfeff);
  const back = JSON.parse(text) as Exchange;
  assert.deepEqual(back.fields, sample.fields); // the source's own numbers: exact
  assert.deepEqual(differences(back, sample, 1e-5), []);
  assert.deepEqual(readdirSync(join(dir, "review", "out")).filter((f) => f.endsWith(".tmp")), []);
  assert.ok(!existsSync(join(dir, "review", "out", "film.json")));
});

test("every strip points at the numbers a drag in the window would change", T, () => {
  const label = (i: number | null) => (i === null ? null : `${sample.fields[i].ref.list} ${sample.fields[i].path.join(".")}`);
  const edges = Object.fromEntries(sample.rows.map((r) => [r.id, r.entries.map((e) => [e.label, label(e.start), label(e.end)])]));
  assert.deepEqual(edges.looks[1], ["frame", "LOOKS o", null]);
  assert.deepEqual(edges.effects.map((e) => e.slice(1)), [["EFFECTS at", "EFFECTS back"], ["EFFECTS at.o", null], ["EFFECTS at", "EFFECTS back"], ["GFX fx.0.at", null]]);
  assert.deepEqual(edges.portals, [["ring opens", "PORTAL_KEYS ignite.o", null], ["open", null, "PORTAL_KEYS close.o"], ["shuts", "PORTAL_KEYS close.o", null]]);
  assert.deepEqual(edges.graphics[1], ["Pedestal label", "GFX t0", "GFX until"]);
});

test("a film from before BACKGROUND, SHAPE, LENS_MODE and MOVE exports", T, async (t) => {
  const dir = project(t, RADIX_FIXTURE, (s) => stripBackgroundExport(s).replace(/^export const (SHAPE|LENS_MODE|MOVE|GLIDE)\b.*\r?\n/gm, ""));
  const { doc } = await writeExchange(dir);
  assert.deepEqual([doc.film.move, doc.film.size, doc.places], ["walk", [1920, 1080], undefined]);
  assert.ok(doc.fields.length > 0 && doc.fields.every((f) => f.edit || f.path[0] === "speed"));
  const spark = project(t, SPARK_FIXTURE);
  assert.equal(field((await writeExchange(spark)).doc, "PATH", 1, "u")?.edit, true);
});

test("a glide's unused numbers are closed", T, async (t) => {
  const { doc } = await writeExchange(project(t, RADIX_FIXTURE, (s) => s.replace('MOVE: Move = "walk"', 'MOVE: Move = "glide"')));
  assert.equal(doc.film.move, "glide");
  assert.deepEqual([0, 1, 2].map((i) => field(doc, "PATH", i, "dwell")?.edit), [true, false, true]);
  assert.deepEqual([0, 1, 2].map((i) => field(doc, "PATH", i, "speed")?.edit), [false, false, false]);
  assert.equal(field(doc, "PATH", 1, "u")?.edit, true);
  assert.deepEqual(doc.waypoints.map((w) => w.stop), [0, 1, 2]);
  assert.ok(doc.waypoints.every((w) => Math.abs(w.floorY) < 1e-6));
});

test("a computed walk is read-only with a reason, and its subjects are still open", T, async (t) => {
  const { doc } = await writeExchange(project(t, RADIX_FIXTURE, (s) => s
    .replace("export const PATH: WP[] = [", "const VAR: { path?: WP[] } = {};\nconst PATH_A: WP[] = [")
    .replace("// Gaze keys:", "export const PATH: WP[] = VAR.path ?? PATH_A;\n// Gaze keys:")
    .replace("frame: at(2.4, -1.94, 1.4)", "frame: at(1.2 * 2, -1.94, 1.4)")));
  const u = field(doc, "PATH", 1, "u");
  assert.deepEqual([u?.value, u?.edit], [1.5, false]);
  assert.match(u?.why ?? "", /^PATH needs an array literal\. [^\n]+$/);
  assert.equal(field(doc, "SUBJ", "ahead", "u")?.edit, true);
  assert.deepEqual(["u", "v"].map((k) => field(doc, "SUBJ", "frame", k)?.edit), [false, true]);
});

test("a number the film replaces while it loads, and a graphics list built by a function, are read-only", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const blocking = join(dir, "src", "blocking.ts");
  writeFileSync(blocking, readFileSync(blocking, "utf8") + "\nPATH[1].u = 1.6;\n");
  const gfx = join(dir, "src", "gfxItems.ts");
  const text = readFileSync(gfx, "utf8");
  writeFileSync(gfx, text.replace("export const GFX: GfxConfig = {", "const same = (g: GfxConfig) => g;\nexport const GFX: GfxConfig = same({").replace(/\};\s*$/, "});\n"));
  const { doc } = await writeExchange(dir);
  const u = field(doc, "PATH", 1, "u");
  assert.deepEqual([u?.value, u?.edit], [1.6, false]);
  assert.match(u?.why ?? "", /another number/);
  const graphics = doc.fields.filter((f) => f.ref.list === "GFX");
  assert.ok(graphics.length > 0 && graphics.every((f) => !f.edit && f.why));
});

test("a project that does not build writes no file", T, async (t) => {
  const dir = project(t, RADIX_FIXTURE, (s) => s + '\nthrow new Error("the walk is not ready");\n');
  await assert.rejects(writeExchange(dir), /the walk is not ready/);
  assert.ok(!existsSync(join(dir, "review", "out", "exchange.json")));
});

test("an export replaces only an exchange file whose changes are all in the film", T, async (t) => {
  const dir = project(t, RADIX_FIXTURE);
  const { file, doc } = await writeExchange(dir);
  const text = readFileSync(file, "utf8");
  await writeExchange(dir); // an untouched export is replaced
  assert.equal(readFileSync(file, "utf8"), text);

  const kept = async (path: string, content: string, why: RegExp): Promise<void> => {
    writeFileSync(path, content);
    await assert.rejects(writeExchange(dir, path), why);
    assert.equal(readFileSync(path, "utf8"), content);
    assert.deepEqual(readdirSync(join(path, "..")).filter((f) => f.endsWith(".tmp")), []);
  };
  const edited = structuredClone(doc);
  const u = field(edited, "PATH", 1, "u")!;
  Object.assign(u, { base: u.value, value: 1.7 });
  await kept(file, formatExchange(edited), /holds a change that is not in the film: PATH\[1\] u\. .*--out/);
  Object.assign(u, { base: 1.2, value: 1.5 }); // the film has this value already
  writeFileSync(file, formatExchange(edited));
  await writeExchange(dir);
  assert.equal(readFileSync(file, "utf8"), text);

  const scene = join(dir, "src", "scene.json");
  await kept(scene, readFileSync(scene, "utf8"), /scene\.json is not an exchange file.*--out/);
  await kept(join(dir, "notes.txt"), "mine\n", /is not an exchange file/);
  await kept(join(dir, "odd.json"), JSON.stringify({ ...doc, fields: [null] }), /is not an exchange file/);
  await kept(join(dir, "later.json"), JSON.stringify({ ...doc, version: 2 }), /is not an exchange file/);
});

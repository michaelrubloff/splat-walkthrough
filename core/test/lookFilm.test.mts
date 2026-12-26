import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { directorFixture, removeTempProject } from "../../review/test/helpers.mts";
import { readSchema } from "../../review/src/librarySchema.mts";
import type { Applied, FittedLook } from "../src/look.ts";

async function film(t: TestContext, edit = (s: string) => s, plain = false) {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const file = join(dir, "src/blocking.ts");
  writeFileSync(file, edit(readFileSync(file, "utf8")));
  if (plain) writeFileSync(join(dir, "src/gfxItems.ts"), "export const GFX = { items: [] };\n");
  return await import(pathToFileURL(join(dir, "src/fxState.ts")).href) as typeof import("../src/fxState.ts");
}

for (const plain of [false, true]) test(`fxFor preserves the film constants (plain = ${plain})`, { timeout: 20000 }, async t => {
  const state = await film(t, s => plain ? s.replace(/export const EFFECTS:[^]*?\n\];/, "export const EFFECTS = [];")
    .replace(/^export const BACKGROUND:.*$/m, "") : s, plain);
  const f = state.fxFor();
  assert.deepEqual(f.fx, state.FX);
  assert.deepEqual(f.labels, state.FX_LABELS);
  assert.deepEqual(f.windows, state.FX_WINDOWS);
  assert.equal(f.background, null);
  assert.equal(f.authored, plain ? 0 : 3);
  assert.equal(state.FX_CLOCK, !plain);
  assert.equal(state.EFFECTS_COUNT, plain ? 0 : 4);
});

const applied: Applied = { id: "old", before: { background: null, glow: 0.15 }, wrote: { background: { color: [1, 0, 0] }, glow: 0.5 } };
const next: FittedLook = { id: "new", name: "New", held: false, report: [], unset: [], cues: [{ kind: "snow", at: 1, grow: 2 }] };
const marked = (s: string) => s.replace("BACKGROUND: Background | null = null", "BACKGROUND: Background | null = { color: [1,0,0] }")
  .replace("export const EFFECTS: FxCue[] = [", 'export const EFFECTS: FxCue[] = [{ kind: "night", look: "old", at: 1, fall: 2 },');

test("replace and remove restore each written value, leaving the companion last", { timeout: 20000 }, async t => {
  const { fxFor } = await film(t, marked);
  const f = fxFor(next, applied);
  assert.equal(f.background, null);
  assert.equal(f.fx?.glow, 0.15);
  assert.deepEqual(f.fx?.items.map(it => it.kind), ["dissolve", "ripple", "pattern", "snow", "ripple"]);
  assert.equal(f.authored, 4);
  assert.match(f.labels.at(-1)!, /Hanging sign/);
  assert.match(f.report.join(" "), /ring.*glow/);
  assert.deepEqual(fxFor("none", applied).fx?.items.map(it => it.kind), ["dissolve", "ripple", "pattern", "ripple"]);
  assert.equal(fxFor({ ...next, glow: 0 }, applied).fx?.glow, 0);
  assert.equal(fxFor().fx?.items[0].kind, "night");
});

test("later edits survive and a second night is reported", { timeout: 20000 }, async t => {
  const { fxFor } = await film(t, s => marked(s).replace('[1,0,0]', '[0,1,0]').replace('look: "old", ', ''));
  const f = fxFor({ ...next, cues: [{ kind: "night", at: 3, fall: 2 }] }, applied);
  assert.deepEqual(f.background, { color: [0, 1, 0] });
  assert.equal(f.fx?.items.filter(x => x.kind === "night").length, 2);
  assert.match(f.report.join(" "), /night.*both/);
  assert.equal(fxFor({ ...next, background: null }, applied).background, null);
  assert.throws(() => fxFor({ ...next, cues: [{ kind: "snow", at: 1, grow: -2 }] }), /new.*effects\[0\].*grow/);
});

test("a mark before a morph identifies the entry to move", { timeout: 20000 }, async t => {
  const { fxFor } = await film(t, s => marked(s).replace('{ kind: "dissolve", at: 1, from: [-8.0, 0.0, 3.0], speed: 4, reach: 4, back: 7 }',
    '{ kind: "morph", at: 1, via: 0, to: 1, from: [0,0,0], mask: "radial", dur: 1 }'));
  assert.throws(() => fxFor("none"), /move EFFECTS\[0\].*morph.*EFFECTS\[1\]/i);
});

test("the Library exposes only effect controls", { timeout: 20000 }, () => {
  const effects = readSchema().Effects;
  for (const fields of effects.values()) assert.ok(!fields.some(f => f.name === "look"));
  assert.equal(effects.get("snow")?.find(f => f.name === "flakes")?.default, "26000");
});

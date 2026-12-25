import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { readLook } from "../../core/src/look.ts";
import { FIELD_CLASS } from "../../core/src/lookFields.ts";
import { levelState, readLevels, REPO } from "../../tutorial/lib/levels.mts";
import { writeFilm } from "../src/film.mts";
import { applyStatements, checkEffects, tutorialProject } from "./tutorialProject.mts";

const timeout = 180_000;
const TUTORIAL = resolve(REPO, "tutorial");
const { levels } = readLevels();
const pages = levels.filter(l => l.page && existsSync(resolve(TUTORIAL, l.page)))
  .map(level => ({ level, text: readFileSync(resolve(TUTORIAL, level.page!), "utf8") }));
const blocks = (text: string, kind: string) => [...text.matchAll(new RegExp("^```" + kind + "\\n([^]*?)^```$", "gm"))].map(m => m[1]);
const literal = (code: string) => new Function(`return (${code});`)() as unknown;

test("the start page and the snow level are ready on this checkout", { timeout }, () => {
  for (const id of ["start", "snow"]) assert.equal(levelState(levels.find(l => l.id === id)!), "ready", id);
});

for (const { level, text } of pages) {
  test(`${level.page}: every film line passes the film's checks and ends where the level says`, { timeout }, async t => {
    const dir = tutorialProject(t);
    const film = join(dir, "src/blocking.ts");
    const original = readFileSync(film, "utf8");
    let finished: unknown = [];
    for (const code of blocks(text, "ts")) {
      writeFileSync(film, original);
      applyStatements(dir, code);
      checkEffects(dir);
      const effects = /^export const EFFECTS: FxCue\[\] = ([^]*?);[^\n]*$/m.exec(code);
      if (effects) finished = literal(effects[1]);
    }
    if (level.effects) assert.deepEqual(finished, level.effects);
    if (level.look) {
      mkdirSync(join(dir, "src/looks"));
      copyFileSync(join(TUTORIAL, "looks", level.look + ".json"), join(dir, "src/looks", level.look + ".json"));
      const fits = blocks(text, "json").map(b => JSON.parse(b)).find(b => b.format === "splat-walkthrough-looks");
      assert.deepEqual(fits?.fits, { [level.look]: level.fit });
      writeFileSync(join(dir, "src/looks/looks.json"), JSON.stringify(fits));
      writeFileSync(film, original); // a look is tried on the film as it was
    }
    const doc = (await writeFilm(dir)).film;
    if (!level.look) return;
    assert.deepEqual(doc.looks?.map(l => [l.id, l.problem]), [[level.look, null]]);
    const cue = doc.looks![0].cues[0] as Record<string, unknown>;
    for (const [key, value] of Object.entries(level.effects?.[0] ?? {})) {
      if (key !== "sky" && key !== "stars") assert.deepEqual(cue[key], value, `the look and the film line differ in ${key}`);
    }
  });

  test(`${level.page}: its commands, fields and links are real`, { timeout }, () => {
    for (const command of text.match(/^(?:node|python) .*$/gm) ?? []) {
      const [, script] = command.match(/^\S+(?: -I)? (\S+)/)!;
      const file = [REPO, resolve(REPO, "core")].map(root => resolve(root, script)).find(existsSync);
      assert.ok(file, `no such script: ${script}`);
      const source = [file, resolve(dirname(file), "lib/start.mts")].filter(existsSync).map(f => readFileSync(f, "utf8")).join("\n");
      for (const flag of command.match(/ --[a-z-]+/g) ?? []) assert.ok(source.includes(flag.trim()), `${script} has no ${flag}`);
    }
    if (level.effects?.length) {
      const fields = Object.keys(FIELD_CLASS[level.effects[0].kind as keyof typeof FIELD_CLASS]);
      const rows = [...text.matchAll(/^\| `([^`]+)` \|/gm)].map(m => m[1]);
      assert.ok(rows.length >= 3, "a level names the numbers to change");
      for (const name of rows) assert.ok(fields.includes(name) || fields.some(f => f.startsWith(name + ".")), `no field ${name}`);
    }
    for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https:/.test(link)) assert.match(link, /^https:\/\/(superspl\.at|nodejs\.org|github\.com\/michaelrubloff)\//);
      else assert.ok(existsSync(resolve(TUTORIAL, link.split("#")[0])), `broken link ${link}`);
    }
  });

  test(`${level.page}: short, plain and about one place`, { timeout }, () => {
    const limit = level.id === "start" ? 6000 : 3500;
    assert.ok(text.length <= limit, `${text.length} characters, the limit is ${limit}`);
    assert.doesNotMatch(text, /\r|[A-Z]:[\\/]Users|\/Users\/|\/home\//);
    assert.doesNotMatch(text, /no[- ]install/i, "the start command needs Node, so it is one install");
    assert.match(text, /Queensboro Plaza/);
    if (level.id !== "start") for (const head of ["What you will make", "Before you start", "With your agent", "By hand", "What to look for", "If it looks wrong", "Go further"]) {
      assert.match(text, new RegExp(`^## ${head}$`, "m"));
    }
  });
}

test("the start page lists every level, and types no state that could go stale", { timeout }, () => {
  const text = pages.find(p => p.level.id === "start")!.text;
  for (const level of levels.slice(1)) assert.ok(text.includes(level.title.replace(/^Level (\d): (.*)$/, "| $1 | ")) , level.title);
  for (const level of levels.slice(1)) assert.ok(text.includes(level.teaches), level.teaches);
  assert.match(text, /start\.mjs --list/);
});

test("the tutorial's looks are valid look files", { timeout }, () => {
  for (const level of levels) if (level.look) {
    const look = readLook(JSON.parse(readFileSync(join(TUTORIAL, "looks", level.look + ".json"), "utf8")), level.look + ".json");
    assert.ok(look.note);
  }
});

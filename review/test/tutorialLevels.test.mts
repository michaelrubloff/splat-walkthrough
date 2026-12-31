import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { levelState, readLevels, REPO, type Level } from "../../tutorial/lib/levels.mts";
import { writeFilm } from "../src/film.mts";
import { removeTempProject, SLOW } from "./helpers.mts";
import { checkEffects, tutorialProject } from "./tutorialProject.mts";

const FILE = resolve(REPO, "tutorial/levels.json");
const raw = () => JSON.parse(readFileSync(FILE, "utf8"));

const tempRoot = (t: TestContext) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutorial-levels-")));
  t.after(() => removeTempProject(root));
  return root;
};
const put = (root: string, file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

test("the approved lessons are available in order, with unfinished levels left closed", SLOW, () => {
  const { scan, levels } = readLevels();
  assert.deepEqual(levels.map(l => l.id), ["start", "clouds", "repaint", "snow", "night"]);
  assert.equal(scan.splats, 10_911_308);
  assert.match(scan.license, /CC BY-NC/);
  assert.match(scan.page, /^https:\/\/superspl\.at\//);
  const state = Object.fromEntries(levels.map(l => [l.id, levelState(l)]));
  assert.deepEqual(state, {
    start: "ready", clouds: "needs-update", repaint: "needs-update", snow: "ready", night: "ready",
  });
});

test("a mistake in the level list is refused by name", SLOW, t => {
  const root = tempRoot(t);
  const cases: [RegExp, (d: ReturnType<typeof raw>) => void][] = [
    [/surprise/, d => { d.surprise = 1; }],
    [/scan\.extra/, d => { d.scan.extra = 1; }],
    [/levels\[1\]\.color/, d => { d.levels[1].color = "red"; }],
    [/levels\[2\]\.needs\[0\]\.why/, d => { d.levels[2].needs = [{ file: "a", has: "b", why: "c" }]; }],
    [/levels\[1\]\.id/, d => { d.levels[1].id = "start"; }],
    [/version/, d => { d.version = 2; }],
    [/scan\.splats/, d => { d.scan.splats = "many"; }],
    [/levels\[4\]\.held/, d => { d.levels[4].held = true; }],
    [/levels\[0\]\.needs\[0\]\.file/, d => { d.levels[0].needs = [{ file: "../outside", has: "x" }]; }],
  ];
  for (const [i, [message, change]] of cases.entries()) {
    const data = raw();
    change(data);
    const file = join(root, `levels-${i}.json`);
    writeFileSync(file, JSON.stringify(data));
    assert.throws(() => readLevels(file), message);
  }
});

test("a level is ready only with its feature, its page and no hold", SLOW, t => {
  const clouds: Level = { ...readLevels().levels[1], page: "1-clouds.md" };
  const without = tempRoot(t), withIt = tempRoot(t);
  const need = clouds.needs[0];
  put(without, need.file, "nothing here");
  put(without, "tutorial/1-clouds.md", "# Clouds");
  assert.equal(levelState(clouds, without), "needs-update");
  put(withIt, need.file, `  ${need.has} ...common },`);
  assert.equal(levelState(clouds, withIt), "needs-update", "its page is not there yet");
  put(withIt, "tutorial/1-clouds.md", "# Clouds");
  assert.equal(levelState(clouds, withIt), "ready");
  assert.equal(levelState({ ...clouds, page: null }, withIt), "needs-update");
  assert.equal(levelState({ ...clouds, held: "Its pictures are not approved yet." }, withIt), "held");
});

test("the tutorial film exports without its scan and lasts 10 to 12 seconds", SLOW, async t => {
  const dir = tutorialProject(t);
  const { film } = await writeFilm(dir);
  assert.equal(film.track.shape ?? "16:9", "16:9");
  assert.ok(film.timeline.durationS >= 10 && film.timeline.durationS <= 12, String(film.timeline.durationS));
  assert.ok(film.background && "sky" in film.background);
  assert.equal(film.track.fx, undefined);
  assert.equal(film.track.scene.scale, 1);
  assert.equal(film.stale.focus, null);
  assert.equal(film.track.focusSource, "subject points (tutorial)");
  assert.doesNotMatch(readFileSync(join(dir, "src/blocking.ts"), "utf8"), /\b(EYE_HEIGHT_M|PUPIL|AUTOFOCUS)\b/);
  assert.doesNotMatch(readFileSync(resolve(REPO, "tutorial/film/scene.json"), "utf8"), /"ply"|"sky"|[A-Za-z]:[\\/]/);
  checkEffects(dir);
});

test("only the tutorial's empty focus file is intentional", SLOW, async t => {
  const ordinary = tutorialProject(t);
  writeFileSync(join(ordinary, ".forked_from"), "engine: remotion\n");
  const measured = tutorialProject(t);
  put(measured, "src/generated/afdepth.json", JSON.stringify({ fps: 30, frames: 1, checksum: 0, depth: [5] }));
  for (const dir of [ordinary, measured]) {
    const { film } = await writeFilm(dir);
    assert.match(film.stale.focus ?? "", /afdepth\.json is stale .*run tools\/afdepth\.py/);
  }
});

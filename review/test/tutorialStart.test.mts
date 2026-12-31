import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { readLevels, REPO } from "../../tutorial/lib/levels.mts";
import { existingProject, makeProject, PROJECT_NAME } from "../../tutorial/lib/project.mts";
import { start, type Tools } from "../../tutorial/lib/start.mts";
import { SLOW, WAIT_MS } from "./helpers.mts";
import { checkEffects, tempFolder, TINY_SPLATS, tinyPly } from "./tutorialProject.mts";

function setup(t: TestContext, folder = tempFolder(t)) {
  const calls: string[] = [], lines: string[] = [];
  const tutorial = readLevels();
  const tools: Tools = {
    tutorial: { ...tutorial, scan: { ...tutorial.scan, splats: TINY_SPLATS } },
    installed: () => true,
    install: () => { calls.push("install"); return 0; },
    open: async args => { calls.push("open " + args.join("|")); return 0; },
    say: line => lines.push(line),
  };
  const scan = join(folder, "scan.ply");
  writeFileSync(scan, tinyPly());
  return { folder, scan, tools, calls, lines, text: () => lines.join("\n"), dest: join(folder, PROJECT_NAME) };
}

/** Every file with its size and time, to show that nothing changed. The linked package is left out. */
const snapshot = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile() && !e.parentPath.includes("node_modules"))
  .map(e => { const f = join(e.parentPath, e.name), s = statSync(f); return `${f} ${s.size} ${s.mtimeMs}`; }).sort();

test("Node 22.18, and 24 and newer, are accepted", SLOW, async () => {
  const { okNode } = await import(pathToFileURL(resolve(REPO, "tutorial/start.mjs")).href);
  for (const good of ["22.18.0", "22.24.0", "24.0.0", "25.1.0"]) assert.ok(okNode(good), good);
  for (const bad of ["18.20.0", "20.19.0", "22.17.1", "23.11.0"]) assert.ok(!okNode(bad), bad);
});

test("one command makes the project and opens the window on it", SLOW, async t => {
  const s = setup(t);
  assert.equal(await start(["--scan", s.scan, "--level", "start", "--port", "5123", "--no-open"], s.tools), 0);
  assert.deepEqual(s.calls, [`open serve|${s.dest}|--res|1080p|--port|5123|--no-open`]);
  assert.match(s.text(), /tutorial[\\/]README\.md/);
  assert.match(s.text(), /CC BY-NC/);
  const linked = statSync(join(s.dest, "public/scene.ply"), { bigint: true });
  const original = statSync(s.scan, { bigint: true });
  assert.deepEqual([linked.dev, linked.ino], [original.dev, original.ino], "the scan is a hard link");
  assert.equal(JSON.parse(readFileSync(join(s.dest, "src/scene.json"), "utf8")).ply, s.scan.replaceAll("\\", "/"));
  assert.match(checkEffects(s.dest), /no effects/);
  assert.deepEqual(readdirSync(s.folder).sort(), [PROJECT_NAME, "scan.ply"]);
});

test("moving from snow to night opens the lesson without changing the learner's project", SLOW, async t => {
  const s = setup(t);
  assert.equal(await start(["--scan", s.scan, "--level", "snow"], s.tools), 0);
  assert.match(s.text(), /tutorial[\\/]3-snow\.md/);
  const film = join(s.dest, "src/blocking.ts");
  writeFileSync(film, readFileSync(film, "utf8") + "// my edit\n");
  const before = snapshot(s.dest);
  s.lines.length = 0;
  assert.equal(await start(["--scan", s.scan, "--level", "night"], s.tools), 0);
  assert.match(s.text(), /tutorial[\\/]4-night\.md/);
  assert.deepEqual(snapshot(s.dest), before);
  assert.equal(s.calls.length, 2);
});

test("a folder with spaces, signs and other letters works", SLOW, async t => {
  const folder = join(tempFolder(t), "Meine Räume & 100% 街");
  mkdirSync(folder);
  const s = setup(t, folder);
  assert.equal(await start(["--scan", s.scan], s.tools), 0);
  checkEffects(s.dest);
});

test("without a scan it says where to get it and stops", SLOW, async t => {
  const s = setup(t);
  assert.equal(await start([], s.tools), 2);
  assert.match(s.text(), /superspl\.at/);
  assert.match(s.text(), /Source file/);
  assert.match(s.text(), /2\.7 GB/);
  assert.match(s.text(), /CC BY-NC/);
  assert.deepEqual(s.calls, []);
});

test("the list shows each level's state and opens nothing", SLOW, async t => {
  const s = setup(t);
  assert.equal(await start(["--list"], s.tools), 0);
  assert.match(s.text(), /clouds .*not built yet/);
  assert.match(s.text(), /repaint .*not built yet/);
  assert.match(s.text(), /snow .*: ready$/m);
  assert.match(s.text(), /night .*: ready$/m);
  assert.deepEqual(s.calls, []);
});

test("a held lesson still explains the hold and never makes a project", SLOW, async t => {
  const s = setup(t);
  s.tools.tutorial.levels.find(level => level.id === "night")!.held = "Waiting for new pictures.";
  assert.equal(await start(["--list"], s.tools), 0);
  assert.match(s.text(), /night .*not open yet.*Waiting for new pictures/);
  s.lines.length = 0;
  assert.equal(await start(["--scan", s.scan, "--level", "night"], s.tools), 2);
  assert.match(s.text(), /not open yet.*Waiting for new pictures/);
  assert.ok(!existsSync(s.dest));
  assert.deepEqual(s.calls, []);
});

test("each refusal names its reason and leaves nothing behind", SLOW, async t => {
  const s = setup(t);
  const file = (name: string, data: Buffer | string) => { const f = join(s.folder, name); writeFileSync(f, data); return f; };
  const compressed = tinyPly().toString("latin1").replace("property float x", "property uint packed_position");
  const cases: [RegExp, string[]][] = [
    [/no file/, ["--scan", join(s.folder, "missing.ply")]],
    [/is a folder/, ["--scan", s.folder]],
    [/not a PLY/, ["--scan", file("notes.txt", "hello")]],
    [/not a PLY/, ["--scan", file("empty.ply", "")]],
    [/holds 3 splats, not 2/, ["--scan", file("other.ply", tinyPly(3))]],
    [/compressed copy/, ["--scan", file("small.ply", Buffer.from(compressed, "latin1"))]],
    [/not complete/, ["--scan", file("cut.ply", tinyPly().subarray(0, -8))]],
    [/no folder/, ["--scan", s.scan, "--folder", join(s.folder, "nowhere")]],
    [/Unknown level/, ["--scan", s.scan, "--level", "rain"]],
    [/not built yet/, ["--scan", s.scan, "--level", "repaint"]],
    [/not built yet/, ["--scan", s.scan, "--level", "clouds"]],
    [/--port/, ["--scan", s.scan, "--port", "nine"]],
    [/Unknown option/, ["--scan", s.scan, "--download"]],
    [/--scan needs/, ["--scan"]],
  ];
  const before = readdirSync(s.folder).sort();
  for (const [message, args] of cases) {
    s.lines.length = 0;
    assert.equal(await start(args, s.tools), 2, args.join(" "));
    assert.match(s.text(), message);
  }
  assert.deepEqual(readdirSync(s.folder).sort(), before);
  assert.deepEqual(s.calls, []);
});

test("a folder that is not the tutorial's is left alone", SLOW, async t => {
  const s = setup(t);
  mkdirSync(s.dest);
  writeFileSync(join(s.dest, "mine.txt"), "mine");
  assert.equal(await start(["--scan", s.scan], s.tools), 2);
  assert.match(s.text(), /not the tutorial's folder/);
  assert.deepEqual(readdirSync(s.dest), ["mine.txt"]);
  assert.throws(() => makeProject({ scan: s.scan, folder: s.folder }), /already there/);
  assert.throws(() => existingProject(s.folder), /--folder/);
  assert.deepEqual(s.calls, []);
});

test("the packages are installed once, after the scan is checked, and a failure stops", SLOW, async t => {
  const s = setup(t);
  s.tools.installed = () => false;
  assert.equal(await start(["--scan", join(s.folder, "missing.ply")], s.tools), 2);
  assert.deepEqual(s.calls, []);
  s.tools.install = () => { s.calls.push("install"); return 1; };
  assert.equal(await start(["--scan", s.scan], s.tools), 1);
  assert.deepEqual(s.calls, ["install"]);
  assert.match(s.text(), /120 MB/);
  assert.ok(!existsSync(s.dest));
});

test("the command itself runs, from another folder", SLOW, t => {
  const r = spawnSync(process.execPath, [resolve(REPO, "tutorial/start.mjs"), "--list"], { cwd: tempFolder(t), encoding: "utf8", timeout: WAIT_MS });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Level 3: snow/);
  assert.match(r.stdout, /Level 4: night .*: ready$/m);
  assert.equal(r.stderr, "");
});

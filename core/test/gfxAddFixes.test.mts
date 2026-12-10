import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, pieceName, SENTINEL } from "../src/gfxAdd.ts";
import { pythonAdvice, pythonFor } from "../src/gfxAddPython.ts";

const timeout = { timeout: 10_000 };
const sheet = { name: "Station", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null } };

// The resolver's file system: a map of file -> text; a file is there when it is in the map.
function disk(files: Record<string, string>) {
  return { read: (file: string) => files[file], exists: (file: string) => Object.hasOwn(files, file) };
}

test("--python wins, then PYTHON", timeout, () => {
  const home = "/home/u";
  const { read, exists } = disk({
    [`${home}/.claude/skills/splat-walkthrough/projects.local.md`]: "venv: /home/u/splat-venv\n",
    "/home/u/splat-venv/bin/python": "",
  });
  assert.deepEqual(pythonFor("/opt/py/bin/python3", { PYTHON: "/usr/bin/python3" }, "linux", read, exists, home),
    { exe: "/opt/py/bin/python3", from: "--python" });
  assert.deepEqual(pythonFor(undefined, { PYTHON: "/usr/bin/python3" }, "linux", read, exists, home),
    { exe: "/usr/bin/python3", from: "PYTHON" });
  assert.equal(pythonFor(undefined, {}, "linux", read, exists, home).exe, "/home/u/splat-venv/bin/python");
  assert.deepEqual(parseArgs(["--python", "C:\\venv\\Scripts\\python.exe", "--at", "1,2", "--kind", "title"]).python,
    "C:\\venv\\Scripts\\python.exe");
  assert.equal(Object.hasOwn(parseArgs(["--at", "1,2", "--kind", "title"]), "python"), false);
  assert.throws(() => parseArgs(["--python"]), /--python needs a value/);
});

test("the venv: line of the skill the project was made from comes before the usual install place", timeout, () => {
  const home = "E:\\profile";
  const skill = "D:\\skills\\splat-walkthrough";
  const { read, exists } = disk({
    ".forked_from": `${skill}\\core\\\n2026-12-09T10:00:00\nengine: remotion\n`,
    [`${skill}\\projects.local.md`]: "# Local settings\n\ntts-venv: D:\\voice\nVENV: D:\\venvs\\splat\n",
    [`${home}\\.claude\\skills\\splat-walkthrough\\projects.local.md`]: "venv: C:\\other\n",
    "D:\\venvs\\splat\\Scripts\\python.exe": "",
    "C:\\other\\Scripts\\python.exe": "",
  });
  assert.deepEqual(pythonFor(undefined, {}, "win32", read, exists, home),
    { exe: "D:\\venvs\\splat\\Scripts\\python.exe", from: `the venv: line in ${skill}\\projects.local.md` });
});

test("without a skill in .forked_from the usual install place is read", timeout, () => {
  const home = "/home/mac";
  const md = `${home}/.claude/skills/splat-walkthrough/projects.local.md`;
  for (const forked of [undefined, "/home/mac/films/chambers-street\n", "\n"]) {
    const { read, exists } = disk({
      ...(forked === undefined ? {} : { ".forked_from": forked }),
      [md]: "# Local settings\nvenv:\nvenv: ~/splat-venv\n",
      "/home/mac/splat-venv/bin/python": "",
    });
    assert.deepEqual(pythonFor(undefined, {}, "darwin", read, exists, home),
      { exe: "/home/mac/splat-venv/bin/python", from: `the venv: line in ${md}` });
  }
});

test("tts-venv: is not the tools' venv, and a venv without its interpreter falls through to the PATH", timeout, () => {
  const home = "/home/u";
  const md = `${home}/.claude/skills/splat-walkthrough/projects.local.md`;
  const voiceOnly = disk({ [md]: "tts-venv: /home/u/voice\n  venv: /home/u/indented\n", "/home/u/voice/bin/python": "" });
  assert.deepEqual(pythonFor(undefined, {}, "linux", voiceOnly.read, voiceOnly.exists, home),
    { exe: "python3", from: "the PATH; no --python, PYTHON or venv: line" });
  const gone = disk({ [md]: "venv: /home/u/splat-venv\n" });
  const fallback = pythonFor(undefined, { PYTHON: "" }, "linux", gone.read, gone.exists, home);
  assert.equal(fallback.exe, "python3");
  assert.match(fallback.from, /venv: line in .*projects\.local\.md names \/home\/u\/splat-venv\/bin\/python, which does not exist/);
});

test("the venv's interpreter is Scripts\\python.exe on Windows and bin/python elsewhere", timeout, () => {
  const winMd = "E:\\profile\\.claude\\skills\\splat-walkthrough\\projects.local.md";
  const posixMd = "/home/u/.claude/skills/splat-walkthrough/projects.local.md";
  const both = disk({
    [winMd]: "venv: C:\\splat-venv\n", "C:\\splat-venv\\Scripts\\python.exe": "",
    [posixMd]: "venv: /srv/splat-venv\n", "/srv/splat-venv/bin/python": "",
  });
  assert.equal(pythonFor(undefined, {}, "win32", both.read, both.exists, "E:\\profile").exe, "C:\\splat-venv\\Scripts\\python.exe");
  assert.equal(pythonFor(undefined, {}, "linux", both.read, both.exists, "/home/u").exe, "/srv/splat-venv/bin/python");
  const windowsOnly = disk({ [posixMd]: "venv: /srv/splat-venv\n", "/srv/splat-venv/Scripts/python.exe": "" });
  assert.equal(pythonFor(undefined, {}, "linux", windowsOnly.read, windowsOnly.exists, "/home/u").exe, "python3");
});

test("on the PATH it is python3 off Windows (a stock Mac or Ubuntu has no python) and python on Windows", timeout, () => {
  const none = disk({});
  assert.equal(pythonFor(undefined, {}, "darwin", none.read, none.exists, "/Users/u").exe, "python3");
  assert.equal(pythonFor(undefined, {}, "linux", none.read, none.exists, "/home/u").exe, "python3");
  assert.equal(pythonFor(undefined, {}, "win32", none.read, none.exists, "E:\\profile").exe, "python");
});

test("the advice fits where the Python came from, with the setup command of the system", timeout, () => {
  const named = "Pass --python <the venv's python> (the venv: line in the skill's projects.local.md).";
  for (const platform of ["win32", "darwin", "linux"]) {
    assert.equal(pythonAdvice({ exe: "x", from: "--python" }, platform), named);
    assert.equal(pythonAdvice({ exe: "x", from: "PYTHON" }, platform), named);
  }
  const venv = { exe: "/home/u/splat-venv/bin/python", from: "the venv: line in /s/projects.local.md" };
  assert.equal(pythonAdvice(venv, "darwin"), "Run python3.12 tools/setup.py in the skill folder again (it installs "
    + "what the venv lacks, or says how to make it again), or pass --python <a Python with numpy, scipy and Pillow>.");
  assert.match(pythonAdvice(venv, "win32"), /^Run py -3\.12 tools\/setup\.py in the skill folder again /);
  const path = { exe: "python3", from: "the PATH; no --python, PYTHON or venv: line" };
  assert.equal(pythonAdvice(path, "linux"), "Run python3.12 tools/setup.py in the skill folder (it makes the venv "
    + "and writes the venv: line), or pass --python <a Python with numpy, scipy and Pillow>.");
  assert.match(pythonAdvice(path, "win32"), /^Run py -3\.12 tools\/setup\.py in the skill folder \(it makes /);
  const gone = { exe: "python3", from: "the PATH; the venv: line in /s/projects.local.md names /v/bin/python, which does not exist" };
  assert.equal(pythonAdvice(gone, "darwin"), pythonAdvice(path, "darwin"));
});

// The fake tools answer gfx-add's Python check and the two check steps, and record every other call.
const FIXTURE = String.raw`
  const fs = require("node:fs");
  const cp = require("node:child_process");
  cp.execFileSync = (exe, args) => {
    if (exe === "fixture-python" && args.join(" ") === "-I -c import numpy, scipy, PIL") return "";
    fs.appendFileSync("calls.jsonl", JSON.stringify([exe, ...args]) + "\n");
    if (args[1] !== "scripts/export-gfx.mts" && args[1] !== "tools/gfxcover.py") throw Error("Unexpected " + args[1]);
    if (args.includes("--projection")) {
      const { fps, frames, items } = JSON.parse(fs.readFileSync(args[3], "utf8"));
      const rows = Array.from({ length: frames }, (_, f) => [f / fps, 0]);
      fs.writeFileSync(args[5], JSON.stringify({ fps, step: 1, items: items.map(it => ({ ...it, rows })) }));
      return "";
    }
    const saved = JSON.parse(fs.readFileSync("tools/out/gfx/pieces.json", "utf8"));
    const items = Object.keys(saved).map(name => ({ name, kind: name.split("-").pop(), f0: 0, done: 6, f1: 20,
      inFrame: Array(20).fill(1), ground: false, rows: [] }));
    const focus = fs.existsSync("sharp-frames.json") && JSON.parse(fs.readFileSync("sharp-frames.json", "utf8"));
    if (focus) {
      const { first, end, frames, settle } = focus;
      for (const it of items) {
        const input = saved[it.name], t0 = input.set?.t0 ?? input.t0;
        Object.assign(it, { settle, done: Math.round((t0 + settle) * 30), f0: Math.round(t0 * 30),
          f1: Math.round((input.set?.until ?? frames / 30) * 30), sharpClearRuns: [[first, end]],
          caps: Array(frames).fill(28), blurPx: Array.from({ length: frames }, (_, f) => f >= first && f < end ? 0 : 8),
          inFrame: Array(frames).fill(1), rows: Array.from({ length: frames }, (_, f) => [f / 30, 0]) });
      }
    }
    if (args[1] === "tools/gfxcover.py") { fs.writeFileSync(args[3], JSON.stringify({ fps: 30, step: 8, items })); return ""; }
    const frames = focus ? focus.frames : 20;
    fs.writeFileSync("tools/out/gfx_projection.json", JSON.stringify({ fps: 30, frames, focus: Array(frames).fill(5), items }));
    return items.map(it => it.kind + ' "' + it.name + '": draws 0.00-0.20 s\n' +
      "  capitals about 28-30 px on a 1920x1080 frame while it can be read").join("\n");
  };
  cp.spawn = () => { throw Error("Unexpected stills"); };
  require("node:module").syncBuiltinESMExports();`;

// A project made from core/src and the Radix room fixture, as in gfxAdd.test.mts.
function project(t: TestContext) {
  const review = fileURLToPath(new URL("../../review/", import.meta.url));
  const root = mkdtempSync(join(review, ".gfx-add-fixes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const fixture = join(review, "test/fixtures/radix-room/src");
  cpSync(join(fixture, "generated"), join(root, "src/generated"), { recursive: true });
  copyFileSync(join(fixture, "scene.json"), join(root, "src/scene.json"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/gfx-add.mts", import.meta.url), join(root, "scripts/gfx-add.mts"));
  const write = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
  write("package.json", { name: "fixture", type: "module", dependencies: { remotion: "*" } });
  write("src/place.json", sheet);
  writeFileSync(join(root, "STATE.md"), "- Approved by the user: motion v3, script");
  writeFileSync(join(root, "tools-fixture.cjs"), FIXTURE);
  const { PYTHON: _, ...env } = process.env;
  const fake = { ...env, PYTHON: "fixture-python" };
  // With fake tools by default; `real` runs the actual Python check with `env` (no PYTHON).
  const run = (args: string[], options: { real?: boolean; env?: NodeJS.ProcessEnv } = {}) => spawnSync(process.execPath,
    [...(options.real ? [] : ["--require", "./tools-fixture.cjs"]), "scripts/gfx-add.mts", ...args],
    { cwd: root, encoding: "utf8", timeout: 20_000, env: options.env ?? (options.real ? env : fake) });
  const text = (file: string) => existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : undefined;
  const saved = () => JSON.parse(text("tools/out/gfx/pieces.json") ?? "{}");
  const calls = () => (text("calls.jsonl") ?? "").split("\n").filter(Boolean);
  return { root, run, text, saved, calls, write, env };
}

test("ordinary timing edits report a new fit and the printed focus edit keeps its checked geometry, including legacy blades", { timeout: 30_000 }, async t => {
  const { root, run, text, write, saved } = project(t);
  const name = "note1-blade", at = { u: 0, v: -1, y: 1.6 }, normal = { u: 0, v: 1 };
  const blade = { kind: "blade", name, at, normal, text: "Queens", w: 1.15, h: 0.5, out: 1.35, t0: 16.5 };
  const source = text("src/gfxItems.ts")!.replace(SENTINEL,
    `// gfx-add: begin ${name}\n    ${JSON.stringify(blade)},\n    // gfx-add: end ${name}\n    ${SENTINEL}`);
  writeFileSync(join(root, "src/gfxItems.ts"), source);
  mkdirSync(join(root, "tools/out/gfx"), { recursive: true });
  const viewer = { u: 35, v: 0, hFov: 70, read: 15 };
  write("tools/out/gfx/pieces.json", { [name]: { name, text: ["Queens"], t0: 16.5, anchor: at, ground: 0, viewer,
    wall: { at, normal, along: { u: 1, v: 0 }, top: 4, width: 2, ground: 0, rms: 0.01 } } });
  write("sharp-frames.json", { first: 60, end: 90, frames: 120, settle: 1.5 });
  const first = run(["--set", `${name}.t0=1.6`, "--no-stills"]);
  assert.equal(first.status, 0, first.stderr);
  const pair = /Sharp and clear .*? with (--set \S+ --set \S+)/.exec(first.stdout)?.[1];
  assert.ok(pair, first.stdout);
  assert.match(first.stdout, /current reading would choose .*--set note1-blade\./);
  const ordinary = run(["--set", `${name}.t0=0.5`, "--set", `${name}.until=3.1`, "--dry-run"]);
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.match(ordinary.stderr, /current reading would choose .*--set note1-blade\./);
  const wake = run(["--set", `${name}.wake={"within":100}`, "--dry-run"]);
  assert.equal(wake.status, 0, wake.stderr);
  assert.match(wake.stderr, /current reading would choose .*--set note1-blade\./);
  assert.match(wake.stdout, /w: 1\.15/);
  const edit = run([...pair.split(" "), "--no-stills"]);
  assert.equal(edit.status, 0, edit.stderr);
  assert.match(edit.stdout, /current reading would choose .*Kept the geometry used to verify the suggested focus window/);
  assert.doesNotMatch(edit.stdout, /To apply it, use|lacks 0\.5 s/);
  assert.equal(saved()[name].focusTiming, undefined);
  assert.deepEqual(saved()[name].viewer, viewer);
  const load = (file: string) => import(pathToFileURL(join(root, "src", file)).href);
  const { GFX } = await load("gfxItems.ts");
  assert.deepEqual(GFX.items.find((it: { name: string }) => it.name === name), { ...blade, t0: 0.5, until: 3 });
  const { faceOf } = await load("gfxPlan.ts");
  const probe = JSON.parse(text("tools/out/gfx/reading-probe.json")!).items[0];
  assert.deepEqual(probe.corners, faceOf(blade).corners);
  assert.deepEqual([probe.f0, probe.f1], [15, 90]);
});

test("a Python without numpy, scipy and Pillow stops gfx-add before anything is written", { timeout: 60_000 }, t => {
  const { root, run, text, env } = project(t);
  const first = run(["--at", "3,-1", "--kind", "title", "--text", "West", "--ground", "0", "--t0", "1", "--no-stills"]);
  assert.equal(first.status, 0, first.stderr);
  const items = text("src/gfxItems.ts"), pieces = text("tools/out/gfx/pieces.json");
  assert.ok(pieces?.includes("at1-title"));
  const missing = join(root, "no-such-python");
  const skill = join(root, "skill");
  const venv = join(root, "venv");
  const exe = process.platform === "win32" ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python");
  mkdirSync(join(exe, ".."), { recursive: true });
  writeFileSync(exe, "not a program");
  mkdirSync(skill);
  writeFileSync(join(skill, "projects.local.md"), `# Local settings\n\ntts-venv: ${root}\nvenv: ${venv}\n`);
  writeFileSync(join(root, ".forked_from"), `${join(skill, "core")}\n2026-12-09T10:00:00\nengine: remotion\n`);
  const add = ["--at", "1,2", "--kind", "title", "--text", "Hall", "--ground", "0"];
  const named = / Pass --python <the venv's python> \(the venv: line in the skill's projects\.local\.md\)\.$/;
  // The venv: line's interpreter is the one that failed: setup mends the venv, so the advice is not --python <it>.
  const setupAgain = / Run (py -3\.12|python3\.12) tools\/setup\.py in the skill folder again \(it installs what the venv lacks, or says how to make it again\), or pass --python <a Python with numpy, scipy and Pillow>\.$/;
  const cases: [string[], { real?: boolean; env?: NodeJS.ProcessEnv }, RegExp, RegExp][] = [
    [[...add, "--python", missing], { real: true }, /^Python .*no-such-python \(from --python\) was not found\. /, named],
    [[...add, "--no-stills"], { real: true, env: { ...env, PYTHON: process.execPath } },
      /^Python .* \(from PYTHON\) cannot import numpy, scipy and Pillow\. /, named],
    [[...add, "--dry-run"], { real: true }, /^Python .*venv.* \(from the venv: line in .*skill.projects\.local\.md\) could not be run \(\w+\)\. /, setupAgain],
    [["--set", "at1-title.cap=2"], { real: true }, /\(from the venv: line in /, setupAgain],
    [["--stills-only"], { real: true }, /\(from the venv: line in /, setupAgain],
  ];
  for (const [args, options, expected, advice] of cases) {
    const result = run(args, options);
    assert.equal(result.status, 1, result.stderr);
    const last = result.stderr.trim().split(/\r?\n/).at(-1)!;
    assert.match(last, expected);
    assert.match(last, advice);
    assert.equal(text("src/gfxItems.ts"), items);
    assert.equal(text("tools/out/gfx/pieces.json"), pieces);
    assert.equal(existsSync(join(root, "tools/out/gfx/sheet.jpg")), false);
  }
  // Without a venv: line (and no python on the PATH) the advice is the skill's setup.
  rmSync(join(root, ".forked_from"));
  const bare = join(root, "bare");
  mkdirSync(bare);
  const away = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(path|home|userprofile)$/i.test(key)));
  const result = run([...add, "--no-stills"], { real: true, env: { ...away, PATH: bare, HOME: bare, USERPROFILE: bare } });
  assert.equal(result.status, 1, result.stderr);
  const [onPath, setup] = process.platform === "win32" ? ["python", "py -3.12"] : ["python3", "python3.12"];
  assert.equal(result.stderr.trim().split(/\r?\n/).at(-1), `Python ${onPath} (from the PATH; no --python, PYTHON or venv: line) `
    + `was not found. Run ${setup} tools/setup.py in the skill folder (it makes the venv and writes the venv: line), `
    + "or pass --python <a Python with numpy, scipy and Pillow>.");
  assert.equal(text("tools/out/gfx/pieces.json"), pieces);
  const fields = run(["--fields", "title", "--python", missing], { real: true });
  assert.equal(fields.status, 0, fields.stderr);
});

test("the Python check comes before any measuring", { timeout: 60_000 }, t => {
  const { run, calls, env } = project(t);
  // Without --ground the title's ground is measured with vclear; the fake tools fail any Python but fixture-python.
  const result = run(["--at", "1,2", "--kind", "title", "--text", "Hall", "--no-stills"], { env: { ...env, PYTHON: "other-python" } });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls(), [JSON.stringify(["other-python", "-I", "-c", "import numpy, scipy, PIL"])]);
  assert.match(result.stderr.trim().split(/\r?\n/).at(-1)!, /^Python other-python \(from PYTHON\) cannot import numpy, scipy and Pillow\. /);
});

test("a piece without a note takes the lowest free at<N>-<kind>; a note piece keeps its name", timeout, () => {
  const taken = new Set(["at1-title", "at2-title", "at4-title", "at1-arrow", "note2-title"]);
  assert.equal(pieceName(undefined, "title", 0, taken), "at3-title");
  assert.equal(pieceName(undefined, "arrow", 0, taken), "at2-arrow");
  assert.equal(pieceName(undefined, "route", 0, taken), "at1-route");
  assert.equal(pieceName(2, "title", 0, taken), "note2-title");
  assert.equal(pieceName(undefined, "title", 1), "at2-title");
});

test("a later --at piece of the same kind gets the next free name instead of replacing the first", { timeout: 60_000 }, t => {
  const { root, run, text, saved } = project(t);
  const title = (at: string, words: string) => ["--at", at, "--kind", "title", "--text", words, "--ground", "0", "--t0", "1"];
  const first = run([...title("3,-1", "West"), "--no-stills"]);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(Object.keys(saved()), ["at1-title"]);
  const second = run([...title("1,2", "Hall"), "--no-stills"]);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(Object.keys(saved()), ["at1-title", "at2-title"]);
  assert.deepEqual(saved()["at1-title"].anchor, { u: 3, v: -1 });
  assert.deepEqual(saved()["at1-title"].text, ["West"]);
  const items = text("src/gfxItems.ts")!;
  for (const name of ["at1-title", "at2-title"]) assert.ok(items.includes(`// gfx-add: begin ${name}`), name);
  assert.match(items, /lines: \["West"\]/);
  assert.match(items, /lines: \["Hall"\]/);
  // A dry run names a batch as the real run does.
  const batch = [...title("0,1", "North"), ...title("0,2", "South")];
  const dry = run([...batch, "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /name: "at3-title"[\s\S]*name: "at4-title"/);
  assert.equal(text("src/gfxItems.ts"), items);
  const real = run([...batch, "--no-stills"]);
  assert.equal(real.status, 0, real.stderr);
  assert.deepEqual(Object.keys(saved()), ["at1-title", "at2-title", "at3-title", "at4-title"]);
  assert.deepEqual(saved()["at3-title"].text, ["North"]);
  // A hand-written item's name is taken too.
  writeFileSync(join(root, "src/gfxItems.ts"), text("src/gfxItems.ts")!.replace(SENTINEL,
    '{ kind: "title", name: "at5-title", t0: 0, at: {u:2,v:0}, faceToward:{u:0,v:0}, cap:30, base:-10, lines:["Hall"] },\n    ' + SENTINEL));
  const afterHand = run([...title("0,3", "East"), "--dry-run"]);
  assert.equal(afterHand.status, 0, afterHand.stderr);
  assert.match(afterHand.stdout, /name: "at6-title"/);
});

test("a film of several places is refused before anything is measured or written", { timeout: 60_000 }, t => {
  const { root, run, text, calls } = project(t);
  const add = ["--at", "3,-1", "--kind", "title", "--text", "West", "--ground", "0", "--t0", "1"];
  const first = run([...add, "--no-stills"]);
  assert.equal(first.status, 0, first.stderr);
  const items = text("src/gfxItems.ts"), pieces = text("tools/out/gfx/pieces.json"), made = calls().length;
  const scene = JSON.parse(text("src/scene.json")!);
  writeFileSync(join(root, "src/scene.json"), JSON.stringify({ ...scene, places: [{ ply: "public/platform.ply" }] }));
  for (const args of [add, [...add, "--dry-run"], ["--set", "at1-title.cap=2"], ["--stills-only"], ["--stills-only", "--dry-run"]]) {
    const result = run(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stderr.trim(), "graphics inside the scan are for a film of one capture: this film has several places");
    assert.equal(result.stdout, "");
    assert.equal(text("src/gfxItems.ts"), items);
    assert.equal(text("tools/out/gfx/pieces.json"), pieces);
    assert.equal(calls().length, made);
  }
  const fields = run(["--fields", "title"]);
  assert.equal(fields.status, 0, fields.stderr);
  // An empty places list is a film of one place, and a project without src/scene.json is not refused here.
  writeFileSync(join(root, "src/scene.json"), JSON.stringify({ ...scene, places: [] }));
  assert.equal(run([...add, "--dry-run"]).status, 0);
  rmSync(join(root, "src/scene.json"));
  assert.doesNotMatch(run([...add, "--dry-run"]).stderr, /several places/);
});

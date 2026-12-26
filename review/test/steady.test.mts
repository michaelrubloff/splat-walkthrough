import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { killProcessTreeSync } from "../src/renderRunner.mts";
import { SLOW, eventually, removeTempProject, stopTimeouts } from "./helpers.mts";

test("a test that runs out of time while its window is starting leaves nothing running and no temp folder", SLOW, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "steady-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "late.test.mts");
  const project = join(dir, "project");
  const exported = join(dir, "exported");
  // The window's first export takes 1.5 s, the test's limit is 0.5 s: the window comes up after the test has failed.
  writeFileSync(file, `
    import { test } from "node:test";
    import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { serve, stubPageBuild } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "helpers.mts")).href)};
    test("never ends", { timeout: 500 }, async (t) => {
      mkdirSync(${JSON.stringify(join(project, "src"))}, { recursive: true });
      writeFileSync(${JSON.stringify(join(project, "src/motion.ts"))}, "");
      await serve(t, { projectDir: ${JSON.stringify(project)}, open: false, pageBuild: stubPageBuild(),
        exportCommand: () => ({ command: process.execPath, args: ["-e",
          "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], ''), 1500)", ${JSON.stringify(exported)}] }),
      }, () => rmSync(${JSON.stringify(project)}, { recursive: true, force: true }));
      await new Promise(() => {});
    });
  `);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // or the child would report to this run instead of running its own
  const child = spawn(process.execPath, ["--test", "--test-reporter=tap", file], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  let late = false;
  // The whole tree: the runner's own test process is the one that would hang.
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    killProcessTreeSync(child.pid);
    child.kill("SIGKILL");
  };
  const timer = setTimeout(() => { late = true; stop(); }, 60_000);
  t.after(() => { clearTimeout(timer); stop(); });
  const code = await new Promise<number | null>((r) => child.once("close", r));
  clearTimeout(timer);
  assert.equal(late, false, `the run did not end by itself:\n${out}`);
  assert.equal(code, 1, out);
  assert.match(out, /test timed out after 500ms/);
  assert.ok(existsSync(exported), "the window was still starting when the test ran out of time");
  assert.equal(existsSync(project), false, "the project was removed once the window was closed");
});

test("eventually names what never came, and looks once more when its deadline passed between two looks", { timeout: 10_000 }, async () => {
  await assert.rejects(eventually("the moon", () => false, 30), /timed out after 30 ms waiting for the moon/);
  // Each look takes longer than the whole wait, as on a stalled machine; the second one finds it.
  let looks = 0;
  await eventually("the second look", async () => {
    await new Promise((r) => setTimeout(r, 40));
    return ++looks === 2;
  }, 10);
  assert.equal(looks, 2);
});

test("a timer started before the clock is stopped can still be cleared, and both functions come back", { timeout: 10_000 }, async (t) => {
  const real = [globalThis.setTimeout, globalThis.clearTimeout];
  const fired: string[] = [];
  const early = setTimeout(() => fired.push("early"), 20);
  stopTimeouts(t);
  clearTimeout(early);
  clearTimeout(setTimeout(() => fired.push("cleared"), 5));
  setTimeout(() => fired.push("late"), 5);
  const end = performance.now() + 60;
  while (performance.now() < end) await new Promise((r) => setImmediate(r));
  assert.deepEqual(fired, [], "the early timer was cleared, and the others wait for the test's clock");
  t.mock.timers.tick(5);
  assert.deepEqual(fired, ["late"]);
  t.mock.timers.reset();
  assert.deepEqual([globalThis.setTimeout, globalThis.clearTimeout], real);
});

test("a timer left over from an earlier stopped clock takes no timer of this one with it", { timeout: 10_000 }, async (t) => {
  let left: NodeJS.Timeout | undefined;
  await t.test("the earlier clock", (t) => {
    stopTimeouts(t);
    left = setTimeout(() => {}, 5);
  });
  await t.test("this clock", (t) => {
    stopTimeouts(t);
    const fired: string[] = [];
    setTimeout(() => fired.push("kept"), 5);
    clearTimeout(left);
    t.mock.timers.tick(5);
    assert.deepEqual(fired, ["kept"]);
  });
});

test("the clock is not stopped for a test that is already over", { timeout: 10_000 }, (t) => {
  const real = [globalThis.setTimeout, globalThis.clearTimeout];
  const over = { signal: AbortSignal.abort(), mock: t.mock } as unknown as TestContext;
  assert.throws(() => stopTimeouts(over), /the test is over/);
  assert.deepEqual([globalThis.setTimeout, globalThis.clearTimeout], real);
});

test("the stall aid keeps a process's thread busy without keeping the process alive", SLOW, async (t) => {
  const child = spawn(process.execPath, ["--import", pathToFileURL(join(import.meta.dirname, "stall.mjs")).href, "-e",
    "const t = performance.now(); setTimeout(() => console.log(performance.now() - t), 30)"],
    { env: { ...process.env, STALL_MS: "200" }, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { child.kill(); });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  assert.equal(await new Promise((r) => child.once("close", r)), 0);
  assert.ok(Number(out) >= 200, `a 30 ms timer took ${out.trim()} ms`);
});

test("a temp project is removed while a child of its closed window is still writing there", SLOW, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "steady-busy-"));
  mkdirSync(join(dir, "review/out"), { recursive: true });
  for (let i = 0; i < 300; i++) writeFileSync(join(dir, `review/out/${i}.json`), "");
  // As the film export writes: a temp file, then a rename. It ends when the folder is gone.
  const child = spawn(process.execPath, ["-e", `
    const { renameSync, writeFileSync } = require("node:fs");
    process.chdir(require("node:os").tmpdir());
    for (let i = 0; ; i++) {
      try {
        for (let k = 0; k < 20; k++) writeFileSync(process.argv[1] + "/film." + i + "." + k + ".tmp", "");
        for (let k = 0; k < 20; k++) renameSync(process.argv[1] + "/film." + i + "." + k + ".tmp", process.argv[1] + "/film" + k);
      } catch { process.exit(0); }
      if (i === 0) console.log("writing");
    }`, join(dir, "review/out")], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  const ended = new Promise((r) => child.once("exit", r));
  await new Promise((r) => child.stdout.once("data", r));
  removeTempProject(dir);
  assert.equal(existsSync(dir), false);
  await ended;
});

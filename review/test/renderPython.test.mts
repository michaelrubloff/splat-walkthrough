import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { FilmDoc } from "../src/film-types.ts";
import { childPath, renderPython, type RenderPythonDeps } from "../src/renderPython.mts";
import { createRenderRunner } from "../src/renderRunner.mts";
import type { MachineFacts, RenderState } from "../src/render-types.ts";

const bounded = { timeout: 15_000 };
const files = (map: Record<string, string>, existing: string[] = []): RenderPythonDeps => ({
  env: {}, home: "/Users/me",
  readText: (file) => map[file.replaceAll("\\", "/")],
  exists: (file) => existing.includes(file),
});
const USUAL = "/Users/me/.claude/skills/splat-walkthrough/projects.local.md";

test("Windows keeps the plain python and reads no file, whatever is set", bounded, () => {
  const never = () => { throw Error("a file was read"); };
  for (const env of [{}, { PYTHON: "C:/other/python.exe" }]) {
    assert.equal(renderPython("C:/film", "win32", { env, home: "C:/me", readText: never, exists: never }), "python");
  }
});

test("macOS and Linux use PYTHON, then the venv line, then python3", bounded, () => {
  for (const platform of ["darwin", "linux"]) {
    const line = { [USUAL]: "ffmpeg: /x\nvenv: ~/splat-venv\n" };
    const venv = "/Users/me/splat-venv/bin/python";
    assert.equal(renderPython("/film", platform, { ...files(line, [venv]), env: { PYTHON: "/opt/py" } }), "/opt/py");
    assert.equal(renderPython("/film", platform, files(line, [venv])), venv);
    assert.equal(renderPython("/film", platform, files(line)), "python3", "a venv that is gone");
    assert.equal(renderPython("/film", platform, files({})), "python3");
  }
});

test(".forked_from is read in the project, not in the server's own folder", bounded, (t) => {
  const root = mkdtempSync(join(tmpdir(), "render-python-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".forked_from"), "/skill/core\n");
  const asked: string[] = [];
  const venv = "/v/bin/python";
  const disk = files({ "/skill/projects.local.md": "venv: /v" }, [venv]);
  const forked = join(root, ".forked_from").replaceAll("\\", "/");
  const deps = { ...disk, readText: (file: string) => {
    asked.push(file.replaceAll("\\", "/"));
    return asked.at(-1) === forked ? "/skill/core\n" : disk.readText!(file);
  } };
  assert.equal(renderPython(root, "darwin", deps), venv);
  assert.equal(asked[0], forked);
  // The default reader finds the real file too, and an unreadable one is no error.
  assert.equal(renderPython(root, "darwin", { env: {}, home: join(root, "nobody") }), "python3");
});

test("childPath appends Homebrew's folders on macOS only, once, after the user's own", bounded, () => {
  for (const platform of ["win32", "linux"]) {
    for (const path of [undefined, "", "/usr/bin:/bin"]) assert.equal(childPath(platform, path), path);
  }
  assert.equal(childPath("darwin", "/usr/bin:/bin"), "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
  assert.equal(childPath("darwin", "/usr/local/bin:/usr/bin"), "/usr/local/bin:/usr/bin:/opt/homebrew/bin");
  const full = "/opt/homebrew/bin:/usr/local/bin:/usr/bin";
  assert.equal(childPath("darwin", full), full);
  for (const path of [undefined, ""]) {
    // A PATH of only the two would hide /usr/bin, which the system uses when there is none.
    assert.equal(childPath("darwin", path), "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin");
  }
});

type Engine = "remotion" | "hyperframes" | "playcanvas";
const film = (engine: Engine) => ({
  project: { name: "demo", engine }, move: "walk",
  track: { fps: 30, frameCount: 30, shape: "16:9", frames: [] },
  timeline: { fps: 30, frames: 30, durationS: 1, rows: [] }, drafts: [],
  looks: [{ id: "dusk", name: "Dusk" }],
}) as unknown as FilmDoc;
const machine = (platform: string): MachineFacts => ({
  platform,
  gpu: { index: null, gpuCount: null, name: null, memoryTotalMiB: null, memoryUsedMiB: null, memoryFreeMiB: null,
    unified: false, source: "unknown" },
  systemMemoryTotalMiB: null, systemMemoryFreeMiB: null, cpuCores: 8, diskFreeMiB: null,
});

function rig(t: { after: (fn: () => void) => void }, platform: string, python: RenderPythonDeps) {
  const dir = mkdtempSync(join(tmpdir(), "render-python-run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "tools"));
  mkdirSync(join(dir, "public"));
  writeFileSync(join(dir, "tools/prio.py"), "");
  const spawned: { command: string; options: SpawnOptions; child: EventEmitter }[] = [];
  const states: RenderState[] = [];
  const runner = createRenderRunner(dir, (state) => states.push(state), {
    platform, python, getMachineFacts: async () => machine(platform), sampleGpuUsedMiB: async () => null,
    spawn: (command, _args, options) => {
      const child = Object.assign(new EventEmitter(), { pid: 0, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
      spawned.push({ command, options, child });
      return child as unknown as ChildProcess;
    },
  });
  return { dir, runner, spawned, states };
}

test("every choice, engine and look runs with the resolved Python", bounded, async (t) => {
  const venv = "/v/bin/python";
  const python = files({ [USUAL]: "venv: /v" }, [venv]);
  for (const engine of ["remotion", "hyperframes", "playcanvas"] as const) {
    for (const [platform, want] of [["darwin", venv], ["win32", "python"]] as const) {
      const { runner } = rig(t, platform, python);
      for (const look of [undefined, "dusk"]) {
        const plan = await runner.plan(film(engine), look);
        assert.deepEqual(plan.choices.map((c) => c.command?.command), [want, want, want], `${engine} ${platform} ${look}`);
      }
    }
  }
});

test("the render's spawn options gain a PATH on macOS only when it changes, and nothing on Windows", bounded, async (t) => {
  const start = async (platform: string, path: string) => {
    const { runner, spawned } = rig(t, platform, { ...files({}), env: { PATH: path, KEEP: "1" } });
    const res = await runner.start(film("playcanvas"), "preview", true);
    assert.equal(res.ok, true);
    spawned[0].child.emit("close", 1);
    return spawned[0].options;
  };
  assert.deepEqual(Object.keys(await start("win32", "C:/x")).sort(), ["cwd", "detached", "stdio", "windowsHide"]);
  assert.equal("env" in await start("darwin", "/opt/homebrew/bin:/usr/local/bin"), false);
  assert.deepEqual((await start("darwin", "/usr/bin")).env, { PATH: "/usr/bin:/opt/homebrew/bin:/usr/local/bin", KEEP: "1" });
});

test("a missing guard interpreter gives advice even without prio", bounded, async t => {
  const { dir, runner, spawned, states } = rig(t, "win32", files({}));
  rmSync(join(dir, "tools/prio.py"));
  await runner.start(film("remotion"), "preview", true);
  assert.notEqual(spawned[0].command, "python");
  spawned[0].child.emit("error", Object.assign(Error("spawn python ENOENT"), { code:"ENOENT", path:"python" }));
  const last = states.at(-1)!;
  assert.ok(last.status === "failed");
  assert.match(last.message, /Could not start Python/);
});

test("a Python that cannot start says what to do for that system", bounded, async (t) => {
  for (const [platform, env, want] of [
    ["darwin", {}, /python3\.12 tools\/setup\.py/], ["win32", {}, /INSTALL-windows\.md/],
    ["linux", { PYTHON: "/gone" }, /PYTHON/],
  ] as const) {
    const { runner, spawned, states } = rig(t, platform, { ...files({}), env });
    await runner.start(film("playcanvas"), "preview", true);
    spawned[0].child.emit("error", Object.assign(Error("spawn python ENOENT"), { code: "ENOENT" }));
    const last = states.at(-1)!;
    assert.equal(last.status, "failed");
    assert.match(last.status === "failed" ? last.message : "", want);
    assert.doesNotMatch(last.status === "failed" ? last.message : "", /--python/, "the window takes no such flag");
  }
});

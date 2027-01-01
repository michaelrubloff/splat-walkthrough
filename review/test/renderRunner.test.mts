import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import type { FilmDoc } from "../src/film-types.ts";
import { loadRenderHistory } from "../src/renderPlan.mts";
import { createRenderRunner, GPU_SAMPLE_INTERVAL_MS, guardedRender } from "../src/renderRunner.mts";
import type { MachineFacts, RenderState } from "../src/render-types.ts";
import { eventually, missingPython } from "./helpers.mts";

const makeProject = (): { dir: string; film: FilmDoc } => {
  const parent = mkdtempSync(join(tmpdir(), "render-runner-"));
  const dir = join(parent, "demo-film");
  mkdirSync(join(dir, "public"), { recursive: true });
  mkdirSync(join(dir, "tools"), { recursive: true });
  writeFileSync(join(dir, "remotion.config.ts"), "Config.setConcurrency(1);\n", "utf8");
  writeFileSync(join(dir, "tools", "prio.py"), "# prio stub\n", "utf8");
  writeFileSync(
    join(dir, "public", "scene.ply"),
    "ply\nformat binary_little_endian 1.0\nelement vertex 100000\nproperty float x\nend_header\n",
    "latin1",
  );
  const film: FilmDoc = {
    format: "splat-walkthrough-film",
    version: 1,
    conventions: "",
    project: { name: "demo-film", engine: "remotion" },
    track: {
      format: "splat-walkthrough-track",
      version: 1,
      source: "this project",
      conventions: "",
      fps: 30,
      frameCount: 300,
      shape: "16:9",
      size: [1920, 1080],
      checksum: 0,
      focusSource: "center autofocus",
      camera: {
        hFov: 64,
        readout: 0.015,
        exposure: 0.008,
        rsCorrection: 0.85,
        k1: 0.02,
        ca: 0.002,
        bloom: 0.05,
        sharpen: 0.15,
        shading: 0.1,
        noise: 0.012,
        supersample: 1.25,
        overscanDeg: 4,
        focusBand: 0.15,
      },
      qTab: { count: 16, t0: 0, t1: 0.015 },
      scene: {
        scale: 1,
        flipX: false,
        rot: [0, 0, 0],
        floor: 0,
        position: [0, 0, 0],
        quat: [0, 0, 0, 1],
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      },
      frames: [],
    },
    move: "walk",
    background: null,
    supports: { background: false },
    room: { C: [0, 0], A: [1, 0], N: [0, 1] },
    perFrame: [],
    route: { curve: "catmull-rom-centripetal", waypoints: [] },
    subjects: [],
    steps: [],
    timeline: { fps: 30, frames: 300, durationS: 10, rows: [] },
    stale: { focus: null, exposure: null, sound: null },
    sound: null,
    engineKey: "test-engine-key",
    compileKey: "test-engine-key",
    viewKey: "test-view",
    sceneKey: "test-scene",
    fxKey: "test-fx",
    walkKey: "test-walk",
    scanStamps: {},
    drafts: [],
  };
  return { dir, film };
};

const MACHINE: MachineFacts = {
  platform: "win32",
  gpu: {
    index: 0,
    gpuCount: 1,
    name: "NVIDIA RTX 6000 Ada Generation",
    memoryTotalMiB: 49140,
    memoryUsedMiB: 5000,
    memoryFreeMiB: 44140,
    unified: false,
    source: "nvidia-smi",
  },
  systemMemoryTotalMiB: 131072,
  systemMemoryFreeMiB: 98304,
  cpuCores: 24,
  diskFreeMiB: 500_000,
};

test("GPU_SAMPLE_INTERVAL_MS defaults to 500 ms", () => {
  assert.equal(GPU_SAMPLE_INTERVAL_MS, 500);
});

test("Review refuses another live reservation and starts once released", { timeout: 50_000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "private queue "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lock = join(root, "gpu", "lock.json");
  const python = process.platform === "win32" ? "python" : "python3";
  const missing = missingPython(python);
  if (missing) return t.skip(missing);
  const env = { ...process.env, SPLAT_GPU_LOCK: lock, SPLAT_GPU_MIN_FREE_MIB: "0" };
  const [exe, ...args] = guardedRender(python, root, process.execPath,
    ["-e", "console.log(process.argv[1])", "two words"], join(root, "output.mp4"));
  assert.ok(args.includes("--warn-low-memory"));
  const call = () => spawnSync(exe, args, { env, encoding: "utf8", timeout: 15000, windowsHide: true });
  mkdirSync(join(root, "gpu"));
  writeFileSync(lock, JSON.stringify({ name: "another render", pid: process.pid, processStart: "unknown", token: "busy" }));
  const refused = call();
  assert.equal(refused.status, 75, refused.stderr);
  assert.match(refused.stderr, /GPU is in use by another render/);
  rmSync(lock);
  const accepted = call();
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.deepEqual(accepted.stdout.trim().split(/\r?\n/), ["[gpulock] output reserved", "two words"]);
  writeFileSync(join(root, "output.raw.mp4"), "prior bytes");
  assert.equal(call().status, 75);
});

test("a forced start rechecks a substituted preview copy and reports why it refused", async t => {
  const { dir, film } = makeProject();
  const runner = createRenderRunner(dir, () => {}, {
    getMachineFacts: async () => MACHINE,
    sampleGpuUsedMiB: async () => null,
    spawn: () => assert.fail("a preview copy cannot start the renderer"),
  });
  t.after(async () => { await runner.close(); rmSync(resolve(dir, ".."), { recursive: true, force: true }); });
  assert.equal((await runner.plan(film)).disabledReason, null);
  writeFileSync(join(dir, "public/scene.ply"), [
    "ply", "format binary_little_endian 1.0", "comment splat-walkthrough preview copy, not for final renders",
    "element vertex 20", "end_header", "",
  ].join("\n"));
  const result = await runner.start(film, "final", true);
  assert.ok(!result.ok);
  assert.equal(result.status, 400);
  assert.match(result.error, /scene\.ply.*reduced preview copy/i);
  assert.equal(result.error, (await runner.plan(film)).disabledReason);
});

test("GPU memory sampler skips ticks while a previous sample is in flight and resumes after errors", { timeout: 15_000 }, async (t) => {
  const { dir, film } = makeProject();
  const states: RenderState[] = [];
  let childRef: (EventEmitter & { pid: number; stdout: PassThrough; stderr: PassThrough; kill: () => boolean }) | null =
    null;

  let callNum = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let releaseSlowSample: (() => void) | null = null;

  const runner = createRenderRunner(
    dir,
    (st) => {
      states.push(st);
    },
    {
      getMachineFacts: async () => MACHINE,
      gpuSampleIntervalMs: 15,
      sampleGpuUsedMiB: () => {
        callNum += 1;
        if (callNum === 1) {
          return Promise.resolve(5000); // baseline
        }
        if (callNum === 2) {
          // Slow sample: stays pending across multiple interval ticks
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          return new Promise<number | null>((res) => {
            releaseSlowSample = () => {
              inFlight -= 1;
              res(7400); // +2400 MiB
            };
          });
        }
        if (callNum === 3) {
          // Synchronous throw must not wedge the sampler
          throw new Error("transient probe error");
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return Promise.resolve(8200).finally(() => {
          inFlight -= 1;
        }); // +3200 MiB
      },
      spawn: () => {
        const ee = new EventEmitter() as EventEmitter & {
          pid: number;
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        ee.pid = 43210;
        ee.stdout = new PassThrough();
        ee.stderr = new PassThrough();
        ee.kill = () => true;
        childRef = ee;
        return ee as unknown as ChildProcess;
      },
      killProcessTree: async (child) => {
        child.emit("close", 1);
      },
    },
  );

  t.after(async () => {
    await runner.close();
    rmSync(resolve(dir, ".."), { recursive: true, force: true });
  });

  // The test moves the sampler's clock itself: 15 ms, then one turn of the event loop for the sample to settle.
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const turn = () => new Promise((r) => setImmediate(r));
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) {
      t.mock.timers.tick(15);
      await turn();
    }
  };
  const started = await runner.start(film, "preview", false);
    assert.equal(started.ok, true);

    await ticks(6); // while call #2 is blocked
    assert.equal(callNum, 2, "ticks while previous sample is pending must be skipped");
    assert.equal(maxInFlight, 1, "at most one GPU sample may be in flight at once");

    // Release slow sample, then let call #3 (sync throw) and call #4 (+3200 MiB) run.
    releaseSlowSample!();
    await turn();
    await ticks(2);
    assert.equal(callNum, 4, "sampling resumes after the slow sample and the error, one call a tick");
    assert.equal(maxInFlight, 1, "GPU samples must never overlap");

    const outAbs = resolve(dir, "review", "out", "preview_v1.mp4");
    writeFileSync(outAbs, Buffer.alloc(1024, 1));
    childRef!.emit("close", 0);
    t.mock.timers.reset();
    await eventually("the render to be done", () => states.some((s) => s.status === "done"));

    const done = states.find((s) => s.status === "done");
    assert.ok(done && done.status === "done");
    assert.equal(done.peakGpuMemoryMiB, 3200);
});

test("low memory reaches the panel before progress and survives a long log and failure", { timeout: 15_000 }, async t => {
  const { dir, film } = makeProject();
  const states: RenderState[] = [];
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const runner = createRenderRunner(dir, state => states.push(state), {
    spawn: () => child as unknown as ChildProcess,
    killProcessTree: async () => { child.emit("close", 1); },
    getMachineFacts: async () => MACHINE, sampleGpuUsedMiB: async () => null,
  });
  t.after(async () => { await runner.close(); rmSync(resolve(dir, ".."), { recursive: true, force: true }); });
  assert.ok((await runner.start(film, "preview", false)).ok);
  const warning = "Low graphics memory. 3,100 MiB free and this scan may need about 6,200 MiB.";
  child.stdout.write("[gpulock] warn");
  child.stdout.write("ing " + warning + "\r\n[gpulock] output reserved\n");
  const panel = states.at(-1);
  assert.ok(panel?.status === "running" && panel.warning === warning && panel.frame === 0);
  child.stdout.write("log\n".repeat(30) + "Rendered 10/300\n");
  const running = runner.state();
  assert.ok(running.status === "running" && running.frame === 10 && running.warning === warning);
  child.emit("close", 7);
  const failed = runner.state();
  assert.ok(failed.status === "failed");
  assert.equal(failed.message, "Render exited with code 7. " + warning);
  assert.doesNotMatch(failed.lastLines.join(" "), /gpulock|Low graphics memory/);
});

const lookFilm = (film: FilmDoc): FilmDoc => ({ ...film, looks: [{ id: "blue", name: "Blue", cues: [], background: null,
  fxKey: "blue", repaintKey: null, report: [], problem: null }] });
const LOOK_LINES = { metering: "look: metering", rendering: "look: rendering" };

test("a look's metering pass does not count as film progress or skew the time left", { timeout: 15_000 }, async (t) => {
  const { dir, film } = makeProject();
  const child = Object.assign(new EventEmitter(), { pid: 4, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  let now = 1_000_000;
  const runner = createRenderRunner(dir, () => {}, {
    spawn: (() => child as unknown as ChildProcess) as never,
    killProcessTree: async () => { child.emit("close", 1); },
    getMachineFacts: async () => MACHINE, sampleGpuUsedMiB: async () => null, now: () => now,
  });
  t.after(async () => { await runner.close(); rmSync(resolve(dir, ".."), { recursive: true, force: true }); });
  assert.equal((await runner.start(lookFilm(film), "final", false, "blue")).ok, true);
  const say = async (line: string) => { child.stdout.write(line + "\n"); await new Promise(r => setImmediate(r)); };
  const running = () => runner.state() as Extract<RenderState, { status: "running" }>;
  await say(LOOK_LINES.metering);
  await say("Rendered 300/300");
  assert.equal(running().frame, 0);
  now += 100_000;
  await say(LOOK_LINES.rendering);
  now += 10_000;
  await say("Rendered 100/300");
  assert.equal(running().frame, 100);
  assert.equal(running().elapsedSeconds, 110);
  assert.equal(running().etaSeconds, 20);
});

test("a finished look render is recorded as the look's, with the engine's own exit status on failure", { timeout: 15_000 }, async (t) => {
  const { dir, film } = makeProject();
  const make = () => Object.assign(new EventEmitter(), { pid: 5, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  let child = make();
  const runner = createRenderRunner(dir, () => {}, {
    spawn: (() => (child = make()) as unknown as ChildProcess) as never,
    killProcessTree: async () => { child.emit("close", 1); },
    getMachineFacts: async () => MACHINE, sampleGpuUsedMiB: async () => null,
  });
  t.after(async () => { await runner.close(); rmSync(resolve(dir, ".."), { recursive: true, force: true }); });
  const started = await runner.start(lookFilm(film), "final", false, "blue");
  assert.ok(started.ok && started.state.status === "running");
  writeFileSync(join(dir, started.state.outputFile), "movie");
  child.emit("close", 0);
  assert.equal(runner.state().status, "done");
  assert.equal(loadRenderHistory(dir)[0].look, "blue");
  runner.dismiss();
  assert.ok((await runner.start(lookFilm(film), "final", false, "blue")).ok);
  child.stdout.write("the page stopped\n");
  await new Promise(r => setImmediate(r));
  child.emit("close", 7);
  const failed = runner.state();
  assert.ok(failed.status === "failed");
  assert.equal(failed.exitCode, 7);
  assert.deepEqual(failed.lastLines, ["the page stopped"]);
  runner.dismiss();
  const plain = await runner.start(film, "final", false);
  assert.ok(plain.ok && plain.state.status === "running");
  writeFileSync(join(dir, plain.state.outputFile), "movie");
  child.emit("close", 0);
  assert.equal("look" in loadRenderHistory(dir)[1], false);
});

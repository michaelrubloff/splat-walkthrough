import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { promisify } from "node:util";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import type { FilmDoc } from "../src/film-types.ts";
import { loadRenderHistory } from "../src/renderPlan.mts";
import { killProcessTree, spawnRevealCommand } from "../src/renderRunner.mts";
import type { MachineFacts, RenderPlan, RenderState } from "../src/render-types.ts";
import { createRenderView } from "../src/page/renderView.ts";
import { starter as example } from "./exampleRoute.mts";
import { pageFunctions } from "./pageFunctions.mts";
import { filmForLaunch, previewPlacement, previewPose } from "../src/page/earlyTimeline.ts";
import { progressLine } from "../src/page/progress.ts";
import { isStarterScene, previewFloor } from "../src/progress.mts";
import { renderPython } from "../src/renderPython.mts";
import { RADIX_FIXTURE, SLOW, WAIT_MS, eventually, missingPython, removeTempProject, serve, stubPageBuild, tempProject } from "./helpers.mts";

const TEST_TIMEOUT = SLOW;

const fetchT = (url: string, init?: RequestInit): Promise<Response> =>
  fetch(url, { ...init, signal: AbortSignal.timeout(WAIT_MS) });

type FakeChild = EventEmitter & {
  pid: number;
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  kill: () => boolean;
};

const createFakeChild = (pid = 42424): FakeChild => {
  const ee = new EventEmitter() as FakeChild;
  ee.pid = pid;
  ee.stdout = new PassThrough();
  ee.stderr = new PassThrough();
  ee.killed = false;
  ee.kill = () => {
    ee.killed = true;
    return true;
  };
  return ee;
};

type SseStream = {
  next: (
    predicate: (ev: Record<string, unknown>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
  close: () => void;
};

const connectSse = (url: string): Promise<SseStream> =>
  new Promise((resolveStream, rejectStream) => {
    const parsed = new URL(url);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname + parsed.search,
        method: "GET",
      },
      (res) => {
        if (res.statusCode !== 200) {
          rejectStream(new Error(`SSE failed with status ${res.statusCode}`));
          return;
        }
        const events: Record<string, unknown>[] = [];
        const waiters: Array<{
          predicate: (ev: Record<string, unknown>) => boolean;
          resolve: (ev: Record<string, unknown>) => void;
        }> = [];
        let buf = "";

        const deliver = (ev: Record<string, unknown>): void => {
          const idx = waiters.findIndex((w) => w.predicate(ev));
          if (idx >= 0) {
            const [w] = waiters.splice(idx, 1);
            w.resolve(ev);
          } else {
            events.push(ev);
          }
        };

        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          let split = buf.indexOf("\n\n");
          while (split >= 0) {
            const block = buf.slice(0, split);
            buf = buf.slice(split + 2);
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith("data:")) {
                try {
                  deliver(JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
                } catch {
                  // ignore malformed lines
                }
              }
            }
            split = buf.indexOf("\n\n");
          }
        });

        resolveStream({
          next: (predicate, timeoutMs = WAIT_MS) => {
            const existingIdx = events.findIndex(predicate);
            if (existingIdx >= 0) {
              return Promise.resolve(events.splice(existingIdx, 1)[0]);
            }
            return new Promise((resEv, rejEv) => {
              const entry = {
                predicate,
                resolve: (ev: Record<string, unknown>) => {
                  clearTimeout(timer);
                  resEv(ev);
                },
              };
              const timer = setTimeout(() => {
                const i = waiters.indexOf(entry);
                if (i >= 0) waiters.splice(i, 1);
                rejEv(new Error("timed out waiting for SSE event"));
              }, timeoutMs);
              waiters.push(entry);
            });
          },
          close: () => {
            req.destroy();
            res.destroy();
          },
        });
      },
    );
    req.on("error", rejectStream);
    req.end();
  });

const makeMinimalProject = (opts?: {
  engine?: FilmDoc["project"]["engine"];
  hasPrio?: boolean;
  stale?: FilmDoc["stale"];
  folderName?: string;
}): { dir: string; exportCommand: (projectDir: string) => { command: string; args: string[] } } => {
  const engine = opts?.engine ?? "remotion";
  const folderName = opts?.folderName ?? "demo-film";
  const parent = mkdtempSync(join(tmpdir(), "render-srv-"));
  const dir = join(parent, folderName);
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "public"), { recursive: true });
  mkdirSync(join(dir, "tools"), { recursive: true });
  mkdirSync(join(dir, "review", "out"), { recursive: true });

  writeFileSync(join(dir, "src", "motion.ts"), "export const FPS = 30;\n", "utf8");
  writeFileSync(
    join(dir, "src", "phone.ts"),
    [
      "export const createEngine = async () => ({",
      "  renderer: { domElement: document.createElement('canvas'), dispose() {}, forceContextLoss() {} },",
      "  glRenderer: 'fake', softwareGpu: false, spark: { update: async () => {} },",
      "  scene: {}, refCam: {}, cam: {}, clear: 0, noDof: false, sortGaveUp: 0,",
      "});",
      "export const getEngine = createEngine;",
      "export const renderFrame = async () => {};",
    ].join("\n"),
    "utf8",
  );
  if (engine === "remotion") {
    writeFileSync(join(dir, "remotion.config.ts"), "Config.setConcurrency(1);\n", "utf8");
  }
  if (opts?.hasPrio !== false) {
    writeFileSync(join(dir, "tools", "prio.py"), "# prio stub\n", "utf8");
  }
  writeFileSync(
    join(dir, "public", "scene.ply"),
    "ply\nformat binary_little_endian 1.0\nelement vertex 3000000\nproperty float x\nend_header\n",
    "latin1",
  );

  const filmDoc: FilmDoc = {
    format: "splat-walkthrough-film",
    version: 1,
    conventions: "",
    project: { name: folderName, engine },
    track: {
      format: "splat-walkthrough-track",
      version: 1,
      source: "this project",
      conventions: "",
      fps: 30,
      frameCount: 600,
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
    timeline: { fps: 30, frames: 600, durationS: 20, rows: [] },
    stale: opts?.stale ?? { focus: null, exposure: null, sound: null },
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

  const filmFile = join(dir, "review", "out", "film.json");
  const filmJsonStr = JSON.stringify(filmDoc);
  writeFileSync(filmFile, filmJsonStr, "utf8");

  return {
    dir,
    exportCommand: (projectDir: string) => ({
      command: process.execPath,
      args: [
        "-e",
        `const fs=require('node:fs'),p=require('node:path');const f=p.join(${JSON.stringify(projectDir)},'review','out','film.json');fs.mkdirSync(p.dirname(f),{recursive:true});fs.writeFileSync(f,${JSON.stringify(filmJsonStr)});`,
      ],
    }),
  };
};

test("a pre-save build cannot unlock rendering when the saved shape export fails", TEST_TIMEOUT, async (t) => {
  const { dir, exportCommand } = makeMinimalProject();
  const blocking = join(dir, "src/blocking.ts");
  writeFileSync(blocking, 'export const SHAPE = "16:9";');
  writeFileSync(join(dir, "src/phone.ts"), 'export const ENGINE_KIND = "radix";');
  let builds = 0, exports = 0;
  let recover = false;
  const recovered = JSON.parse(readFileSync(join(dir, "review/out/film.json"), "utf8")) as FilmDoc;
  recovered.track.shape = "9:16";
  recovered.track.size = [1080, 1920];
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  t.after(() => finish()); // before the window closes: its close waits for the held build
  const server = await serve(t, {
    projectDir: dir, open: false,
    pageBuild: { rebuild: async () => {
      const n = ++builds;
      if (n === 2) await held;
      return { hash: String(n), js: new Uint8Array(), report: { arrow: false, holds: [] } };
    }, dispose: async () => {} },
    exportCommand: root => {
      if (++exports <= 2) return exportCommand(root);
      const script = recover
        ? "require('node:fs').writeFileSync(process.argv[1], process.argv[2])"
        : "process.exit(1)";
      return { command: process.execPath, args: ["-e", script, join(root, "review/out/film.json"), JSON.stringify(recovered)] };
    },
    renderDeps: {
      getMachineFacts: async () => GOOD_MACHINE,
      spawn: () => createFakeChild() as unknown as ChildProcess,
      killProcessTree: async child => { child.emit("close", 1); },
    },
  }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));
  const post = (route: string, body: object) => fetchT(server.url + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    writeFileSync(blocking, 'export const SHAPE = "16:9"; // source edit');
    await eventually("the build of the source edit", () => builds === 2);
    const save = post("/api/shape", { shape: "9:16" });
    try {
      await eventually("the shape to be written", () => readFileSync(blocking, "utf8").includes('"9:16"'));
    } finally {
      finish();
      assert.equal((await save).status, 500);
    }
    const render = await post("/api/render", { choice: "preview" });
    assert.equal(render.status, 409);
    assert.match((await render.json()).error, /film export/);
    recover = true;
    writeFileSync(blocking, 'export const SHAPE = "9:16"; // repaired source');
    await eventually("the film in its new shape", async () => (await (await fetchT(server.url + "/api/film")).json()).track.shape === "9:16");
    assert.equal((await post("/api/render", { choice: "preview" })).status, 202);
  } finally {
    finish();
    await server.close();
    rmSync(resolve(dir, ".."), { recursive: true, force: true });
  }
});

const GOOD_MACHINE: MachineFacts = {
  platform: "win32",
  gpu: {
    index: 1,
    gpuCount: 2,
    name: "NVIDIA RTX 6000 Ada Generation",
    memoryTotalMiB: 49140,
    memoryUsedMiB: 5140,
    memoryFreeMiB: 44000,
    unified: false,
    source: "nvidia-smi",
  },
  systemMemoryTotalMiB: 131072,
  systemMemoryFreeMiB: 98304,
  cpuCores: 24,
  diskFreeMiB: 500_000,
};

test(
  "render routes: two renders in a row with dismiss, history-backed second plan, multi-GPU index, SSE, 409, and reveal",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({
      engine: "remotion",
      hasPrio: true,
      stale: {
        focus: "manual focus",
        exposure: null,
        sound: "sound was built for an earlier walk (tools/out/timeline.json duration differs)",
      },
    });
    const spawned: { command: string; args: string[]; child: FakeChild }[] = [];
    const revealedPaths: string[] = [];
    const sampledGpuIndices: (number | undefined)[] = [];
    let gpuUsed = 5000;
    let sse: SseStream | null = null;

    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      renderDeps: {
        getMachineFacts: async () => GOOD_MACHINE,
        sampleGpuUsedMiB: async (gpuIndex?: number) => {
          sampledGpuIndices.push(gpuIndex);
          return gpuUsed;
        },
        gpuSampleIntervalMs: 30,
        revealFile: (filePath) => {
          revealedPaths.push(filePath);
        },
        spawn: (command: string, args: string[], _opts: SpawnOptions) => {
          const child = createFakeChild(1000 + spawned.length);
          spawned.push({ command, args, child });
          return child as unknown as ChildProcess;
        },
        killProcessTree: async (child) => {
          (child as unknown as FakeChild).kill();
          child.emit("close", 1);
        },
      },
    }, () => {
      sse?.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    });

    try {
      sse = await connectSse(s.url + "/api/events");
      const pageJsRes = await fetchT(s.url + "/page.js");
      assert.equal(pageJsRes.status, 200);
      const pageHtml = await (await fetchT(s.url + "/app")).text();
      assert.match(pageHtml, /id="btn-render"/);

      // GET /api/render/plan (whole seconds in time estimates)
      const planRes = await fetchT(s.url + "/api/render/plan");
      assert.equal(planRes.status, 200);
      const plan = (await planRes.json()) as RenderPlan;
      assert.equal(plan.engine, "remotion");
      assert.equal(plan.disabledReason, null);
      assert.equal(plan.splatCount, 3_000_000);
      assert.equal(plan.stale.focus, "manual focus");
      assert.equal(plan.choices.length, 3);
      assert.equal(plan.choices[0].outputFile, "review/out/preview_v1.mp4");
      assert.equal(plan.choices[1].outputFile, "out/demo-film_master_v1.mp4");
      assert.equal(plan.choices[2].outputFile, "out/demo-film_v1_master_4k.mp4");
      assert.equal(plan.choices[1].time.source, "rule-of-thumb");
      assert.equal(Number.isInteger(plan.choices[1].time.expectedSeconds), true);

      // GET /api/render starts idle
      const idleRes = (await (await fetchT(s.url + "/api/render")).json()) as RenderState;
      assert.equal(idleRes.status, "idle");

      // Reveal before any render finishes -> 404
      const earlyReveal = await fetchT(s.url + "/api/render/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "/etc/passwd" }),
      });
      assert.equal(earlyReveal.status, 404);

      // Content-Type and Origin checks enforced
      const badCt = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ choice: "final" }),
      });
      assert.equal(badCt.status, 415);

      const badOrigin = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://evil.example" },
        body: JSON.stringify({ choice: "final" }),
      });
      assert.equal(badOrigin.status, 403);

      // Render 1: start final
      const runningEvPromise = sse.next(
        (ev) => ev.type === "render" && (ev.state as RenderState).status === "running",
      );
      const startRes = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "final" }),
      });
      assert.equal(startRes.status, 202);
      assert.equal(spawned.length, 1);
      assert.equal(spawned[0].command, "python");
      assert.deepEqual(spawned[0].args, [
        "-I",
        "tools/prio.py",
        "--",
        "npx",
        "remotion",
        "render",
        "Walkthrough",
        "out/demo-film_master_v1.mp4",
        "--props=tools/props_noaudio.json",
        "--codec=h264",
        "--crf=12",
        "--image-format=png",
      ]);
      await runningEvPromise;

      // Dismiss while running -> 409
      const dismissWhileRunning = await fetchT(s.url + "/api/render/dismiss", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(dismissWhileRunning.status, 409);

      // Second start while running -> 409 plain sentence
      const conflict = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(conflict.status, 409);
      const conflictBody = (await conflict.json()) as { error: string };
      assert.match(conflictBody.error, /already running/i);

      // Simulate GPU peak on card index 1 and progress output
      gpuUsed = 7400; // +2400 MiB above 5000 baseline
      const sampled = sampledGpuIndices.length;
      // The second new sample starts once the first one is counted.
      await eventually("two samples at the peak", () => sampledGpuIndices.length >= sampled + 2);
      assert.equal(sampledGpuIndices.every((idx) => idx === 1), true);

      const progressEvPromise = sse.next(
        (ev) =>
          ev.type === "render" &&
          (ev.state as RenderState).status === "running" &&
          ((ev.state as Extract<RenderState, { status: "running" }>).frame ?? 0) >= 300,
      );
      spawned[0].child.stdout.write("Rendered 300/600, time remaining: 10s\r");
      const progEv = await progressEvPromise;
      assert.equal((progEv.state as Extract<RenderState, { status: "running" }>).frame, 300);

      // Finish render 1 cleanly
      const outAbs1 = resolve(dir, "out", "demo-film_master_v1.mp4");
      writeFileSync(outAbs1, Buffer.alloc(1024 * 64, 1));
      const doneEvPromise = sse.next(
        (ev) => ev.type === "render" && (ev.state as RenderState).status === "done",
      );
      spawned[0].child.emit("close", 0);
      const doneEv = await doneEvPromise;
      const doneState1 = doneEv.state as Extract<RenderState, { status: "done" }>;
      assert.equal(doneState1.outputFile, "out/demo-film_master_v1.mp4");
      assert.equal(doneState1.outputPath, outAbs1);
      assert.equal(doneState1.peakGpuMemoryMiB, 2400);
      assert.equal(Number.isInteger(doneState1.elapsedSeconds), true);

      // Reveal opens last finished file and ignores request path
      const revealRes = await fetchT(s.url + "/api/render/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "C:/Windows/System32" }),
      });
      assert.equal(revealRes.status, 200);
      assert.deepEqual(revealedPaths, [outAbs1]);

      // Dismiss returns server state to idle so the panel can show choices again
      const dismissRes = await fetchT(s.url + "/api/render/dismiss", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(dismissRes.status, 200);
      assert.deepEqual(await dismissRes.json(), { status: "idle" });
      assert.deepEqual(await (await fetchT(s.url + "/api/render")).json(), { status: "idle" });

      // Plan for Render 2 uses Render 1's history (same-choice + measured GPU + v2)
      const plan2 = (await (await fetchT(s.url + "/api/render/plan")).json()) as RenderPlan;
      assert.equal(plan2.choices[1].outputFile, "out/demo-film_master_v2.mp4");
      assert.equal(plan2.choices[1].time.source, "same-choice");
      assert.equal(plan2.choices[1].memory.gpuSource, "measured");
      assert.equal(plan2.choices[1].memory.gpuMiB, 2400);
      assert.equal(plan2.choices[2].time.source, "scaled");

      // Render 2: start final again in the same session and finish as v2
      const startRes2 = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "final" }),
      });
      assert.equal(startRes2.status, 202);
      assert.equal(spawned.length, 2);
      assert.ok(spawned[1].args.includes("out/demo-film_master_v2.mp4"));

      const outAbs2 = resolve(dir, "out", "demo-film_master_v2.mp4");
      writeFileSync(outAbs2, Buffer.alloc(1024 * 64, 2));
      const doneEvPromise2 = sse.next(
        (ev) =>
          ev.type === "render" &&
          (ev.state as RenderState).status === "done" &&
          (ev.state as Extract<RenderState, { status: "done" }>).outputFile ===
            "out/demo-film_master_v2.mp4",
      );
      spawned[1].child.emit("close", 0);
      await doneEvPromise2;

      const history = loadRenderHistory(dir);
      assert.equal(history.length, 2);
      assert.equal(history[1].outputFile, "out/demo-film_master_v2.mp4");
    } finally {
      sse?.close();
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test(
  "DELETE /api/render kills the process tree, cleans partial files, and handles start/close races safely",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({ engine: "hyperframes" });
    const spawned: FakeChild[] = [];
    let killedPid: number | undefined;
    let releaseSlowMachine: (() => void) | null = null;
    let slowFirstPlan = true;
    let deletes = 0;
    const onRequest = (message: unknown) => {
      if ((message as { request: IncomingMessage }).request.method === "DELETE") deletes += 1;
    };
    subscribe("http.server.request.start", onRequest);
    t.after(() => {
      unsubscribe("http.server.request.start", onRequest);
      releaseSlowMachine?.(); // before the window closes: its close waits for the held start
    });

    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => {
          if (slowFirstPlan) {
            slowFirstPlan = false;
            await new Promise<void>((res) => {
              releaseSlowMachine = res;
            });
          }
          return GOOD_MACHINE;
        },
        sampleGpuUsedMiB: async () => null,
        cancelWaitMs: 50,
        spawn: () => {
          const child = createFakeChild(55555);
          spawned.push(child);
          return child as unknown as ChildProcess;
        },
        killProcessTree: async (child) => {
          killedPid = child.pid;
          (child as unknown as FakeChild).kill();
          // Intentionally do NOT emit close immediately so we can test the lingering-process race.
        },
      },
    }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));

    try {
      // Race (a): DELETE arrives while start() is still awaiting machine facts -> must abort before spawning
      const startPromise = fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      await eventually("the start to ask for the machine's facts", () => releaseSlowMachine !== null);
      const cancelDuringStartPromise = fetchT(s.url + "/api/render", { method: "DELETE" });
      // The server hands a request to its route in the same turn as this sign of it.
      await eventually("the DELETE to arrive", () => deletes === 1);
      releaseSlowMachine!();

      const [startAborted, cancelDuringStart] = await Promise.all([
        startPromise,
        cancelDuringStartPromise,
      ]);
      assert.equal(startAborted.status, 409);
      assert.equal(cancelDuringStart.status, 200);
      assert.equal(spawned.length, 0);

      // Start a real (fake) job now
      const startRes = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(startRes.status, 202);
      assert.equal(spawned.length, 1);

      const partialOut = resolve(dir, "review", "out", "preview_v1.mp4");
      const partialRaw = resolve(dir, "review", "out", "preview_v1.raw.mp4");
      writeFileSync(partialOut, "half-written");
      writeFileSync(partialRaw, "half-written-raw");

      // Race (b): DELETE returns while child has not closed yet -> job stays active (canceling) and blocks new start
      const delRes = await fetchT(s.url + "/api/render", { method: "DELETE" });
      assert.equal(delRes.status, 200);
      assert.equal(killedPid, 55555);
      const stillCanceling = (await delRes.json()) as RenderState;
      assert.equal(stillCanceling.status, "running");
      if (stillCanceling.status === "running") {
        assert.equal(stillCanceling.canceling, true);
      }
      const blockedWhileStopping = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(blockedWhileStopping.status, 409);

      // Once child actually closes, state becomes idle and partial files are gone
      spawned[0].emit("close", 1);
      await eventually("the closed render to leave the window idle", async () => ((await (await fetchT(s.url + "/api/render")).json()) as RenderState).status === "idle");
      const afterClose = (await (await fetchT(s.url + "/api/render")).json()) as RenderState;
      assert.equal(afterClose.status, "idle");
      assert.equal(existsSync(partialOut), false);
      assert.equal(existsSync(partialRaw), false);
      assert.equal(loadRenderHistory(dir).length, 0);
    } finally {
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test(
  "failed render removes partial output, exposes last 20 lines, and not_enough requires force: true",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({ engine: "playcanvas" });
    const spawned: FakeChild[] = [];

    const tinyDiskMachine: MachineFacts = {
      ...GOOD_MACHINE,
      diskFreeMiB: 10,
    };

    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => tinyDiskMachine,
        sampleGpuUsedMiB: async () => null,
        spawn: () => {
          const child = createFakeChild(66666);
          spawned.push(child);
          return child as unknown as ChildProcess;
        },
        killProcessTree: async (child) => {
          child.emit("close", 1);
        },
      },
    }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));

    try {
      const blocked = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(blocked.status, 409);

      const forced = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview", force: true }),
      });
      assert.equal(forced.status, 202);
      assert.equal(spawned.length, 1);

      const shapeDuringRender = await fetchT(s.url + "/api/shape", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ shape: "9:16" }),
      });
      assert.equal(shapeDuringRender.status, 409);

      // Simulate a partial output left behind when the render crashes mid-stitch
      const partialOut = resolve(dir, "review", "out", "preview_v1.mp4");
      writeFileSync(partialOut, "partial-mp4");

      for (let i = 1; i <= 30; i++) {
        spawned[0].stderr.write(`error line ${i}\n`);
      }
      spawned[0].emit("close", 1);
      await eventually("the render to be reported as failed", async () => ((await (await fetchT(s.url + "/api/render")).json()) as RenderState).status === "failed");

      assert.equal(existsSync(partialOut), false);
      const st = (await (await fetchT(s.url + "/api/render")).json()) as RenderState;
      assert.equal(st.status, "failed");
      if (st.status === "failed") {
        assert.equal(st.exitCode, 1);
        assert.equal(st.lastLines.length, 20);
        assert.equal(st.lastLines[0], "error line 11");
        assert.equal(st.lastLines[19], "error line 30");
      }
    } finally {
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test(
  "unknown engine disables render in plan and rejects POST /api/render with 400",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({ engine: "unknown" });
    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => GOOD_MACHINE,
      },
    }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));
    try {
      const plan = (await (await fetchT(s.url + "/api/render/plan")).json()) as RenderPlan;
      assert.equal(plan.engine, "unknown");
      assert.ok(plan.disabledReason && plan.disabledReason.length > 0);
      const startRes = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(startRes.status, 400);
    } finally {
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test(
  "Windows npx without tools/prio.py refuses arguments containing cmd.exe metacharacters",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({
      engine: "remotion",
      hasPrio: false,
      folderName: "demo&calc",
    });
    let spawnedCount = 0;
    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        platform: "win32",
        getMachineFacts: async () => GOOD_MACHINE,
        spawn: () => {
          spawnedCount += 1;
          return createFakeChild(12345) as unknown as ChildProcess;
        },
      },
    }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));
    try {
      const res = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "final" }),
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /shell character/i);
      assert.equal(spawnedCount, 0);
    } finally {
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test(
  "spawnRevealCommand handles missing executable with a plain error instead of crashing",
  TEST_TIMEOUT,
  async () => {
    await assert.rejects(
      () => spawnRevealCommand("nonexistent-file-browser-binary-xyz-12345", ["."]),
      /Could not open the folder:.*was not found\./,
    );
  },
);

test(
  "server close terminates an active render process tree and removes partial output",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({ engine: "remotion" });
    let killedOnClose = false;

    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => GOOD_MACHINE,
        sampleGpuUsedMiB: async () => null,
        spawn: () => createFakeChild(77777) as unknown as ChildProcess,
        killProcessTree: async (child) => {
          killedOnClose = true;
          child.emit("close", 1);
        },
      },
    }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));

    try {
      const res = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(res.status, 202);
      const partial = resolve(dir, "review", "out", "preview_v1.mp4");
      writeFileSync(partial, "partial");

      await s.close();
      assert.equal(killedOnClose, true);
      assert.equal(existsSync(partial), false);
    } finally {
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test(
  "HyperFrames render reads live frame progress from tools/out/hf_render.log",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({ engine: "hyperframes" });
    const logDir = resolve(dir, "tools", "out");
    mkdirSync(logDir, { recursive: true });
    const spawned: FakeChild[] = [];
    let sse: SseStream | null = null;
    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => GOOD_MACHINE,
        sampleGpuUsedMiB: async () => null,
        hfLogPollMs: 25,
        spawn: () => {
          const child = createFakeChild(88888);
          spawned.push(child);
          return child as unknown as ChildProcess;
        },
        killProcessTree: async (child) => {
          child.emit("close", 1);
        },
      },
    }, () => {
      sse?.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    });

    try {
      sse = await connectSse(s.url + "/api/events");
      const startRes = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "final" }),
      });
      assert.equal(startRes.status, 202);

      const progressPromise = sse.next(
        (ev) =>
          ev.type === "render" &&
          (ev.state as RenderState).status === "running" &&
          ((ev.state as Extract<RenderState, { status: "running" }>).frame ?? 0) >= 300,
      );
      writeFileSync(
        resolve(logDir, "hf_render.log"),
        "[splat] gl renderer: ANGLE (NVIDIA)\n[splat] drawn 300 (walk frame 299), sorts that did not settle: 0\n",
        "utf8",
      );
      const ev = await progressPromise;
      assert.equal((ev.state as Extract<RenderState, { status: "running" }>).frame, 300);

      spawned[0].emit("close", 1);
      await eventually("the closed render to be reported as failed", async () => ((await (await fetchT(s.url + "/api/render")).json()) as RenderState).status === "failed");
    } finally {
      sse?.close();
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== "ESRCH";
  }
};

test(
  "real killProcessTree terminates both a parent Node process and its sleeping child process",
  TEST_TIMEOUT,
  async (t) => {
    const script = [
      "const { spawn } = require('node:child_process');",
      "const kid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {",
      "  stdio: 'ignore',",
      "  detached: process.platform !== 'win32',",
      "});",
      "console.log('PIDS ' + process.pid + ' ' + kid.pid);",
      "setTimeout(() => {}, 60000);",
    ].join("\n");

    const parent = spawn(process.execPath, ["-e", script], {
      stdio: ["ignore", "pipe", "ignore"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    let parentPid: number | null = parent.pid ?? null;
    let childPid: number | null = null;
    const forceCleanupPid = (pid: number | null): void => {
      if (!pid || pid <= 0) return;
      if (process.platform !== "win32") {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    };
    t.after(() => {
      parent.stdout?.destroy();
      forceCleanupPid(childPid);
      forceCleanupPid(parentPid);
    });

    try {
      const pids = await new Promise<{ parentPid: number; childPid: number }>((res, rej) => {
        let out = "";
        const timer = setTimeout(() => rej(new Error("timed out waiting for child PIDs")), WAIT_MS);
        parent.stdout.setEncoding("utf8");
        parent.stdout.on("data", (chunk: string) => {
          out += chunk;
          const m = /PIDS (\d+) (\d+)/.exec(out);
          if (m) {
            clearTimeout(timer);
            res({ parentPid: Number(m[1]), childPid: Number(m[2]) });
          }
        });
        parent.once("error", (err) => {
          clearTimeout(timer);
          rej(err);
        });
      });
      parentPid = pids.parentPid;
      childPid = pids.childPid;

      assert.equal(isPidAlive(parentPid), true);
      assert.equal(isPidAlive(childPid), true);

      await killProcessTree(parent, { graceMs: 250 });

      // Poll briefly for OS process table cleanup
      await eventually("both processes to be gone", () => !isPidAlive(pids.parentPid) && !isPidAlive(pids.childPid));

      assert.equal(isPidAlive(parentPid), false, `parent pid ${parentPid} should be dead`);
      assert.equal(isPidAlive(childPid), false, `child pid ${childPid} should be dead`);
    } finally {
      parent.stdout?.destroy();
      forceCleanupPid(childPid);
      forceCleanupPid(parentPid);
    }
  },
);

test(
  "cancel finalizes on exit even if close never arrives, and gives up with a warning after cancelTimeoutMs",
  TEST_TIMEOUT,
  async (t) => {
    const { dir, exportCommand } = makeMinimalProject({ engine: "remotion" });
    const spawned: FakeChild[] = [];
    let mode: "exit-only" | "hung" = "exit-only";
    let sse: SseStream | null = null;
    const s = await serve(t, {
      projectDir: dir,
      res: "preview",
      open: false,
      exportCommand,
      pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => GOOD_MACHINE,
        sampleGpuUsedMiB: async () => null,
        exitFinalizeDelayMs: 25,
        // Case 1 must end by its `exit` (40 ms), never by this one; case 2 waits it out.
        cancelTimeoutMs: 3_000,
        spawn: () => {
          const child = createFakeChild(66000 + spawned.length);
          spawned.push(child);
          return child as unknown as ChildProcess;
        },
        killProcessTree: async (child) => {
          if (mode === "exit-only") {
            // Simulate a grandchild holding stdio open: `exit` fires, `close` never does.
            setTimeout(() => child.emit("exit", 1), 15);
          }
          // In "hung" mode, neither `exit` nor `close` ever fires.
        },
      },
    }, () => {
      sse?.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    });

    try {
      sse = await connectSse(s.url + "/api/events");

      // Case 1: `exit` without `close` still finalizes to clean idle
      const start1 = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(start1.status, 202);
      const partial1 = resolve(dir, "review", "out", "preview_v1.mp4");
      writeFileSync(partial1, "partial-1");

      const idle1Promise = sse.next(
        (ev) => ev.type === "render" && (ev.state as RenderState).status === "idle",
      );
      const cancel1 = await fetchT(s.url + "/api/render", {
        method: "DELETE",
      });
      assert.equal(cancel1.status, 200);
      const idle1 = (await idle1Promise).state as Extract<RenderState, { status: "idle" }>;
      assert.equal(idle1.status, "idle");
      assert.equal(idle1.warning, undefined);
      assert.equal(existsSync(partial1), false);

      // Case 2: neither `exit` nor `close` fires -> cancelTimeoutMs forces idle with warning
      mode = "hung";
      const start2 = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(start2.status, 202);
      const partial2 = resolve(dir, "review", "out", "preview_v1.mp4");
      writeFileSync(partial2, "partial-2");

      const idle2Promise = sse.next(
        (ev) => ev.type === "render" && (ev.state as RenderState).status === "idle",
      );
      const cancel2 = await fetchT(s.url + "/api/render", {
        method: "DELETE",
      });
      assert.equal(cancel2.status, 200);
      const idle2 = (await idle2Promise).state as Extract<RenderState, { status: "idle" }>;
      assert.equal(idle2.status, "idle");
      assert.ok(idle2.warning && /still be running/i.test(idle2.warning), `unexpected warning: ${idle2.warning}`);
      assert.equal(existsSync(partial2), false);

      // Dismiss clears the idle warning
      const dismissRes = await fetchT(s.url + "/api/render/dismiss", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(dismissRes.status, 200);
      const dismissed = (await dismissRes.json()) as Extract<RenderState, { status: "idle" }>;
      assert.equal(dismissed.status, "idle");
      assert.equal(dismissed.warning, undefined);

      // Case 3: a newer render starts while the abandoned tree is still alive. It must get its own file, and the
      // old tree's late exit must neither remove that file nor change the newer render's state.
      const start3 = await fetchT(s.url + "/api/render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "preview" }),
      });
      assert.equal(start3.status, 202);
      const state3 = (await start3.json()) as Extract<RenderState, { status: "running" }>;
      assert.equal(state3.outputFile, "review/out/preview_v2.mp4", "the abandoned render's path stays reserved");
      const partial3 = resolve(dir, "review", "out", "preview_v2.mp4");
      writeFileSync(partial3, "partial-3");
      writeFileSync(partial2, "late write by the abandoned tree");

      const abandoned = spawned[1];
      abandoned.emit("exit", 1);
      abandoned.emit("close", 1);
      await eventually("the abandoned render's late output to be tidied", () => !existsSync(partial2));
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(existsSync(partial3), true, "the newer render's partial file survives the late exit");
      assert.equal(existsSync(partial2), false, "the abandoned render's own late output is tidied");
      const stateRes = await fetchT(s.url + "/api/render");
      const after = (await stateRes.json()) as RenderState;
      assert.equal(after.status, "running");
    } finally {
      sse?.close();
      await s.close();
      rmSync(resolve(dir, ".."), { recursive: true, force: true });
    }
  },
);

test("a render with open drafts asks first (409 with the count); confirmDrafts starts it and the render never mentions drafts", TEST_TIMEOUT, async (t) => {
  const { addDraft, checkNewDraft } = await import("../src/drafts.mts");
  const { dir, exportCommand } = makeMinimalProject({ engine: "remotion", hasPrio: true });
  const spawned: { command: string; args: string[] }[] = [];
  const s = await serve(t, {
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
    pageBuild: stubPageBuild(),
    renderDeps: {
      getMachineFacts: async () => GOOD_MACHINE,
      spawn: (command: string, args: string[]) => {
        spawned.push({ command, args });
        return createFakeChild(2000) as unknown as ChildProcess;
      },
      killProcessTree: async (child) => { child.emit("close", 1); },
    },
  }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));
  const post = (body: object) => fetchT(s.url + "/api/render", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  addDraft(dir, checkNewDraft({
    item: { group: "Effects", id: "dissolve", name: "Dissolve" },
    cue: { kind: "dissolve", at: 3 },
    text: "", t: 3, frame: 90, anchor: null,
    where: { u: 0, v: 0, y: 1.5, place: 0, world: [0, 1.5, 0] },
    point: null,
    active: { walk: null, effects: [], graphics: [], speed: 0 },
  }));
  const asked = await post({ choice: "preview" });
  assert.equal(asked.status, 409);
  // the count for the page, and an error line like every other refusal (a client that prints `error` says what to do)
  assert.deepEqual(await asked.json(), { drafts: 1, error: "1 draft is not in the film yet: send confirmDrafts: true to render without it." });
  assert.equal(spawned.length, 0, "nothing started");
  assert.equal((await post({ choice: "preview", confirmDrafts: "yes" })).status, 400);
  const started = await post({ choice: "preview", confirmDrafts: true });
  assert.equal(started.status, 202);
  assert.equal(spawned.length, 1);
  assert.ok(!JSON.stringify(spawned).toLowerCase().includes("draft"), "the render plan never mentions drafts");
  assert.equal((await fetchT(s.url + "/api/render", { method: "DELETE" })).status, 200);
});

test("look plan and POST select the same command and reject unknown looks", TEST_TIMEOUT, async t => {
  const { dir } = makeMinimalProject({ engine: "remotion" });
  const file = join(dir, "review/out/film.json");
  const film = JSON.parse(readFileSync(file, "utf8"));
  film.looks = [{ id: "blue", name: "Blue", problem: null }];
  writeFileSync(file, JSON.stringify(film));
  let args: string[] = [];
  const s = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild(),
    exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }),
    renderDeps: { getMachineFacts: async () => GOOD_MACHINE, sampleGpuUsedMiB: async () => 1,
      spawn: (_cmd, argv) => { args = [...argv]; return createFakeChild(1001) as unknown as ChildProcess; },
      killProcessTree: async child => { child.emit("close", 1); } },
  }, () => rmSync(resolve(dir, ".."), { recursive: true, force: true }));
  const post = (look: unknown) => fetchT(s.url + "/api/render", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ look, choice: "final" }) });
  const plan = await (await fetchT(s.url + "/api/render/plan?look=blue")).json() as RenderPlan;
  assert.equal(plan.look, "blue");
  for (const bad of ["unknown", "../file", null, 1]) assert.equal((await post(bad)).status, 400);
  assert.equal((await post("blue")).status, 202);
  assert.deepEqual(args, plan.choices[1].command!.args);
});

test("a failed estimate is retried and closing Review stops its replacement", TEST_TIMEOUT, async t => {
  const missing = missingPython(renderPython(import.meta.dirname, process.platform), "numpy");
  if (missing) return t.skip(missing);
  const { dir } = makeMinimalProject();
  const file = join(dir, "review/out/film.json");
  const film = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(film, example);
  film.scanStamps = { "scene.ply": "invalid" };
  film.sourceVersions = { "src/scene.json": "version" };
  writeFileSync(file, JSON.stringify(film));
  const server = await serve(t, { projectDir: dir, open: false, pageBuild: stubPageBuild(),
    exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }),
  }, () => removeTempProject(resolve(dir, "..")));
  const children: ChildProcess[] = [];
  const started = (message: unknown) => {
    const child = (message as { process: ChildProcess }).process;
    child.once("spawn", () => {
      if (!child.spawnargs.some(arg => arg.endsWith("preview_floor.py"))) return;
      children.push(child);
      if (children.length === 2) void server.close();
    });
  };
  subscribe("child_process", started);
  t.after(() => { unsubscribe("child_process", started); });
  await fetchT(server.url + "/app");
  assert.equal(children.length, 0);
  // The fixture has an incomplete PLY. A decline must be diagnosable and retryable.
  assert.deepEqual(await (await fetchT(server.url + "/api/preview-floor")).json(), { reason: "invalid_scan" });
  assert.equal(children.length, 1);
  await fetchT(server.url + "/app?timeline=1");
  await server.close();
  assert.equal(children.length, 2);
  assert.equal(children[1].killed, true);
});

// Exercise the real panel and HTTP routes. Only the drawing process, machine
// readings, browser elements and clock are stand-ins.
for (const kind of ["starter", "starter with sky", "legacy", "survey-first", "TODO remark", "rounded axes", "missing floor", "surveyed"]) {
  test(`Render plans and starts with a ${kind} scene`, TEST_TIMEOUT, async t => {
    const starter = kind.startsWith("starter"), surveyed = kind === "surveyed";
    const generated = starter || kind === "legacy" || kind === "survey-first";
    const todo = generated || kind === "TODO remark";
    const parent = mkdtempSync(join(tmpdir(), "review-calibration-"));
    const root = join(parent, "room");
    const scene = join(root, "src/scene.json");
    const blocking = join(root, "src/blocking.ts");
    const origin = join(root, ".forked_from");
    const marked = () => readFileSync(origin, "utf8").split(/\r?\n/).includes("timeline: 1");
    const scan = join(parent, "scan.ply");
    try {
      if (generated) {
        const python = renderPython(parent, process.platform);
        const missing = missingPython(python);
        if (missing) {
          removeTempProject(parent);
          return t.skip(missing);
        }
        copyFileSync(join(RADIX_FIXTURE, "public/scene.ply"), scan);
        // Run the real setup, replacing just the browser handoff.
        execFileSync(python, [
          "-I", "-B", "-X", "utf8", "-c",
          "import sys; sys.path.insert(0, sys.argv.pop(1)); import new_scan; new_scan.open_timeline = lambda *_: None; new_scan.main()",
          resolve(import.meta.dirname, "../../tools"), ...(kind === "survey-first" ? [] : ["--timeline"]),
          "--name", "room", "--scan", scan, "--brief", "Walk across the room",
        ], { timeout: 30000, windowsHide: true });
        assert.equal(marked(), kind !== "survey-first");
      } else {
        tempProject(RADIX_FIXTURE, { into: parent, name: "room" });
      }
      // A new project's .forked_from can select a different Python. Every
      // uncalibrated case runs walk_edit.py, which imports first_walk.py.
      const python = renderPython(root, process.platform);
      const missing = !surveyed && missingPython(python, "numpy", "scipy");
      if (missing) {
        removeTempProject(parent);
        return t.skip(missing);
      }
      if (generated) {
        if (kind === "legacy") {
          writeFileSync(origin, readFileSync(origin, "utf8").replace("timeline: 1\n", ""));
          writeFileSync(blocking, readFileSync(blocking, "utf8").replace("EFFECTS: FxCue[] = []",
            'EFFECTS: FxCue[] = [{ kind: "fog", at: 1, grow: 4, reach: 25 }]'));
          const gfx = join(root, "src/gfxItems.ts");
          writeFileSync(gfx, readFileSync(gfx, "utf8").replace("// gfx-add:",
            '{ kind: "title", name: "hall", t0: 0, at: {u:2,v:0}, faceToward:{u:0,v:0}, cap:1, base:1, lines:["Hall"] },\n    // gfx-add:'));
          assert.equal(marked(), false);
        }
        if (kind === "survey-first") {
          execFileSync(python, ["-I", "-B", resolve(import.meta.dirname, "../../tools/engine_sync.py"), root],
            { windowsHide: true, timeout: 30000 });
          assert.equal(marked(), false);
        }
        if (kind === "starter with sky" || kind === "survey-first") {
          const sky = join(parent, "sky.ply");
          copyFileSync(scan, sky);
          execFileSync(python, ["-I", "-B", "tools/addplace.py", "--sky", sky],
            { cwd: root, windowsHide: true, timeout: 30000 });
          assert.equal(marked(), starter);
        }
        const neutral = JSON.parse(readFileSync(scene, "utf8"));
        assert.equal(isStarterScene(neutral), true);
        for (const change of [
          { TODO: "Confirm scale" }, { scale: 1.01 }, { floor: 0.001 }, { flipX: true }, { rot: [0, 0.01, 0] },
          ...[{ C: [1, 0] }, { A: [0, 1] }, { N: [-1, 0] }, { note: "Measured room" }]
            .map(fields => ({ room: { ...neutral.room, ...fields } })),
        ]) assert.equal(isStarterScene({ ...neutral, ...change }), false, JSON.stringify(change));
      } else {
        const existing = JSON.parse(readFileSync(scene, "utf8"));
        if (kind === "missing floor") delete existing.floor;
        if (kind === "rounded axes") Object.assign(existing.room, { A: [0.71, 0.71], N: [-0.71, 0.71] });
        if (!surveyed) writeFileSync(scene, JSON.stringify(todo ? {
          ...existing, TODO: "Confirm the scale", scale: 1.2, floor: 5.2,
          flipX: true, rot: [0.01, 0, 0],
        } : existing));
      }
    } catch (error) {
      removeTempProject(parent);
      throw error;
    }
    const before = readFileSync(scene, "utf8");
    let starts = 0;
    const server = await serve(t, {
      projectDir: root, res: "preview", open: false, pageBuild: stubPageBuild(),
      renderDeps: {
        getMachineFacts: async () => GOOD_MACHINE, sampleGpuUsedMiB: async () => 1,
        spawn: () => { starts++; return createFakeChild() as unknown as ChildProcess; },
        killProcessTree: async child => { child.emit("close", 1); },
      },
    }, () => removeTempProject(parent));
    const get = (path: string) => fetchT(server.url + "/" + path);
    if (kind === "legacy") {
      const { stdout } = await promisify(execFile)(process.execPath,
        [resolve(import.meta.dirname, "../review.mts"), "timeline", root, "--no-open"], { timeout: 30000, windowsHide: true });
      assert.equal(stdout.trim(), server.url + "/?timeline=1");
      assert.equal(marked(), false);
    }
    const app = await get("app?timeline=1");
    assert.equal(app.status, 200);
    const tip = (await app.text()).match(/<strong>Example route<\/strong>(.*?)<\/span>/)?.[1] ?? "";
    assert.match(tip, /Scrub the timeline.*<kbd>N<\/kbd>.*pin a note/);
    assert.doesNotMatch(tip, /drag|effect/i);
    const readFilm = async () => (await (await get("api/film")).json()) as FilmDoc;
    const exported = await readFilm();
    const film = filmForLaunch(exported, "?timeline=1");
    const requests: string[] = [];
    const page = { film, AbortSignal, showError: assert.fail, previewPose,
      fetch: async (url: string) => { requests.push(url); return { ok: false }; } };
    const { requestPreviewFloor } = pageFunctions(["requestPreviewFloor"], page);
    function checkRequests(doc: FilmDoc, expected: boolean) {
      page.film = doc;
      requestPreviewFloor();
      assert.deepEqual(requests.splice(0), expected ? ["api/preview-floor"] : []);
    }
    checkRequests(film, starter);
    checkRequests(filmForLaunch(exported, ""), false);
    assert.equal(film.calibrated, surveyed);
    assert.equal(film.calibrationTodo, todo);
    assert.equal(film.starterScene, starter);
    assert.equal(film.timeline.rows.some(row => row.id === "speed" && row.kind === "graph"), !starter);
    assert.equal(/\d\.\d\d m\/s/.test(JSON.stringify(film.timeline.rows)), !starter);
    const estimate = await (await get("api/preview-floor")).json();
    if (starter) {
      const ordinary = filmForLaunch(exported, "");
      assert.equal(ordinary.route.waypoints[1].u, 2);
      assert.equal(ordinary.starterScene, false);
      assert.ok(ordinary.timeline.rows.some(row => row.id === "speed"));
      assert.match(JSON.stringify(ordinary.timeline.rows), /walk \d\.\d\d m\/s/);
      assert.ok(Math.abs(estimate.pose.floor) < .02);
      assert.equal(estimate.pose.flipX, false);
      assert.equal(estimate.version, film.sourceVersions!["src/scene.json"]);
      assert.deepEqual(previewPose(film, estimate), estimate.pose);
      if (kind === "starter with sky") {
        const original = structuredClone(film.track.film);
        const mounted = previewPlacement(film.track, { ...estimate.pose, floor: 2, flipX: true });
        assert.deepEqual(mounted.film!.places[0].files, ["scene.ply", "scene_sky.ply"]);
        assert.equal(mounted.film!.places[0].matrix[13], -2);
        assert.equal(mounted.film!.places[0].matrix[5], -1);
        assert.deepEqual(film.track.film, original);
      }
    } else {
      assert.equal(estimate, null);
      assert.equal(previewFloor(root)(film), null, "no worker promise");
      assert.deepEqual(film, filmForLaunch(exported, ""));
      if (kind === "legacy") {
        assert.equal(film.route.waypoints[1].u, 2);
        assert.equal(film.values!.effects[0].kind, "fog");
        assert.equal(film.values!.graphics[0].kind, "title");
      } else if (kind === "TODO remark") {
        assert.equal(film.track.scene.floor, 5.2);
        assert.equal(film.track.scene.flipX, true);
      }
    }
    const progress = await (await get("api/progress")).json();
    assert.equal(progress.calibrated, surveyed);
    const studio = (action: string, body = {}) => fetchT(server.url + "/api/studio/" + action, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const state = await studio("state");
    assert.equal(state.status, 200);
    const { base } = (await state.json()).data;
    assert.equal((await studio("save", { base, name: "Cut" })).status, 200);
    if (!surveyed) {
      assert.equal(progress.canPlan, false);
      assert.equal(progressLine(progress, "ready"), "Calibration needed");
      const map = await studio("map", { base });
      assert.equal(map.status, 422);
      assert.match((await map.json()).error, kind === "rounded axes" ? /perpendicular unit room axes/ : /Calibrate scale and floor/);
    }

    class Element {
      dataset: Record<string, string> = {};
      style = {};
      disabled = false;
      classList = { toggle() {} };
      children: Element[] = [];
      text = "";
      set textContent(text: string) { this.text = text; this.children = []; }
      append(...items: Element[]) { this.children.push(...items); }
      appendChild(item: Element) { this.append(item); }
      setAttribute() {}
      addEventListener() {}
      all(): Element[] { return [this, ...this.children.flatMap(child => child.all())]; }
    }
    const panel = new Element(), button = new Element();
    for (const [key, value] of Object.entries({
      document: { createElement: () => new Element() }, window: { setInterval: () => 1, clearInterval() {} },
    })) {
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => { Reflect.deleteProperty(globalThis, key); });
    }
    const request = globalThis.fetch;
    const statuses: number[] = [];
    t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
      const response = await request(server.url + "/" + path, { ...init, signal: t.signal });
      if (path === "api/render/plan" || (path === "api/render" && init.method === "POST")) statuses.push(response.status);
      return response;
    });
    const view = createRenderView({ panel: panel as never, button: button as never,
      onReleaseScan: async () => {}, onReloadScan: async () => {} });
    view.setFilm(film);
    view.setReady(true);
    assert.equal(button.disabled, false);
    await view.api.open();
    assert.equal(view.state().plan?.disabledReason, null);
    assert.equal(panel.all().find(el => el.dataset.startChoice === "final")?.disabled, false);
    const badges = panel.all().filter(el => el.dataset.kind && el.text);
    assert.equal(badges.length, 3);
    for (const badge of badges) {
      assert.equal(badge.dataset.kind, todo ? "neutral" : "ready");
      assert.equal(badge.text, todo ? "Estimate" : "Ready");
    }
    if (todo) assert.ok(!panel.all().some(el => /^Ready/.test(el.text)));
    function checkWarning() {
      const lines = panel.all().map(el => el.text).filter(text => /calibration/i.test(text));
      assert.equal(lines.length, todo ? 1 : 0);
      if (todo) assert.match(lines[0], /unconfirmed.*src\/scene\.json.*TODO.*sizes and speeds in the film may be wrong/);
    }
    checkWarning();
    await view.api.start("final");
    assert.deepEqual(statuses, [200, 202]);
    assert.equal(view.state().render.status, "running");
    assert.equal(starts, 1);
    checkWarning();
    assert.equal(readFileSync(scene, "utf8"), before);
    if (kind === "starter" || kind === "legacy") {
      t.mock.restoreAll();
      await fetchT(server.url + "/api/render", { method: "DELETE" });
      writeFileSync(blocking, readFileSync(blocking, "utf8").replace("u: 2.0,", "u: 3.0,"));
      await eventually("edited walk", async () => (await readFilm()).route.waypoints[1].u === 3);
      const afterEdit = await readFilm();
      const edited = filmForLaunch(afterEdit, "?timeline=1");
      checkRequests(edited, starter);
      assert.equal(edited.timeline.rows.some(row => row.id === "speed"), !starter);
      assert.deepEqual(await (await get("api/preview-floor")).json(), estimate);
      if (!starter) {
        assert.deepEqual(edited, filmForLaunch(afterEdit, ""));
        return;
      }
      assert.deepEqual(previewPose(edited, estimate), estimate.pose);
      const measured = JSON.parse(before);
      delete measured.TODO;
      measured.room.note = "Measured room";
      measured.floor = 0.2;
      writeFileSync(scene, JSON.stringify(measured));
      await eventually("surveyed scene", async () => (await readFilm()).calibrated === true);
      const updated = await readFilm();
      assert.equal(marked(), true);
      assert.equal(updated.starterScene, false);
      assert.deepEqual(filmForLaunch(updated, "?timeline=1"), filmForLaunch(updated, ""));
      checkRequests(updated, false);
      assert.equal(await (await get("api/preview-floor")).json(), null);
    }
  });
}

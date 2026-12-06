import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import type { FilmDoc } from "../src/film-types.ts";
import { loadRenderHistory } from "../src/renderPlan.mts";
import type { MachineFacts, RenderPlan, RenderState } from "../src/render-types.ts";
import { startServer } from "../src/server.mts";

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
          next: (predicate, timeoutMs = 5_000) => {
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
}): { dir: string; exportCommand: (projectDir: string) => { command: string; args: string[] } } => {
  const engine = opts?.engine ?? "remotion";
  const parent = mkdtempSync(join(tmpdir(), "render-srv-"));
  const dir = join(parent, "demo-film");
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
    project: { name: "demo-film", engine },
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

const GOOD_MACHINE: MachineFacts = {
  platform: "win32",
  gpu: {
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

test("render routes: plan, start, progress SSE, 409 conflict, history write, and reveal", async () => {
  const { dir, exportCommand } = makeMinimalProject({
    engine: "remotion",
    hasPrio: true,
    stale: { focus: "manual focus", exposure: null, sound: "sound was built for an earlier walk (tools/out/timeline.json duration differs)" },
  });
  const spawned: { command: string; args: string[]; child: FakeChild }[] = [];
  const revealedPaths: string[] = [];
  let gpuUsed = 5000;

  const s = await startServer({
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
    renderDeps: {
      getMachineFacts: async () => GOOD_MACHINE,
      sampleGpuUsedMiB: async () => gpuUsed,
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
  });
  let sse: SseStream | null = null;
  try {
    sse = await connectSse(s.url + "/api/events");
    // Page bundle built cleanly with renderView.ts included
    const pageJsRes = await fetch(s.url + "/page.js");
    assert.equal(pageJsRes.status, 200);
    const pageHtml = await (await fetch(s.url + "/")).text();
    assert.match(pageHtml, /id="btn-render"/);

    // GET /api/render/plan
    const planRes = await fetch(s.url + "/api/render/plan");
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

    // GET /api/render starts idle
    const idleRes = (await (await fetch(s.url + "/api/render")).json()) as RenderState;
    assert.equal(idleRes.status, "idle");

    // Reveal before any render finishes -> 404
    const earlyReveal = await fetch(s.url + "/api/render/reveal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/etc/passwd" }),
    });
    assert.equal(earlyReveal.status, 404);

    // Content-Type and Origin checks enforced
    const badCt = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ choice: "final" }),
    });
    assert.equal(badCt.status, 415);

    const badOrigin = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ choice: "final" }),
    });
    assert.equal(badOrigin.status, 403);

    // Start final render
    const runningEvPromise = sse.next(
      (ev) => ev.type === "render" && (ev.state as RenderState).status === "running",
    );
    const startRes = await fetch(s.url + "/api/render", {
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

    // Second start while running -> 409 plain sentence
    const conflict = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "preview" }),
    });
    assert.equal(conflict.status, 409);
    const conflictBody = (await conflict.json()) as { error: string };
    assert.match(conflictBody.error, /already running/i);

    // Simulate GPU peak and progress output
    gpuUsed = 7400; // +2400 MiB above 5000 baseline
    await new Promise((r) => setTimeout(r, 80));

    const progressEvPromise = sse.next(
      (ev) =>
        ev.type === "render" &&
        (ev.state as RenderState).status === "running" &&
        ((ev.state as Extract<RenderState, { status: "running" }>).frame ?? 0) >= 300,
    );
    spawned[0].child.stdout.write("Rendered 300/600, time remaining: 10s\r");
    const progEv = await progressEvPromise;
    assert.equal((progEv.state as Extract<RenderState, { status: "running" }>).frame, 300);

    // Finish render cleanly by writing the output file and closing with code 0
    const outAbs = resolve(dir, "out", "demo-film_master_v1.mp4");
    writeFileSync(outAbs, Buffer.alloc(1024 * 64, 1));
    const doneEvPromise = sse.next(
      (ev) => ev.type === "render" && (ev.state as RenderState).status === "done",
    );
    spawned[0].child.emit("close", 0);
    const doneEv = await doneEvPromise;
    const doneState = doneEv.state as Extract<RenderState, { status: "done" }>;
    assert.equal(doneState.outputFile, "out/demo-film_master_v1.mp4");
    assert.equal(doneState.outputPath, outAbs);
    assert.equal(doneState.peakGpuMemoryMiB, 2400);

    // History file was written with the record
    const history = loadRenderHistory(dir);
    assert.equal(history.length, 1);
    assert.equal(history[0].choice, "final");
    assert.equal(history[0].peakGpuMemoryMiB, 2400);
    assert.equal(history[0].gpuName, GOOD_MACHINE.gpu.name);

    // Next plan picks v2 and uses history for time (same-choice for final, scaled for 4k) and measured GPU
    const plan2 = (await (await fetch(s.url + "/api/render/plan")).json()) as RenderPlan;
    assert.equal(plan2.choices[1].outputFile, "out/demo-film_master_v2.mp4");
    assert.equal(plan2.choices[1].time.source, "same-choice");
    assert.equal(plan2.choices[1].memory.gpuSource, "measured");
    assert.equal(plan2.choices[1].memory.gpuMiB, 2400);
    assert.equal(plan2.choices[2].time.source, "scaled");

    // Reveal opens the last finished file and ignores any request path
    const revealRes = await fetch(s.url + "/api/render/reveal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "C:/Windows/System32" }),
    });
    assert.equal(revealRes.status, 200);
    assert.deepEqual(revealedPaths, [outAbs]);
  } finally {
    sse?.close();
    await s.close();
    rmSync(resolve(dir, ".."), { recursive: true, force: true });
  }
});

test("DELETE /api/render kills the process tree and removes half-written output files", async () => {
  const { dir, exportCommand } = makeMinimalProject({ engine: "hyperframes" });
  const spawned: FakeChild[] = [];
  let killedPid: number | undefined;

  const s = await startServer({
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
    renderDeps: {
      getMachineFacts: async () => GOOD_MACHINE,
      sampleGpuUsedMiB: async () => null,
      spawn: () => {
        const child = createFakeChild(55555);
        spawned.push(child);
        return child as unknown as ChildProcess;
      },
      killProcessTree: async (child) => {
        killedPid = child.pid;
        (child as unknown as FakeChild).kill();
        child.emit("close", 1);
      },
    },
  });

  try {
    const startRes = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "preview" }),
    });
    assert.equal(startRes.status, 202);

    // Simulate half-written output and .raw.mp4 staging file
    const partialOut = resolve(dir, "review", "out", "preview_v1.mp4");
    const partialRaw = resolve(dir, "review", "out", "preview_v1.raw.mp4");
    writeFileSync(partialOut, "half-written");
    writeFileSync(partialRaw, "half-written-raw");

    const delRes = await fetch(s.url + "/api/render", { method: "DELETE" });
    assert.equal(delRes.status, 200);
    const after = (await delRes.json()) as RenderState;
    assert.equal(after.status, "idle");
    assert.equal(killedPid, 55555);
    assert.equal(existsSync(partialOut), false);
    assert.equal(existsSync(partialRaw), false);
    assert.equal(loadRenderHistory(dir).length, 0);
  } finally {
    await s.close();
    rmSync(resolve(dir, ".."), { recursive: true, force: true });
  }
});

test("failed render exposes the last 20 lines of output, and not_enough requires force: true", async () => {
  const { dir, exportCommand } = makeMinimalProject({ engine: "playcanvas" });
  const spawned: FakeChild[] = [];

  const tinyDiskMachine: MachineFacts = {
    ...GOOD_MACHINE,
    diskFreeMiB: 10, // forces "not_enough" verdict on every choice
  };

  const s = await startServer({
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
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
  });

  try {
    // Without force: rejected with 409
    const blocked = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "preview" }),
    });
    assert.equal(blocked.status, 409);

    // With force: true -> starts
    const forced = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "preview", force: true }),
    });
    assert.equal(forced.status, 202);
    assert.equal(spawned.length, 1);

    // Emit 30 lines of output and exit with code 1
    for (let i = 1; i <= 30; i++) {
      spawned[0].stderr.write(`error line ${i}\n`);
    }
    spawned[0].emit("close", 1);
    await new Promise((r) => setTimeout(r, 30));

    const st = (await (await fetch(s.url + "/api/render")).json()) as RenderState;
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
});

test("unknown engine disables render in plan and rejects POST /api/render with 400", async () => {
  const { dir, exportCommand } = makeMinimalProject({ engine: "unknown" });
  const s = await startServer({
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
    renderDeps: {
      getMachineFacts: async () => GOOD_MACHINE,
    },
  });
  try {
    const plan = (await (await fetch(s.url + "/api/render/plan")).json()) as RenderPlan;
    assert.equal(plan.engine, "unknown");
    assert.ok(plan.disabledReason && plan.disabledReason.length > 0);
    const startRes = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "preview" }),
    });
    assert.equal(startRes.status, 400);
  } finally {
    await s.close();
    rmSync(resolve(dir, ".."), { recursive: true, force: true });
  }
});

test("server close terminates an active render process tree and removes partial output", async () => {
  const { dir, exportCommand } = makeMinimalProject({ engine: "remotion" });
  let killedOnClose = false;

  const s = await startServer({
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
    renderDeps: {
      getMachineFacts: async () => GOOD_MACHINE,
      sampleGpuUsedMiB: async () => null,
      spawn: () => createFakeChild(77777) as unknown as ChildProcess,
      killProcessTree: async (child) => {
        killedOnClose = true;
        child.emit("close", 1);
      },
    },
  });

  try {
    const res = await fetch(s.url + "/api/render", {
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
});

test("HyperFrames render reads live frame progress from tools/out/hf_render.log", async () => {
  const { dir, exportCommand } = makeMinimalProject({ engine: "hyperframes" });
  const spawned: FakeChild[] = [];
  const s = await startServer({
    projectDir: dir,
    res: "preview",
    open: false,
    exportCommand,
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
  });

  let sse: SseStream | null = null;
  try {
    sse = await connectSse(s.url + "/api/events");
    const startRes = await fetch(s.url + "/api/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "final" }),
    });
    assert.equal(startRes.status, 202);

    const logDir = resolve(dir, "tools", "out");
    mkdirSync(logDir, { recursive: true });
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
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    sse?.close();
    await s.close();
    rmSync(resolve(dir, ".."), { recursive: true, force: true });
  }
});

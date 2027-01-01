import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhoneCam } from "../../core/src/track.ts";
import type { FilmDoc } from "../src/film-types.ts";
import { formatReadableTimeRange } from "../src/renderFormat.ts";
import { hasCmdMetacharacters } from "../src/renderRunner.mts";
import {
  appendRenderHistory,
  buildRenderCommand,
  buildRenderPlan,
  computeProjectRenderPlan,
  computeVerdict,
  estimateRenderMemory,
  estimateRenderTime,
  loadRenderHistory,
  modelRenderSeconds,
  nextFreeVersion,
  nextOutputFile,
  parsePlyHeader,
  parseProgressLine,
  parseRemotionConcurrency,
  playcanvasGpuBytesPerSplat,
  radixAllocatedSplats,
  radixGpuBytesPerSplat,
  sparkAllocatedSplats,
  sparkGpuBytesPerSplat,
  UNKNOWN_ENGINE_REASON,
} from "../src/renderPlan.mts";
import type { MachineFacts, MemoryEstimate, RenderHistoryRecord } from "../src/render-types.ts";

const SAMPLE_CAM: PhoneCam = {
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
};

const makeMachine = (overrides?: Partial<MachineFacts>): MachineFacts => ({
  platform: "win32",
  gpu: {
    index: 0,
    gpuCount: 1,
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
  ...overrides,
});

const makeFilm = (overrides?: Partial<FilmDoc>): FilmDoc =>
  ({
    format: "splat-walkthrough-film",
    version: 1,
    conventions: "",
    project: { name: "demo", engine: "remotion" },
    track: {
      format: "splat-walkthrough-track",
      version: 1,
      source: "this project",
      conventions: "",
      fps: 30,
      frameCount: 1800,
      shape: "16:9",
      size: [1920, 1080],
      checksum: 0,
      focusSource: "center autofocus",
      camera: SAMPLE_CAM,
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
    supports: { background: true },
    room: { C: [0, 0], A: [1, 0], N: [0, 1] },
    perFrame: [],
    route: { curve: "catmull-rom-centripetal", waypoints: [] },
    subjects: [],
    steps: [],
    timeline: { fps: 30, frames: 1800, durationS: 60, rows: [] },
    stale: { focus: null, exposure: null, sound: null },
    sound: null,
    engineKey: "abc",
    ...overrides,
  }) as FilmDoc;

test("buildRenderCommand matches ENGINE.md for Remotion, HyperFrames, PlayCanvas, and unknown", () => {
  // Remotion with tools/prio.py
  assert.deepEqual(
    buildRenderCommand({
      engine: "remotion",
      choice: "preview",
      outputFile: "review/out/preview_v1.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/prio.py",
        "--",
        "npx",
        "remotion",
        "render",
        "Preview",
        "review/out/preview_v1.mp4",
        "--codec=h264",
        "--crf=20",
      ],
    },
  );
  assert.deepEqual(
    buildRenderCommand({
      engine: "remotion",
      choice: "final",
      outputFile: "out/demo_master_v1.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/prio.py",
        "--",
        "npx",
        "remotion",
        "render",
        "Walkthrough",
        "out/demo_master_v1.mp4",
        "--props=tools/props_noaudio.json",
        "--codec=h264",
        "--crf=12",
        "--image-format=png",
      ],
    },
  );
  assert.deepEqual(
    buildRenderCommand({
      engine: "remotion",
      choice: "4k",
      outputFile: "out/demo_v1_master_4k.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/prio.py",
        "--",
        "npx",
        "remotion",
        "render",
        "Walkthrough4K",
        "out/demo_v1_master_4k.mp4",
        "--props=tools/props_noaudio.json",
        "--codec=h264",
        "--crf=10",
        "--image-format=png",
        "--color-space=bt709",
      ],
    },
  );

  // Remotion without tools/prio.py
  assert.deepEqual(
    buildRenderCommand({
      engine: "remotion",
      choice: "final",
      outputFile: "out/demo_master_v2.mp4",
      hasPrio: false,
    }),
    {
      command: "npx",
      args: [
        "remotion",
        "render",
        "Walkthrough",
        "out/demo_master_v2.mp4",
        "--props=tools/props_noaudio.json",
        "--codec=h264",
        "--crf=12",
        "--image-format=png",
      ],
    },
  );

  // HyperFrames (hf_render.py calls prio.run internally)
  assert.deepEqual(
    buildRenderCommand({
      engine: "hyperframes",
      choice: "preview",
      outputFile: "review/out/preview_v1.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/hf_render.py",
        "--out",
        "review/out/preview_v1.mp4",
        "--res",
        "preview",
        "--mode",
        "meter",
        "--crf",
        "20",
      ],
    },
  );
  assert.deepEqual(
    buildRenderCommand({
      engine: "hyperframes",
      choice: "final",
      outputFile: "out/demo_master_v1.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: ["-I", "tools/hf_render.py", "--out", "out/demo_master_v1.mp4"],
    },
  );
  assert.deepEqual(
    buildRenderCommand({
      engine: "hyperframes",
      choice: "4k",
      outputFile: "out/demo_v1_master_4k.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/hf_render.py",
        "--out",
        "out/demo_v1_master_4k.mp4",
        "--res",
        "4K",
        "--crf",
        "10",
      ],
    },
  );

  // PlayCanvas (pc_render.py calls prio internally)
  assert.deepEqual(
    buildRenderCommand({
      engine: "playcanvas",
      choice: "preview",
      outputFile: "review/out/preview_v1.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/pc_render.py",
        "--out",
        "review/out/preview_v1.mp4",
        "--res",
        "preview",
        "--mode",
        "meter",
        "--crf",
        "20",
      ],
    },
  );
  assert.deepEqual(
    buildRenderCommand({
      engine: "playcanvas",
      choice: "final",
      outputFile: "out/demo_master_v1.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: ["-I", "tools/pc_render.py", "--out", "out/demo_master_v1.mp4"],
    },
  );
  assert.deepEqual(
    buildRenderCommand({
      engine: "playcanvas",
      choice: "4k",
      outputFile: "out/demo_v1_master_4k.mp4",
      hasPrio: true,
    }),
    {
      command: "python",
      args: [
        "-I",
        "tools/pc_render.py",
        "--out",
        "out/demo_v1_master_4k.mp4",
        "--res",
        "4K",
        "--crf",
        "10",
      ],
    },
  );

  // Unknown engine
  assert.equal(
    buildRenderCommand({
      engine: "unknown",
      choice: "final",
      outputFile: "out/demo_master_v1.mp4",
      hasPrio: false,
    }),
    null,
  );
});

test("output file naming picks next free version number and never overwrites existing files", () => {
  assert.equal(nextFreeVersion([], /^preview_v(\d+)\.mp4$/i), 1);
  assert.equal(
    nextFreeVersion(["preview_v1.mp4", "preview_v3.mp4", "other.mp4"], /^preview_v(\d+)\.mp4$/i),
    4,
  );

  const dir = mkdtempSync(join(tmpdir(), "render-names-"));
  const proj = join(dir, "my-walk");
  mkdirSync(join(proj, "review", "out"), { recursive: true });
  mkdirSync(join(proj, "out"), { recursive: true });
  try {
    assert.equal(nextOutputFile(proj, "preview"), "review/out/preview_v1.mp4");
    assert.equal(nextOutputFile(proj, "final"), "out/my-walk_master_v1.mp4");
    assert.equal(nextOutputFile(proj, "4k"), "out/my-walk_v1_master_4k.mp4");

    writeFileSync(join(proj, "review", "out", "preview_v1.mp4"), "x");
    writeFileSync(join(proj, "out", "my-walk_master_v1.mp4"), "x");
    writeFileSync(join(proj, "out", "my-walk_master_v2.mp4"), "x");
    writeFileSync(join(proj, "out", "my-walk_v1_master_4k.mp4"), "x");
    writeFileSync(join(proj, "out", "my-walk_v4_master_4k.mp4"), "x");

    assert.equal(nextOutputFile(proj, "preview"), "review/out/preview_v2.mp4");
    assert.equal(nextOutputFile(proj, "final"), "out/my-walk_master_v3.mp4");
    assert.equal(nextOutputFile(proj, "4k"), "out/my-walk_v5_master_4k.mp4");
    writeFileSync(join(proj, "out", "my-walk_master_v3.raw.mp4"), "partial");
    assert.equal(nextOutputFile(proj, "final"), "out/my-walk_master_v4.mp4");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("estimateRenderTime uses the three sources in order with calibrated model and whole seconds", () => {
  const gpu = "NVIDIA RTX 6000 Ada Generation";
  const otherGpu = "NVIDIA GeForce RTX 4070";

  // 3. Rule of thumb when history is empty (fixed + pixel cost + load term, 0.5x to 3x, whole seconds)
  const rough = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1000,
    browsers: 1,
    gpuName: gpu,
    history: [],
    splatCount: 3_300_000,
    engine: "playcanvas",
  });
  assert.equal(rough.source, "rule-of-thumb");
  assert.equal(rough.note, "rough, no render has been timed on this computer yet");
  assert.equal(Number.isInteger(rough.expectedSeconds), true);
  assert.equal(Number.isInteger(rough.minSeconds), true);
  assert.equal(Number.isInteger(rough.maxSeconds), true);
  // 1000 * (0.09 + 0.08) + 2 s PlayCanvas load = 172 s
  assert.equal(rough.expectedSeconds, 172);
  assert.equal(rough.minSeconds, 86);
  assert.equal(rough.maxSeconds, 516);

  // Preview (640x360) stays above the 0.12 s/frame lesson figure + load (lessons/playcanvas.md:178)
  const roughPreview = estimateRenderTime({
    choice: "preview",
    width: 640,
    height: 360,
    frames: 600,
    browsers: 1,
    gpuName: gpu,
    history: [],
    splatCount: 10_000_000,
    engine: "remotion",
  });
  assert.equal(roughPreview.source, "rule-of-thumb");
  assert.ok(roughPreview.expectedSeconds >= 90, `expected >= 90 s, got ${roughPreview.expectedSeconds}`);
  assert.ok(roughPreview.secondsPerFrame >= 0.12);

  // Large 25M splat scan scales with splat count above 8M (lessons/rendering.md:39)
  const rough25m = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1000,
    browsers: 1,
    gpuName: gpu,
    history: [],
    splatCount: 25_000_000,
    engine: "remotion",
  });
  assert.ok(rough25m.secondsPerFrame >= 0.4 && rough25m.secondsPerFrame <= 0.6);
  assert.ok(rough25m.maxSeconds > 1000);

  // Rule of thumb at 4K adds 4x pixel cost while keeping fixed per-frame cost constant
  const rough4k = estimateRenderTime({
    choice: "4k",
    width: 3840,
    height: 2160,
    frames: 1000,
    browsers: 1,
    gpuName: gpu,
    history: [],
    splatCount: 3_300_000,
    engine: "playcanvas",
  });
  assert.equal(rough4k.source, "rule-of-thumb");
  // 1000 * (0.09 + 4 * 0.08) + 2 s load = 412 s
  assert.equal(rough4k.expectedSeconds, 412);

  // Rule of thumb ignores records from a different GPU
  const diffGpuHistory: RenderHistoryRecord[] = [
    {
      finishedAt: "2026-12-01T00:00:00Z",
      choice: "final",
      engine: "remotion",
      width: 1920,
      height: 1080,
      frames: 1000,
      seconds: 300,
      splatCount: 5_000_000,
      gpuName: otherGpu,
      peakGpuMemoryMiB: 2048,
    },
  ];
  const roughDiffGpu = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1000,
    browsers: 1,
    gpuName: gpu,
    history: diffGpuHistory,
  });
  assert.equal(roughDiffGpu.source, "rule-of-thumb");

  // 2. Another choice on the same GPU calibrates the shared model (+/- 50%), NOT a bare pixel ratio
  const finalHistory: RenderHistoryRecord[] = [
    {
      finishedAt: "2026-12-01T00:00:00Z",
      choice: "final",
      engine: "hyperframes",
      width: 1920,
      height: 1080,
      frames: 1000,
      seconds: 200,
      splatCount: 5_000_000,
      gpuName: gpu,
      peakGpuMemoryMiB: 2048,
    },
  ];
  const scaled4k = estimateRenderTime({
    choice: "4k",
    width: 3840,
    height: 2160,
    frames: 1000,
    browsers: 1,
    gpuName: gpu,
    history: finalHistory,
    splatCount: 5_000_000,
    engine: "hyperframes",
  });
  assert.equal(scaled4k.source, "scaled");
  assert.match(scaled4k.note, /scaled/i);
  // Model 1080p = 11 + 170 = 181 s; Model 4K = 11 + 410 = 421 s; calibrated = round(421 * 200 / 181) = 465 s
  assert.equal(scaled4k.expectedSeconds, 465);
  assert.equal(scaled4k.minSeconds, Math.round(421 * (200 / 181) * 0.5));
  assert.equal(scaled4k.maxSeconds, Math.round(421 * (200 / 181) * 1.5));

  // 1. Same choice on same GPU (+/- 25%) takes precedence and keeps start-up consistent across lengths
  const sameChoice = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1000,
    browsers: 1,
    gpuName: gpu,
    history: finalHistory,
  });
  assert.equal(sameChoice.source, "same-choice");
  assert.equal(sameChoice.expectedSeconds, 200);
  assert.equal(sameChoice.minSeconds, 150);
  assert.equal(sameChoice.maxSeconds, 250);

  // Doubling frame count scales frame time without doubling the start-up load term
  const sameChoiceDoubleLen = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 2000,
    browsers: 1,
    gpuName: gpu,
    history: finalHistory,
    splatCount: 5_000_000,
    engine: "hyperframes",
  });
  assert.equal(sameChoiceDoubleLen.source, "same-choice");
  assert.ok(
    sameChoiceDoubleLen.expectedSeconds < 400 && sameChoiceDoubleLen.expectedSeconds > 380,
    `expected start-up not to double: got ${sameChoiceDoubleLen.expectedSeconds} s`,
  );

  // Source 1 also matches when GPU name is unknown (null === null on the same machine)
  const unknownGpuHistory: RenderHistoryRecord[] = [
    {
      finishedAt: "2026-12-01T00:00:00Z",
      choice: "final",
      engine: "remotion",
      width: 1920,
      height: 1080,
      frames: 1000,
      seconds: 160,
      splatCount: 4_000_000,
      gpuName: null,
      peakGpuMemoryMiB: null,
    },
  ];
  const sameUnknownGpu = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1000,
    browsers: 1,
    gpuName: null,
    history: unknownGpuHistory,
  });
  assert.equal(sameUnknownGpu.source, "same-choice");
  assert.equal(sameUnknownGpu.expectedSeconds, 160);
});

test("estimateRenderTime scales the real subway preview record into realistic final and 4K windows", () => {
  // A real history record: one preview render timed on a workstation GPU
  const subwayHistory: RenderHistoryRecord[] = [
    {
      finishedAt: "2026-12-06T23:04:34.718Z",
      choice: "preview",
      engine: "remotion",
      width: 640,
      height: 360,
      frames: 879,
      seconds: 170,
      splatCount: 8632032,
      gpuName: "NVIDIA RTX PRO 6000 Blackwell Workstation Edition",
      peakGpuMemoryMiB: 1379,
      outputBytes: 6227197,
      outputFile: "review/out/preview_v1.mp4",
    },
  ];
  const gpuName = "NVIDIA RTX PRO 6000 Blackwell Workstation Edition";

  const previewEst = estimateRenderTime({
    choice: "preview",
    width: 640,
    height: 360,
    frames: 879,
    browsers: 1,
    gpuName,
    history: subwayHistory,
    splatCount: 8632032,
    engine: "remotion",
  });
  assert.equal(previewEst.source, "same-choice");
  assert.equal(previewEst.expectedSeconds, 170);

  const finalEst = estimateRenderTime({
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 879,
    browsers: 1,
    gpuName,
    history: subwayHistory,
    splatCount: 8632032,
    engine: "remotion",
  });
  assert.equal(finalEst.source, "scaled");
  assert.match(finalEst.note, /scaled/i);
  assert.ok(
    finalEst.expectedSeconds >= 60 && finalEst.expectedSeconds <= 360,
    `expected final between 1 and 6 min (60..360 s), got ${finalEst.expectedSeconds} s`,
  );
  assert.ok(Math.abs(finalEst.minSeconds - Math.round(finalEst.expectedSeconds * 0.5)) <= 1);
  assert.ok(Math.abs(finalEst.maxSeconds - Math.round(finalEst.expectedSeconds * 1.5)) <= 1);

  const fourKEst = estimateRenderTime({
    choice: "4k",
    width: 3840,
    height: 2160,
    frames: 879,
    browsers: 1,
    gpuName,
    history: subwayHistory,
    splatCount: 8632032,
    engine: "remotion",
  });
  assert.equal(fourKEst.source, "scaled");
  assert.match(fourKEst.note, /scaled/i);
  assert.ok(
    fourKEst.expectedSeconds >= 240 && fourKEst.expectedSeconds <= 1800,
    `expected 4K between 4 and 30 min (240..1800 s), got ${fourKEst.expectedSeconds} s`,
  );
  assert.ok(Math.abs(fourKEst.minSeconds - Math.round(fourKEst.expectedSeconds * 0.5)) <= 1);
  assert.ok(Math.abs(fourKEst.maxSeconds - Math.round(fourKEst.expectedSeconds * 1.5)) <= 1);
});

test("formatReadableTimeRange and hasCmdMetacharacters behave as documented", () => {
  assert.equal(
    formatReadableTimeRange({
      expectedSeconds: 120,
      minSeconds: 60,
      maxSeconds: 300,
      secondsPerFrame: 0.12,
      source: "rule-of-thumb",
      note: "",
    }),
    "about 2 min, between 1 and 5 min",
  );
  assert.equal(
    formatReadableTimeRange({
      expectedSeconds: 30,
      minSeconds: 15,
      maxSeconds: 45,
      secondsPerFrame: 0.05,
      source: "same-choice",
      note: "",
    }),
    "about 30 s, between 15 and 45 s",
  );
  // Sub-second estimates never display "about 0 s"
  assert.equal(
    formatReadableTimeRange({
      expectedSeconds: 0.4,
      minSeconds: 0.2,
      maxSeconds: 0.4,
      secondsPerFrame: 0.01,
      source: "same-choice",
      note: "",
    }),
    "about 1 s",
  );
  // 3570..3599 s switches to hours ("1 h") instead of "60 min"
  assert.equal(
    formatReadableTimeRange({
      expectedSeconds: 3580,
      minSeconds: 2700,
      maxSeconds: 4500,
      secondsPerFrame: 1,
      source: "same-choice",
      note: "",
    }),
    "about 1 h, between 45 min and 1 h 15 min",
  );
  assert.equal(
    formatReadableTimeRange({
      expectedSeconds: 3570,
      minSeconds: 3570,
      maxSeconds: 3599,
      secondsPerFrame: 1,
      source: "same-choice",
      note: "",
    }),
    "about 1 h",
  );

  assert.equal(hasCmdMetacharacters(["remotion", "render", "out/demo_master_v1.mp4"]), false);
  assert.equal(hasCmdMetacharacters(["remotion", "render", "out/a&calc_master_v1.mp4"]), true);
  assert.equal(hasCmdMetacharacters(["out/a|b.mp4"]), true);
  assert.equal(hasCmdMetacharacters(["out/a^b.mp4"]), true);
});

test("parsePlyHeader reads vertex count and SH degree accurately", () => {
  const sh0 = [
    "ply",
    "format binary_little_endian 1.0",
    "element vertex 3300000",
    "property float x",
    "property float y",
    "property float z",
    "property float f_dc_0",
    "end_header",
    "",
  ].join("\n");
  assert.deepEqual(parsePlyHeader(sh0), { splatCount: 3_300_000, shDegree: 0 });

  const sh3Lines = [
    "ply",
    "format binary_little_endian 1.0",
    "element vertex 10900000",
    "property float x",
    ...Array.from({ length: 45 }, (_, i) => `property float f_rest_${i}`),
    "end_header",
  ].join("\r\n");
  assert.deepEqual(parsePlyHeader(sh3Lines), { splatCount: 10_900_000, shDegree: 3 });

  assert.equal(parsePlyHeader("not a ply file"), null);
});

test("a marked preview copy disables every Review render, including a renamed sky and a look", t => {
  const root = mkdtempSync(join(tmpdir(), "review-copy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public"));
  const mark = "comment splat-walkthrough preview copy, not for final renders";
  const header = (comment: string, newline = "\n") =>
    ["ply", "format binary_little_endian 1.0", comment, "element vertex 20", "end_header", ""].join(newline);
  const scene = join(root, "public/scene.ply");
  const sky = join(root, "public/renamed.ply");
  const film = makeFilm({ project: { name: "demo", engine: "hyperframes" } });
  film.looks = [{ id: "blue", name: "Blue", background: null, fxKey: "blue", cues: [],
    report: [], problem: null, repaintKey: null }];
  const plan = (look?: string) => computeProjectRenderPlan(root, film, makeMachine(), { look });
  writeFileSync(scene, header(mark));
  assert.match(plan().disabledReason ?? "", /scene\.ply.*reduced preview copy.*whole scan/i);
  assert.deepEqual(plan().choices.map(c => c.command), [null, null, null]);

  // A longer comment and a copy of the literal in the binary payload are both harmless.
  writeFileSync(scene, header(mark + " (example)") + "\0\n" + mark + "\n");
  writeFileSync(sky, header(mark, "\r\n"));
  assert.equal(plan().disabledReason, null, "an unreferenced preview file does not matter");
  const matrix = film.track.scene.matrix;
  film.track.film = { far: 200, extSplats: false, portals: [], look: null, places: [
    { name: "first", files: ["scene.ply"], matrix },
    { name: "second", files: ["scene.ply", "renamed.ply"], matrix },
  ] };
  for (const engine of ["hyperframes", "remotion", "playcanvas"] as const) {
    film.project.engine = engine;
    const blocked = plan("blue");
    assert.match(blocked.disabledReason ?? "", /renamed\.ply/);
    assert.deepEqual(blocked.choices.map(c => c.command), [null, null, null]);
  }
  writeFileSync(sky, header("comment original sky"));
  assert.equal(plan().disabledReason, null);
  assert.ok(plan("blue").choices.every(c => c.command));
});

test("Radix texture layout and GPU bytes match the ext source, EWA projection and WebGPU sorter", () => {
  assert.equal(radixAllocatedSplats(0), 2048);
  assert.equal(radixAllocatedSplats(2048), 2048);
  assert.equal(radixAllocatedSplats(2049), 3072);
  assert.equal(radixAllocatedSplats(5_000_000), 6_291_456);
  assert.equal(radixAllocatedSplats(16_777_217), 1024 * 4096 * 5);
  for (const degree of [0, 1, 2, 3, 4] as const) {
    assert.deepEqual(radixGpuBytesPerSplat(degree), {
      sourceBytes: [32, 48, 64, 96, 128][degree],
      projectedBytes: 20,
      sorterBytes: 16,
    });
  }
  const sh4 = [
    "ply", "element vertex 12", ...Array.from({ length: 72 }, (_, i) => `property float f_rest_${i}`),
    "end_header",
  ].join("\n");
  assert.equal(parsePlyHeader(sh4, true)?.shDegree, 4);
  assert.equal(parsePlyHeader(sh4)?.shDegree, 3);
});

test("Radix startup scales per browser with scan size down to a five-second floor", () => {
  const setup = { width: 1920, height: 1080, frames: 1, browsers: 2, engine: "remotion", isRadix: true } as const;
  assert.equal(modelRenderSeconds({ ...setup, splatCount: 10_000_000 }).loadSeconds, 81.6);
  assert.equal(modelRenderSeconds({ ...setup, splatCount: 100 }).loadSeconds, 10);
});

test("the project phone selects the measured Radix plan or the frozen Spark estimates", () => {
  const root = mkdtempSync(join(tmpdir(), "review-estimates-"));
  const film = makeFilm({
    project: { name: "rig", engine: "hyperframes" },
    timeline: { fps: 30, frames: 1650, durationS: 55, rows: [] },
  });
  film.track.camera = { ...SAMPLE_CAM, k1: 0.035, ca: 0.0011, supersample: 1.3, overscanDeg: 7 };
  const choices = () => computeProjectRenderPlan(root, film, makeMachine()).choices;
  try {
    mkdirSync(join(root, "public"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "public", "scene.ply"), [
      "ply", "format binary_little_endian 1.0", "element vertex 5000000",
      ...Array.from({ length: 45 }, (_, i) => `property float f_rest_${i}`), "end_header", "",
    ].join("\n"));
    const phone = join(root, "src", "phone.ts");
    writeFileSync(phone, "export const getEngine = () => {};\n");
    assert.deepEqual(choices().map(c => [c.time.expectedSeconds, c.memory.gpuMiB, c.memory.diskMiB]), [
      [174, 1414, 169], [292, 1539, 575], [688, 1959, 3264],
    ]);
    film.project.engine = "playcanvas";
    const playcanvas = choices();
    writeFileSync(phone, 'export const ENGINE_KIND = "radix";\n');
    assert.deepEqual(choices(), playcanvas);

    film.project.engine = "hyperframes";
    const benchmark = {
      preview: { seconds: 130.672, peak: 1709, expectedDiskMiB: 169 },
      final: { seconds: 202.656, peak: 2001, expectedDiskMiB: 575 },
      "4k": { seconds: 533.156, peak: 2824, expectedDiskMiB: 3264 },
    };
    for (const { id, time, memory } of choices()) {
      const { seconds, peak, expectedDiskMiB } = benchmark[id];
      assert.ok(Math.abs(time.expectedSeconds / seconds - 1) < 0.10, `${id} wall time`);
      assert.ok(memory.gpuMiB !== null && memory.gpuMiB >= 1.05 * peak && memory.gpuMiB <= 1.15 * peak,
        `${id} GPU allowance`);
      assert.equal(memory.diskMiB, expectedDiskMiB);
    }
    // The measured 4K master was 1,649,202,224 bytes; HyperFrames holds a raw copy beside it while remuxing.
    const fourK = choices().find(c => c.id === "4k")!;
    assert.ok(fourK.memory.diskMiB! >= (2 * 1_649_202_224) / (1024 * 1024), "4K disk covers the measured master twice");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Spark and PlayCanvas GPU memory formulas and history measured peak override", () => {
  assert.equal(sparkGpuBytesPerSplat(0, false).totalBytes, 84);
  assert.equal(sparkGpuBytesPerSplat(3, false).totalBytes, 124);
  assert.equal(sparkGpuBytesPerSplat(3, true).totalBytes, 212);
  assert.equal(sparkAllocatedSplats(10_000_000), 2048 * 2048 * 3);

  assert.equal(playcanvasGpuBytesPerSplat(0, false).totalBytes, 68);
  assert.equal(playcanvasGpuBytesPerSplat(1, false).totalBytes, 84);
  assert.equal(playcanvasGpuBytesPerSplat(2, false).totalBytes, 104);
  assert.equal(playcanvasGpuBytesPerSplat(3, false).totalBytes, 132);
  assert.equal(playcanvasGpuBytesPerSplat(3, true).totalBytes, 134);

  const scan = {
    splatCount: 3_300_000,
    maxPlaceSplats: 3_300_000,
    shDegree: 0 as const,
    totalFileBytes: 3_300_000 * 56,
    files: [{ file: "scene.ply", splatCount: 3_300_000, shDegree: 0 as const, bytes: 3_300_000 * 56 }],
  };

  const est = estimateRenderMemory({
    engine: "remotion",
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1800,
    fps: 30,
    browsers: 1,
    cam: SAMPLE_CAM,
    extSplats: false,
    hasPortals: false,
    hasEffects: false,
    hasGlow: false,
    scan,
    gpuName: "RTX 6000",
    history: [],
  });
  assert.equal(est.gpuSource, "estimated");
  assert.ok(est.gpuMiB !== null && est.gpuMiB > 500);
  assert.ok(est.systemMiB !== null && est.systemMiB > 1000);
  assert.ok(est.diskMiB > 200);
  assert.equal(est.diskSource, "rule-of-thumb");

  // With measured peak and outputBytes in history
  const withHistory = estimateRenderMemory({
    engine: "remotion",
    choice: "final",
    width: 1920,
    height: 1080,
    frames: 1800,
    fps: 30,
    browsers: 1,
    cam: SAMPLE_CAM,
    extSplats: false,
    hasPortals: false,
    hasEffects: false,
    hasGlow: false,
    scan,
    gpuName: "RTX 6000",
    history: [
      {
        finishedAt: "2026-12-01T00:00:00Z",
        choice: "final",
        engine: "remotion",
        width: 1920,
        height: 1080,
        frames: 1800,
        seconds: 220,
        splatCount: 3_300_000,
        gpuName: "RTX 6000",
        peakGpuMemoryMiB: 3150,
        outputBytes: 300 * 1024 * 1024,
      },
    ],
  });
  assert.equal(withHistory.gpuSource, "measured");
  assert.equal(withHistory.gpuMiB, 3150);
  assert.equal(withHistory.diskSource, "history");
});

test("computeVerdict covers ready, tight, not_enough, and could_not_check with deciding numbers", () => {
  const baseMem: MemoryEstimate = {
    gpuMiB: 9216, // 9 GB
    gpuSource: "estimated",
    systemMiB: 4096,
    diskMiB: 1024,
    diskSource: "rule-of-thumb",
  };

  // Ready
  const ready = computeVerdict(baseMem, makeMachine());
  assert.equal(ready.kind, "ready");
  assert.match(ready.message, /9 GB of GPU memory/);
  assert.match(ready.message, /43 GB is free/);

  // Tight (> 80% of free GPU memory, still under total)
  const tightGpu = computeVerdict(
    baseMem,
    makeMachine({
      gpu: {
        index: 0,
        gpuCount: 1,
        name: "RTX",
        memoryTotalMiB: 16384,
        memoryUsedMiB: 6144,
        memoryFreeMiB: 10240, // 80% = 8192 < 9216
        unified: false,
        source: "nvidia-smi",
      },
    }),
  );
  assert.equal(tightGpu.kind, "tight");
  assert.match(tightGpu.message, /GPU memory/);

  // Not enough GPU (needs > total)
  const notEnoughGpu = computeVerdict(
    baseMem,
    makeMachine({
      gpu: {
        index: 0,
        gpuCount: 1,
        name: "RTX",
        memoryTotalMiB: 8192,
        memoryUsedMiB: 1024,
        memoryFreeMiB: 7168,
        unified: false,
        source: "nvidia-smi",
      },
    }),
  );
  assert.equal(notEnoughGpu.kind, "not_enough");
  assert.match(notEnoughGpu.message, /9 GB/);
  assert.match(notEnoughGpu.message, /8 GB/);

  // Not enough disk (needs > free disk)
  const notEnoughDisk = computeVerdict(
    { ...baseMem, diskMiB: 5120 },
    makeMachine({ diskFreeMiB: 2048 }),
  );
  assert.equal(notEnoughDisk.kind, "not_enough");
  assert.match(notEnoughDisk.message, /disk space/i);

  // Unified memory (macOS Apple Silicon): combined > total -> not_enough
  const notEnoughUnified = computeVerdict(
    { gpuMiB: 10240, gpuSource: "estimated", systemMiB: 8192, diskMiB: 512, diskSource: "rule-of-thumb" },
    makeMachine({
      platform: "darwin",
      gpu: {
        index: null,
        gpuCount: 1,
        name: "Apple M2",
        memoryTotalMiB: 16384,
        memoryUsedMiB: 4096,
        memoryFreeMiB: 12288,
        unified: true,
        source: "macos",
      },
      systemMemoryTotalMiB: 16384,
      systemMemoryFreeMiB: 12288,
    }),
  );
  assert.equal(notEnoughUnified.kind, "not_enough");
  assert.match(notEnoughUnified.message, /unified memory/i);

  // Could not check when GPU memory is unknown
  const unknownGpu = computeVerdict(
    baseMem,
    makeMachine({
      gpu: {
        index: null,
        gpuCount: null,
        name: null,
        memoryTotalMiB: null,
        memoryUsedMiB: null,
        memoryFreeMiB: null,
        unified: false,
        source: "unknown",
      },
    }),
  );
  assert.equal(unknownGpu.kind, "could_not_check");
  assert.match(unknownGpu.message, /GPU memory/);

  // Plain writing check: no em dashes, no "simply"
  for (const v of [ready, tightGpu, notEnoughGpu, notEnoughDisk, notEnoughUnified, unknownGpu]) {
    assert.equal(v.message.includes("\u2014"), false);
    assert.equal(/\bsimply\b/i.test(v.message), false);
  }
});

test("computeVerdict on a separate card with unknown free memory, and on shared memory past two thirds", { timeout: 5000 }, () => {
  const need = (gpuMiB: number): MemoryEstimate =>
    ({ gpuMiB, gpuSource: "estimated", systemMiB: 1024, diskMiB: 1024, diskSource: "rule-of-thumb" });
  const card = makeMachine({ platform: "win32", gpu: { index: null, gpuCount: 1, name: "AMD Radeon RX 7800 XT",
    memoryTotalMiB: 16384, memoryUsedMiB: null, memoryFreeMiB: null, unified: false, source: "windows" } });
  // The registry's size may belong to a chip that shares memory, or to a card that is gone. It warns and never blocks.
  assert.deepEqual(computeVerdict(need(20000), card), { kind: "tight",
    message: "Tight on GPU memory: needs about 20 GB of GPU memory; Windows reports 16 GB for AMD Radeon RX 7800 XT." });
  assert.equal(computeVerdict({ ...need(20000), systemMiB: 1e6 }, card).kind, "not_enough", "system memory is known");
  assert.equal(computeVerdict({ ...need(20000), diskMiB: 1e9 }, card).kind, "not_enough", "so is the disk");
  const smi = makeMachine({ gpu: { ...card.gpu, source: "nvidia-smi" } });
  assert.equal(computeVerdict(need(20000), smi).kind, "not_enough");
  for (const free of [30000, null]) {
    const chip = makeMachine({ platform: "win32", systemMemoryTotalMiB: 32768, systemMemoryFreeMiB: free, gpu: { ...card.gpu,
      name: "AMD Radeon(TM) Graphics", memoryTotalMiB: 32768, memoryFreeMiB: free, unified: true } });
    assert.equal(computeVerdict(need(32000), chip).kind, "tight");
  }
  assert.deepEqual(computeVerdict(need(8000), card),
    { kind: "could_not_check", message: "Could not check GPU memory on this computer." });

  const shared = (free: number | null) => makeMachine({ platform: "darwin", systemMemoryTotalMiB: 24576, systemMemoryFreeMiB: free,
    gpu: { index: null, gpuCount: 1, name: "Apple M2", memoryTotalMiB: 24576, memoryUsedMiB: null, memoryFreeMiB: free,
      unified: true, source: "macos" } });
  // All of the memory is free, so only the two thirds (16384) can decide.
  assert.equal(computeVerdict(need(16384), shared(24576)).kind, "ready");
  const over = computeVerdict(need(16385), shared(24576));
  assert.equal(over.kind, "tight");
  assert.match(over.message, /16 GB.*graphics.*24 GB/);
  // Every rule that was there before comes first.
  assert.match(computeVerdict(need(16385), shared(8192)).message, /^Tight on unified memory/);
  assert.equal(computeVerdict(need(24000), shared(24576)).kind, "not_enough");
  assert.equal(computeVerdict(need(16385), shared(null)).kind, "tight");
});

test("buildRenderPlan sizes choices from SHAPE and disables unknown engine with a reason", () => {
  const film916 = makeFilm({
    project: { name: "upright", engine: "hyperframes" },
    track: { ...makeFilm().track, shape: "9:16", size: [1080, 1920] },
  });
  const plan = buildRenderPlan({
    film: film916,
    machine: makeMachine(),
    scan: { splatCount: 2_000_000, maxPlaceSplats: 2_000_000, shDegree: 0, totalFileBytes: 1e8, files: [] },
    hasPrio: true,
    browsers: 1,
    outputFiles: {
      preview: "review/out/preview_v1.mp4",
      final: "out/upright_master_v1.mp4",
      "4k": "out/upright_v1_master_4k.mp4",
    },
    history: [],
  });
  assert.equal(plan.disabledReason, null);
  assert.deepEqual(
    plan.choices.map((c) => [c.id, c.width, c.height]),
    [
      ["preview", 360, 640],
      ["final", 1080, 1920],
      ["4k", 2160, 3840],
    ],
  );

  const unknownPlan = buildRenderPlan({
    film: makeFilm({ project: { name: "old", engine: "unknown" } }),
    machine: makeMachine(),
    scan: { splatCount: null, maxPlaceSplats: null, shDegree: 0, totalFileBytes: 0, files: [] },
    hasPrio: false,
    browsers: 1,
    outputFiles: {
      preview: "review/out/preview_v1.mp4",
      final: "out/old_master_v1.mp4",
      "4k": "out/old_v1_master_4k.mp4",
    },
    history: [],
  });
  assert.equal(unknownPlan.disabledReason, UNKNOWN_ENGINE_REASON);
  assert.equal(unknownPlan.choices.every((c) => c.command === null), true);
});

test("parseRemotionConcurrency reads uncommented Config.setConcurrency", () => {
  assert.equal(parseRemotionConcurrency("Config.setConcurrency(3);"), 3);
  assert.equal(
    parseRemotionConcurrency("// Config.setConcurrency(4);\nConfig.setConcurrency(1);"),
    1,
  );
  assert.equal(parseRemotionConcurrency("// no setting"), 1);
});

test("parseProgressLine parses real sample output lines for all three engines", () => {
  // PlayCanvas (scripts/pc-render.mts lines 295 & 377)
  assert.deepEqual(
    parseProgressLine("playcanvas", "  300 of 1810 frames, 0.464 s per frame"),
    { frame: 300, totalFrames: 1810 },
  );
  assert.deepEqual(
    parseProgressLine(
      "playcanvas",
      "out/demo_master_v1.mp4: 1810 frames, 1920x1080, final, depth of field splat, 840 s (0.464 s per frame; sort and draw 41 ms median), hardware GPU, every sort settled",
    ),
    { frame: 1810, totalFrames: 1810 },
  );
  assert.equal(parseProgressLine("playcanvas", "browser: HeadlessChrome/157"), null);

  // Remotion CLI
  assert.deepEqual(
    parseProgressLine("remotion", "Rendered 120/1800"),
    { frame: 120, totalFrames: 1800 },
  );
  assert.deepEqual(
    parseProgressLine("remotion", "\x1b[32mRendered 450/1800\x1b[0m, time remaining: 2m 10s"),
    { frame: 450, totalFrames: 1800 },
  );
  assert.deepEqual(
    parseProgressLine("remotion", "█ 300/1800 frames rendered | ⚡ 150/1800 frames encoded (8%)"),
    { frame: 300, totalFrames: 1800 },
  );
  assert.deepEqual(
    parseProgressLine("remotion", "Rendering frames 600/1800 (33%)"),
    { frame: 600, totalFrames: 1800 },
  );
  assert.deepEqual(
    parseProgressLine("remotion", "Encoded 1800/1800"),
    { frame: 1800, totalFrames: 1800 },
  );
  assert.equal(parseProgressLine("remotion", "Bundling 50%"), null);

  // HyperFrames (src/hf/app.ts line 136, CLI lines, JSON progress, tools/hf_render.py line 125)
  assert.deepEqual(
    parseProgressLine(
      "hyperframes",
      "[splat] drawn 300 (walk frame 299), sorts that did not settle: 0",
      1905,
    ),
    { frame: 300, totalFrames: 1905 },
  );
  assert.deepEqual(
    parseProgressLine("hyperframes", "Capturing frame 420/1905"),
    { frame: 420, totalFrames: 1905 },
  );
  assert.deepEqual(
    parseProgressLine("hyperframes", '@hf-progress {"type":"progress","frame":600,"totalFrames":1905}'),
    { frame: 600, totalFrames: 1905 },
  );
  assert.deepEqual(
    parseProgressLine(
      "hyperframes",
      "out/demo_master_v1.mp4: 1905 frames, 1920x1080, final, 233 s (0.122 s per frame, 1 worker(s)), hardware GPU, every sort settled",
    ),
    { frame: 1905, totalFrames: 1905 },
  );
  assert.equal(parseProgressLine("hyperframes", "[splat] gl renderer: ANGLE (NVIDIA)"), null);
});

test("appendRenderHistory and loadRenderHistory round-trip records cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "render-hist-"));
  try {
    assert.deepEqual(loadRenderHistory(dir), []);
    const rec: RenderHistoryRecord = {
      finishedAt: "2026-12-06T12:00:00Z",
      choice: "preview",
      engine: "remotion",
      width: 640,
      height: 360,
      frames: 900,
      seconds: 42.5,
      splatCount: 3_300_000,
      gpuName: "RTX 6000",
      peakGpuMemoryMiB: 1800,
      outputBytes: 12_345_678,
      outputFile: "review/out/preview_v1.mp4",
    };
    appendRenderHistory(dir, rec);
    const loaded = loadRenderHistory(dir);
    assert.equal(loaded.length, 1);
    assert.deepEqual(loaded[0], rec);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a draft effect on an effect-less film does not change the render plan", () => {
  const root = mkdtempSync(join(tmpdir(), "review-draft-plan-"));
  try {
    mkdirSync(join(root, "public"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "public", "scene.ply"), [
      "ply", "format binary_little_endian 1.0", "element vertex 5000000",
      ...Array.from({ length: 45 }, (_, i) => `property float f_rest_${i}`), "end_header", "",
    ].join("\n"));
    writeFileSync(join(root, "src", "phone.ts"), "export const getEngine = () => {};\n");
    const make = () => {
      const film = makeFilm({
        project: { name: "rig", engine: "playcanvas" },
        timeline: { fps: 30, frames: 1650, durationS: 55, rows: [] },
      });
      film.track.camera = { ...SAMPLE_CAM, k1: 0.035, ca: 0.0011, supersample: 1.3, overscanDeg: 7 };
      return film;
    };
    const plain = make();
    const drafted = make();
    drafted.track.fx = {
      glow: 0.5,
      glowKey: 1.05,
      items: [{ kind: "ripple", draft: true, draftId: 1, place: 0, t0: 1, anchor: [0, 0, 0], speed: 1, amp: 0.1, wave: 1, life: 1 }] as never,
    };
    const memory = (f: FilmDoc) => computeProjectRenderPlan(root, f, makeMachine()).choices.map((c) => c.memory);
    assert.deepEqual(memory(drafted), memory(plain));
    // a real effect still counts
    (drafted.track.fx.items[0] as { draft?: boolean }).draft = false;
    assert.notDeepEqual(memory(drafted), memory(plain));
    // with no drafts at all the glow counts exactly as before, even with no effect items
    const glowOnly = make();
    glowOnly.track.fx = { glow: 0.5, glowKey: 1.05, items: [] };
    const bloom = (f: FilmDoc) => memory(f).map((m) => JSON.stringify(m));
    assert.notDeepEqual(bloom(glowOnly), bloom(plain), "a glow with no items still counts its bloom");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a look has its own versions and memory, and omitting it preserves the entire plan", { timeout: 10_000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "look-plan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public"));
  mkdirSync(join(root, "out"));
  writeFileSync(join(root, "public/scene.ply"), "ply\nformat ascii 1.0\nelement vertex 5000000\nend_header\n");
  const film = makeFilm({ project: { name: "Queensboro", engine: "playcanvas" } });
  const plan = (look?: string) => computeProjectRenderPlan(root, film, makeMachine(), { look });
  const plain = plan();
  film.looks = ["blue", "white"].map(id => ({ id, name: id, background: null, fxKey: id, cues: [],
    fx: { items: [{ kind: "snow" }] as never, glow: 0.5, glowKey: 1 }, report: [], problem: null, repaintKey: null }));
  assert.deepEqual(plan(), plain);
  const blue = plan("blue");
  assert.equal(blue.look, "blue");
  assert.notDeepEqual(blue.choices[1].memory, plain.choices[1].memory);
  for (const c of blue.choices) {
    assert.deepEqual(c.command?.args, ["-I", "tools/render_look.py", "blue", "--choice", c.id, "--out", c.outputFile]);
    assert.match(c.outputFile, /_blue_/);
  }
  writeFileSync(join(root, blue.choices[1].outputFile), "");
  assert.match(plan("blue").choices[1].outputFile, /_blue_master_v2.mp4$/);
  assert.match(plan("white").choices[1].outputFile, /_white_master_v1.mp4$/);
  assert.deepEqual(plan(), plain);
  assert.throws(() => plan("../blue"), /look/i);
  film.looks[0].engines = ["remotion"];
  assert.throws(() => plan("blue"), /playcanvas/i);
});

test("Remotion sends original values or the prop's fx, background, clock and exposure", { timeout: 10_000 }, async () => {
  const { default: ts } = await import("typescript");
  const { readFileSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const source = readFileSync(new URL("../../adapters/remotion/src/Walkthrough.tsx", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const fx = { items: [] }, background = { color: [1, 0, 0] }, exposure = { ev: [1] };
  const calls: unknown[] = [];
  let done!: () => void;
  const imports: Record<string, unknown> = {
    react: { useLayoutEffect: (fn: () => void) => fn(), useRef: () => ({}), useState: () => [1] },
    "react/jsx-runtime": { jsx: () => {}, jsxs: () => {} },
    remotion: { useCurrentFrame: () => 0, useVideoConfig: () => ({}), staticFile: () => "", delayRender: () => 2,
      continueRender: (h: number) => { if (h === 2) done(); }, cancelRender: (e: Error) => { throw e; } },
    "./phone": { getEngine: (o: Record<string, unknown>) => { calls.push(o.fx, o.background); return {}; }, renderFrame: () => {} },
    "./track": { frameInputs: (...a: unknown[]) => calls.push(a[3], a[5]) },
    "./gfxItems": { GFX: { items: [] } }, "./gfxDesign": { needsFit: () => false, withoutFormations: (cfg: unknown) => cfg }, "./shape": { frameHFov: () => 60 },
    "./blocking": { BACKGROUND: background }, "./generated/exposure.json": { default: exposure },
    "./fxState": { FX: fx, FX_CLOCK: false },
  };
  const out = {} as { Walkthrough: (props: unknown) => void };
  runInNewContext(js, { exports: out, require: (name: string) => imports[name] ?? {} }, { timeout: 10_000 });
  const look = { fx: { items: [1] }, background: null, exposure: { ev: [2] } };
  for (const props of [{}, { look }, { look: { background } }])
    await new Promise<void>(resolve => { done = resolve; out.Walkthrough(props); });
  assert.deepEqual(calls, [fx, background, exposure, false, look.fx, undefined, look.exposure, true,
    undefined, background, exposure, false]);
});

test("look renders in the history leave the film's own estimates alone, and each look keeps its measurements", { timeout: 10_000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "look-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public"));
  writeFileSync(join(root, "public/scene.ply"), "ply\nformat ascii 1.0\nelement vertex 5000000\nend_header\n");
  const film = makeFilm({ project: { name: "Queensboro", engine: "hyperframes" } });
  const machine = makeMachine();
  const plan = (look?: string) => computeProjectRenderPlan(root, film, machine, { look }).choices[1];
  film.looks = ["blue", "white"].map(id => ({ id, name: id, background: null, fxKey: id, cues: [],
    fx: { items: [{ kind: "snow" }] as never, glow: 0.5, glowKey: 1 }, report: [], problem: null, repaintKey: null }));
  const record = { finishedAt: "2026-12-24T00:00:00Z", choice: "final" as const, engine: "hyperframes" as const, width: 1920, height: 1080,
    frames: film.track.frameCount, splatCount: 5_000_000, gpuName: machine.gpu.name };
  appendRenderHistory(root, { ...record, seconds: 200, peakGpuMemoryMiB: 2000 });
  const before = plan();
  assert.equal(before.time.expectedSeconds, 200);
  appendRenderHistory(root, { ...record, look: "blue", seconds: 900, peakGpuMemoryMiB: 9000 });
  assert.deepEqual(plan(), before);
  assert.equal(plan("blue").time.expectedSeconds, 900);
  assert.equal(plan("blue").memory.gpuMiB, 9000);
  // Another look starts from the film's speed, but not from the memory of a film without its effects.
  assert.equal(plan("white").time.expectedSeconds, 200);
  assert.notEqual(plan("white").memory.gpuSource, "measured");
});

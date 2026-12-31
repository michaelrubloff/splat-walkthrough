import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseShape, shapeSize, type SizeTier } from "../../core/src/shape.ts";
import type { PhoneCam } from "../../core/src/track.ts";
import { readProjectPhone, renameWithRetry } from "./film.mts";
import type { FilmDoc } from "./film-types.ts";
import { isLookId } from "./lookId.ts";
import { formatMiB, UNKNOWN_ENGINE_REASON } from "./renderFormat.ts";
import type {
  EngineKind,
  MachineFacts,
  MemoryEstimate,
  RenderChoiceId,
  RenderChoicePlan,
  RenderCommandSpec,
  RenderHistoryRecord,
  RenderPlan,
  RenderVerdict,
  TimeEstimate,
} from "./render-types.ts";

export { formatMiB, UNKNOWN_ENGINE_REASON };

const MIB = 1024 * 1024;
const REF_1080P_PIXELS = 1920 * 1080;
const PLY_HEADER_READ_BYTES = 64 * 1024;
// core/tools/previewscan.py writes scanin.PREVIEW_MARK as a complete header line.
const PREVIEW_MARK = "comment splat-walkthrough preview copy, not for final renders";

// Spark 2.4.0 texture array slice dimensions (review/node_modules/@sparkjsdev/spark/dist/spark.module.js, lines 562-563).
const SPARK_TEX_WIDTH = 2048;
const SPARK_TEX_HEIGHT = 2048;

type ShDegree = 0 | 1 | 2 | 3 | 4;
type PlyHeader = { splatCount: number; shDegree: ShDegree; previewOnly?: boolean };

export type ScanFileInfo = {
  file: string;
  splatCount: number | null;
  shDegree: ShDegree;
  bytes: number;
};

export type ProjectScanInfo = {
  previewFile?: string;
  splatCount: number | null;
  maxPlaceSplats: number | null;
  shDegree: ShDegree;
  totalFileBytes: number;
  files: ScanFileInfo[];
};

const CHOICE_META: Record<
  RenderChoiceId,
  { label: string; description: string; tier: SizeTier }
> = {
  preview: {
    label: "Preview render",
    description: "Draft render at preview size",
    tier: "preview",
  },
  final: {
    label: "Final render",
    description: "1080p final master",
    tier: "1080p",
  },
  "4k": {
    label: "4K render",
    description: "Native 4K master",
    tier: "4K",
  },
};

export const RENDER_CHOICES: readonly RenderChoiceId[] = ["preview", "final", "4k"];

/**
 * Parse the ASCII header of a 3DGS PLY file for vertex count and spherical-harmonics degree.
 * Returns null if the bytes do not contain a valid PLY header with an `element vertex` line.
 * Note: only `.ply` headers are parsed (`.spz` and `.sog` files are not parsed and yield a null
 * splat count, which causes the GPU verdict to report "Could not check GPU memory").
 */
export const parsePlyHeader = (
  headerData: Buffer | string,
  isRadix = false,
): PlyHeader | null => {
  const text = typeof headerData === "string" ? headerData : headerData.toString("latin1");
  const endIdx = text.search(/^end_header\r?$/m);
  if (endIdx < 0) return null;
  const header = text.slice(0, endIdx);
  if (!/^ply\r?$/m.test(header)) return null;

  const vertexMatch = /^element\s+vertex\s+(\d+)\b/m.exec(header);
  if (!vertexMatch) return null;
  const splatCount = Number(vertexMatch[1]);
  if (!Number.isSafeInteger(splatCount) || splatCount < 0) return null;

  let fRestCount = 0;
  let previewOnly = false;
  for (const line of header.split(/\r?\n/)) {
    if (line === PREVIEW_MARK) previewOnly = true;
    if (/^property\s+\S+\s+f_rest_\d+\b/.test(line.trim())) {
      fRestCount += 1;
    }
  }
  const firstDegreeProperties = isRadix ? 1 : 9;
  const shDegree = isRadix && fRestCount >= 72 ? 4 :
    fRestCount >= 45 ? 3 : fRestCount >= 24 ? 2 : fRestCount >= firstDegreeProperties ? 1 : 0;
  return { splatCount, shDegree, ...(previewOnly && { previewOnly }) };
};

const readPlyHeaderFromFile = (
  filePath: string,
  isRadix: boolean,
): PlyHeader | null => {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(PLY_HEADER_READ_BYTES);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    return parsePlyHeader(buf.subarray(0, bytesRead), isRadix);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
};

export const readProjectScanInfo = (projectDir: string, film: FilmDoc, isRadix = false): ProjectScanInfo => {
  const root = resolve(projectDir);
  const publicDir = resolve(root, "public");
  const placeFileGroups: string[][] = film.track.film?.places?.length
    ? film.track.film.places.map((p) => p.files)
    : [["scene.ply"]];

  const seen = new Map<string, ScanFileInfo>();
  let previewFile: string | undefined;
  let totalFileBytes = 0;
  let maxSh: ShDegree = 0;
  let allKnown = true;
  let totalSplats = 0;

  for (const group of placeFileGroups) {
    for (const file of group) {
      if (seen.has(file)) continue;
      const fullPath = resolve(publicDir, file);
      let bytes = 0;
      let splatCount: number | null = null;
      let shDegree: ShDegree = 0;
      try {
        const st = statSync(fullPath);
        if (st.isFile()) {
          bytes = st.size;
          const parsed = readPlyHeaderFromFile(fullPath, isRadix);
          if (parsed) {
            if (parsed.previewOnly) previewFile ??= file;
            splatCount = parsed.splatCount;
            shDegree = parsed.shDegree;
          }
        }
      } catch {
        // missing or unreadable file
      }
      totalFileBytes += bytes;
      if (shDegree > maxSh) maxSh = shDegree;
      if (splatCount === null) {
        allKnown = false;
      } else {
        totalSplats += splatCount;
      }
      seen.set(file, { file, splatCount, shDegree, bytes });
    }
  }

  let maxPlaceSplats: number | null = allKnown ? 0 : null;
  if (allKnown) {
    let best = 0;
    for (const group of placeFileGroups) {
      let sum = 0;
      for (const file of group) {
        sum += seen.get(file)?.splatCount ?? 0;
      }
      if (sum > best) best = sum;
    }
    maxPlaceSplats = best;
  }

  return {
    ...(previewFile && { previewFile }),
    splatCount: allKnown ? totalSplats : null,
    maxPlaceSplats,
    shDegree: maxSh,
    totalFileBytes,
    // The Radix phone uploads each occurrence, even when two places reference the same PLY.
    files: isRadix ? placeFileGroups.flat().map(file => seen.get(file)!) : Array.from(seen.values()),
  };
};

/**
 * Parse `Config.setConcurrency(<n>)` from a Remotion project's `remotion.config.ts`.
 * Defaults to 1 when absent or unparseable.
 */
export const parseRemotionConcurrency = (source: string): number => {
  for (const line of source.split(/\r?\n/)) {
    const stripped = line.replace(/\/\/.*$/, "");
    const m = /\bConfig\.setConcurrency\(\s*(\d+)\s*\)/.exec(stripped);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 1 && n <= 32) return n;
    }
  }
  return 1;
};

export const readRemotionConcurrency = (projectDir: string): number => {
  const cfgPath = resolve(projectDir, "remotion.config.ts");
  if (!existsSync(cfgPath)) return 1;
  try {
    return parseRemotionConcurrency(readFileSync(cfgPath, "utf8"));
  } catch {
    return 1;
  }
};

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Given existing filenames in a folder and a regex whose capture group 1 is the integer version,
 * return the next free version number (max existing + 1, starting at 1).
 */
export const nextFreeVersion = (existingNames: readonly string[], pattern: RegExp): number => {
  let maxVersion = 0;
  for (const name of existingNames) {
    const m = pattern.exec(name);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isSafeInteger(n) && n > maxVersion) {
      maxVersion = n;
    }
  }
  return maxVersion + 1;
};

export const outputFilePattern = (
  choice: RenderChoiceId,
  projectName: string,
  look?: string,
): { dir: string; format: (version: number) => string; regex: RegExp } => {
  const safeName = (projectName || "film") + (look ? "_" + look : "");
  const escaped = escapeRegex(safeName);
  if (choice === "preview" && look) {
    return {
      dir: "review/out",
      format: v => `review/out/${safeName}_preview_v${v}.mp4`,
      regex: new RegExp(`^${escaped}_preview_v(\\d+)\\.mp4$`, "i"),
    };
  }
  if (choice === "preview") {
    return {
      dir: "review/out",
      format: (v) => `review/out/preview_v${v}.mp4`,
      regex: /^preview_v(\d+)\.mp4$/i,
    };
  }
  if (choice === "final") {
    return {
      dir: "out",
      format: (v) => `out/${safeName}_master_v${v}.mp4`,
      regex: new RegExp(`^${escaped}_master_v(\\d+)\\.mp4$`, "i"),
    };
  }
  return {
    dir: "out",
    format: (v) => `out/${safeName}_v${v}_master_4k.mp4`,
    regex: new RegExp(`^${escaped}_v(\\d+)_master_4k\\.mp4$`, "i"),
  };
};

export const nextOutputFile = (
  projectDir: string,
  choice: RenderChoiceId,
  projectFolderName?: string,
  reserved?: ReadonlySet<string>,
  look?: string,
): string => {
  const root = resolve(projectDir);
  const name = projectFolderName ?? basename(root);
  const spec = outputFilePattern(choice, name, look);
  const targetDir = resolve(root, spec.dir);
  let entries: string[] = [];
  if (existsSync(targetDir)) {
    try {
      entries = readdirSync(targetDir);
    } catch {
      entries = [];
    }
  }
  let version = nextFreeVersion(entries, spec.regex);
  // `reserved` holds absolute paths still owned by a canceled render whose processes have not exited yet.
  const occupied = (file: string) => entries.includes(basename(file)) || existsSync(file) || reserved?.has(file);
  while (occupied(resolve(root, spec.format(version))) ||
         occupied(resolve(root, spec.format(version).replace(/\.mp4$/i, ".raw.mp4")))) {
    version += 1;
  }
  return spec.format(version);
};

/**
 * Build the exact render command for each engine as documented in `adapters/<engine>/ENGINE.md`.
 * - Remotion: runs through `tools/prio.py` when present (`ENGINE.md` uses it for Preview and Walkthrough;
 *   `youtube4k.py` uses `prio.run` for Walkthrough4K).
 * - HyperFrames: `tools/hf_render.py` calls `prio.run` internally (`ENGINE.md` runs it directly).
 * - PlayCanvas: `tools/pc_render.py` calls `ff.run(..., prio=True)` internally (`ENGINE.md` runs it directly).
 */
export const buildRenderCommand = (opts: {
  look?: string;
  engine: EngineKind;
  choice: RenderChoiceId;
  outputFile: string;
  hasPrio: boolean;
  python?: string;
}): RenderCommandSpec | null => {
  const py = opts.python ?? "python";
  const { engine, choice, outputFile, hasPrio } = opts;

  if (engine === "unknown") return null;
  if (opts.look) return { command: py, args: ["-I", "tools/render_look.py", opts.look, "--choice", choice, "--out", outputFile] };

  if (engine === "remotion") {
    let remotionArgs: string[];
    if (choice === "preview") {
      remotionArgs = [
        "npx",
        "remotion",
        "render",
        "Preview",
        outputFile,
        "--codec=h264",
        "--crf=20",
      ];
    } else if (choice === "final") {
      remotionArgs = [
        "npx",
        "remotion",
        "render",
        "Walkthrough",
        outputFile,
        "--props=tools/props_noaudio.json",
        "--codec=h264",
        "--crf=12",
        "--image-format=png",
      ];
    } else {
      remotionArgs = [
        "npx",
        "remotion",
        "render",
        "Walkthrough4K",
        outputFile,
        "--props=tools/props_noaudio.json",
        "--codec=h264",
        "--crf=10",
        "--image-format=png",
        "--color-space=bt709",
      ];
    }
    if (hasPrio) {
      return { command: py, args: ["-I", "tools/prio.py", "--", ...remotionArgs] };
    }
    return { command: remotionArgs[0], args: remotionArgs.slice(1) };
  }

  if (engine === "hyperframes") {
    if (choice === "preview") {
      return {
        command: py,
        args: ["-I", "tools/hf_render.py", "--out", outputFile, "--res", "preview", "--mode", "meter", "--crf", "20"],
      };
    }
    if (choice === "final") {
      return {
        command: py,
        args: ["-I", "tools/hf_render.py", "--out", outputFile],
      };
    }
    return {
      command: py,
      args: ["-I", "tools/hf_render.py", "--out", outputFile, "--res", "4K", "--crf", "10"],
    };
  }

  // PlayCanvas
  if (choice === "preview") {
    return {
      command: py,
      args: ["-I", "tools/pc_render.py", "--out", outputFile, "--res", "preview", "--mode", "meter", "--crf", "20"],
    };
  }
  if (choice === "final") {
    return {
      command: py,
      args: ["-I", "tools/pc_render.py", "--out", outputFile],
    };
  }
  return {
    command: py,
    args: ["-I", "tools/pc_render.py", "--out", outputFile, "--res", "4K", "--crf", "10"],
  };
};

const sameGpuName = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const normA = a?.trim().toLowerCase() || null;
  const normB = b?.trim().toLowerCase() || null;
  // Treat two unknown GPU names (both null) as the same machine in this project's own history.
  if (normA === null && normB === null) return true;
  if (normA === null || normB === null) return false;
  return normA === normB;
};

const choiceDisplayWord = (choice: RenderChoiceId): string =>
  choice === "4k" ? "4K" : choice;

// Shared render-time model parameters (total wall-clock seconds including start-up):
//   totalSeconds = loadSeconds + frames * (FIXED_PER_FRAME_S + PIXEL_COST_1080P_S * pxScale) * splatFactor * tabFactor
//
// Sources:
// - FIXED_PER_FRAME_S = 0.09 s and PIXEL_COST_1080P_S = 0.08 s:
//   - Small-frame fixed cost (sort + readback + IPC + encode): lessons/playcanvas.md:178 measured 0.126 s/frame
//     for a 320x180 meter pass on 10.9M splats (model: (0.09 + 0.08 * 0.028) * 10.9/8 = 0.126 s/frame).
//   - 1080p and 4K baseline: lessons/playcanvas.md [pc-speed] measured 0.12 s/frame at 1080p and 0.43 s/frame at 4K
//     on 3.3M splats (model: 0.17 s/frame at 1080p, 0.41 s/frame at 4K); lessons/hyperframes.md [hf-workers]
//     measured 0.122 s/frame at 1080p on 3.3M splats.
//   - Splat scaling above 8M splats: max(1, splatCount / 8_000_000).
//     At 10M splats 4K (lessons/rendering.md:32): model gives 0.51 s/frame vs measured 0.58 s/frame.
//     At 25M splats 1080p (lessons/rendering.md:39, adapters/remotion/ENGINE.md:50-51): model gives 0.53 s/frame
//     vs measured ~0.4 s/frame.
//   - Multi-tab concurrency factor (lessons/rendering.md:32 [concurrency]):
//     1 tab = 1.0, 2 tabs = 0.41 / 0.58, 3+ tabs = 0.38 / 0.58.
//   - Start-up (scan load and bundling) term:
//     Spark engines (lessons/rendering.md:33): ~20-25 s per tab for 10M splats -> max(5, splatCount / 10M * 22) * browsers.
//     PlayCanvas (lessons/playcanvas.md:298): 2 s for 3.3M splats -> max(2, splatCount / 3.3M * 2).
const LEGACY_FRAME_COST = { fixed: 0.09, pixelCost1080p: 0.08 };
// Least squares on render-only seconds/frame at 360p, 1080p and 4K.
// HyperFrames on an RTX PRO 6000 Blackwell, 1650 frames, 5M SH3 splats, one browser.
const RADIX_FRAME_COST = { fixed: 0.05329, pixelCost1080p: 0.06419 };
const RADIX_LOAD_PER_5M_S = 20.4; // median startup across the three renders

export const modelRenderSeconds = (opts: {
  width: number;
  height: number;
  frames: number;
  browsers: number;
  splatCount: number | null;
  engine: EngineKind;
  isRadix?: boolean;
}): { totalSeconds: number; loadSeconds: number; secondsPerFrame: number } => {
  const { width, height, frames, browsers, splatCount, engine } = opts;
  const pxScale = Math.max(1, width * height) / REF_1080P_PIXELS;
  const isRadix = opts.isRadix && engine !== "playcanvas";
  const { fixed, pixelCost1080p } = isRadix ? RADIX_FRAME_COST : LEGACY_FRAME_COST;
  // One scan and one browser cannot refit splatFactor or tabFactor. Keep both existing factors.
  const tabFactor = browsers >= 3 ? 0.38 / 0.58 : browsers === 2 ? 0.41 / 0.58 : 1;
  const splatFactor = splatCount !== null && splatCount > 0 ? Math.max(1, splatCount / 8_000_000) : 1;
  const secondsPerFrame = (fixed + pixelCost1080p * pxScale) * splatFactor * tabFactor;
  let loadSeconds: number;
  if (isRadix) {
    const perBrowser = splatCount === null ? RADIX_LOAD_PER_5M_S
      : Math.max(5, (splatCount / 5_000_000) * RADIX_LOAD_PER_5M_S);
    loadSeconds = perBrowser * Math.max(1, browsers);
  } else if (engine === "playcanvas") {
    loadSeconds = splatCount !== null && splatCount > 0 ? Math.max(2, (splatCount / 3_300_000) * 2) : 5;
  } else {
    const perBrowser = splatCount !== null && splatCount > 0 ? Math.max(5, (splatCount / 10_000_000) * 22) : 15;
    loadSeconds = perBrowser * Math.max(1, browsers);
  }
  return {
    totalSeconds: loadSeconds + frames * secondsPerFrame,
    loadSeconds,
    secondsPerFrame,
  };
};

/**
 * Estimate total wall-clock render duration (whole seconds, INCLUDING start-up/scan load to match
 * the total elapsed seconds recorded in `review/out/render-history.json`) from:
 * 1. This project's history for the same choice on the same GPU (+/- 25%), calibrated through
 *    `modelRenderSeconds` so start-up stays constant if the film length changes and equals
 *    `record.seconds` exactly when frame count and scan match.
 * 2. This project's history for another choice on the same GPU (+/- 50%), calibrating
 *    `modelRenderSeconds` by the ratio `record.seconds / model(record)` applied to `model(wanted)`
 *    instead of a bare pixel ratio (since fixed per-frame and start-up costs do not scale with pixels).
 * 3. Uncalibrated rule of thumb (`modelRenderSeconds`), range 0.5x to 3.0x.
 */
export const estimateRenderTime = (opts: {
  choice: RenderChoiceId;
  width: number;
  height: number;
  frames: number;
  browsers: number;
  gpuName: string | null;
  history: readonly RenderHistoryRecord[];
  splatCount?: number | null;
  engine?: EngineKind;
  isRadix?: boolean;
}): TimeEstimate => {
  const { choice, width, height, frames, browsers, gpuName, history, isRadix } = opts;
  const splatCount = opts.splatCount ?? null;
  const engine = opts.engine ?? "remotion";
  const wantedModel = modelRenderSeconds({ width, height, frames, browsers, splatCount, engine, isRadix });

  // 1. Same choice, same GPU (most recent valid record; includes start-up)
  for (let i = history.length - 1; i >= 0; i--) {
    const rec = history[i];
    if (
      rec.choice === choice &&
      rec.frames > 0 &&
      rec.seconds > 0 &&
      sameGpuName(rec.gpuName, gpuName)
    ) {
      const effectiveEngine = opts.engine ?? rec.engine ?? "remotion";
      const recModel = modelRenderSeconds({
        width: rec.width > 0 ? rec.width : width,
        height: rec.height > 0 ? rec.height : height,
        frames: rec.frames,
        browsers,
        splatCount: rec.splatCount ?? splatCount,
        engine: rec.engine ?? effectiveEngine,
        isRadix,
      });
      const wantedForRec = modelRenderSeconds({
        width,
        height,
        frames,
        browsers,
        splatCount: splatCount ?? rec.splatCount ?? null,
        engine: effectiveEngine,
        isRadix,
      });
      const ratio = recModel.totalSeconds > 0 ? rec.seconds / recModel.totalSeconds : 1;
      const expected = wantedForRec.totalSeconds * ratio;
      const spf = frames > 0 ? wantedForRec.secondsPerFrame * ratio : 0;
      return {
        minSeconds: Math.round(expected * 0.75),
        maxSeconds: Math.round(expected * 1.25),
        expectedSeconds: Math.round(expected),
        secondsPerFrame: Number(spf.toFixed(4)),
        source: "same-choice",
        note: "based on an earlier render on this GPU",
      };
    }
  }

  // 2. Another choice from this project's history, calibrating the shared model (includes start-up)
  for (let i = history.length - 1; i >= 0; i--) {
    const rec = history[i];
    if (
      rec.choice !== choice &&
      rec.frames > 0 &&
      rec.seconds > 0 &&
      rec.width > 0 &&
      rec.height > 0 &&
      sameGpuName(rec.gpuName, gpuName)
    ) {
      const effectiveEngine = opts.engine ?? rec.engine ?? "remotion";
      const recModel = modelRenderSeconds({
        width: rec.width,
        height: rec.height,
        frames: rec.frames,
        browsers,
        splatCount: rec.splatCount ?? splatCount,
        engine: rec.engine ?? effectiveEngine,
        isRadix,
      });
      const wantedForRec = modelRenderSeconds({
        width,
        height,
        frames,
        browsers,
        splatCount: splatCount ?? rec.splatCount ?? null,
        engine: effectiveEngine,
        isRadix,
      });
      const ratio = recModel.totalSeconds > 0 ? rec.seconds / recModel.totalSeconds : 1;
      const expected = wantedForRec.totalSeconds * ratio;
      const spf = wantedForRec.secondsPerFrame * ratio;
      return {
        minSeconds: Math.round(expected * 0.5),
        maxSeconds: Math.round(expected * 1.5),
        expectedSeconds: Math.round(expected),
        secondsPerFrame: Number(spf.toFixed(4)),
        source: "scaled",
        note: `scaled from an earlier ${choiceDisplayWord(rec.choice)} render`,
      };
    }
  }

  // 3. Rule of thumb grounded in lessons/rendering.md, lessons/hyperframes.md, lessons/playcanvas.md
  const expected = wantedModel.totalSeconds;
  return {
    minSeconds: Math.round(expected * 0.5),
    maxSeconds: Math.round(expected * 3.0),
    expectedSeconds: Math.round(expected),
    secondsPerFrame: Number(wantedModel.secondsPerFrame.toFixed(4)),
    source: "rule-of-thumb",
    note: "rough, no render has been timed on this computer yet",
  };
};

/**
 * Spark 2.4.0 texture array rounding (`getTextureSize` in spark.module.js lines 1554-1563):
 * width = 2048, height = min(2048, ceil(n / 2048)), depth = ceil(n / (width * height)).
 */
export const sparkAllocatedSplats = (numSplats: number): number => {
  if (numSplats <= 0) return 0;
  const w = SPARK_TEX_WIDTH;
  const h = Math.max(1, Math.min(SPARK_TEX_HEIGHT, Math.ceil(numSplats / w)));
  const d = Math.ceil(numSplats / (w * h));
  return w * h * d;
};

// TextureLayout.for in the vendored Radix package uses 1024-wide rows and at least two layers.
export const radixAllocatedSplats = (numSplats: number): number => {
  const rows = Math.max(1, Math.ceil(numSplats / 1024));
  const height = Math.min(4096, 2 ** Math.max(0, Math.floor(Math.log2(rows / 2))));
  const layers = Math.max(2, Math.ceil(rows / height));
  return 1024 * height * layers;
};

export const radixGpuBytesPerSplat = (shDegree: ShDegree) => ({
  // plyStream uploads extA/extB plus the degree's EXT_CHANNELS as uint32x4 textures.
  sourceBytes: 32 + [0, 16, 32, 64, 96][shDegree],
  projectedBytes: 16 + 4, // one EWA eye plus its sort key, both texture-padded
  sorterBytes: 8 + 8, // WebGPU compaction and radix-sort key/value pairs, per active splat
});

/**
 * Compute Spark 2.4.0 GPU bytes per splat from `review/node_modules/@sparkjsdev/spark/dist/spark.module.js`:
 *
 * PackedSplats (default, `extSplats = false`):
 * - Source `PackedSplats` (`maybeUpdateSource`, line 8222): RGBA32UI = 16 B/splat.
 * - Source SH (`ensureShTextures`, lines 8043-8106):
 *   sh1 RG32UI = 8 B, sh2 RGBA32UI = 16 B, sh3 RGBA32UI = 16 B.
 *   Source total: 16 (SH0), 24 (SH1), 40 (SH2), 56 (SH3) B/splat.
 * - `SparkRenderer` holds 3 `SplatAccumulator`s (lines 12309-12312: display + 2 pooled).
 *   Each accumulator (`ensureGenerate`, lines 11808-11835): RGBA32UI (16 B) + RGBA8 (4 B) = 20 B -> 60 B/splat.
 * - `orderingTexture` (`RGBA32UI`, 4 uint32 indices/texel, line 12628) = 4 B/splat.
 * - `Readback` target (`RGBA8`, line 8902) = 4 B/splat.
 *
 * ExtSplats (`film.extSplats = true`):
 * - Source `ExtSplats` (`updateTextures`, lines 11497-11498): 2 x RGBA32UI = 32 B/splat.
 * - Source SH (`ensureShTextures`, lines 11377-11442):
 *   sh1 RGBA32UI = 16 B, sh2 RGBA32UI = 16 B, sh3a+sh3b 2 x RGBA32UI = 32 B.
 *   Source total: 32 (SH0), 48 (SH1), 64 (SH2), 96 (SH3) B/splat.
 * - 3 x `SplatAccumulator` in ext mode (`ensureGenerate`, lines 11818-11828):
 *   2 x RGBA32UI (32 B) + RGBA8 (4 B) = 36 B each -> 108 B/splat.
 * - `orderingTexture` (4 B) + `Readback` (4 B) = 8 B/splat.
 */
export const sparkGpuBytesPerSplat = (
  shDegree: ShDegree,
  extSplats: boolean,
): { sourceBytes: number; rendererBytes: number; totalBytes: number } => {
  if (extSplats) {
    const sh = shDegree === 0 ? 0 : shDegree === 1 ? 16 : shDegree === 2 ? 32 : 64;
    const sourceBytes = 32 + sh;
    const rendererBytes = 3 * 36 + 4 + 4; // 116 B/splat
    return { sourceBytes, rendererBytes, totalBytes: sourceBytes + rendererBytes };
  }
  const sh = shDegree === 0 ? 0 : shDegree === 1 ? 8 : shDegree === 2 ? 24 : 40;
  const sourceBytes = 16 + sh;
  const rendererBytes = 3 * 20 + 4 + 4; // 68 B/splat
  return { sourceBytes, rendererBytes, totalBytes: sourceBytes + rendererBytes };
};

/**
 * Compute PlayCanvas 2.24.1 GPU bytes per splat for `GSPLATDATA_LARGE` (`adapters/playcanvas/src/pc/app.ts`
 * line 175: `gs.dataFormat = pc.GSPLATDATA_LARGE`, `unified: true`, `GSPLAT_RENDERER_RASTER_CPU_SORT`),
 * derived from `node_modules/playcanvas/build/playcanvas.mjs` (v2.24.1):
 *
 * - Source `GSplatResource` streams (`playcanvas.mjs` lines 46377-46398):
 *   splatColor PIXELFORMAT_RGBA16F (8 B) + transformA PIXELFORMAT_RGBA32U (16 B) +
 *   transformB PIXELFORMAT_RGBA16F (8 B) = 32 B/splat.
 * - Source SH streams (`playcanvas.mjs` lines 46382-46398):
 *   SH0: 0 B
 *   SH1: splatSH_1to3 RGBA32U (16 B) = 16 B/splat
 *   SH2: splatSH_1to3 RGBA32U (16 B) + splatSH_4to7 RGBA32U (16 B) + splatSH_8to11 R32U (4 B) = 36 B/splat
 *   SH3: splatSH_1to3 + splatSH_4to7 + splatSH_8to11 + splatSH_12to15 (4 x RGBA32U) = 64 B/splat.
 * - Unified work buffer in `GSPLATDATA_LARGE` mode (`playcanvas.mjs` lines 97264-97270):
 *   dataColor PIXELFORMAT_RGBA16F (8 B) + dataTransformA PIXELFORMAT_RGBA32U (16 B) +
 *   dataTransformB PIXELFORMAT_RG32U (8 B) = 32 B/splat
 *   (+ 2 B/splat R16U component id stream when `enableIds` is on for portals or effects).
 * - Order texture (`orderTexture`, R32U): 4 B/splat.
 */
export const playcanvasGpuBytesPerSplat = (
  shDegree: ShDegree,
  enableIds: boolean,
): { sourceBytes: number; rendererBytes: number; totalBytes: number } => {
  const sh = shDegree === 0 ? 0 : shDegree === 1 ? 16 : shDegree === 2 ? 36 : 64;
  const sourceBytes = 32 + sh;
  const rendererBytes = 32 + (enableIds ? 2 : 0) + 4;
  return { sourceBytes, rendererBytes, totalBytes: sourceBytes + rendererBytes };
};

const GPU_ESTIMATE_ALLOWANCE = 1.12;
// Least-squares fit to peak GPU MiB after subtracting scan and frame buffers on the timing rig.
// The pixel term covers WebGPU swap chain, readback and encoder staging per browser.
const RADIX_BROWSER_MIB = 923;
const RADIX_BYTES_PER_OUTPUT_PIXEL = 80;
const RADIX_GPU_ALLOWANCE = 1.10;

/**
 * Frame buffer GPU memory at `(width, height)`, derived from `core/src/phone.ts` (lines 153-174)
 * and `adapters/playcanvas/src/pc/app.ts` (lines 226-231):
 * - `rtRef` (oversized + supersampled): RGBA16F (8 B/px) with mipmaps (4/3x) + 32-bit depth (4 B/px).
 * - `rtA` / `rtSensor`: RGBA16F (8 B/px), no mipmaps, no depth.
 * - Backbuffer / `rtOut`: RGBA8 (4 B/px) x 2 (double-buffered).
 * - Optional bloom targets (when glow > 0): 2 x (refW/4 x refH/4) RGBA16F (8 B/px).
 */
export const frameBufferGpuBytes = (
  width: number,
  height: number,
  cam: PhoneCam,
  hasGlow: boolean,
): number => {
  const oTx = Math.tan((cam.hFov / 2) * (Math.PI / 180));
  const oTy = (oTx * height) / Math.max(1, width);
  const corner = 1 + cam.k1 + cam.ca;
  const refTanX = Math.tan(Math.atan(oTx * corner) + (cam.overscanDeg * Math.PI) / 180);
  const refTanY = Math.tan(Math.atan(oTy * (1 + cam.k1 * 0.4)) + (cam.overscanDeg * Math.PI) / 180);
  const ppu = (width / (2 * oTx)) * cam.supersample;
  const refW = Math.max(1, Math.round(2 * refTanX * ppu));
  const refH = Math.max(1, Math.round(2 * refTanY * ppu));

  const rtRefBytes = refW * refH * (8 * (4 / 3) + 4);
  const rtABytes = width * height * 8;
  const outBytes = width * height * 4 * 2;
  const bloomBytes = hasGlow ? 2 * Math.ceil(refW / 4) * Math.ceil(refH / 4) * 8 : 0;
  return Math.round(rtRefBytes + rtABytes + outBytes + bloomBytes);
};

export const estimateRenderMemory = (opts: {
  engine: EngineKind;
  isRadix?: boolean;
  choice: RenderChoiceId;
  width: number;
  height: number;
  frames: number;
  fps: number;
  browsers: number;
  cam: PhoneCam;
  extSplats: boolean;
  hasPortals: boolean;
  hasEffects: boolean;
  hasGlow: boolean;
  scan: ProjectScanInfo;
  gpuName: string | null;
  history: readonly RenderHistoryRecord[];
}): MemoryEstimate => {
  const {
    engine,
    choice,
    width,
    height,
    frames,
    fps,
    browsers,
    cam,
    extSplats,
    hasPortals,
    hasEffects,
    hasGlow,
    scan,
    gpuName,
    history,
  } = opts;

  const isRadix = opts.isRadix && engine !== "playcanvas";
  const durationS = fps > 0 ? frames / fps : frames / 30;
  const pxScale = (width * height) / REF_1080P_PIXELS;

  // --- GPU memory ---
  // Prefer a measured peak from this project's history for the same choice (and same GPU when known).
  let measuredGpuMiB: number | null = null;
  for (let i = history.length - 1; i >= 0; i--) {
    const rec = history[i];
    const gpuMatches = gpuName ? sameGpuName(rec.gpuName, gpuName) : true;
    if (
      rec.choice === choice &&
      gpuMatches &&
      typeof rec.peakGpuMemoryMiB === "number" &&
      Number.isFinite(rec.peakGpuMemoryMiB) &&
      rec.peakGpuMemoryMiB > 0
    ) {
      measuredGpuMiB = Math.round(rec.peakGpuMemoryMiB);
      break;
    }
  }

  let gpuMiB: number | null;
  let gpuSource: MemoryEstimate["gpuSource"];
  if (measuredGpuMiB !== null) {
    gpuMiB = measuredGpuMiB;
    gpuSource = "measured";
  } else if (scan.splatCount === null || engine === "unknown") {
    gpuMiB = null;
    gpuSource = "unknown";
  } else {
    const browserGpuOverheadBytes = isRadix
      ? RADIX_BROWSER_MIB * MIB + RADIX_BYTES_PER_OUTPUT_PIXEL * width * height
      : 256 * MIB;
    const fbBytes = frameBufferGpuBytes(width, height, cam, hasGlow);
    let scanGpuBytes = 0;

    if (engine === "playcanvas") {
      const pcPer = playcanvasGpuBytesPerSplat(scan.shDegree, hasPortals || hasEffects);
      // In PlayCanvas, every capture/sky is uploaded as a GSplatResource; unified work buffer holds
      // all active splats (in a 2-place portal film, each place layer has its own work buffer).
      scanGpuBytes = scan.splatCount * pcPer.totalBytes;
    } else if (isRadix) {
      for (const file of scan.files) {
        // GpuArrays.fromData takes ArrayData's capacity, aligned to groups of 4096 splats.
        const capacity = Math.max(1, Math.ceil((file.splatCount ?? 0) / 4096)) * 4096;
        scanGpuBytes += radixAllocatedSplats(capacity) * radixGpuBytesPerSplat(file.shDegree).sourceBytes;
      }
      const { projectedBytes, sorterBytes } = radixGpuBytesPerSplat(scan.shDegree);
      // Portal passes share one SplatRenderer and sorter, drawing one place at a time.
      const activeSplats = scan.maxPlaceSplats ?? scan.splatCount;
      scanGpuBytes += radixAllocatedSplats(activeSplats) * projectedBytes + activeSplats * sorterBytes;
    } else {
      // Spark (Remotion and HyperFrames)
      // Source textures are allocated per SplatMesh rounded up via getTextureSize();
      // SparkRenderer accumulators hold the active place (or both places in a portal film's two renderers).
      let sourceTotalBytes = 0;
      for (const f of scan.files) {
        const alloc = sparkAllocatedSplats(f.splatCount ?? 0);
        const per = sparkGpuBytesPerSplat(f.shDegree, extSplats);
        sourceTotalBytes += alloc * per.sourceBytes;
      }
      const accumSplats = hasPortals ? scan.splatCount : (scan.maxPlaceSplats ?? scan.splatCount);
      const accumAlloc = sparkAllocatedSplats(accumSplats);
      const perMax = sparkGpuBytesPerSplat(scan.shDegree, extSplats);
      const rendererTotalBytes = accumAlloc * perMax.rendererBytes;
      scanGpuBytes = sourceTotalBytes + rendererTotalBytes;
    }

    const perBrowserBytes = scanGpuBytes + fbBytes + browserGpuOverheadBytes;
    // An 8.6M-splat Spark film peaked 7 to 10% above its raw estimate, hence its 12% allowance.
    const allowance = isRadix ? RADIX_GPU_ALLOWANCE : GPU_ESTIMATE_ALLOWANCE;
    gpuMiB = Math.ceil((perBrowserBytes * browsers * allowance) / MIB);
    gpuSource = "estimated";
  }

  // --- System memory ---
  // Formula:
  //   driverAndEncoder (512 MiB for Node/Python + ffmpeg x264 lookahead)
  //   + browsers * (
  //       browserBase (512 MiB for headless Chrome renderer & JS heap)
  //       + scanCpuBytes (raw PLY load buffer + decoded CPU splat/SH arrays + CPU sort worker arrays;
  //         estimated as 1.5x scanFileBytes when file size is known, else splatCount * (64 + shDegree * 48))
  //       + rawFrameBufferBytes (width * height * 4 * 4 for JS/IPC/WebSocket frame ring)
  //     )
  let systemMiB: number | null = null;
  if (scan.splatCount !== null || scan.totalFileBytes > 0) {
    const scanCpuBytes =
      scan.totalFileBytes > 0
        ? Math.round(scan.totalFileBytes * 1.5)
        : (scan.splatCount ?? 0) * (64 + scan.shDegree * 48);
    const frameCpuBytes = width * height * 4 * 4;
    const perBrowserSys = 512 * MIB + scanCpuBytes + frameCpuBytes;
    const totalSys = 512 * MIB + browsers * perBrowserSys;
    systemMiB = Math.ceil(totalSys / MIB);
  }

  // --- Disk space ---
  // Formula:
  //   outputBytes (from bitrate of an earlier render of the same choice in history when outputBytes was
  //     recorded, otherwise stated H.264 rules scaled by pixel count:
  //     preview CRF 20 ~ 36 Mbit/s * pxScale (min 2 Mbit/s; a generous ceiling, 0.57 measured at 640x360),
  //     final CRF 12   ~ 35 Mbit/s * pxScale (24 measured at 1080p),
  //     4K CRF 10      ~ 60 Mbit/s * pxScale (= 240 Mbit/s at 3840x2160, as measured on 8 Dec 2026).
  //     The bitrate depends on the encoder and the scan, not the engine; erring high only costs disk headroom.
  //   + tempBytes:
  //     - Remotion: copies public/ into a temp bundle (scan.totalFileBytes) + in-flight PNG/JPEG frames
  //       (width * height * (choice === "preview" ? 0.35 : 1.5) * min(frames, browsers * 16))
  //     - HyperFrames: writes `<out>.raw.mp4` then copies with BT.709 tags to `<out>` before deleting raw,
  //       so peak disk holds 2x outputBytes (+ 16 MiB for hyperframes/ bundle; scene.ply is hard-linked)
  //     - PlayCanvas: streams directly to `<out>.raw.mp4` then renames atomically (+ 32 MiB bundle/logs)
  //   + 100 MiB safety margin for logs and container muxing.
  let outputBytes: number | null = null;
  let diskSource: MemoryEstimate["diskSource"] = "rule-of-thumb";
  for (let i = history.length - 1; i >= 0; i--) {
    const rec = history[i];
    if (
      rec.choice === choice &&
      typeof rec.outputBytes === "number" &&
      Number.isFinite(rec.outputBytes) &&
      rec.outputBytes > 0 &&
      rec.frames > 0
    ) {
      outputBytes = Math.round((rec.outputBytes / rec.frames) * frames);
      diskSource = "history";
      break;
    }
  }
  if (outputBytes === null) {
    let mbps: number;
    if (choice === "preview") {
      mbps = Math.max(2, 36 * pxScale);
    } else if (choice === "final") {
      mbps = Math.max(8, 35 * pxScale);
    } else {
      mbps = Math.max(20, 60 * pxScale);
    }
    outputBytes = Math.round(((mbps * 1_000_000) / 8) * durationS);
  }

  let tempBytes = 0;
  if (engine === "remotion") {
    const bytesPerTempFrame = choice === "preview" ? width * height * 0.35 : width * height * 1.5;
    const bufferedFrames = Math.min(frames, browsers * 16);
    tempBytes = scan.totalFileBytes + Math.round(bytesPerTempFrame * bufferedFrames);
  } else if (engine === "hyperframes") {
    tempBytes = outputBytes + 16 * MIB;
  } else if (engine === "playcanvas") {
    tempBytes = 32 * MIB;
  } else {
    tempBytes = outputBytes;
  }

  const diskMiB = Math.ceil((outputBytes + tempBytes + 100 * MIB) / MIB);

  return {
    gpuMiB,
    gpuSource,
    systemMiB,
    diskMiB,
    diskSource,
  };
};

/**
 * Produce a one-sentence verdict for this computer:
 * - "not_enough": needs more than the computer has (GPU or system memory, or unified total),
 *   or more disk than is free. A GPU size from the Windows registry only makes it "tight": its owner may be a chip that
 *   shares the system's memory, or a card that was removed.
 * - "tight": needs more than 80% of what is free now, or more than two thirds of a shared memory for the GPU part.
 * - "could_not_check": a required estimate or machine fact is unknown.
 * - "ready": everything fits with headroom, naming the deciding number.
 */
export const computeVerdict = (
  memory: MemoryEstimate,
  machine: MachineFacts,
): RenderVerdict => {
  const gpuNeed = memory.gpuMiB;
  const sysNeed = memory.systemMiB;
  const diskNeed = memory.diskMiB;

  const gpuTotal = machine.gpu.memoryTotalMiB;
  const gpuFree = machine.gpu.memoryFreeMiB;
  const sysTotal = machine.systemMemoryTotalMiB;
  const sysFree = machine.systemMemoryFreeMiB;
  const diskFree = machine.diskFreeMiB;

  // 1. Check hard limits ("not_enough")
  const reported = machine.gpu.source === "windows";
  if (reported) {
    // Checked with the tight limits.
  } else if (machine.gpu.unified) {
    if (gpuNeed !== null && sysNeed !== null && sysTotal !== null) {
      const combined = gpuNeed + sysNeed;
      if (combined > sysTotal) {
        return {
          kind: "not_enough",
          message: `Not enough memory: needs about ${formatMiB(combined)} of unified memory; this computer has ${formatMiB(sysTotal)}.`,
        };
      }
    }
  } else if (gpuNeed !== null && gpuTotal !== null && gpuNeed > gpuTotal) {
    return {
      kind: "not_enough",
      message: `Not enough GPU memory: needs about ${formatMiB(gpuNeed)} of GPU memory; this computer has ${formatMiB(gpuTotal)}.`,
    };
  }

  if (sysNeed !== null && sysTotal !== null && sysNeed > sysTotal) {
    return {
      kind: "not_enough",
      message: `Not enough system memory: needs about ${formatMiB(sysNeed)} of system memory; this computer has ${formatMiB(sysTotal)}.`,
    };
  }

  if (diskFree !== null && diskNeed > diskFree) {
    return {
      kind: "not_enough",
      message: `Not enough disk space: needs about ${formatMiB(diskNeed)} of disk space; ${formatMiB(diskFree)} is free.`,
    };
  }

  // 2. Check tight limits (> 80% of what is free now)
  if (reported && !machine.gpu.unified && gpuNeed !== null && gpuTotal !== null && gpuNeed > gpuTotal) {
    return {
      kind: "tight",
      message: `Tight on GPU memory: needs about ${formatMiB(gpuNeed)} of GPU memory; Windows reports ${formatMiB(gpuTotal)} for ${machine.gpu.name}.`,
    };
  }
  if (machine.gpu.unified) {
    if (gpuNeed !== null && sysNeed !== null && sysFree !== null) {
      const combined = gpuNeed + sysNeed;
      if (combined > 0.8 * sysFree) {
        return {
          kind: "tight",
          message: `Tight on unified memory: needs about ${formatMiB(combined)}; ${formatMiB(sysFree)} is free.`,
        };
      }
    }
  } else if (gpuNeed !== null && gpuFree !== null && gpuNeed > 0.8 * gpuFree) {
    return {
      kind: "tight",
      message: `Tight on GPU memory: needs about ${formatMiB(gpuNeed)} of GPU memory; ${formatMiB(gpuFree)} is free.`,
    };
  }

  if (sysNeed !== null && sysFree !== null && sysNeed > 0.8 * sysFree) {
    return {
      kind: "tight",
      message: `Tight on system memory: needs about ${formatMiB(sysNeed)} of system memory; ${formatMiB(sysFree)} is free.`,
    };
  }

  if (diskFree !== null && diskNeed > 0.8 * diskFree) {
    return {
      kind: "tight",
      message: `Tight on disk space: needs about ${formatMiB(diskNeed)} of disk space; ${formatMiB(diskFree)} is free.`,
    };
  }

  // A GPU that shares the system's memory may not use all of it. Where the limit is depends on the system.
  if (machine.gpu.unified && gpuNeed !== null && sysTotal !== null && gpuNeed > (sysTotal * 2) / 3) {
    return {
      kind: "tight",
      message: `Tight on unified memory: needs about ${formatMiB(gpuNeed)} for graphics, over two thirds of this computer's ${formatMiB(sysTotal)}.`,
    };
  }

  // 3. Check for unknown facts
  const missing: string[] = [];
  if (gpuNeed === null || gpuTotal === null || gpuFree === null) {
    missing.push("GPU memory");
  }
  if (sysNeed === null || sysTotal === null || sysFree === null) {
    missing.push("system memory");
  }
  if (diskFree === null) {
    missing.push("free disk space");
  }
  if (missing.length > 0) {
    const list =
      missing.length === 1
        ? missing[0]
        : missing.length === 2
          ? `${missing[0]} or ${missing[1]}`
          : `${missing.slice(0, -1).join(", ")}, or ${missing[missing.length - 1]}`;
    return {
      kind: "could_not_check",
      message: `Could not check ${list} on this computer.`,
    };
  }

  // 4. Ready: report the main deciding number (GPU memory, matching the brief's example,
  //    or unified memory on Apple Silicon).
  if (machine.gpu.unified) {
    const combined = gpuNeed! + sysNeed!;
    return {
      kind: "ready",
      message: `Ready: needs about ${formatMiB(combined)} of unified memory; ${formatMiB(sysFree!)} is free.`,
    };
  }
  return {
    kind: "ready",
    message: `Ready: needs about ${formatMiB(gpuNeed!)} of GPU memory; ${formatMiB(gpuFree!)} is free.`,
  };
};

export function renderLook(film: FilmDoc, id: unknown) {
  const look = film.looks?.find(l => l.id === id);
  if (!look || !isLookId(id)) throw Error("Choose a look id from this film.");
  if (look.problem) throw Error(look.problem);
  const engine = film.project.engine;
  if (engine === "unknown" || (look.engines && !look.engines.includes(engine)))
    throw Error(`Look ${id} cannot render with ${engine}.`);
  return look;
}

/**
 * Pure assembly of the complete RenderPlan for a project.
 */
export const buildRenderPlan = (opts: {
  look?: string;
  film: FilmDoc;
  isRadix?: boolean;
  machine: MachineFacts;
  scan: ProjectScanInfo;
  hasPrio: boolean;
  browsers: number;
  outputFiles: Record<RenderChoiceId, string>;
  history: readonly RenderHistoryRecord[];
  python?: string;
}): RenderPlan => {
  const { film, machine, scan, hasPrio, browsers, outputFiles, history, python } = opts;
  const engine = film.project.engine;
  const shape = parseShape(film.track.shape);
  const frames = film.timeline.frames;
  const fps = film.timeline.fps;
  const extSplats = Boolean(film.track.film?.extSplats);
  const hasPortals = Boolean(film.track.film?.portals?.length);
  // a render never has the window's drafts: they are not counted. Only a film that has drafts is filtered, so a film
  // without any is counted exactly as before (its glow counts even with no effect items).
  const fx = opts.look === undefined ? film.track.fx : renderLook(film, opts.look).fx;
  const fxItems = fx?.items ?? [];
  const hasDrafts = fxItems.some((it) => (it as { draft?: boolean }).draft);
  const realFx = hasDrafts ? fxItems.filter((it) => !(it as { draft?: boolean }).draft) : fxItems;
  const hasEffects = realFx.length > 0;
  const hasGlow = Boolean(
    (film.track.film?.look && film.track.film.look.glow > 0) ||
      (fx && (!hasDrafts || realFx.length > 0) && fx.glow > 0),
  );
  const effectiveBrowsers = engine === "remotion" ? Math.max(1, browsers) : 1;
  const disabledReason = engine === "unknown" ? UNKNOWN_ENGINE_REASON : scan.previewFile
    ? `public/${scan.previewFile} is a reduced preview copy. Restore the whole scan before rendering.`
    : null;

  const choices: RenderChoicePlan[] = RENDER_CHOICES.map((id) => {
    const meta = CHOICE_META[id];
    const [width, height] = shapeSize(shape, meta.tier);
    const outputFile = outputFiles[id];
    const command = disabledReason ? null : buildRenderCommand({
      look: opts.look,
      engine,
      choice: id,
      outputFile,
      hasPrio,
      python,
    });
    const time = estimateRenderTime({
      choice: id,
      width,
      height,
      frames,
      browsers: effectiveBrowsers,
      gpuName: machine.gpu.name,
      history,
      splatCount: scan.splatCount,
      engine,
      isRadix: opts.isRadix,
    });
    const memory = estimateRenderMemory({
      engine,
      isRadix: opts.isRadix,
      choice: id,
      width,
      height,
      frames,
      fps,
      browsers: effectiveBrowsers,
      cam: film.track.camera,
      extSplats,
      hasPortals,
      hasEffects,
      hasGlow,
      scan,
      gpuName: machine.gpu.name,
      history,
    });
    const verdict = computeVerdict(memory, machine);
    return {
      id,
      label: meta.label,
      description: meta.description,
      width,
      height,
      frames,
      outputFile,
      command,
      time,
      memory,
      verdict,
    };
  });

  return {
    engine,
    ...(opts.look && { look: opts.look }),
    disabledReason,
    stale: { ...film.stale },
    machine,
    splatCount: scan.splatCount,
    choices,
  };
};

// --- Render history persistence (`review/out/render-history.json`) ---

export const historyPathFor = (projectDir: string): string =>
  resolve(projectDir, "review", "out", "render-history.json");

export const loadRenderHistory = (projectDir: string): RenderHistoryRecord[] => {
  const file = historyPathFor(projectDir);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RenderHistoryRecord =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as RenderHistoryRecord).choice === "string" &&
        typeof (item as RenderHistoryRecord).frames === "number" &&
        typeof (item as RenderHistoryRecord).seconds === "number",
    );
  } catch {
    return [];
  }
};

export const appendRenderHistory = (
  projectDir: string,
  record: RenderHistoryRecord,
): RenderHistoryRecord[] => {
  const file = historyPathFor(projectDir);
  const existing = loadRenderHistory(projectDir);
  const next = [...existing, record];
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    renameWithRetry(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return next;
};

/**
 * The records an estimate may use, best last. A look can meter first and draws other effects, so it never changes the
 * film's own estimates. A look starts from the film's speed until it has renders of its own, but not from its memory.
 */
const historyFor = (records: RenderHistoryRecord[], look?: string): RenderHistoryRecord[] => {
  const plain = records.filter((r) => r.look === undefined);
  if (look === undefined) return plain;
  return [...plain.map((r) => ({ ...r, peakGpuMemoryMiB: null })), ...records.filter((r) => r.look === look)];
};

/**
 * Convenience helper that gathers project files, history, concurrency, and `tools/prio.py`
 * and builds the full RenderPlan.
 */
export const computeProjectRenderPlan = (
  projectDir: string,
  film: FilmDoc,
  machine: MachineFacts,
  opts?: { look?: string; python?: string; reservedOutputs?: ReadonlySet<string> },
): RenderPlan => {
  const root = resolve(projectDir);
  const { engine } = film.project;
  const isRadix = (engine === "hyperframes" || engine === "remotion") && readProjectPhone(root).isRadix;
  const scan = readProjectScanInfo(root, film, isRadix);
  const hasPrio = existsSync(join(root, "tools", "prio.py"));
  const browsers = film.project.engine === "remotion" ? readRemotionConcurrency(root) : 1;
  const reserved = opts?.reservedOutputs;
  const look = opts?.look === undefined ? undefined : renderLook(film, opts.look).id;
  const history = historyFor(loadRenderHistory(root), look);
  const outputFiles: Record<RenderChoiceId, string> = {
    preview: nextOutputFile(root, "preview", undefined, reserved, look),
    final: nextOutputFile(root, "final", undefined, reserved, look),
    "4k": nextOutputFile(root, "4k", undefined, reserved, look),
  };
  return buildRenderPlan({
    look,
    film,
    isRadix,
    machine,
    scan,
    hasPrio,
    browsers,
    outputFiles,
    history,
    python: opts?.python,
  });
};

// --- Progress parsers ---

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

export type ParsedProgress = {
  frame: number;
  totalFrames: number;
};

const clampProgress = (frame: number, totalFrames: number): ParsedProgress | null => {
  if (!Number.isFinite(frame) || !Number.isFinite(totalFrames) || totalFrames <= 0) return null;
  return {
    frame: Math.max(0, Math.min(Math.round(totalFrames), Math.round(frame))),
    totalFrames: Math.round(totalFrames),
  };
};

/**
 * Parse a single line of render output for frame progress.
 * Handles real output formats from each engine:
 * - PlayCanvas (`scripts/pc-render.mts` lines 295 & 377):
 *     `  300 of 1810 frames, 0.464 s per frame`
 *     `out/demo_master_v1.mp4: 1810 frames, 1920x1080, final, ...`
 * - Remotion (`npx remotion render`):
 *     `Rendered 120/1800`
 *     `Rendered 450/1800, time remaining: 2m 10s`
 *     `█ 300/1800 frames rendered | ⚡ 150/1800 frames encoded (8%)`
 *     `Rendering frames 600/1800 (33%)`
 *     `Encoded 1800/1800`
 * - HyperFrames (`src/hf/app.ts` line 136 via `tools/out/hf_render.log`, `hyperframes render`, and `tools/hf_render.py` line 125):
 *     `[splat] drawn 300 (walk frame 299), sorts that did not settle: 0`
 *     `Capturing 120/1800` / `Capturing frame 120/1800` / `Rendering 120/1800` / `Rendered 120/1800`
 *     `{"type":"progress","frame":120,"totalFrames":1800}` or `@hf-progress` JSON lines
 *     `out/demo_master_v1.mp4: 1800 frames, 1920x1080, final, 220 s (...)`
 */
export const parseProgressLine = (
  engine: EngineKind,
  rawLine: string,
  knownTotalFrames?: number,
): ParsedProgress | null => {
  const line = rawLine.replace(ANSI_RE, "").trim();
  if (!line) return null;

  if (engine === "playcanvas") {
    const stepMatch = /^(\d+)\s+of\s+(\d+)\s+frames\b/i.exec(line);
    if (stepMatch) {
      return clampProgress(Number(stepMatch[1]), Number(stepMatch[2]));
    }
    const doneMatch = /:\s*(\d+)\s+frames,\s*\d+x\d+,/i.exec(line);
    if (doneMatch) {
      const n = Number(doneMatch[1]);
      return clampProgress(n, knownTotalFrames && knownTotalFrames > 0 ? knownTotalFrames : n);
    }
    return null;
  }

  if (engine === "remotion") {
    // Prefer "rendered" counts when a line shows both rendered and encoded counts.
    const renderedPrefix = /\bRendered\s+(\d+)\s*\/\s*(\d+)\b/i.exec(line);
    if (renderedPrefix) {
      return clampProgress(Number(renderedPrefix[1]), Number(renderedPrefix[2]));
    }
    const framesRendered = /(\d+)\s*\/\s*(\d+)\s+frames?\s+rendered\b/i.exec(line);
    if (framesRendered) {
      return clampProgress(Number(framesRendered[1]), Number(framesRendered[2]));
    }
    const renderingFrames = /\bRendering(?:\s+frames?)?\s*\(?(\d+)\s*\/\s*(\d+)\)?/i.exec(line);
    if (renderingFrames) {
      return clampProgress(Number(renderingFrames[1]), Number(renderingFrames[2]));
    }
    const encodedMatch = /\bEncoded\s+(\d+)\s*\/\s*(\d+)\b/i.exec(line);
    if (encodedMatch) {
      return clampProgress(Number(encodedMatch[1]), Number(encodedMatch[2]));
    }
    const framesEncoded = /(\d+)\s*\/\s*(\d+)\s+frames?\s+encoded\b/i.exec(line);
    if (framesEncoded) {
      return clampProgress(Number(framesEncoded[1]), Number(framesEncoded[2]));
    }
    return null;
  }

  if (engine === "hyperframes") {
    // 1. Page log line written by src/hf/app.ts (into tools/out/hf_render.log)
    const splatDrawn = /\[splat\]\s+drawn\s+(\d+)\b/i.exec(line);
    if (splatDrawn && knownTotalFrames && knownTotalFrames > 0) {
      return clampProgress(Number(splatDrawn[1]), knownTotalFrames);
    }
    // 2. JSON progress line (e.g. @hf-progress or structured JSON)
    const jsonStart = line.indexOf("{");
    if (jsonStart >= 0) {
      try {
        const obj = JSON.parse(line.slice(jsonStart)) as Record<string, unknown>;
        const f =
          typeof obj.renderedFrames === "number"
            ? obj.renderedFrames
            : typeof obj.frame === "number"
              ? obj.frame
              : typeof obj.currentFrame === "number"
                ? obj.currentFrame
                : null;
        const tot =
          typeof obj.totalFrames === "number"
            ? obj.totalFrames
            : knownTotalFrames ?? null;
        if (f !== null && tot !== null && tot > 0) {
          return clampProgress(f, tot);
        }
      } catch {
        // not JSON
      }
    }
    // 3. CLI progress lines: "Capturing 120/1800", "Capturing frame 120/1800", "Rendering 120/1800", "frame 120 of 1800"
    const slashMatch = /\b(?:Capturing|Rendering|Rendered|Frame)\s+(?:frames?\s+)?(\d+)\s*\/\s*(\d+)\b/i.exec(
      line,
    );
    if (slashMatch) {
      return clampProgress(Number(slashMatch[1]), Number(slashMatch[2]));
    }
    const ofMatch = /\b(?:frame\s+)?(\d+)\s+of\s+(\d+)\s+frames?\b/i.exec(line);
    if (ofMatch) {
      return clampProgress(Number(ofMatch[1]), Number(ofMatch[2]));
    }
    // 4. Final summary line printed by tools/hf_render.py line 125
    const doneMatch = /:\s*(\d+)\s+frames,\s*\d+x\d+,/i.exec(line);
    if (doneMatch) {
      const n = Number(doneMatch[1]);
      return clampProgress(n, knownTotalFrames && knownTotalFrames > 0 ? knownTotalFrames : n);
    }
    return null;
  }

  return null;
};

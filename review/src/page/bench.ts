import type { FrameInputs, GpuInfo } from "../../../core/src/track.ts";
import type { Mode } from "@project/phone.ts";

/** Milliseconds per frame for each stage on the Spark engine, measured back to back with no playback clock. */
export type SparkBenchResult = {
  frames: number;
  /** Drawing a frame with the last finished sort (what live playback does), GPU work included. */
  drawMs: number;
  /** One full Spark update for a new camera: splats generated, depths read back, sorted in the worker. */
  sortMs: number;
  /** A settled frame: sort for this camera, then draw (what a paused frame and a render do). */
  exactMs: number;
};

/** Per-frame timings for the Radix engine, measured back to back with no playback clock. */
export type RadixBenchResult = {
  frames: number[];
  frameMs: number[];
  backend: string;
  adapter: string;
};

export type BenchResult = SparkBenchResult | RadixBenchResult;

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)];
};

export type RadixBenchEngine = {
  gpu: GpuInfo;
};

export const runRadixBench = async <E extends RadixBenchEngine>(opts: {
  engine: E;
  frames: number[];
  mode: Mode;
  fps: number;
  frameInput: (frame: number) => FrameInputs;
  gfxUpdate?: (timeS: number) => void;
  renderFrame: (engine: E, inp: FrameInputs, mode: Mode) => Promise<void>;
  now?: () => number;
}): Promise<RadixBenchResult> => {
  const now = opts.now ?? (() => performance.now());
  const frameMs: number[] = [];
  for (const f of opts.frames) {
    const inp = opts.frameInput(f);
    opts.gfxUpdate?.(inp.frame / opts.fps);
    const t0 = now();
    await opts.renderFrame(opts.engine, inp, opts.mode);
    frameMs.push(now() - t0);
  }
  return {
    frames: [...opts.frames],
    frameMs,
    backend: opts.engine.gpu.backend,
    adapter: opts.engine.gpu.adapter,
  };
};

export type SparkBenchEngine = {
  sortTries?: number;
  scene: unknown;
  refCam: unknown;
  beforeSortUpdate?: (spark: unknown) => void;
  spark: {
    update: (o: { scene: never; camera: never }) => Promise<unknown>;
    sorting?: boolean;
    sortDirty?: boolean;
  };
};

export const runSparkBench = async <E extends SparkBenchEngine>(opts: {
  engine: E;
  frames: number[];
  mode: Mode;
  fps: number;
  frameInput: (frame: number) => FrameInputs;
  gfxUpdate?: (timeS: number) => void;
  renderFrame: (engine: E, inp: FrameInputs, mode: Mode) => Promise<void>;
  gpuSync: () => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SparkBenchResult> => {
  const now = opts.now ?? (() => performance.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const prevSortTries = opts.engine.sortTries;
  const draw: number[] = [];
  const sort: number[] = [];
  const exact: number[] = [];
  try {
    for (const f of opts.frames) {
      const inp = opts.frameInput(f);
      opts.gfxUpdate?.(inp.frame / opts.fps);
      opts.engine.sortTries = 0;
      let t0 = now();
      await opts.renderFrame(opts.engine, inp, opts.mode);
      opts.gpuSync();
      draw.push(now() - t0);
      // Camera is now at this frame: time one complete sort for it.
      t0 = now();
      for (let i = 0; i < 500; i++) {
        opts.engine.beforeSortUpdate?.(opts.engine.spark);
        await opts.engine.spark.update({
          scene: opts.engine.scene as never,
          camera: opts.engine.refCam as never,
        });
        if (!opts.engine.spark.sorting && !opts.engine.spark.sortDirty) break;
        await sleep(1);
      }
      sort.push(now() - t0);
      opts.engine.sortTries = undefined;
      t0 = now();
      await opts.renderFrame(opts.engine, opts.frameInput(f + 1), opts.mode);
      opts.gpuSync();
      exact.push(now() - t0);
    }
  } finally {
    opts.engine.sortTries = prevSortTries;
  }
  return {
    frames: opts.frames.length,
    drawMs: median(draw),
    sortMs: median(sort),
    exactMs: median(exact),
  };
};

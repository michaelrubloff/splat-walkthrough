import type { GpuProfiler } from "@sparkjsdev/radix";
import type { RadixEngine } from "@project/phone.ts";

// Frame times for scripts/measure-speed.mts. The page loads this only with ?measure=1. It runs inside one operation of
// the view's queue, so nothing else draws meanwhile, and it puts back every setting it changes.
export type MeasureSpec = {
  /** Film frames, drawn in order in every pass. */
  frames: number[]; passes: number;
  /** The smaller picture live 4K playback uses. */
  light: boolean;
  params?: { minPixelRadius?: number; minContribution?: number; minAlpha?: number; maxStdDev?: number };
  /** Without the light fitted pieces throw on the scan. */
  noSpill?: boolean;
  /** Fitted pieces out of the picture, with their lamps off. Their targets stay. */
  hidePieces?: boolean;
  /** Time switching light on and off this often instead. */
  switches?: number;
  /** False leaves out the extra pass that times the GPU's steps. */
  gpu?: boolean;
};
export type MeasureResult = {
  /** Per pass, per frame: the draw with its wait for the GPU, and the graphics' update before it. */
  frameMs: number[][]; updateMs: number[][];
  switchMs?: { on: number[]; off: number[] };
  /** Milliseconds per frame of each step, or null when the browser gives no times. */
  gpu: Record<string, number> | null;
  splats: number; reference: [number, number]; backend: string; adapter: string;
};
export type MeasureTarget = {
  engine: Pick<RadixEngine, "renderer" | "splats" | "passA" | "passB" | "glow" | "fit" | "rtRef" | "gpu" | "debugNoSpill">;
  gfx?: { setVisible(on: boolean): void } | null;
  /** Take the light or the full picture size, and draw. */
  light(on: boolean): Promise<void>;
  /** Go back to the size the window had, and draw its frame. */
  restore(): Promise<void>;
  draw(frame: number): Promise<{ ms: number; updateMs: number }>;
};

export async function measureFrames(o: MeasureTarget, spec: MeasureSpec): Promise<MeasureResult> {
  const { engine: e } = o;
  const undo: (() => unknown)[] = [];
  function set<T extends object, K extends keyof T>(object: T, key: K, value: T[K]) {
    const had = Object.hasOwn(object, key), before = object[key];
    undo.push(() => {
      if (had) object[key] = before;
      else delete object[key];
    });
    object[key] = value;
  }
  const result: MeasureResult = { frameMs: [], updateMs: [], gpu: null, splats: 0, reference: [0, 0],
    backend: e.gpu.backend, adapter: e.gpu.adapter };
  let failure: { error: unknown } | undefined;
  try {
    undo.push(o.restore);
    await o.light(spec.light); // First: it replaces the targets and passes that are labeled below.
    if (spec.switches) {
      const switchMs = result.switchMs = { on: [] as number[], off: [] as number[] };
      for (let i = 0; i < spec.switches; i++) for (const on of [true, false]) {
        const start = performance.now();
        await o.light(on);
        switchMs[on ? "on" : "off"].push(performance.now() - start);
      }
    }
    const { minPixelRadius, minContribution, minAlpha, maxStdDev } = spec.params ?? {};
    const { params, objectParams } = e.splats;
    if (minPixelRadius !== undefined) set(objectParams, "minPixelRadius", minPixelRadius);
    if (minContribution !== undefined) set(objectParams, "minContribution", minContribution);
    if (minAlpha !== undefined) set(params, "minAlpha", minAlpha);
    if (maxStdDev !== undefined) set(params, "maxStdDev", maxStdDev);
    if (spec.noSpill) set(e, "debugNoSpill", true);
    if (spec.hidePieces && o.gfx) {
      const { gfx } = o;
      undo.push(() => gfx.setVisible(true));
      gfx.setVisible(false);
    }
    for (let pass = 0; pass < spec.passes; pass++) {
      const times = [], updates = [];
      for (const frame of spec.frames) {
        const { ms, updateMs } = await o.draw(frame);
        times.push(ms);
        updates.push(updateMs);
      }
      result.frameMs.push(times);
      result.updateMs.push(updates);
    }
    result.splats = e.splats.collection.count;
    result.reference = [e.rtRef.width, e.rtRef.height];
    const profiler = e.renderer.inspector as GpuProfiler | undefined;
    if (spec.passes && spec.gpu !== false && typeof profiler?.collect === "function") {
      result.gpu = await gpuSteps(profiler);
    }
  } catch (error) {
    failure = { error };
  }
  for (const restore of undo.reverse()) {
    try { await restore(); } catch (error) { failure ??= { error }; }
  }
  if (failure) throw failure.error;
  return result;

  // Timestamps cost a little, so they get a pass of their own after the timed ones.
  async function gpuSteps(profiler: GpuProfiler) {
    undo.push(() => { profiler.active = false; });
    profiler.active = true;
    set(profiler, "label", "splats"); // whatever is not named below
    const phase = <T,>(name: string, run: () => T) => profiler.phase(name, run);
    set(e.splats, "phase", phase);
    for (const [name, { quad }] of [["sensor", e.passA], ["isp", e.passB]] as const) {
      const { render } = quad;
      set(quad, "render", (...args) => phase(name, () => render.apply(quad, args)));
    }
    if (e.glow) {
      const { glow } = e;
      set(e, "glow", Object.assign((strength: number) => phase("glow", () => glow(strength)), { dispose: glow.dispose }));
    }
    if (e.fit) {
      const { fit } = e, { prepare, composite } = fit;
      set(fit, "prepare", (...args) => phase("graphics", () => prepare.apply(fit, args)));
      set(fit, "composite", (...args) => phase("graphics", () => composite.apply(fit, args)));
    }
    const total: Record<string, number> = {};
    let frames = 0;
    for (const frame of spec.frames) {
      profiler.beginFrame();
      await o.draw(frame);
      const times = await profiler.collect(); // After every frame: the browser holds a limited number of queries.
      if (!times?.frames) continue;
      frames += times.frames;
      for (const [name, ms] of Object.entries(times.gpu)) total[name] = (total[name] ?? 0) + ms * times.frames;
    }
    if (!Object.values(total).some(ms => ms > 0)) return null;
    return Object.fromEntries(Object.entries(total).map(([name, ms]) => [name, ms / frames]));
  }
}

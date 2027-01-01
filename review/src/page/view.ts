import { watchGraphics } from "./graphicsLoss.ts";
import { previewPlacement } from "./earlyTimeline.ts";
import * as THREE from "three";
import type { Comparison, ComparisonModule, Cut, VersionDef } from "@project/compare.ts";
import * as projectFxlib from "@project/fxlib.ts";
import * as projectGlow from "@project/glow.tsl.ts";
import * as projectPhone from "@project/phone.ts";
import {
  renderFrame,
  type Mode,
  type RadixEngine,
  type SparkEngine,
} from "@project/phone.ts";
import { GFX } from "@project/gfxItems.ts";
import { needsFit } from "@project/gfxDesign.ts";
import { cappedSize, thumbSize } from "./stillSize.ts";
import { buildGfx, type Gfx } from "@project/gfx.ts";
import { resolveGfx } from "@project/gfxResolve.ts";
import type { FxItem } from "../../../core/src/track.ts";
import type { Background, FilmDoc, Vec3 } from "../film-types.ts";
import { applyItemValues, setItemValue } from "./liveValues.ts";
import { scanUrl } from "./api.ts";
import { timing } from "./timing.ts";
import { gfxAt } from "./gfxFrame.ts";
import {
  runRadixBench,
  runSparkBench,
  type BenchResult,
  type RadixBenchResult,
  type SparkBenchResult,
} from "./bench.ts";
import { hexOf } from "./color.ts";
import { enginePathFor, type EnginePath } from "./enginePath.ts";
import { createFrameRunner } from "./frameRunner.ts";
import { rayOf, roomOf } from "./noteData.ts";
import { createResizeQueue } from "./resizeQueue.ts";
import { createFxSwap, refreshAir, type ScanTables } from "./remount.ts";
import { checkAllocation, createRadixResize, useLiveLight } from "./radixResize.ts";
import type { MeasureResult, MeasureSpec } from "./measure.ts";
import { createSharpener } from "./sharpen.ts";
import { createSortLoop } from "./sortLoop.ts";

export type { BenchResult, RadixBenchResult, SparkBenchResult };

export const supportsRadixResize = Boolean(projectPhone.reviewOptics);

// Test only. The replacement runs inside createFxSwap's validation scope.
export function swapFault(search: string) {
  const params = new URLSearchParams(search);
  if (params.get("test-fail-swap") !== "1") return;
  let armed = true;
  return (engine?: RadixEngine) => {
    if (!armed) return;
    armed = false;
    if (params.get("test-validation") !== "1") {
      timing?.step("test-throw");
      throw Error("Forced swap failure");
    }
    const context = engine!.renderer.getContext() as unknown as {
      getConfiguration(): { device: { createBuffer(desc: { size: number; usage: number }): { destroy(): void } } };
    };
    // MAP_READ may only be combined with COPY_DST. This is a GPU validation
    // error, not a synchronous WebIDL exception. Let the real scope catch it.
    context.getConfiguration().device.createBuffer({ size: 4, usage: 1 | 4 }).destroy();
    timing?.step("test-validation");
  };
}

// These exports are optional on the project's copy of the engine.
const { takeTables, syncEffectsGlow, replaceEffects, warmEffects } = projectPhone as Partial<Pick<
  typeof import("../../../core/src/phone.ts"), "takeTables" | "syncEffectsGlow" | "replaceEffects" | "warmEffects"
>>;
export type ViewOptions = {
  onLoss?: () => void;
  previewPose?: Pick<FilmDoc["track"]["scene"], "floor" | "rot" | "flipX">;
  onNotices?: (notices: string[]) => void;
  compare?: ComparisonModule;
  exactOnly?: boolean;
  backend?: "webgl2";
  preloaded?: ScanTables;
  stamps?: FilmDoc["scanStamps"];
  scanWorkers?: projectPhone.EngineOptions["scanWorkers"];
  scanCache?: ReturnType<typeof import("./scanCache.ts").createScanCache>;
  /** The first scan's name in scan/, for a page that ships another form of it (page/stand). */
  scanFile?: string;
  /** Show a saved scan's base color first. The caller must call View.sharpen after the first picture. */
  baseFirst?: boolean;
  /** Only for scripts/measure-speed.mts (timing.ts, measureOptions). */
  measure?: { backend?: "webgl2" };
};

export const LIVE_SORT_TRIES = 0;
const PORTAL_LIVE_SORT_TRIES = 1;

export const WEBGL2_FALLBACK_NOTICE =
  "This browser has no WebGPU. The window is using the slower fallback.";
export const GFX_UNAVAILABLE_NOTICE =
  "Graphics overlays are not available on this engine yet.";

export type PickResult = {
  world: Vec3;
  u: number;
  v: number;
  y: number;
  dist: number;
  ms: number;
};

export type LiveTickResult = {
  drawn: boolean;
  ms: number;
};

export type View = {
  compare?: {
    set(defs: VersionDef[]): Promise<void>;
    draw(frame: number, mode: Mode, cut: Cut): Promise<void>;
    recut(cut: Cut): Promise<void>;
    readonly draws: number;
    gpuBytes(): number | null;
  };
  enginePath: EnginePath;
  readonly liveLight?: boolean;
  /** The picture lacks view-dependent color, which is still loading. The canvas readers and bench wait for it. */
  readonly sharpening?: boolean;
  /** Finish the scan behind the first picture. The caller draws again afterwards. */
  sharpen?: () => Promise<void>;
  /** Resolves once the canvas holds the full picture. Never await it inside a queued operation. */
  complete?: () => Promise<void>;
  backend?: "webgpu" | "webgl2";
  notices: string[];
  drawLive: (frame: number, mode: Mode) => Promise<void>;
  drawLiveTick?: (frame: number, mode: Mode) => Promise<LiveTickResult>;
  drawExact: (frame: number, mode: Mode, checkSize?: boolean) => Promise<"exact" | "unsettled">;
  cancelPending?: () => void;
  isBusy?: () => boolean;
  idle?: () => Promise<void>;
  canvasPng: () => Promise<string>;
  /** The canvas as a JPEG data URL (for stills sent to the agent). */
  canvasJpeg: (maxSide?: number) => Promise<string>;
  bench: (frames: number[], mode: Mode) => Promise<BenchResult>;
  measure?: (spec: MeasureSpec) => Promise<MeasureResult>;
  canvasThumbJpeg: (targetWidth?: number) => Promise<string>;
  sortsPerSecond: () => number;
  sortError: () => string | null;
  hasGraphics: boolean;
  resize?: (size: [number, number], film?: FilmDoc) => Promise<void>;
  setFilm: (film: FilmDoc) => void;
  /** Change one Morph Lab value of the effect at `fxIndex` (an index into the film's fx items) now, without a reload. */
  setLiveValue: (fxIndex: number, key: string, value: number | number[]) => void;
  /** Take the live values of these fx items (the new film's) onto the items the engine reads. */
  applyValues: (items: FxItem[]) => void;
  setBackground: (bg: Background | null) => Promise<void>;
  pick: (frame: number, px: number, py: number) => Promise<PickResult | null>;
  dispose: () => Promise<void>;
  tables?: () => ScanTables;
  refreshAir?: () => Promise<void>;
  swapFx?: (film: FilmDoc) => Promise<void>;
  canSwapFx?: boolean;
  canRemount?: boolean;
  canReloadInPlace: boolean;
  canvas: HTMLCanvasElement;
  gl: string;
  softwareGpu: boolean;
};

const filmCamOf = (track: FilmDoc["track"]) => ({
  fps: track.fps,
  frames: track.frames.length,
  frameSize: (track.size ?? [1920, 1080]) as [number, number],
  hFov: track.camera.hFov,
  pose: (f: number) => ({ pos: track.frames[f].pos, quat: track.frames[f].quat }),
});

const yieldToPaint = (): Promise<void> =>
  new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    window.requestAnimationFrame(() => window.setTimeout(finish, 0));
    window.setTimeout(finish, 50);
  });

// A message, not a timer: a hidden window's timers wait a second each, and a scan can take fifty turns.
const yieldTurn = () => new Promise<void>(resolve => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    resolve();
  };
  port2.postMessage(0);
});

/**
 * The source canvas as a picture the 2D canvas can draw. A WebGPU canvas drawn straight into a 2D canvas comes out
 * black, so read it with toDataURL and decode that (this also works for WebGL canvases).
 */
const readCanvasImage = async (src: HTMLCanvasElement): Promise<HTMLImageElement> => {
  const img = new Image();
  img.src = src.toDataURL("image/png");
  await img.decode();
  return img;
};

/** The canvas as a JPEG data URL drawn at `size` (via a decoded copy, see readCanvasImage). */
const jpegAt = async (src: HTMLCanvasElement, size: [number, number]): Promise<string> => {
  const img = await readCanvasImage(src);
  const tmp = document.createElement("canvas");
  tmp.width = size[0];
  tmp.height = size[1];
  const ctx = tmp.getContext("2d");
  if (!ctx) return src.toDataURL("image/jpeg", 0.85);
  ctx.drawImage(img, 0, 0, size[0], size[1]);
  return tmp.toDataURL("image/jpeg", 0.85);
};

const makeThumbJpeg = (
  src: HTMLCanvasElement,
  fallbackW: number,
  fallbackH: number,
  targetWidth: number,
): Promise<string> => jpegAt(src, thumbSize(src.width || fallbackW, src.height || fallbackH, targetWidth));

/** The canvas as a JPEG whose long side is at most `maxSide` px (never enlarged). */
const makeCappedJpeg = (src: HTMLCanvasElement, fallbackW: number, fallbackH: number, maxSide: number): Promise<string> =>
  jpegAt(src, cappedSize(src.width || fallbackW, src.height || fallbackH, maxSide));

const createRadixView = async (
  host: HTMLElement,
  film: FilmDoc,
  size: [number, number],
  wantsLiveLight: (size: [number, number]) => boolean,
  watch: (engine: RadixEngine) => (() => void) | undefined,
  opts?: ViewOptions,
): Promise<View> => {
  const [width, height] = size;
  let currentFilm = film;

  const makeEngine = projectPhone.createEngine ?? projectPhone.getEngine;
  const canReloadInPlace = typeof projectPhone.createEngine === "function";
  // The engine's own copy: it reads its effect values from these items every frame, and the page's film must stay the file's values.
  let liveFx = opts?.compare ? undefined : structuredClone(currentFilm.track.fx);
  timing?.open("mount-start");
  const placement = previewPlacement(currentFilm.track, opts?.previewPose);
  const engine = (await makeEngine({
    width,
    height,
    host,
    plyUrl: scanUrl(opts?.scanFile ?? "scene.ply"),
    ...(opts?.scanWorkers && { scanWorkers: opts.scanWorkers }),
    ...(opts?.scanCache && { scanCache: opts.scanCache }),
    fileUrl: (file) => scanUrl(file),
    scene: placement.scene,
    cam: currentFilm.track.camera,
    film: placement.film,
    fx: liveFx,
    ...(currentFilm.track.repaint && { repaint: currentFilm.track.repaint }),
    ...(takeTables && { stamps: opts?.stamps ?? currentFilm.scanStamps, preloaded: opts?.preloaded }),
    fit: !opts?.compare && needsFit(GFX),
    hasGraphics: !opts?.compare && GFX.items.length > 0,
    // Fitted graphics take their light from the whole scan when they are built.
    ...(opts?.baseFirst && !needsFit(GFX) && { baseFirst: true }),
    ...(timing && { onMark: timing.open }),
    ...((opts?.backend || opts?.measure) && {
      debug: { ...(opts.backend && { backend: opts.backend }), ...(opts.measure && { profile: true, ...opts.measure }) },
    }),
    onGpu: (info) => {
      console.log(`[review] gpu: ${info.backend}, software=${info.software}, adapter=${info.adapter}`);
    },
  })) as RadixEngine;
  const stopWatching = watch(engine);
  timing?.open("engine-ready");
  if (opts?.measure) (engine.renderer.inspector as { active?: boolean }).active = false; // until measure asks for GPU times

  engine.renderer.domElement.style.objectFit = "contain";

  const supportsSky = (): boolean => currentFilm.supports.sky ?? currentFilm.supports.background;

  const applyBackground = (bg: Background | null): void => {
    if (bg !== null && "sky" in bg) {
      if (!supportsSky()) {
        throw new Error("this project's picture code draws flat colors only");
      }
      const makeSkyQuad = projectGlow.createSkyQuad;
      if (typeof makeSkyQuad !== "function") {
        throw new Error("this project's picture code draws flat colors only");
      }
      engine.skyQuad ??= makeSkyQuad(engine.renderer);
      const { top, low } = bg.sky;
      engine.clear = 0x000000;
      engine.bgSky = {
        top: new THREE.Color(top[0], top[1], top[2]),
        low: new THREE.Color(low[0], low[1], low[2]),
      };
      return;
    }
    engine.clear = bg === null ? 0x000000 : hexOf(bg.color);
    engine.bgSky = undefined;
  };

  if (
    currentFilm.background === null ||
    "color" in currentFilm.background ||
    supportsSky()
  ) {
    applyBackground(currentFilm.background);
  } else {
    applyBackground(null);
  }

  let gfx: Gfx | null = null;
  let gfxUnavailable = false;
  if (!opts?.compare && GFX.items.length > 0) {
    const beforeChildren = new Set(engine.scene.children);
    try {
      gfx = await buildGfx(engine, resolveGfx(GFX, filmCamOf(currentFilm.track)));
      gfx.setVisible(true);
      if (currentFilm.track.frames.length > 0) {
        await gfxAt(gfx, currentFilm.track.frames[0].frame / currentFilm.track.fps);
      }
    } catch (err) {
      gfx = null;
      gfxUnavailable = true;
      for (const child of [...engine.scene.children]) {
        if (!beforeChildren.has(child)) {
          engine.scene.remove(child);
        }
      }
      console.warn("[review] graphics overlays unavailable on Radix:", err);
    }
  }

  const notices: string[] = [];
  const currentNotices = () => engine.weatherProblem ? [engine.weatherProblem, ...notices] : notices;
  if (!supportsRadixResize) notices.push("This project's phone engine cannot switch size or shape.");
  if (engine.gpu.backend === "webgl2") {
    notices.push(WEBGL2_FALLBACK_NOTICE);
  }
  if (gfxUnavailable) {
    notices.push(GFX_UNAVAILABLE_NOTICE);
  }

  const frameInput = (frame: number) => {
    const frames = currentFilm.track.frames;
    if (frames.length === 0) {
      throw new Error("the film has no frames");
    }
    const idx = Math.max(0, Math.min(frames.length - 1, Math.round(frame)));
    return frames[idx];
  };

  const queue = createResizeQueue();
  const enqueueOp = queue.run;
  let currentSize = size;
  let lastFrame = 0;
  let lastMode: Mode = "final";
  const sharpener = createSharpener({
    stage: engine.stage, enqueue: enqueueOp, redraw: () => redraw(currentFilm), pause: yieldTurn,
  });
  let comparison: Comparison | undefined;
  let compare: View["compare"];
  let lastCut: Cut;
  // createPageBuild drops this entire block from the review window.
  splatComparePage: if (opts?.compare) {
    let definitions: VersionDef[] = [];
    let previousDraws = 0;
    compare = {
      set: defs => enqueueOp(async () => {
        const changed = defs.flatMap((d, i) => JSON.stringify(d) === JSON.stringify(definitions[i]) ? [] : [i]);
        if (comparison && defs.length === definitions.length && changed.length <= 1) {
          if (changed.length) await comparison.replace(changed[0], defs[changed[0]]);
        } else {
          previousDraws += comparison?.draws ?? 0;
          comparison?.dispose();
          comparison = undefined;
          comparison = opts.compare!.createComparison(engine, defs);
        }
        definitions = defs;
      }),
      draw: (frame, mode, cut) => enqueueOp(async () => {
        await checkAllocation(engine, () => comparison!.draw(frameInput(frame), mode, cut));
        lastFrame = frame;
        lastMode = mode;
        lastCut = cut;
      }),
      recut: cut => enqueueOp(async () => {
        await checkAllocation(engine, () => comparison!.recut(cut));
        lastCut = cut;
      }),
      get draws() { return previousDraws + (comparison?.draws ?? 0); },
      gpuBytes: () => {
        const memory = engine.renderer.info.memory as { total?: number };
        return memory.total ?? null;
      },
    };
  }
  const redraw = async (doc: FilmDoc) => {
    const input = doc.track.frames[Math.min(lastFrame, doc.track.frames.length - 1)];
    if (!input) throw new Error("The film has no frames.");
    splatComparePage: if (comparison) return comparison.draw(input, lastMode, lastCut ?? { kind: "swipe", at: 0.5 });
    await gfxAt(gfx, input.frame / doc.track.fps);
    await renderFrame(engine, input, lastMode);
    sharpener.drawn();
    timing?.draw(input.t ?? input.film?.t ?? input.frame / doc.track.fps);
  };
  const resizing = createRadixResize(engine, projectPhone.reviewOptics, redraw, syncEffectsGlow);
  const fault = swapFault(window.location.search);
  const swapFx = typeof replaceEffects === "function" && typeof warmEffects === "function" ? createFxSwap({
    engine, enqueue: enqueueOp, warm: warmEffects,
    replace: fault ? (...args) => { fault(engine); return replaceEffects(...args); } : replaceEffects,
    setLive: fx => { liveFx = fx; },
    onWeatherProblem: () => opts?.onNotices?.(currentNotices()),
    redraw: async doc => {
      await redraw(doc);
      currentFilm = doc;
    },
  }) : undefined;

  let lastDrawMs = 0;
  type FrameRequest = { frame: number; mode: Mode };
  const drawFrame = (req: FrameRequest, live: boolean) => enqueueOp(async () => {
    const inp = frameInput(req.frame);
    await resizing.draw(currentSize, currentFilm, live && wantsLiveLight(currentSize), async () => {
      await gfxAt(gfx, inp.frame / currentFilm.track.fps); // a screen's frame loads before the draw, as in a render
      const t0 = performance.now();
      await renderFrame(engine, inp, req.mode);
      lastDrawMs = performance.now() - t0;
      sharpener.drawn();
      timing?.draw(inp.t ?? inp.film?.t ?? inp.frame / currentFilm.track.fps);
    });
    lastFrame = Math.max(0, Math.round(req.frame));
    lastMode = req.mode;
  });
  const runner = createFrameRunner((req: FrameRequest) => drawFrame(req, true));

  return {
    enginePath: "radix",
    ...(compare && { compare }),
    hasGraphics: GFX.items.length > 0,
    get liveLight() { return resizing.liveLight; },
    get sharpening() { return sharpener.sharpening; },
    sharpen: sharpener.run,
    complete: () => sharpener.complete(async () => {}),
    backend: engine.gpu.backend,
    get notices() { return currentNotices(); },

    drawLive: async (frame: number, mode: Mode): Promise<void> => {
      await runner.tick({ frame, mode });
    },

    drawLiveTick: async (frame: number, mode: Mode): Promise<LiveTickResult> => {
      const drawn = await runner.tick({ frame, mode });
      return { drawn, ms: lastDrawMs };
    },

    drawExact: async (frame: number, mode: Mode, checkSize = false): Promise<"exact" | "unsettled"> => {
      await runner.idle();
      if (checkSize) await checkAllocation(engine, () => drawFrame({ frame, mode }, false));
      else await drawFrame({ frame, mode }, false);
      return "exact";
    },

    cancelPending: (): void => {
      runner.cancelPending();
    },

    isBusy: (): boolean => runner.isBusy(),

    idle: async (): Promise<void> => {
      await runner.idle();
      await queue.idle();
    },

    canvasPng: (): Promise<string> =>
      sharpener.complete(async () => {
        return engine.renderer.domElement.toDataURL("image/png");
      }),

    canvasJpeg: (maxSide = 1600): Promise<string> =>
      sharpener.complete(async () => makeCappedJpeg(engine.renderer.domElement, width, height, maxSide)),

    bench: (frames: number[], mode: Mode): Promise<BenchResult> =>
      sharpener.complete(async () => {
        runner.cancelPending();
        return runRadixBench({
          engine,
          frames,
          mode,
          fps: currentFilm.track.fps,
          frameInput,
          gfxUpdate: gfx ? (timeS) => gfx.update(timeS) : undefined,
          renderFrame: (e, inp, m) => renderFrame(e, inp, m),
        });
      }),

    ...(opts?.measure && {
      measure: async (spec: MeasureSpec) => {
        const { measureFrames } = await import("./measure.ts");
        const light = (on: boolean) => resizing.draw(currentSize, currentFilm, on, () => redraw(currentFilm));
        return sharpener.complete(() => measureFrames({
          engine, gfx, light,
          restore: () => light(wantsLiveLight(currentSize)),
          draw: async frame => {
            const input = frameInput(frame);
            const start = performance.now();
            await gfxAt(gfx, input.frame / currentFilm.track.fps);
            const drawing = performance.now();
            await renderFrame(engine, input, "final");
            return { ms: performance.now() - drawing, updateMs: drawing - start };
          },
        }, spec));
      },
    }),

    canvasThumbJpeg: (targetWidth = 320): Promise<string> =>
      sharpener.complete(async () => {
        return makeThumbJpeg(engine.renderer.domElement, width, height, targetWidth);
      }),

    sortsPerSecond: (): number => 0,

    sortError: (): string | null => null,

    setLiveValue: (fxIndex, key, value) => {
      setItemValue(liveFx?.items[fxIndex], key, value);
    },

    applyValues: (items) => {
      if (liveFx) applyItemValues(liveFx.items, items);
    },

    setFilm: (nextFilm: FilmDoc): void => {
      currentFilm = nextFilm;
    },

    resize: !supportsRadixResize ? undefined : (nextSize, nextFilm) => {
      return enqueueOp(async () => {
        const next = nextFilm ?? currentFilm;
        await resizing.resize(nextSize, next, currentFilm, wantsLiveLight(nextSize));
        currentFilm = next;
        currentSize = nextSize;
      });
    },

    setBackground: (bg: Background | null): Promise<void> =>
      enqueueOp(async () => {
        applyBackground(bg);
      }),

    pick: async (frame: number, px: number, py: number): Promise<PickResult | null> => {
      return enqueueOp(async () => {
        await yieldToPaint();
        const frames = currentFilm.track.frames;
        if (frames.length === 0) return null;
        const idx = Math.max(0, Math.min(frames.length - 1, Math.round(frame)));
        const pf =
          currentFilm.perFrame.length > 0
            ? currentFilm.perFrame[Math.min(idx, currentFilm.perFrame.length - 1)]
            : undefined;
        const place = pf ? pf.place : (frames[idx].film?.place ?? 0);
        if (typeof projectPhone.pickCapture !== "function") return null;

        const ray = rayOf(currentFilm, idx, px, py, currentSize);
        const origin = new THREE.Vector3(ray.origin[0], ray.origin[1], ray.origin[2]);
        const dir = new THREE.Vector3(ray.dir[0], ray.dir[1], ray.dir[2]);
        const t0 = performance.now();
        const hit = projectPhone.pickCapture(engine, origin, dir, place);
        const ms = +(performance.now() - t0).toFixed(1);
        if (!hit) return null;

        const p = hit.point;
        const dist = Number.isFinite(hit.distance)
          ? hit.distance
          : Math.hypot(p.x - ray.origin[0], p.y - ray.origin[1], p.z - ray.origin[2]);
        const { u, v } = roomOf(currentFilm.room, p.x, p.z);
        return {
          world: [p.x, p.y, p.z],
          u,
          v,
          y: p.y,
          dist,
          ms,
        };
      });
    },

    dispose: async (): Promise<void> => {
      stopWatching?.();
      opts?.scanCache?.dispose();
      sharpener.stop();
      runner.cancelPending();
      await runner.idle();
      await enqueueOp(async () => {
        try {
          splatComparePage: comparison?.dispose();
          resizing.dispose();
          projectPhone.disposeEngine?.(engine);
        } catch {
          // ignore
        }
        engine.renderer.domElement.remove();
        await new Promise<void>((res) => window.setTimeout(res, 50));
      });
    },

    tables: takeTables && (() => takeTables(engine)),
    canRemount: typeof takeTables === "function",
    canSwapFx: !!swapFx,
    swapFx,
    refreshAir: () => enqueueOp(async () => {
      const input = frameInput(lastFrame);
      await refreshAir(engine, input.t ?? input.film?.t ?? input.frame / currentFilm.track.fps, () => redraw(currentFilm));
    }),
    canReloadInPlace,
    canvas: engine.renderer.domElement,
    gl: engine.gpu.adapter,
    softwareGpu: engine.gpu.software,
  };
};

const createSparkView = async (
  host: HTMLElement,
  film: FilmDoc,
  size: [number, number],
  watch: (engine: SparkEngine) => (() => void) | undefined,
  opts?: ViewOptions,
): Promise<View> => {
  const [width, height] = size;
  let currentFilm = film;

  const makeEngine = projectPhone.createEngine ?? projectPhone.getEngine;
  const canReloadInPlace = typeof projectPhone.createEngine === "function";
  // The engine's own copy: it reads its effect values from these items every frame, and the page's film must stay the file's values.
  const liveFx = structuredClone(currentFilm.track.fx);
  timing?.open("mount-start");
  const placement = previewPlacement(currentFilm.track, opts?.previewPose);
  const engine = (await makeEngine({
    width,
    height,
    host,
    plyUrl: scanUrl("scene.ply"),
    ...(opts?.scanWorkers && { scanWorkers: opts.scanWorkers }),
    fileUrl: (file) => scanUrl(file),
    scene: placement.scene,
    cam: currentFilm.track.camera,
    film: placement.film,
    fx: liveFx,
  })) as SparkEngine;
  const stopWatching = watch(engine);
  timing?.open("engine-ready");

  const supportsSky = (): boolean => currentFilm.supports.sky ?? currentFilm.supports.background;

  const applyBackground = (bg: Background | null): void => {
    if (bg !== null && "sky" in bg) {
      if (!supportsSky()) {
        throw new Error("this project's picture code draws flat colors only");
      }
      const makeSkyQuad = projectFxlib.createSkyQuad;
      if (typeof makeSkyQuad !== "function") {
        throw new Error("this project's picture code draws flat colors only");
      }
      engine.skyQuad ??= makeSkyQuad(engine.renderer);
      const { top, low } = bg.sky;
      engine.clear = 0x000000;
      engine.bgSky = {
        top: new THREE.Color(top[0], top[1], top[2]),
        low: new THREE.Color(low[0], low[1], low[2]),
      };
      return;
    }
    engine.clear = bg === null ? 0x000000 : hexOf(bg.color);
    if (supportsSky() || "bgSky" in engine) {
      engine.bgSky = undefined;
    }
  };

  if (
    currentFilm.background === null ||
    "color" in currentFilm.background ||
    supportsSky()
  ) {
    applyBackground(currentFilm.background);
  } else {
    applyBackground(null);
  }

  let gfx: Gfx | null = null;
  if (GFX.items.length > 0) {
    gfx = await buildGfx(engine, resolveGfx(GFX, filmCamOf(currentFilm.track)));
    gfx.setVisible(true);
    if (currentFilm.track.frames.length > 0) {
      gfx.update(currentFilm.track.frames[0].frame / currentFilm.track.fps);
    }
  }

  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const frameInput = (frame: number) => {
    const frames = currentFilm.track.frames;
    if (frames.length === 0) {
      throw new Error("the film has no frames");
    }
    const idx = Math.max(0, Math.min(frames.length - 1, Math.round(frame)));
    return frames[idx];
  };

  const useBackgroundSort =
    !engine.portals &&
    (engine.layers?.length ?? 1) <= 1 &&
    typeof engine.spark?.update === "function";
  const sortLoop = createSortLoop(() => {
    engine.beforeSortUpdate?.(engine.spark);
    return engine.spark.update({ scene: engine.scene, camera: engine.refCam });
  });

  return {
    enginePath: "spark",
    hasGraphics: GFX.items.length > 0,
    notices: [],

    drawLive: (frame: number, mode: Mode): Promise<void> =>
      enqueue(async () => {
        const inp = frameInput(frame);
        const prevSortTries = engine.sortTries;
        engine.sortTries = useBackgroundSort ? LIVE_SORT_TRIES : PORTAL_LIVE_SORT_TRIES;
        try {
          gfx?.update(inp.frame / currentFilm.track.fps);
          await renderFrame(engine, inp, mode);
          timing?.draw(inp.t ?? inp.film?.t ?? inp.frame / currentFilm.track.fps);
        } finally {
          engine.sortTries = prevSortTries;
        }
        if (useBackgroundSort) {
          sortLoop.kick();
        }
      }),

    drawExact: (frame: number, mode: Mode, checkSize = false): Promise<"exact" | "unsettled"> =>
      enqueue(async () => {
        if (useBackgroundSort) {
          await sortLoop.idle();
        }
        const inp = frameInput(frame);
        const prevSortTries = engine.sortTries;
        engine.sortTries = undefined;
        try {
          gfx?.update(inp.frame / currentFilm.track.fps);
          const gaveUpBefore = engine.sortGaveUp;
          await renderFrame(engine, inp, mode);
          timing?.draw(inp.t ?? inp.film?.t ?? inp.frame / currentFilm.track.fps);
          if (engine.sortGaveUp > gaveUpBefore) {
            const gaveUpRetry = engine.sortGaveUp;
            await renderFrame(engine, inp, mode);
            return engine.sortGaveUp > gaveUpRetry ? "unsettled" : "exact";
          }
          return "exact";
        } finally {
          engine.sortTries = prevSortTries;
          if (checkSize && engine.renderer.getContext().isContextLost()) throw Error("The graphics device was lost. Retry the draft.");
        }
      }),

    canvasPng: (): Promise<string> =>
      enqueue(async () => engine.renderer.domElement.toDataURL("image/png")),

    canvasJpeg: (maxSide = 1600): Promise<string> =>
      enqueue(async () => makeCappedJpeg(engine.renderer.domElement, width, height, maxSide)),

    bench: (frames: number[], mode: Mode): Promise<BenchResult> =>
      enqueue(async () => {
        if (useBackgroundSort) await sortLoop.idle();
        const gl = engine.renderer.getContext() as WebGL2RenderingContext;
        const px = new Uint8Array(4);
        // readPixels into client memory waits for the GPU, so each time includes the GPU work and not only the
        // queued calls. Spark's own readback may leave a PIXEL_PACK buffer bound, which would turn this read into an
        // error (and no wait), so unbind it for the read and put it back.
        const gpuSync = (): void => {
          const pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) as WebGLBuffer | null;
          if (pack) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          if (pack) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
        };
        return runSparkBench({
          engine,
          frames,
          mode,
          fps: currentFilm.track.fps,
          frameInput,
          gfxUpdate: gfx ? (timeS) => gfx.update(timeS) : undefined,
          renderFrame: (e, inp, m) => renderFrame(e, inp, m),
          gpuSync,
        });
      }),

    canvasThumbJpeg: (targetWidth = 320): Promise<string> =>
      enqueue(async () => makeThumbJpeg(engine.renderer.domElement, width, height, targetWidth)),

    sortsPerSecond: (): number => sortLoop.perSecond(),

    sortError: (): string | null => sortLoop.repeatedError(),

    setLiveValue: (fxIndex, key, value) => {
      setItemValue(liveFx?.items[fxIndex], key, value);
    },

    applyValues: (items) => {
      if (liveFx) applyItemValues(liveFx.items, items);
    },

    setFilm: (nextFilm: FilmDoc): void => {
      currentFilm = nextFilm;
    },

    setBackground: (bg: Background | null): Promise<void> =>
      enqueue(async () => {
        applyBackground(bg);
      }),

    pick: async (frame: number, px: number, py: number): Promise<PickResult | null> => {
      await yieldToPaint();
      return enqueue(async () => {
        const frames = currentFilm.track.frames;
        if (frames.length === 0) return null;
        const idx = Math.max(0, Math.min(frames.length - 1, Math.round(frame)));
        const pf =
          currentFilm.perFrame.length > 0
            ? currentFilm.perFrame[Math.min(idx, currentFilm.perFrame.length - 1)]
            : undefined;
        const place = pf ? pf.place : (frames[idx].film?.place ?? 0);
        const mesh = engine.layers?.[place]?.[0] as THREE.Object3D | undefined;
        if (!mesh || typeof mesh.raycast !== "function") return null;

        mesh.updateMatrixWorld(true);
        const ray = rayOf(currentFilm, idx, px, py, size);
        const raycaster = new THREE.Raycaster(
          new THREE.Vector3(ray.origin[0], ray.origin[1], ray.origin[2]),
          new THREE.Vector3(ray.dir[0], ray.dir[1], ray.dir[2]),
          0.1,
          currentFilm.track.film?.far ?? 200,
        );
        const t0 = performance.now();
        const hits = raycaster.intersectObject(mesh, false);
        const ms = +(performance.now() - t0).toFixed(1);
        if (hits.length === 0) return null;

        const hit = hits[0];
        const p = hit.point;
        const dist = Number.isFinite(hit.distance)
          ? hit.distance
          : Math.hypot(p.x - ray.origin[0], p.y - ray.origin[1], p.z - ray.origin[2]);
        const { u, v } = roomOf(currentFilm.room, p.x, p.z);
        return {
          world: [p.x, p.y, p.z],
          u,
          v,
          y: p.y,
          dist,
          ms,
        };
      });
    },

    dispose: async (): Promise<void> => {
      stopWatching?.();
      await enqueue(async () => {
        if (useBackgroundSort) {
          await sortLoop.idle();
        }
        try {
          engine.spark.dispose?.();
        } catch {
          // ignore
        }
        try {
          engine.portals?.behindRenderer?.dispose?.();
          engine.portals?.dispose?.();
        } catch {
          // ignore
        }
        if (engine.layers) {
          for (const group of engine.layers) {
            for (const mesh of group) {
              try {
                (mesh as { dispose?: () => void }).dispose?.();
              } catch {
                // ignore
              }
            }
          }
        }
        try {
          engine.rtRef?.dispose();
          engine.rtA?.dispose();
          engine.passA?.mat.dispose();
          engine.passB?.mat.dispose();
        } catch {
          // ignore
        }
        try {
          engine.renderer.forceContextLoss();
        } catch {
          // ignore
        }
        try {
          engine.renderer.dispose();
        } catch {
          // ignore
        }
        engine.renderer.domElement.remove();
        await new Promise<void>((res) => window.setTimeout(res, 50));
      });
    },

    canReloadInPlace,
    canvas: engine.renderer.domElement,
    gl: engine.glRenderer,
    softwareGpu: engine.softwareGpu,
  };
};

export const createView = async (
  host: HTMLElement,
  film: FilmDoc,
  size: [number, number],
  isPlaying: () => boolean,
  opts?: ViewOptions,
): Promise<View> => {
  const path = enginePathFor(projectPhone);
  let stopWatching: (() => void) | undefined;
  const watch = ({ renderer }: RadixEngine | SparkEngine) => {
    if (opts?.onLoss) stopWatching = watchGraphics(renderer.domElement, renderer.getContext(), opts.onLoss);
    return stopWatching;
  };
  try {
    return path === "radix"
      ? await createRadixView(host, film, size, px => !opts?.exactOnly && !opts?.compare && useLiveLight(path, px, isPlaying()), watch, opts)
      : await createSparkView(host, film, size, watch, opts);
  } catch (error) {
    stopWatching?.();
    throw error;
  }
};

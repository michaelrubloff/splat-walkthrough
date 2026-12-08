import * as THREE from "three";
import * as projectFxlib from "@project/fxlib.ts";
import * as projectPhone from "@project/phone.ts";
import { renderFrame, type Mode } from "@project/phone.ts";
import { GFX } from "@project/gfxItems.ts";
import { buildGfx, type Gfx } from "@project/gfx.ts";
import type { Background, FilmDoc, Vec3 } from "../film-types.ts";
import { scanUrl } from "./api.ts";
import { hexOf } from "./color.ts";
import { rayOf, roomOf } from "./noteData.ts";
import { createSortLoop } from "./sortLoop.ts";

export const LIVE_SORT_TRIES = 0;
const PORTAL_LIVE_SORT_TRIES = 1;

export type PickResult = {
  world: Vec3;
  u: number;
  v: number;
  y: number;
  dist: number;
  ms: number;
};

export type View = {
  drawLive: (frame: number, mode: Mode) => Promise<void>;
  drawExact: (frame: number, mode: Mode) => Promise<"exact" | "unsettled">;
  canvasPng: () => Promise<string>;
  bench: (frames: number[], mode: Mode) => Promise<BenchResult>;
  canvasThumbJpeg: (targetWidth?: number) => Promise<string>;
  sortsPerSecond: () => number;
  sortError: () => string | null;
  setFilm: (film: FilmDoc) => void;
  setBackground: (bg: Background | null) => Promise<void>;
  pick: (frame: number, px: number, py: number) => Promise<PickResult | null>;
  dispose: () => Promise<void>;
  canReloadInPlace: boolean;
  canvas: HTMLCanvasElement;
  gl: string;
  softwareGpu: boolean;
};

/** Milliseconds per frame for each stage, measured back to back with no playback clock (see `View.bench`). */
export type BenchResult = {
  frames: number;
  /** Drawing a frame with the last finished sort (what live playback does), GPU work included. */
  drawMs: number;
  /** One full Spark update for a new camera: splats generated, depths read back, sorted in the worker. */
  sortMs: number;
  /** A settled frame: sort for this camera, then draw (what a paused frame and a render do). */
  exactMs: number;
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)];
};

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

export const createView = async (
  host: HTMLElement,
  film: FilmDoc,
  size: [number, number],
): Promise<View> => {
  const [width, height] = size;
  let currentFilm = film;

  const makeEngine = projectPhone.createEngine ?? projectPhone.getEngine;
  const canReloadInPlace = typeof projectPhone.createEngine === "function";
  const engine = await makeEngine({
    width,
    height,
    host,
    plyUrl: scanUrl("scene.ply"),
    fileUrl: (file) => scanUrl(file),
    scene: currentFilm.track.scene,
    cam: currentFilm.track.camera,
    film: currentFilm.track.film,
    fx: currentFilm.track.fx,
  });

  const applyBackground = (bg: Background | null): void => {
    if (bg !== null && "sky" in bg) {
      if (!currentFilm.supports.background) {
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
    if (currentFilm.supports.background || "bgSky" in engine) {
      engine.bgSky = undefined;
    }
  };

  if (
    currentFilm.background === null ||
    "color" in currentFilm.background ||
    currentFilm.supports.background
  ) {
    applyBackground(currentFilm.background);
  } else {
    applyBackground(null);
  }

  let gfx: Gfx | null = null;
  if (GFX.items.length > 0) {
    gfx = await buildGfx(engine, GFX);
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
    drawLive: (frame: number, mode: Mode): Promise<void> =>
      enqueue(async () => {
        const inp = frameInput(frame);
        const prevSortTries = engine.sortTries;
        engine.sortTries = useBackgroundSort ? LIVE_SORT_TRIES : PORTAL_LIVE_SORT_TRIES;
        try {
          gfx?.update(inp.frame / currentFilm.track.fps);
          await renderFrame(engine, inp, mode);
        } finally {
          engine.sortTries = prevSortTries;
        }
        if (useBackgroundSort) {
          sortLoop.kick();
        }
      }),

    drawExact: (frame: number, mode: Mode): Promise<"exact" | "unsettled"> =>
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
          if (engine.sortGaveUp > gaveUpBefore) {
            const gaveUpRetry = engine.sortGaveUp;
            await renderFrame(engine, inp, mode);
            return engine.sortGaveUp > gaveUpRetry ? "unsettled" : "exact";
          }
          return "exact";
        } finally {
          engine.sortTries = prevSortTries;
        }
      }),

    canvasPng: (): Promise<string> =>
      enqueue(async () => engine.renderer.domElement.toDataURL("image/png")),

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
        const prevSortTries = engine.sortTries;
        const draw: number[] = [];
        const sort: number[] = [];
        const exact: number[] = [];
        try {
          for (const f of frames) {
            const inp = frameInput(f);
            gfx?.update(inp.frame / currentFilm.track.fps);
            engine.sortTries = 0;
            let t0 = performance.now();
            await renderFrame(engine, inp, mode);
            gpuSync();
            draw.push(performance.now() - t0);
            // camera is now at this frame: time one complete sort for it
            t0 = performance.now();
            for (let i = 0; i < 500; i++) {
              engine.beforeSortUpdate?.(engine.spark);
              await engine.spark.update({ scene: engine.scene, camera: engine.refCam });
              if (!engine.spark.sorting && !engine.spark.sortDirty) break;
              await new Promise((r) => setTimeout(r, 1));
            }
            sort.push(performance.now() - t0);
            engine.sortTries = undefined;
            t0 = performance.now();
            await renderFrame(engine, frameInput(f + 1), mode);
            gpuSync();
            exact.push(performance.now() - t0);
          }
        } finally {
          engine.sortTries = prevSortTries;
        }
        return { frames: frames.length, drawMs: median(draw), sortMs: median(sort), exactMs: median(exact) };
      }),

    canvasThumbJpeg: (targetWidth = 320): Promise<string> =>
      enqueue(async () => {
        const src = engine.renderer.domElement;
        const srcW = src.width || width;
        const srcH = src.height || height;
        const thumbW = Math.max(1, Math.round(targetWidth));
        const thumbH = Math.max(1, Math.round((srcH * thumbW) / Math.max(1, srcW)));
        const tmp = document.createElement("canvas");
        tmp.width = thumbW;
        tmp.height = thumbH;
        const ctx = tmp.getContext("2d");
        if (!ctx) {
          return src.toDataURL("image/jpeg", 0.85);
        }
        ctx.drawImage(src, 0, 0, thumbW, thumbH);
        return tmp.toDataURL("image/jpeg", 0.85);
      }),

    sortsPerSecond: (): number => sortLoop.perSecond(),

    sortError: (): string | null => sortLoop.repeatedError(),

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

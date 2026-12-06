import { getEngine, renderFrame, type Mode } from "@project/phone.ts";
import { GFX } from "@project/gfxItems.ts";
import { buildGfx, type Gfx } from "@project/gfx.ts";
import type { Background, FilmDoc, Vec3 } from "../film-types.ts";
import { scanUrl } from "./api.ts";
import { createSortLoop } from "./sortLoop.ts";

export const LIVE_SORT_TRIES = 0;
const PORTAL_LIVE_SORT_TRIES = 1;

export type View = {
  drawLive: (frame: number, mode: Mode) => Promise<void>;
  drawExact: (frame: number, mode: Mode) => Promise<"exact" | "unsettled">;
  canvasPng: () => Promise<string>;
  sortsPerSecond: () => number;
  sortError: () => string | null;
  setFilm: (film: FilmDoc) => void;
  setBackground: (bg: Background | null) => void;
  pick: (frame: number, px: number, py: number) => { world: Vec3; u: number; v: number; y: number } | null;
  canvas: HTMLCanvasElement;
  gl: string;
  softwareGpu: boolean;
};

export const createView = async (
  host: HTMLElement,
  film: FilmDoc,
  size: [number, number],
): Promise<View> => {
  const [width, height] = size;
  let currentFilm = film;
  let currentBg: Background | null = film.background;

  const engine = await getEngine({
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

    sortsPerSecond: (): number => sortLoop.perSecond(),

    sortError: (): string | null => sortLoop.repeatedError(),

    setFilm: (nextFilm: FilmDoc): void => {
      currentFilm = nextFilm;
    },

    setBackground: (bg: Background | null): void => {
      currentBg = bg;
      void currentBg;
    },

    pick: (_frame: number, _px: number, _py: number) => null,

    canvas: engine.renderer.domElement,
    gl: engine.glRenderer,
    softwareGpu: engine.softwareGpu,
  };
};

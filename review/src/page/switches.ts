import type { Shape } from "../../../core/src/shape.ts";
import type { FilmDoc } from "../film-types.ts";
import { lookPreview, shownFilm } from "./lookPreview.ts";
import { hasFilmKeys } from "./liveValues.ts";
import { previewFilm, readStoredSize, storeSize, windowSizePx, type WindowSize } from "./previewShape.ts";
import type { View } from "./view.ts";

type FilmVersion = { engineKey: string; bundleHash: string } & Partial<Pick<FilmDoc, "viewKey" | "sceneKey" | "fxKey" | "walkKey">>;

export const filmEventIsCurrent = async (
  event: FilmVersion, idle: Promise<void> | undefined, queued: () => boolean,
  awaitingSavedFilm: () => boolean, latest: () => Promise<FilmVersion>,
): Promise<boolean> => {
  await idle;
  if (queued()) return false;
  // An older SSE message can arrive on either side of the shape POST response.
  // Verify the published key and bundle until the page has applied the saved film.
  if (!awaitingSavedFilm()) return true;
  const current = await latest();
  if (queued() || current.engineKey !== event.engineKey || current.bundleHash !== event.bundleHash) return false;
  if (!hasFilmKeys(current) || !hasFilmKeys(event)) return true;
  return current.viewKey === event.viewKey && current.sceneKey === event.sceneKey &&
    current.fxKey === event.fxKey && current.walkKey === event.walkKey;
};

type Options = {
  storage: Storage | null;
  startSize: WindowSize;
  view: () => Pick<View, "setFilm" | "resize" | "hasGraphics"> | null;
  remount: () => Promise<void>;
  unavailable: () => boolean;
  save: (shape: Shape) => Promise<FilmDoc>;
  saved: (film: FilmDoc) => void;
  changed: () => void;
};

export const createSwitches = (kind: "radix" | "spark", project: FilmDoc, o: Options) => {
  if (kind === "spark") return null;
  let size = readStoredSize(o.storage, o.startSize);
  let shape = project.track.shape ?? "16:9";
  const look = lookPreview();
  let preview = project;
  let busy = false;
  let pending = Promise.resolve();
  const disabled = () => busy || o.unavailable() || !o.view()?.resize;
  const change = (action: () => Promise<void>) => {
    if (disabled()) return Promise.resolve();
    busy = true;
    o.changed();
    pending = action().finally(() => {
      busy = false;
      o.changed();
    });
    return pending;
  };
  const choose = (nextShape: Shape, nextSize: WindowSize) => change(async () => {
    if (nextSize === size && nextShape === shape) return;
    const view = o.view()!;
    const next = previewFilm(shownFilm(project, look.id), nextShape);
    const previousSize = size;
    if (view.hasGraphics) {
      // The mount reads the active preview and may fall back from 4K to 1080p.
      const previousShape = shape, previousFilm = preview;
      preview = next;
      size = nextSize;
      shape = nextShape;
      try {
        await o.remount();
      } catch (error) {
        preview = previousFilm;
        size = previousSize;
        shape = previousShape;
        throw error;
      }
    } else {
      await view.resize!(windowSizePx(nextShape, nextSize), next);
      preview = next;
      size = nextSize;
      shape = nextShape;
    }
    if (size !== previousSize) storeSize(o.storage, size);
  });
  return {
    get size() { return size; },
    get shape() { return shape; },
    get film() { return preview; },
    get look() { return look.id; },
    incoming: look.incoming,
    setLook: (id: string | null) => preview = previewFilm(look.select(project, id), shape),
    get projectShape() { return project.track.shape ?? "16:9"; },
    get previewing() { return shape !== this.projectShape; },
    get message() { return this.previewing ? `Previewing ${shape}. The project is ${this.projectShape}.` : ""; },
    get disabled() { return disabled(); },
    get busy() { return busy; },
    idle: () => pending.catch(() => {}),
    mount: async (attempt: () => Promise<void>, onFallback: () => void) => {
      try {
        await attempt();
      } catch (error) {
        if (size !== "4K") throw error;
        size = "1080p";
        try { o.storage?.removeItem("review.size"); } catch { /* Storage can be unavailable. */ }
        o.changed();
        await attempt();
        onFallback();
      }
    },
    chooseSize: (value: WindowSize) => choose(shape, value),
    chooseShape: (value: Shape) => choose(value, size),
    useShape: () => change(async () => {
      if (shape === (project.track.shape ?? "16:9")) return;
      project = await o.save(shape);
      preview = look.update(project);
      o.view()?.setFilm(preview);
      o.saved(project);
    }),
    setProject: (next: FilmDoc) => {
      const previousShape = project.track.shape ?? "16:9";
      if (shape === previousShape) shape = next.track.shape ?? "16:9";
      project = next;
      preview = previewFilm(look.update(project), shape);
      if (previousShape !== (project.track.shape ?? "16:9")) o.changed();
      return preview;
    },
  };
};

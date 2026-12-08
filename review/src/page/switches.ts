import type { Shape } from "../../../core/src/shape.ts";
import type { FilmDoc } from "../film-types.ts";
import { previewFilm, readStoredSize, storeSize, windowSizePx, type WindowSize } from "./previewShape.ts";
import type { View } from "./view.ts";

type Options = {
  storage: Storage | null;
  startSize: WindowSize;
  view: () => Pick<View, "setFilm" | "resize"> | null;
  unavailable: () => boolean;
  save: (shape: Shape) => Promise<FilmDoc>;
  saved: (film: FilmDoc) => void;
  changed: () => void;
};

export const createSwitches = (kind: "radix" | "spark", project: FilmDoc, o: Options) => {
  if (kind === "spark") return null;
  let size = readStoredSize(o.storage, o.startSize);
  let shape = project.track.shape ?? "16:9";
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
    const next = previewFilm(project, nextShape);
    view.setFilm(next);
    try {
      await view.resize!(windowSizePx(nextShape, nextSize));
    } catch (error) {
      view.setFilm(preview);
      throw error;
    }
    if (nextSize !== size) storeSize(o.storage, nextSize);
    preview = next;
    size = nextSize;
    shape = nextShape;
  });
  return {
    get size() { return size; },
    get shape() { return shape; },
    get film() { return preview; },
    get projectShape() { return project.track.shape ?? "16:9"; },
    get previewing() { return shape !== this.projectShape; },
    get message() { return this.previewing ? `Previewing ${shape}. The project is ${this.projectShape}.` : ""; },
    get disabled() { return disabled(); },
    get busy() { return busy; },
    idle: () => pending.catch(() => {}),
    chooseSize: (value: WindowSize) => choose(shape, value),
    chooseShape: (value: Shape) => choose(value, size),
    useShape: () => change(async () => {
      if (shape === (project.track.shape ?? "16:9")) return;
      project = await o.save(shape);
      preview = project;
      o.view()?.setFilm(project);
      o.saved(project);
    }),
    setProject: (next: FilmDoc) => {
      project = next;
      preview = previewFilm(project, shape);
      return preview;
    },
  };
};

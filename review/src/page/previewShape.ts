import { frameHFov, shapeSize, type Shape } from "../../../core/src/shape.ts";
import type { FilmDoc } from "../film-types.ts";

export type WindowSize = "720p" | "1080p" | "4K";

export const windowSizePx = (shape: Shape, size: WindowSize): [number, number] => shapeSize(shape, size);

export const previewFilm = (film: FilmDoc, shape: Shape): FilmDoc => {
  const { track } = film;
  const projectShape = track.shape ?? "16:9";
  if (projectShape === shape) return film;
  const size = shapeSize(shape);
  let lens = track.lensFov ?? track.camera.hFov;
  if (track.lensFov === undefined && projectShape !== "16:9") {
    // Invert the project's field-of-view scale in tangent space.
    const radians = Math.PI / 360;
    const scale = Math.tan(frameHFov(90, ...shapeSize(projectShape), track.lensMode) * radians);
    lens = Math.atan(Math.tan(lens * radians) / scale) / radians;
  }
  const hFov = frameHFov(lens, ...size, track.lensMode);
  return { ...film, track: { ...track, shape, size, camera: { ...track.camera, hFov } } };
};

export const readStoredSize = (storage: Storage | null, fallback: WindowSize = "1080p"): WindowSize => {
  try {
    const value = storage?.getItem("review.size");
    if (value == null) return fallback;
    if (value === "720p" || value === "4K" || value === "1080p") return value;
  } catch {
    // Browser privacy settings can block reading preferences.
  }
  return fallback;
};

export const storeSize = (storage: Storage | null, size: WindowSize): void => {
  try {
    storage?.setItem("review.size", size);
  } catch {
    // The choice still applies to the open window.
  }
};

import { Euler, Quaternion } from "three";
import type { FilmDoc } from "./film-types.ts";
import { previewFilm } from "./page/previewShape.ts";
import { shownFilm } from "./page/lookPreview.ts";
import { SHAPE_LIST, type Shape } from "../../core/src/shape.ts";

export type Framing = {
  shape: Shape; from: number; yaw: number; pitch: number; look: string | null;
  grade: number | null; light: number;
};
export type FramingSet = Partial<Record<Shape, Framing>>;
export function framing(input: Framing, count: number): Framing {
  const { shape, from, yaw, pitch, look, grade, light } = input;
  if (!SHAPE_LIST.includes(shape) || !Number.isInteger(from) || from < 0 || from >= count ||
    !Number.isFinite(yaw) || Math.abs(yaw) > 30 || !Number.isFinite(pitch) || Math.abs(pitch) > 30 ||
    (look !== null && typeof look !== "string") || !Number.isFinite(light) || light < 0 || light > 3 ||
    (grade !== null && (!Number.isFinite(grade) || grade < 0 || grade > 1))) {
    throw new Error("Check output shape, correction frame, ±30° pan and tilt, grade or light.");
  }
  return { shape, from, yaw, pitch, look, grade, light };
}

export function outputFilm(film: FilmDoc, input: Framing): FilmDoc {
  const o = framing(input, film.timeline.frames);
  const cut = previewFilm(shownFilm(film, o.look), o.shape);
  const track = { ...cut.track };
  // An optional local rotation, eased in over one second. Both cuts retain every lens position.
  track.frames = track.frames.map((f, i) => {
    if ((!o.pitch && !o.yaw) || i < o.from) return f;
    const t = !o.from ? 1 : Math.min(1, (i - o.from + 1) / Math.min(track.fps, track.frames.length - o.from));
    const a = t * t * (3 - 2 * t) * Math.PI / 180;
    const offset = new Quaternion().setFromEuler(new Euler(a * o.pitch, -a * o.yaw, 0, "YXZ"));
    const quat = new Quaternion(...f.quat).multiply(offset).normalize().toArray() as typeof f.quat;
    // Raw sensor rotations are relative to the stabilized pose. Move those samples
    // into the corrected local basis as well so rolling shutter follows the new aim.
    const qTab = f.qTab.slice();
    const inverse = offset.clone().invert();
    for (let j=0;j<qTab.length;j+=4) {
      new Quaternion().fromArray(qTab,j).premultiply(inverse).multiply(offset).toArray(qTab,j);
    }
    return { ...f, quat, qTab };
  });
  if (track.fx) {
    track.fx = structuredClone(track.fx);
    track.fx.items = track.fx.items.filter(item => !("draft" in item && item.draft));
    for (const item of track.fx.items) {
      if (item.kind === "grade" && o.grade !== null) item.amount = o.grade;
      if (item.kind === "night") {
        for (const light of [item.pick, ...item.morePicks ?? []]) if (light) light.gain *= o.light;
      }
    }
  }
  return { ...cut, track, drafts: [] };
}

// Rates are derived from the exported stabilized orientations, including roll and the output correction.
export function motionFindings(film: FilmDoc) {
  const { fps, frames } = film.track;
  const turns = frames.map(({quat}, i) => i === 0 ? 0 :
    new Quaternion(...frames[i-1].quat).normalize().angleTo(new Quaternion(...quat).normalize()) * 180 * fps / Math.PI);
  const speed = film.perFrame.map(f => f.speed);
  const brake = speed.map((_, i) => (speed[Math.max(i-3,0)] - speed[Math.min(i+3,speed.length-1)]) * fps / 6);
  function max(values: number[], limit: number) {
    const peak = Math.max(...values);
    return { peak, frame: values.indexOf(peak), first: values.findIndex(value => value > limit) };
  }
  return { turn: max(turns, 30), brake: max(brake, 1), speed: max(speed, .85) };
}

export function focusFindings(film: FilmDoc, depth: number[]) {
  const { frames, camera, size } = film.track;
  const focal = (size?.[0] ?? 1920) / (2 * Math.tan(camera.hFov * Math.PI / 360));
  const sigma = frames.map((f, i) => {
    const d = depth[i];
    if (!Number.isFinite(d) || d <= 0 || d >= 29.9) return null;
    return focal * f.pupilMm / (4000 * f.focus) * Math.max(0, Math.abs(d - f.focus) / d - camera.focusBand);
  });
  const peak = Math.max(...sigma.map(n => n ?? -1));
  return { first: sigma.findIndex(n => n !== null && n > 2), peak, frame: sigma.indexOf(peak),
    missing: sigma.filter(n => n === null).length, count: sigma.filter(n => n !== null && n > 2).length, sigma };
}

/**
 * How far a piece's lettering is read from, measured on the film's walk before its entry is written (scripts/gfx-add.mts
 * passes it to the recipes as `viewer.read`, and they size the lettering from it).
 */
import { faceOf, settled, type ArrowItem, type GfxItem } from "./gfxPlan.ts";
import { inFrameFromFront, projectPoint, type FilmCam } from "./gfxResolve.ts";

/**
 * The farthest the camera is from the middle of a piece's face (its depth in the view) while the piece is finished and
 * wholly in frame from its front (inFrameFromFront): the moment scripts/export-gfx.mts judges its capitals at (its
 * frames from t0 to `until`, from the settled frame on, every run of them). Undefined when the film never shows it
 * finished and whole. Give the resolved item (resolveGfx): a wake moves its t0.
 */
export function readingDistance(it: Exclude<GfxItem, ArrowItem>, cam: FilmCam): { distance: number; frame: number } | undefined {
  const frameAt = (t: number) => Math.round(t * cam.fps);
  const f0 = Math.max(0, frameAt(it.t0));
  const f1 = Math.min(cam.frames, it.until === undefined ? cam.frames : frameAt(it.until));
  const done = Math.min(cam.frames, frameAt(it.t0 + settled(it)));
  const { center } = faceOf(it);
  let best: { distance: number; frame: number } | undefined;
  for (let f = Math.max(f0, done); f < f1; f++) {
    const pose = cam.pose(f);
    if (!inFrameFromFront(it, pose, cam)) continue; // as export-gfx reports it: from its front
    const seen = projectPoint(center, pose, cam);
    if (seen && (!best || seen.d > best.distance)) best = { distance: seen.d, frame: f };
  }
  return best;
}

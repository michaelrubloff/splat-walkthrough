/**
 * How far a piece's lettering is read from, measured on the film's walk before its entry is written (scripts/gfx-add.mts
 * passes it to the recipes as `viewer.read`, and they size the lettering from it).
 */
import { faceOf, settled, type ArrowItem, type GfxItem } from "./gfxPlan.ts";
import { inFrameFromFront, projectPoint, type FilmCam } from "./gfxResolve.ts";

type Reading = Exclude<GfxItem, ArrowItem>;

/** The frames a piece is judged on: from t0 to `until`, from its settled frame on. */
function frames(it: Reading, cam: FilmCam) {
  const frameAt = (t: number) => Math.round(t * cam.fps);
  const f0 = Math.max(0, frameAt(it.t0));
  const f1 = Math.min(cam.frames, it.until === undefined ? cam.frames : frameAt(it.until));
  const done = Math.min(cam.frames, frameAt(it.t0 + settled(it)));
  return { f0, f1, done };
}

/**
 * The farthest the camera is from the middle of a piece's face (its depth in the view) while the piece is finished and
 * wholly in frame from its front (inFrameFromFront), from the settled frame to `until`, every run of them. `clear` says
 * on which frames nothing in the scan is in front of it (tools/gfxcover.py, the check's "covered while read"): a frame
 * it is hidden on is not one it is read on. The check judges its capitals on the same frames (gfxAddReport.ts clearCaps:
 * the read frames that are clear, or all of them when none is). Undefined when the film never shows it finished, whole and clear. Give the resolved item (resolveGfx): a wake
 * moves its t0.
 */
export function readingDistance(it: Reading, cam: FilmCam, clear?: (frame: number) => boolean): { distance: number; frame: number } | undefined {
  const { f0, f1, done } = frames(it, cam);
  const { center } = faceOf(it);
  let best: { distance: number; frame: number } | undefined;
  for (let f = Math.max(f0, done); f < f1; f++) {
    const pose = cam.pose(f);
    if (!inFrameFromFront(it, pose, cam)) continue; // as export-gfx reports it: from its front
    if (clear && !clear(f)) continue; // hidden by the scan: not read here
    const seen = projectPoint(center, pose, cam);
    if (seen && (!best || seen.d > best.distance)) best = { distance: seen.d, frame: f };
  }
  return best;
}

/**
 * What tools/gfxcover.py needs to test one piece before it is written: the film's lens positions and the piece's face and
 * frames, in the shape scripts/export-gfx.mts writes tools/out/gfx_projection.json (gfxcover --projection reads it).
 */
export function readingProbe(it: Reading, cam: FilmCam) {
  const { f0, f1, done } = frames(it, cam);
  const { corners, center } = faceOf(it);
  const poses = Array.from({ length: cam.frames }, (_, f) => cam.pose(f));
  return {
    fps: cam.fps, frames: cam.frames,
    cam: poses.map(p => p.pos.map(v => +v.toFixed(4))),
    items: [{ name: it.name, kind: it.kind, f0, done, f1, center, corners,
      inFrame: poses.map((pose, f) => f >= f0 && f < f1 && inFrameFromFront(it, pose, cam) ? 1 : 0) }],
  };
}

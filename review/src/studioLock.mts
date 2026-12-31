import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FilmDoc } from "./film-types.ts";
import { fileVersion } from "./filmEdit.mts";

export const studioFile = "review/studio.json";
export type ProtectedRange = { lo:number; hi:number; digest:string };
export const digest = (data: string) => createHash("sha256").update(data).digest("hex");
export function cameraDigest(film: FilmDoc, lo: number, hi: number, frames: Pick<FilmDoc["track"]["frames"][number],"pos"|"quat"|"qTab">[] = film.track.frames) {
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi < lo || hi >= frames.length)
    throw Object.assign(Error("The protected range must fit inside both cuts."), {status:409});
  // Exposure, focus and the clock added by a grade are independent of camera movement.
  return digest(JSON.stringify([film.track.fps, film.track.camera.hFov,
    frames.slice(lo,hi+1).map(f=>[f.pos,f.quat,f.qTab])]));
}
export function verifyLock(root:string,film:FilmDoc, frames?:Parameters<typeof cameraDigest>[3]) {
  if (!fileVersion(root,studioFile)) return;
  const lock: ProtectedRange | null = JSON.parse(readFileSync(join(root,studioFile),"utf8")).lock;
  if (lock && cameraDigest(film,lock.lo,lock.hi,frames) !== lock.digest)
    throw Object.assign(Error(`Camera frames ${lock.lo}–${lock.hi} are locked. Adjust the edit or release the lock under Cuts.`),{status:409});
}

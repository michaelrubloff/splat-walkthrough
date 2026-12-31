import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { mutateDrafts, type Draft } from "./drafts.mts";
import { appendGrade, applyToSources, editProjectFile, EditRefusedError, fileVersion } from "./filmEdit.mts";
import type { EditOp, WalkOp } from "./filmEdit-types.ts";
import type { FilmDoc } from "./film-types.ts";
import { outsideLabel, type History } from "./history.mts";
import { CloseConflictError, type Request } from "./requests.mts";
import { calibrated } from "./progress.mts";

export const directionFields = {
  pace: z.strictObject({ waypoint: z.int().positive(), speed: z.number().min(0.15).max(1.6) }).optional(),
  gaze: z.strictObject({
    index: z.int().nonnegative(), offset: z.number().min(-60).max(60),
    duration: z.number().min(0.01).max(60), target: z.string().min(1).max(256).optional(),
  }).optional(),
  warmth: z.number().positive().max(1).optional(),
};
export const directionEdit = z.strictObject(directionFields).refine(v => v.pace || v.gaze || v.warmth, "Choose a camera or grade change.");
type Edit = z.infer<typeof directionEdit>;
const blocking = "src/blocking.ts";
const conflict = (message: string): never => { throw new CloseConflictError(message); };
const stale = "The film changed since this direction. Return it, check the frame and anchor it again.";
type Directed = Pick<Draft, "direction" | "change" | "frame" | "t">;

function pose(film: FilmDoc, frame: number) {
  const shot = film.track.frames[frame];
  return shot ? JSON.stringify([shot.pos, shot.quat]) : "";
}

/** Before writing and before closing, compare against the exported film AND the current files. */
function check(root: string, film: FilmDoc | null, draft: Directed, result: boolean): FilmDoc {
  if (!film || !draft.direction || !film.sourceVersions || !pose(film, draft.frame)) return conflict(stale);
  const cap = draft.direction;
  if (cap.fps !== film.timeline.fps || Math.abs(draft.t - draft.frame / cap.fps) > 0.001 ||
      cap.sceneKey !== film.sceneKey || JSON.stringify(cap.scanStamps) !== JSON.stringify(film.scanStamps) ||
      (!result && cap.walkKey !== film.walkKey)) return conflict(stale);
  // This tool works only on a calibrated single-place walk, never a Doorway.
  if (film.move !== "walk" || (film.track.film?.places.length ?? 1) > 1) {
    return conflict("A directed edit needs a single-place walk. Give this request back.");
  }
  if (film.scanStamps["scene.ply"]) {
    const stat = statSync(join(root, "public", "scene.ply"), { throwIfNoEntry: false });
    if (!stat || stat.size + "-" + stat.mtimeMs !== film.scanStamps["scene.ply"]) return conflict(stale);
  }
  for (const path of [blocking, "src/scene.json", "src/gfxItems.ts"] as const) {
    const expected = result && path === blocking ? draft.change?.version : cap.sourceVersions[path];
    if (expected === undefined || expected !== fileVersion(root, path)) return conflict(stale);
    if (film.sourceVersions[path] !== expected) return conflict("The film is still rebuilding. Check it again before closing.");
  }
  const scene = JSON.parse(readFileSync(join(root, "src/scene.json"), "utf8").replace(/^\uFEFF/, ""));
  if (!calibrated(scene) || scene.places?.length || scene.portals?.length) {
    return conflict("Confirm the single-room calibration and anchor the direction on the measured walk.");
  }
  return film;
}

export function buildDirection(source: string, film: FilmDoc, at: number, edit: Edit): string {
  let sources = { [blocking]: source };
  const apply = (op: WalkOp | EditOp) => {
    sources = { [blocking]: applyToSources(sources, op).sources[blocking]! };
  };
  if (edit.pace) {
    const { waypoint, speed } = edit.pace;
    apply({ op: "set", ref: { list: "PATH", index: waypoint }, path: ["speed"], value: speed });
  }
  if (edit.gaze) {
    const { index, offset, duration, target } = edit.gaze;
    const ref = { list: "LOOKS", index } as const;
    if (target) {
      if (!film.subjects.some(s => s.name === target)) throw new EditRefusedError("Choose a confirmed subject from the film.");
      apply({ op: "set", ref, path: ["target"], value: target });
    }
    apply({ op: "set", ref, path: ["o"], value: offset });
    apply({ op: "set", ref, path: ["dur"], value: duration });
  }
  if (edit.warmth) {
    if (at <= 0) throw new EditRefusedError("The grade needs time to fade in. Choose a frame after the opening.");
    if (film.project.engine === "playcanvas" || film.track.fx?.items.some(it => it.kind === "grade" && !("draft" in it))) {
      throw new EditRefusedError("Skip warmth on PlayCanvas or an already graded film. Report the limitation in the reply.");
    }
    return appendGrade(sources[blocking], Math.max(0, at - 0.7), edit.warmth);
  }
  return sources[blocking];
}

export function writeDirection(root: string, film: FilmDoc | null, history: History, id: string, caller: string, edit: Edit) {
  return mutateDrafts(root, drafts => {
    const d = drafts.find(d => "d" + d.id === id);
    if (!d?.direction || d.status !== "open" || d.stage !== "taken" || d.takenBy !== caller) {
      return conflict("Take this direction before editing. Only its current agent can make the change.");
    }
    if (d.change && fileVersion(root, blocking) === d.change.version) {
      return conflict("This edit was already saved. Check the result and close the request.");
    }
    history.record(["src"], "outside", outsideLabel);
    const base = check(root, film, d, false);
    const version = editProjectFile(root, blocking, source => {
      if (!source) return conflict(stale);
      return buildDirection(source, base, d.t, edit);
    }, d.direction.sourceVersions[blocking]);
    const step = history.record([blocking], "agent", "agent: direction " + id, null, caller);
    if (!step || step.files[0].after !== version) return conflict("No matching edit to group. Recheck the film.");
    d.change = {
      step: step.id, version, beforePose: pose(base, d.frame),
      camera: !!(edit.pace || edit.gaze), grade: !!edit.warmth,
    };
    return { save: true, value: d.change };
  });
}

/** An edit undone before close has no grouped request id yet. Clear its
 * provisional receipt under the drafts lock so it can be edited again. */
export function undoWithDirection(root: string, history: History) {
  const top = history.list(1)[0];
  if (top?.who !== "agent" || top.requestId !== null || !top.label.startsWith("agent: direction ")) {
    return history.undo();
  }
  return mutateDrafts(root, drafts => {
    const draft = drafts.find(d => d.change?.step === top.id && d.status === "open");
    const step = history.undo();
    if (draft) delete draft.change;
    return { save: !!draft, value: step };
  });
}

export function verifyDirection(root: string, film: FilmDoc | null, request: Request) {
  const change = request.change;
  if (!change) return conflict("No directed edit to review. Use direct_walk or give this request back.");
  const rebuilt = check(root, film, request, true);
  if (change.camera && (rebuilt.walkKey === request.direction!.walkKey || pose(rebuilt, request.frame) === change.beforePose)) {
    return conflict("The camera did not change at the requested frame. Undo the edit and check the timing.");
  }
  if (change.grade && !rebuilt.track.fx?.items.some(it =>
    it.kind === "grade" && !("draft" in it) && it.t0 < request.t && it.amount > 0)) {
    return conflict("The warm grade is missing at this moment. Undo the edit and check its timing.");
  }
  return {
    frame: request.frame, cameraChanged: change.camera, warmGrade: change.grade,
    duration: rebuilt.timeline.durationS, stale: rebuilt.stale,
  };
}

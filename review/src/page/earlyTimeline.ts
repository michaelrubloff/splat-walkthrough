import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import type { FilmDoc, FilmValues } from "../film-types.ts";

type IntroFilm = Pick<FilmDoc, "project" | "move" | "route" | "subjects"> & { values?: Pick<FilmValues, "looks"> };

const isTimelineLaunch = (search: string) => new URLSearchParams(search).get("timeline") === "1";

// Tabs share the full export. Existing walks can also open on the timeline.
export function filmForLaunch(film: FilmDoc, search: string): FilmDoc {
  if (!film.starterScene) return film;
  if (!isTimelineLaunch(search) || !isExampleRoute(film)) return { ...film, starterScene: false };
  const rows = film.timeline.rows.filter(row => row.id !== "speed").map(row => {
    if (row.id !== "walk" || row.kind !== "segments") return row;
    return { ...row, segments: row.segments.map(segment =>
      segment.label.startsWith(film.move + " ") ? { ...segment, label: film.move } : segment) };
  });
  return { ...film, timeline: { ...film.timeline, rows } };
}

// Match the example in core/src/blocking.ts in room coordinates. An existing project
// can also be launched with ?timeline=1 and should go straight to its own route.
export function isExampleRoute(film: IntroFilm): boolean {
  const { waypoints } = film.route;
  const [start, end] = waypoints;
  const [subject] = film.subjects;
  const looks = film.values?.looks;
  return film.move === "walk" && waypoints.length === 2 &&
    start.u === 0 && start.v === 0 && start.dwell === 2 && start.speed === undefined &&
    end.u === 2 && end.v === 0 && end.dwell === 2 && end.speed === 0.5 &&
    film.subjects.length === 1 && subject.name === "ahead" && subject.u === 4 && subject.v === 0 && subject.y === 1.5 &&
    looks?.length === 1 && looks[0].target === "ahead" && looks[0].o === 0 && looks[0].dur === 0.01;
}

// Only the starter's empty autofocus sample gets a shorter description. Actual stale
// measurements, other diagnostics and the render preflight retain their full warnings.
export function isExampleFocusWarning(search: string, film: IntroFilm, line: string): boolean {
  return /^Focus: subject points: afdepth\.json is stale \(frames 0 vs [1-9]\d*, checksum 0 vs -?\d+\.\d{2}\); run tools\/afdepth\.py$/.test(line) &&
    isTimelineLaunch(search) && isExampleRoute(film);
}

export function bindTimelineIntro(search: string, banner: HTMLElement | null): (film: IntroFilm) => void {
  if (!banner || !isTimelineLaunch(search)) return () => {};
  let closed = false;
  let key = "";
  banner.querySelector("button")?.addEventListener("click", () => {
    closed = banner.hidden = true;
    try { window.sessionStorage.setItem(key, "1"); } catch { /* Still dismissed for this page. */ }
  });
  return film => {
    if (closed) return;
    if (!isExampleRoute(film)) {
      closed = banner.hidden = true;
      return;
    }
    if (!key) {
      key = "splat-review-intro-dismissed:" + film.project.name;
      try { closed = window.sessionStorage.getItem(key) === "1"; } catch { /* Storage is optional. */ }
    }
    banner.hidden = closed;
  };
}

export type PreviewFloor = {
  stamp: string;
  version: string;
  pose: Pick<FilmDoc["track"]["scene"], "floor" | "rot" | "flipX">;
};

export function previewPose(film: FilmDoc, estimate?: PreviewFloor | null) {
  if (!estimate?.pose || !film.starterScene ||
      film.scanStamps["scene.ply"] !== estimate.stamp ||
      film.sourceVersions?.["src/scene.json"] !== estimate.version) return;
  return estimate.pose;
}

// With a sky the engine uses the place matrix for both files. Keep this
// override local to the preview mount, including on the legacy engine.
export function previewPlacement(track: FilmDoc["track"], pose?: PreviewFloor["pose"]) {
  const { scene, film } = track;
  if (!pose) return { scene, film };
  const [x, y, z] = pose.rot;
  const rotation = new Quaternion().setFromEuler(new Euler(x + (pose.flipX ? Math.PI : 0), y, z));
  const offset = new Vector3(0, -pose.floor, 0);
  const matrix = new Matrix4().compose(offset, rotation, new Vector3().setScalar(scene.scale)).elements;
  return {
    scene: { ...scene, ...pose, matrix, position: offset.toArray(), quat: rotation.toArray() },
    film: film && { ...film, places: [{ ...film.places[0], matrix }] },
  };
}

export function floorNotice(estimated: boolean) {
  return estimated
    ? "Provisional view · The floor and upright direction are estimated. This view will update automatically after the survey."
    : "The scan isn’t set upright yet, so this may not look like your place. The view will update automatically when the survey finds the floor.";
}

export function focusAdvice(line: string, hasButton: boolean) {
  return hasButton ? line.replace(/run tools\/afdepth\.py$/, "choose Studio → Finish → Rebuild focus") : line;
}

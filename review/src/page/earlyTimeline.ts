import type { FilmDoc, FilmValues } from "../film-types.ts";

type IntroFilm = Pick<FilmDoc, "project" | "move" | "route" | "subjects"> & { values?: Pick<FilmValues, "looks"> };

const isTimelineLaunch = (search: string) => new URLSearchParams(search).get("timeline") === "1";

// Match the example in core/src/blocking.ts in room coordinates. An existing project
// can also be launched with ?timeline=1 and should go straight to its own route.
function isExampleRoute(film: IntroFilm): boolean {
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

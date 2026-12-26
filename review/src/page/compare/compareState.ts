import type { VersionDef } from "@project/compare.ts";
import type { FilmDoc } from "../../film-types.ts";
import { isLookId } from "../../lookId.ts";
import { shownFilm } from "../lookPreview.ts";

export const eventsUrl = "api/events";
export type Selection = { a: string; b: string | null; at: number; frame: number };

export function refusal(film: FilmDoc, engine: string, supported: boolean) {
  if (engine !== "radix" || film.project?.engine === "playcanvas") return "Open a Radix film to compare looks.";
  if (!supported) return "This project uses an older engine. Run python tools/engine_sync.py and reopen the page.";
  const portals = film.track.film?.portals;
  if (portals?.some(p => p.morphOnly) || film.track.fx?.items.some(it => it.kind === "morph")) {
    return "Choose a film without a morph.";
  }
  if (portals?.length) return "Choose a film without portals.";
  return null;
}

export function choices(film: FilmDoc): VersionDef[] {
  const versions: VersionDef[] = [{ id: "film", label: "Film", fx: film.track.fx, background: film.background }];
  // The server's "none" removes only the applied look. Other authored effects can remain.
  const good = (film.looks ?? []).filter(l => !l.problem && isLookId(l.id));
  // A figure made of the scan's splats (kind formation) is a graphic. compareDraw.ts leaves it out of every version.
  if (film.track.fx?.items.some(it => it.kind !== "formation")) {
    let id = "none";
    for (let n = 1; good.some(l => l.id === id); n++) id = "without-effects-" + n;
    versions.push({ id, label: "Without effects", background: film.background });
  }
  for (const look of good) {
    if (look.id === "film") continue;
    const { track, background } = shownFilm(film, look.id);
    versions.push({ id: look.id, label: look.name, fx: track.fx, background });
  }
  return versions;
}

// Say why a look is missing from the menus. The server supplies each cause.
export function lookProblems(film: FilmDoc) {
  return (film.looks ?? []).filter(l => l.problem)
    .map(l => `The look "${l.name}" cannot be shown: ${l.problem}`);
}

export const onlyFilm = (film: FilmDoc) => film.looks?.some(l => l.problem)
  ? "Fix the look in src/looks/ to compare it with the film."
  : "Add a look to src/looks/ to compare it with the film.";

export function parseAddress(film: FilmDoc, search: string): Selection & { message: string } {
  const versions = choices(film);
  const params = new URLSearchParams(search);
  const has = (id: string) => isLookId(id) && versions.some(v => v.id === id);
  const looks = versions.filter(v => v.id !== "film" && film.looks?.some(l => l.id === v.id && !l.problem) &&
    JSON.stringify([v.fx, v.background]) !== JSON.stringify([film.track.fx, film.background]));
  const second = looks.find(v => v.id === "first-snow") ?? looks[0] ?? versions[1];
  let a = params.get("a") ?? "film";
  let b = params.get("single") === "1" ? null : params.get("b") ?? (a === "film" ? second?.id ?? null : "film");
  let message = "";
  if (!has(a) || (b !== null && (!has(b) || a === b))) {
    a = "film";
    b = second?.id ?? null;
    message = "Choose two available versions. The default comparison is showing.";
  }
  if (versions.length === 1) message = onlyFilm(film);
  const at = Number(params.get("at")?.trim() || "0.5");
  const t = Number(params.get("t"));
  const frame = Math.min(film.track.frames.length - 1, Number.isFinite(t) ? Math.round(Math.max(0, t) * film.track.fps) : 0);
  return { a, b, at: at >= 0 && at <= 1 ? at : 0.5, frame, message };
}

// A film with nothing to compare did not choose to be alone. Leave single out so
// the first look added starts a comparison.
export function address({ a, b, at, frame }: Selection, fps: number, alone = false) {
  const params = new URLSearchParams({ a, ...(b ? { b } : !alone && { single: "1" }), at: String(at), t: String(frame / fps) });
  return "?" + params;
}

export function filmChange(before: FilmDoc, after: FilmDoc, bundle: string, nextBundle: string) {
  if (bundle !== nextBundle || before.sceneKey !== after.sceneKey || before.walkKey !== after.walkKey ||
    before.viewKey !== after.viewKey || JSON.stringify(before.scanStamps) !== JSON.stringify(after.scanStamps)) return "reload";
  // engineKey includes effects. Compare the underlying lens, clock and exposure instead.
  const fixed = (film: FilmDoc) => {
    const { fx, background, ...track } = film.track;
    return JSON.stringify([track, film.values?.graphics, film.supports]);
  };
  return fixed(before) === fixed(after) ? "replace" : "reload";
}

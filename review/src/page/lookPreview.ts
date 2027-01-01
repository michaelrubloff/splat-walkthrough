import type { FilmDoc } from "../film-types.ts";
import type { createResizeQueue } from "./resizeQueue.ts";

export function shownFilm(film: FilmDoc, id: string | null): FilmDoc {
  if (id === null) return film;
  const look = film.looks?.find(l => l.id === id);
  if (!look || look.problem) throw Error(look?.problem ?? `Unknown look: ${id}`);
  const { fx, fxKey, fxWindows, background, repaint } = look;
  const { repaint: _previous, ...track } = film.track;
  return { ...film, track: { ...track, fx, ...(repaint && { repaint }), background: background ?? undefined }, fxKey, fxWindows, background };
}

// Only unmarked EFFECTS entries survive the merge, in their original order.
export function shownIndex(film: FilmDoc, id: string | null, index: number) {
  if (id === null) return index;
  const entries = film.values?.effects;
  if (!entries?.[index] || entries[index].look !== undefined) return undefined;
  return entries.slice(0, index).filter(e => e.look === undefined).length;
}

export function lookPreview() {
  let id: string | null = null;
  function incoming(next: FilmDoc) {
    const look = next.looks?.find(l => l.id === id);
    if (!look || look.problem) return next;
    if (next.fxKey === look.fxKey && JSON.stringify(next.background) === JSON.stringify(look.background)
      && JSON.stringify(next.track.repaint) === JSON.stringify(look.repaint)
      && JSON.stringify(next.track.fx) === JSON.stringify(look.fx)) return next;
    return shownFilm(next, id);
  }
  return {
    get id() { return id; },
    select(film: FilmDoc, value: string | null) {
      const shown = shownFilm(film, value);
      id = value;
      return shown;
    },
    incoming,
    update(next: FilmDoc) {
      const shown = incoming(next);
      if (shown === next) id = null;
      return shown;
    },
  };
}

type Id = string | null;
export function latestLook(queue: ReturnType<typeof createResizeQueue>, show: (id: Id) => Promise<void>) {
  let generation = 0;
  return (id: Id) => {
    const token = ++generation;
    return queue.run(async () => { if (token === generation) await show(id); });
  };
}

export async function switchLook(id: Id, actions: {
  select: (id: Id) => boolean;
  swap: () => Promise<void>;
  background: () => Promise<void>;
  remount: () => Promise<void>;
  reload: () => void;
}) {
  const apply = async (next: Id) => {
    if (actions.select(next)) return actions.remount();
    await actions.swap();
    await actions.background();
  };
  try {
    await apply(id);
  } catch (error) {
    try { await apply(null); } catch { actions.reload(); }
    throw error;
  }
}

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FilmDoc, Mark } from "./film-types.ts";
import { readSchema, type Field, type Group } from "./librarySchema.mts";

export const libraryDir = resolve(import.meta.dirname, "../library");
type Copy = {
  id: string; group: Group; name: string; description: string; example: string;
  settings: Record<string, string>; lesson?: string;
};
type Catalog = {
  groups: Record<Group, { lesson: string; exampleNote?: string }>;
  shared: Partial<Record<Group, Record<string, string>>>;
  entries: Copy[];
};
type Entry = Omit<Copy, "settings" | "lesson"> & {
  settings: (Field & { description: string })[];
  lesson: string; exampleNote?: string;
};
export type LibraryEntry = Entry & { thumbnail: string | null; uses: Mark[] };
export type Library = { entries: LibraryEntry[]; filmRows: { name: string; moments: Mark[] }[] };

export function readCatalog(): Entry[] {
  const catalog: Catalog = JSON.parse(readFileSync(resolve(libraryDir, "catalog.json"), "utf8"));
  const schema = readSchema();
  return catalog.entries.map(entry => {
    const fields = schema[entry.group].get(entry.id);
    if (!fields) throw new Error(`Unknown library entry ${entry.group}/${entry.id}`);
    const group = catalog.groups[entry.group];
    const descriptions = { ...catalog.shared[entry.group], ...entry.settings };
    return {
      ...entry, lesson: entry.lesson ?? group.lesson,
      exampleNote: group.exampleNote?.replaceAll("$Graphic", entry.id + "Graphic"),
      settings: fields.map(field => {
        const description = descriptions[field.name];
        if (!description) throw new Error(`Missing description for ${entry.id}.${field.name}`);
        return { ...field, description };
      }),
    };
  });
}

let cached: Entry[] | undefined;
export function libraryForFilm(film: Pick<FilmDoc, "timeline" | "move" | "background" | "track">): Library {
  const rows = film.timeline.rows;
  const uses = new Map<string, Mark[]>();
  const add = (id: string, t: number, label: string) => {
    const list = uses.get(id) ?? [];
    list.push({ t, label });
    uses.set(id, list);
  };
  for (const row of rows) {
    if (row.kind !== "segments") continue;
    for (const s of row.segments) {
      if (row.id === "effects") add(s.label, s.t0, s.detail ?? s.label);
      if (row.id === "graphics" && s.detail) add(s.detail, s.t0, s.label);
      if (row.id === "walk" && s.label.startsWith(film.move + " ")) add(film.move, s.t0, s.label);
    }
  }
  if (!uses.has(film.move)) add(film.move, 0, "Start of film");
  const multi = film.track.film;
  for (const portal of multi?.portals ?? []) {
    if (portal.clock.ignite >= film.timeline.durationS || portal.clock.close + portal.clock.closeS <= 0) continue;
    const name = `${multi!.places[portal.from].name} to ${multi!.places[portal.to].name}`;
    add("portal", Math.max(0, portal.clock.ignite), name);
  }
  const bg = film.background;
  add(bg == null ? "black" : Object.keys(bg)[0], 0, "Film background");
  const filmRows = rows.flatMap(row => row.kind === "marks" && row.id.startsWith("marks:")
    ? [{ name: row.label, moments: row.marks.slice().sort((a, b) => a.t - b.t) }] : []);
  cached ??= readCatalog();
  return { filmRows, entries: cached.map(entry => ({
    ...entry,
    thumbnail: existsSync(resolve(libraryDir, "thumbs", entry.id + ".jpg")) ? `/library/thumbs/${entry.id}.jpg` : null,
    uses: (uses.get(entry.id) ?? []).sort((a, b) => a.t - b.t),
  })) };
}

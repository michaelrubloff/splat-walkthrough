import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FilmDoc, Mark } from "./film-types.ts";
import { libraryModes, modeThumbnail } from "./libraryModes.ts";
import { PATTERN_DEFAULTS, PATTERN_SHOWCASE } from "../../core/src/morphlab/defaults.ts";
import type { PatternMode } from "../../core/src/morphlab/modes.ts";
import { readSchema, type Field, type Group } from "./librarySchema.mts";

export const libraryDir = resolve(import.meta.dirname, "../library");
type Copy = {
  id: string; group: Group; name: string; description: string; example: string;
  settings: Record<string, string>; lesson?: string; modeField?: "mode" | "mask";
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
export type ModeGroup = { family: string; modes: { id: string; label: string; thumbnail: string | null; example: string }[] };
export type LibraryEntry = Entry & { thumbnail: string | null; uses: Mark[]; modeGroups?: ModeGroup[];
  patternDefaults?: typeof PATTERN_DEFAULTS };
export type Library = { entries: LibraryEntry[]; filmRows: { name: string; moments: Mark[] }[] };

export function readCatalogCopy(): Catalog {
  return JSON.parse(readFileSync(resolve(libraryDir, "catalog.json"), "utf8"));
}

export function readCatalog(catalog = readCatalogCopy()): Entry[] {
  const schema = readSchema();
  const entries: Entry[] = [];
  const missing = "Not described yet";
  for (const group of Object.keys(schema) as Group[]) {
    for (const [id, fields] of schema[group]) {
      const copy = catalog.entries.find(entry => entry.group === group && entry.id === id);
      const descriptions = { ...catalog.shared[group], ...copy?.settings };
      entries.push({
        group, id, name: copy?.name ?? id, description: copy?.description || missing,
        example: copy?.example ?? "", lesson: copy?.lesson ?? catalog.groups[group].lesson,
        modeField: copy?.modeField,
        exampleNote: copy && catalog.groups[group].exampleNote?.replaceAll("$Graphic", id + "Graphic"),
        settings: fields.map(field => ({ ...field, description: descriptions[field.name] || missing })),
      });
    }
  }
  return entries;
}

let cached: Entry[] | undefined;
function modeGroups(entry: Entry, pictures: Set<string>): ModeGroup[] | undefined {
  if (!entry.modeField || (entry.id !== "pattern" && entry.id !== "morph")) return;
  const groups = new Map<string, ModeGroup["modes"]>();
  const line = entry.example.split("\n").find(s => s.startsWith("{"))!;
  const field = new RegExp('(' + entry.modeField + ': )"[^"]+"');
  for (const { id, label, family } of libraryModes[entry.id]) {
    const file = modeThumbnail(entry.id, id);
    const modes = groups.get(family) ?? [];
    let example = line.replace(field, '$1"' + id + '"');
    if (entry.id === "pattern") {
      const settings = Object.entries(PATTERN_SHOWCASE[id as PatternMode]).map(([key, value]) => key + ": " + JSON.stringify(value));
      example = example.replace(/settings: \{[^}]*\}/, "settings: " + (settings.length ? "{ " + settings.join(", ") + " }" : "{}"));
    }
    modes.push({ id, label, example,
      thumbnail: pictures.has(file) ? "/library/thumbs/modes/" + file : null });
    groups.set(family, modes);
  }
  return [...groups.keys()].sort().map(family => ({
    family, modes: groups.get(family)!.sort((a, b) => a.label.localeCompare(b.label, "en")),
  }));
}
export function libraryForFilm(
  film: Pick<FilmDoc, "timeline" | "move" | "background" | "track">,
  picturesDir = resolve(libraryDir, "thumbs"),
): Library {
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
  const dir = resolve(picturesDir, "modes");
  const pictures = new Set(existsSync(dir) ? readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile()).map(e => e.name) : []);
  return { filmRows, entries: cached.map(entry => ({
    ...entry,
    modeGroups: modeGroups(entry, pictures),
    patternDefaults: entry.id === "pattern" ? PATTERN_DEFAULTS : undefined,
    thumbnail: existsSync(resolve(picturesDir, entry.id + ".jpg")) ? `/library/thumbs/${entry.id}.jpg` : null,
    uses: (uses.get(entry.id) ?? []).sort((a, b) => a.t - b.t),
  })) };
}

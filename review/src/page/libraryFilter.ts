import type { LibraryEntry } from "../library.mts";

export function matchesQuery(query: string, ...fields: string[]) {
  const normalize = (s: string) => s.toLowerCase().replace(/[-_]/g, " ");
  const text = normalize(fields.join(" "));
  return normalize(query).trim().split(/\s+/).every(word => text.includes(word));
}

export function filterEntry(entry: LibraryEntry, query: string): LibraryEntry | undefined {
  const fields = [entry.group, entry.family ?? "", entry.id, entry.name];
  if (matchesQuery(query, ...fields)) return entry;
  const designs = entry.designs?.filter(d => matchesQuery(query, ...fields, d.name, d.id, ...Object.values(d.tags).flat()));
  if (designs?.length) return { ...entry, designs };
  const modeGroups = entry.modeGroups?.map(({ family, modes }) => ({
    family, modes: modes.filter(m => matchesQuery(query, ...fields, family, m.label, m.id)),
  })).filter(g => g.modes.length);
  if (modeGroups?.length) return { ...entry, modeGroups };
  if (matchesQuery(query, ...fields, entry.description)) return entry;
}

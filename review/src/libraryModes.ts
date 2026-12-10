import { MASK_FAMILY, MASK_LABEL, MASK_MODES, PATTERN_FAMILY, PATTERN_LABEL, PATTERN_MODES } from "../../core/src/morphlab/modes.ts";

export function byFamily<T>(items: T[], familyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const family = familyOf(item);
    const group = groups.get(family);
    if (group) group.push(item);
    else groups.set(family, [item]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b, "en"));
}

function modeList<T extends string>(numbers: Record<T, number>, labels: Record<T, string>, families: Record<T, string>) {
  return (Object.keys(numbers) as T[]).map(id => ({ id, label: labels[id], family: families[id], number: numbers[id] }));
}

export const libraryModes = {
  pattern: modeList(PATTERN_MODES, PATTERN_LABEL, PATTERN_FAMILY),
  morph: modeList(MASK_MODES, MASK_LABEL, MASK_FAMILY),
};
export const modeThumbnail = (kind: keyof typeof libraryModes, id: string) => kind + "-" + id + ".jpg";
export const modeThumbnails = new Set(Object.entries(libraryModes).flatMap(([kind, modes]) =>
  modes.map(m => modeThumbnail(kind as keyof typeof libraryModes, m.id))));

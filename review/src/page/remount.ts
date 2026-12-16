import type { ScanTables } from "../../../core/src/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import type { View } from "./view.ts";

export type { ScanTables };

export async function releaseTables(view: Pick<View, "tables" | "dispose">) {
  try {
    return view.tables?.();
  } finally {
    await view.dispose();
  }
}

export function keepFreshTables(tables: ScanTables, stamps: FilmDoc["scanStamps"], urlOf: (name: string) => string): ScanTables {
  const kept: ScanTables = new Map();
  for (const [url, table] of tables) {
    if (table.stamp && stamps[table.name] === table.stamp && urlOf(table.name) === url) kept.set(url, table);
  }
  return kept;
}

type FilmKeys = Pick<FilmDoc, "engineKey" | "compileKey" | "viewKey" | "sceneKey" | "fxKey">;
export const sameFilmKeys = (a: FilmKeys, b: FilmKeys) =>
  a.engineKey === b.engineKey && a.compileKey === b.compileKey &&
  a.viewKey === b.viewKey && a.sceneKey === b.sceneKey && a.fxKey === b.fxKey;

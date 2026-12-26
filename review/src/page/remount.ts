import type { Engine, ScanTables, replaceEffects, warmEffects } from "../../../core/src/phone.ts";
import type { FilmDoc } from "../film-types.ts";
import type { View } from "./view.ts";
import { checkAllocation } from "./radixResize.ts";
import { warmTimes } from "./liveValues.ts";
import { timing } from "./timing.ts";

export type { ScanTables };

export async function runFilmEvent(init: Promise<void>, apply: () => Promise<void>, reload: () => void) {
  try {
    await init;
    await apply();
  } catch (error) {
    console.warn("[review] Could not update the film in place.", error);
    reload();
  }
}

export function createFxSwap(o: {
  engine: Engine;
  enqueue: (operation: () => Promise<void>) => Promise<void>;
  replace: typeof replaceEffects;
  onWeatherProblem?: (reason?: string) => void;
  setLive: (fx: FilmDoc["track"]["fx"]) => void;
  warm: typeof warmEffects;
  redraw: (film: FilmDoc) => Promise<void>;
}) {
  return (film: FilmDoc) => o.enqueue(async () => {
    await o.engine.pending;
    const swap = async () => {
      const fx = structuredClone(film.track.fx);
      o.replace(o.engine, fx);
      o.setLive(fx);
      timing?.step("swap-done");
      await o.warm(o.engine, warmTimes(film.fxWindows, film.timeline.durationS));
      timing?.step("warm-done");
      await o.redraw(film);
      o.onWeatherProblem?.(o.engine.weatherProblem);
    };
    if (o.engine.gpu.backend === "webgl2") await swap();
    else await checkAllocation(o.engine, swap);
  });
}

// Called in the view queue. The pass embeds the map dimensions and owns its texture.
export async function refreshAir(engine: Engine, time: number, redraw: () => Promise<void>) {
  await engine.pending;
  if (!engine.air) return;
  engine.weather?.dispose();
  engine.weather = undefined;
  engine.air = undefined;
  if (engine.effects?.weather?.(time) && !engine.weatherProblem) await redraw();
}

export async function freshMountOptions(
  tables: ScanTables, fetchStamps: () => Promise<FilmDoc["scanStamps"]>, urlOf: (name: string) => string,
) {
  const stamps = await fetchStamps();
  return { stamps, preloaded: keepFreshTables(tables, stamps, urlOf) };
}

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

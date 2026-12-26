// Live Morph Lab values: the fields the engine reads through uniforms every frame can change in place,
// without compiling the engine again. Pure, so the page and the tests share it. Types only.
import { liveWeather, validWeatherValue, WEATHER_FIELDS, type WeatherField } from "../../../core/src/weatherFields.ts";
import type { FxItem } from "../../../core/src/track.ts";
import type { Segment } from "../film-types.ts";

export const isLiveValue = (value: unknown): value is number | number[] =>
  typeof value === "number" ? Number.isFinite(value) : validWeatherValue(WEATHER_FIELDS.color, value);

const MORPH_LIVE = ["radius", "softness", "style"] as const;

/** Set one live value on the item the engine reads. False when the key is not a live one for this kind. */
export const setItemValue = (item: FxItem | undefined, key: string, value: number | number[]): boolean => {
  if (!item) return false;
  if (item.kind === "fog") {
    const field = liveWeather.find(f => f.key === key) ??
      (Object.hasOwn(WEATHER_FIELDS, key) ? WEATHER_FIELDS[key as WeatherField] : undefined);
    if (!field?.live || !validWeatherValue(field, value)) return false;
    return Reflect.set(item, field.key, value);
  }
  if (!Number.isFinite(value)) return false;
  if (item.kind === "pattern") {
    // only numbers: axis and the reveal field (`pattern`) are not numeric uniforms
    if (typeof (item.settings as Record<string, unknown>)[key] !== "number") return false;
    (item.settings as Record<string, unknown>)[key] = value;
    return true;
  }
  if (item.kind === "morph" && (MORPH_LIVE as readonly string[]).includes(key) && typeof (item as Record<string, unknown>)[key] === "number") {
    (item as Record<string, unknown>)[key] = value;
    return true;
  }
  return false;
};

/** Copy every live value of `next` onto the items the engine reads. Items that don't match by kind are left alone. */
export const applyItemValues = (target: FxItem[], next: FxItem[]): void => {
  for (const [i, item] of next.entries()) {
    const to = target[i];
    if (!to || to.kind !== item.kind) continue;
    if (item.kind === "fog" && to.kind === "fog") {
      for (const { key } of liveWeather) {
        const value = item[key];
        if (value === undefined) delete to.color;
        else setItemValue(to, key, value);
      }
    }
    else if (item.kind === "pattern" && to.kind === "pattern") {
      // settings.pattern is compiled in (it is in the compile key), so it never changes here
      const { pattern: _pattern, ...rest } = item.settings;
      Object.assign(to.settings, rest);
    }
    else if (item.kind === "morph" && to.kind === "morph") {
      for (const key of MORPH_LIVE) (to as Record<string, unknown>)[key] = (item as Record<string, unknown>)[key];
    }
  }
};

/** The fx item index of a block that is an EFFECTS entry (the cues start with EFFECTS); undefined for any other block. */
export const fxIndexOfSegment = (seg: Segment): number | undefined =>
  seg.ref?.list === "EFFECTS" ? seg.ref.index : undefined;

/** A film change needs a page reload when the engine's compile key or the page bundle changed; otherwise the values apply live. */
export const filmChangeNeedsReload = (
  current: { compileKey: string; bundleHash: string },
  next: { compileKey?: string; engineKey: string; bundleHash: string },
): boolean => (next.compileKey ?? next.engineKey) !== current.compileKey || next.bundleHash !== current.bundleHash;

export type FilmKeys = { bundleHash: string; viewKey: string; sceneKey: string; fxKey: string; walkKey?: string };
export type FilmChange = "none" | "swap" | "resize" | "remount" | "reload";
type Capabilities = { swap: boolean; resize: boolean; remount: boolean; hasGraphics: boolean };

export function decideFilmChange(current: FilmKeys, next: FilmKeys, can: Capabilities): FilmChange {
  if (current.bundleHash !== next.bundleHash) return "reload";
  const view = current.viewKey !== next.viewKey;
  const fx = current.fxKey !== next.fxKey;
  const rebuild = can.remount ? "remount" : "reload";
  if (current.sceneKey !== next.sceneKey) return rebuild;
  if (can.hasGraphics && (view || current.walkKey !== next.walkKey)) return rebuild;
  if (view && fx) return rebuild;
  if (view) return can.resize ? "resize" : rebuild;
  if (fx) return can.swap ? "swap" : rebuild;
  return "none";
}

type Version = Partial<FilmKeys> & { bundleHash: string; engineKey: string; compileKey?: string };
export const hasFilmKeys = (v: Version): v is Version & FilmKeys => !!(v.viewKey && v.sceneKey && v.fxKey);

export function filmChangeFor(
  current: Version & { compileKey: string }, next: Version, can: Capabilities,
  before: FxItem[] = [], after: FxItem[] = [], legacy = false,
): FilmChange {
  if (legacy || !hasFilmKeys(current) || !hasFilmKeys(next)) return filmChangeNeedsReload(current, next) ? "reload" : "none";
  const morph = (item: FxItem) => item.kind === "morph";
  return decideFilmChange(current, next, { ...can, swap: can.swap && !before.some(morph) && !after.some(morph) });
}

/** The program covers the entire remaining stack, even after removing a single item. */
export function warmTimes(windows: [number, number][] | undefined, duration: number): number[] {
  const times = new Set<number>();
  for (const [a, b] of windows ?? []) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const start = Math.max(0, a), end = Math.min(b, duration);
    const mid = Math.min((a + b) / 2, a + 1, duration - 1e-6);
    const t = mid > start && mid < end ? mid : (start + end) / 2;
    if (t > start && t < end) times.add(t);
  }
  return [...times];
}

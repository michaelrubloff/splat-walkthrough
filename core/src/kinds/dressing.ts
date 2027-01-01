/** What the set dressing kinds share (string lights, lanterns): how they sway, light up and are measured. Plain numbers. */
import type { V3 } from "../gfxPlan.ts";

// The same hash as fnv1a32 in gfxDesign.ts. It is copied, not imported: gfxDesign.ts reaches the renderer's
// types through formation.ts, and a plan file must type-check in a project that has only the plan.
function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(value)) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export const DRESSING_HEADROOM = 2.1; // m: glass a walker passes beneath stays this far over the floor
// Stored color before tint. A bright white surface reflects more than the dark wire,
// so it has less room for emission. dressing.test checks the sum at reference-white
// illumination and maximum metered gain against a possible float32 shoulder overflow.
const emissionLimit = {
  filament: 1.6, glass: 0.63, liner: 0.4, opal: 0.65,
  chimney: 1.05, pane: 0.63, paper: 0.68,
};
export const lampEmission = (part: keyof typeof emissionLimit, stored: number) => Math.min(emissionLimit[part], stored);
// Night supplies its own target even where the uncalibrated backlight falls short.
// The white diffusers reflect much more blue than red at night. Leave that room
// even for a custom white tint, and keep the default lamps warm through the shoulder.
export const NIGHT_DIFFUSER = [1.45, 1.45, 1] as const;
export const NIGHT_CHIMNEY = 1.45;
export const WIND_DEFAULT = 0.3;
export const RISE = 0.15; // seconds a string's bulb takes to come on
const TAU = 2 * Math.PI;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const easeInOut = (x: number) => { const t = clamp(x, 0, 1); return t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2; };
/** The time at which easeInOut reaches y. */
export const easeInOutAt = (y: number) => y < 0.5 ? Math.cbrt(y / 4) : 1 - Math.cbrt(2 * (1 - y)) / 2;

/** A seed for the piece's own unevenness: the one given, else its name's (its layout is asked for without a project). */
export const seedOf = (it: { name: string; seed?: number }) => it.seed ?? fnv1a32(it.name);

/** How lit a lamp is, x = 0..1 through its rise: up, one brief dip as the current settles, then steady. Never over 1. */
export function strike(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x < 0.35 ? 0.8 * x / 0.35 : x < 0.6 ? 0.8 - 0.45 * (x - 0.35) / 0.25 : 0.35 + 0.65 * (x - 0.6) / 0.4;
}

/**
 * The lean of something hanging `length` m under what holds it, in radians: a pendulum at its true period, its swing
 * growing and dying with slow gusts, so it never repeats in a film. At most `most` * wind.
 */
export function sway(s: number, length: number, wind: number, most: number, phase: number): number {
  if (!(wind > 0)) return 0;
  const rate = Math.sqrt(9.81 / Math.max(0.05, length));
  const gust = 0.6 + 0.25 * Math.sin(0.41 * s + 2.3 * phase) + 0.15 * Math.sin(0.97 * s + phase);
  return wind * most * (0.25 * Math.sin(0.33 * s + 1.7 * phase) + 0.75 * gust * Math.sin(rate * s + phase));
}
export const phaseOf = (random: () => number) => random() * TAU;

/** How far under its pivot a body reaches (down `reach`, `half` wide each way) as it leans up to `angle`. */
export function lowestReach(reach: number, half: number, angle: number): number {
  const worst = Math.min(Math.atan2(half, reach), Math.abs(angle));
  return reach * Math.cos(worst) + half * Math.sin(worst);
}

type Wanted = { name: string; on?: number; wind?: number; color?: string; nightDownReach?: number };
/** The settings both kinds share, checked by name. */
export function dressingCheck(it: Wanted, kind: string): void {
  const bad = (what: string) => new Error(`graphic "${it.name}" (${kind}): ${what}`);
  if (it.on !== undefined && !(Number.isFinite(it.on) && it.on >= 0)) throw bad(`on must be 0 or more seconds after t0, not ${it.on}`);
  if (it.wind !== undefined && !(Number.isFinite(it.wind) && it.wind >= 0 && it.wind <= 1)) throw bad(`wind must be between 0 and 1, not ${it.wind}`);
  if (it.color !== undefined && !/^#[0-9a-f]{6}$/i.test(it.color)) throw bad(`color ${JSON.stringify(it.color)} is not #rrggbb`);
  const reach = it.nightDownReach;
  if (reach !== undefined && !(Number.isFinite(reach) && reach >= 0.1 && reach <= 6)) {
    throw bad(`nightDownReach must be between 0.1 and 6 m, received ${reach}`);
  }
}
/** A setting between two limits, checked by name. */
export function within(it: Wanted, kind: string, field: string, value: number, lo: number, hi: number, unit = " m"): void {
  if (!(Number.isFinite(value) && value >= lo - 1e-9 && value <= hi + 1e-9)) {
    throw new Error(`graphic "${it.name}" (${kind}): ${field} must be between ${+lo.toFixed(3)} and ${+hi.toFixed(3)}${unit}, not ${+value.toFixed(3)}`);
  }
}
/** The design named among `ids` (the first when none is). */
export function designAmong<T extends string>(it: { name: string; design?: string }, kind: string, ids: readonly T[]): T {
  const design = it.design ?? ids[0];
  if (!(ids as readonly string[]).includes(design)) throw new Error(`graphic "${it.name}": no design "${design}" for ${kind}; try: ${ids.join(", ")}`);
  return design as T;
}
export const add = (a: V3, b: V3, k = 1): V3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];

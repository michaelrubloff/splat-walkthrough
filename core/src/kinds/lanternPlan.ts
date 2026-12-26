/**
 * A lantern hung from something overhead or on a wall bracket, as plain numbers (no three.js, no DOM, no scene): its size,
 * where its lamp is, how it comes on and how it swings. src/kinds/lanternParts.ts makes the solids and
 * src/kinds/lantern.ts draws them.
 *
 * The piece's frame: the origin at `at` (on the wall, or on the underside it hangs from), x to the viewer's right, y up,
 * +z out of the wall or toward where it is seen from. Meters.
 */
import type { LanternItem, V3 } from "../gfxPlan.ts";
import { rng } from "../gfxLook.ts";
import { lightPower } from "../lightBudget.ts";
import { clamp, designAmong, dressingCheck, lowestReach, phaseOf, seedOf, strike, sway, WIND_DEFAULT, within } from "./dressing.ts";

export const LANTERN_DESIGN_IDS = ["carriage", "opalGlobe", "paper"] as const;
export type LanternDesign = typeof LANTERN_DESIGN_IDS[number];
/**
 * Each design: its height and default drop in meters; its width, the middle of its lamp (down from its top) and the
 * lit area seen from one side as shares of the height; how many times brighter than the local white that area is; the
 * lamp's color temperature.
 */
export const LANTERN = {
  carriage: { size: 0.45, drop: 0.6, w: 0.57, lamp: 0.64, area: 0.24, glow: 4, kelvin: 2400 },
  opalGlobe: { size: 0.3, drop: 0.4, w: 0.8, lamp: 0.6, area: Math.PI * 0.4 ** 2, glow: 4, kelvin: 2900 },
  paper: { size: 0.4, drop: 0.5, w: 0.9, lamp: 0.5, area: 0.62, glow: 2.5, kelvin: 2500 },
} as const;
export const LANTERN_SIZE = [0.2, 1.5] as const;
export const LANTERN_DROP = [0.08, 6] as const;
const LEAN = 0.1; // radians at wind 1
const ARRIVE = 0.8, LIGHT = 0.25; // seconds: it comes into place, and its lamp comes up

export const lanternDesign = (it: LanternItem) => designAmong(it, "lantern", LANTERN_DESIGN_IDS);
export function lanternDefaults(it: LanternItem) {
  const design = lanternDesign(it), d = LANTERN[design];
  return { design, h: it.size ?? d.size, drop: it.drop ?? d.drop, wind: it.wind ?? WIND_DEFAULT };
}
/** A globe on a wall stands on a stiff gooseneck; everything else hangs free. */
export const lanternHangs = (it: LanternItem) => !(it.mount === "wall" && lanternDesign(it) === "opalGlobe");

/** Stops with the piece's name when its settings cannot be drawn. */
export function lanternCheck(it: LanternItem): void {
  const { h, drop } = lanternDefaults(it);
  if (!it.at || ![it.at.u, it.at.v, it.at.y].every(Number.isFinite)) throw new Error(`graphic "${it.name}" (lantern): at must be a point with u, v and y`);
  if (!["wall", "hang"].includes(it.mount)) throw new Error(`graphic "${it.name}" (lantern): mount must be "wall" or "hang"`);
  const [field, way] = it.mount === "wall" ? ["normal", it.normal] : ["faceToward", it.faceToward];
  if (!Number.isFinite(way?.u) || !Number.isFinite(way?.v) || (it.mount === "wall" && !(Math.hypot(way.u, way.v) > 1e-6))) {
    throw new Error(`graphic "${it.name}" (lantern): mount "${it.mount}" needs ${field}`);
  }
  within(it, "lantern", "size", h, ...LANTERN_SIZE);
  if (it.mount === "hang") within(it, "lantern", "drop", drop, ...LANTERN_DROP);
  dressingCheck(it, "lantern");
}

/** The middle of its lamp, the point it swings from, the lantern's height and width, and the world height of its lowest point however it swings. */
export function lanternLayout(it: LanternItem): { design: LanternDesign; lamp: V3; pivot: V3; top: V3; h: number; w: number; bottom: number; phase: number } {
  lanternCheck(it);
  const { design, h, drop, wind } = lanternDefaults(it), d = LANTERN[design], w = d.w * h;
  // on a wall it hangs from an arm that keeps its side 0.1 m and more off the wall
  const pivot: V3 = it.mount === "wall" ? [0, 0.3 * h, w / 2 + 0.1 + 0.1 * h] : [0, 0, 0];
  const top: V3 = [0, it.mount === "wall" ? pivot[1] - 0.12 * h : -drop, pivot[2]];
  const lean = lanternHangs(it) ? wind * LEAN + Math.PI / 90 : 0; // and the 2 degrees a neglected one hangs off true
  const random = rng(Math.imul(seedOf(it), 0x9e3779b1) >>> 0);
  random();
  return { design, lamp: [0, top[1] - d.lamp * h, top[2]], pivot, top, h, w,
    bottom: it.at.y + pivot[1] - lowestReach(pivot[1] - top[1] + h, w / 2, lean), phase: phaseOf(random) };
}

/** Up from the first frame: a lantern that is told when to light and starts with the film was there before it. */
const already = (it: LanternItem) => it.on !== undefined && it.t0 <= 0;
const lightsAt = (it: LanternItem) => Math.max(it.on ?? 0, already(it) ? 0 : ARRIVE);
/** Seconds after t0 at which it hangs in place, lit. */
export const lanternSettled = (it: LanternItem) => lightsAt(it) + LIGHT;
/** The lantern `s` seconds after t0: how far it has come into place, how lit its lamp is, and its lean (radians). */
export function lanternState(it: LanternItem, s: number): { arrive: number; lit: number; swing: number } {
  const { pivot, lamp, phase } = lanternLayout(it), { wind } = lanternDefaults(it);
  return {
    arrive: already(it) ? Number(s >= 0) : 1 - (1 - clamp(s / ARRIVE, 0, 1)) ** 3,
    lit: strike((s - lightsAt(it)) / LIGHT),
    swing: lanternHangs(it) ? sway(s, pivot[1] - lamp[1], wind, LEAN, phase) : 0,
  };
}

/** Its power when lit (src/lightBudget.ts): what glows as seen from one side, at the design's glow. */
export function lanternPower(it: LanternItem): number {
  const { design, h } = lanternDefaults(it), d = LANTERN[design];
  return lightPower(d.area * h * h, d.glow);
}

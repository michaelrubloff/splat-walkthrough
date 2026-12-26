/**
 * String lights between two points, as plain numbers (no three.js, no DOM, no scene), so the recipe, the reports and the
 * tests read them under Node: the hanging cable, where the bulbs go, how they come on and how the string sways.
 * src/kinds/festoonParts.ts makes the solids and src/kinds/festoon.ts draws them.
 *
 * The piece's frame: the origin at `from`, x level toward `to`, y up, and z square to both. Meters. The whole string
 * turns about the line between its ends, which leaves the ends where they are fixed.
 */
import type { FestoonItem, P3, V3 } from "../gfxPlan.ts";
import { rng } from "../gfxLook.ts";
import { lightPower } from "../lightBudget.ts";
import { clamp, designAmong, dressingCheck, easeInOut, easeInOutAt, lowestReach, phaseOf, RISE, seedOf, strike, sway, WIND_DEFAULT, within } from "./dressing.ts";

export const FESTOON_DESIGN_IDS = ["filament", "shaded", "opal"] as const;
export type FestoonDesign = typeof FESTOON_DESIGN_IDS[number];
/**
 * Each design in meters: bulbs apart, the cable's radius, the cord from the cable to the socket, the socket, the glass
 * (its length and radius), how wide the drop is at its widest, the bulb's color temperature and how many times
 * brighter than the local white its glass is (a filament as a marquee's, an opal ball spread over its face).
 */
export const FESTOON = {
  filament: { every: 0.6, cable: 0.005, cord: 0.06, socket: 0.05, glass: 0.1, radius: 0.032, half: 0.032, kelvin: 2300, glow: 15 },
  shaded: { every: 0.9, cable: 0.006, cord: 0.05, socket: 0.06, glass: 0.085, radius: 0.03, half: 0.125, kelvin: 2700, glow: 15 },
  opal: { every: 0.45, cable: 0.005, cord: 0.015, socket: 0.035, glass: 0.1, radius: 0.05, half: 0.05, kelvin: 2900, glow: 6 },
} as const;
export const FESTOON_RUN = [1, 15] as const; // m between the two ends
export const FESTOON_MAX_BULBS = 200;
export const FESTOON_SAG = { share: 0.06, least: 0.05, floor: 0.02, start: 0.15, most: 1 / 3 } as const; // shares are of the run
const APART = 0.05; // seconds between one bulb coming on and the next
const ALL_ON = 3; // seconds: a long string comes on this fast at most, its bulbs closer together in time
const LEAN = 0.09; // radians the string leans at wind 1
const DROP_LEAN = 0.07; // and each drop on its own
const TILT = 4 * Math.PI / 180; // how far off true a drop may hang
const STEPS = 96; // points along the cable

export const festoonDesign = (it: FestoonItem) => designAmong(it, "festoon", FESTOON_DESIGN_IDS);
/** The two ends' distance: level, up (positive toward `to`), and straight. */
export function festoonSpan({ from, to }: { from: P3; to: P3 }) {
  const level = Math.hypot(to.u - from.u, to.v - from.v), rise = to.y - from.y;
  return { level, rise, run: Math.hypot(level, rise) };
}
/** The sag nobody asked for: 6 % of the run, at least 0.15 m where a short run allows it. */
export const festoonSag = (run: number) =>
  Math.round(clamp(Math.max(FESTOON_SAG.share * run, FESTOON_SAG.start), FESTOON_SAG.least, FESTOON_SAG.most * run) * 1e6) / 1e6;
/** From the cable down to the lowest glass of a drop hanging straight. */
export function festoonDrop(design: FestoonDesign) { const d = FESTOON[design]; return d.cord + d.socket + d.glass; }

export type FestoonBulb = {
  at: V3; // where its cord leaves the cable
  tilt: number; // radians off true, along the cable
  order: number; // its place among the bulbs that come on
  kelvin: number;
  k: number; // its place along the cable, 0 at `from` and 1 at `to`
};
export type FestoonLayout = { design: FestoonDesign; run: number; sag: number; length: number; cable: V3[]; bulbs: FestoonBulb[]; low: number; phase: number };

/** Stops with the piece's name when its settings cannot be drawn. */
export function festoonCheck(it: FestoonItem): void {
  const design = festoonDesign(it);
  for (const [name, p] of [["from", it.from], ["to", it.to]] as const) {
    if (!p || ![p.u, p.v, p.y].every(Number.isFinite)) throw new Error(`graphic "${it.name}" (festoon): ${name} must be a point with u, v and y`);
  }
  const { level, rise, run } = festoonSpan(it);
  within(it, "festoon", "the run between its two ends", run, ...FESTOON_RUN);
  if (Math.abs(rise) > level + 1e-9) {
    throw new Error(`graphic "${it.name}" (festoon): its ends are ${Math.abs(rise).toFixed(2)} m apart in height over ${level.toFixed(2)} m: 45 degrees is the steepest`);
  }
  within(it, "festoon", "sag", it.sag ?? festoonSag(run), FESTOON_SAG.least, FESTOON_SAG.most * run);
  within(it, "festoon", "every", it.every ?? FESTOON[design].every, 0.15, 3);
  dressingCheck(it, "festoon");
  if (it.walls !== undefined && !(Array.isArray(it.walls) && it.walls.length === 2
    && it.walls.every(n => n === null || (Number.isFinite(n?.u) && Number.isFinite(n?.v) && Math.hypot(n.u, n.v) > 1e-6)))) {
    throw new Error(`graphic "${it.name}" (festoon): walls takes a direction out of the wall, or null, for each end`);
  }
  const { count } = spacing(it, design);
  if (count > FESTOON_MAX_BULBS) throw new Error(`graphic "${it.name}" (festoon): ${count} bulbs, the limit is ${FESTOON_MAX_BULBS}`);
}

/** The cable at k = 0..1 (level share), in the piece's frame: a parabola, within a centimeter of a hanging cable at these sags. */
const curve = (level: number, rise: number, sag: number, k: number): V3 => [k * level, k * rise - 4 * sag * k * (1 - k), 0];
function spacing(it: FestoonItem, design: FestoonDesign) {
  const { level, rise, run } = festoonSpan(it), sag = it.sag ?? festoonSag(run);
  const cable = Array.from({ length: STEPS + 1 }, (_, i) => curve(level, rise, sag, i / STEPS));
  const far = [0];
  for (let i = 1; i <= STEPS; i++) far.push(far[i - 1] + Math.hypot(cable[i][0] - cable[i - 1][0], cable[i][1] - cable[i - 1][1]));
  const length = far[STEPS];
  return { level, rise, run, sag, cable, far, length, count: Math.max(1, Math.round(length / (it.every ?? FESTOON[design].every))) };
}
/** The point `s` meters along the cable from `from`. */
export function alongCable(cable: V3[], s: number): V3 {
  for (let i = 1, left = s; i < cable.length; i++) {
    const [a, b] = [cable[i - 1], cable[i]], step = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (left <= step || i === cable.length - 1) return a.map((v, k) => v + (b[k] - v) * clamp(left / step, 0, 1)) as V3;
    left -= step;
  }
  return cable[0];
}

const layouts = new WeakMap<FestoonItem, FestoonLayout>();
/**
 * The cable and its bulbs: as far apart as each other along the cable, but for the 3 % and the lean that a hand leaves.
 * `low` is the world height of the lowest glass, however the string sways.
 */
export function festoonLayout(it: FestoonItem): FestoonLayout {
  const known = layouts.get(it);
  if (known) return known;
  festoonCheck(it);
  const design = festoonDesign(it), d = FESTOON[design];
  const { run, sag, cable, length, count } = spacing(it, design);
  const random = rng(Math.imul(seedOf(it), 0x9e3779b1) >>> 0);
  random();
  const step = length / count, wind = it.wind ?? WIND_DEFAULT;
  const bulbs = Array.from({ length: count }, (_, i): FestoonBulb => {
    const s = (i + 0.5 + (random() - 0.5) * 0.03) * step;
    return { at: alongCable(cable, s), tilt: (random() - 0.5) * 2 * TILT, order: i, kelvin: d.kelvin + (random() - 0.5) * 200, k: s / length };
  });
  const lean = TILT + wind * (2 * LEAN + DROP_LEAN);
  const low = it.from.y + Math.min(...bulbs.map(b => b.at[1] - lowestReach(festoonDrop(design), d.half, lean)));
  const layout = { design, run, sag, length, cable, bulbs, low, phase: phaseOf(random) };
  layouts.set(it, layout);
  return layout;
}

/** Up from the first frame: a string that is told when to light and starts with the film was there before it. */
const already = (it: FestoonItem) => it.on !== undefined && it.t0 <= 0;
const drawTime = (run: number) => clamp(0.12 * run, 0.6, 1.5);
/** Seconds after t0 at which each bulb starts to come on: in order, each one behind the cable's end, none before `on`. */
export function festoonStarts(it: FestoonItem): number[] {
  const { run, bulbs } = festoonLayout(it), apart = Math.min(APART, ALL_ON / bulbs.length), first = it.on ?? 0;
  let last = -Infinity;
  return bulbs.map(b => last = Math.max(first, last + apart, already(it) ? 0 : easeInOutAt(b.k) * drawTime(run) + 0.1));
}
/** Seconds after t0 at which the last bulb is on. */
export const festoonSettled = (it: FestoonItem) => Math.max(already(it) ? 0 : drawTime(festoonLayout(it).run), festoonStarts(it).at(-1)! + RISE);

/** The string `s` seconds after t0: how much of the cable is out, how lit each bulb is, and how it leans (radians). */
export function festoonState(it: FestoonItem, s: number): { drawn: number; lit: number[]; swing: number; drops: number[] } {
  const { run, sag, bulbs, design, phase } = festoonLayout(it), wind = it.wind ?? WIND_DEFAULT;
  const reach = festoonDrop(design), body = 0.8 * sag + reach / 2;
  // the string's true rate about the line between its ends; each drop follows it late and swings a little by itself
  const swing = (at: number) => sway(at, body, wind, LEAN, phase);
  return {
    drawn: already(it) ? Number(s >= 0) : easeInOut(s / drawTime(run)),
    lit: festoonStarts(it).map(start => strike((s - start) / RISE)),
    swing: swing(s),
    drops: bulbs.map((b, i) => sway(s, reach, wind, DROP_LEAN, phase + 2.4 * i) + 0.5 * (swing(s - 0.12) - swing(s))),
  };
}

/** The whole string's power when lit (src/lightBudget.ts): every bulb's glass as a disc, at the design's glow. */
export function festoonPower(it: FestoonItem): number {
  const { bulbs, design } = festoonLayout(it), d = FESTOON[design];
  return lightPower(bulbs.length * Math.PI * d.radius ** 2, d.glow);
}

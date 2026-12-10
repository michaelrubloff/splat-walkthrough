/**
 * Blade signs on a wall, as plain numbers (no three.js, no DOM), so scripts/export-gfx.mts, the recipe and the tests can
 * read them under Node: the defaults and checks, how the bracket swings out from the wall and the sign lights up, how a
 * wrought-iron frame sways, and how large the lettering is. src/kinds/blade.ts draws them.
 *
 * The piece's frame: x to the viewer's right as they face the wall (along the wall), y up, the origin on the wall plane
 * at the bracket plate's back center, +z out of the wall. The sign's face stands in the plane x = 0, so it reads from
 * both sides along the street. Meters.
 */
import type { BladeItem } from "../gfxPlan.ts";
import { rng } from "../gfxLook.ts";
import { strikeAt } from "./neonPlan.ts";

export const BLADE_DESIGN_IDS = ["enamelShop", "lightbox", "wroughtIron", "edgeLit"] as const;
export type BladeDesign = typeof BLADE_DESIGN_IDS[number];
export const BLADE_OUT = 0.9; // the sign's far edge, from the wall
export const BLADE_W = 0.7; // the sign's width, out from the wall
export const BLADE_H = 0.5; // the sign's height with what it hangs by
export const BLADE_SWING_DEG = 3; // a wrought-iron frame's sway, degrees
export const BLADE_STANDOFF = 0.01; // the recipe puts the plate's back this far off the wall's visible front
export const BLADE_PLATE_W = 0.2; // the widest a bracket plate is: all the sign needs of the wall (the wall check)
export const BLADE_CLEAR = 0.12; // the sign's near edge stands at least this far off the wall (ruling R9 asks 0.08)
export const BLADE_HINGE = 0.05; // the hinge pin's distance off the wall
export const BLADE_SWING_END = 1.5; // seconds the swing out takes to settle to within half a degree
export const BLADE_LIGHT_FROM = 0.9; // seconds after t0 a lit sign starts to strike, as the swing reaches its far point
export const BLADE_MARGIN = 0.08; // the lettering keeps this far from each side edge

/** Etching over a dead LED still scatters light carried along the acrylic from the live LEDs. */
export const edgeEtchLevels = (dead: readonly boolean[]): number[] => dead.map(off => off ? 0.4 : 1);
export const BLADE_MAX_W = 1.4; // the widest a note's blade grows to read
export const BLADE_MAX_H = 1.0;
const SWING_ZETA = 0.75; // damping of the swing out: about 3 % overshoot
const SWING_PEAK = 0.9; // seconds to the first (farthest) point of the swing

/** What the sign hangs by: the height from the top of the assembly down to the top of the panel, per design. */
export const bladeHang = (design: BladeDesign) => design === "enamelShop" ? 0.07 : design === "wroughtIron" ? 0.09 : 0;

export const bladeDefaults = (it: Pick<BladeItem, "out" | "w" | "h" | "swing">) =>
  ({ out: it.out ?? BLADE_OUT, w: it.w ?? BLADE_W, h: it.h ?? BLADE_H, swing: it.swing ?? BLADE_SWING_DEG });

// ------------------------------------------------------------------------------------------------ the checks
const bad = (it: BladeItem, what: string) => new Error(`graphic "${it.name}" (blade): ${what}`);

/** Stops with the item's name when it cannot be drawn. */
export function bladeCheck(it: BladeItem): void {
  if (typeof it.text !== "string" || !it.text.trim()) throw bad(it, "needs text");
  if (it.sub !== undefined && typeof it.sub !== "string") throw bad(it, "sub must be a line of words");
  const { out, w, h, swing } = bladeDefaults(it);
  const range = (key: string, v: number, lo: number, hi: number) => {
    if (!(Number.isFinite(v) && v >= lo && v <= hi)) throw bad(it, `${key} must be between ${lo} and ${hi}, not ${v}`);
  };
  range("w", w, 0.3, 2.4);
  range("h", h, 0.2, 1.6);
  range("out", out, 0.2, 3);
  range("swing", swing, 0, 15);
  if (out - w < BLADE_CLEAR - 1e-9) {
    throw bad(it, `out ${out} must be at least w + ${BLADE_CLEAR} (${(w + BLADE_CLEAR).toFixed(2)}): the sign's near edge stands ${BLADE_CLEAR} m off the wall`);
  }
  const { u, v } = it.normal ?? { u: NaN, v: NaN };
  if (!(Number.isFinite(u) && Number.isFinite(v) && Math.hypot(u, v) > 1e-6)) throw bad(it, "normal must be a direction out of the wall");
  const { u: au, v: av, y } = it.at ?? { u: NaN, v: NaN, y: NaN };
  if (![au, av, y].every(Number.isFinite)) throw bad(it, "at must be a point on the wall");
}

// ------------------------------------------------------------------------------------------------ the lettering
const ADVANCE = 0.66; // a capital's advance, in ems
const CAP_EM = 0.72; // a capital's height, in ems
/** Ems of the main line as a share of the panel's height, without and with a second line. */
const EM_SHARE = { one: 0.62, two: 0.46 } as const;
const SUB_EM = 0.5; // the second line's size, as a share of the first's

/** The panel the lettering is on: its size and where it sits in the piece (design-dependent). */
export function bladePanel(it: Pick<BladeItem, "out" | "w" | "h">, design: BladeDesign) {
  const { out, w, h } = bladeDefaults(it);
  const hang = bladeHang(design), ph = h - hang;
  return { zNear: out - w, zFar: out, w, h: ph, top: h / 2 - hang, center: h / 2 - hang - ph / 2 };
}

/** The lettering the builder fits to the panel: the first line's em and capital height, and the second's em (0 with none). */
export function bladeLettering(it: BladeItem, design: BladeDesign = "enamelShop") {
  const { w, h } = bladePanel(it, design);
  const room = w - 2 * BLADE_MARGIN;
  const em = Math.min(h * (it.sub ? EM_SHARE.two : EM_SHARE.one), room / (ADVANCE * Math.max(1, [...it.text].length)));
  const sub = it.sub ? Math.min(em * SUB_EM, room / (ADVANCE * Math.max(1, [...it.sub].length))) : 0;
  // `limited`: the words are wider than the panel allows, so the lettering is smaller than the panel's height would carry
  return { em, cap: CAP_EM * em, sub, room, limited: em < h * (it.sub ? EM_SHARE.two : EM_SHARE.one) - 1e-6 };
}

/**
 * The panel a note's blade needs for capitals `cap` tall (what signCapHeight gives for the reading distance): at least the
 * defaults, growing in height and width to fit, and `out` grown so the near edge stays clear of the wall. `fits` is false
 * when the words need more than the widest blade (BLADE_MAX_W): the lettering then shrinks to the width there is.
 */
export function bladeSize(text: string, sub: string | undefined, cap: number, design: BladeDesign = "enamelShop") {
  const em = cap / CAP_EM, hang = bladeHang(design);
  const needH = em / (sub ? EM_SHARE.two : EM_SHARE.one) + hang;
  const h = Math.min(BLADE_MAX_H, Math.max(BLADE_H, Math.ceil(needH * 100) / 100));
  const line = (s: string | undefined, e: number) => s ? ADVANCE * [...s].length * e : 0;
  const needW = Math.max(line(text, em), line(sub, em * SUB_EM)) + 2 * BLADE_MARGIN;
  const wide = Math.min(BLADE_MAX_W, Math.max(BLADE_W, Math.ceil(needW * 100) / 100));
  const out = Math.max(BLADE_OUT, Math.ceil((wide + BLADE_CLEAR + 0.08) * 100) / 100);
  return { w: wide, h, out, fits: needW <= BLADE_MAX_W + 1e-9 };
}

// ------------------------------------------------------------------------------------------------------ the moves
/**
 * The bracket's angle out from the wall, in degrees, `s` seconds after t0: 0 flat against the wall, swinging out to 90 with
 * a damped settle (a spring: first past 90 at about 0.7 s, farthest at 0.9 s, a few degrees over, within half a degree of 90
 * from 1.5 s on). Closed form, never above 100.
 */
export function bladeAngle(s: number): number {
  if (!(s > 0)) return 0;
  const k = Math.sqrt(1 - SWING_ZETA * SWING_ZETA), wd = Math.PI / SWING_PEAK, decay = SWING_ZETA * wd / k;
  return 90 * (1 - Math.exp(-decay * s) * (Math.cos(wd * s) + (SWING_ZETA / k) * Math.sin(wd * s)));
}

/** How lit a lit sign's tubes are, `s` seconds after t0: dark through the swing, then striking on with a seeded stutter. */
export const bladeLit = (seed: number, s: number): number => strikeAt(seed, s - BLADE_LIGHT_FROM);

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/**
 * The roll of a hung wrought-iron frame about its bar, in degrees, `s` seconds after t0: two slow swings added, phases and
 * periods from the seed, building up once the bracket has settled. Never more than the amplitude: `swing` degrees, or
 * between 1.6 and 2 times that when `wild` (a neglected piece). Closed form.
 */
export function bladeSway(swing: number, seed: number, s: number, wild: boolean): number {
  const random = rng(seed + 977);
  const t1 = 3.4 + 1.6 * random(), t2 = 1.9 + 0.8 * random(), p1 = random() * 2 * Math.PI, p2 = random() * 2 * Math.PI;
  const wildness = 1.6 + 0.4 * random();
  const amplitude = swing * (wild ? wildness : 1);
  const build = smooth(1.2, 2.6, s);
  return amplitude * build * (0.7 * Math.sin(2 * Math.PI * s / t1 + p1) + 0.3 * Math.sin(2 * Math.PI * s / t2 + p2));
}

/** How far a neglected blade hangs off true about its bar: 1 to 2 degrees either way, seeded (0 with `neglected` false). */
export function bladeLean(seed: number, neglected: boolean): number {
  if (!neglected) return 0;
  const random = rng(seed + 13);
  return (0.5 + 0.5 * random()) * (random() < 0.5 ? -1 : 1) * 2;
}

/** Seconds from t0 to a finished blade: swung out and, if lit, struck on. */
export const BLADE_SETTLE = BLADE_SWING_END;

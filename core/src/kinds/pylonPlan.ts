/**
 * A wayfinding pylon on the ground, as plain numbers (no three.js, no DOM; gfxLook's seeded `rng` is plain numbers too), so scripts/export-gfx.mts, the recipe and the
 * tests can read them under Node: the checks on an item, how it rises out of the ground and turns its panels into place,
 * how its arrows pulse, and how the words are laid out on it. src/kinds/pylon.ts draws it.
 *
 * The piece's frame: x to the viewer's right, y up, the origin on the ground at the pylon's foot, +z toward the viewer.
 * Meters.
 */
import type { PylonItem } from "../gfxPlan.ts";
import { rng } from "../gfxLook.ts";

export const PYLON_DESIGN_IDS = ["transitEnamel", "parkTimber", "glassSteel", "digital"] as const;
export type PylonDesign = typeof PYLON_DESIGN_IDS[number];
export const PYLON_ARROWS = ["left", "right", "up", "none"] as const;
export type PylonArrow = typeof PYLON_ARROWS[number];
export const PYLON_H_DEFAULT = 2.4;
export const PYLON_RISE = 1.2; // seconds it takes to rise out of the ground (the `rise` moment is t0)
export const PYLON_SETTLE = 1.8; // seconds after t0 at which the panels are square on and it is finished
export const PYLON_PULSE = 1.4; // seconds one pulse of the arrows takes, from the moment it settles
export const PYLON_CAP_DEFAULT = 0.18; // capital height without a reading distance (the sign's smallest)
export const PYLON_CAP_MIN_FIT = 0.10; // smallest capital height a first write shrinks to so words fit the panel
export const PYLON_MAX_W = 1.4; // the widest panel a pylon can carry (m)
export const PYLON_MAX_LINES = 8;
const TURN_FROM = 1.0; // the panels begin to turn here, one after another
const TURN_STAGGER = 0.3;
const TURN_FOR = 0.5;

/** Where each design's lettering sits: `bottom` meters above the ground, `top` meters below the top. */
const ZONE: Record<PylonDesign, { bottom: number; top: number }> = {
  transitEnamel: { bottom: 0.55, top: 0.5 }, // under the color band
  parkTimber: { bottom: 0.75, top: 0.3 },
  glassSteel: { bottom: 0.5, top: 0.3 },
  digital: { bottom: 0.55, top: 0.3 },
};
/** The narrowest panel of each design (m). */
const MIN_W: Record<PylonDesign, number> = { transitEnamel: 0.55, parkTimber: 0.55, glassSteel: 0.6, digital: 0.65 };
const CHAR_W = 0.9; // a letter's width in capital heights (the heading font; the builder measures the real font and reports a shortfall)
export const PYLON_ARROW_W = 1.5; // an arrow's room beside the words, in capital heights
export const PYLON_MARGIN = 0.8; // free space at each side, in capital heights
export const PYLON_TIP = 0.8; // a finger board's pointed end, in capital heights

const bad = (it: PylonItem, what: string) => new Error(`graphic "${it.name}" (pylon): ${what}`);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const ramp = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const easeInOutCubic = (x: number) => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const easeOutBack = (x: number, s = 1.70158) => {
  const t = clamp01(x);
  return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2);
};

/** Stops with the item's name when it cannot be drawn. */
export function pylonCheck(it: PylonItem): void {
  if (!Array.isArray(it.lines) || !it.lines.length) throw bad(it, "needs at least one line of words");
  if (it.lines.length > PYLON_MAX_LINES) throw bad(it, `at most ${PYLON_MAX_LINES} lines, not ${it.lines.length}`);
  it.lines.forEach((line, i) => {
    if (typeof line !== "string" || !line.trim()) throw bad(it, `line ${i + 1} is empty`);
  });
  if (it.arrows !== undefined) {
    if (!Array.isArray(it.arrows)) throw bad(it, "arrows must be a list aligned with lines");
    if (it.arrows.length > it.lines.length) throw bad(it, `arrows has ${it.arrows.length} entries for ${it.lines.length} lines`);
    it.arrows.forEach((arrow, i) => {
      if (!(PYLON_ARROWS as readonly unknown[]).includes(arrow)) {
        throw bad(it, `arrows[${i}] must be one of ${PYLON_ARROWS.join(", ")}, not ${JSON.stringify(arrow)}`);
      }
    });
  }
  const h = it.h ?? PYLON_H_DEFAULT;
  if (!(Number.isFinite(h) && h >= 1 && h <= 6)) throw bad(it, `h must be between 1 and 6 m, not ${h}`);
  const cap = it.cap ?? PYLON_CAP_DEFAULT;
  if (!(Number.isFinite(cap) && cap >= 0.05 && cap <= 0.6)) throw bad(it, `cap must be between 0.05 and 0.6 m, not ${cap}`);
  if (!Number.isFinite(it.ground)) throw bad(it, "ground must be a measured height");
  const { u, v } = it.at ?? { u: NaN, v: NaN };
  if (!(Number.isFinite(u) && Number.isFinite(v))) throw bad(it, "at must be the pylon's spot in the room");
  const to = it.faceToward ?? { u: NaN, v: NaN };
  if (!(Number.isFinite(to.u) && Number.isFinite(to.v))) throw bad(it, "faceToward must be a point of the room");
  if (Math.hypot(to.u - u, to.v - v) < 1e-6) throw bad(it, "faceToward is the pylon's own spot: it needs a point to face");
}

export type PylonRow = { text: string; arrow: PylonArrow; y: number; textW: number; arrowW: number; boardW: number };
export type PylonLayout = {
  h: number;
  cap: number;
  pitch: number; // between the rows' middles
  w: number; // the panel, widest row with its margins (and not under the design's least)
  zone: { bottom: number; top: number }; // heights above the ground the lettering stands in
  rows: PylonRow[];
};

/** The words laid out on the design: capital height as given (or the default), rows from the top of the lettering zone down. */
export function pylonLayout(it: PylonItem): PylonLayout {
  const design = (it.design ?? PYLON_DESIGN_IDS[0]) as PylonDesign;
  const h = it.h ?? PYLON_H_DEFAULT;
  const cap = it.cap ?? PYLON_CAP_DEFAULT;
  const z = ZONE[design] ?? ZONE[PYLON_DESIGN_IDS[0]];
  const zone = { bottom: z.bottom, top: h - z.top };
  const pitch = cap * (design === "parkTimber" ? 2.2 : 2.0);
  const tip = design === "parkTimber" ? PYLON_TIP * cap : 0; // a finger board's pointed end
  const rows = it.lines.map((text, i): PylonRow => {
    const arrow = it.arrows?.[i] ?? "none";
    const textW = [...text.trim()].length * cap * CHAR_W;
    const arrowW = arrow === "none" ? 0 : PYLON_ARROW_W * cap;
    const point = arrow === "left" || arrow === "right" ? tip : 0;
    return { text: text.trim(), arrow, y: zone.top - (i + 0.5) * pitch, textW, arrowW, boardW: textW + arrowW + point + 2 * PYLON_MARGIN * cap };
  });
  const w = Math.max(MIN_W[design] ?? 0.55, ...rows.map(r => r.boardW));
  return { h, cap, pitch, w, zone, rows };
}

/** Largest capital height (m) at which the words fit both the panel width and the lettering zone. */
export function pylonMaxFitCap(it: PylonItem): number {
  const unit = pylonLayout({ ...it, cap: 1 });
  const maxRow = Math.max(...unit.rows.map(r => r.boardW));
  const maxW = maxRow > 0 ? PYLON_MAX_W / maxRow : Infinity;
  const have = unit.zone.top - unit.zone.bottom;
  const maxH = unit.rows.length > 0 && unit.pitch > 0 ? have / (unit.rows.length * unit.pitch) : Infinity;
  return Math.min(maxW, maxH);
}

/** What does not fit, in words; the pylon is never resized to make it fit. */
export function pylonProblems(it: PylonItem): string[] {
  const { w, rows, pitch, zone } = pylonLayout(it);
  const problems: string[] = [];
  if (w > PYLON_MAX_W + 1e-9) {
    problems.push(`the words need a panel ${w.toFixed(2)} m wide, wider than the ${PYLON_MAX_W} m a pylon panel can be: `
      + "use shorter words, fewer arrows or a smaller cap");
  }
  const need = rows.length * pitch, have = zone.top - zone.bottom;
  if (need > have + 1e-9) {
    problems.push(`${rows.length} lines need ${need.toFixed(2)} m of panel, this one has ${have.toFixed(2)} m: use fewer lines, a smaller cap or a taller h`);
  }
  return problems;
}

/**
 * The pylon's moments, s seconds after t0, for `panels` panels that turn into place: how high it has risen out of the ground
 * (m), each panel's turn left to make (radians, from edge on), and the arrows' pulse (1 at its brightest) with where in
 * its cycle it is.
 */
export function pylonState(s: number, it: Pick<PylonItem, "h">, panels = 1) {
  const h = it.h ?? PYLON_H_DEFAULT;
  const turn = Array.from({ length: panels }, (_, i) => {
    const a = TURN_FROM + TURN_STAGGER * (i / panels);
    return s >= PYLON_SETTLE ? 0 : (Math.PI / 2) * (1 - easeOutBack(ramp(s, a, a + TURN_FOR), 1.4));
  });
  const cycles = s < PYLON_SETTLE ? 0 : (s - PYLON_SETTLE) / PYLON_PULSE;
  return { rise: h * easeInOutCubic(ramp(s, 0, PYLON_RISE)), turn,
    pulse: s < PYLON_SETTLE ? 1 : Math.max(0, 0.5 + 0.5 * Math.cos(2 * Math.PI * cycles)), phase: cycles - Math.floor(cycles) };
}

/**
 * How far a neglected pylon leans off true: `tilt` radians (1 to 2 degrees, seeded) toward the horizontal `direction`,
 * which is `roll` about the front-to-back axis and `pitch` about the side-to-side one.
 */
export function pylonLean(seed: number) {
  const random = rng(seed + 7);
  const tilt = (0.5 + 0.5 * random()) * 2 * Math.PI / 180;
  const direction = random() * 2 * Math.PI;
  return { tilt, direction, roll: tilt * Math.cos(direction), pitch: tilt * Math.sin(direction) };
}

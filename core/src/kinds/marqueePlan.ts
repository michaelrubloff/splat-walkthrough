/**
 * Marquee bulb letters on a wall, as plain numbers (no three.js, no DOM), so scripts/export-gfx.mts, the recipe and the
 * tests can read them under Node: the letters (a stroke font thickened into channel, wooden or steel letters), where
 * the bulbs go, how many there are (at most 2,000), how the letters and bulbs come on and how the bulbs chase, and how
 * far each design's front stands off the wall. src/kinds/marquee.ts draws them.
 *
 * The piece's frame: x to the viewer's right, y up, the origin on the wall plane (at the piece's back center) and +z out
 * of the wall. Meters.
 */
import type { MarqueeItem } from "../gfxPlan.ts";
import { FONT_CAP, glyphStrokes, type Pt } from "./strokeFont.ts";
import { SIGN_MIN_CAP_PX } from "./signSize.ts";

export const MARQUEE_DESIGN_IDS = ["theater", "carnival", "cagedIndustrial"] as const;
export type MarqueeDesign = typeof MARQUEE_DESIGN_IDS[number];
export const MARQUEE_CAP_DEFAULT = 0.6; // m
export const MARQUEE_CAP_MIN = 0.15;
export const MARQUEE_CAP_MAX = 2;
export const MARQUEE_CHASE_DEFAULT = 6; // bulbs a second
export const MARQUEE_MAX_BULBS = 2000;
export const MARQUEE_EACH = 0.25; // seconds a letter takes to come on
export const MARQUEE_SETTLE = 0.3; // seconds after the last letter that the chase takes to take over from all lit
export const MARQUEE_PERIOD = 3; // the chase lights every third bulb
export const MARQUEE_STANDOFF = 0.01; // the recipe puts the back this far off the wall's visible front
export const MARQUEE_DIM = 0.3; // how lit a bulb between the chase's lit ones stays (a filament cools slowly)

/**
 * The heights above the wall plane (m) of each design's parts. `face` is the lettering's front face (bulbs stand
 * proud of it), `hardware` where what holds it to the wall ends: a cabinet, blocks under a board, pipe standoffs.
 */
export const THEATER = { box: 0.2, rim: 0.225, letter: 0.09, band: 0.004 } as const;
export const CARNIVAL = { standoff: 0.085, board: 0.03, letter: 0.05, frame: 0.014 } as const;
export const INDUSTRIAL = { standoff: 0.1, letter: 0.06, pipe: 0.02 } as const;
export function marqueeFront(design: MarqueeDesign): { face: number; hardware: number } {
  if (design === "theater") return { face: THEATER.box + THEATER.letter, hardware: THEATER.box };
  if (design === "carnival") {
    const board = CARNIVAL.standoff + CARNIVAL.board;
    return { face: board + CARNIVAL.letter, hardware: board };
  }
  return { face: INDUSTRIAL.standoff + INDUSTRIAL.letter, hardware: INDUSTRIAL.standoff };
}
export const marqueeDesignOf = (it: MarqueeItem): MarqueeDesign => {
  const design = it.design ?? MARQUEE_DESIGN_IDS[0];
  if (!(MARQUEE_DESIGN_IDS as readonly string[]).includes(design)) {
    throw new Error(`graphic "${it.name}": no design "${design}" for marquee; try: ${MARQUEE_DESIGN_IDS.join(", ")}`);
  }
  return design as MarqueeDesign;
};

// ------------------------------------------------------------------------------------------------ the checks
const bad = (it: MarqueeItem, what: string) => new Error(`graphic "${it.name}" (marquee): ${what}`);

/** Stops with the item's name when its settings cannot be drawn (the bulb count is checked with the layout). */
export function marqueeSettingsCheck(it: MarqueeItem): void {
  if (typeof it.text !== "string" || it.text.trim().length === 0) throw bad(it, "needs text");
  const cap = it.cap ?? MARQUEE_CAP_DEFAULT;
  if (!(Number.isFinite(cap) && cap >= MARQUEE_CAP_MIN && cap <= MARQUEE_CAP_MAX)) {
    throw bad(it, `cap must be between ${MARQUEE_CAP_MIN} and ${MARQUEE_CAP_MAX} m, not ${cap}`);
  }
  if (it.chase !== undefined && !(Number.isFinite(it.chase) && it.chase > 0)) {
    throw bad(it, `chase must be a positive number of bulbs a second, not ${it.chase}`);
  }
  if (it.bulbColor !== undefined && !/^#[0-9a-f]{6}$/i.test(it.bulbColor)) throw bad(it, `bulbColor ${JSON.stringify(it.bulbColor)} is not #rrggbb`);
  const { u, v } = it.normal ?? { u: NaN, v: NaN };
  if (!(Number.isFinite(u) && Number.isFinite(v) && Math.hypot(u, v) > 1e-6)) throw bad(it, "normal must be a direction out of the wall");
  const { u: au, v: av, y } = it.at ?? { u: NaN, v: NaN, y: NaN };
  if (![au, av, y].every(Number.isFinite)) throw bad(it, "at must be a point on the wall");
  for (const ch of it.text) {
    try { glyphStrokes(ch); } catch (error) { throw bad(it, (error as Error).message); }
  }
}

/** Stops with the item's name when it cannot be drawn, and when its bulbs are more than MARQUEE_MAX_BULBS. */
export function marqueeCheck(it: MarqueeItem): void {
  marqueeSettingsCheck(it);
  marqueeLayout(it);
}

/** `#rrggbb` as 0..1 channels. */
export const marqueeRgb = (color: string): [number, number, number] =>
  [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255) as [number, number, number];

// ------------------------------------------------------------------------------------------------ the layout
export type MarqueeLetter = {
  index: number; // the character's place in the text
  lit: number; // its place among the letters that come on (spaces take no time)
  ch: string;
  x0: number; x1: number; // its ink, with the stroke's width, in the piece's frame
  strokes: Pt[][]; // centerlines in meters, in the piece's frame
};
export type MarqueeBulb = {
  x: number; y: number;
  letter: number; // the lit index of the letter it comes on with
  order: number; // its place along the chase
  hue: number; // its place in a palette that cycles
};
export type MarqueeLayout = {
  design: MarqueeDesign;
  cap: number;
  scale: number; // bulbs grow with the capitals: 1 at the 0.6 m default, between 0.6 and 1.6
  sw: number; // the letters' stroke width
  rb: number; // a bulb's radius (its glass), the unit of the bulb parts
  pitch: number; // along the letters' strokes, or around the box
  letters: MarqueeLetter[];
  nLetters: number;
  textW: number; textH: number; // the ink, with the stroke's width
  w: number; h: number; // the whole piece: box, board or rails
  bulbs: MarqueeBulb[];
  margin: number; // theater: the gap and band between the letters and the box's edge; carnival: the board's; industrial: the rails'
  band: number; // theater: the width of the band the bulbs sit on
  railY: number; // industrial: the rails' height above and below the lettering's middle
};

const STROKE_WIDTH = { theater: 0.15, carnival: 0.2, cagedIndustrial: 0.17 } as const;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const cache = new WeakMap<MarqueeItem, MarqueeLayout>();

/** Points spaced `pitch` apart along a polyline, the first and last half a space in from its ends. */
function along(points: Pt[], pitch: number): Pt[] {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  const total = lengths.reduce((s, v) => s + v, 0);
  const count = Math.max(1, Math.round(total / pitch));
  const out: Pt[] = [];
  for (let k = 0; k < count; k++) {
    let d = ((k + 0.5) / count) * total;
    for (let i = 0; i < lengths.length; i++) {
      if (d <= lengths[i] || i === lengths.length - 1) {
        const t = lengths[i] > 0 ? Math.min(1, d / lengths[i]) : 0;
        out.push([points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t]);
        break;
      }
      d -= lengths[i];
    }
  }
  return out;
}

/** The letters, centered on the piece, in meters: a stroke font read as centerlines, spaced for thick strokes. */
function lettering(it: MarqueeItem, cap: number, sw: number) {
  const unit = cap / FONT_CAP, track = 0.14 * cap;
  const letters: MarqueeLetter[] = [];
  let x = 0;
  [...it.text].forEach((ch, index) => {
    const g = glyphStrokes(ch);
    if (g.strokes.length > 0) {
      const strokes = g.strokes.map(s => s.map(([px, py]): Pt => [x + px * unit, (py - FONT_CAP / 2) * unit]));
      const xs = strokes.flat().map(p => p[0]);
      letters.push({ index, lit: letters.length, ch, x0: Math.min(...xs) - sw / 2, x1: Math.max(...xs) + sw / 2, strokes });
    }
    x += g.advance * unit + track;
  });
  const all = letters.flatMap(l => l.strokes.flat());
  const x0 = Math.min(...letters.map(l => l.x0)), x1 = Math.max(...letters.map(l => l.x1));
  const y0 = Math.min(...all.map(p => p[1])) - sw / 2, y1 = Math.max(...all.map(p => p[1])) + sw / 2;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (const l of letters) {
    l.x0 -= cx; l.x1 -= cx;
    l.strokes = l.strokes.map(s => s.map(([px, py]): Pt => [px - cx, py - cy]));
  }
  return { letters, textW: x1 - x0, textH: y1 - y0 };
}

/**
 * The letters and bulbs of an item. A marquee with more than 2,000 bulbs fails; `unchecked` skips that, for a test that
 * counts what it would have been.
 */
export function marqueeLayout(it: MarqueeItem, o: { unchecked?: boolean } = {}): MarqueeLayout {
  const known = cache.get(it);
  if (known) return known;
  marqueeSettingsCheck(it);
  const design = marqueeDesignOf(it);
  const cap = it.cap ?? MARQUEE_CAP_DEFAULT;
  const scale = clamp(cap / MARQUEE_CAP_DEFAULT, 0.6, 1.6);
  const sw = STROKE_WIDTH[design] * cap;
  const { letters, textW, textH } = lettering(it, cap, sw);
  const nLetters = letters.length;
  const bulbs: MarqueeBulb[] = [];
  let rb: number, pitch: number, w: number, h: number, margin = 0, band = 0, railY = 0;
  if (design === "theater") {
    rb = 0.021 * scale;
    pitch = 5.2 * rb;
    band = 7.5 * rb;
    margin = 0.05 + 0.1 * cap + band;
    w = textW + 2 * margin;
    h = textH + 2 * margin;
    // one ring of bulbs round the box, a multiple of three of them so the chase closes up, clockwise from the top left
    const hx = w / 2 - band / 2, hy = h / 2 - band / 2, perimeter = 4 * (hx + hy);
    const n = Math.max(12, 3 * Math.round(perimeter / pitch / 3));
    for (let i = 0; i < n; i++) {
      let d = (i / n) * perimeter, x: number, y: number;
      if (d < 2 * hx) { x = -hx + d; y = hy; } else if ((d -= 2 * hx) < 2 * hy) { x = hx; y = hy - d; }
      else if ((d -= 2 * hy) < 2 * hx) { x = hx - d; y = -hy; } else { d -= 2 * hx; x = -hx; y = -hy + d; }
      bulbs.push({ x, y, letter: Math.min(nLetters - 1, Math.floor(((x + w / 2) / w) * nLetters)), order: i, hue: 0 });
    }
  } else {
    if (design === "carnival") {
      rb = Math.min(0.019 * scale, 0.4 * sw);
      pitch = 4.6 * rb;
      margin = 0.1 + 0.15 * cap;
      w = textW + 2 * margin;
      h = textH + 2 * margin;
    } else {
      rb = Math.min(0.021 * scale, 0.35 * sw);
      pitch = 6.5 * rb;
      margin = 0.1 + 0.05 * cap;
      railY = textH / 2 + 0.09 + 0.06 * cap;
      w = textW + 2 * margin;
      h = 2 * railY + 2 * INDUSTRIAL.pipe + 0.02;
    }
    // bulbs along every stroke's centerline, one letter at a time, not nearer than half a pitch to each other
    for (const letter of letters) {
      const mine: Pt[] = [];
      for (const stroke of letter.strokes) for (const p of along(stroke, pitch)) {
        if (mine.every(q => Math.hypot(q[0] - p[0], q[1] - p[1]) >= 0.55 * pitch)) mine.push(p);
      }
      for (const [x, y] of mine) bulbs.push({ x, y, letter: letter.lit, order: 0, hue: 0 });
    }
    // the chase sweeps left to right (up a vertical stroke); colors cycle in the same order
    const ranked = bulbs.map((b, i) => i).sort((a, b) => bulbs[a].x - bulbs[b].x || bulbs[b].y - bulbs[a].y || a - b);
    ranked.forEach((i, rank) => { bulbs[i].order = rank; bulbs[i].hue = rank; });
  }
  const layout: MarqueeLayout = { design, cap, scale, sw, rb, pitch, letters, nLetters, textW, textH, w, h, bulbs, margin, band, railY };
  if (!o.unchecked) {
    if (bulbs.length > MARQUEE_MAX_BULBS) throw new Error(`marquee "${it.name}": ${bulbs.length} bulbs, the limit is ${MARQUEE_MAX_BULBS}`);
    cache.set(it, layout);
  }
  return layout;
}

/** The whole piece's width and height: the box, the board, or the rails and the lettering between them. */
export function marqueeSpan(it: MarqueeItem) {
  const { w, h } = marqueeLayout(it);
  return { w, h };
}

// --------------------------------------------------------------------------------------------------- moves
const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** How on each letter is, `s` seconds after t0: one after another, MARQUEE_EACH seconds a letter, from the first. */
export const letterLevel = (lit: number, s: number) => easeOutCubic((s - lit * MARQUEE_EACH) / MARQUEE_EACH);

/** The lit fraction: the letters' mean level. 0 up to t0, 1 once the last letter is on. */
export function marqueeLit(it: MarqueeItem, s: number): number {
  const { nLetters } = marqueeLayout(it);
  if (nLetters === 0 || !(s > 0)) return 0;
  let sum = 0;
  for (let j = 0; j < nLetters; j++) sum += letterLevel(j, s);
  return sum / nLetters;
}

/** Bulbs a second the chase moves: given, or 6. */
export const marqueeChaseRate = (it: MarqueeItem) => it.chase ?? MARQUEE_CHASE_DEFAULT;

/**
 * One bulb of the chase, 0.3..1: a front reaches bulb k at k / chase seconds (mod 3 bulbs), lights it at once, and it
 * cools back to 0.3 after the next bulb. Periodic: one bulb on in 1 / chase seconds, the same bulb in 3 / chase.
 */
export function marqueeChase(s: number, chase: number, k: number): number {
  const d = (((s * chase - k) % MARQUEE_PERIOD) + MARQUEE_PERIOD) % MARQUEE_PERIOD; // bulbs since the front passed
  return MARQUEE_DIM + (1 - MARQUEE_DIM) * smooth(0, 0.2, d) * (1 - smooth(1, 1.8, d));
}

/** How lit each bulb is at `s` seconds since t0: with its letter, then (once all are on) the chase; never a dead one. */
export function bulbLevels(it: MarqueeItem, s: number, alive: boolean[]): number[] {
  const { bulbs, nLetters } = marqueeLayout(it);
  const chase = marqueeChaseRate(it);
  const into = smooth(0, MARQUEE_SETTLE, s - nLetters * MARQUEE_EACH); // from all lit to the chase
  return bulbs.map((b, i) => !alive[i] ? 0 : letterLevel(b.letter, s) * (1 - into * (1 - marqueeChase(s, chase, b.order))));
}

/** Seconds after t0 that the piece has finished drawing itself: every letter on and the chase in charge. */
export const marqueeSettled = (it: MarqueeItem) => marqueeLayout(it).nLetters * MARQUEE_EACH + MARQUEE_SETTLE;

// --------------------------------------------------------------------------------------------------- reading
/** Pixels tall capitals of `cap` meters come to on a 1920x1080 frame at `distance` meters with horizontal field of view `hFov`. */
export const marqueeCapPx = (cap: number, distance: number, hFov: number) =>
  distance > 0 ? (cap * (960 / Math.tan((hFov / 2) * (Math.PI / 180)))) / distance : Infinity;

/** What to tell the user when the capitals are too small to read from where the note was pinned; the piece stays as it is. */
export function marqueeCapWarning(it: MarqueeItem, distance: number, hFov: number): string | undefined {
  const cap = it.cap ?? MARQUEE_CAP_DEFAULT;
  const px = marqueeCapPx(cap, distance, hFov);
  if (!(px < SIGN_MIN_CAP_PX)) return undefined;
  const need = Math.ceil((cap * SIGN_MIN_CAP_PX) / px * 20) / 20;
  return `capitals ${cap.toFixed(2)} m tall come to about ${Math.round(px)} px on a 1920x1080 frame from ${distance.toFixed(1)} m `
    + `(${SIGN_MIN_CAP_PX} px is the least): make them taller with --set ${it.name}.cap=${need.toFixed(2)} or pin the note nearer`;
}

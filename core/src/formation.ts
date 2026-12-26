/**
 * Formations: a word, a shape or a logo as points in a box, and when each point is on its way. Plain numbers, the same
 * in Node and in the browser: no three.js and no DOM. src/formationRaster.ts draws a figure's mask in the browser,
 * src/formationDraw.ts moves splats to its points, src/fxState.ts gives the formation its place on the film's clock.
 */
import type { Figure, FigureShape, GatherItem } from "./gfxPlan.ts";
import { portalHash } from "./portalMath.ts";

/** Whether a graphic is made of splats: an effect draws it (src/fxState.ts formationItems), not src/gfx.ts. */
export const isFormation = (it: { kind: string }): it is GatherItem => it.kind === "gather";

export const FIGURE_SHAPES: readonly FigureShape[] = ["arrow", "heart", "star", "ring"];

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const k = clamp01(x); return k * k * (3 - 2 * k); };

/** Stop on a figure the film cannot draw, naming the piece. A project file is data: nothing in it is trusted. */
export function checkFigure(name: string, figure: Figure): void {
  const fail = (why: string): never => { throw new Error(`graphic "${name}": ${why}`); };
  const f = (typeof figure === "object" && figure !== null ? figure : {}) as Record<string, unknown>;
  const given = ["lines", "shape", "logo"].filter(k => f[k] !== undefined);
  if (given.length !== 1) fail("its figure must be one of { lines: [...] }, { shape: ... } or { logo: ... }");
  if (given[0] === "lines" && !(Array.isArray(f.lines) && f.lines.length && f.lines.every(l => typeof l === "string" && l.trim()))) {
    fail("its figure's lines must be words, a string for each line");
  }
  if (given[0] === "shape" && !(FIGURE_SHAPES as readonly unknown[]).includes(f.shape)) {
    fail(`no figure shape ${JSON.stringify(f.shape)}; try: ${FIGURE_SHAPES.join(", ")}`);
  }
  if (given[0] === "logo" && !(typeof f.logo === "string" && /^[\w-]+\.(png|webp|svg)$/i.test(f.logo))) {
    fail(`its logo must be the name of a .png, .webp or .svg file in public/logos/, not ${JSON.stringify(f.logo)}`);
  }
}

/** One text for one figure, to keep what is made from it. */
export const figureKey = (f: Figure): string => JSON.stringify("lines" in f ? f.lines : "shape" in f ? { shape: f.shape } : { logo: f.logo });

export const LINE_GAP = 0.38; // of a capital, between lines
const CHAR_W = 0.9; // of a capital, for a letter
/** The box to plan for a figure, meters: `cap` is a word's capitals, or a shape's (or a logo's) height. */
export function figureBox(f: Figure, cap: number): { w: number; h: number } {
  if ("lines" in f) {
    return { w: Math.max(...f.lines.map(l => [...l].length)) * CHAR_W * cap, h: cap * (f.lines.length + LINE_GAP * (f.lines.length - 1)) };
  }
  return { w: "shape" in f && f.shape === "arrow" ? 1.4 * cap : cap, h: cap };
}

const MASK_PX = 1024;
/** A mask's size in pixels for a box of w x h meters: 1024 along its longer side. */
export function maskSize(w: number, h: number): [number, number] {
  const k = MASK_PX / Math.max(w, h);
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** Whether a point of the unit box (x right, y down, 0..1) is in a shape. The arrow points to the reader's right. */
function inShape(shape: FigureShape, x: number, y: number): boolean {
  if (shape === "arrow") return x < 0.55 ? Math.abs(y - 0.5) <= 0.18 : Math.abs(y - 0.5) <= 0.5 * (1 - x) / 0.45;
  if (shape === "ring") {
    const r = Math.hypot(x - 0.5, y - 0.5);
    return r <= 0.5 && r >= 0.36;
  }
  if (shape === "heart") { // (u^2 + v^2 - 1)^3 = u^2 v^3, which spans 1.139 each way and -1 to 1.236
    const u = (2 * x - 1) * 1.139, v = 1.236 - 2.236 * y, a = u * u + v * v - 1;
    return a * a * a <= u * u * v * v * v;
  }
  // a five-pointed star about its center, stretched to the box (its tips span 1.902 across, 1.809 down)
  const u = (x - 0.5) * 1.9021, v = 1 - y * 1.809;
  const turn = 2 * Math.PI / 5, angle = Math.atan2(u, v);
  const off = Math.abs(angle - turn * Math.round(angle / turn)); // from the nearest tip's direction, 0..36 degrees
  const r = Math.hypot(u, v), inner = 0.38197; // the notch's radius on a star with straight edges
  const px = r * Math.cos(off), py = r * Math.sin(off);
  const nx = inner * Math.cos(turn / 2), ny = inner * Math.sin(turn / 2);
  return (px - 1) * ny - py * (nx - 1) <= 0;
}

export function shapeMask(shape: FigureShape, w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (inShape(shape, (x + 0.5) / w, (y + 0.5) / h)) mask[y * w + x] = 1;
  }
  return mask;
}

/** A line's ink at a font size, as canvas measureText gives it: how far it reaches each way from its start on the baseline. */
export type Ink = { left: number; right: number; ascent: number; descent: number };
/**
 * Lines centered in a box of w x h by the ink the font really draws, as large as fits: `scale` is on the measured size, `at`
 * each line's start on its baseline. The box is the plan's, so no font can overflow it. `cap`: a capital, as measured.
 */
export function layoutLines(lines: string[], measure: (line: string) => Ink, cap: number, w: number, h: number) {
  const ink = lines.map(measure);
  const pitch = cap * (1 + LINE_GAP) + Math.max(0, ...ink.slice(0, -1).map(i => i.descent));
  const top = Math.max(...ink.map((i, k) => i.ascent - k * pitch)), bottom = Math.max(...ink.map((i, k) => i.descent + k * pitch));
  const wide = Math.max(...ink.map(i => i.left + i.right));
  if (!(wide > 0 && top + bottom > 0)) throw new Error("the font drew nothing for these words");
  const scale = Math.min(w / wide, h / (top + bottom));
  const first = (h - (top + bottom) * scale) / 2 + top * scale;
  return { scale, at: ink.map((i, k): [number, number] => [w / 2 + (i.left - i.right) / 2 * scale, first + k * pitch * scale]) };
}

/** Where a pixel is along a Hilbert curve over a square of `size` (a power of two): near on the curve, near in the plane. */
function hilbert(size: number, x: number, y: number): number {
  let d = 0;
  for (let s = size / 2; s >= 1; s /= 2) {
    const rx = (x & s) > 0 ? 1 : 0, ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { x = size - 1 - x; y = size - 1 - y; }
      [x, y] = [y, x];
    }
  }
  return d;
}

const random = (i: number, seed: number, salt: number) => portalHash((Math.imul(seed, 0x9e3779b1) + i) | 0, salt);

/**
 * n points on a mask (w x h, row 0 at the top, nonzero = in), as x, y pairs over the box: -0.5..0.5, y up. The mask's
 * pixels are taken in order along a Hilbert curve and cut into n equal lengths, one point somewhere in each, so the
 * points are evenly spread and never in rows. The order is the curve's and never changes.
 */
export function pointsFromMask(mask: Uint8Array, w: number, h: number, n: number, seed: number): Float32Array {
  if (mask.length !== w * h) throw new Error(`the mask is not ${w} x ${h}`);
  let size = 1;
  while (size < Math.max(w, h)) size *= 2;
  let inked = 0;
  for (const v of mask) if (v) inked++;
  if (!inked) throw new Error("nothing was drawn for its figure");
  const order = new Float64Array(inked); // the place on the curve, then the pixel: sorts as one number
  for (let i = 0, k = 0; i < mask.length; i++) if (mask[i]) order[k++] = hilbert(size, i % w, Math.floor(i / w)) * mask.length + i;
  order.sort();
  const points = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    const pixel = order[Math.min(inked - 1, Math.floor((i + random(i, seed, 1)) / n * inked))] % mask.length;
    const inside = (salt: number) => 0.02 + 0.96 * random(i, seed, salt); // clear of the pixel's edge
    points[2 * i] = (pixel % w + inside(2)) / w - 0.5;
    points[2 * i + 1] = 0.5 - (Math.floor(pixel / w) + inside(3)) / h;
  }
  return points;
}

/** The seconds each gather design takes to form (the slowest point's arrival) and what a point's turn follows. */
const DESIGNS: Record<string, { settle: number; turn: (x: number, y: number, r: number) => number }> = {
  calmLift: { settle: 2.5, turn: (_x, y, r) => 0.88 * (y + 0.5) + 0.12 * r },
  swarm: { settle: 3, turn: (_x, _y, r) => r },
  pourSand: { settle: 3, turn: (_x, y, r) => 0.8 * (y + 0.5) + 0.2 * r },
  crystallize: { settle: 2, turn: (x, _y, r) => 0.95 * (x + 0.5) + 0.05 * r },
};
export const GATHER_DESIGN_IDS = Object.keys(DESIGNS);
function designOf(design: string) {
  if (!Object.hasOwn(DESIGNS, design)) throw new Error(`no design "${design}" for gather; try: ${GATHER_DESIGN_IDS.join(", ")}`);
  return DESIGNS[design];
}

export const FORMATION_BACK = 2.5; // seconds to go home
/** How far a formation is on its way out, whether it is whole, and how far it is on its way back: each 0..1. */
export type FormState = { out: number; hold: number; back: number };
/** The state `s` seconds after t0. It starts home at `untilS` (seconds after t0); without one it stays. */
export function formState(design: string, s: number, untilS = Infinity): FormState {
  const { settle } = designOf(design);
  return { out: clamp01(s / settle), hold: s >= settle && s <= untilS ? 1 : 0, back: clamp01((s - untilS) / FORMATION_BACK) };
}

export const FLIGHT = 0.45; // the share of the whole movement that one point is in flight
/** How far a point is from home (0) to its place (1). `turn`: when it goes, 0 first to 1 last. The last out is the first back. */
export function progress({ out, back }: FormState, turn: number): number {
  const leg = (k: number, turn: number) => smooth((k - turn * (1 - FLIGHT)) / FLIGHT);
  return leg(out, turn) * (1 - leg(back, 1 - turn));
}

/** What the shader reads for each point: x, y, its turn, and a spare. */
export function pointTable(design: string, points: Float32Array, seed: number): Float32Array {
  const { turn } = designOf(design), n = points.length / 2;
  const table = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) {
    const x = points[2 * i], y = points[2 * i + 1];
    table.set([x, y, clamp01(turn(x, y, random(i, seed, 4)))], 4 * i);
  }
  return table;
}

/**
 * The splats a formation is made of: of those within `radius` of its source and dense enough to see, the n lowest by a
 * hash of their index, so they come from all over the source. `order`: the indexes to consider, else all of 0..count.
 * Fewer than n stops the film, so a word is never half made.
 */
export function pickSplats(count: number, inSource: (index: number) => boolean, n: number, seed: number, order?: Uint32Array): Uint32Array {
  const found: number[] = [];
  for (let k = 0; k < count; k++) {
    const i = order ? order[k] : k;
    if (inSource(i)) found.push(i);
  }
  if (found.length < n) throw new Error(`its source holds ${found.length} splats and it needs ${n}: use a larger source radius or a denser spot`);
  // the hash's top 26 bits, then the index: sorts as one number, and indexes up to 67 million fit
  const keys = Float64Array.from(found, i => Math.floor(random(i, seed, 5) * 2 ** 26) * 2 ** 26 + i).sort();
  return Uint32Array.from(keys.subarray(0, n), k => k % 2 ** 26).sort();
}

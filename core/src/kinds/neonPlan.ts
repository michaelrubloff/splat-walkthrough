/**
 * Neon tubes on a wall, as plain numbers (no three.js, no DOM), so scripts/export-gfx.mts, the recipe and the tests can
 * read them under Node: the tube paths of a word or a shape, the checks on an item, how the tubes strike on and chase,
 * and how far each design's front stands off the wall. src/kinds/neon.ts draws them.
 *
 * The piece's frame: x to the viewer's right, y up, the origin on the wall plane (at the piece's back center) and +z out
 * of the wall. Meters.
 */
import type { NeonItem } from "../gfxPlan.ts";
import { rng } from "../gfxLook.ts";
import { FONT_CAP, textStrokes, type Pt } from "./strokeFont.ts";

export const NEON_DESIGN_IDS = ["glassTube", "ledFlex", "bareTube"] as const;
export type NeonDesign = typeof NEON_DESIGN_IDS[number];
export const NEON_SHAPES = ["arrowLeft", "arrowRight", "arrowUp", "heart", "star"] as const;
export const NEON_TUBE_D = 0.013; // a 13 mm glass tube; the flex's width is 16 mm
export const NEON_BEND = 0.022; // the tightest bend a tube makes (centerline radius)
export const NEON_STRIKE = 0.6; // seconds the tubes take to strike on
export const NEON_SETTLE = 0.3; // seconds after that a chase takes to take over from all lit
export const NEON_CAP_DEFAULT = 0.35;
export const NEON_CHASE_DEFAULT = 1.2; // seconds a cycle, for arrows
export const NEON_STANDOFF = 0.01; // the recipe puts the back this far off the wall's visible front
export const NEON_PAD = 0.06; // the backing, or the acrylic, reaches this far beyond the tubes

/** The heights of each design's parts above the wall plane (m): `face` the front-most tube, `hardware` where its mounts end. */
export const GLASS = { box: 0.05, post: 0.03, lip: 0.058 } as const;
export const FLEX = { standoff: 0.07, acrylic: 0.006, height: 0.01, width: 0.016, bolt: 0.008 } as const;
export const BARE = { post: 0.08, raceway: 0.08 } as const;
export const neonCenterZ = (design: NeonDesign) => design === "glassTube" ? GLASS.box + GLASS.post + NEON_TUBE_D / 2
  : design === "ledFlex" ? FLEX.standoff + FLEX.acrylic : BARE.post + NEON_TUBE_D / 2;
export function neonFront(design: NeonDesign): { face: number; hardware: number } {
  if (design === "glassTube") return { face: neonCenterZ(design) + NEON_TUBE_D / 2, hardware: GLASS.box + GLASS.post };
  if (design === "ledFlex") return { face: FLEX.standoff + FLEX.acrylic + FLEX.height, hardware: FLEX.standoff + FLEX.acrylic + FLEX.bolt };
  return { face: neonCenterZ(design) + NEON_TUBE_D / 2, hardware: BARE.post };
}

// ------------------------------------------------------------------------------------------------ the checks
const bad = (it: NeonItem, what: string) => new Error(`graphic "${it.name}" (neon): ${what}`);
const isShape = (v: unknown): v is NonNullable<NeonItem["shape"]> => (NEON_SHAPES as readonly unknown[]).includes(v);

/** Stops with the item's name when it cannot be drawn. */
export function neonCheck(it: NeonItem): void {
  const hasText = typeof it.text === "string" && it.text.length > 0;
  if (!hasText && it.shape === undefined) throw bad(it, `needs text or a shape (${NEON_SHAPES.join(", ")})`);
  if (hasText && it.shape !== undefined) throw bad(it, "give text or a shape, not both");
  if (it.shape !== undefined && !isShape(it.shape)) throw bad(it, `shape must be one of ${NEON_SHAPES.join(", ")}, not ${JSON.stringify(it.shape)}`);
  const cap = it.cap ?? NEON_CAP_DEFAULT;
  if (!(Number.isFinite(cap) && cap >= 0.12 && cap <= 2)) throw bad(it, `cap must be between 0.12 and 2 m, not ${cap}`);
  if (it.chase !== undefined && !(Number.isFinite(it.chase) && it.chase > 0)) {
    throw bad(it, `chase must be a positive number of seconds, not ${it.chase}`);
  }
  if (it.color !== undefined && !/^#[0-9a-f]{6}$/i.test(it.color)) throw bad(it, `color ${JSON.stringify(it.color)} is not #rrggbb`);
  const { u, v } = it.normal ?? { u: NaN, v: NaN };
  if (!(Number.isFinite(u) && Number.isFinite(v) && Math.hypot(u, v) > 1e-6)) throw bad(it, "normal must be a direction out of the wall");
  const { u: au, v: av, y } = it.at ?? { u: NaN, v: NaN, y: NaN };
  if (![au, av, y].every(Number.isFinite)) throw bad(it, "at must be a point on the wall");
  if (hasText) {
    try { textStrokes(it.text!); } catch (error) { throw bad(it, (error as Error).message); }
  }
}

/** `#rrggbb` as 0..1 channels. */
export const neonRgb = (color: string): [number, number, number] =>
  [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255) as [number, number, number];

// ------------------------------------------------------------------------------------------------ the layout
export type NeonStroke = { points: Pt[]; order: number; glyph: number };
export type NeonLayout = {
  strokes: NeonStroke[];
  w: number; // the tubes' width, with their thickness
  h: number;
  orders: number; // how many steps a chase has
};

const TOUCH = 0.6; // font units: strokes this close to each other meet
const JOIN_GAP = 0.014; // m trimmed off each of two ends that meet end to end
const CROSS_GAP = NEON_TUBE_D / 2 + 0.012; // m trimmed off an end that meets the side of another tube

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pathLength = (p: Pt[]) => p.slice(1).reduce((sum, q, i) => sum + dist(p[i], q), 0);

function nearOnPath(p: Pt, path: Pt[], skip?: (arc: number) => boolean) {
  let best = Infinity, arc = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i], b = path[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
    const k = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    const at = arc + k * Math.sqrt(len2);
    if (!skip?.(at)) best = Math.min(best, Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy));
    arc += Math.sqrt(len2);
  }
  return best;
}

/** `path` with `d` of its length taken off the end (or the start). */
export function trimPath(path: Pt[], d: number, atStart: boolean): Pt[] {
  const p = atStart ? [...path].reverse() : [...path];
  let left = d;
  while (p.length > 2 && left > dist(p.at(-1)!, p.at(-2)!)) { left -= dist(p.at(-1)!, p.at(-2)!); p.pop(); }
  const a = p.at(-2)!, b = p.at(-1)!, len = dist(a, b);
  const k = len > 0 ? Math.max(0.05, 1 - left / len) : 1;
  p[p.length - 1] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  return atStart ? p.reverse() : p;
}

/** Strokes that meet end to end (and nothing else there) become one tube bent round the corner, as a bender makes a letter. */
function joined(strokes: { points: Pt[]; glyph: number }[]) {
  const list = strokes.map(s => ({ ...s }));
  for (let again = true; again;) {
    again = false;
    search: for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (list[i].glyph !== list[j].glyph) continue;
      for (const [fi, fj] of [[false, true], [true, true], [false, false], [true, false]] as const) {
        const a = fi ? list[i].points[0] : list[i].points.at(-1)!, b = fj ? list[j].points[0] : list[j].points.at(-1)!;
        if (dist(a, b) > TOUCH) continue;
        const crowd = list.flatMap(s => [s.points[0], s.points.at(-1)!]).filter(p => dist(p, a) <= TOUCH).length;
        if (crowd !== 2) continue;
        const first = fi ? [...list[i].points].reverse() : list[i].points; // ends at the join
        const second = fj ? list[j].points : [...list[j].points].reverse(); // starts at the join
        list[i] = { points: [...first, ...second.slice(1)], glyph: list[i].glyph };
        list.splice(j, 1);
        again = true;
        break search;
      }
    }
  }
  return list;
}

/** Each loose end that touches a tube stops short of it: a tube cannot cross another. Distances in meters. */
function gapped(strokes: { points: Pt[]; glyph: number }[], unit: number) {
  return strokes.map((s, i) => {
    let points = s.points;
    for (const atStart of [true, false]) {
      const e = atStart ? s.points[0] : s.points.at(-1)!;
      let trim = 0;
      strokes.forEach((t, j) => {
        if (j === i) return;
        if (dist(e, t.points[0]) <= TOUCH || dist(e, t.points.at(-1)!) <= TOUCH) trim = Math.max(trim, JOIN_GAP);
        else if (nearOnPath(e, t.points) <= TOUCH) trim = Math.max(trim, CROSS_GAP);
      });
      const other = atStart ? s.points.at(-1)! : s.points[0];
      if (dist(e, other) <= TOUCH && s.points.length > 2) trim = Math.max(trim, JOIN_GAP); // a closed loop
      else {
        const total = pathLength(s.points);
        const skip = (arc: number) => (atStart ? arc : total - arc) < 4;
        if (nearOnPath(e, s.points, skip) <= TOUCH) trim = Math.max(trim, CROSS_GAP);
      }
      if (trim > 0) points = trimPath(points, trim / unit, atStart);
    }
    return { ...s, points };
  });
}

type Shape = { strokes: { points: Pt[]; order: number; trim?: number }[] };
// Shapes are drawn in units of the cap (their breadth), y up; `trim` is meters taken off both ends of a piece.
function shapeOf(name: NonNullable<NeonItem["shape"]>): Shape {
  if (name === "heart") {
    // from the bottom tip up the side, round the lobe and down into the cleft; three cubic curves
    const cubic = (p: Pt[], n: number): Pt[] => Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n, u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      return [0, 1].map(k => p.reduce((sum, q, m) => sum + w[m] * q[k], 0)) as Pt;
    });
    const right = [...cubic([[0, -0.5], [0.12, -0.34], [0.58, -0.02], [0.58, 0.2]], 8),
      ...cubic([[0.58, 0.2], [0.58, 0.46], [0.32, 0.56], [0.17, 0.46]], 8).slice(1),
      ...cubic([[0.17, 0.46], [0.09, 0.41], [0.03, 0.34], [0, 0.26]], 4).slice(1)];
    const half = (s: number): Pt[] => right.map(([x, y]) => [s * x, y]);
    return { strokes: [{ points: half(1), order: 0, trim: 0.018 }, { points: half(-1), order: 1, trim: 0.018 }] };
  }
  if (name === "star") {
    const ring = (k: number, r: number): Pt => [r * Math.cos(Math.PI / 2 + k * Math.PI / 5), r * Math.sin(Math.PI / 2 + k * Math.PI / 5)];
    // five V-shaped pieces, each from the inner corner before a point to the one after it; the first piece starts at the bottom
    const strokes = Array.from({ length: 5 }, (_, k) => {
      const a = 5 + 2 * k, points = [ring(a, 0.21), ring(a + 1, 0.5), ring(a + 2, 0.21)];
      return { points, order: k, trim: 0.016 };
    });
    return { strokes };
  }
  // arrows point right: four dashes of shaft, then the head's V, tail to tip
  const dash = (a: number, b: number): Pt[] => [[a, 0], [b, 0]];
  const right: Shape = { strokes: [dash(-1, -0.6), dash(-0.5, -0.1), dash(0, 0.4), dash(0.5, 0.88)]
    .map((points, order) => ({ points, order })).concat([{ points: [[0.42, 0.5], [1, 0], [0.42, -0.5]], order: 4 }]) };
  const map = (f: (p: Pt) => Pt): Shape => ({ strokes: right.strokes.map(s => ({ ...s, points: s.points.map(f) })) });
  if (name === "arrowRight") return right;
  if (name === "arrowLeft") return map(([x, y]) => [-x, y]);
  return map(([x, y]) => [-y, x]);
}

const cache = new WeakMap<NeonItem, NeonLayout>();

/** The tubes of an item: polylines (corners before bending), centered on their bounding box. */
export function neonLayout(it: NeonItem): NeonLayout {
  const known = cache.get(it);
  if (known) return known;
  neonCheck(it);
  const cap = it.cap ?? NEON_CAP_DEFAULT;
  let strokes: { points: Pt[]; order: number; glyph: number }[];
  let unit: number;
  if (it.text !== undefined && it.text.length > 0) {
    unit = cap / FONT_CAP;
    const { strokes: raw, glyph } = textStrokes(it.text);
    const loose = raw.map((points, i) => ({ points, glyph: glyph[i] }));
    // a dot or a comma's head is a circle too small to bend: a short dash stands for it
    const small = (s: { points: Pt[] }) => {
      const xs = s.points.map(p => p[0]), ys = s.points.map(p => p[1]);
      return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * unit < 0.14 * cap;
    };
    const dots = loose.filter(small).map(s => {
      const ys = s.points.map(p => p[1]), xs = s.points.map(p => p[0]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const half = Math.max(0.03, 0.12 * cap) / unit / 2;
      return { points: [[cx, cy - half], [cx, cy + half]] as Pt[], glyph: s.glyph };
    });
    const tubes = joined(loose.filter(s => !small(s)));
    strokes = [...gapped(tubes, unit), ...dots].map((s, i) => ({ ...s, order: i }));
    // bbox of the whole word before the gaps, so a word's size does not depend on where its tubes end
    const all = [...tubes, ...dots].flatMap(s => s.points);
    return finish(it, strokes, unit, all);
  }
  const shape = shapeOf(it.shape!);
  unit = cap;
  strokes = shape.strokes.map(s => {
    let points = s.points;
    if (s.trim) points = trimPath(trimPath(points, s.trim / unit, true), s.trim / unit, false);
    return { points, order: s.order, glyph: -1 };
  });
  return finish(it, strokes, unit, shape.strokes.flatMap(s => s.points));
}

function finish(it: NeonItem, strokes: { points: Pt[]; order: number; glyph: number }[], unit: number, bounds: Pt[]): NeonLayout {
  const xs = bounds.map(p => p[0]), ys = bounds.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const out = strokes.map(s => ({ order: s.order, glyph: s.glyph,
    points: s.points.map(([x, y]): Pt => [(x - cx) * unit, (y - cy) * unit]) }));
  const layout: NeonLayout = { strokes: out, orders: Math.max(...out.map(s => s.order)) + 1,
    w: (Math.max(...xs) - Math.min(...xs)) * unit + NEON_TUBE_D, h: (Math.max(...ys) - Math.min(...ys)) * unit + NEON_TUBE_D };
  cache.set(it, layout);
  return layout;
}

/** Where a piece's width and top stand on the wall: the tubes with the backing's margin, and the raceway below them. */
export function neonSpan(it: NeonItem) {
  const { w, h } = neonLayout(it);
  return { w: w + 2 * NEON_PAD, h: h + 2 * NEON_PAD };
}

// --------------------------------------------------------------------------------------------- bending a path
/**
 * A tube's centerline with its corners bent: a sharp turn becomes an arc of NEON_BEND (less where the segments are too
 * short for it), a gentle one a smooth curve through the midpoints. Points in the same space as the input (2D or 3D).
 */
export function bentPath<P extends number[]>(points: P[], bend = NEON_BEND): P[] {
  const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);
  const len = (a: number[]) => Math.hypot(...a);
  const out: number[][] = [points[0]];
  for (let i = 1; i + 1 < points.length; i++) {
    const v = points[i], din = sub(v, points[i - 1]), dout = sub(points[i + 1], v);
    const lin = len(din), lout = len(dout);
    if (lin < 1e-9 || lout < 1e-9) continue;
    const a = din.map(c => c / lin), b = dout.map(c => c / lout);
    const turn = Math.acos(Math.max(-1, Math.min(1, a.reduce((s, c, k) => s + c * b[k], 0))));
    if (turn < 0.01) { out.push(v); continue; }
    const room = 0.5 * Math.min(lin, lout);
    const at = (k: number, base: number[], dir: number[]) => base.map((c, n) => c + dir[n] * k);
    if (turn <= 0.4) { // smooth through the midpoints of the two segments
      const p0 = at(-room, v, a), p2 = at(room, v, b), n = Math.max(2, Math.ceil(turn / 0.1));
      for (let s = 0; s <= n; s++) {
        const t = s / n, q = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
        out.push(v.map((_, k) => q[0] * p0[k] + q[1] * v[k] + q[2] * p2[k]));
      }
      continue;
    }
    const t = Math.min(bend * Math.tan(turn / 2), room), r = t / Math.tan(turn / 2);
    const p0 = at(-t, v, a), p2 = at(t, v, b);
    const toward = b.map((c, k) => c - a[k]), tl = len(toward);
    const center = v.map((c, k) => c + (toward[k] / tl) * (r / Math.cos(turn / 2)));
    const r0 = sub(p0, center), r2 = sub(p2, center), n = Math.max(3, Math.ceil(turn / 0.12));
    const ang = Math.acos(Math.max(-1, Math.min(1, r0.reduce((s, c, k) => s + c * r2[k], 0) / (r * r))));
    for (let s = 0; s <= n; s++) { // slerp of the two radii about the center
      const k = s / n, w0 = Math.sin((1 - k) * ang) / Math.sin(ang), w2 = Math.sin(k * ang) / Math.sin(ang);
      out.push(center.map((c, m) => c + w0 * r0[m] + w2 * r2[m]));
    }
  }
  out.push(points.at(-1)!);
  return relaxed(out, bend * 0.8) as P[];
}

/** The radius of the circle through three points of a path (Infinity when they are in line). */
function radiusAt(a: number[], b: number[], c: number[]) {
  const d = (p: number[], q: number[]) => Math.hypot(...p.map((v, i) => v - q[i]));
  const ab = d(a, b), bc = d(b, c), ca = d(c, a);
  const ux = b.map((v, i) => v - a[i]), vx = c.map((v, i) => v - a[i]);
  const dot = ux.reduce((s, v, i) => s + v * vx[i], 0);
  const area2 = Math.sqrt(Math.max(0, ab * ab * ca * ca - dot * dot)); // twice the triangle's area
  return area2 < 1e-12 ? Infinity : (ab * bc * ca) / (2 * area2);
}

/** Pulls points that bend tighter than `min` toward their neighbors until none does (or 60 passes): a tube cannot kink. */
function relaxed(path: number[][], min: number) {
  const out = path.map(p => [...p]);
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let i = 1; i + 1 < out.length; i++) {
      if (radiusAt(out[i - 1], out[i], out[i + 1]) >= min) continue;
      out[i] = out[i].map((v, k) => 0.3 * v + 0.35 * (out[i - 1][k] + out[i + 1][k]));
      moved = true;
    }
    if (!moved) break;
  }
  return out;
}

// --------------------------------------------------------------------------------------------------- moves
const mix32 = (seed: number) => {
  let h = Math.imul(seed | 0, 0x9e3779b1) ^ 0x7f4a7c15;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

/**
 * The tube striking on: a seeded 2 to 4 stutters in the first 0.6 s, then lit. `s` is seconds since the piece's t0;
 * 0 before it and 1 from NEON_STRIKE on; in between, each stutter is a flash at its own brightness. Closed form.
 */
export function strikeAt(seed: number, s: number): number {
  if (!(s >= 0)) return 0;
  if (s >= NEON_STRIKE) return 1;
  const random = rng(mix32(seed));
  random();
  const n = 2 + Math.floor(random() * 3);
  const slot = 0.46 / n;
  for (let k = 0; k < n; k++) {
    const start = k * slot + random() * slot * 0.35, length = 0.025 + 0.045 * random(), level = 0.5 + 0.5 * random();
    if (s >= start && s < start + length) return level;
  }
  return s >= 0.5 + 0.1 * random() ? 1 : 0;
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** A chase: `count` segments lit one after another, each once per `cycle` seconds, level 0..1 at time `s`. */
export function neonChase(s: number, cycle: number, count: number): number[] {
  const phase = (((s / cycle) % 1) + 1) % 1;
  return Array.from({ length: count }, (_, i) => {
    const gap = Math.abs((((phase * count - (i + 0.5)) % count) + 1.5 * count) % count - count / 2);
    return 1 - smooth(0.5, 0.95, gap);
  });
}

/** Seconds a chase takes: given, or 1.2 for an arrow; undefined for tubes that stay lit. */
export const neonChaseCycle = (it: NeonItem): number | undefined =>
  it.chase ?? (it.shape?.startsWith("arrow") ? NEON_CHASE_DEFAULT : undefined);

/** How lit each stroke is at `s` seconds since t0: the strike, then (when it chases) the chase, never for a dead stroke. */
export function neonLevels(it: NeonItem, seed: number, s: number, alive: boolean[]): number[] {
  const { strokes, orders } = neonLayout(it);
  const strike = strikeAt(seed, s), cycle = neonChaseCycle(it);
  const chase = cycle === undefined || s < NEON_STRIKE ? undefined : neonChase(s - NEON_STRIKE, cycle, orders);
  const into = cycle === undefined ? 0 : smooth(NEON_STRIKE, NEON_STRIKE + NEON_SETTLE, s); // from lit all over to the chase
  return strokes.map((stroke, i) => !alive[i] ? 0 : strike * (chase ? 1 - into * (1 - chase[stroke.order]) : 1));
}

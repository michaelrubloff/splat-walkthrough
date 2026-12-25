/**
 * The solids of string lights (src/kinds/festoonPlan.ts) as plain arrays: one drop's parts, hanging under the point where
 * its cord leaves the cable, and what fixes each end to the structure. No three.js, so the tests read them under Node.
 */
import type { FestoonItem, V3 } from "../gfxPlan.ts";
import { add } from "./dressing.ts";
import { alongCable, FESTOON, festoonLayout, type FestoonDesign } from "./festoonPlan.ts";
import { basisAlong, box, cross, lathe, link, placed, ring, tube, unit, upright, type Part } from "./parts.ts";

/** One drop's parts, a list for each material. The origin is on the cable, y up. */
export type DropParts = { fitting: Part[]; brass: Part[]; shade: Part[]; liner: Part[]; filament: Part[]; glass: Part[]; halo: Part[] };

/** Half circles and pears: [radius, height] from the foot up, `n` steps, between two angles in degrees. */
const arc = (r: number, y: number, from: number, to: number, n: number): [number, number][] => Array.from({ length: n + 1 }, (_, i) => {
  const a = (from + (to - from) * i / n) * Math.PI / 180;
  return [Math.abs(a) > Math.PI / 2 - 1e-9 ? 0 : r * Math.cos(a), y + r * Math.sin(a)];
});
export const ball = (r: number, y: number, segments = 20, steps = 12) => lathe(arc(r, y, -90, 90, steps), segments);
/** A bulb's glass hanging down: a round end of radius `r` at the foot, drawn in to a neck of radius `neck` at height `top`. */
export function pear(r: number, neck: number, foot: number, top: number, segments = 16): Part {
  const y = foot + r, round = arc(r, y, -90, 25, 9), [r1, y1] = round.at(-1)!;
  const waist: [number, number][] = [1, 2, 3, 4].map(i => {
    const k = i / 4, s = k * k * (3 - 2 * k);
    return [r1 + (neck - r1) * s, y1 + (top - y1) * k];
  });
  return lathe([...round, ...waist, [0, top]], segments);
}

export function dropParts(design: FestoonDesign): DropParts {
  const d = FESTOON[design], out: DropParts = { fitting: [], brass: [], shade: [], liner: [], filament: [], glass: [], halo: [] };
  const holder = -d.cord, mouth = -d.cord - d.socket, foot = mouth - d.glass;
  // a molding clamped round the cable, and the cord out of its foot
  out.fitting.push(box([0, -0.004, 0], [0.032, 2 * d.cable + 0.014, 2 * d.cable + 0.008]));
  out.fitting.push(tube([[0, -0.006, 0], [0, holder - 0.004, 0]], 0.003, 8));
  if (design === "opal") {
    // a cast cup that holds the ball by its top
    out.brass.push(lathe([[0, mouth - 0.008], [0.03, mouth - 0.008], [0.031, mouth - 0.004], [0.024, mouth + 0.014], [0.012, holder], [0, holder]], 18));
    out.glass.push(ball(d.radius, foot + d.radius, 22, 14));
  } else {
    // a ribbed holder with a brass collar at its mouth
    const ribs: [number, number][] = [0, 1, 2].flatMap(i => {
      const y = mouth + 0.012 + i * 0.009;
      return [[0.0165, y], [0.0185, y + 0.003], [0.0165, y + 0.006]] as [number, number][];
    });
    out.fitting.push(lathe([[0, mouth + 0.006], [0.0165, mouth + 0.006], ...ribs, [0.0165, holder - 0.012], [0.007, holder], [0, holder]], 14));
    out.brass.push(lathe([[0, mouth - 0.002], [0.0172, mouth - 0.002], [0.0172, mouth + 0.009], [0, mouth + 0.009]], 14));
    out.glass.push(pear(d.radius, 0.0125, foot, mouth + 0.004));
    // the filament: a zigzag cage between a stem and the glass
    const up = mouth - 0.022, down = foot + 0.6 * d.radius, zig: V3[] = [[0, mouth, 0]];
    for (let i = 0; i < 9; i++) {
      const y = i % 2 ? down : up, r = 0.42 * d.radius;
      for (const k of [i, i + 1]) { const a = (k / 9) * 1.6 * Math.PI; zig.push([r * Math.cos(a), y, r * Math.sin(a)]); }
    }
    out.filament.push(tube(zig, 0.0011, 5));
  }
  if (design === "shaded") {
    // spun metal with a thickness and a rolled rim, white inside, held between the holder and its collar
    const top = holder - 0.022, rim = top - 0.085, wall = 0.002;
    out.shade.push(lathe([[d.half - 0.004, rim], [d.half, rim], [d.half, rim + 0.005], [d.half - 0.006, rim + 0.007], [0.07, rim + 0.05],
      [0.03, rim + 0.075], [0.016, top], [0.016, top - wall], [0.03, rim + 0.075 - wall], [0.07, rim + 0.05 - wall], [d.half - 0.0075, rim + 0.006], [d.half - 0.004, rim]], 28));
    out.liner.push(lathe([[d.half - 0.006, rim + 0.002], [d.half - 0.0085, rim + 0.0052], [0.07, rim + 0.05 - wall - 0.0006], [0.03, rim + 0.075 - wall - 0.0006], [0.017, top - wall - 0.0006],
      [0.017, top - wall - 0.0016], [0.03, rim + 0.075 - wall - 0.0016], [0.07, rim + 0.05 - wall - 0.0016], [d.half - 0.0105, rim + 0.0046], [d.half - 0.0075, rim + 0.0012], [d.half - 0.006, rim + 0.002]].reverse() as [number, number][], 28));
  }
  out.halo.push(ball(2.4 * d.radius, foot + d.radius, 14, 9));
  return out;
}

export const END_FROM = 0.125; // m along the cable from a pin to where the bare cable starts: before it, the fixing
export const SHANK = 0.06; // m of an eye bolt that is inside the surface
/** The cable between its two fixings, in the piece's frame. */
export function cablePath(it: FestoonItem): V3[] {
  const { cable, length } = festoonLayout(it), from = END_FROM, to = length - END_FROM;
  let s = 0;
  const inner = cable.filter((p, i) => {
    if (i) s += Math.hypot(...p.map((v, k) => v - cable[i - 1][k]));
    return s > from + 1e-4 && s < to - 1e-4;
  });
  return [alongCable(cable, from), ...inner, alongCable(cable, to)];
}

/**
 * What holds one end (0 at `from`, 1 at `to`), in the piece's frame: an eye bolt SHANK deep in the surface, a shackle
 * and the cable's own end turned back in a loop under a ferrule. `normal` is the measured wall's, out of it: the bolt
 * then stands square to the wall through a round plate. Without one it is in line with the cable.
 */
export function endParts(it: FestoonItem, end: 0 | 1, normal: V3 | null): Part[] {
  const { cable, length, design } = festoonLayout(it), wire = FESTOON[design].cable;
  const pin = end === 0 ? cable[0] : cable.at(-1)!, start = alongCable(cable, end === 0 ? END_FROM : length - END_FROM);
  const out = normal ? unit(normal) : unit(add(start, pin, -1));
  const parts: Part[] = [tube([add(pin, out, -SHANK), add(pin, out, 0.021)], 0.006, 10)];
  if (normal) {
    const flat = upright(out); // the lathe turns about y, here the way out of the wall
    parts.push(placed(lathe([[0, 0], [0.045, 0], [0.045, 0.006], [0.04, 0.008], [0, 0.008]], 24), pin, flat));
    for (const s of [-1, 1]) parts.push(placed(lathe([[0, 0.006], [0.007, 0.006], [0.005, 0.0115], [0, 0.0115]], 10), add(pin, flat[0], s * 0.03), flat));
  } else parts.push(placed(lathe([[0, -0.001], [0.011, -0.001], [0.011, 0.006], [0, 0.006]], 6, true), pin, upright(out)));
  // eye, shackle and loop, each through the last, from the bolt's end to the cable
  const eye = add(pin, out, 0.032), way = unit(add(start, eye, -1)), far = Math.hypot(...add(start, eye, -1));
  // the eye lies in the plane of the bolt and the cable, so both meet its wire
  const square = cross(out, way), x = Math.hypot(...square) > 1e-3 ? unit(square) : basisAlong(way)[0], y = cross(x, way);
  parts.push(ring(eye, x, 0.0125, 0.0035));
  const a = 0.005, b = far - 0.014, joint = (a + b) / 2, half = 0.007;
  parts.push(placed(link(joint - a + half, 0.026, 0.006), add(eye, way, (a + joint + half) / 2), [x, way, y]));
  parts.push(placed(link(b - joint + half, 0.024, 2 * wire), add(eye, way, (joint - half + b) / 2), [y, way, cross(y, way)]));
  parts.push(tube([add(eye, way, b - 0.012), add(eye, way, far + 0.02)], wire + 0.0025, 10));
  return parts;
}

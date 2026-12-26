/**
 * The solids of a lantern (src/kinds/lanternPlan.ts) as plain arrays, a list for each material: what fixes it to the wall
 * or the underside, which stays still, and the lantern with what it hangs by, which swings about the pivot. No three.js,
 * so the tests read them under Node.
 */
import type { LanternItem, V3 } from "../gfxPlan.ts";
import { ball, pear } from "./festoonParts.ts";
import { lanternLayout } from "./lanternPlan.ts";
import { box, cross, lathe, link, placed, ring, slab, tube, type Part } from "./parts.ts";

/**
 * `fixing` is in the piece's frame, the rest is measured from the pivot. `lamp` is frosted or opal glass that glows,
 * `glass` clear panes, `paper` the lit paper body.
 */
export type LanternSolids = { fixing: Part[]; body: Part[]; brass: Part[]; glass: Part[]; lamp: Part[]; paper: Part[]; halo: Part[] };

const EIGHTH = Math.SQRT1_2;
const DIAGONAL: [V3, V3, V3] = [[EIGHTH, 0, -EIGHTH], [0, 1, 0], [EIGHTH, 0, EIGHTH]]; // a square tower's sides, not its corners, to the front

/** Links from y0 down to y1, each through the last and turned a quarter from it. */
export function chain(y0: number, y1: number, size: number, width: number, wire: number): Part[] {
  const far = y0 - y1, n = Math.max(1, Math.round((far - 2 * wire) / (size - 2 * wire)));
  const each = (far + (n - 1) * 2 * wire) / n;
  return Array.from({ length: n }, (_, i) => placed(link(each, Math.min(width, 0.7 * each), wire), [0, y0 - each / 2 - i * (each - 2 * wire), 0],
    i % 2 ? [[0, 0, -1], [0, 1, 0], [1, 0, 0]] : undefined));
}

/**
 * Ceiling rose: a plate sunk 0.01 m into the measured underside, two bolt heads and the cup the chain or rod comes out of.
 * Its boss goes on ROSE_UP into the structure: tools/vclear.py gives an underside to 0.05 m, by its lower edge, so the
 * surface can be that much higher (a girder at Queensboro Plaza is 0.04 m over what it says).
 */
export const ROSE_UP = 0.07;
function rose(): Part[] {
  const up: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  return [lathe([[0, -0.034], [0.012, -0.034], [0.02, -0.024], [0.024, -0.012], [0.052, -0.01], [0.055, -0.006], [0.055, 0.01], [0.046, 0.013], [0.046, ROSE_UP], [0, ROSE_UP]], 28),
    ...[-1, 1].map(s => placed(lathe([[0, -0.0155], [0.006, -0.0155], [0.008, -0.013], [0.008, -0.005], [0, -0.005]], 6, true), [s * 0.041, 0, 0], up))];
}

/** Back plate, two bolts through it, and an arm to the pivot: with a brace under it, or a gooseneck for a globe. */
function bracket(it: LanternItem): Part[] {
  const { h, pivot: [, py, pz], design } = lanternLayout(it), wire = 0.006 + 0.004 * h, plate = 0.012;
  const out: [V3, V3, V3] = [[1, 0, 0], [0, 0, 1], cross([1, 0, 0], [0, 0, 1])]; // a lathe's y out of the wall
  const parts = [box([0, 0, plate / 2], [0.05 + 0.1 * h, 0.8 * h, plate])];
  for (const s of [-1, 1]) {
    parts.push(placed(lathe([[0, -0.05], [0.005, -0.05], [0.005, plate - 0.002], [0, plate - 0.002]], 8), [0, s * 0.33 * h, 0], out));
    parts.push(placed(lathe([[0, plate - 0.003], [0.011, plate - 0.003], [0.011, plate + 0.006], [0, plate + 0.006]], 6, true), [0, s * 0.33 * h, 0], out));
  }
  const curve = (points: V3[]) => { // through the points, smoothly
    const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))], path: V3[] = [];
    for (let i = 0; i + 1 < points.length; i++) for (let k = 0; k < 8; k++) {
      const t = k / 8, [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      path.push(b.map((v, j) => v + 0.5 * t * (c[j] - a[j] + t * (2 * a[j] - 5 * v + 4 * c[j] - d[j] + t * (3 * (v - c[j]) + d[j] - a[j])))) as V3);
    }
    return [...path, points.at(-1)!];
  };
  if (design === "opalGlobe") {
    parts.push(tube(curve([[0, 0, plate - 0.004], [0, 0.02 * h, 0.35 * pz], [0, 0.32 * h, 0.6 * pz], [0, py + 0.16 * h, 0.86 * pz], [0, py + 0.1 * h, pz], [0, py - 0.02 * h, pz]]), wire, 10));
    parts.push(placed(lathe([[0, 0], [0.028, 0], [0.024, 0.008], [wire + 0.002, 0.014], [0, 0.014]], 16), [0, 0, plate - 0.002], out));
    return parts;
  }
  parts.push(tube(curve([[0, 0.2 * h, plate - 0.004], [0, 0.26 * h, 0.4 * pz], [0, py, 0.8 * pz], [0, py, pz], [0, py + 0.03 * h, pz + 0.07 * h]]), wire, 10));
  parts.push(placed(ball(1.9 * wire, 0, 12, 8), [0, py + 0.03 * h, pz + 0.07 * h]));
  parts.push(tube(curve([[0, -0.22 * h, plate - 0.004], [0, -0.1 * h, 0.12 * pz], [0, 0.12 * h, 0.27 * pz], [0, 0.265 * h, 0.5 * pz]]), 0.75 * wire, 8));
  return parts;
}

/** An outline of [radius, share down from the top] in shares of the height, from its foot up, as a profile under the pivot. */
const down = (points: [number, number][], h: number, drop: number): [number, number][] => points.map(([r, f]) => [r * h, -drop - f * h]);

function carriage(h: number, drop: number, out: LanternSolids) {
  const square = (points: [number, number][]) => placed(lathe(down(points, h, drop), 4, true), [0, 0, 0], DIAGONAL);
  const round = (points: [number, number][], n = 18) => lathe(down(points, h, drop), n);
  const corner = (k: number, r: number, f: number): V3 => { const a = Math.PI / 4 + k * Math.PI / 2; return [r * h * Math.cos(a), -drop - f * h, r * h * Math.sin(a)]; };
  out.body.push(
    round([[0, 0.12], [0.018, 0.12], [0.018, 0.05], [0, 0.05]], 10), // the stem under its ring
    round([[0, 0.165], [0.1, 0.165], [0.1, 0.155], [0.075, 0.125], [0.03, 0.105], [0, 0.1]]), // the vent's cap
    round([[0, 0.215], [0.062, 0.215], [0.062, 0.155], [0, 0.155]]),
    square([[0, 0.335], [0.4, 0.335], [0.4, 0.318], [0.24, 0.255], [0.1, 0.2], [0, 0.2]]), // the roof
    square([[0.3, 0.36], [0.36, 0.36], [0.36, 0.33], [0.3, 0.33], [0.3, 0.36]]),
    square([[0.185, 0.915], [0.25, 0.915], [0.25, 0.88], [0.185, 0.88], [0.185, 0.915]]),
    square([[0, 0.93], [0.262, 0.93], [0.262, 0.912], [0, 0.912]]),
    square([[0, 0.965], [0.04, 0.965], [0.17, 0.928], [0, 0.928]]),
    placed(ball(0.022 * h, 0, 12, 8), [0, -drop - 0.978 * h, 0]));
  const post = 0.013 * h, at = (f: number) => 0.333 - 0.113 * (f - 0.35) / 0.54;
  for (let k = 0; k < 4; k++) {
    out.body.push(tube([corner(k, at(0.34), 0.34), corner(k, at(0.9), 0.9)], post, 8));
    out.body.push(tube([corner(k, at(0.5), 0.5), corner(k + 1, at(0.5), 0.5)], 0.6 * post, 6)); // a glazing bar across each side
    out.glass.push(slab([corner(k, 0.323, 0.345), corner(k + 1, 0.323, 0.345), corner(k + 1, 0.216, 0.892), corner(k, 0.216, 0.892)], 0.003));
  }
  out.brass.push(round([[0, 0.915], [0.055, 0.915], [0.055, 0.9], [0.03, 0.885], [0.03, 0.8], [0, 0.8]], 14));
  // a frosted chimney over the burner
  out.lamp.push(lathe(down([[0, 0.81], [0.045, 0.81], [0.068, 0.77], [0.076, 0.7], [0.07, 0.62], [0.052, 0.53], [0.038, 0.47], [0.02, 0.455], [0, 0.45]], h, drop), 18));
  out.halo.push(placed(ball(0.27 * h, 0, 14, 9), [0, -drop - 0.64 * h, 0]));
}

function opalGlobe(h: number, drop: number, out: LanternSolids) {
  out.body.push(lathe(down([[0, 0.245], [0.18, 0.245], [0.19, 0.232], [0.18, 0.215], [0.13, 0.19], [0.07, 0.13], [0.045, 0.06], [0.03, 0], [0, 0]], h, drop), 26));
  for (let k = 0; k < 3; k++) { // thumbscrews that hold the ball's neck
    const a = Math.PI / 6 + k * 2 * Math.PI / 3, y = -drop - 0.23 * h, at = (r: number): V3 => [r * h * Math.cos(a), y, r * h * Math.sin(a)];
    out.brass.push(tube([at(0.17), at(0.225)], 0.012 * h, 8), placed(ball(0.02 * h, 0, 8, 6), at(0.23)));
  }
  out.lamp.push(placed(ball(0.4 * h, 0, 32, 20), [0, -drop - 0.6 * h, 0]));
  out.halo.push(placed(ball(0.62 * h, 0, 18, 11), [0, -drop - 0.6 * h, 0]));
}

const RIBS = 15;
function paper(h: number, drop: number, out: LanternSolids) {
  const belly = (f: number) => 0.13 + 0.31 * Math.sqrt(Math.max(0, 1 - ((f - 0.5) / 0.5) ** 2));
  const points = Array.from({ length: 4 * RIBS + 1 }, (_, i): [number, number] => {
    const f = 0.99 - 0.98 * i / (4 * RIBS), rib = Math.sin(Math.PI * (i % 4) / 4); // the paper swells between its hoops
    return [belly(f) + 0.012 * rib, f];
  });
  const thick = 0.0016 / h, inner = points.map(([r, f]): [number, number] => [r - thick, f]).reverse();
  out.paper.push(lathe(down([...points, ...inner, points[0]], h, drop), 32));
  const wire = 0.005 * h + 0.0006, edge = belly(0.014) * h - wire;
  for (const f of [0.014, 0.986]) out.body.push(ring([0, -drop - f * h, 0], [0, 1, 0], edge, wire, 28));
  out.body.push(tube([[-edge, -drop - 0.014 * h, 0], [edge, -drop - 0.014 * h, 0]], wire, 6));
  out.body.push(tube([[0, -drop - 0.01 * h, 0], [0, -drop - 0.3 * h, 0]], wire, 6), lathe(down([[0, 0.39], [0.035, 0.39], [0.035, 0.31], [0.015, 0.28], [0, 0.28]], h, drop), 12));
  out.lamp.push(pear(0.075 * h, 0.028 * h, -drop - 0.6 * h, -drop - 0.38 * h));
}

export function lanternSolids(it: LanternItem): LanternSolids {
  const { design, h, pivot, top } = lanternLayout(it), drop = pivot[1] - top[1], wall = it.mount === "wall";
  const out: LanternSolids = { fixing: wall ? bracket(it) : rose(), body: [], brass: [], glass: [], lamp: [], paper: [], halo: [] };
  if (design === "carriage") {
    carriage(h, drop, out);
    out.body.push(ring([0, -drop - 0.028 * h, 0], [0, 0, 1], 0.026 * h, 0.007 * h));
    const hook = wall ? 0.006 + 0.004 * h + 0.004 : -0.026; // over the arm, or out of the rose
    out.body.push(...chain(hook, -drop - 0.012 * h, 0.042, 0.026, 0.004));
  } else if (design === "opalGlobe") {
    opalGlobe(h, drop, out);
    out.body.push(tube([[0, wall ? 0.02 * h : -0.02, 0], [0, -drop - 0.03 * h, 0]], 0.005 + 0.004 * h, 12));
  } else {
    paper(h, drop, out);
    out.body.push(tube([[0, wall ? 0 : -0.02, 0], [0, -drop - 0.05 * h, 0]], 0.003, 8));
  }
  return out;
}

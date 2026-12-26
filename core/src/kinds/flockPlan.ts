/**
 * Where every bird of a flock is at every moment: a simulation at a fixed 60 steps a second, run once when the film is
 * built, into a table that a frame only reads. So a frame alone is the frame in a run. World meters, +Y up. No three.js
 * and no DOM. Inside the loop there is only + - * / and sqrt, which every engine rounds the same way, and what comes from
 * a sine or cosine before it is rounded to a micrometer: Node's checks and the browser's picture agree to the bit, however
 * long the flight.
 */
import { portalHash } from "../portalMath.ts";

type V3 = [number, number, number];
/** The air of a place in cubic cells: nonzero = the scan has something there. Index x + nx * (z + nz * y). Outside is free. */
export type Airspace = { origin: V3; cell: number; size: V3; filled: Uint8Array };
export type FlockInput = {
  design: string;
  seed: number;
  count?: number; // birds (default by design)
  ledge: V3[]; // where they start: the ledge's line for birds that perch, else its first point
  through: V3; // the point they sweep past
  to: V3; // where they land, or circle
  seconds: number; // how long to fly
  groundAt?: (x: number, z: number) => number | undefined; // the height of the ground (src/floor.ts floorAt), for landing on
  // stairs or a slope; undefined where none was measured. Without it the ground is level at to[1]
};
type Design = {
  count: number;
  speed: number; // m/s
  accel: number; // m/s^2
  perches: boolean; // starts on the ledge and lands
  leave: number; // seconds over which they leave the ledge
  apart: number; // the space a bird keeps, m
  spread: V3; // half the group's size: along, across, up
  stir: number; // how much of its place in the group a bird drifts, and
  stirS: number; // seconds for one drift
  circle: number; // m, the circle flown about `to` by birds that do not land
  beat: number; // wing beats a second
  glide: number; // the share of the time its wings are still
};
const DESIGNS: Record<string, Design> = {
  pigeons: { count: 24, speed: 8, accel: 26, perches: true, leave: 0.5, apart: 0.55, spread: [2, 1.4, 0.7], stir: 0.35, stirS: 2.5, circle: 0, beat: 6, glide: 0.15 },
  murmuration: { count: 350, speed: 9, accel: 30, perches: false, leave: 0, apart: 0.45, spread: [4, 2.6, 1.7], stir: 0.6, stirS: 5, circle: 6, beat: 9, glide: 0.3 },
  gulls: { count: 9, speed: 7, accel: 12, perches: false, leave: 0, apart: 1.2, spread: [3, 2.5, 0.9], stir: 0.3, stirS: 6, circle: 5, beat: 2.2, glide: 0.8 },
  crows: { count: 14, speed: 6, accel: 16, perches: true, leave: 2.5, apart: 0.8, spread: [3, 2, 0.9], stir: 0.6, stirS: 3.5, circle: 0, beat: 3, glide: 0.25 },
};
export const FLOCK_DESIGN_IDS = Object.keys(DESIGNS);
export const FLOCK_STEPS = 60;
const MAX_BIRDS = 400, MAX_SECONDS = 60;
const PERCH_GAP = 0.25; // m between birds on a ledge or on the ground
const KEEP = 0.2; // m: no two birds come nearer, at a step or between two
const PERCH_AIR = 0.75; // m: the air a bird needs over the place it stands on
const PERCH_ROUND = 0.35; // m: how far round that place, up to PERCH_AIR over it, its own surface counts for nothing
const STEP_DOWN = 1.2; // m: how far over or under the landing point a bird may land
const TIME_TO_LAND = 8; // s after the group has arrived by which every bird stands
const STILL = 3; // s in the air on one spot: a bird that is stuck
const MAX_BANK = Math.PI / 3, GRAVITY = 9.81;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mad = (a: V3, b: V3, k: number): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const size = (a: V3) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
const near = (a: V3, b: V3) => size(sub(a, b));
/** As the table stores it, so that a bird checked against the scan is the bird a frame draws. */
const stored = (a: V3): V3 => [Math.fround(a[0]), Math.fround(a[1]), Math.fround(a[2])];
const micro = (x: number) => Math.round(x * 1e6) / 1e6;
/** A wave from -1 to 1 with a period of 1, made without sin. */
const wave = (x: number) => { const u = 2 * Math.abs(x - Math.floor(x) - 0.5); return 2 * u * u * (3 - 2 * u) - 1; };

const cellOf = (air: Airspace, p: V3, i: 0 | 1 | 2) => Math.floor((p[i] - air.origin[i]) / air.cell);
const filledAt = (air: Airspace, x: number, y: number, z: number) =>
  x >= 0 && y >= 0 && z >= 0 && x < air.size[0] && y < air.size[1] && z < air.size[2] && air.filled[x + air.size[0] * (z + air.size[2] * y)] !== 0;
export const inFilled = (air: Airspace, p: readonly number[]) =>
  filledAt(air, cellOf(air, p as V3, 0), cellOf(air, p as V3, 1), cellOf(air, p as V3, 2));

/** How far along a to b the air is free, 0 to 1, looked at every fifth of a cell. */
function clearTo(air: Airspace, a: V3, b: V3): number {
  const { origin, cell, size: [nx, ny, nz], filled } = air;
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
  const n = Math.max(1, Math.ceil(Math.sqrt(x * x + y * y + z * z) / (0.2 * cell)));
  for (let k = 1; k <= n; k++) {
    const s = k / n;
    const i = Math.floor((a[0] + x * s - origin[0]) / cell), j = Math.floor((a[1] + y * s - origin[1]) / cell), l = Math.floor((a[2] + z * s - origin[2]) / cell);
    if (i >= 0 && j >= 0 && l >= 0 && i < nx && j < ny && l < nz && filled[i + nx * (l + nz * j)] !== 0) return (k - 1) / n;
  }
  return 1;
}

/** The steps from every free cell (and four cells round the airspace) to `goal`'s, -1 where there is no way. */
function waysTo(air: Airspace, goal: V3) {
  const pad = 4, [nx, ny, nz] = air.size.map(n => n + 2 * pad), far = new Int32Array(nx * ny * nz).fill(-1);
  const index = (p: V3) => {
    const [x, y, z] = [0, 1, 2].map(i => Math.max(0, Math.min(air.size[i] + 2 * pad - 1, cellOf(air, p, i as 0 | 1 | 2) + pad)));
    return x + nx * (z + nz * y);
  };
  const steps = [1, -1, nx, -nx, nx * nz, -nx * nz];
  const open = (at: number, k: number) => {
    const x = at % nx, z = Math.floor(at / nx) % nz, y = Math.floor(at / (nx * nz));
    if (k === 0 ? x === nx - 1 : k === 1 ? x === 0 : k === 2 ? z === nz - 1 : k === 3 ? z === 0 : k === 4 ? y === ny - 1 : y === 0) return -1;
    const to = at + steps[k];
    return filledAt(air, to % nx - pad, Math.floor(to / (nx * nz)) - pad, Math.floor(to / nx) % nz - pad) ? -1 : to;
  };
  const queue = new Int32Array(far.length);
  let end = 1;
  far[queue[0] = index(goal)] = 0;
  for (let k = 0; k < end; k++) for (let d = 0; d < 6; d++) {
    const to = open(queue[k], d);
    if (to >= 0 && far[to] < 0) { far[to] = far[queue[k]] + 1; queue[end++] = to; }
  }
  const middle = (at: number): V3 => [at % nx, Math.floor(at / (nx * nz)), Math.floor(at / nx) % nz].map((n, i) => air.origin[i] + (n - pad + 0.5) * air.cell) as V3;
  return {
    reaches: (p: V3) => far[index(p)] >= 0,
    /** The farthest of the next `most` cells on the way from p that can be seen from it; the goal itself at the end. */
    next(p: V3, most = 16): V3 | undefined {
      let at = index(p), seen: V3 | undefined;
      if (far[at] < 0) return undefined;
      for (let n = 0; n < most && far[at] > 0; n++) {
        let to = -1;
        for (let d = 0; d < 6 && to < 0; d++) { const c = open(at, d); if (c >= 0 && far[c] === far[at] - 1) to = c; }
        at = to;
        const m = far[at] === 0 ? goal : middle(at);
        if (clearTo(air, p, m) === 1) seen = m;
        else if (!seen) return middle(at); // the cell beside: nothing stands between two cells that touch
        else break;
      }
      return seen ?? goal;
    },
  };
}

/** The corners of a free way from a to b through the cells, or undefined. The straight line when that is free. */
function wayRound(air: Airspace, a: V3, b: V3): V3[] | undefined {
  if (clearTo(air, a, b) === 1) return [a, b];
  // Cells one out from what is filled are kept free too where there is room, so that a flock fits: tried first.
  for (const margin of [1, 0]) {
    const pad = 4, [nx, ny, nz] = air.size.map(n => n + 2 * pad);
    const index = (p: V3) => [0, 1, 2].map(i => Math.max(0, Math.min(air.size[i] + 2 * pad - 1, cellOf(air, p, i as 0 | 1 | 2) + pad)));
    const id = (x: number, y: number, z: number) => x + nx * (z + nz * y);
    const shut = (x: number, y: number, z: number) => {
      for (let j = -margin; j <= margin; j++) for (let k = -margin; k <= margin; k++) for (let i = -margin; i <= margin; i++) {
        if (filledAt(air, x + i - pad, y + j - pad, z + k - pad)) return true;
      }
      return false;
    };
    const from = index(b), goal = id(...index(a) as V3); // from the far end, so that the way reads forward
    const before = new Int32Array(nx * ny * nz).fill(-1);
    let ring = [from], reached = false;
    before[id(...from as V3)] = id(...from as V3);
    while (ring.length && !reached) {
      const next: number[][] = [];
      for (const [x, y, z] of ring) for (const [i, j, k] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
        const [u, v, w] = [x + i, y + j, z + k];
        if (u < 0 || v < 0 || w < 0 || u >= nx || v >= ny || w >= nz || before[id(u, v, w)] >= 0) continue;
        const here = id(u, v, w);
        if (here !== goal && shut(u, v, w)) continue;
        before[here] = id(x, y, z);
        if (here === goal) reached = true;
        next.push([u, v, w]);
      }
      ring = next;
    }
    if (!reached) continue;
    const cells: V3[] = [a];
    for (let at = before[goal]; ; at = before[at]) {
      const y = Math.floor(at / (nx * nz)), z = Math.floor(at / nx) % nz;
      cells.push([at % nx, y, z].map((n, i) => air.origin[i] + (n - pad + 0.5) * air.cell) as V3);
      if (before[at] === at) break;
    }
    cells.push(b);
    // Drop every corner the next one can be seen past.
    const way = [a];
    for (let k = 0; k < cells.length - 1;) {
      let far = cells.length - 1;
      while (far > k + 1 && clearTo(air, cells[k], cells[far]) < 1) far--;
      way.push(cells[far]);
      k = far;
    }
    return way;
  }
  return undefined;
}

/** Round a way's corners, keeping only the rounding that stays in free air. */
function rounded(way: V3[], air?: Airspace): V3[] {
  for (let pass = 0; pass < 3; pass++) {
    const next: V3[] = [way[0]];
    for (let k = 1; k < way.length - 1; k++) {
      const a = mad(way[k], sub(way[k - 1], way[k]), 0.25), b = mad(way[k], sub(way[k + 1], way[k]), 0.25);
      if (air && clearTo(air, a, b) < 1) next.push(way[k]);
      else next.push(a, b);
    }
    next.push(way[way.length - 1]);
    way = next;
  }
  return way;
}

/** steps x birds: positions and headings (x, y, z each) and bank (radians, a lean to the right positive). */
export type FlockTable = {
  design: string; seed: number; birds: number; steps: number;
  pos: Float32Array; dir: Float32Array; bank: Float32Array;
  leave: Float32Array; stand: Float32Array; // for each bird, the seconds it takes off and it has landed (Infinity: never)
  rest: { from: V3; to: V3 }[]; // where each starts and, if it lands, ends
};

/**
 * A few seconds of work for a murmuration of a minute: build it once for a film, not in every render tab. It stops, naming
 * the piece, when the place does not allow the flight: no way there, no room, or a bird that stays in the air on one spot
 * or has not landed.
 */
export function flockTable(name: string, input: FlockInput, air?: Airspace): FlockTable {
  const stop = (why: string): never => { throw new Error(`graphic "${name}": ${why}`); };
  const { design, seed, seconds } = input;
  if (!Object.hasOwn(DESIGNS, design)) stop(`no design "${design}" for flock; try: ${FLOCK_DESIGN_IDS.join(", ")}`);
  const D = DESIGNS[design], birds = input.count ?? D.count;
  if (!Number.isInteger(birds) || birds < 1 || birds > MAX_BIRDS) stop(`count must be a whole number from 1 to ${MAX_BIRDS}`);
  if (!(seconds > 0 && seconds <= MAX_SECONDS)) stop(`it must fly for over 0 and at most ${MAX_SECONDS} seconds`);
  const point = (field: string, p: V3): V3 => Array.isArray(p) && p.length === 3 && p.every(v => Number.isFinite(v)) ? p.map(micro) as V3 : stop(`its ${field} must be a point`);
  if (!input.ledge?.length) stop("its ledge needs at least one point");
  const ledge = input.ledge.map(p => point("ledge", p)), through = point("through point", input.through), to = point("to", input.to);
  const said = (p: V3) => `(${p.map(v => v.toFixed(2)).join(", ")})`;
  const random = (bird: number, salt: number) => portalHash((Math.imul(seed, 0x9e3779b1) + bird) | 0, salt);
  const over = (p: V3): V3 => [p[0], p[1] + PERCH_AIR, p[2]];

  const middle = ledge.reduce((sum, p) => mad(sum, p, 1 / ledge.length), [0, 0, 0] as V3);
  let landing = over(to);
  if (air) {
    if (inFilled(air, through)) stop(`its through point ${said(through)} is inside the scan: move it into free air`);
    if (inFilled(air, landing)) stop(`it cannot ${D.perches ? "land" : "land or circle"} at ${said(to)}: the air over it is inside the scan`);
  }
  // For birds that do not land, a circle by the end: 32 corners, the first where they come in. In a tight place a smaller
  // one or a little higher or lower, on whichever side is free, but none that asks a sharper turn than they can fly.
  let circle: V3[] = [], radius = D.circle;
  if (D.circle) {
    const radii = [1, 0.8, 0.65, 0.5].map(k => k * D.circle).filter(r => r === D.circle || D.speed * D.speed / r <= 0.9 * D.accel);
    search: for (radius of radii) for (const lift of [0, 0.5, -0.5, 1, 1.5]) {
      const from: V3 = [landing[0], landing[1] + lift, landing[2]];
      if (air && lift && (inFilled(air, from) || clearTo(air, landing, from) < 1)) continue;
      for (let side = 0; side < 16; side++) {
        const turned = Math.PI * side / 8, cx = -Math.cos(turned), cz = -Math.sin(turned);
        circle = Array.from({ length: 32 }, (_, k) => {
          const a = turned + 2 * Math.PI * k / 32;
          return [micro(from[0] + radius * (cx + Math.cos(a))), from[1], micro(from[2] + radius * (cz + Math.sin(a)))];
        });
        if (!air || circle.every((p, k) => clearTo(air, p, circle[(k + 1) % 32]) === 1)) { landing = from; break search; }
      }
      circle = [];
    }
    if (!circle.length) stop(`it cannot circle at ${said(to)}: no free circle of ${radius.toFixed(1)} m there. Move it into more open air, or higher`);
  }
  const home = air && waysTo(air, landing);
  /** Whether a bird can rise from here into the air the flock flies in. */
  const leaves = (p: V3) => !air || !inFilled(air, p) && home!.reaches(p);

  // Where each bird starts: spread along the ledge, on the parts of it that have free air over them.
  const starts: V3[] = [];
  if (D.perches) {
    const lengths = ledge.slice(1).map((p, k) => near(ledge[k], p)), whole = lengths.reduce((a, b) => a + b, 0);
    const holds = Math.floor(whole / PERCH_GAP + 1e-6) + 1;
    if (holds < birds) stop(`its ledge holds ${holds} birds and it needs ${birds}: give a longer ledge or a smaller count`);
    const along = (at: number): V3 => {
      let k = 0;
      while (k < lengths.length - 1 && at > lengths[k]) at -= lengths[k++];
      return lengths.length ? mad(ledge[k], sub(ledge[k + 1], ledge[k]), lengths[k] ? at / lengths[k] : 0) : ledge[0];
    };
    for (let b = 0; b < birds; b++) starts.push(along(birds === 1 ? whole / 2 : whole * b / (birds - 1)));
    if (starts.some(p => !leaves(over(p)))) {
      const free = Array.from({ length: holds }, (_, k) => along(k * PERCH_GAP)).filter(p => leaves(over(p)));
      if (free.length < birds && starts.every(p => !inFilled(air!, over(p)))) stop(`there is no free way from its ledge near ${said(middle)} to ${said(landing)}`);
      if (free.length < birds) stop(`it cannot take off: only ${free.length} of its ${birds} birds find a place on the ledge near ${said(middle)} with free air over it`);
      starts.splice(0, birds, ...starts.map((_, b) => free[birds === 1 ? free.length >> 1 : Math.floor((free.length - 1) * b / (birds - 1))]));
    }
  } else if (air && inFilled(air, ledge[0])) stop(`it cannot take off: ${said(ledge[0])} is inside the scan`);
  // The group gathers over the middle of the ledge, or, where that is inside something, over the bird nearest to it.
  const off = !D.perches ? ledge[0] : leaves(over(middle)) ? over(middle)
    : over(starts.reduce((a, b) => near(b, middle) < near(a, middle) ? b : a));
  // The way the group's middle flies.
  let way: V3[] = [off];
  for (const next of [through, landing]) {
    const leg = air ? wayRound(air, way[way.length - 1], next) : [way[way.length - 1], next];
    if (!leg) return stop(`there is no free way from ${said(way[way.length - 1])} to ${said(next)}`);
    way.push(...leg.slice(1));
  }
  way = rounded(way, air);
  const marks = [0];
  for (let k = 1; k < way.length; k++) marks.push(marks[k - 1] + near(way[k - 1], way[k]));
  const length = marks[marks.length - 1], arrive = length / D.speed;
  const around = 2 * Math.PI * radius;
  let mark = 1;
  const leader = (t: number): V3 => {
    const s = Math.max(0, t) * D.speed;
    if (s >= length) {
      if (!D.circle) return landing;
      const k = (s - length) / around * 32, i = Math.floor(k);
      return mad(circle[i % 32], sub(circle[(i + 1) % 32], circle[i % 32]), k - i);
    }
    while (mark > 1 && marks[mark - 1] > s) mark--;
    while (marks[mark] < s) mark++;
    return mad(way[mark - 1], sub(way[mark], way[mark - 1]), (s - marks[mark - 1]) / (marks[mark] - marks[mark - 1]));
  };

  // Each bird's own place in the group, and on the ground.
  const slots = Array.from({ length: birds }, (_, b): V3 => {
    // a ball, evenly filled, by its number: not a stack of random picks
    const u = 2 * (b + 0.5) / birds - 1, r = Math.cbrt((((b * 0.7548776662) % 1) + random(b, 1) * 0.15) % 1), a = 2.399963 * b, ring = Math.sqrt(1 - u * u);
    return [r * u, r * ring * Math.cos(a), r * ring * Math.sin(a)].map(micro) as V3;
  });
  const ground: V3[] = [];
  for (let k = 0; D.perches && ground.length < birds; k++) {
    if (k > 20 * birds) stop(`only ${ground.length} of its ${birds} birds find room to land round ${said(to)}`);
    const r = 0.45 * Math.sqrt(k + 0.3) * (1 + 0.1 * random(k, 2)), a = 2.399963 * k;
    const x = micro(to[0] + r * Math.cos(a)), z = micro(to[2] + r * Math.sin(a)), y = input.groundAt ? input.groundAt(x, z) : to[1];
    if (y === undefined || !Number.isFinite(y) || Math.abs(y - to[1]) > STEP_DOWN) continue;
    const spot: V3 = [x, micro(y), z];
    if (ground.some(p => near(p, spot) < PERCH_GAP)) continue;
    if (!air || clearTo(air, landing, over(spot)) === 1 && clearTo(air, over(spot), [x, y + Math.min(PERCH_AIR, air.cell), z]) === 1) ground.push(spot);
  }
  const leave = Float32Array.from({ length: birds }, (_, b) => D.perches ? D.leave * random(b, 3) : 0);
  const stand = new Float32Array(birds).fill(Infinity);
  const steps = Math.ceil(seconds * FLOCK_STEPS) + 1, dt = 1 / FLOCK_STEPS;
  const pos = new Float32Array(3 * steps * birds), dir = new Float32Array(3 * steps * birds), bank = new Float32Array(steps * birds);

  // The target of a bird in the group at time t: its slot about the leader, drifting, never beyond a wall as the leader sees it.
  const heading = (t: number): V3 => {
    const d = sub(leader(t + 0.25), leader(t - 0.25)), flat = Math.sqrt(d[0] * d[0] + d[2] * d[2]);
    return flat > 1e-6 ? [d[0] / flat, 0, d[2] / flat] : [1, 0, 0];
  };
  const phase = [4, 5, 6].map(salt => Float64Array.from({ length: birds }, (_, b) => random(b, salt)));
  const place = (b: number, t: number, at: V3, ahead: V3): V3 => {
    const drift = (salt: number) => D.stir * wave(t / D.stirS + phase[salt - 4][b]);
    const along = (slots[b][0] + 0.5 * drift(4)) * D.spread[0], across = (slots[b][1] + drift(5)) * D.spread[1], up = (slots[b][2] + drift(6)) * D.spread[2];
    const p: V3 = [at[0] + ahead[0] * along - ahead[2] * across, at[1] + up, at[2] + ahead[2] * along + ahead[0] * across];
    if (!air) return p;
    const free = clearTo(air, at, p);
    return free === 1 ? p : mad(at, sub(p, at), 0.8 * free);
  };

  const ahead0 = heading(0), P: V3[] = [], V: V3[] = [], F: V3[] = [], B = new Float64Array(birds);
  for (let b = 0; b < birds; b++) {
    let from = D.perches ? starts[b] : stored(place(b, 0, leader(0), ahead0));
    if (!D.perches && air && inFilled(air, from)) from = stored(leader(0));
    // The group's first shape: a bird with no room at its place takes the nearest free one of a widening ball.
    for (let k = 0; !D.perches && P.some(p => near(p, from) < KEEP + 0.05); k++) {
      if (k === 4000) stop(`only ${b} of its ${birds} birds find room round ${said(off)}: give a smaller count or more open air`);
      const u = 2 * ((k * 0.6180339887) % 1) - 1, r = micro(0.24 * Math.cbrt(k + 1)), a = 2.399963 * k, ring = Math.sqrt(1 - u * u);
      const p = stored(mad(leader(0), [ring * Math.cos(a), u, ring * Math.sin(a)].map(micro) as V3, r));
      if (!air || clearTo(air, leader(0), p) === 1) from = p;
    }
    P.push(stored(from));
    V.push(D.perches ? [0, 0, 0] : mad([0, 0, 0], ahead0, D.speed));
    F.push(ahead0);
  }
  const rest = P.map((from, b) => ({ from: [...from] as V3, to: ground[b] ?? to }));
  /** Within the bit of air over a place a bird stands on, where its own surface counts for nothing. */
  const at = (p: V3, spot: V3) => {
    const x = p[0] - spot[0], y = p[1] - spot[1], z = p[2] - spot[2];
    return y > -0.01 && y <= PERCH_AIR && x * x + z * z <= PERCH_ROUND * PERCH_ROUND;
  };
  /** Whether a bird may fly this step: through free air, or by the surface it left or lands on. */
  const allowed = (b: number, p: V3) => {
    if (!air) return true;
    const d = sub(p, P[b]), n = Math.max(1, Math.ceil(size(d) / (0.2 * air.cell)));
    for (let k = 1; k <= n; k++) {
      const q = k === n ? p : mad(P[b], d, k / n);
      if (inFilled(air, q) && !(D.perches && (at(q, rest[b].from) || at(q, rest[b].to)))) return false;
    }
    return true;
  };
  // Birds within 0.8 m of each other, by hashing them into cells of that size. Each pair once, always in the same order.
  // No bird flies over 0.27 m in a step, so any two that could come within KEEP in one are among them.
  const REACH = 0.8, BUCKETS = 4096, first = new Int32Array(BUCKETS), after = new Int32Array(birds), cell = new Int32Array(3 * birds);
  const bucket = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (BUCKETS - 1);
  const beside: number[][] = P.map(() => []);
  const pairs = (visit: (a: number, b: number) => void) => {
    first.fill(-1);
    for (let b = 0; b < birds; b++) for (let i = 0; i < 3; i++) cell[3 * b + i] = Math.floor(P[b][i] / REACH);
    for (let b = 0; b < birds; b++) {
      const x = cell[3 * b], y = cell[3 * b + 1], z = cell[3 * b + 2];
      for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) for (let k = z - 1; k <= z + 1; k++) {
        for (let a = first[bucket(i, j, k)]; a >= 0; a = after[a]) {
          if (cell[3 * a] === i && cell[3 * a + 1] === j && cell[3 * a + 2] === k) visit(a, b);
        }
      }
      const own = bucket(x, y, z);
      after[b] = first[own];
      first[own] = b;
    }
  };
  const moving = (b: number, t: number) => t >= leave[b] && t < stand[b];
  // Where each bird was when the step began. A bird moves only where it keeps KEEP from the whole of every neighbor's
  // step, those that have moved and those still to move, so staying where it is always keeps it too.
  const before: V3[] = P.map(p => p);
  const roomy = (b: number, p: V3) => {
    for (const a of beside[b]) {
      const ax = before[a][0] - before[b][0], ay = before[a][1] - before[b][1], az = before[a][2] - before[b][2];
      const x = P[a][0] - p[0] - ax, y = P[a][1] - p[1] - ay, z = P[a][2] - p[2] - az, long = x * x + y * y + z * z;
      const k = long > 0 ? Math.min(1, Math.max(0, -(ax * x + ay * y + az * z) / long)) : 0;
      const u = ax + k * x, v = ay + k * y, w = az + k * z;
      if (u * u + v * v + w * w < KEEP * KEEP) return false;
    }
    return true;
  };
  // A bird the group is out of sight of, or that is held by a corner: where it makes for, and until which step.
  const lost: { goal: V3; until: number; held: boolean }[] = P.map(() => ({ goal: to, until: -1, held: false }));
  const now = P.map((_, b) => place(b, 0, leader(0), ahead0));
  const anchor = P.map(p => p), since = new Float64Array(birds); // the spot a bird has been on, and since when

  for (let step = 0; step < steps; step++) {
    const t = step * dt;
    for (let b = 0; b < birds; b++) {
      pos.set(P[b], 3 * (step * birds + b));
      dir.set(F[b], 3 * (step * birds + b));
      bank[step * birds + b] = B[b];
      before[b] = P[b];
      beside[b].length = 0;
    }
    const push = P.map((): V3 => [0, 0, 0]), room = Math.min(D.apart, 0.6);
    pairs((a, b) => {
      const d = sub(P[b], P[a]), gap = size(d);
      if (gap > REACH) return;
      beside[a].push(b);
      beside[b].push(a);
      if (gap >= room || gap < 1e-6) return;
      const k = D.accel * (1 - gap / room) / gap;
      push[a] = mad(push[a], d, -k);
      push[b] = mad(push[b], d, k);
    });
    const t1 = (step + 1) * dt, next = leader(t1), aheadNext = heading(t1);
    for (let b = 0; b < birds; b++) {
      const slot = now[b];
      if (!D.perches || t1 < leave[b] + arrive) now[b] = place(b, t1, next, aheadNext);
      if (!moving(b, t)) { since[b] = t; continue; }
      const lands = D.perches && t - leave[b] >= arrive;
      let goal = slot, behind = false, straight = false;
      if (lands) { // over its spot first, then down on it; from the side when the air there is free
        const x = P[b][0] - ground[b][0], z = P[b][2] - ground[b][2], flat = Math.sqrt(x * x + z * z);
        const down = (high: number): V3 => [ground[b][0], ground[b][1] + high, ground[b][2]];
        goal = flat < 0.25 ? ground[b] : down(Math.min(PERCH_AIR, 0.6 * flat));
        straight = flat < 0.25;
        if (air && !straight && clearTo(air, P[b], goal) < 1) goal = down(PERCH_AIR);
      }
      if (air && !straight) {
        if (!leaves(P[b])) { // by its own surface: up from the ledge, or over the spot it lands on
          goal = D.perches ? over(at(P[b], rest[b].from) ? rest[b].from : ground[b]) : leader(t);
          behind = true;
        } else if (lost[b].held && lost[b].until >= step || clearTo(air, P[b], goal) < 1) {
          // Out of sight of it: along the group's own way when a bit of that can be seen, else round by the free cells.
          if (lost[b].until < step || clearTo(air, P[b], lost[b].goal) < 1 || near(P[b], lost[b].goal) < (lost[b].held ? 0.1 : 0.3)) {
            let seen: V3 | undefined;
            for (let back = D.perches ? Math.min(t, arrive) : t, n = 0; !lands && back > 0 && n < (D.perches ? 6 : 16) && !seen; back -= 0.25, n++) {
              const p = leader(back);
              if (near(p, P[b]) > 0.5 && clearTo(air, P[b], p) === 1) seen = p;
            }
            lost[b] = { goal: seen ?? home!.next(P[b]) ?? P[b], until: step + 12, held: false };
          }
          goal = lost[b].goal;
          behind = true;
        }
      }
      const follow: V3 = lands || behind ? [0, 0, 0] : mad([0, 0, 0], sub(now[b], goal), FLOCK_STEPS);
      const gap = sub(goal, P[b]), far = size(gap);
      let want = mad(follow, gap, lands ? 2.2 : behind ? 6 : 1.8);
      const limit = lands && !behind ? Math.max(0.6, Math.min(D.speed, 2.2 * far)) : behind ? D.speed : 1.7 * D.speed, asked = size(want);
      // Through a gap at a steady pace, however near the next corner is, and little moved by the others.
      if (asked > limit || behind && asked > 1e-6) want = mad([0, 0, 0], want, (behind ? Math.min(limit, Math.max(2, asked)) : limit) / asked);
      let a = mad(behind ? mad([0, 0, 0], push[b], 0.25) : push[b], sub(want, V[b]), lands || behind ? 7 : 4);
      const pull = size(a);
      if (pull > D.accel) a = mad([0, 0, 0], a, D.accel / pull);
      let v = mad(V[b], a, dt);
      const fast = size(v);
      if (fast > 1.7 * D.speed) v = mad([0, 0, 0], v, 1.7 * D.speed / fast);
      const p = stored(mad(P[b], v, dt));
      if (straight && far < 0.05 && roomy(b, stored(ground[b]))) { // down: it stands exactly on its spot
        P[b] = stored(ground[b]); V[b] = [0, 0, 0]; stand[b] = t; B[b] = 0;
        F[b] = [F[b][0], 0, F[b][2]];
        const flat = size(F[b]) || 1;
        F[b] = [F[b][0] / flat, 0, F[b][2] / flat];
        continue;
      }
      // Into something, or too near another bird: slide along it, a shorter step, or none.
      const half = stored(mad(P[b], v, 0.4 * dt));
      const tries: V3[] = [p, [p[0], P[b][1], p[2]], [p[0], p[1], P[b][2]], [P[b][0], p[1], p[2]], [P[b][0], p[1], P[b][2]], half];
      let free = tries.find(q => allowed(b, q) && roomy(b, q));
      if (!free) { // held by a corner: away from it, then on by the next cell alone
        const corner = air && home!.next(P[b], 1);
        if (corner) {
          lost[b] = { goal: corner, until: step + 15, held: true };
          const q = stored(mad(P[b], sub(corner, P[b]), Math.min(1, 2 * dt / Math.max(1e-6, near(corner, P[b])))));
          if (allowed(b, q) && roomy(b, q)) free = q;
        }
        free ??= P[b];
      }
      V[b] = free === p ? v : mad([0, 0, 0], sub(free, P[b]), FLOCK_STEPS);
      P[b] = free;
      if (near(P[b], anchor[b]) > 0.25) { anchor[b] = P[b]; since[b] = t; }
      else if (air && !straight && t - since[b] > 0.6 && !(lost[b].held && lost[b].until > step)) {
        // In a jam: a second or so somewhere else in sight, picked by its number and the step.
        for (let n = 0; n < 8; n++) {
          const away = mad(P[b], [0, 1, 2].map(i => 2 * portalHash((Math.imul(seed, 0x9e3779b1) + b) | 0, 100 + 24 * step + 3 * n + i) - 1) as V3, 1.5);
          if (near(away, P[b]) < 0.5 || clearTo(air, P[b], away) < 1) continue;
          lost[b] = { goal: away, until: step + 24, held: true };
          break;
        }
      }
      if (t - since[b] > STILL) stop(`a bird gets stuck in the air at ${said(P[b])}, ${t.toFixed(1)} s in: move its way (ledge, through point or landing) into more open air, or give a smaller count`);
      // It looks where it flies, turning toward it, and leans by the turn: a level turn at speed v and rate w needs w v / g.
      const speed = size(V[b]);
      if (speed > 0.5) {
        const turned = mad(F[b], V[b], 0.12 / speed), long = size(turned) || 1;
        F[b] = [turned[0] / long, turned[1] / long, turned[2] / long];
      }
      const flat = Math.sqrt(V[b][0] * V[b][0] + V[b][2] * V[b][2]);
      const side = flat > 0.5 ? (a[2] * V[b][0] - a[0] * V[b][2]) / flat : 0; // + to the right
      const lean = Math.max(-1, Math.min(1, side / GRAVITY / 1.7)) * MAX_BANK;
      B[b] += Math.max(-0.06, Math.min(0.06, 0.1 * (lean - B[b])));
    }
  }
  const landed = stand.reduce((n, s) => n + (s < Infinity ? 1 : 0), 0);
  if (D.perches && landed < birds && seconds >= D.leave + arrive + TIME_TO_LAND) {
    stop(`only ${landed} of its ${birds} birds have landed round ${said(to)} after ${seconds.toFixed(0)} s: land where there is more open ground`);
  }
  return { design, seed, birds, steps, pos, dir, bank, leave, stand, rest };
}

/** A bird `s` seconds after the flock's t0: read between two steps of the table. */
export function birdAt(table: FlockTable, bird: number, s: number): { pos: V3; dir: V3; bank: number } {
  const x = Math.min(table.steps - 1, Math.max(0, s * FLOCK_STEPS)), k = Math.min(table.steps - 2, Math.floor(x)), f = x - k;
  const i = k * table.birds + bird, j = i + table.birds;
  const mix = (values: Float32Array): V3 => [0, 1, 2].map(c => values[3 * i + c] + (values[3 * j + c] - values[3 * i + c]) * f) as V3;
  const dir = mix(table.dir), long = size(dir) || 1;
  return { pos: mix(table.pos), dir: [dir[0] / long, dir[1] / long, dir[2] / long], bank: table.bank[i] + (table.bank[j] - table.bank[i]) * f };
}

/** A wing's angle over level, radians, `s` seconds after t0: from the time and the seed alone. 0 while the bird stands. */
export function wingAt(table: FlockTable, bird: number, s: number): number {
  const { beat, glide } = DESIGNS[table.design];
  if (s < table.leave[bird] && DESIGNS[table.design].perches || s >= table.stand[bird]) return 0;
  const random = (salt: number) => portalHash((Math.imul(table.seed, 0x9e3779b1) + bird) | 0, salt);
  // Bursts of beats and glides, four seconds or so to a round, each bird at its own.
  const round = 3.2 + 1.6 * random(7), u = s / round + random(8), part = u - Math.floor(u);
  const edge = Math.min(part, 1 - glide - part) * round / 0.25; // a quarter second to start and stop
  const strength = Math.min(1, Math.max(0, edge));
  return 0.12 + strength * 0.85 * Math.sin(2 * Math.PI * (beat * (0.92 + 0.16 * random(9)) * s + random(10)));
}

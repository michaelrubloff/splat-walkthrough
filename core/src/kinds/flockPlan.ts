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
const KEEP = 0.2; // m: birds nearer than this are moved apart
const PERCH_AIR = 0.75; // m: the air a bird needs over the place it stands on, and how far its own surface counts for nothing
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
  const d = sub(b, a), n = Math.max(1, Math.ceil(size(d) / (0.2 * air.cell)));
  for (let k = 1; k <= n; k++) if (inFilled(air, mad(a, d, k / n))) return (k - 1) / n;
  return 1;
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

  // Where each bird starts.
  const starts: V3[] = [];
  if (D.perches) {
    const lengths = ledge.slice(1).map((p, k) => near(ledge[k], p)), whole = lengths.reduce((a, b) => a + b, 0);
    const holds = Math.floor(whole / PERCH_GAP + 1e-6) + 1;
    if (holds < birds) stop(`its ledge holds ${holds} birds and it needs ${birds}: give a longer ledge or a smaller count`);
    for (let b = 0; b < birds; b++) {
      let at = birds === 1 ? whole / 2 : whole * b / (birds - 1), k = 0;
      while (k < lengths.length - 1 && at > lengths[k]) at -= lengths[k++];
      starts.push(lengths.length ? mad(ledge[k], sub(ledge[k + 1], ledge[k]), lengths[k] ? at / lengths[k] : 0) : ledge[0]);
    }
  }
  const middle = ledge.reduce((sum, p) => mad(sum, p, 1 / ledge.length), [0, 0, 0] as V3);
  const off = D.perches ? over(middle) : ledge[0], landing = over(to);
  if (air) {
    for (const p of D.perches ? starts.map(over) : [off]) if (inFilled(air, p)) stop(`it cannot take off: ${said(p)} is inside the scan`);
    if (inFilled(air, through)) stop(`its through point ${said(through)} is inside the scan: move it into free air`);
    if (inFilled(air, landing)) stop(`it cannot ${D.perches ? "land" : "land or circle"} at ${said(to)}: the air over it is inside the scan`);
  }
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
  // A circle about the end for birds that do not land, entered from the way's end: 32 corners, rounded once.
  const circle: V3[] = Array.from({ length: 32 }, (_, k) => {
    const a = 2 * Math.PI * k / 32;
    return [micro(landing[0] + D.circle * (Math.cos(a) - 1)), landing[1], micro(landing[2] + D.circle * Math.sin(a))];
  });
  const around = 2 * Math.PI * D.circle;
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
    const spot: V3 = [micro(to[0] + r * Math.cos(a)), to[1], micro(to[2] + r * Math.sin(a))];
    if (!air || clearTo(air, landing, over(spot)) === 1) ground.push(spot);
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
  const place = (b: number, t: number, at: V3, ahead: V3): V3 => {
    const drift = (salt: number) => D.stir * wave(t / D.stirS + random(b, salt));
    const along = (slots[b][0] + 0.5 * drift(4)) * D.spread[0], across = (slots[b][1] + drift(5)) * D.spread[1], up = (slots[b][2] + drift(6)) * D.spread[2];
    const p: V3 = [at[0] + ahead[0] * along - ahead[2] * across, at[1] + up, at[2] + ahead[2] * along + ahead[0] * across];
    if (!air) return p;
    const free = clearTo(air, at, p);
    return free === 1 ? p : mad(at, sub(p, at), 0.8 * free);
  };

  const ahead0 = heading(0), P: V3[] = [], V: V3[] = [], F: V3[] = [], B = new Float64Array(birds);
  for (let b = 0; b < birds; b++) {
    P.push(stored(D.perches ? starts[b] : place(b, 0, leader(0), ahead0)));
    V.push(D.perches ? [0, 0, 0] : mad([0, 0, 0], ahead0, D.speed));
    F.push(ahead0);
  }
  const rest = P.map((from, b) => ({ from: [...from] as V3, to: ground[b] ?? to }));
  // Whether a bird may be here: free air, or the surface it left or lands on.
  const allowed = (b: number, p: V3) => !air || !inFilled(air, p) || near(p, rest[b].from) <= PERCH_AIR || (D.perches && near(p, rest[b].to) <= PERCH_AIR);
  /** Birds within 0.6 m of each other, by hashing them into cells of that size. Each pair once, always in the same order. */
  const BUCKETS = 4096, first = new Int32Array(BUCKETS), after = new Int32Array(birds), cell = new Int32Array(3 * birds);
  const bucket = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (BUCKETS - 1);
  const pairs = (visit: (a: number, b: number) => void) => {
    first.fill(-1);
    for (let b = 0; b < birds; b++) for (let i = 0; i < 3; i++) cell[3 * b + i] = Math.floor(P[b][i] / 0.6);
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
  if (!D.perches) separate(0); // the group's first shape, spaced before the first step

  /** Move birds that are too near each other apart, half each; one that stands does not move. */
  function separate(t: number) {
    for (let pass = 0; pass < 24; pass++) {
      let touched = false;
      pairs((a, b) => {
        const d = sub(P[b], P[a]), gap = size(d);
        if (gap >= KEEP) return;
        const free = [moving(a, t) || !D.perches, moving(b, t) || !D.perches];
        if (!free[0] && !free[1]) return;
        const n: V3 = gap > 1e-6 ? [d[0] / gap, d[1] / gap, d[2] / gap] : [0, 1, 0];
        // Straight apart; where the scan is in the way, up, down or to either side.
        const move = (bird: number, sign: number, by: number) => {
          const ways: V3[] = [[n[0] * sign, n[1] * sign, n[2] * sign], [0, sign, 0], [0, -sign, 0], [-n[2], 0, n[0]], [n[2], 0, -n[0]]];
          for (const way of ways) {
            const p = stored(mad(P[bird], way, by));
            if (allowed(bird, p)) { P[bird] = p; return true; }
          }
          return false;
        };
        const whole = KEEP - gap + 0.002, half = free[0] && free[1] ? whole / 2 : whole;
        if (free[0] && !move(a, -1, half) && free[1]) move(b, 1, half);
        if (free[1]) move(b, 1, half);
        touched = true;
      });
      if (!touched) return;
    }
  }

  for (let step = 0; step < steps; step++) {
    const t = step * dt;
    for (let b = 0; b < birds; b++) {
      pos.set(P[b], 3 * (step * birds + b));
      dir.set(F[b], 3 * (step * birds + b));
      bank[step * birds + b] = B[b];
    }
    const push = P.map((): V3 => [0, 0, 0]);
    pairs((a, b) => {
      const d = sub(P[b], P[a]), gap = size(d), want = Math.min(D.apart, 0.6);
      if (gap >= want || gap < 1e-6) return;
      const k = D.accel * (1 - gap / want) / gap;
      push[a] = mad(push[a], d, -k);
      push[b] = mad(push[b], d, k);
    });
    const at = leader(t), ahead = heading(t), next = leader(t + dt), aheadNext = heading(t + dt);
    for (let b = 0; b < birds; b++) {
      if (!moving(b, t)) continue;
      const lands = D.perches && t - leave[b] >= arrive;
      let goal = lands ? ground[b] : place(b, t, at, ahead), behind = false;
      if (air && clearTo(air, P[b], lands ? over(goal) : goal) < 1) {
        // Left behind a corner: make for the last point of the way it can see, not for the group through the wall.
        for (let back = Math.min(t, arrive); back > 0; back -= 0.2) {
          const seen = leader(back);
          if (clearTo(air, P[b], seen) === 1) { goal = seen; behind = true; break; }
        }
      }
      const follow: V3 = lands || behind ? [0, 0, 0] : mad([0, 0, 0], sub(place(b, t + dt, next, aheadNext), goal), FLOCK_STEPS);
      const gap = sub(goal, P[b]), far = size(gap);
      let want = mad(follow, gap, lands ? 2.2 : behind ? 6 : 1.8);
      const limit = lands && !behind ? Math.max(0.6, Math.min(D.speed, 2.2 * far)) : 1.7 * D.speed, asked = size(want);
      if (asked > limit) want = mad([0, 0, 0], want, limit / asked);
      let a = mad(push[b], sub(want, V[b]), lands ? 7 : 4);
      const pull = size(a);
      if (pull > D.accel) a = mad([0, 0, 0], a, D.accel / pull);
      const v = mad(V[b], a, dt), p = stored(mad(P[b], v, dt));
      if (lands && !behind && far < 0.05) { // down: it stands exactly on its spot
        P[b] = stored(ground[b]); V[b] = [0, 0, 0]; stand[b] = t; B[b] = 0;
        F[b] = [F[b][0], 0, F[b][2]];
        const flat = size(F[b]) || 1;
        F[b] = [F[b][0] / flat, 0, F[b][2] / flat];
        continue;
      }
      // Into something: slide along it, or stop at it.
      const tries: V3[] = [p, [p[0], P[b][1], p[2]], [p[0], p[1], P[b][2]], [P[b][0], p[1], p[2]], [P[b][0], p[1], P[b][2]]];
      const free = tries.find(q => allowed(b, q)) ?? P[b];
      V[b] = free === p ? v : mad([0, 0, 0], sub(free, P[b]), FLOCK_STEPS);
      P[b] = free;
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
    separate(t);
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

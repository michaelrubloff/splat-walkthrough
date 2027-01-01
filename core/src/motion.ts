/**
 * Handheld phone-camera motion model (generic: the same in every project; the scene-specific blocking is in
 * src/blocking.ts, the room frame and blocking types in src/room.ts, the floor in src/floor.ts).
 *
 * Simulated at 240 Hz. Produces two camera orientations, like a real phone:
 *  - RAW:     the physical phone (body path + gait + hand wander + tremor + jolts)
 *  - VIRTUAL: what electronic image stabilization (EIS) outputs — a zero-phase
 *             low-pass of RAW, bounded by the stabilizer's crop margin.
 * The renderer images the scene through VIRTUAL, but motion blur and rolling
 * shutter come from RAW (EIS can re-aim a frame, it cannot un-blur it).
 *
 * World (src/scene.json): meters, up = +Y, the lowest floor at y = 0.
 * Pure + deterministic (seeded) so any frame can be rendered independently.
 */
import * as THREE from "three";
import { roomToWorld, type Anchor, type Glide, type Move } from "./room.ts";
import * as BLOCKING from "./blocking.ts";
import {
  BASE_SPEED,
  LENS_HFOV,
  LEANS,
  LOOKS,
  PATH,
  PUPIL_BOOST_MM,
  SUBJ,
  TURN_PEAK_DEG,
  type Target,
} from "./blocking.ts";
import { frameHFov, parseLensMode, parseShape, shapeSize, type LensMode, type Shape } from "./shape.ts";
import { floorAt, floorSlopeAhead } from "./floor.ts";
import { PORTALS, placesAlong } from "./places.ts";
import AF_JSON from "./generated/afdepth.json" with { type: "json" };
// explicit shape: a new fork's placeholder ({"depth": []}) would otherwise type the depth array as never[]
const AF = AF_JSON as { fps: number; frames: number; checksum: number; depth: number[] };

export const FPS = 30;
export const SR = 240;
// Output shape and lens conversion from src/blocking.ts (defaults: "16:9", "diagonal" for older projects).
const _blk = BLOCKING as { SHAPE?: unknown; LENS_MODE?: unknown; MOVE?: unknown; GLIDE?: Glide; RANDOM_DRAWS?: unknown };
const move = "MOVE" in _blk ? _blk.MOVE : "walk";
if (move !== "walk" && move !== "glide") throw new Error('MOVE must be "walk" or "glide"');
export const MOVE: Move = move;
const GLIDE: Glide = _blk.GLIDE ?? { speed: 0.8, height: 1.5, ease: 0 };
export const SHAPE: Shape = parseShape(_blk.SHAPE);
export const LENS_MODE: LensMode = parseLensMode(_blk.LENS_MODE);
export const FRAME_SIZE: [number, number] = shapeSize(SHAPE, "1080p");
export const FRAME_HFOV: number = frameHFov(LENS_HFOV, FRAME_SIZE[0], FRAME_SIZE[1], LENS_MODE);
// World (src/scene.json applied to the capture): meters, up = +Y, floor at y = 0.
export const FLOOR_Y = 0;
export const WORLD_UP = new THREE.Vector3(0, 1, 0);
const DEG = Math.PI / 180;

export { roomToWorld };
export const SUBJECTS = Object.entries(SUBJ).map(([name, p]) => ({ name, ...p }));

// Stopping: speed eases out to zero over BRAKE_S, v(τ) = v0·(1 − minJerk(τ)), so deceleration starts and ends at
// zero (about two shortening steps). Braking starts when the remaining distance equals v·BRAKE_S/2, the distance
// that profile covers. The older model braked at a constant 0.42 m/s² on a lagging speed loop, reached the stop
// still at ~0.3 m/s and froze there: a 2–4 m/s² halt at every stop, which a reviewer saw as "robotic" ([stops]).
const BRAKE_S = 1.8;
// Elsewhere the speed loop is acceleration-limited (0.6 m/s²) and jerk-limited, so setting off doesn't lurch.
const MAX_ACCEL = 0.6;
const MAX_JERK = 1.5; // m/s³
// Viewers read the lens height as the walker's eye height. 1.6 / 0.13 put the lens at a 1.50 m median, which a
// reviewer read as "sub five foot" ([height]). 1.70 / 0.06 (phone raised to film) puts it at about 1.67 m: an adult
// of about 5'10". Check with node scripts/camheight.mts.
// A walking shot may specify its nominal level lens height and easing per turn.
// Keep the exact previous floating point path for projects without overrides.
const framing = BLOCKING as { WALK_LENS_HEIGHT?: number; TURN_EASE?: number[]; STUDIO_STABILIZE?: boolean };
const PHONE_DROP = 0.06; // phone held just below the eyes...
const EYE_HEIGHT = framing.WALK_LENS_HEIGHT === undefined ? 1.7 : framing.WALK_LENS_HEIGHT + PHONE_DROP;
if (!(EYE_HEIGHT >= 1.5 && EYE_HEIGHT <= 1.9)) throw Error("Invalid walking lens height");
const PHONE_REACH = 0.32; // ...and out in front, so pans swing the lens in an arc
const WRIST = 0.2; // tilting pivots at the wrist/forearm, so the phone rises/drops with pitch
const CAM_H = EYE_HEIGHT - PHONE_DROP;
// Peak speed of a deliberate turn or tilt (minimum-jerk: peak = 1.875 × mean). The older model used 50°/s; a review
// found the side-to-side moves too fast, so every turn is capped at 30°/s ([turn-speed]). Who will watch sets it: a
// film that needs another cap says so in its blocking (TURN_PEAK_DEG, 30 unless there is a reason), never by
// editing this file.
const TURN_CAP: number = TURN_PEAK_DEG;
const PEAK_PAN = TURN_CAP * DEG;
const MAX_TURN_S = 8; // longest single turn (a 117° sweep needs ~7.3 s at 30°/s)

// ------------------------------------------------------------ randomness --
const SEED = 20261103;
const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
// A film made before RANDOM_DRAWS (src/blocking.ts) draws every value from one sequence, in order: three for each heel
// strike, one for each pivot step, then the hand's corrections. A step added or dropped shifts every later draw, so a
// local fix moves the whole film a little. Such films keep it, so that they still match their approved versions.
const rng = mulberry32(SEED);
const rand = (a: number, b: number) => a + (b - a) * rng();
// RANDOM_DRAWS = "per-event" (new films): each value comes from a generator of its own, seeded by a hash of the event
// (its kind, its simulation sample or the correction's number, and which of its values), in the same range as before.
// A fix then changes only the events it touches.
const randomDraws = _blk.RANDOM_DRAWS;
if (randomDraws !== undefined && randomDraws !== "per-event") throw new Error('RANDOM_DRAWS must be "per-event" or left out');
const PER_EVENT = randomDraws === "per-event";
const mix32 = (h: number) => {
  // murmur3's finalizer
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h ^ (h >>> 16);
};
const STRIKE = 1;
const PIVOT = 2;
const CORRECTION = 3;
const randAt = (stream: number, index: number, draw: number, a: number, b: number) =>
  a + (b - a) * mulberry32(mix32(mix32(mix32(SEED ^ stream) + index) + draw))();
// The values of one event in a per-event film: a walking heel strike or a pivot step at simulation sample i, and the
// operator's k-th correction (gap: seconds after the one before, or after the start for the first).
export const eventDraws = {
  strike: (i: number) => ({
    stepJit: randAt(STRIKE, i, 0, 0.95, 1.05),
    ampJit: randAt(STRIKE, i, 1, 0.85, 1.15),
    strength: randAt(STRIKE, i, 2, 0.8, 1.15),
  }),
  pivot: (i: number) => randAt(PIVOT, i, 0, 0.35, 0.5),
  correction: (k: number) => ({
    gap: k === 0 ? randAt(CORRECTION, 0, 0, 1.2, 2.2) : randAt(CORRECTION, k, 0, 2.2, 4.2),
    dur: randAt(CORRECTION, k, 1, 0.22, 0.38),
  }),
};

// 1D gradient noise + fBm (≈ 1/f spectrum, like real hand drift)
const makeNoise = (seed: number) => {
  const r = mulberry32(seed);
  const g = Array.from({ length: 1024 }, () => r() * 2 - 1);
  return (t: number) => {
    const i = Math.floor(t);
    const f = t - i;
    const a = g[i & 1023] * f;
    const b = g[(i + 1) & 1023] * (f - 1);
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    return (a + (b - a) * u) * 2.2;
  };
};
const fbm = (seed: number, octaves: number) => {
  const ns = Array.from({ length: octaves }, (_, k) => makeNoise(seed * 31 + k));
  return (t: number) => {
    let v = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (const n of ns) {
      v += n(t * freq) * amp;
      norm += amp;
      amp *= 0.55;
      freq *= 2.03;
    }
    return v / norm;
  };
};

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const minJerk = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (10 + t * (-15 + 6 * t));
};
const wrap = (a: number) => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

// ------------------------------------------------------------------ route --
const ROUTE_XZ = PATH.map((p) => roomToWorld(p.u, p.v));
export const ROUTE: [number, number][] = ROUTE_XZ;
const curve = new THREE.CatmullRomCurve3(
  ROUTE_XZ.map(([x, z]) => new THREE.Vector3(x, 0, z)),
  false,
  "centripetal",
);
// Match the waypoint arc lengths below when timing glide pass-throughs.
if (MOVE === "glide") curve.arcLengthDivisions = (PATH.length - 1) * 200;
export const ROUTE_LEN = curve.getLength();
const routePoint = (s: number) => curve.getPointAt(Math.min(1, Math.max(0, s / ROUTE_LEN)));
// arc length at each waypoint
const WP_S = (() => {
  const per = 200;
  const lens = curve.getLengths((PATH.length - 1) * per);
  return PATH.map((_, k) => lens[k * per]);
})();
const STOPS = PATH.map((p, k) => ({
  k, dwell: MOVE === "glide" && (k === 0 || k === PATH.length - 1) ? p.dwell ?? 0 : p.dwell,
})).filter((p) => p.dwell !== undefined) as {
  k: number;
  dwell: number;
}[];
const legSpeed = (s: number) => {
  for (let k = 1; k < PATH.length; k++) if (s < WP_S[k]) return PATH[k].speed ?? BASE_SPEED;
  return BASE_SPEED;
};

// ----------------------------------------------------------------- stairs --
// The floor along the route (src/floor.ts, 1 cm samples). Riser edges are jumps of more than 6 cm between samples
// (merged within 8 cm); edges less than STAIR_GAP apart form one flight. On a flight the footfalls are planned, not
// cadence-driven: each tread gets round(depth / STAIR_STRIDE) footfalls (at least one), evenly spaced, so no foot lands
// on an edge, plus one footfall half a stride before the first edge and after the last. The body rises or drops
// between footfalls (see baseY below).
const STAIR_STRIDE = 0.34; // m: one footfall on a 0.31-0.37 m tread, two on a 0.62-0.74 m deep tread
const STAIR_GAP = 1.6; // m: edges closer than this are one flight (a landing of up to about 1.4 m included)
// How the body moves between two footfalls at different heights: a blend of a minimum-jerk step (a person settling
// onto each tread) and a straight ramp (momentum carrying through). 0 would glide like a lift.
const STAIR_STEPPINESS = 0.6;
const ROUTE_DS = 0.01;
const N_ROUTE = Math.ceil(ROUTE_LEN / ROUTE_DS) + 1;
const routeFloor = new Float64Array(N_ROUTE);
// In a film of several places (src/places.ts) the floor is that of the place this part of the route is in: the place
// changes where the route passes through a portal's disc. One place: all zeros.
const routePts = Array.from({ length: N_ROUTE }, (_, k) => routePoint(k * ROUTE_DS));
// The walk clock can key a morph to a stop. Resolve its end after the route timing is known.
const morphCues = (BLOCKING.EFFECTS ?? []).filter(it => it.kind === "morph");
const morphPairs = new Set(morphCues.map(it => it.via));
let routePlace = placesAlong(routePts, [], morphPairs);
for (let k = 0; k < N_ROUTE; k++) {
  const p = routePts[k];
  routeFloor[k] = floorAt(p.x, p.z, routePlace[k]);
}
const routeIdx = (s: number) => Math.max(0, Math.min(N_ROUTE - 1, Math.round(s / ROUTE_DS)));
const floorAtS = (s: number) => routeFloor[routeIdx(s)];
const placeAtS = (s: number) => routePlace[routeIdx(s)];
// ------------------------------------------------------------- simulation --
// y = the height of the tread (or floor) the foot lands on
export type Step = { t: number; foot: -1 | 1; x: number; z: number; y: number; strength: number; pivot?: boolean };

const dt = 1 / SR;
const T: number[] = []; // time
const S: number[] = []; // distance along route
const V: number[] = []; // speed
const steps: Step[] = [];
const arr: number[] = []; // arrival time at each stop
const dep: number[] = []; // departure time from each stop
// per-sample head-relative gait offsets (body frame) and gait-driven rotations
const gUp: number[] = [];
const gLat: number[] = [];
const gFwd: number[] = [];
const gYaw: number[] = [];
const gRoll: number[] = [];
const walkAmt: number[] = [];

const glideBase: number[] = [];
let glideRouteAt: (t: number) => { s: number; base: number };
let glideSpeedAt: (t: number) => number;
function smoothRouteFloor(floors = routeFloor) {
  const floorSum = new Float64Array(N_ROUTE + 1);
  for (let k = 0; k < N_ROUTE; k++) floorSum[k + 1] = floorSum[k] + floors[k];
  const radius = Math.round(0.75 / ROUTE_DS);
  return floors.map((_, k) => {
    const lo = Math.max(0, k - radius);
    const hi = Math.min(N_ROUTE - 1, k + radius);
    return (floorSum[hi + 1] - floorSum[lo]) / (hi + 1 - lo);
  });
}
let smoothFloor: Float64Array;
if (MOVE === "glide") {
  const { speed, height, ease } = GLIDE;
  if (!(Number.isFinite(speed) && speed > 0 && Number.isFinite(ease) && ease >= 0 && Number.isFinite(height)))
    throw new Error("glide: speed must be positive, ease nonnegative, and all settings finite");
  smoothFloor = smoothRouteFloor();
  const floorSmooth = (s: number) => {
    const k = Math.min(N_ROUTE - 2, Math.floor(s / ROUTE_DS));
    const u = (s - k * ROUTE_DS) / Math.min(ROUTE_DS, ROUTE_LEN - k * ROUTE_DS);
    return smoothFloor[k] + u * (smoothFloor[k + 1] - smoothFloor[k]);
  };
  // Split a 1 cm interval at a waypoint so its chord cannot skip a reversal.
  const samples = [...new Set([...routePts.map((_, k) => Math.min(k * ROUTE_DS, ROUTE_LEN)), ...WP_S])].sort((a, b) => a - b);
  const lengths = new Float64Array(samples.length);
  let previous = routePoint(0);
  previous.y = floorSmooth(0);
  for (let k = 1; k < samples.length; k++) {
    const p = routePoint(samples[k]);
    p.y = floorSmooth(samples[k]);
    lengths[k] = lengths[k - 1] + p.distanceTo(previous);
    previous = p;
  }
  const length = lengths[lengths.length - 1];
  const easeDistance = speed * ease;
  if (length < easeDistance)
    throw new Error(`glide: the route (${length.toFixed(3)} m) is shorter than its ease distance (${easeDistance.toFixed(3)} m)`);
  const travel = length / speed + ease;
  const start = STOPS[0].dwell;
  const end = start + travel;
  const duration = end + STOPS[STOPS.length - 1].dwell;
  // Integral of minJerk on [0,u]. The two ramps together cover speed * ease.
  const rampDistance = (u: number) => easeDistance * u ** 4 * (2.5 - 3 * u + u * u);
  const distanceAt = (t: number) => {
    if (t <= 0) return 0;
    if (t >= travel) return length;
    if (t < ease) return rampDistance(t / ease);
    if (travel - t < ease) return length - rampDistance((travel - t) / ease);
    return speed * (t - ease / 2);
  };
  for (const stop of STOPS) {
    if (stop.k === 0) { arr.push(0); dep.push(start); }
    else if (stop.k === PATH.length - 1) { arr.push(end); dep.push(duration); }
    else {
      const distance = lengths[samples.indexOf(WP_S[stop.k])];
      let lo = 0, hi = travel;
      for (let n = 0; n < 52; n++) {
        const mid = (lo + hi) / 2;
        if (distanceAt(mid) < distance) lo = mid;
        else hi = mid;
      }
      arr.push(start + hi);
      dep.push(start + hi);
    }
  }
  glideRouteAt = (t) => {
    const distance = distanceAt(t - start);
    let lo = 0, hi = lengths.length - 1;
    while (hi - lo > 1) {
      const mid = Math.floor((hi + lo) / 2);
      if (lengths[mid] <= distance) lo = mid;
      else hi = mid;
    }
    const span = lengths[hi] - lengths[lo];
    const u = span > 0 ? (distance - lengths[lo]) / span : 0;
    const s = samples[lo] + u * (samples[hi] - samples[lo]);
    return { s, base: floorSmooth(s) };
  };
  glideSpeedAt = (t) => {
    if (t < start || t >= end) return 0;
    return ease === 0 ? speed : speed * minJerk(Math.min(t - start, end - t) / ease);
  };
  for (let i = 0; i <= Math.ceil(duration * SR); i++) {
    const t = Math.min(i * dt, duration);
    const { s, base } = glideRouteAt(t);
    T.push(t);
    S.push(s);
    V.push(glideSpeedAt(t));
    glideBase.push(base);
    walkAmt.push(0);
  }
} else {
  let s = 0;
  let v = 0;
  let stop = 0; // index into STOPS: the stop we're at / heading to
  let dwellUntil = STOPS[0].dwell;
  arr.push(0);
  let standing = true;
  let acc = 0;
  let braking = false;
  let bT0 = 0;
  let bV0 = 0;
  let bDur = 1;
  for (let i = 0; ; i++) {
    const t = i * dt;
    if (standing) {
      v = 0;
      acc = 0;
      if (t >= dwellUntil) {
        dep.push(t);
        if (stop === STOPS.length - 1) break;
        standing = false;
        stop++;
      }
    } else {
      const sStop = WP_S[STOPS[stop].k];
      const remaining = sStop - s;
      if (!braking && v > 0.05 && remaining <= (v * BRAKE_S) / 2) {
        braking = true;
        bT0 = t;
        bV0 = v;
        bDur = (2 * remaining) / v; // ≈ BRAKE_S; lands exactly on the stop
      }
      let arrived = false;
      if (braking) {
        const tau = (t - bT0) / bDur;
        v = tau >= 1 ? 0 : bV0 * (1 - minJerk(tau));
        s = Math.min(sStop, s + v * dt);
        arrived = tau >= 1;
      } else {
        // acceleration- and jerk-limited speed control toward the leg's walking speed
        const aCmd = Math.max(-MAX_ACCEL, Math.min(MAX_ACCEL, (legSpeed(s) - v) * 2.2));
        acc += Math.max(-MAX_JERK * dt, Math.min(MAX_JERK * dt, aCmd - acc));
        v = Math.max(0, v + acc * dt);
        s = Math.min(sStop, s + v * dt);
        arrived = remaining < 0.005 && v < 0.05; // fallback for a leg too short to brake normally
      }
      if (arrived) {
        s = sStop;
        v = 0;
        braking = false;
        standing = true;
        arr.push(t);
        dwellUntil = t + STOPS[stop].dwell;
      }
    }

    T.push(t);
    S.push(s);
    V.push(v);
    if (t > 180) break;
  }
}
const N = T.length;
export const DURATION_S = T[N - 1];
export const DURATION_IN_FRAMES = Math.floor(DURATION_S * FPS);
const idxAt = (t: number) => Math.max(0, Math.min(N - 1, Math.round(t * SR)));
const anchorT = (a: Anchor, o: number) => (a[0] === "arr" ? arr[a[1]] : dep[a[1]]) + o;
// a moment keyed to the walk, as gaze keys are: for anything else timed against it (a portal's clock)
export const anchorTime = anchorT;

// Keep aiming at a stop until departure, or until arrival at the final stop.
// Between stops, interpolate the crossing on the simulated distance clock.
export const waypointPasses = PATH.map((point, k) => {
  const stop = STOPS.findIndex(stop => stop.k === k);
  let passedAt = (k === PATH.length - 1 ? arr[stop] : dep[stop]) ?? Infinity;
  if (stop < 0) {
    const after = S.findIndex(s => s > WP_S[k]);
    if (after > 0) {
      const u = (WP_S[k] - S[after - 1]) / (S[after] - S[after - 1]);
      passedAt = T[after - 1] + u * (T[after] - T[after - 1]);
    }
  }
  return { u: point.u, v: point.v, passedAt };
});

// Apply the same timed handoff to the ground underfoot. A stationary walker can
// change places without advancing even one sample along the floor plan.
const sampleAt = (t: number) => Math.max(0, Math.min(N, Math.ceil(t * SR)));
const morphWindows = morphCues.flatMap(c => {
  const pair = PORTALS[c.via], from = c.place ?? 0;
  if (!pair || !(pair.from === from && pair.to === c.to || pair.to === from && pair.from === c.to)) return [];
  const start = typeof c.at === "number" ? c.at : c.at?.a ? anchorT(c.at.a, c.at.o) : NaN;
  return [{ from, to: c.to, start: sampleAt(start), end: sampleAt(start + c.dur) }];
});
let bodyPlaces: Int32Array | undefined;
if (morphWindows.length) {
  bodyPlaces = placesAlong(S.map(s => routePoint(s)), morphWindows, morphPairs);
  const distanceIndex = (k: number) => k < N ? routeIdx(S[k]) : N_ROUTE;
  routePlace = placesAlong(routePts, morphWindows.map(m => ({
    ...m, start: distanceIndex(m.start), end: distanceIndex(m.end),
  })), morphPairs);
  routePts.forEach((p, k) => { routeFloor[k] = floorAt(p.x, p.z, routePlace[k]); });
  if (MOVE === "glide") {
    smoothFloor = smoothRouteFloor();
    // During a dwell both places have the same route distance. Choose the floor by time.
    const floors = new Map<number, Float64Array>();
    const sample = glideRouteAt!;
    glideRouteAt = t => {
      const frame = sample(t);
      const place = bodyPlaces![Math.min(N - 1, Math.max(0, Math.floor(t * SR)))];
      if (place === placeAtS(frame.s)) return frame;
      let floor = floors.get(place);
      if (!floor) {
        floor = smoothRouteFloor(Float64Array.from(routePts, p => floorAt(p.x, p.z, place)));
        floors.set(place, floor);
      }
      return { s: frame.s, base: floor[routeIdx(frame.s)] };
    };
    T.forEach((t, i) => { glideBase[i] = glideRouteAt(t).base; });
  }
}

const RISERS: number[] = [];
for (let k = 1; k < N_ROUTE; k++) {
  if (Math.abs(routeFloor[k] - routeFloor[k - 1]) <= 0.06) continue;
  const s = (k - 0.5) * ROUTE_DS;
  if (!RISERS.length || s - RISERS[RISERS.length - 1] > 0.08) RISERS.push(s);
}
// flights -> planned footfall positions (arc length)
const FLIGHTS: number[][] = [];
{
  let k = 0;
  while (k < RISERS.length) {
    const edges = [RISERS[k]];
    while (k + 1 < RISERS.length && RISERS[k + 1] - RISERS[k] < STAIR_GAP) edges.push(RISERS[++k]);
    k++;
    const f: number[] = [edges[0] - STAIR_STRIDE / 2];
    for (let j = 0; j + 1 < edges.length; j++) {
      const depth = edges[j + 1] - edges[j];
      const n = Math.max(1, Math.round(depth / STAIR_STRIDE));
      for (let m = 0; m < n; m++) f.push(edges[j] + (depth * (m + 0.5)) / n);
    }
    f.push(edges[edges.length - 1] + STAIR_STRIDE / 2);
    FLIGHTS.push(f);
  }
}
export const STAIR_FLIGHTS = FLIGHTS.map((f) => ({ from: f[0], to: f[f.length - 1], footfalls: f.length }));
// the planned footfall after arc length s, if s is on (or one stride before) a flight
const nextPlanned = (s: number): { at: number; prev: number } | null => {
  for (const f of FLIGHTS) {
    if (s < f[0] - STAIR_STRIDE || s >= f[f.length - 1]) continue;
    for (let j = 0; j < f.length; j++) if (f[j] > s) return { at: f[j], prev: j > 0 ? f[j - 1] : f[0] - STAIR_STRIDE };
  }
  return null;
};

if (MOVE === "walk") {
  let phase = 0.55; // first heel strike comes shortly after starting
  let foot: -1 | 1 = 1;
  let stepJit = 1;
  let ampJit = 1;
  for (let i = 0; i < N; i++) {
    const t = T[i], s = S[i], v = V[i], sPrev = S[Math.max(0, i - 1)];
    // gait: cadence rises with speed; a stationary person doesn't step. On a flight of stairs the footfalls are
    // planned (one per tread position), so the strike comes when the body reaches the next planned position.
    const w = smoothstep(0.04, 0.4, v);
    let cadence = v > 0.035 ? (1.15 + 0.8 * v) * stepJit : 0;
    const plan = v > 0.035 ? nextPlanned(sPrev) : null;
    let strike = false;
    let strikeAt = s;
    if (plan) {
      const span = Math.max(0.05, plan.at - plan.prev);
      cadence = v / span;
      phase = Math.min(0.999, Math.max(0, (s - plan.prev) / span));
      if (s >= plan.at) {
        strike = true;
        strikeAt = plan.at;
        phase = 0;
      }
    } else {
      phase += cadence * dt;
      if (phase >= 1) {
        phase -= 1;
        strike = true;
      }
    }
    if (strike) {
      foot = foot === 1 ? -1 : 1;
      const draw = PER_EVENT
        ? eventDraws.strike(i)
        : { stepJit: rand(0.95, 1.05), ampJit: rand(0.85, 1.15), strength: rand(0.8, 1.15) };
      stepJit = draw.stepJit;
      ampJit = draw.ampJit;
      const p = routePoint(strikeAt);
      const tan = curve.getTangentAt(Math.min(1, strikeAt / ROUTE_LEN));
      // on stairs the planned footfall is on the walking line itself: riser lines can cross the route at an angle (at
      // the foot of a curved flight), so a foot set to the side may not land on the tread the planner chose
      const half = plan ? 0 : 0.09;
      steps.push({
        t,
        foot,
        x: p.x - tan.z * half * foot,
        z: p.z + tan.x * half * foot,
        y: bodyPlaces ? floorAt(p.x, p.z, bodyPlaces[i]) : floorAtS(strikeAt),
        strength: w * draw.strength,
      });
    }
    const stepLen = cadence > 0 ? v / cadence : 0;
    // inverted-pendulum head path: lowest just after heel strike, highest mid-stance
    const vert = -0.5 * 0.045 * stepLen * ampJit * w * Math.cos(2 * Math.PI * (phase - 0.06));
    const lat = 0.013 * w * ampJit * foot * Math.sin(Math.PI * phase);
    const fwd = 0.004 * w * Math.sin(2 * Math.PI * phase);

    gUp.push(vert);
    gLat.push(lat);
    gFwd.push(fwd);
    gYaw.push(0.45 * DEG * w * foot * Math.sin(Math.PI * phase + 0.5)); // shoulder counter-rotation
    gRoll.push(0.55 * DEG * w * foot * Math.sin(Math.PI * phase)); // lean over stance foot
    walkAmt.push(w);
  }
}

// ------------------------------------------------------------- heading --
// Body heading: look ~2 m ahead along the route, smoothed (people round corners).
const followCrit = (src: Float64Array, wn: number) => {
  const out = new Float64Array(N);
  let x = src[0];
  let xv = 0;
  for (let i = 0; i < N; i++) {
    const acc = wn * wn * (src[i] - x) - 2 * wn * xv;
    xv += acc * dt;
    x += xv * dt;
    out[i] = x;
  }
  return out;
};
const PX = new Float64Array(N);
const PZ = new Float64Array(N);
for (let i = 0; i < N; i++) {
  const p = routePoint(S[i]);
  PX[i] = p.x;
  PZ[i] = p.z;
}
const heading = (() => {
  const raw = new Float64Array(N);
  let last = Math.atan2(ROUTE_XZ[1][1] - ROUTE_XZ[0][1], ROUTE_XZ[1][0] - ROUTE_XZ[0][0]);
  for (let i = 0; i < N; i++) {
    const ahead = routePoint(S[i] + 1.6);
    if (Math.hypot(ahead.x - PX[i], ahead.z - PZ[i]) > 0.25)
      last = last + wrap(Math.atan2(ahead.z - PZ[i], ahead.x - PX[i]) - last);
    raw[i] = last;
  }
  return followCrit(raw, 2.6);
})();

// ------------------------------------------------------------ body height --
// The level the body stands at. Between two footfalls it moves from the first one's tread height to the second's
// (a STAIR_STEPPINESS blend of a minimum-jerk step and a ramp); on a flat floor the footfalls are level, so this is just
// the floor. Pivot steps (turning on the spot, added below) don't change it. Blocking keeps stops off the stairs.
const baseY = new Float64Array(N);
if (MOVE === "glide") {
  baseY.set(glideBase);
} else {
  const st = steps.filter((x) => !x.pivot);
  let k = 0;
  let prevT = 0;
  let prevY = bodyPlaces ? floorAt(PX[0], PZ[0], bodyPlaces[0]) : floorAtS(S[0]);
  for (let i = 0; i < N; i++) {
    while (k < st.length && st[k].t <= T[i]) {
      prevT = st[k].t;
      prevY = st[k].y;
      k++;
    }
    // A morph can switch floors between footfalls, including while standing still.
    const place = bodyPlaces?.[i];
    const last = st[k - 1];
    const y0 = place !== undefined && place !== bodyPlaces![idxAt(prevT)]
      ? floorAt(last?.x ?? PX[0], last?.z ?? PZ[0], place) : prevY;
    if (k >= st.length) {
      baseY[i] = y0;
      continue;
    }
    const tau = Math.min(1, Math.max(0, (T[i] - prevT) / Math.max(1e-3, st[k].t - prevT)));
    const b = STAIR_STEPPINESS * minJerk(tau) + (1 - STAIR_STEPPINESS) * tau;
    const next = st[k];
    const y1 = place !== undefined && place !== bodyPlaces![idxAt(next.t)] ? floorAt(next.x, next.z, place) : next.y;
    baseY[i] = y0 + (y1 - y0) * b;
  }
}

// ------------------------------------------------------------------- gaze --
const targetDir = (target: Target, i: number): [number, number] => {
  // walking, look where you're going: a little down, and further down when descending stairs (half the slope ahead)
  if (target === "path")
    return [heading[i], -2 * DEG - 5 * DEG * walkAmt[i] + 0.5 * floorSlopeAhead(PX[i], PZ[i], heading[i], 2.4, bodyPlaces?.[i] ?? placeAtS(S[i]))];
  if (target === "pathLow") return [heading[i] + 6 * DEG, -24 * DEG];
  const g = SUBJ[target];
  const dist = Math.hypot(g.x - PX[i], g.z - PZ[i]);
  if (MOVE === "glide")
    return [Math.atan2(g.z - PZ[i], g.x - PX[i]), Math.atan2(g.y - (baseY[i] + GLIDE.height), dist)];
  return [Math.atan2(g.z - PZ[i], g.x - PX[i]), Math.atan2(g.y - (baseY[i] + CAM_H), Math.max(0.3, dist - PHONE_REACH))];
};
const keys = LOOKS.map((k) => ({ ...k, t: anchorT(k.a, k.o), d: k.dur ?? 0, ang: 0 }));
const blended = (i: number, upto: number): [number, number] => {
  let [y, p] = targetDir(keys[0].target, i);
  for (let j = 1; j < upto; j++) {
    const k = keys[j];
    // Both curves have zero end velocities and the same midpoint. The minimum
    // jerk peak (1.875 times mean) remains the upper bound throughout the mix.
    const t = (T[i] - k.t) / k.d;
    const ease = framing.TURN_EASE?.[j] ?? 1;
    if (!(ease >= 0 && ease <= 1)) throw Error("Turn ease must be between zero and one");
    const m = ease === 1 ? minJerk(t) : (1 - ease) * smoothstep(0, 1, t) + ease * minJerk(t);
    if (m <= 0) continue;
    const [ty, tp] = targetDir(k.target, i);
    y = y + wrap(ty - y) * m;
    p = p + (tp - p) * m;
  }
  return [y, p];
};
for (let j = 1; j < keys.length; j++) {
  const i = idxAt(keys[j].t);
  const [y0, p0] = blended(i, j);
  const [y1, p1] = targetDir(keys[j].target, i);
  const ang = Math.hypot(wrap(y1 - y0) * Math.cos(0.5 * (p0 + p1)), p1 - p0);
  keys[j].ang = ang;
  keys[j].d = Math.max(keys[j].d, Math.min(MAX_TURN_S, Math.max(0.8, (1.875 * ang) / PEAK_PAN)));
}
const intendedYaw = new Float64Array(N);
const intendedPitch = new Float64Array(N);
for (let i = 0; i < N; i++) {
  const [y, p] = blended(i, keys.length);
  intendedYaw[i] = i > 0 ? intendedYaw[i - 1] + wrap(y - intendedYaw[i - 1]) : y;
  intendedPitch[i] = p;
}
// Head/arm dynamics: slightly under-damped follow → turns overshoot a touch and settle.
const follow = (src: Float64Array, wn: number, zeta: number) => {
  const out = new Float64Array(N);
  let x = src[0];
  let xv = 0;
  for (let i = 0; i < N; i++) {
    const acc = wn * wn * (src[i] - x) - 2 * zeta * wn * xv;
    xv += acc * dt;
    x += xv * dt;
    out[i] = x;
  }
  return out;
};
const gazeYaw = follow(intendedYaw, 6.2, MOVE === "glide" ? 1 : 0.72);
const gazePitch = follow(intendedPitch, 5.5, MOVE === "glide" ? 1 : 0.8);

// ------------------------------------------------------- body + pivots --
// Walking, the body faces the way it's going. Standing, the head turns first and
// the feet follow with small pivot steps once the head is > ~35° off the body.
const bodyYaw = new Float64Array(N);
if (MOVE !== "glide") {
  // the clip opens standing, facing what is being filmed (the first look), not the way out
  let by = intendedYaw[0];
  let pivotFrom = 0;
  let pivotTo = 0;
  let pivotT = -1;
  let foot: -1 | 1 = 1;
  // Per-event: a stop's first pivot step is taken with the other foot from the last walking strike's, so a pivot added
  // or dropped at one stop leaves the feet at the others as they were. With one sequence the feet alternate all film.
  const strikes = steps.length; // so far steps holds the walking strikes, in time order
  let nextStrike = 0;
  for (let i = 0; i < N; i++) {
    const t = T[i];
    while (PER_EVENT && nextStrike < strikes && steps[nextStrike].t <= t) foot = steps[nextStrike++].foot;
    if (walkAmt[i] > 0.3) {
      by = by + wrap(heading[i] - by) * Math.min(1, 6 * dt);
      pivotT = -1;
    } else {
      if (pivotT >= 0) {
        const m = minJerk((t - pivotT) / 0.5);
        by = pivotFrom + (pivotTo - pivotFrom) * m;
        if (m >= 1) pivotT = -1;
      } else {
        const off = wrap(intendedYaw[i] - by);
        if (Math.abs(off) > 35 * DEG) {
          pivotFrom = by;
          pivotTo = by + off - Math.sign(off) * 8 * DEG;
          pivotT = t;
          foot = foot === 1 ? -1 : 1;
          const strength = PER_EVENT ? eventDraws.pivot(i) : rand(0.35, 0.5);
          steps.push({ t, foot, x: PX[i], z: PZ[i], y: baseY[i], strength, pivot: true });
        }
      }
    }
    bodyYaw[i] = by;
  }
  steps.sort((a, b) => a.t - b.t);
}
export const STEPS = steps;

// ----------------------------------------------------------- heel strikes --
// Each heel strike kicks the arm/phone, modeled as damped oscillators.
const osc = (impulses: { i: number; a: number }[], hz: number, zeta: number) => {
  const out = new Float64Array(N);
  const w0 = 2 * Math.PI * hz;
  let x = 0;
  let xv = 0;
  const byIdx = new Map<number, number>();
  for (const im of impulses) byIdx.set(im.i, (byIdx.get(im.i) ?? 0) + im.a);
  for (let i = 0; i < N; i++) {
    const kick = byIdx.get(i);
    if (kick) xv += kick * w0;
    const acc = -2 * zeta * w0 * xv - w0 * w0 * x;
    xv += acc * dt;
    x += xv * dt;
    out[i] = x;
  }
  return out;
};
const stepIdx = steps.map((st) => idxAt(st.t));
// Record-button taps: one at the very start (clip begins mid-settle), one before the end.
const tapStart = 0;
const tapEnd = N - Math.round(0.2 * SR);
const strikePitch = MOVE === "glide" ? [] : osc(
  [
    ...steps.map((st, k) => ({ i: stepIdx[k], a: -0.32 * DEG * st.strength })),
    { i: tapStart, a: -0.55 * DEG },
    { i: tapEnd, a: -0.7 * DEG },
  ],
  5.5,
  0.33,
);
const strikeRoll = MOVE === "glide" ? [] : osc(
  [
    ...steps.map((st, k) => ({ i: stepIdx[k], a: 0.14 * DEG * st.strength * st.foot })),
    { i: tapStart, a: 0.3 * DEG },
    { i: tapEnd, a: -0.38 * DEG },
  ],
  6.3,
  0.3,
);
const strikeUp = MOVE === "glide" ? [] : osc(
  steps.map((st, k) => ({ i: stepIdx[k], a: (st.pivot ? -0.004 : -0.0022) * st.strength })),
  4.2,
  0.45,
);

// ------------------------------------------------------- hand + operator --
const nYaw = fbm(11, 4);
const nPitch = fbm(12, 4);
const nRoll = fbm(13, 4);
const tYaw = fbm(21, 2);
const tPitch = fbm(22, 2);
const tRoll = fbm(23, 2);
const nPx = fbm(31, 3);
const nPy = fbm(32, 3);
const nPz = fbm(33, 3);
const swayL = fbm(41, 3);
const swayF = fbm(42, 3);

// Operator re-framing: every few seconds they nudge the phone back toward the subject,
// canceling part of the accumulated drift with a quick, minimum-jerk correction.
const corrections: { t: number; dy: number; dp: number; dur: number }[] = [];
if (MOVE !== "glide" && PER_EVENT) {
  // correction k depends only on k, so a longer film keeps the old ones
  let t = 0;
  for (let k = 0; ; k++) {
    const { gap, dur } = eventDraws.correction(k);
    t += gap;
    if (t >= DURATION_S) break;
    corrections.push({ t, dy: 0, dp: 0, dur });
  }
} else if (MOVE !== "glide") {
  let t = rand(1.2, 2.2);
  while (t < DURATION_S) {
    corrections.push({ t, dy: 0, dp: 0, dur: rand(0.22, 0.38) });
    t += rand(2.2, 4.2);
  }
}
const driftYaw = (t: number) => nYaw(t * 0.32) * 0.8 * DEG;
const driftPitch = (t: number) => nPitch(t * 0.3 + 7) * 0.65 * DEG;
for (const c of corrections) {
  // cancel ~55% of drift present at that moment (net of earlier corrections)
  let prevY = 0;
  let prevP = 0;
  for (const e of corrections) {
    if (e === c) break;
    prevY += e.dy;
    prevP += e.dp;
  }
  c.dy = -0.55 * (driftYaw(c.t) + prevY);
  c.dp = -0.55 * (driftPitch(c.t) + prevP);
}
const correctionAt = (t: number) => {
  let y = 0;
  let p = 0;
  for (const c of corrections) {
    const k = minJerk((t - c.t) / c.dur);
    y += c.dy * k;
    p += c.dp * k;
  }
  return [y, p];
};
const leanAt = (t: number) => {
  let f = 0;
  let s = 0;
  let d = 0;
  for (const l of LEANS) {
    const t0 = anchorT(l.a, l.o);
    const k = minJerk((t - t0) / l.inDur) * (1 - minJerk((t - t0 - l.inDur - l.hold) / l.outDur));
    f += l.fwd * k;
    s += (l.side ?? 0) * k;
    d += l.down * k;
  }
  return [f, s, d];
};

const rawYaw = new Float64Array(N);
const rawPitch = new Float64Array(N);
const rawRoll = new Float64Array(N);
const camX = new Float64Array(N);
const camY = new Float64Array(N);
const camZ = new Float64Array(N);
const glidePosition = (t: number, x: number, lensY: number, z: number, yaw: number) => {
  const [forward, side, down] = leanAt(t);
  const gx = Math.cos(yaw), gz = Math.sin(yaw);
  return new THREE.Vector3(x + gx * forward + gz * side, lensY - down, z + gz * forward - gx * side);
};
{
  for (let i = 0; i < N; i++) {
    const t = T[i];
    if (MOVE === "glide") {
      rawYaw[i] = gazeYaw[i];
      rawPitch[i] = gazePitch[i];
      const p = glidePosition(t, PX[i], baseY[i] + GLIDE.height, PZ[i], gazeYaw[i]);
      camX[i] = p.x;
      camY[i] = p.y;
      camZ[i] = p.z;
      continue;
    }
    const [cy, cp] = correctionAt(t);
    const breath = Math.sin(2 * Math.PI * 0.26 * t + 1.3);
    const still = 1 - walkAmt[i];
    // record is pressed with the phone tipped toward you; it comes up to frame the shot.
    // At the end it dips a touch as the thumb goes for the stop button.
    const handling = -7 * DEG * (1 - minJerk(t / 1.1)) - 3 * DEG * minJerk((t - (DURATION_S - 0.7)) / 0.6);
    rawYaw[i] = gazeYaw[i] + gYaw[i] + driftYaw(t) + cy + tYaw(t * 9.5) * 0.028 * DEG;
    rawPitch[i] =
      gazePitch[i] +
      handling +
      strikePitch[i] +
      driftPitch(t) +
      cp +
      breath * 0.07 * DEG +
      tPitch(t * 9.1) * 0.028 * DEG;
    rawRoll[i] =
      0.45 * DEG + // people rarely hold a phone perfectly level
      gRoll[i] +
      strikeRoll[i] +
      nRoll(t * 0.27 + 3) * 0.55 * DEG +
      tRoll(t * 8.7) * 0.022 * DEG;

    // head position: route + gait in the body frame, plus weight-shifting sway when standing
    const by = bodyYaw[i];
    const fx = Math.cos(by);
    const fz = Math.sin(by);
    const rx = -fz;
    const rz = fx;
    const sl = gLat[i] + still * swayL(t * 0.22) * 0.012;
    const sf = gFwd[i] + still * swayF(t * 0.18 + 5) * 0.008;
    const [lf, ls, ld] = leanAt(t);
    const gx = Math.cos(gazeYaw[i]);
    const gz = Math.sin(gazeYaw[i]);
    // screen-left of the gaze (up × forward, with up = +Y)
    const lx = gz;
    const lz = -gx;
    const up = EYE_HEIGHT + gUp[i] + strikeUp[i] + breath * 0.0015 + nPy(t * 0.5) * 0.004 - ld;
    const hx = PX[i] + rx * sl + fx * sf + gx * lf + lx * ls + nPx(t * 0.45) * 0.005;
    const hz = PZ[i] + rz * sl + fz * sf + gz * lf + lz * ls + nPz(t * 0.45) * 0.005;
    // phone held out in front of and below the eyes, aimed along the raw direction;
    // tilting pivots at the wrist, so looking down lowers the phone a little
    const cyw = Math.cos(rawYaw[i]);
    const syw = Math.sin(rawYaw[i]);
    const cp2 = Math.cos(rawPitch[i]);
    camX[i] = hx + cyw * (PHONE_REACH - WRIST) + cyw * cp2 * WRIST;
    camZ[i] = hz + syw * (PHONE_REACH - WRIST) + syw * cp2 * WRIST;
    const camUp = up - PHONE_DROP + Math.sin(rawPitch[i]) * WRIST;
    camY[i] = baseY[i] + camUp;
  }
}

// --------------------------------------------------------------------- EIS --
// Zero-phase (forward-backward) Butterworth low-pass: phones buffer frames and
// stabilize using future gyro samples, so the result has no lag.
const butterLP = (src: Float64Array, fc: number) => {
  const K = Math.tan((Math.PI * fc) / SR);
  const q = Math.SQRT1_2;
  const norm = 1 / (1 + K / q + K * K);
  const b0 = K * K * norm;
  const b1 = 2 * b0;
  const b2 = b0;
  const a1 = 2 * (K * K - 1) * norm;
  const a2 = (1 - K / q + K * K) * norm;
  const pass = (x: Float64Array) => {
    const y = new Float64Array(x.length);
    let x1 = x[0];
    let x2 = x[0];
    let y1 = x[0];
    let y2 = x[0];
    for (let i = 0; i < x.length; i++) {
      const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x[i];
      y2 = y1;
      y1 = v;
      y[i] = v;
    }
    return y;
  };
  const f = pass(src);
  if (framing.STUDIO_STABILIZE === true) {
    // The conventional reverse IIR has infinite support. Even a turn many
    // seconds later can alter the first frame by a few bits. New editable
    // walks buffer a fixed 1.8 s of future samples at each instant instead.
    // Use a sliding endpoint so there are no block boundaries or seams.
    const buffer = Math.round(1.8 * SR);
    const out = new Float64Array(f.length);
    for (let i = 0; i < f.length; i++) {
      const end = Math.min(i + buffer, f.length - 1);
      let x1 = f[end], x2 = x1, y1 = x1, y2 = x1;
      for (let j = end; j >= i; j--) {
        const v = b0 * f[j] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = f[j]; y2 = y1; y1 = v;
      }
      out[i] = y1;
    }
    return out;
  }
  f.reverse();
  const b = pass(f);
  b.reverse();
  return b;
};
const MARGIN = 3.2 * DEG; // stabilizer crop margin
const softClamp = (d: number) => MARGIN * Math.tanh(d / MARGIN);
const stab = (raw: Float64Array, fc: number) => {
  const lp = butterLP(raw, fc);
  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) out[i] = raw[i] - softClamp(raw[i] - lp[i]);
  return out;
};
const virtYaw = stab(rawYaw, 1.25);
const virtPitch = stab(rawPitch, 1.25);
const virtRoll = stab(rawRoll, 0.9);

// ------------------------------------------------------------ focus track --
// Renderer-independent: distance from the phone to the subject the gaze is settling on
// (the latest keyframe more than half-way through its turn). For a later depth-of-field /
// autofocus pass; "path" means nothing in particular, so focus rests at ~3 m.
const focusRaw = new Float64Array(N);
const settlingKey = new Int32Array(N);
for (let i = 0; i < N; i++) {
  let j = 0;
  for (let k = 1; k < keys.length; k++) if (minJerk((T[i] - keys[k].t) / keys[k].d) >= 0.5) j = k;
  settlingKey[i] = j;
  const tg = keys[j].target;
  if (tg === "path" || tg === "pathLow") {
    focusRaw[i] = tg === "path" ? 3.0 : 1.6;
  } else {
    const g = SUBJ[tg];
    focusRaw[i] = Math.hypot(g.x - camX[i], g.y - camY[i], g.z - camZ[i]);
  }
}
// Focus racks rather than snaps: a critically damped follow in dioptres (1/m), settling in about 0.7 s, like a
// phone's Cinematic-mode focus pull. With strong depth of field an instant change would show as a jump.
const critFollow = (src: ArrayLike<number>, wn: number) => {
  const out = new Float64Array(N);
  let x = src[0];
  let xv = 0;
  for (let i = 0; i < N; i++) {
    xv += (wn * wn * (src[i] - x) - 2 * wn * xv) * dt;
    x += xv * dt;
    out[i] = x;
  }
  return out;
};
// Continuous center autofocus, as a phone films. The older model focused on each look's subject point and only
// switched half-way through a turn, so the center was soft in ~22% of frames ([focus]). The target is
// the measured distance to what is at the center of the frame (tools/afdepth.py -> src/generated/afdepth.json):
// gaps (no hit within 30 m) are filled from their neighbors, a 0.3 s median removes things that only flick past
// the center (rail posts, door jambs), and the follow racks it like an autofocus (critically damped in dioptres).
// The file must match the current camera (frame count and pose checksum); otherwise focus falls back to the subject
// points, and FOCUS_SOURCE says so (export-timeline prints it).
const FOCUS_WN = 8;
const AF_MAX_M = 30; // tools/depthgrid.py MAXD
const camFrames = Math.floor(T[N - 1] * FPS);
const camAtFrame = (arr: ArrayLike<number>, f: number) => {
  const x = Math.min(N - 1.000001, (f / FPS) * SR);
  const i = Math.floor(x);
  return arr[i] + (arr[i + 1] - arr[i]) * (x - i);
};
let poseSum = 0;
for (let f = 0; f < camFrames; f++) poseSum += camAtFrame(camX, f) + camAtFrame(camY, f) + camAtFrame(camZ, f);
const afValid = AF.frames === camFrames && Math.abs(AF.checksum - poseSum) < 0.05;
export const FOCUS_SOURCE = afValid
  ? "center autofocus (src/generated/afdepth.json)"
  : `subject points: afdepth.json is stale (frames ${AF.frames} vs ${camFrames}, checksum ${AF.checksum} vs ${poseSum.toFixed(2)}); run tools/afdepth.py`;
const focusTarget = (() => {
  if (!afValid) return focusRaw;
  // tools/depthgrid.py MAXD (30 m) means no hit
  const d = AF.depth.map((x) => (x >= AF_MAX_M - 0.1 ? NaN : x));
  for (let i = 0; i < d.length; i++) {
    if (!Number.isNaN(d[i])) continue;
    let a = i - 1;
    let b = i + 1;
    while (a >= 0 && Number.isNaN(d[a])) a--;
    while (b < d.length && Number.isNaN(d[b])) b++;
    const va = a >= 0 ? d[a] : d[b];
    const vb = b < d.length ? d[b] : va;
    d[i] = a >= 0 && b < d.length ? va + ((vb - va) * (i - a)) / (b - a) : (va ?? 10);
  }
  const med = d.map((_, i) => {
    const w = d.slice(Math.max(0, i - 4), Math.min(d.length, i + 5)).sort((p, q) => p - q);
    return w[w.length >> 1];
  });
  // per-frame values -> the 240 Hz simulation grid (linear, held at the ends)
  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const x = Math.min(med.length - 1.000001, Math.max(0, T[i] * FPS));
    const k = Math.floor(x);
    out[i] = med[k] + (med[Math.min(k + 1, med.length - 1)] - med[k]) * (x - k);
  }
  return out;
})();
const focusDist = critFollow(
  Array.from(focusTarget, (d) => 1 / d),
  FOCUS_WN,
).map((dpt) => 1 / Math.max(dpt, 1e-3));

// ------------------------------------------------------------- lens (DOF) --
// Depth-of-field strength as the entrance-pupil diameter of the lens, in mm (see apertureFor in Walkthrough.tsx).
// A real phone is ~3.9 mm and iPhone Cinematic mode ~13 mm; reviewers asked for blur that viewers notice throughout
// ([dof-strength]), and more where a poorly captured background should melt into bokeh.
// Blur from a lens grows with D/f, so one fixed pupil blurs close-ups heavily and far subjects hardly at all (40 mm
// was strong on a subject at 0.9 m and invisible on one at 3.6 m). The pupil therefore scales
// with the focus distance, 40 mm per meter, kept to 35-130 mm: about the same background blur at any distance.
// Per-subject boosts (PUPIL_BOOST_MM, by look target; scene-specific) raise the target. The pupil eases toward one combined target (critically damped,
// ~1 s), so moving onto a boosted subject opens it smoothly instead of dipping first.
const PUPIL_PER_M = 40;
const PUPIL_MIN_MM = 35;
const PUPIL_MAX_MM = 130;
const pupilMm = critFollow(
  Array.from(focusTarget, (f, i) =>
    Math.max(
      PUPIL_BOOST_MM[keys[settlingKey[i]].target] ?? 0,
      Math.min(PUPIL_MAX_MM, Math.max(PUPIL_MIN_MM, PUPIL_PER_M * f)),
    ),
  ),
  4,
);

// --------------------------------------------------------------- sampling --
const lerpArr = (arr: ArrayLike<number>, t: number) => {
  const f = Math.max(0, Math.min(N - 1.000001, t * SR));
  const i = Math.floor(f);
  const a = f - i;
  return arr[i] * (1 - a) + arr[i + 1] * a;
};

const tmpCam = new THREE.PerspectiveCamera();
export const quatFromYPR = (yaw: number, pitch: number, roll: number, out = new THREE.Quaternion()) => {
  const dir = new THREE.Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
  tmpCam.position.set(0, 0, 0);
  tmpCam.up.copy(WORLD_UP);
  tmpCam.lookAt(dir);
  tmpCam.rotateZ(roll);
  return out.copy(tmpCam.quaternion);
};

// The glide clock follows the lens at its configured height, before authored leans.
export const glidePathPositionAt = (t: number) => {
  const { s, base } = glideRouteAt(t);
  const p = routePoint(s);
  p.y = base + GLIDE.height;
  return p;
};

export const camPositionAt = (t: number) => {
  if (MOVE === "glide") {
    const time = Math.max(0, Math.min(DURATION_S, t));
    const p = glidePathPositionAt(time);
    return glidePosition(time, p.x, p.y, p.z, lerpArr(gazeYaw, time));
  }
  return new THREE.Vector3(lerpArr(camX, t), lerpArr(camY, t), lerpArr(camZ, t));
};
export const rawQuatAt = (t: number) => quatFromYPR(lerpArr(rawYaw, t), lerpArr(rawPitch, t), lerpArr(rawRoll, t));
export const virtQuatAt = (t: number) =>
  quatFromYPR(lerpArr(virtYaw, t), lerpArr(virtPitch, t), lerpArr(virtRoll, t));
export const virtYawAt = (t: number) => lerpArr(virtYaw, t);
export const speedAt = (t: number) => MOVE === "glide" ? glideSpeedAt(t) : lerpArr(V, t);
// the place the walker's feet are in (src/places.ts placesAlong): 0 in a film of one place
export const bodyPlaceAt = (t: number) => bodyPlaces?.[Math.max(0, Math.min(N - 1, Math.floor(t * SR)))] ?? placeAtS(lerpArr(S, t));
// meters from the lens to what the phone is focused on, and the lens's entrance pupil in mm (depth of field)
export const focusAt = (t: number) => lerpArr(focusDist, t);
export const pupilAt = (t: number) => lerpArr(pupilMm, t);

// Export for QA/audio tooling (scripts/export-timeline.mts)
export const timelineForTools = () => ({
  fps: FPS,
  sr: SR,
  durationS: DURATION_S,
  frames: DURATION_IN_FRAMES,
  routeLen: ROUTE_LEN,
  steps,
  stops: STOPS.map((s, k) => ({ wp: s.k, arr: arr[k], dep: dep[k] })),
  looks: keys.map((k) => ({ t: k.t, dur: k.d, target: k.target, angDeg: (k.ang * 180) / Math.PI })),
  perFrame: Array.from({ length: DURATION_IN_FRAMES }, (_, f) => {
    const t = f / FPS;
    return {
      t,
      x: lerpArr(camX, t),
      y: lerpArr(camY, t),
      z: lerpArr(camZ, t),
      yaw: lerpArr(virtYaw, t),
      pitch: lerpArr(virtPitch, t),
      rawYaw: lerpArr(rawYaw, t),
      rawPitch: lerpArr(rawPitch, t),
      rawRoll: lerpArr(rawRoll, t),
      virtRoll: lerpArr(virtRoll, t),
      speed: lerpArr(V, t),
      focus: lerpArr(focusDist, t),
      pupilMm: lerpArr(pupilMm, t),
      bx: lerpArr(PX, t), // body (route) position: the feet, not the phone
      bz: lerpArr(PZ, t),
      floor: floorAt(lerpArr(PX, t), lerpArr(PZ, t), bodyPlaceAt(t)), // the floor under the body
      base: lerpArr(baseY, t), // the level the body stands at (eases between footfalls on stairs)
    };
  }),
  taps: MOVE === "glide" ? [] : [0, tapEnd / SR],
  ...(MOVE === "glide" ? { move: MOVE, glide: GLIDE } : {}),
  shape: SHAPE,
  size: FRAME_SIZE,
  hfov: FRAME_HFOV, // effective horizontal field of view for this shape, degrees (src/shape.ts)
  lensFov: LENS_HFOV, // configured 16:9 lens angle, degrees (src/blocking.ts LENS_HFOV)
  lensMode: LENS_MODE,
  ...(TURN_CAP !== 30 ? { turnCap: TURN_CAP } : {}), // this film's turn cap, when it is not the usual 30
  subjects: SUBJECTS,
});

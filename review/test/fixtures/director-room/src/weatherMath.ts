import { shortSideScale } from "./shape.ts";
import { fxSmooth, weatherEnvelope, type FxItemOf } from "./fxMath.ts";
import type { FxDef } from "./track.ts";

// Tune in one place. Distances are in meters, colors and light are linear.
export const AIR = {
  // Fraction of distance-fog extinction removed under full cover, 0 to 1. Places
  // with open entries keep some fog indoors. Low mist is independent.
  coverThinning: 0.6,
  // Meters above a roof over which its air turns from covered to open. One march step climbs
  // less than this on rays up to about 50 degrees. Steeper rays may cross it in one step.
  roofFade: 3,
  // Least part of the summed distance that the sky's share is taken to hold. A smaller
  // difference is half-float rounding, and dividing by it throws the pixel to the horizon.
  skyShareFloor: 0.02,
  density: 0.24, tail: 0.12, tailHeight: 4, scaleDivisor: 3, initialHeight: 0.4, fade: 0.5,
  bankSize: 7, bankVariation: 0.45, bodySize: 2.5, bodyHeight: 1.2, bodyVariation: 0.4,
  cube: 64, seed: 0x53a19b7d, steps: 16, march: 40, stepPower: 1.6,
  // Past the march only the cover is read, in steps to the wall or to where a sky ray has its
  // fog, at least `farEnd` meters. One sample for all of it would draw the cover's edge upright.
  farSteps: 16, farEnd: 100, edgeRatio: 1.1,
  skyFraction: 0.6, fogStart: 0.04, fogPower: 1.15, blur: 2, skyDepth: 0.45, horizon: 0.04,
  fallback: 0.6, local: 0.1, shadeLow: 0.85, shadeHigh: 1.1, haloThreshold: 0.12,
  // Light around a pixel: two blurs, their deviations in reference pixels at 1080p,
  // on a grid with the same number of cells across the short side at every size.
  localSpread: 32, wideSpread: 128, wideShare: 0.55, glowCells: 64, glowTaps: 8,
  roadStart: 0.03, roadFull: 0.14,
} as const;

// The sensor's short-side rule. The offset is negative below 1080p.
export const blurLod = (width: number, height: number) =>
  Math.max(0, AIR.blur + Math.log2(shortSideScale(width, height)));

// The grid for the light around a pixel. Reading the top mips instead shows their few
// texels as blocks, and those fall in other places at another picture size. `lod` lets
// the taps across a cell cover it. Deviations are in cells. The wide blur runs on the
// local one, so it only adds the rest.
export function glowGrid(refW: number, refH: number, width: number, height: number) {
  const cell = Math.min(refW, refH) / AIR.glowCells;
  const scale = shortSideScale(width, height) / cell;
  return { width: Math.round(refW / cell), height: Math.round(refH / cell), lod: Math.max(0, Math.log2(cell / AIR.glowTaps)),
    local: AIR.localSpread * scale, wide: Math.sqrt(AIR.wideSpread ** 2 - AIR.localSpread ** 2) * scale };
}

/** One side of a normalized blur kernel, from the center out. */
export function gaussian(sigma: number) {
  const side = Array.from({ length: Math.ceil(3 * sigma) + 1 }, (_, i) => Math.exp(-((i / sigma) ** 2) / 2));
  const total = side.reduce((sum, v, i) => sum + (i ? 2 * v : v), 0);
  return side.map(v => v / total);
}

/** Openness at height y, from the openness of the ground below and the height of the roof over it. */
export const openAbove = (open: number, roof: number, y: number) =>
  open + (1 - open) * fxSmooth((y - roof) / AIR.roofFade);

export type Fog = FxItemOf<"fog">;
export type Weather = Fog & { t: number; weight: number };

export function weatherAt(def: FxDef, t: number): Weather | undefined {
  const ramp = (start: number, seconds: number) => fxSmooth((t - start) / seconds);
  for (const it of def.items) {
    if (it.kind !== "fog" || t <= it.t0 || t >= it.tClear + it.clearS || !(it.low || it.amount)) continue;
    const weight = weatherEnvelope(it.t0, it.grow, it.tClear, it.clearS, ramp, (up, down) => up * (1 - down));
    if (weight > 0) return { ...it, t, weight };
  }
}

type XYZ = [number, number, number];
export type Ray = { origin: XYZ; dir: XYZ; distance: number; floor?: (x: number, z: number) => number; open?: (x: number, z: number, y: number) => number };

let cube: Uint8Array | undefined;
export function noiseCube() {
  if (cube) return cube;
  const data = new Uint8Array(AIR.cube ** 3);
  let state: number = AIR.seed;
  for (let i = 0; i < data.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    data[i] = state >>> 24;
  }
  return cube = data;
}

// Trilinear, periodic at the same texel centers as the 3D texture.
function noise(x: number, y: number, z: number) {
  const data = noiseCube(), n = AIR.cube, mask = n - 1;
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const dx = x - i, dy = y - j, dz = z - k;
  const row = (b: number, c: number) => {
    const start = n * ((b & mask) + n * (c & mask));
    return data[start + (i & mask)] * (1 - dx) + data[start + ((i + 1) & mask)] * dx;
  };
  const slice = (c: number) => row(j, c) * (1 - dy) + row(j + 1, c) * dy;
  return ((1 - dz) * slice(k) + dz * slice(k + 1)) * (2 / 255) - 1;
}

export function mistSample(ray: Ray, w: Weather, d: number) {
  const x = ray.origin[0] + d * ray.dir[0], y = ray.origin[1] + d * ray.dir[1], z = ray.origin[2] + d * ray.dir[2];
  const drift = w.t * w.drift;
  return {
    height: Math.max(0, y - (ray.floor?.(x, z) ?? w.ground)),
    bank: noise(x / AIR.bankSize, 0, z / AIR.bankSize),
    body: noise((x - w.u[0] * drift) / AIR.bodySize, y / AIR.bodyHeight, (z - w.u[1] * drift) / AIR.bodySize),
  };
}

export const scaleHeight = (w: Weather) => w.top / AIR.scaleDivisor * (AIR.initialHeight + (1 - AIR.initialHeight) * w.weight);
export const fogDepth = (d: number, w: Weather) =>
  w.amount * w.weight * Math.max(0, d / w.reach - AIR.fogStart) ** AIR.fogPower;

// Integral of exp(-height / scale) between the endpoints, stable for either
// direction and for a horizontal ray. The floor beyond the march is locally level.
function meanDepth(a: number, b: number, length: number, scale: number) {
  const span = Math.abs(a - b) / scale;
  return length * Math.exp(-Math.min(a, b) / scale) * (span < 1e-4 ? 1 : -Math.expm1(-span) / span);
}

function mistDepth(ray: Ray, w: Weather, steps: number) {
  const H = scaleHeight(w), near = Math.min(ray.distance, AIR.march);
  let last = 0, sum = 0;
  for (let i = 1; i <= steps; i++) {
    const next = near * (i / steps) ** AIR.stepPower;
    const d = (next + last) / 2;
    const { height, bank, body } = mistSample(ray, w, d);
    const h = H * (1 + AIR.bankVariation * bank);
    const rho = (1 + AIR.bodyVariation * body) * Math.exp(-height / h) + AIR.tail * Math.exp(-height / (AIR.tailHeight * h));
    sum += (next - last) * rho * Math.min(1, d / AIR.fade);
    last = next;
  }
  const length = ray.distance - near;
  if (length > 0) {
    const a = mistSample(ray, w, near).height, b = Math.max(0, a + ray.dir[1] * length);
    sum += meanDepth(a, b, length, H) + AIR.tail * meanDepth(a, b, length, AIR.tailHeight * H);
  }
  return AIR.density * w.low * w.weight * sum;
}

export const mistOpacity = (ray: Ray, w: Weather, steps: number = AIR.steps) => 1 - Math.exp(-mistDepth(ray, w, steps));

/** The distance at which open fog reaches `depth`, for amount 1. */
export const fogReach = (depth: number, reach: number) => reach * (depth ** (1 / AIR.fogPower) + AIR.fogStart);

function columnFog(ray: Ray, w: Weather, total: number, thinning: number, end: number) {
  if (!thinning || !ray.open) return total;
  const [x, y, z] = ray.origin, [dx, dy, dz] = ray.dir, open = ray.open;
  const factor = (d: number) => 1 - thinning * (1 - open(x + dx * d, z + dz * d, y + dy * d));
  const near = Math.min(ray.distance, AIR.march);
  let last = 0, prior = 0, sum = 0;
  for (let i = 1; i <= AIR.steps; i++) {
    const next = near * (i / AIR.steps) ** AIR.stepPower;
    const path = Math.min(total, fogDepth(next, w));
    sum += (path - prior) * factor((last + next) / 2);
    prior = path;
    last = next;
  }
  if (end > near) for (let i = 1; i <= AIR.farSteps; i++) {
    const next = near + (end - near) * (i / AIR.farSteps) ** AIR.stepPower;
    const path = Math.min(total, fogDepth(next, w));
    sum += (path - prior) * factor((last + next) / 2);
    prior = path;
    last = next;
  }
  return sum + (total - prior) * factor(last);
}

export const opacity = (ray: Ray, w: Weather, thinning: number = AIR.coverThinning) =>
  1 - Math.exp(-mistDepth(ray, w, AIR.steps) - columnFog(ray, w, fogDepth(ray.distance, w), thinning, ray.distance));

// Uncovered upward rays have no wall. Continue the two mean columns to infinity.
export function skyOpacity(ray: Ray, w: Weather, thinning: number = AIR.coverThinning) {
  const sky = { ...ray, distance: AIR.march };
  const y = Math.max(0, ray.dir[1]), height = mistSample(sky, w, AIR.march).height;
  const H = scaleHeight(w), column = (h: number) => h * Math.exp(-height / h);
  const tail = AIR.density * w.low * w.weight * (column(H) + AIR.tail * column(H * AIR.tailHeight)) / Math.max(1e-6, y);
  const depth = AIR.skyDepth / (y + AIR.horizon);
  const fog = columnFog(sky, w, w.amount * w.weight * depth, thinning, Math.max(AIR.farEnd, fogReach(depth, w.reach)));
  return 1 - Math.exp(-mistDepth(sky, w, AIR.steps) - tail - fog);
}

/**
 * Weathering for graphics uses a multiplicative tint on albedo by default.
 * Dark fitted plates can also opt into a bounded layer of dry dust and oxide.
 *
 * The field is written once against a small `Ops` interface, so the shader (TSL nodes, gfxTreat.ts) and the tests
 * (plain numbers, here) evaluate the very same formula. Inputs are the face's uv (0..1, v up) and how far the surface
 * faces world-up (0..1). Wear gathers where real wear does: on the outer edge, around rivets along it, on the lower
 * part of a face and in drip lines running down from the edge, broken by coarse patches and fine grain, and it is
 * seeded. Together grime and rust darken luminance by at most DARK_CAP, and rust is a low-chroma oxide brown.
 */
import { rng } from "./gfxLook.ts";

export const GRIME_DARK = 0.2; // at full grime, the albedo is multiplied by 1 - GRIME_DARK
export const OXIDE = [0.96, 0.86, 0.74] as const; // multiplier at full rust: chroma 0.23, luminance 0.876
export const DARK_CAP = 0.3; // GRIME_DARK and OXIDE together: 0.8 * 0.876 = 0.70 of the luminance, at worst

export interface Ops<T> {
  c(n: number): T;
  add(a: T, b: T): T; sub(a: T, b: T): T; mul(a: T, b: T): T;
  min(a: T, b: T): T; max(a: T, b: T): T;
  abs(a: T): T; floor(a: T): T; fract(a: T): T; sin(a: T): T;
  /** smoothstep with literal edges, e0 < e1 */
  smooth(e0: number, e1: number, x: T): T;
}

export const numberOps: Ops<number> = {
  c: n => n,
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b,
  min: Math.min, max: Math.max,
  abs: Math.abs, floor: Math.floor, fract: a => a - Math.floor(a), sin: Math.sin,
  smooth: (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); },
};

export type WearAmounts<T> = { grime: T; rust: T; factor: [T, T, T]; depositRust?: T };

/**
 * Optional dry deposits on very dark fitted plates. Use linear albedo, before scene lighting.
 * Keep the ordinary tint on light lettering and midtones. Both deposit colors are below .12,
 * so even stacked treatments never push a black surface above the luminance budget.
 * The caller gates both the amounts and the tint for wrapped or unpainted geometry.
 */
export function plateWear<T>(ops: Ops<T>, rgb: readonly T[], tint: readonly T[], grime: T, rust: T): [T, T, T] {
  const { c, add, sub, mul, max, smooth } = ops;
  const luma = add(add(mul(rgb[0], c(.2126)), mul(rgb[1], c(.7152))), mul(rgb[2], c(.0722)));
  const dark = sub(c(1), smooth(.012, .16, luma));
  const deposit = mul(mul(dark, smooth(.18, .95, max(grime, rust))), c(.36));
  const dust = [.077, .068, .056], oxide = [.118, .062, .029];
  const channel = (i: number) => {
    const base = mul(rgb[i], tint[i]);
    const target = add(c(dust[i]), mul(rust, c(oxide[i] - dust[i])));
    return add(base, mul(deposit, sub(target, base)));
  };
  return [channel(0), channel(1), channel(2)];
}

/** Per-seed offsets of the three noise layers (coarse, fine, drips). */
export function wearOffsets(seed: number): number[] {
  const random = rng(seed);
  return [random() * 64, random() * 64, random() * 64];
}

export function wearField<T>(o: Ops<T>, u: T, v: T, up: T, seed: number, strength: { grime: number; rust: number }, rivets = true, deposit = false): WearAmounts<T> {
  const c = o.c, add = o.add, sub = o.sub, mul = o.mul;
  const [s1, s2, s3] = wearOffsets(seed);
  const clamp01 = (x: T) => o.min(c(1), o.max(c(0), x));
  const mixed = (a: T, b: T, t: T) => add(a, mul(sub(b, a), t));
  // A sine-free integer hash (Hoskins' hash12): only mul, add and fract on small values, so float32 on the GPU and
  // float64 in the tests agree to the last digit that matters. The seed shifts the lattice.
  const hash = (x: T, y: T, s: number) => {
    const a = o.fract(mul(add(x, c(s)), c(0.1031))), b = o.fract(mul(add(y, c(s * 0.37)), c(0.1031)));
    const d = add(add(mul(a, add(b, c(33.33))), mul(b, add(a, c(33.33)))), mul(a, add(a, c(33.33))));
    const a2 = add(a, d), b2 = add(b, d);
    return o.fract(mul(add(a2, b2), a2));
  };
  const noise = (x: T, y: T, s: number) => {
    const ix = o.floor(x), iy = o.floor(y), fx = o.fract(x), fy = o.fract(y);
    const ease = (f: T) => mul(mul(f, f), sub(c(3), mul(c(2), f)));
    const sx = ease(fx), sy = ease(fy), jx = add(ix, c(1)), jy = add(iy, c(1));
    return mixed(mixed(hash(ix, iy, s), hash(jx, iy, s), sx), mixed(hash(ix, jy, s), hash(jx, jy, s), sx), sy);
  };

  const edge = mul(o.max(o.abs(sub(u, c(0.5))), o.abs(sub(v, c(0.5)))), c(2)); // 0 at the middle, 1 at the border
  const edgeBand = o.smooth(0.8, 1, edge);
  const rimBand = o.smooth(0.62, 0.9, edge);
  const low = sub(c(1), o.smooth(0, 0.25, v)); // the bottom of the face
  const dripReach = sub(c(1), o.smooth(0, 0.3, v));
  const coarse = noise(mul(u, c(3.5)), mul(v, c(2.5)), s1);
  const patchy = o.smooth(0.35, 0.75, coarse);
  const fine = noise(mul(u, c(23)), mul(v, c(17)), s2);
  const grain = add(c(0.55), mul(fine, c(0.9)));
  const drip = mul(o.smooth(0.62, 0.9, noise(mul(u, c(28)), mul(v, c(1.2)), s3)), dripReach);
  const dust = mul(mul(o.smooth(0.6, 0.95, up), patchy), c(0.15));
  let patches = patchy;
  if (rivets) {
    const cellU = o.fract(mul(u, c(18))), cellV = o.fract(mul(v, c(9)));
    patches = sub(c(1), o.smooth(0.08, 0.2, o.max(o.abs(sub(cellU, c(0.5))), o.abs(sub(cellV, c(0.5))))));
  }

  const grimeRaw = add(add(add(mul(edgeBand, c(0.85)), mul(mul(low, add(c(0.4), mul(coarse, c(0.6)))), c(0.55))), mul(drip, c(0.8))), dust);
  const grime = mul(clamp01(mul(grimeRaw, grain)), c(strength.grime));
  const rustAt = (spots: T) => {
    const raw = add(add(mul(mul(edgeBand, patchy), c(0.8)), mul(mul(spots, rimBand), c(0.9))), mul(mul(drip, low), c(0.7)));
    return mul(clamp01(mul(raw, add(c(0.6), mul(fine, c(0.8))))), c(strength.rust));
  };
  const rust = rustAt(patches);

  const dark = sub(c(1), mul(grime, c(GRIME_DARK)));
  const factor = OXIDE.map(k => mul(dark, add(c(1), mul(rust, c(k - 1))))) as [T, T, T];
  // Keep the original rivets for tint and roughness. Dust follows irregular patches,
  // so lifting the darkest paint never lights up a grid of identical square dots.
  return deposit && rivets ? { grime, rust, factor, depositRust: rustAt(patchy) } : { grime, rust, factor };
}

/** The same formula at the GPU's float32 precision (every operation rounded), so tests see the shader's grain, not f64's. */
export const f32Ops: Ops<number> = {
  c: n => Math.fround(n),
  add: (a, b) => Math.fround(a + b), sub: (a, b) => Math.fround(a - b), mul: (a, b) => Math.fround(a * b),
  min: Math.min, max: Math.max, abs: Math.abs, floor: Math.floor,
  fract: a => Math.fround(a - Math.floor(a)), sin: a => Math.fround(Math.sin(a)),
  smooth: (e0, e1, x) => { const t = Math.min(1, Math.max(0, Math.fround((x - e0) / (e1 - e0)))); return Math.fround(t * t * (3 - 2 * t)); },
};

/** Geometry types whose uv wraps around a curved surface (tubes, bulbs, barrels): they have no plate edge or bottom. */
const WRAPPED = /^(Tube|Sphere|Cylinder|Lathe|Torus|Cone|Capsule|Circle)Geometry$/;

/** The part of a BufferGeometry the check reads (structural, so it needs no three import). */
export type UvGeometry = { type?: string; getAttribute(name: string): { itemSize: number; count: number; getX(i: number): number; getY(i: number): number } | undefined };

/**
 * Does this geometry's uv span a plate (0..1 both ways, flat-mapped)? Edge, bottom and drip wear are only meaningful
 * then; a curved-surface type, a missing uv, or a uv that covers a small corner gets no wear (neutral), not a seam.
 */
export function uvSpansPlate(g: UvGeometry): boolean {
  if (g.type && WRAPPED.test(g.type)) return false;
  const uv = g.getAttribute("uv");
  if (!uv || uv.itemSize !== 2 || uv.count < 4) return false;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  const tol = 0.01;
  return u0 >= -tol && v0 >= -tol && u1 <= 1 + tol && v1 <= 1 + tol && u1 - u0 >= 0.9 && v1 - v0 >= 0.9;
}

/** How much grime and rust each wear treatment brings (gfxTreat.ts applies the same, one after another). */
export const WEAR_STRENGTH = { grime: { grime: 1, rust: 0 }, neglected: { grime: 0.8, rust: 0 }, rust: { grime: 0, rust: 1 } } as const;

/**
 * The wear field of `treatments` over a face W x H px as canvas bytes (RGBA, row 0 the top, v up), for a plate drawn
 * without fitting to multiply onto its face: the shader's tint for a flat, upright plate. Undefined when nothing wears.
 */
export function wearTint(W: number, H: number, seed: number, treatments: readonly string[]): Uint8ClampedArray | undefined {
  const wears = treatments.filter((t): t is keyof typeof WEAR_STRENGTH => Object.prototype.hasOwnProperty.call(WEAR_STRENGTH, t));
  if (!wears.length) return undefined;
  const bytes = new Uint8ClampedArray(4 * W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W, v = 1 - (y + 0.5) / H, f = [1, 1, 1];
      for (const t of wears) wearField(numberOps, u, v, 0, seed, WEAR_STRENGTH[t]).factor.forEach((k, i) => { f[i] *= k; });
      const at = 4 * (y * W + x);
      bytes[at] = Math.round(f[0] * 255); bytes[at + 1] = Math.round(f[1] * 255); bytes[at + 2] = Math.round(f[2] * 255); bytes[at + 3] = 255;
    }
  }
  return bytes;
}

/** The same field as plain numbers: what the shader multiplies albedo by at this point of a face. */
export function wearAt(u: number, v: number, up: number, seed: number, which: { grime?: boolean | number; rust?: boolean | number } = {},
  ops: Ops<number> = numberOps) {
  return wearField(ops, u, v, up, seed, { grime: Number(which.grime ?? true), rust: Number(which.rust ?? true) });
}

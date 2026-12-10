/**
 * Weathering for graphics: grime and rust as a multiplicative tint on albedo, never paint over it.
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

export type WearAmounts<T> = { grime: T; rust: T; factor: [T, T, T] };

/** Per-seed offsets of the three noise layers (coarse, fine, drips). */
export function wearOffsets(seed: number): number[] {
  const random = rng(seed);
  return [random() * 64, random() * 64, random() * 64];
}

export function wearField<T>(o: Ops<T>, u: T, v: T, up: T, seed: number, strength: { grime: number; rust: number }): WearAmounts<T> {
  const c = o.c, add = o.add, sub = o.sub, mul = o.mul;
  const [s1, s2, s3] = wearOffsets(seed);
  const clamp01 = (x: T) => o.min(c(1), o.max(c(0), x));
  const mixed = (a: T, b: T, t: T) => add(a, mul(sub(b, a), t));
  const hash = (x: T, y: T, s: number) => o.fract(mul(o.sin(add(add(mul(x, c(127.1)), mul(y, c(311.7))), c(s * 74.7))), c(43758.5453)));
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
  const cellU = o.fract(mul(u, c(18))), cellV = o.fract(mul(v, c(9)));
  const rivet = sub(c(1), o.smooth(0.08, 0.2, o.max(o.abs(sub(cellU, c(0.5))), o.abs(sub(cellV, c(0.5))))));

  const grimeRaw = add(add(add(mul(edgeBand, c(0.85)), mul(mul(low, add(c(0.4), mul(coarse, c(0.6)))), c(0.55))), mul(drip, c(0.8))), dust);
  const grime = mul(clamp01(mul(grimeRaw, grain)), c(strength.grime));
  const rustRaw = add(add(mul(mul(edgeBand, patchy), c(0.8)), mul(mul(rivet, rimBand), c(0.9))), mul(mul(drip, low), c(0.7)));
  const rust = mul(clamp01(mul(rustRaw, add(c(0.6), mul(fine, c(0.8))))), c(strength.rust));

  const dark = sub(c(1), mul(grime, c(GRIME_DARK)));
  const factor = OXIDE.map(k => mul(dark, add(c(1), mul(rust, c(k - 1))))) as [T, T, T];
  return { grime, rust, factor };
}

/** The same field as plain numbers: what the shader multiplies albedo by at this point of a face. */
export function wearAt(u: number, v: number, up: number, seed: number, which: { grime?: boolean | number; rust?: boolean | number } = {}) {
  return wearField(numberOps, u, v, up, seed, { grime: Number(which.grime ?? true), rust: Number(which.rust ?? true) });
}

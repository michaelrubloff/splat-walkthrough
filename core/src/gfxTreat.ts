import type { Material } from "three/webgpu";
import type { Node } from "three/webgpu";
import { Mesh, type Object3D } from "three/webgpu";
import { abs, cameraPosition, dot, float, floor, fract, max, min, mix, normalWorld, positionWorld,
  sin, smoothstep, step, uniform, uv, vec3 } from "three/tsl";
import { fitSurfaces } from "./fitLight.ts";
import { FX_LUMA } from "./fxMath.ts";
import { rng } from "./gfxLook.ts";
import { type Ops, uvSpansPlate, wearField } from "./gfxWear.ts";
import type { Treatment } from "./themes.ts";

/** Choose without replacement so even short runs have a predictable dead count. */
export function deadMask(seed: number, count: number): boolean[] {
  const random = rng(seed);
  const mask = Array<boolean>(count).fill(false);
  // 12%, and at least one of any bank of three or more: a dead tube has to be there to be seen.
  let left = count >= 3 ? Math.max(1, Math.round(count * 0.12)) : 0;
  for (let i = 0; i < count; i++) {
    if (random() * (count - i) < left) { mask[i] = true; left--; }
  }
  return mask;
}

// The fourth draw follows the three noise offsets. Piece lights use the same phase as their emitting surfaces.
export function flickerPhase(seed: number): number {
  const random = rng(seed);
  random(); random(); random();
  return random() * Math.PI * 2;
}

/** What drained keeps of a colour's chroma (1 is untouched). */
export const DRAIN_KEEP = 0.4;

/** Brightness of a flickering light at time t: a deep, uneven stutter between about 0.24 and 1. */
export const flickerGain = (t: number, phase: number) => 0.62 + 0.38 * Math.sin(31 * t + phase) * Math.sin(13 * t + phase);

type N = Node<"float">;
const nodeOps: Ops<N> = {
  c: n => float(n),
  add: (a, b) => a.add(b), sub: (a, b) => a.sub(b), mul: (a, b) => a.mul(b),
  min: (a, b) => min(a, b), max: (a, b) => max(a, b),
  abs: a => abs(a), floor: a => floor(a), fract: a => fract(a), sin: a => sin(a),
  smooth: (e0, e1, x) => smoothstep(e0, e1, x),
};

/** How much grime and rust each wear treatment brings (rust never touches rustproof glass; see below). */
const WEAR_STRENGTH = { grime: { grime: 1, rust: 0 }, neglected: { grime: 0.8, rust: 0 }, rust: { grime: 0, rust: 1 } } as const;

/** Per material: 1 lets wear show, 0 makes it neutral. gateWear() closes it where the uv does not span a plate. */
const wearGates = new WeakMap<Material, ReturnType<typeof uniform<"float", number>>>();

/**
 * Check, once a piece is built, that each worn material sits only on geometry whose uv spans a plate (flat, 0..1).
 * Tubes, bulbs, barrels and meshes with no (or partial) uv get no wear instead of a seam-shaped or constant one.
 * A constant per film, so frames stay a pure function of film time. Returns the materials it neutralised.
 */
export function gateWear(roots: Object3D[]): Material[] {
  const shut = new Set<Material>();
  for (const root of roots) root.traverse(o => {
    if (!(o instanceof Mesh)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) if (wearGates.has(m) && !uvSpansPlate(o.geometry)) shut.add(m);
  });
  for (const m of shut) wearGates.get(m)!.value = 0;
  return [...shut];
}

export function applyTreatments(mat: Material, treatments: Treatment[], seed: number): void {
  if (!treatments.length) return;
  const s = fitSurfaces.get(mat);
  if (!s) throw new Error("graphic treatments require a fitted material");
  for (const treatment of treatments) {
    switch (treatment) {
      case "snowCap": {
        const cap = step(Math.cos(35 * Math.PI / 180), normalWorld.y);
        s.albedo = mix(s.albedo, vec3(1), cap);
        s.roughness = mix(s.roughness, 1, cap);
        s.metalness = s.metalness.mul(cap.oneMinus());
        break;
      }
      case "frost": {
        const view = cameraPosition.sub(positionWorld).normalize();
        const rim = dot(view, normalWorld).abs().oneMinus().pow(2);
        s.albedo = mix(s.albedo, vec3(0.84, 0.91, 0.98), rim);
        s.roughness = mix(s.roughness, 1, rim);
        break;
      }
      case "neglected":
      case "grime":
      case "rust": {
        // Grime and rust are one multiplicative tint (gfxWear.ts), edge-, bottom- and drip-weighted, never paint.
        if (treatment === "rust" && s.rustproof) break; // glass does not rust
        const strength = WEAR_STRENGTH[treatment];
        const q = uv();
        const w = wearField(nodeOps, q.x, q.y, smoothstep(0, 1, normalWorld.y), seed, strength);
        let gate = wearGates.get(mat);
        if (!gate) wearGates.set(mat, gate = uniform(1));
        const g = gate;
        const grime = strength.grime, rust = strength.rust;
        const tint = w.factor.map(f => mix(float(1), f, g)) as [N, N, N];
        w.grime = w.grime.mul(g); w.rust = w.rust.mul(g);
        s.albedo = s.albedo.mul(vec3(...tint));
        if (grime) s.roughness = mix(s.roughness, 1, w.grime);
        if (rust) {
          s.roughness = mix(s.roughness, 0.95, w.rust);
          s.metalness = s.metalness.mul(w.rust.oneMinus());
        }
        break;
      }
      case "flicker": {
        const phase = flickerPhase(seed);
        const flick = sin(s.clock.mul(31).add(phase)).mul(sin(s.clock.mul(13).add(phase)));
        s.emission = s.emission.mul(flick.mul(0.38).add(0.62));
        break;
      }
      case "deadBulbs":
        // Kinds with a bank of lights apply deadMask to individual elements.
        if (!s.elementMask && rng(seed)() < 0.12) s.emission = vec3(0);
        break;
      case "drained": {
        const drain = (c: typeof s.albedo) => mix(vec3(dot(c, vec3(...FX_LUMA))), c, DRAIN_KEEP);
        s.albedo = drain(s.albedo);
        s.emission = drain(s.emission);
        break;
      }
      case "festive":
        s.albedo = s.albedo.mul(vec3(1, 0.91, 0.8));
        break;
      case "pristine":
        s.roughness = float(0.18);
        break;
    }
  }
}

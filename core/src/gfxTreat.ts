import type { Material } from "three/webgpu";
import type { Node } from "three/webgpu";
import { BufferAttribute, type BufferGeometry, Mesh, type Object3D } from "three/webgpu";
import { abs, cameraPosition, dot, float, floor, fract, materialReference, max, min, mix, normalWorld, positionWorld,
  sin, smoothstep, step, uv, vec3 } from "three/tsl";
import { fitSurfaces } from "./fitLight.ts";
import { FX_LUMA } from "./fxMath.ts";
import { rng } from "./gfxLook.ts";
import { type Ops, plateWear, uvSpansPlate, WEAR_STRENGTH, wearField } from "./gfxWear.ts";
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

/**
 * Which of a bank's tubes fails under flicker (seeded): a live one, so a box keeps its light and one tube stutters.
 * Undefined when none is live.
 */
export function failingTube(dead: readonly boolean[], seed: number): number | undefined {
  const live = dead.flatMap((isDead, i) => isDead ? [] : [i]);
  const random = rng(Math.imul(seed ^ 0x2f6b, 0x9e3779b1) >>> 0); // spread: an LCG's first draw barely moves with the seed
  random();
  return live.length ? live[Math.floor(random() * live.length)] : undefined;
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


/**
 * A worn material's gate: its own `userData.wearGate`, read per drawn object (1 lets wear show, 0 makes it neutral).
 * A material and its twin without wear (gateWear) share one node graph and one program, and differ in this value only.
 */
const wearGates = new WeakMap<Material, N>();
const gateOf = (mat: Material): number | undefined => mat.userData.wearGate;

/** Each worn material's twin without wear, made once and shared by all the meshes that need it. */
const unworn = new WeakMap<Material, Material>();
function twinWithoutWear(mat: Material): Material {
  let twin = unworn.get(mat);
  if (!twin) {
    twin = mat.clone();
    twin.userData.wearGate = 0;
    const s = fitSurfaces.get(mat);
    if (s) {
      s.materials.push(twin as import("three/webgpu").NodeMaterial);
      fitSurfaces.set(twin, s);
    }
    unworn.set(mat, twin);
  }
  return twin;
}

/**
 * Gate wear per mesh, once a piece is built: a mesh whose uv spans a plate (flat, 0..1) keeps its worn material; any
 * other mesh (a tube, a bulb, a barrel, or no or partial uv) is given the material's twin without wear instead of a
 * seam-shaped or constant wear, and the plates that share the material keep theirs. A constant per film, so frames stay
 * a pure function of film time. Asked again, it changes nothing and says the same: the meshes that keep wear (`open`)
 * and the ones that go without (`shut`). Meshes with no worn material are in neither.
 */
export function gateWear(roots: Object3D[]): { open: Mesh[]; shut: Mesh[] } {
  const open: Mesh[] = [], shut: Mesh[] = [];
  for (const root of roots) root.traverse(o => {
    if (!(o instanceof Mesh)) return;
    const mats: Material[] = Array.isArray(o.material) ? o.material : [o.material];
    if (!mats.some(m => gateOf(m) !== undefined)) return;
    if (mats.some(m => gateOf(m) === 1) && uvSpansPlate(o.geometry)) { open.push(o); return; }
    const bare = mats.map(m => gateOf(m) === 1 ? twinWithoutWear(m) : m);
    o.material = Array.isArray(o.material) ? bare : bare[0];
    shut.push(o);
  });
  return { open, shut };
}

/**
 * Give a geometry a plate uv, so wear can find its edges and its bottom: its local x and y over its own bounds (0..1
 * both ways, v up), a flat projection onto the face. For a piece's plates whose own uv is missing or in meters (solids
 * built by hand, extruded outlines). Nothing reads it but wear, so an untreated piece draws as before.
 */
export function plateUv<G extends BufferGeometry>(g: G): G {
  const p = g.getAttribute("position");
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const sx = Math.max(x1 - x0, 1e-9), sy = Math.max(y1 - y0, 1e-9);
  const uvs = new Float32Array(2 * p.count);
  for (let i = 0; i < p.count; i++) { uvs[2 * i] = (p.getX(i) - x0) / sx; uvs[2 * i + 1] = (p.getY(i) - y0) / sy; }
  g.setAttribute("uv", new BufferAttribute(uvs, 2));
  return g;
}

export function applyTreatments(mat: Material, treatments: Treatment[], seed: number, wearRivets = true, darkWear = false): void {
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
        // The optional deposit and the original tint share the same edge, bottom and drip field.
        if (treatment === "rust" && s.rustproof) break; // glass does not rust
        const strength = WEAR_STRENGTH[treatment];
        const q = uv();
        const w = wearField(nodeOps, q.x, q.y, smoothstep(0, 1, normalWorld.y), seed, strength, wearRivets, darkWear);
        let gate = wearGates.get(mat);
        if (!gate) {
          mat.userData.wearGate = 1;
          wearGates.set(mat, gate = materialReference("userData.wearGate", "float") as unknown as N);
        }
        const g = gate;
        const grime = strength.grime, rust = strength.rust;
        const tint = w.factor.map(f => mix(float(1), f, g)) as [N, N, N];
        w.grime = w.grime.mul(g); w.rust = w.rust.mul(g);
        s.albedo = darkWear
          ? vec3(...plateWear(nodeOps, [s.albedo.x, s.albedo.y, s.albedo.z], tint, w.grime, w.depositRust?.mul(g) ?? w.rust))
          : s.albedo.mul(vec3(...tint));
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
        const gain = flick.mul(0.38).add(0.62); // flickerGain
        // A surface that flickers its own way (a lightbox: one failing tube) takes the gain; the rest dim whole.
        s.emission = s.flicker ? s.flicker(s.emission, gain) : s.emission.mul(gain);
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

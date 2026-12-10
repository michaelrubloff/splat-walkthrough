import type { Material } from "three/webgpu";
import { cameraPosition, dot, float, mix, mx_noise_float, normalWorld, positionLocal, positionWorld,
  sin, smoothstep, step, vec3 } from "three/tsl";
import { fitSurfaces } from "./fitLight.ts";
import { FX_LUMA } from "./fxMath.ts";
import { rng } from "./gfxLook.ts";
import type { Treatment } from "./themes.ts";

/** Choose without replacement so even short runs have a predictable dead count. */
export function deadMask(seed: number, count: number): boolean[] {
  const random = rng(seed);
  const mask = Array<boolean>(count).fill(false);
  let left = Math.round(count * 0.12);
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

export function applyTreatments(mat: Material, treatments: Treatment[], seed: number): void {
  if (!treatments.length) return;
  const s = fitSurfaces.get(mat);
  if (!s) throw new Error("graphic treatments require a fitted material");
  const random = rng(seed);
  const offset = vec3(random() * 64, random() * 64, random() * 64);
  const noise = mx_noise_float(positionLocal.mul(3).add(offset));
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
      case "grime": {
        const dirt = smoothstep(-0.3, 0.45, noise);
        s.albedo = s.albedo.mul(dirt.mul(treatment === "grime" ? 0.5 : 0.28).oneMinus());
        s.roughness = mix(s.roughness, 1, dirt);
        break;
      }
      case "rust": {
        if (s.rustproof) break; // glass does not rust
        const patch = smoothstep(0.05, 0.35, noise);
        s.albedo = mix(s.albedo, vec3(0.43, 0.14, 0.045), patch);
        s.roughness = mix(s.roughness, 0.95, patch);
        s.metalness = s.metalness.mul(patch.oneMinus());
        break;
      }
      case "flicker": {
        const phase = flickerPhase(seed);
        const flick = sin(s.clock.mul(31).add(phase)).mul(sin(s.clock.mul(13).add(phase)));
        s.emission = s.emission.mul(flick.mul(0.28).add(0.72));
        break;
      }
      case "deadBulbs":
        // Kinds with a bank of lights apply deadMask to individual elements.
        if (!s.elementMask && rng(seed)() < 0.12) s.emission = vec3(0);
        break;
      case "drained": {
        const drain = (c: typeof s.albedo) => mix(vec3(dot(c, vec3(...FX_LUMA))), c, 0.6);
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

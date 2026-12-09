import * as THREE from "three/webgpu";
import { Fn, If, float, max, screenUV, smoothstep, texture, uniform, vec2, vec3 } from "three/tsl";
import type { AnySplatObject } from "@sparkjsdev/radix";
import type { RGB, V3 } from "./gfxPlan.ts";
import type { Engine } from "./phone.ts";

export type PieceLight = { at: V3; color: RGB; radius: number; power(t: number): number; name?: string };

function lightSlot() {
  return { sphere: uniform(new THREE.Vector4()), radiance: uniform(new THREE.Vector3()) };
}

export type PieceLightState = {
  slots: ReturnType<typeof lightSlot>[];
  objects: WeakMap<AnySplatObject, AnySplatObject>;
  active: boolean;
};

/** Supply the whole film's list, including sources with zero power at this time. */
export function setPieceLights(e: Engine, lights: PieceLight[], t: number): void {
  if (lights.length > 8) {
    const ninth = lights[8];
    throw new Error(`graphic "${ninth.name ?? `at [${ninth.at}]`}" is the ninth piece light (limit 8 per film)`);
  }
  if (!lights.length) { e.pieceLights = undefined; return; }
  if (e.pieceLights?.slots.length !== lights.length) {
    e.pieceLights = { slots: lights.map(lightSlot), objects: new WeakMap(), active: false };
  }
  const state = e.pieceLights;
  state.active = false;
  for (const [i, light] of lights.entries()) {
    const { sphere, radiance } = state.slots[i];
    sphere.value.set(...light.at, light.radius);
    radiance.value.fromArray(light.color).multiplyScalar(Math.max(0, light.power(t)));
    if (light.radius > 0 && radiance.value.lengthSq() > 0) state.active = true;
  }
}

export function pieceLightWeightCpu(delta: V3, normal: V3, radius: number): number {
  const d = Math.hypot(...delta);
  const facing = Math.max(0, delta.reduce((n, v, i) => n + v * normal[i], 0) / Math.max(d, 1e-6));
  return facing * Math.max(0, 1 - d / Math.max(radius, 1e-6)) ** 2;
}

// Screen-space receivers use the capture camera. Full-screen passes draw with their own orthographic camera.
export function createFitShade(depth: THREE.Texture, pieceMoments: THREE.Texture, focalPx: number,
  width: number, height: number) {
  const keyView = uniform(new THREE.Vector3()), daylight = uniform(1);
  const projection = vec2(focalPx / width, -focalPx / height);
  const moments = texture(pieceMoments);
  const contactRadius = 0.4, contactStrength = 0.5;
  const shadowSamples = [0.16, 0.4, 0.85, 1.6];
  const viewPosition = (uv: THREE.Node<"vec2">, z: THREE.Node<"float">) =>
    vec3(uv.sub(0.5).div(projection).mul(z), z.negate());
  const factor = Fn(() => {
    const splat = texture(depth, screenUV);
    const shade = float(1).toVar();
    If(splat.a.greaterThan(0), () => {
      const z = splat.r.div(max(splat.a, 1e-6)).max(1e-4).toVar();
      const receiver = viewPosition(screenUV, z).toVar();
      const contact = float(0).toVar(), shadow = float(0).toVar();
      const project = (p: THREE.Node<"vec3">) => p.xy.div(p.z.negate().max(1e-4)).mul(projection).add(0.5);
      const inside = (uv: THREE.Node<"vec2">) => uv.x.min(uv.y).greaterThanEqual(0).and(uv.x.max(uv.y).lessThanEqual(1));
      // One coarse coverage lookup skips the fine taps outside the projected contact disk and shadow ray.
      const end = receiver.add(keyView.mul(shadowSamples[shadowSamples.length - 1]));
      const endUV = project(end);
      const span = endUV.sub(screenUV).abs().mul(vec2(width, height));
      const pxPerMeter = float(focalPx).div(z);
      const broadLod = span.x.max(span.y).add(pxPerMeter.mul(2 * contactRadius)).max(1).log2().ceil().add(1);
      If(moments.sample(screenUV.add(endUV.clamp(0, 1)).mul(0.5)).level(broadLod).g.greaterThan(0), () => {
        // Compare surface positions in meters, including the depth gap at foreground silhouettes.
        const lod = pxPerMeter.mul(contactRadius * 0.4).max(1).log2();
        for (const [x, y] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const delta = vec2(x, y).mul(contactRadius * 0.55);
          const uv = screenUV.add(delta.mul(projection).div(z));
          const mass = moments.sample(uv).level(lod).rg;
          const casterZ = mass.x.div(max(mass.y, 1e-6));
          const gap = viewPosition(uv, casterZ).sub(receiver).length();
          const weight = smoothstep(0, contactRadius, gap).oneMinus().mul(mass.y);
          contact.assign(max(contact, inside(uv).select(weight, 0)));
        }
        // Trace toward the source. Wider coverage mips give distant blockers a softer penumbra.
        for (const distance of shadowSamples) {
          const p = receiver.add(keyView.mul(distance));
          const uv = project(p), rayZ = p.z.negate();
          const lod = float(focalPx * (0.04 + 0.12 * distance)).div(rayZ.max(1e-4)).max(1).log2();
          const mass = moments.sample(uv).level(lod).rg;
          const gap = rayZ.sub(mass.x.div(max(mass.y, 1e-6)));
          // A depth sheet has no back face. Limit thickness so a remote foreground piece cannot cast here.
          const hit = smoothstep(-0.06, 0.03, gap).mul(smoothstep(0.25, 0.6, gap).oneMinus()).mul(mass.y);
          shadow.assign(max(shadow, inside(uv).and(rayZ.greaterThan(0)).select(hit, 0)));
        }
        shade.assign(contact.mul(contactStrength).oneMinus().mul(shadow.mul(daylight).mul(0.32).oneMinus()));
      });
    });
    return shade;
  })();
  return { factor, update(e: Engine) {
    keyView.value.fromArray(e.fitKeyLight ?? [0, 1, 0]).transformDirection(e.refCam.matrixWorldInverse);
    daylight.value = e.fitDaylight ?? 1;
  } };
}

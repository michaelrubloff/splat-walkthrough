import * as THREE from "three/webgpu";
import { Fn, If, float, max, screenUV, smoothstep, texture, uniform, vec2, vec3, vec4 } from "three/tsl";
import type { AnySplatObject } from "@sparkjsdev/radix";
import { spillGainNode, spillShadeNode } from "./fxlib.ts";
import { FESTOON_MAX_BULBS } from "./kinds/festoonPlan.ts";
import { budgetLights, lightsLine, spillTint, type PieceLight } from "./lightBudget.ts";
import type { Engine } from "./phone.ts";

export { budgetLights, lightsLine, type PieceLight };

// sphere: where the light is and its radius; radiance: its tint (spillTint) times its power; span: half its length.
function lightSlot() {
  return { sphere: uniform(new THREE.Vector4()), radiance: uniform(new THREE.Vector3()), span: uniform(new THREE.Vector3()) };
}

// One pair per actual bulb. xyz is its moving center and w its reach. The tint includes
// the current strike and flicker. Skip a whole string outside its bounding box.
export type NightLamp = { sphere: THREE.Vector4; tint: THREE.Vector4 };
type LampGroup = { name: string; bulbs: NightLamp[]; wall?: THREE.Vector4; downReach?: number };
export function nightLamps(groups: LampGroup[], weight = uniform(0)) {
  const lamps: NightLamp[] = [], corner = new THREE.Vector3();
  const bounds = groups.map(({ name, bulbs, wall, downReach }) => {
    // festoonCheck already rejects longer strings. Bound the shader loop here too,
    // even for a group built outside the planner. Keep both ends of the run.
    const first = lamps.length, count = Math.min(bulbs.length, FESTOON_MAX_BULBS);
    if (count < bulbs.length) {
      console.warn(`gfx-lights "${name}": ${bulbs.length} bulbs exceed the night limit of ${count}, sampling across the string`);
      for (let i = 0; i < count; i++) lamps.push(bulbs[Math.round(i * (bulbs.length - 1) / (count - 1))]);
    } else lamps.push(...bulbs);
    return { low: uniform(new THREE.Vector3()), high: uniform(new THREE.Vector3()), first, count, downReach,
      wall: wall && uniform(wall) };
  });
  return {
    weight, lamps, bounds,
    update() {
      for (const { low, high, first, count, downReach } of bounds) {
        low.value.setScalar(Infinity);
        high.value.setScalar(-Infinity);
        for (let i = first; i < first + count; i++) {
          const s = lamps[i].sphere;
          // The downward lobe can reach past the original radius at an angle.
          const extent = Math.max(s.w, downReach ?? 0);
          low.value.min(corner.set(s.x - extent, s.y - extent, s.z - extent));
          // A shaded bulb has no pool above its center.
          high.value.max(corner.set(s.x + extent, lamps[i].tint.w ? s.y : s.y + s.w, s.z + extent));
        }
      }
    },
  };
}

export type PieceLightState = {
  night?: ReturnType<typeof nightLamps>;
  slots: ReturnType<typeof lightSlot>[];
  objects: WeakMap<AnySplatObject, AnySplatObject>;
};

/** Supply the whole film's list, including sources with zero power at this time. */
export function setPieceLights(e: Engine, lights: PieceLight[], t: number): void {
  if (lights.length > 8) {
    const ninth = lights[8];
    throw new Error(`graphic "${ninth.name ?? `at [${ninth.at}]`}" is the ninth piece light (limit 8 per film)`);
  }
  if (!lights.length) { e.pieceLights = undefined; return; }
  if (e.pieceLights?.slots.length !== lights.length) {
    e.pieceLights = { slots: lights.map(lightSlot), objects: new WeakMap() };
  }
  const state = e.pieceLights;
  for (const [i, light] of lights.entries()) {
    const { sphere, radiance, span } = state.slots[i];
    sphere.value.set(...light.at, light.radius);
    span.value.fromArray(light.span ?? [0, 0, 0]);
    radiance.value.fromArray(spillTint(light.colorAt?.(t) ?? light.color)).multiplyScalar(Math.max(0, light.power(t)));
  }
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
  // The capture camera's view to the world: where a receiver of the scan stands, for the piece lights.
  const viewToWorld = uniform(new THREE.Matrix4());
  /**
   * The shade on each channel where a film's piece lights reach the scan: a piece's shadow keeps the place's light off
   * the scan, not the pieces' own light ([spill]; src/lightBudget.ts spillShade). Elsewhere, and on a channel no light
   * reaches, the shade itself.
   */
  const lit = (state: PieceLightState) => Fn(() => {
    const shade = vec3(factor).toVar();
    const splat = texture(depth, screenUV);
    If(splat.a.greaterThan(0).and(factor.lessThan(1)), () => {
      const z = splat.r.div(max(splat.a, 1e-6)).max(1e-4);
      const position = viewToWorld.mul(vec4(viewPosition(screenUV, z), 1)).xyz.toVar();
      shade.assign(spillShadeNode(shade, spillGainNode(state, position)));
    });
    return shade;
  })();
  return { factor, lit, update(e: Engine) {
    keyView.value.fromArray(e.fitKeyLight ?? [0, 1, 0]).transformDirection(e.refCam.matrixWorldInverse);
    daylight.value = e.fitDaylight ?? 1;
    viewToWorld.value.copy(e.refCam.matrixWorld);
  } };
}

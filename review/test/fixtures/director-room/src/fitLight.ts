import * as THREE from "three/webgpu";
import { Fn, cameraPosition, cubeTexture, float, mix, normalWorld, positionWorld,
  reflect, texture, uniform, vec3, vec4 } from "three/tsl";
import { gradeColorNode, nightColor, snowCold, snowHazeColor, snowSurfaceWeights } from "./fx.tsl.ts";
import type { Grade, SceneLight } from "./fxMath.ts";
import type { RGB, V3 } from "./gfxPlan.ts";
import { drawPlace, type Engine } from "./phone.ts";

export type { SceneLight };

/** Surveyed ground diffuse, calibrated against the scan's white street markings. */
export const groundDiffuseLight = (light: THREE.Node<"vec3">) => mix(vec3(0.88, 0.90, 0.94), light, 0.56);

/** Faces use Three's cube orientation, including the WebGPU X flip on lookup. */
export async function bakeProbe(e: Engine, at: V3, place: number, size = 64): Promise<THREE.CubeTexture> {
  if (e.gpu.backend !== "webgpu") throw new Error("scan lighting requires WebGPU");
  const target = new THREE.CubeRenderTarget(size, { type: THREE.HalfFloatType, colorSpace: THREE.NoColorSpace,
    generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const cube = new THREE.CubeCamera(Math.min(0.01, e.refCam.near), e.refCam.far, target);
  cube.coordinateSystem = e.renderer.coordinateSystem;
  cube.updateCoordinateSystem();
  cube.position.fromArray(at);
  cube.updateMatrixWorld(true);
  try {
    for (const [face, camera] of cube.children.entries()) {
      target.texture.mipmapsAutoUpdate = face === 5;
      await drawPlace(e, camera as THREE.Camera, place, { target, face });
    }
    if (e.disposed) throw new Error("the phone renderer is disposed");
    (e.probeTargets ??= new Set()).add(target);
    return target.texture;
  } catch (error) {
    target.dispose();
    throw error;
  }
}

type Scalar = THREE.Node<"float">;
export type FitSurface = {
  albedo: THREE.Node<"vec3">; emission: THREE.Node<"vec3">; roughness: Scalar; metalness: Scalar;
  clock: ReturnType<typeof uniform<"float", number>>; elementMask: boolean;
};
// Treatments are composed at build time, before Three compiles the material.
export const fitSurfaces = new WeakMap<THREE.Material, FitSurface>();
const rgb = (v: RGB) => vec3(v[0], v[1], v[2]);
const scalar = (v: number | Scalar) => typeof v === "number" ? float(v) : v;
export type FitMaterialOptions = {
  haloOnly?: boolean; // no physical surface when this piece's light is switched off
  map?: THREE.Texture; color: RGB; roughness: number | Scalar; metalness: number | Scalar; emissive?: RGB; seeThrough?: boolean;
  albedoNode?: THREE.Node<"vec3">; emissionNode?: THREE.Node<"vec3">; elementMask?: boolean; trim?: RGB;
  prelit?: boolean; // Albedo already includes measured illumination. The probe supplies reflections.
};

export type FitMaterialFactory = (o: FitMaterialOptions) => THREE.MeshBasicNodeMaterial;

export function fittedMaterial(o: FitMaterialOptions, probe: THREE.CubeTexture) {
  const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, fog: false, transparent: !!o.seeThrough,
    depthWrite: !o.seeThrough });
  const map = o.map && texture(o.map);
  const clock = uniform(0);
  const s: FitSurface = { albedo: o.albedoNode ?? (map ? rgb(o.color).mul(map.rgb) : rgb(o.color)),
    emission: o.emissionNode ?? rgb(o.emissive ?? [0, 0, 0]), roughness: scalar(o.roughness),
    metalness: scalar(o.metalness), clock, elementMask: !!o.elementMask };
  fitSurfaces.set(material, s);
  // A seek changes only uniforms. Replacing a look can change the ordered cues and
  // the constants compiled into the grade, including when removing the last cue.
  type Slot = { kind: "night" | "snow"; weight: typeof clock; fog: typeof clock }
    | { kind: "grade"; weight: typeof clock; grade: Grade };
  let slots: Slot[] = [];
  function setLight(l: SceneLight) {
    clock.value = l.time;
    if (slots.length !== l.cues.length || slots.some((slot, i) => {
      const next = l.cues[i];
      return slot.kind !== next.kind || (slot.kind === "grade" && next.kind === "grade" && slot.grade !== next.grade);
    })) {
      slots = l.cues.map(cue => cue.kind === "grade"
        ? { kind: cue.kind, weight: uniform(0), grade: cue.grade }
        : { kind: cue.kind, weight: uniform(0), fog: uniform(0) });
      material.colorNode = surfaceColor();
      material.needsUpdate = true;
    }
    l.cues.forEach((cue, i) => {
      const slot = slots[i];
      slot.weight.value = cue.weight;
      if (cue.kind === "snow" && slot.kind === "snow") slot.fog.value = cue.fog;
    });
  }

  const face = probe.images[0] as { width: number } | undefined;
  const lastMip = float(Math.floor(Math.log2(face?.width ?? 1)));
  const surfaceColor = () => Fn(() => {
    const eye = cameraPosition.sub(positionWorld);
    const dist = eye.length();
    const cues = slots.map(slot => {
      if (slot.kind === "grade") return slot;
      if (slot.kind === "night") return { ...slot, cold: null, haze: null };
      return { ...slot, ...snowSurfaceWeights(slot.weight, dist, slot.fog) };
    });
    type Weather = Exclude<(typeof cues)[number], { kind: "grade" }>;
    const tint = (light: THREE.Node<"vec3">, cue: Weather) =>
      cue.cold === null ? nightColor(light, cue.weight) : mix(light, snowCold(light, cue.weight), cue.cold);
    // The coarsest face mip is a broad directional average. Gloss samples a
    // narrower footprint about the world-space reflected view direction.
    const irradiance = () => cubeTexture(probe, normalWorld, lastMip).rgb;
    const rawReflection = cubeTexture(probe, reflect(eye.normalize().negate(), normalWorld), s.roughness.mul(lastMip)).rgb;
    const reflectance = mix(s.roughness.oneMinus().mul(0.04), 1, s.metalness);
    const weather: Weather[] = [];
    const reflected = () => {
      const diffuse = o.prelit ? s.albedo : weather.reduce(tint, irradiance()).mul(s.albedo);
      const reflection = o.prelit ? rawReflection : weather.reduce(tint, rawReflection);
      const specular = reflection.mul(mix(vec3(1), s.albedo, s.metalness));
      return mix(diffuse, specular, reflectance);
    };
    const mist = (color: THREE.Node<"vec3">) => {
      for (const cue of weather) if (cue.haze !== null) color = snowHazeColor(color, cue.haze);
      return color;
    };
    // Prelit paint starts with capture color. Other surfaces get weather on the
    // probe first, then the grade once on the shaded paint, metal and reflections.
    let color = o.prelit ? reflected() : undefined;
    let emission = s.emission;
    for (const cue of cues) {
      if (cue.kind === "grade") {
        if (!o.haloOnly) color = gradeColorNode(color ?? mist(reflected()), cue.grade, cue.weight);
        continue;
      }
      if (cue.haze !== null) emission = emission.mul(cue.haze.oneMinus());
      if (o.prelit) {
        color = tint(color!, cue);
        if (cue.haze !== null) color = snowHazeColor(color, cue.haze);
      } else if (color) {
        // Weather *after* a grade changes its contribution too. Carry only that
        // difference forward so a zero-weight grade leaves probe lighting exact.
        let delta = tint(color, cue).sub(tint(mist(reflected()), cue));
        if (cue.haze !== null) delta = delta.mul(cue.haze.oneMinus());
        weather.push(cue);
        color = mist(reflected()).add(delta).max(0);
      } else weather.push(cue);
    }
    // Preserve the original shader for ungraded materials. Emission sits outside
    // the grade. A lift in reflected light must not push an already bright bulb
    // farther past white, where a single channel can overflow the camera shoulder.
    if (color) {
      color = color.add(emission);
      if (!o.prelit && (o.emissionNode || o.emissive)) {
        const original = mist(reflected().add(s.emission));
        color = color.min(original.max(1));
      }
    } else color = mist(reflected().add(s.emission));
    return vec4(color.mul(rgb(o.trim ?? [1, 1, 1])), map ? map.a : 1);
  })();
  material.colorNode = surfaceColor();
  return { material, setLight };
}

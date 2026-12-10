import * as THREE from "three/webgpu";
import { Fn, cameraPosition, cubeTexture, float, mix, normalWorld, positionWorld,
  reflect, texture, uniform, vec3, vec4 } from "three/tsl";
import { nightColor, snowCold, snowHazeColor, snowSurfaceWeights } from "./fx.tsl.ts";
import type { SceneLight } from "./fxMath.ts";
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
  // A film's ordered cue list is fixed even when a cue is idle. Bind it before the first draw.
  const slots: { kind: "night" | "snow"; weight: typeof clock; fog: typeof clock }[] = [];
  function setLight(l: SceneLight) {
    clock.value = l.time;
    l.cues.forEach((cue, i) => {
      const slot = slots[i] ??= { kind: cue.kind, weight: uniform(0), fog: uniform(0) };
      slot.weight.value = cue.weight;
      if (cue.kind === "snow") slot.fog.value = cue.fog;
    });
  }

  const face = probe.images[0] as { width: number } | undefined;
  const lastMip = float(Math.floor(Math.log2(face?.width ?? 1)));
  material.colorNode = Fn(() => {
    const eye = cameraPosition.sub(positionWorld);
    const dist = eye.length();
    const cues = slots.map(slot => {
      if (slot.kind === "night") return { ...slot, cold: null, haze: null };
      return { ...slot, ...snowSurfaceWeights(slot.weight, dist, slot.fog) };
    });
    const tint = (light: THREE.Node<"vec3">, cue: (typeof cues)[number]) =>
      cue.cold === null ? nightColor(light, cue.weight) : mix(light, snowCold(light, cue.weight), cue.cold);
    // The coarsest face mip is a broad directional average. Gloss samples a
    // narrower footprint about the world-space reflected view direction.
    const diffuse = o.prelit ? s.albedo : cues.reduce(tint, cubeTexture(probe, normalWorld, lastMip).rgb).mul(s.albedo);
    const rawReflection = cubeTexture(probe, reflect(eye.normalize().negate(), normalWorld), s.roughness.mul(lastMip)).rgb;
    const reflection = o.prelit ? rawReflection : cues.reduce(tint, rawReflection);
    const specular = reflection.mul(mix(vec3(1), s.albedo, s.metalness));
    const reflectance = mix(s.roughness.oneMinus().mul(0.04), 1, s.metalness);
    let color = mix(diffuse, specular, reflectance);
    if (o.prelit) {
      // This surface already has a capture color. Apply cues in film order, including night after snow.
      let emission = s.emission;
      for (const cue of cues) {
        color = tint(color, cue);
        if (cue.haze !== null) {
          color = snowHazeColor(color, cue.haze);
          emission = emission.mul(cue.haze.oneMinus());
        }
      }
      color = color.add(emission);
    } else {
      color = color.add(s.emission);
      for (const cue of cues) if (cue.haze !== null) color = snowHazeColor(color, cue.haze);
    }
    return vec4(color.mul(rgb(o.trim ?? [1, 1, 1])), map ? map.a : 1);
  })();
  return { material, setLight };
}

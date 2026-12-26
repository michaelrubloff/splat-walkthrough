/**
 * String lights: bulbs on a cable that hangs between two points of the structure, each end on an eye bolt and a shackle
 * (src/kinds/festoonPlan.ts says where everything is, src/kinds/festoonParts.ts makes the solids). Three designs:
 *
 *   filament   a rubber cable, short cords and clear pear bulbs with a filament
 *   shaded     a spun enamel shade, white inside, over each clear bulb
 *   opal       opal balls in cast cups close under the cable
 *
 * The cable is one mesh whose draw range grows; every other part is instanced, one instance a bulb. The whole string
 * turns about the line between its ends, so no vertex is ever written again. One line light supplies ordinary spill.
 * At night each bulb also lights the scan around it.
 * Draw calls: filament 7, shaded 9, opal 6 (the metrics line says each piece's).
 */
import * as THREE from "three/webgpu";
import { cameraPosition, dot, instancedBufferAttribute, instancedDynamicBufferAttribute, mix, normalWorld, positionWorld, vec3 } from "three/tsl";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import { designOf } from "../gfxDesign.ts";
import { kelvinColor, lampColor, rng } from "../gfxLook.ts";
import { festoonFrame, festoonLightLine, neonFrame, type FestoonItem, type RGB, type V3 } from "../gfxPlan.ts";
import type { Built, Ctx } from "../gfx.ts";
import type { PieceLight } from "../fitShade.ts";
import type { FlickerHook } from "../fitLight.ts";
import { deadMask, failingTube, flickerGain, flickerPhase, plateUv } from "../gfxTreat.ts";
import { lightReach } from "../lightBudget.ts";
import { treatmentsFor } from "../themes.ts";
import { lampEmission, NIGHT_DIFFUSER } from "./dressing.ts";
import { cablePath, dropParts, endParts } from "./festoonParts.ts";
import { FESTOON, festoonLayout, festoonPower, festoonState } from "./festoonPlan.ts";
import { merged, tube, type Part } from "./parts.ts";
import "./designs.ts";

type Float = THREE.Node<"float">;
type Vec = THREE.Node<"vec3">;
const SIDES = 8; // of the cable
const LOOSE = 0.45; // radians: the one drop that a neglected string's clamp has let slip

/** A plain-array solid as geometry, with the flat uv that wear reads. */
export function geometryOf(part: Part): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(part.position, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(part.normal, 3));
  g.setIndex(part.index);
  return plateUv(g);
}
/** The festive colors: the lamp's own, and a deeper amber. */
export const festiveColors = (lamp: RGB): [RGB, RGB] => [[Math.min(1, lamp[0] * 1.05), lamp[1] * 0.92, lamp[2] * 0.7], [1, lamp[1] * 0.62, lamp[2] * 0.22]];
/** 1 where a surface faces the camera, 0 at its edge. */
export const facingCamera = () => dot(normalWorld, cameraPosition.sub(positionWorld).normalize()).abs();
/** Blend in stored color, at the same rate as the reflected daylight fades. */
export const diffuserEmission = (part: "opal" | "paper", stored: number, night: Float) =>
  mix(vec3(lampEmission(part, stored)), vec3(...NIGHT_DIFFUSER), night);

export function makeFestoon(x: Ctx, it: FestoonItem): Built {
  const { fitted, backlight, nightWeight } = x;
  if (!fitted || !backlight || !nightWeight) throw new Error(`graphic "${it.name}" (festoon) requires scan fitting`);
  designOf(it);
  const layout = festoonLayout(it), { design, bulbs, cable, run, sag } = layout, d = FESTOON[design], n = bulbs.length;
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const has = (name: typeof treatments[number]) => treatments.includes(name);
  const random = rng(Math.imul(x.seed, 0x9e3779b1) >>> 0);
  random();

  // ------------------------------------------------------------------------------ each bulb's color and health
  const colors: RGB[] = [];
  for (let i = 0, second = random() < 0.5, left = 1 + Math.floor(random() * 3); i < n; i++) {
    const lamp = it.color ? lampColor(it, [1, 1, 1]) : kelvinColor(bulbs[i].kelvin);
    colors.push(has("festive") ? festiveColors(lamp)[Number(second)] : lamp);
    if (--left === 0) { second = !second; left = 1 + Math.floor(random() * 3); }
  }
  const dead = x.deadBulbSeed === undefined ? Array<boolean>(n).fill(false) : deadMask(x.deadBulbSeed, n);
  const failing = has("flicker") ? failingTube(dead, x.seed) : undefined;
  const loose = has("neglected") ? Math.floor(random() * n) : undefined;

  // ------------------------------------------------------------------------------------------------ the frame
  const { o, along, side } = festoonFrame(it), end = cable.at(-1)!;
  const root = new THREE.Group();
  root.position.set(...o);
  root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...along), new THREE.Vector3(0, 1, 0), new THREE.Vector3(...side)));
  const swinging = new THREE.Group(), axis = new THREE.Vector3(...end).normalize();
  root.add(swinging);
  const meshes: THREE.Mesh[] = [];
  const draw = (parent: THREE.Group, part: Part, material: THREE.Material) => {
    const mesh = new THREE.Mesh(geometryOf(part), material);
    parent.add(mesh);
    meshes.push(mesh);
    return mesh;
  };
  const normal = (k: 0 | 1): V3 | null => {
    const uv = it.walls?.[k];
    if (!uv) return null;
    const w = neonFrame({ at: it.from, normal: uv }).n; // out of the wall in the world, then in the piece's frame
    return [w[0] * along[0] + w[2] * along[2], 0, w[0] * side[0] + w[2] * side[2]];
  };
  const near = merged(endParts(it, 0, normal(0)));
  const ends = draw(root, merged([near, ...endParts(it, 1, normal(1))]), fitted({ color: [0.3, 0.31, 0.32], roughness: 0.5, metalness: 0.75 }));
  ends.name = "ends";
  const path = cablePath(it), steps = path.length - 1;
  const cableMesh = draw(swinging, tube(path, d.cable, SIDES), fitted({ color: [0.035, 0.034, 0.033], roughness: 0.75, metalness: 0 }));
  cableMesh.name = "cable";
  const cableCount = cableMesh.geometry.getIndex()!.count;

  // ------------------------------------------------------------------------------------------------ the bulbs
  const lit = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
  const tints = new THREE.InstancedBufferAttribute(Float32Array.from(colors.flatMap(c => [...c])), 3);
  const fails = new THREE.InstancedBufferAttribute(Float32Array.from(bulbs, (_, i) => Number(i === failing)), 1);
  const level = () => instancedDynamicBufferAttribute(lit, "float") as unknown as Float;
  const tint = () => instancedBufferAttribute(tints, "vec3") as unknown as Vec;
  // only the failing bulb stutters
  const flicker: FlickerHook = (emission, gain) => emission.mul(mix(1, gain, instancedBufferAttribute(fails, "float") as unknown as Float));
  const lamp = (emissionNode: Vec, more: Partial<Parameters<typeof fitted>[0]>) =>
    fitted({ color: [0.8, 0.8, 0.8], roughness: 0.3, metalness: 0, elementMask: true, rustproof: true, flicker, emissionNode, ...more });
  const parts = dropParts(design), instanced: THREE.InstancedMesh[] = [];
  const place = (list: Part[], material: THREE.Material, seeThrough = false) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geometryOf(merged(list)), material, n);
    mesh.frustumCulled = false;
    if (seeThrough) mesh.layers.set(GFX_SEE_THROUGH_LAYER);
    swinging.add(mesh);
    meshes.push(mesh);
    instanced.push(mesh);
  };
  const facing = facingCamera();
  place(parts.fitting, fitted({ color: [0.045, 0.043, 0.041], roughness: 0.6, metalness: 0 }));
  place(parts.brass, fitted({ color: [0.7, 0.53, 0.25], roughness: 0.4, metalness: 0.85 }));
  place(parts.shade, fitted({ color: [0.035, 0.13, 0.1], roughness: 0.22, metalness: 0 }));
  // The white liner catches less light than the glass. Dark metal leaves the fine wire room to glow.
  place(parts.liner, lamp(tint().mul(level()).mul(lampEmission("liner", backlight(1.6))),
    { color: [0.72, 0.71, 0.68], roughness: 0.35, rustproof: false }));
  if (design === "opal") {
    // an opal ball is brightest where it faces you and darker toward its edge, so it reads as a ball
    const bulb = diffuserEmission("opal", backlight(d.glow), nightWeight);
    place(parts.glass, lamp(tint().mul(level()).mul(facing.pow(0.8).mul(0.62).add(0.38)).mul(bulb), { color: [0.88, 0.87, 0.83], roughness: 0.16 }));
  } else {
    const wire = lampEmission("filament", backlight(d.glow));
    place(parts.filament, lamp(mix(tint(), vec3(1, 1, 1), 0.35).mul(level()).mul(wire),
      { color: [0.04, 0.038, 0.035], roughness: 0.4, metalness: 1 }));
    const glass = lamp(mix(tint(), vec3(1, 1, 1), facing.pow(2).mul(0.3)).mul(level()).mul(lampEmission("glass", backlight(1.2))),
      { color: [0.65, 0.67, 0.69], roughness: 0.05, seeThrough: true });
    glass.opacityNode = facing.oneMinus().pow(2.5).mul(0.55).add(0.1).add(level().mul(0.3));
    place(parts.glass, glass, true);
  }
  const halo = lamp(tint().mul(level()), { color: [0, 0, 0], roughness: 0.9, seeThrough: true, haloOnly: true });
  halo.opacityNode = facing.pow(2).mul(level()).mul(0.22);
  place(parts.halo, halo, true);
  for (const mesh of instanced) Object.assign(mesh.userData, { festoonLit: lit.array, festoonTints: tints.array, festoonFails: fails.array }); // for a test to read back
  x.e.scene.add(root);

  // ------------------------------------------------------------------------------------------------ the frame's state
  const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), lean = new THREE.Quaternion(), size = new THREE.Vector3();
  const X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
  const phase = flickerPhase(x.seed);
  const lamps = bulbs.map(() => ({ sphere: new THREE.Vector4(), tint: new THREE.Vector4() }));
  const reach = design === "shaded" ? 3.2 : 1.5;
  const center = new THREE.Vector3();
  const step = (s: number) => {
    const st = festoonState(it, s);
    ends.geometry.setDrawRange(0, st.drawn >= 1 ? Infinity : near.index.length); // the far fixing is there once the cable reaches it
    cableMesh.geometry.setDrawRange(0, st.drawn >= 1 ? cableCount : Math.floor(st.drawn * steps) * 6 * SIDES);
    swinging.quaternion.setFromAxisAngle(axis, st.swing);
    swinging.updateWorldMatrix(true, false);
    bulbs.forEach((b, i) => {
      q.setFromAxisAngle(X, st.drops[i]).multiply(lean.setFromAxisAngle(Z, i === loose ? LOOSE : b.tilt));
      const grown = Math.min(1, Math.max(0, (st.drawn - b.k) / 0.06)); // it unfolds as the cable passes it
      m.compose(p.set(...b.at), q, size.setScalar(st.drawn >= 1 ? 1 : Math.max(1e-4, grown)));
      for (const mesh of instanced) mesh.setMatrixAt(i, m);
      lit.array[i] = dead[i] ? 0 : st.lit[i];
      center.set(0, d.radius - d.cord - d.socket - d.glass, 0).applyMatrix4(m).applyMatrix4(swinging.matrixWorld);
      lamps[i].sphere.set(center.x, center.y, center.z, reach);
      const c = colors[i], power = lit.array[i] * (i === failing ? flickerGain(it.t0 + s, phase) : 1);
      lamps[i].tint.set(c[0] * power, c[1] * power, c[2] * power, Number(design === "shaded"));
    });
    for (const mesh of instanced) mesh.instanceMatrix.needsUpdate = true;
    lit.needsUpdate = true;
  };
  step(0);

  // ------------------------------------------------------------------------------------------------ the light
  const drive = festoonPower(it);
  const glowing = (t: number) => {
    const levels = festoonState(it, t - it.t0).lit;
    return bulbs.map((_, i) => dead[i] ? 0 : levels[i] * (i === failing ? flickerGain(t, phase) : 1));
  };
  const mean = (weights: number[]): RGB => {
    const total = weights.reduce((a, b) => a + b, 0);
    return total > 0 ? [0, 1, 2].map(k => weights.reduce((sum, w, i) => sum + w * colors[i][k], 0) / total) : colors[0];
  };
  const light: PieceLight = {
    name: it.name, ...festoonLightLine(it), color: mean(dead.map(v => Number(!v))), radius: lightReach(drive),
    power: t => t < it.t0 || t >= (it.until ?? Infinity) ? 0 : drive * glowing(t).reduce((a, b) => a + b, 0) / n,
    colorAt: t => mean(glowing(Math.max(it.t0, t))),
  };
  return {
    objects: [root], lights: [light], lamps, step,
    metrics: `festoon "${it.name}" ${design} ${run.toFixed(2)} m, sag ${sag.toFixed(2)} m, ${n} bulbs, ${dead.filter(Boolean).length} dead, `
      + `lowest glass ${layout.low.toFixed(2)} m, ${meshes.length} draw calls`,
    dispose: () => { root.removeFromParent(); for (const mesh of meshes) mesh.geometry.dispose(); },
  };
}

import * as THREE from "three/webgpu";
import { dot, mix, mx_noise_float, normalWorld, positionLocal, positionWorld, cameraPosition, smoothstep, vec3 } from "three/tsl";
import { designOf, registerDesigns } from "../gfxDesign.ts";
import { rng } from "../gfxLook.ts";
import { deadMask, flickerPhase } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import type { Built, Ctx } from "../gfx.ts";
import { arrowDefaults, world, type ArrowItem, type RGB } from "../gfxPlan.ts";
import { arrowPose, type ArrowWalk } from "./arrowMotion.ts";

export { arrowHeading, landAt } from "./arrowMotion.ts";

registerDesigns("arrow", [
  { kind: "arrow", id: "foldedMetal", name: "Folded metal",
    tags: { era: ["historic", "industrial"], materials: ["steel", "paint"], setting: ["station", "warehouse"], themes: ["grime", "rust"] } },
  { kind: "arrow", id: "lightTube", name: "Light tube",
    tags: { era: ["vintage", "contemporary"], materials: ["glass", "brass"], setting: ["arcade", "theater"], themes: ["flicker", "deadBulbs", "festive"] } },
  { kind: "arrow", id: "chevronEdge", name: "Chevron edge",
    tags: { era: ["modern"], materials: ["aluminum", "stone"], setting: ["concourse", "gallery"], themes: ["pristine", "frost"] } },
]);

type Point = [number, number];
type Fitted = Ctx & { fitted: FitMaterialFactory };
const rgb = (color: RGB) => vec3(color[0], color[1], color[2]);
function plate(points: Point[], thickness: number, bevel: number) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, {
    depth: thickness, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 1,
  });
}

function foldedMetal(root: THREE.Group, x: Fitted) {
  const random = rng(x.seed);
  const steel = x.fitted({ color: x.c.steel, roughness: 0.39, metalness: 0.78 });
  const speckle = mx_noise_float(positionLocal.mul(82).add(random() * 51));
  const scuff = smoothstep(0.16, 0.46, mx_noise_float(positionLocal.mul(14).add(random() * 53)).add(speckle.mul(0.32)));
  const paint = x.fitted({ color: x.c.accent, roughness: 0.53, metalness: 0.18,
    albedoNode: mix(rgb(x.c.accent), rgb(x.c.steel), scuff.mul(0.72)) });
  // Two press-brake folds meet along the spine. The inset enamel leaves a bright cut edge all around.
  for (const side of [-1, 1]) {
    const fold = new THREE.Group();
    fold.rotation.x = -side * (0.19 + random() * 0.045);
    const dent = random() * 0.009;
    const cut: Point[] = [[-0.495, 0], [-0.495, side * 0.091], [-0.38, side * (0.098 - dent)],
      [0.065, side * 0.098], [0.048, side * 0.30], [0.495, 0]];
    const skin = new THREE.Mesh(plate(cut, 0.017, 0.003), steel);
    const enamel = new THREE.Mesh(plate(cut, 0.003, 0.0015), paint);
    enamel.scale.set(0.965, 0.93, 1);
    enamel.position.z = 0.019;
    fold.add(skin, enamel);
    // Mushroom rivets pick up scan highlights across the painted wings.
    for (const px of [-0.41, 0.12]) {
      const rivet = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 6), steel);
      rivet.scale.z = 0.45;
      rivet.position.set(px, side * (px < 0 ? 0.061 : 0.16), 0.023);
      fold.add(rivet);
    }
    root.add(fold);
  }
}

function lightTube(root: THREE.Group, x: Fitted, it: ArrowItem): PieceLight {
  const random = rng(x.seed);
  const points = [[-0.46, -0.071], [0.073, -0.071], [0.073, -0.247], [0.47, 0],
    [0.073, 0.247], [0.073, 0.071], [-0.46, 0.071], [-0.46, -0.015]].map(([a, b]) => new THREE.Vector3(a, b, 0));
  const weak = Math.floor(random() * (points.length - 1));
  const dead = x.deadBulbSeed === undefined ? [] : deadMask(x.deadBulbSeed, points.length - 1);
  const glass = x.c.accent.map(v => 0.32 + 0.68 * v);
  const strength: number[] = points.slice(1).map((_, i) => dead[i] ? 0 : i === weak ? 0.53 : 1);
  const socket = x.fitted({ color: x.c.dark, roughness: 0.36, metalness: 0.65 });
  for (let i = 0; i < strength.length; i++) {
    const a = points[i], b = points[i + 1];
    const curve = new THREE.CurvePath<THREE.Vector3>();
    const start = i === 0 ? a : a.clone().lerp(b, 0.13);
    const end = i + 2 === points.length ? b : b.clone().lerp(a, 0.13);
    curve.add(new THREE.LineCurve3(start, end));
    if (i + 2 < points.length) curve.add(new THREE.QuadraticBezierCurve3(end, b, b.clone().lerp(points[i + 2], 0.13)));
    const emission = glass.map(v => v * 1.25 * strength[i]);
    const core = x.fitted({ color: glass, emissive: emission, roughness: 0.22, metalness: 0.08, elementMask: true });
    root.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 28, 0.018, 12, false), core));
    if (strength[i]) {
      const haze = x.fitted({ color: x.c.accent, emissive: emission, roughness: 0.86, metalness: 0,
        seeThrough: true, elementMask: true });
      const facing = dot(normalWorld, cameraPosition.sub(positionWorld).normalize()).abs();
      haze.opacityNode = facing.pow(1.6).mul(0.22 * strength[i]);
      const halo = new THREE.Mesh(new THREE.TubeGeometry(curve, 28, 0.032, 12, false), haze);
      halo.layers.set(GFX_SEE_THROUGH_LAYER);
      root.add(halo);
    }
  }
  // The glass doubles back to two ceramic terminals and a metal bridge on the rear.
  for (const p of [points[0], points.at(-1)!]) {
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.027, 0.055, 14), socket);
    if (p === points[0]) collar.rotation.z = Math.PI / 2;
    collar.position.copy(p);
    root.add(collar);
  }
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.135, 0.034), socket);
  bridge.position.set(-0.46, -0.038, -0.024);
  root.add(bridge);
  const level = strength.reduce((sum, s) => sum + s, 0) / strength.length;
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  return { name: it.name, at: world(it.at.u, it.at.v, it.at.y), color: glass, radius: 2.5 * arrowDefaults(it).size,
    power: t => t < it.t0 || t >= (it.until ?? Infinity) ? 0 : level * 0.85 *
      (flicker ? 0.72 + 0.28 * Math.sin(31 * t + phase) * Math.sin(13 * t + phase) : 1) };
}

function chevronEdge(root: THREE.Group, x: Fitted) {
  const random = rng(x.seed);
  const grain = mx_noise_float(positionLocal.mul(vec3(12, 145, 16)).add(random() * 64));
  const casing = x.fitted({ color: x.c.steel, roughness: 0.34, metalness: 0.72,
    albedoNode: rgb(x.c.steel).mul(grain.mul(0.12).add(0.86)) });
  const edge = x.fitted({ color: x.c.accent, emissive: x.c.accent.map(v => v * 0.76), roughness: 0.26, metalness: 0.18 });
  for (const [tip, width, sweep, band] of [[0.48, 0.425, 0.34, 0.22], [-0.019, 0.33, 0.295, 0.169]]) {
    const outline = (nose: number, w: number, depth: number): Point[] =>
      [[nose, 0], [nose - sweep, w], [nose - sweep - depth, w], [nose - depth, 0],
        [nose - sweep - depth, -w], [nose - sweep, -w]];
    const casting = new THREE.Mesh(plate(outline(tip, width, band), 0.074, 0.012), casing);
    casting.position.z = -0.046;
    const lens = new THREE.Mesh(plate(outline(tip - 0.024, width * 0.95, 0.024), 0.008, 0.003), edge);
    lens.position.z = 0.04;
    root.add(casting, lens);
  }
}

export function makeArrow(x: Ctx, it: ArrowItem, walk: ArrowWalk): Built {
  if (!x.fitted) throw new Error(`graphic "${it.name}" (arrow) requires scan fitting`);
  const fitted = { ...x, fitted: x.fitted };
  const design = designOf(it).id;
  const root = new THREE.Group();
  const body = new THREE.Group();
  const { size } = arrowDefaults(it);
  root.scale.setScalar(size);
  const poseAt = arrowPose(it, walk);
  let light: PieceLight | undefined;
  if (design === "lightTube") light = lightTube(body, fitted, it);
  else if (design === "chevronEdge") chevronEdge(body, fitted);
  else foldedMetal(body, fitted);
  // Include the radius of the glass bends and the metal bevels in the authored length.
  const bounds = new THREE.Box3().setFromObject(body, true);
  const scale = 1 / (bounds.max.x - bounds.min.x);
  body.scale.setScalar(scale);
  bounds.getCenter(body.position).multiplyScalar(-scale);
  root.add(body);
  x.e.scene.add(root);
  return { objects: [root], lights: light ? [light] : undefined,
    metrics: `arrow "${it.name}" ${design}, ${size} m long`,
    step: s => {
      const pose = poseAt(it.t0 + s);
      root.position.copy(pose.position);
      root.quaternion.copy(pose.rotation);
      if (light) root.position.toArray(light.at);
    } };
}

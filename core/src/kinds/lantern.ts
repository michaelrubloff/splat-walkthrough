/**
 * A lantern hung from something overhead or on a wall bracket (src/kinds/lanternPlan.ts says where everything is,
 * src/kinds/lanternParts.ts makes the solids). Three designs:
 *
 *   carriage   four sloping panes in an iron frame under a vented roof, a frosted chimney over a brass burner
 *   opalGlobe  an opal ball in a cast gallery, on a rod or a gooseneck
 *   paper      a ribbed paper body on wire hoops, open at both ends and darker toward them
 *
 * What fixes it stays still; the lantern swings about its hook. One point light at the lamp lights the scan.
 * Draw calls: carriage 6, opalGlobe 5, paper 4 (the metrics line says each piece's).
 */
import * as THREE from "three/webgpu";
import { attribute, mix, uniform, vec3 } from "three/tsl";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import { designOf } from "../gfxDesign.ts";
import { kelvinColor, lampColor, rng } from "../gfxLook.ts";
import { lanternFrame, lanternLightAt, type LanternItem, type RGB } from "../gfxPlan.ts";
import type { Built, Ctx } from "../gfx.ts";
import type { PieceLight } from "../fitShade.ts";
import { flickerGain, flickerPhase } from "../gfxTreat.ts";
import { lightReach } from "../lightBudget.ts";
import { treatmentsFor } from "../themes.ts";
import { lampEmission, NIGHT_CHIMNEY } from "./dressing.ts";
import { diffuserEmission, facingCamera, festiveColors, geometryOf } from "./festoon.ts";
import { lanternSolids } from "./lanternParts.ts";
import { LANTERN, lanternLayout, lanternPower, lanternState } from "./lanternPlan.ts";
import { merged, type Part } from "./parts.ts";
import "./designs.ts";

export function makeLantern(x: Ctx, it: LanternItem): Built {
  const { fitted, backlight, nightWeight } = x;
  if (!fitted || !backlight || !nightWeight) throw new Error(`graphic "${it.name}" (lantern) requires scan fitting`);
  designOf(it);
  const { design, h, w, pivot, top, bottom, lamp: center } = lanternLayout(it), d = LANTERN[design];
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const own: RGB = it.color ? lampColor(it, [1, 1, 1]) : kelvinColor(d.kelvin);
  const color = treatments.includes("festive") ? festiveColors(own)[0] : own;
  const dead = x.deadBulbSeed !== undefined && rng(x.deadBulbSeed)() < 0.12; // as gfxTreat.ts darkens a single lamp
  const crooked = treatments.includes("neglected") ? Math.PI / 90 : 0;

  const { o, n, right } = lanternFrame(it);
  const root = new THREE.Group(), arriving = new THREE.Group(), hanging = new THREE.Group();
  root.position.set(...o);
  root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...right), new THREE.Vector3(0, 1, 0), new THREE.Vector3(...n)));
  hanging.position.set(...pivot);
  arriving.add(hanging);
  root.add(arriving);
  const solids = lanternSolids(it), meshes: THREE.Mesh[] = [];
  const draw = (parent: THREE.Group, list: Part[], material: () => THREE.Material, seeThrough = false) => {
    if (!list.length) return;
    const geometry = geometryOf(merged(list));
    const mesh = new THREE.Mesh(geometry, material());
    if (seeThrough) mesh.layers.set(GFX_SEE_THROUGH_LAYER);
    parent.add(mesh);
    meshes.push(mesh);
    return mesh;
  };
  const level = uniform(0), tint = vec3(color[0], color[1], color[2]), facing = facingCamera();
  const lamp = (emissionNode: THREE.Node<"vec3">, more: Partial<Parameters<typeof fitted>[0]>) =>
    fitted({ color: [0.88, 0.87, 0.83], roughness: 0.2, metalness: 0, elementMask: true, rustproof: true, emissionNode, ...more });
  const iron = fitted({ color: [0.075, 0.077, 0.08], roughness: 0.5, metalness: 0.45 });
  draw(arriving, solids.fixing, () => iron);
  draw(hanging, solids.body, () => iron);
  draw(hanging, solids.brass, () => fitted({ color: [0.7, 0.53, 0.25], roughness: 0.38, metalness: 0.85 }));
  // glass that glows is brightest where it faces you and darker toward its edge, so it has a shape
  const round = facing.pow(0.8).mul(0.62).add(0.38);
  const stored = backlight(d.glow);
  draw(hanging, solids.lamp, () => {
    const glass = tint.mul(level).mul(round);
    if (design !== "carriage") return lamp(glass.mul(diffuserEmission("opal", stored, nightWeight)), {});
    // Keep the amber edge and the daylight chimney. At night a narrower, paler core shows through it.
    const chimney = glass.mul(lampEmission("chimney", stored));
    const core = mix(tint, vec3(1), 0.15).mul(level).mul(NIGHT_CHIMNEY);
    return lamp(mix(chimney, core, facing.pow(4).mul(nightWeight)), { color: [0.45, 0.44, 0.4] });
  });
  const paper = draw(hanging, solids.paper, () => lamp(tint.mul(level).mul(facing.mul(0.35).add(0.65))
    .mul(attribute("lanternGlow", "float")).mul(diffuserEmission("paper", stored, nightWeight)),
    { color: [0.86, 0.8, 0.68], roughness: 0.85 }));
  if (paper) {
    // the lamp is at the middle: the paper there is lit most, the ends least
    const y = paper.geometry.getAttribute("position"), middle = top[1] - pivot[1] - h / 2;
    paper.geometry.setAttribute("lanternGlow", new THREE.Float32BufferAttribute(
      Array.from({ length: y.count }, (_, i) => 0.42 + 0.58 / (1 + (2.1 * (y.getY(i) - middle) / h) ** 4 * 2.4)), 1));
  }
  draw(hanging, solids.glass, () => {
    const pane = lamp(mix(tint, vec3(1, 1, 1), 0.15).mul(level).mul(lampEmission("pane", backlight(0.7))),
      { color: [0.86, 0.9, 0.9], roughness: 0.06, seeThrough: true });
    pane.opacityNode = facing.oneMinus().pow(2.5).mul(0.5).add(0.12).add(level.mul(0.1));
    return pane;
  }, true);
  draw(hanging, solids.halo, () => {
    const halo = lamp(tint.mul(level), { color: [0, 0, 0], roughness: 0.9, seeThrough: true, haloOnly: true });
    halo.opacityNode = facing.pow(2).mul(level).mul(0.16);
    return halo;
  }, true);
  for (const mesh of meshes) mesh.userData.lanternLevel = level; // for a test to read back
  x.e.scene.add(root);

  const drive = lanternPower(it), phase = flickerPhase(x.seed), flicker = treatments.includes("flicker");
  const reach = Math.min(6, 3 * h / d.size);
  // The bracket stays fixed as the lantern swings. dot(n, p) + w is positive in front.
  const lampWall = it.mount === "wall" ? new THREE.Vector4(...n, -(n[0] * o[0] + n[2] * o[2])) : undefined;
  const sphere = new THREE.Vector4(), pool = new THREE.Vector4(), position = new THREE.Vector3();
  const step = (s: number) => {
    const { arrive, lit, swing } = lanternState(it, s);
    arriving.scale.setScalar(Math.max(1e-4, arrive)); // it grows out of its fixing point
    hanging.rotation.set(swing, 0, crooked + 0.4 * swing);
    level.value = dead ? 0 : lit;
    const at = hanging.localToWorld(position.set(0, center[1] - pivot[1], 0));
    sphere.set(at.x, at.y, at.z, reach);
    pool.set(color[0], color[1], color[2], 0).multiplyScalar(level.value * (flicker ? flickerGain(it.t0 + s, phase) : 1));
  };
  step(0);
  const light: PieceLight = {
    name: it.name, at: lanternLightAt(it), color, radius: lightReach(drive),
    power: t => dead || t < it.t0 || t >= (it.until ?? Infinity) ? 0 : drive * lanternState(it, t - it.t0).lit * (flicker ? flickerGain(t, phase) : 1),
  };
  return {
    objects: [root], lights: [light], lamps: [{ sphere, tint: pool }], lampWall, step,
    metrics: `lantern "${it.name}" ${design} ${it.mount}, ${w.toFixed(2)}x${h.toFixed(2)} m, lowest point ${bottom.toFixed(2)} m${dead ? ", dark" : ""}, ${meshes.length} draw calls`,
    dispose: () => { root.removeFromParent(); for (const mesh of meshes) mesh.geometry.dispose(); },
  };
}

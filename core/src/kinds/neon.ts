/**
 * Neon tubes on a wall: a word in single-stroke letters, an arrow, a heart or a star, built as a sign shop would. Three
 * designs, all drawn with fitted materials (the scan's light falls on them) and all standing at least 0.08 m off the
 * wall's visible front on mounting hardware that bridges the gap:
 *
 *   glassTube  13 mm glass on tube supports over a dark backing tray, the tube ends bent back through the tray into it,
 *              a raceway under the tray
 *   ledFlex    16 mm LED flex stuck on clear acrylic that stands off the wall on four or more bolts
 *   bareTube   bare glass on tall tube supports, an electrode boot on every end, GTO wire running to a raceway
 *
 * Every tube strikes on with a seeded stutter, arrows chase, and each piece lights the scan with one piece light.
 * The tubes' glow is a see-through layer around them (GFX_SEE_THROUGH_LAYER).
 */
import * as THREE from "three/webgpu";
import { attribute, cameraPosition, dot, float, mix, normalWorld, positionLocal, positionWorld, vec3 } from "three/tsl";
import { designOf } from "../gfxDesign.ts";
import { faceGroup } from "../gfxFace.ts";
import { rng } from "../gfxLook.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import type { Built, Ctx } from "../gfx.ts";
import { neonFrame, neonLightAt, world, type NeonItem, type RGB } from "../gfxPlan.ts";
import { lightPower, lightReach } from "../lightBudget.ts";
import { deadMask, flickerGain, flickerPhase } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import {
  BARE, bentPath, FLEX, GLASS, NEON_BEND, NEON_TUBE_D, neonCenterZ, neonCheck, neonLayout, type NeonLayout, neonLevels, neonRgb, neonSpan,
  type NeonDesign,
} from "./neonPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
const rgb = (c: RGB) => vec3(c[0], c[1], c[2]);
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const TUBE_R = NEON_TUBE_D / 2;
const HALO_INNER = 3;
const HALO_OUTER = 6;
const tubeColor: Record<NeonDesign, string> = { glassTube: "#ff0874", bareTube: "#ff2808", ledFlex: "#008cff" };

// --------------------------------------------------------------------------------------------- colors
const lum = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const linearLuminance = (hex: string) => lum(new THREE.Color(hex).toArray());
const clamp = (c: number[]): RGB => c.map(v => Math.min(1, Math.max(0, v)));
const richer = (c: RGB, k: number): RGB => clamp(c.map(v => lum(c) + (v - lum(c)) * k));
const warmer = (c: RGB, k: number): RGB => clamp([c[0] + 0.07 * k, c[1] * (1 - 0.05 * k), c[2] * (1 - 0.2 * k)]);
const brightest = (c: RGB): RGB => { const top = Math.max(...c, 1e-6); return c.map(v => v / top); };

// --------------------------------------------------------------------------------------------- geometry
/** Vertices of many tubes in one buffer; each vertex knows its segment's brightness and color. */
class Mesher {
  position: number[] = []; normal: number[] = []; index: number[] = []; lit: number[] = []; color: number[] = [];
  ranges = new Map<number, [number, number]>();
  tube(path: THREE.Vector3[], o: { radius: number; segment?: number; color?: RGB; flat?: { width: number; height: number }; radial?: number }) {
    const radial = o.radial ?? 10, n = path.length;
    const from = this.position.length / 3;
    const color = o.color ?? [0, 0, 0];
    const tangents = path.map((p, i) => path[Math.min(n - 1, i + 1)].clone().sub(path[Math.max(0, i - 1)]).normalize());
    let normal = new THREE.Vector3();
    const flat = o.flat;
    for (let i = 0; i < n; i++) {
      const t = tangents[i];
      let side: THREE.Vector3, up: THREE.Vector3;
      if (flat) { // in-plane path: the profile's up is +z, the face
        side = V(0, 0, 1).cross(t).normalize();
        up = t.clone().cross(side).normalize();
      } else {
        if (i === 0) {
          normal = Math.abs(t.z) < 0.9 ? V(0, 0, 1).cross(t).normalize() : V(0, 1, 0).cross(t).normalize();
        } else normal = normal.clone().sub(t.clone().multiplyScalar(normal.dot(t))).normalize();
        side = normal;
        up = t.clone().cross(normal).normalize();
      }
      const steps = radial;
      for (let j = 0; j <= steps; j++) {
        const a = flat ? (j / steps) * Math.PI : (j / steps) * 2 * Math.PI;
        const c = Math.cos(a), s = Math.sin(a);
        const dx = flat ? c * flat.width / 2 : c * o.radius, dz = flat ? s * flat.height : s * o.radius;
        const radialDir = flat ? side.clone().multiplyScalar(c / (flat.width / 2)).addScaledVector(up, s / flat.height).normalize()
          : side.clone().multiplyScalar(c).addScaledVector(up, s);
        this.position.push(path[i].x + side.x * dx + up.x * dz, path[i].y + side.y * dx + up.y * dz, path[i].z + side.z * dx + up.z * dz);
        this.normal.push(radialDir.x, radialDir.y, radialDir.z);
        this.lit.push(0);
        this.color.push(color[0], color[1], color[2]);
      }
    }
    const row = radial + 1;
    for (let i = 0; i + 1 < n; i++) for (let j = 0; j < row - 1; j++) {
      const a = from + i * row + j, b = a + 1, c = a + row, d = c + 1;
      this.index.push(a, b, c, b, d, c);
    }
    if (o.segment !== undefined) {
      const known = this.ranges.get(o.segment);
      const end = this.position.length / 3;
      this.ranges.set(o.segment, [known ? known[0] : from, end]);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute("neonLit", new THREE.Float32BufferAttribute(this.lit, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("neonColor", new THREE.Float32BufferAttribute(this.color, 3));
    g.setIndex(this.index);
    return g;
  }
}

/** Instances of one part (a post, a clip, a bolt) placed by matrices, in one draw. */
function instances(geometry: THREE.BufferGeometry, material: THREE.Material, parts: THREE.Matrix4[]) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, parts.length));
  parts.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = parts.length;
  mesh.visible = parts.length > 0;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  return mesh;
}
const axisZ = () => new THREE.CylinderGeometry(1, 1, 1, 10).rotateX(Math.PI / 2); // a unit cylinder along z, centered

/** The end of a path turned 90 degrees toward the wall (a quarter circle of NEON_BEND) and run straight down to z = `inside`. */
function tailEnd(points: THREE.Vector3[], inside: number) {
  const kept = [...points];
  let left = NEON_BEND;
  while (kept.length > 2) {
    const d = kept.at(-1)!.distanceTo(kept.at(-2)!);
    if (left <= d) break;
    left -= d;
    kept.pop();
  }
  const end = kept.at(-1)!, before = kept.at(-2)!, d = end.distanceTo(before);
  const t = end.clone().sub(before).normalize();
  const q = end.clone().addScaledVector(t, -Math.min(left, d * 0.95));
  kept[kept.length - 1] = q;
  const turn: THREE.Vector3[] = [];
  for (let k = 1; k <= 8; k++) {
    const a = (k / 8) * Math.PI / 2;
    turn.push(q.clone().addScaledVector(t, NEON_BEND * Math.sin(a)).add(V(0, 0, -NEON_BEND * (1 - Math.cos(a)))));
  }
  const hole = turn.at(-1)!.clone();
  return { path: [...kept, ...turn, hole.clone().setZ(inside)], hole };
}

/** A tube path with both ends bent back toward the wall; `holes` are where it meets the tray. */
function tailed(path: THREE.Vector3[], inside: number) {
  const first = tailEnd(path, inside);
  const second = tailEnd([...first.path].reverse(), inside);
  return { path: second.path, holes: [first.hole, second.hole] };
}

/** Points of a path spaced `every` apart, as [point, tangent]; never nearer than `edge` to either end. */
function along(path: THREE.Vector3[], every: number, edge: number) {
  const total = path.slice(1).reduce((s, p, i) => s + p.distanceTo(path[i]), 0);
  const count = Math.max(2, Math.round((total - 2 * edge) / every) + 1);
  const out: [THREE.Vector3, THREE.Vector3][] = [];
  for (let k = 0; k < count; k++) {
    let d = total < 2 * edge ? total / 2 : edge + (k / (count - 1)) * (total - 2 * edge);
    if (total < 2 * edge && k > 0) break;
    for (let i = 0; i + 1 < path.length; i++) {
      const len = path[i].distanceTo(path[i + 1]);
      if (d <= len || i + 2 === path.length) {
        const t = path[i + 1].clone().sub(path[i]).normalize();
        out.push([path[i].clone().addScaledVector(t, Math.min(d, len)), t]);
        break;
      }
      d -= len;
    }
  }
  return out;
}

// --------------------------------------------------------------------------------------------- the glow
function glowMaterials(x: Fitted, design: NeonDesign) {
  const flex = design === "ledFlex";
  const lit = attribute("neonLit", "float");
  const color = attribute("neonColor", "vec3");
  const facing = dot(normalWorld, cameraPosition.sub(positionWorld).normalize()).abs();
  // Only a narrow stripe facing the eye runs white-hot. The sides emit the tube color.
  const hot = facing.pow(flex ? 12 : 18).mul(0.85);
  const glow = mix(color, vec3(color.r.max(color.g).max(color.b)), hot).mul(1.35).mul(lit);
  const off: RGB = [0.62, 0.64, 0.62];
  const core = x.fitted({ color: off, roughness: flex ? 0.5 : 0.1, metalness: 0,
    albedoNode: mix(rgb(off), color.mul(0.08), lit), emissionNode: glow, elementMask: true });
  const haze = (opacity: number, grow: number) => {
    const material = x.fitted({ color: [0, 0, 0], roughness: 1, metalness: 0, emissionNode: color.mul(1.15), seeThrough: true, haloOnly: true, elementMask: true });
    material.blending = THREE.AdditiveBlending;
    // On a round shell, 1 - cos^2 is squared distance from the projected centerline in shell radii.
    // Leave the hot center visible, then feather the colored halo down to zero at the silhouette.
    const offset2 = facing.mul(facing).oneMinus();
    const profile = offset2.smoothstep(0, 1 / (grow * grow)).mul(facing.pow(3)).mul(opacity).mul(lit);
    // Fade the outer shell out above the lip, including where the tube ends bend into the tray.
    material.opacityNode = design === "glassTube" && grow === HALO_OUTER
      ? profile.mul(positionLocal.z.smoothstep(GLASS.lip, GLASS.lip + TUBE_R)) : profile;
    return material;
  };
  return { core, haze1: haze(0.65, HALO_INNER), haze2: haze(0.28, HALO_OUTER) };
}

// ------------------------------------------------------------------------------------------------ build
/** What the tubes need besides their glass: the meshers for glass, glow and wire, and the matrices of supports, boots and plugs. */
type Parts = ReturnType<typeof strokeParts>;

/** Per stroke: the glass (and its glow) as bent tubes, and each design's own parts at the tube (supports, boots, wires, plugs). */
function strokeParts(design: NeonDesign, layout: NeonLayout, colors: RGB[], lengths: number[], seed: number) {
  const zc = neonCenterZ(design);
  const raceTop = raceTopOf(layout);
  const glass = new Mesher(), halo1 = new Mesher(), halo2 = new Mesher();
  const pads: [number, number][] = [];
  const supports: THREE.Matrix4[] = [], clips: THREE.Matrix4[] = [], collars: THREE.Matrix4[] = [];
  const boots: THREE.Matrix4[] = [], plugs: THREE.Matrix4[] = [], feeds: THREE.Matrix4[] = [];
  const wireMesh = new Mesher(), wireMesh2 = new Mesher();
    const random = rng(seed + 101);

  layout.strokes.forEach((stroke, i) => {
    const raw = stroke.points;
    const tangentAt = (path: THREE.Vector3[], end: boolean) => end
      ? path.at(-1)!.clone().sub(path.at(-2)!).normalize() : path[0].clone().sub(path[1]).normalize();
    let path: THREE.Vector3[];
    if (design === "glassTube") {
      // each end bends 90 degrees back and goes through the tray, into the box where its electrode sits
      const inplane = bentPath(raw.map(p => [p[0], p[1], zc])).map(p => V(p[0], p[1], p[2]));
      const tails = tailed(inplane, GLASS.box - 0.004);
      path = tails.path;
      for (const e of tails.holes) collars.push(new THREE.Matrix4().compose(V(e.x, e.y, GLASS.box + 0.002), new THREE.Quaternion(), V(0.0125, 0.0125, 0.004)));
    } else {
      path = bentPath(raw.map(p => [p[0], p[1], zc])).map(p => V(p[0], p[1], p[2]));
    }
    const flat = design === "ledFlex" ? { width: FLEX.width, height: FLEX.height } : undefined;
    const c = colors[i];
    glass.tube(path, { radius: TUBE_R, segment: i, color: c, flat, radial: flat ? 10 : 12 });
    const radius = flat ? flat.width / 2 : TUBE_R;
    halo1.tube(path, { radius: radius * HALO_INNER, segment: i, color: c, radial: 12 });
    halo2.tube(path, { radius: radius * HALO_OUTER, segment: i, color: c, radial: 12 });
    const body = design === "glassTube" ? path.filter(p => p.z > zc - 0.002) : path;
    // supports hold the tube every so often and never at its very end
    if (design !== "ledFlex") {
      const every = design === "glassTube" ? 0.22 : 0.2;
      for (const [p, t] of along(body, every, 0.03)) {
        const z0 = design === "glassTube" ? GLASS.box : 0.002, z1 = zc - TUBE_R;
        supports.push(new THREE.Matrix4().compose(V(p.x, p.y, (z0 + z1) / 2), new THREE.Quaternion(), V(0.0035, 0.0035, z1 - z0)));
        clips.push(new THREE.Matrix4().compose(p.clone().setZ(zc), new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), t),
          V(TUBE_R * 1.45, TUBE_R * 1.45, 0.007)));
        pads.push([p.x, p.y]);
      }
    }
    if (design === "bareTube") {
      for (const atEnd of [false, true]) {
        const t = tangentAt(path, atEnd), e = (atEnd ? path.at(-1)! : path[0]).clone();
        const bootLen = Math.min(0.03, 0.45 * lengths[i]);
        const mid = e.clone().addScaledVector(t, -bootLen / 2);
        boots.push(new THREE.Matrix4().compose(mid, new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), t), V(TUBE_R * 1.6, TUBE_R * 1.6, bootLen)));
        // the GTO wire leaves the boot, drops behind the letters and runs to the raceway
        const out = e.clone().addScaledVector(t, 0.02), jitter = (random() - 0.5) * 0.01;
        const wire = bentPath([[e.x, e.y, e.z], [out.x, out.y, out.z], [out.x, out.y, 0.03], [out.x + jitter, raceTop - 0.012, 0.03],
          [out.x + jitter, raceTop - 0.03, 0.03]], 0.012).map(p => V(p[0], p[1], p[2]));
        (i % 2 ? wireMesh2 : wireMesh).tube(wire, { radius: 0.0028, radial: 6 });
      }
    }
    if (design === "ledFlex") {
      for (const atEnd of [false, true]) {
        const t = tangentAt(path, atEnd), e = (atEnd ? path.at(-1)! : path[0]).clone();
        const angle = Math.atan2(t.y, t.x);
        plugs.push(new THREE.Matrix4().compose(e.clone().addScaledVector(t, 0.004).setZ(zc + FLEX.height / 2),
          new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), angle), V(1, 1, 1)));
        if (!atEnd) { // the supply wire goes back through the plate to the wall
          const length = FLEX.standoff + FLEX.acrylic - 0.03;
          feeds.push(new THREE.Matrix4().compose(V(e.x, e.y, 0.03 + length / 2), new THREE.Quaternion(), V(0.0027, 0.0027, length)));
        }
      }
    }
  });
  return { glass, halo1, halo2, pads, supports, clips, collars, boots, plugs, feeds, wireMesh, wireMesh2 };
}

const raceTopOf = (layout: NeonLayout) => -(layout.h / 2) - 0.02;

type Materials = { dark: THREE.Material; steel: THREE.Material; rubber: THREE.Material; metal: (c: RGB, rough: number, metal: number) => THREE.Material };

/** The mounting hardware of each design, added to `group`: tray and raceway, acrylic on bolts, or raceway with boots and wire. */
function hardwareFor(design: NeonDesign, group: THREE.Group, p: Parts, size: { W: number; H: number; raceTop: number }, fitted: Fitted, m: Materials) {
  const { dark, steel, rubber, metal } = m;
  const { W, H, raceTop } = size;
  const { pads, supports, clips, collars, boots, plugs, feeds, wireMesh, wireMesh2 } = p;
  if (design === "glassTube") {
    const tray = new THREE.Mesh(new THREE.BoxGeometry(W, H, GLASS.box), dark);
    tray.position.set(0, 0, GLASS.box / 2);
    group.add(tray);
    const lip = 0.012, lipZ = (GLASS.lip + GLASS.box) / 2, lipDepth = GLASS.lip - GLASS.box;
    for (const [w, h, px, py] of [[W, lip, 0, H / 2 - lip / 2], [W, lip, 0, -H / 2 + lip / 2], [lip, H, W / 2 - lip / 2, 0], [lip, H, -W / 2 + lip / 2, 0]]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, lipDepth), dark);
      bar.position.set(px, py, lipZ);
      group.add(bar);
    }
    const rw = Math.max(0.3, 0.7 * W), rh = 0.07, rd = 0.06;
    const raceway = new THREE.Mesh(new THREE.BoxGeometry(rw, rh, rd), steel);
    raceway.position.set(0, -H / 2 - rh / 2, rd / 2);
    group.add(raceway);
    const seam = new THREE.Mesh(new THREE.BoxGeometry(rw - 0.02, 0.004, 0.003), dark);
    seam.position.set(0, -H / 2 - rh / 2, rd + 0.0015);
    group.add(seam);
    group.add(instances(axisZ(), rubber, collars));
  } else if (design === "ledFlex") {
    const plateZ = FLEX.standoff + FLEX.acrylic / 2;
    const acrylic = fitted.fitted({ color: [0.82, 0.9, 0.95], roughness: 0.04, metalness: 0, seeThrough: true });
    const view = cameraPosition.sub(positionWorld).normalize();
    acrylic.opacityNode = dot(normalWorld, view).abs().oneMinus().pow(3).mul(0.5).add(0.05);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(W, H, FLEX.acrylic), acrylic);
    plate.position.set(0, 0, plateZ);
    group.add(plate);
    const edgeMaterial = fitted.fitted({ color: [0.9, 0.96, 1], roughness: 0.05, metalness: 0, seeThrough: true });
    edgeMaterial.opacityNode = float(0.55);
    for (const [w, h, px, py] of [[W, 0.002, 0, H / 2], [W, 0.002, 0, -H / 2], [0.002, H, W / 2, 0], [0.002, H, -W / 2, 0]]) {
      const edge = new THREE.Mesh(new THREE.BoxGeometry(w, h, FLEX.acrylic + 0.001), edgeMaterial);
      edge.position.set(px, py, plateZ);
      group.add(edge);
    }
    // four bolts at the corners, more along a long edge
    const inset = 0.022, across = Math.max(1, Math.ceil((W - 2 * inset) / 0.7));
    const bolts: [number, number][] = [];
    for (let k = 0; k <= across; k++) for (const s of [-1, 1]) bolts.push([-W / 2 + inset + (k / across) * (W - 2 * inset), s * (H / 2 - inset)]);
    group.add(instances(new THREE.CylinderGeometry(1, 1, 1, 12).rotateX(Math.PI / 2), steel,
      bolts.map(([bx, by]) => new THREE.Matrix4().compose(V(bx, by, FLEX.standoff / 2), new THREE.Quaternion(), V(0.0075, 0.0075, FLEX.standoff)))));
    group.add(instances(new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2), steel,
      bolts.map(([bx, by]) => new THREE.Matrix4().compose(V(bx, by, FLEX.standoff + FLEX.acrylic), new THREE.Quaternion(), V(0.0105, 0.0105, FLEX.bolt)))));
    const plugGeometry = new THREE.BoxGeometry(0.014, FLEX.width + 0.004, FLEX.height + 0.003);
    group.add(instances(plugGeometry, metal([0.82, 0.82, 0.8], 0.5, 0), plugs));
    group.add(instances(axisZ(), rubber, feeds));
    const driver = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.06, 0.03), dark);
    driver.position.set(Math.min(W / 2 - 0.12, 0.25 * W), -H / 2 + 0.07, 0.015);
    group.add(driver);
  } else {
    const rw = W, rh = 0.085;
    const raceway = new THREE.Mesh(new THREE.BoxGeometry(rw, rh, BARE.raceway), steel);
    raceway.position.set(0, raceTop - rh / 2, BARE.raceway / 2);
    group.add(raceway);
    const cover = new THREE.Mesh(new THREE.BoxGeometry(rw - 0.016, rh - 0.016, 0.004), metal([0.5, 0.51, 0.53], 0.35, 0.85));
    cover.position.set(0, raceTop - rh / 2, BARE.raceway + 0.002);
    group.add(cover);
    for (const s of [-1, 1]) { // knockouts the wire enters by
      const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.02, 14), dark);
      stub.position.set(s * rw * 0.38, raceTop + 0.01, 0.03);
      group.add(stub);
    }
    group.add(instances(new THREE.BoxGeometry(0.026, 0.026, 0.003), dark,
      pads.map(([px, py]) => new THREE.Matrix4().makeTranslation(px, py, 0.0015))));
    group.add(instances(axisZ(), rubber, boots));
    for (const [mesher, color] of [[wireMesh, [0.5, 0.03, 0.03]], [wireMesh2, [0.72, 0.72, 0.66]]] as const) {
      if (mesher.index.length) group.add(new THREE.Mesh(mesher.geometry(), metal(color as unknown as RGB, 0.5, 0)));
    }
  }
  if (design !== "ledFlex") {
    group.add(instances(axisZ(), dark, supports));
    group.add(instances(axisZ(), dark, clips));
  }
}

/** How bright a lit tube is over the local white: 1,000 cd/m2 or more of gas or LED light by a lit wall's 50 or so (the render clips it). */
export const NEON_GLOW = 20;
/** A neon piece's light at full ([spill]): its tubes (13 mm across, `tubeLength` meters in all) at NEON_GLOW. */
export function neonLight(tubeLength: number, relativeLuminance = 1) {
  const power = lightPower(NEON_TUBE_D * tubeLength, NEON_GLOW * relativeLuminance);
  return { power, radius: lightReach(power) };
}

// ------------------------------------------------------------------------------------------------ build
export function makeNeon(x: Ctx, it: NeonItem): Built {
  neonCheck(it);
  const design = designOf(it).id as NeonDesign;
  if (!x.fitted) throw new Error(`graphic "${it.name}" (neon) requires scan fitting`);
  const fitted = { ...x, fitted: x.fitted };
  const layout = neonLayout(it);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const festive = treatments.includes("festive");
  const base = neonRgb(it.color ?? tubeColor[design]);
  const warm1 = festive ? richer(warmer(base, 1), 1.25) : base;
  const warm2 = festive ? richer(warmer(brightest(mix2(base, [1, 0.7, 0.2], 0.45)), 1.5), 1.15) : base;
  const n = layout.strokes.length;
  const colors = layout.strokes.map((_, i) => festive && i % 2 ? warm2 : warm1);
  const dead = x.deadBulbSeed === undefined ? Array<boolean>(n).fill(false) : deadMask(x.deadBulbSeed, n);
  const alive = dead.map(d => !d);
  const lengths = layout.strokes.map(s => s.points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - s.points[i][0], p[1] - s.points[i][1]), 0));
  const span = neonSpan(it);
  const root = faceGroup(world(it.at.u, it.at.v, it.at.y), { u: it.at.u + it.normal.u, v: it.at.v + it.normal.v });

  const { core, haze1, haze2 } = glowMaterials(fitted, design);
  const metal = (color: RGB, roughness: number, metalness: number) => fitted.fitted({ color, roughness, metalness });
  const dark = fitted.fitted({ color: [0.035, 0.036, 0.04], roughness: 0.55, metalness: 0.25, wearRivets: design !== "glassTube" });
  const steel = metal([0.42, 0.43, 0.45], 0.4, 0.85);
  const rubber = metal([0.05, 0.05, 0.055], 0.8, 0);

  const raceTop = raceTopOf(layout);
  const parts = strokeParts(design, layout, colors, lengths, x.seed);
  const { glass, halo1, halo2 } = parts;
  const group = new THREE.Group();
  root.add(group);
  hardwareFor(design, group, parts, { W: span.w, H: span.h, raceTop }, fitted, { dark, steel, rubber, metal });


  // ----------------------------------------------------------------------------------------- the tubes and glow
  const coreMesh = new THREE.Mesh(glass.geometry(), core);
  const glow1 = new THREE.Mesh(halo1.geometry(), haze1), glow2 = new THREE.Mesh(halo2.geometry(), haze2);
  for (const mesh of [glow1, glow2]) { mesh.layers.set(GFX_SEE_THROUGH_LAYER); mesh.frustumCulled = false; }
  coreMesh.frustumCulled = false;
  root.add(coreMesh, glow1, glow2);
  x.e.scene.add(root);

  const litAttributes = [coreMesh, glow1, glow2].map(m => m.geometry.getAttribute("neonLit") as THREE.BufferAttribute);
  const meshers = [glass, halo1, halo2];
  const setLevels = (levels: number[]) => {
    litAttributes.forEach((attr, k) => {
      layout.strokes.forEach((_, i) => {
        const [a, b] = meshers[k].ranges.get(i)!;
        (attr.array as Float32Array).fill(levels[i], a, b);
      });
      attr.needsUpdate = true;
    });
  };

  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  const totalLength = lengths.reduce((s, v) => s + v, 0);
  const weigh = (levels: number[]) => levels.reduce((s, v, i) => s + v * lengths[i], 0) / totalLength;
  // [spill] a line light along the piece: its tubes' glowing area at NEON_GLOW times the local white
  // spillTint normalizes the hue. Set power and reach from the chosen color's linear luminance
  // relative to this design's full-power default.
  const relativeLuminance = it.color ? Math.min(1, linearLuminance(it.color) / linearLuminance(tubeColor[design])) : 1;
  const full = neonLight(totalLength, relativeLuminance);
  const { right } = neonFrame(it);
  const light: PieceLight = {
    name: it.name, at: neonLightAt(it), span: right.map(v => v * span.w / 2) as [number, number, number], color: base,
    radius: full.radius,
    power: t => {
      if (t < it.t0 || t >= (it.until ?? Infinity)) return 0;
      const levels = neonLevels(it, x.seed, t - it.t0, alive);
      return weigh(levels) * full.power *
        (flicker ? flickerGain(t, phase) : 1);
    },
    colorAt: t => {
      const levels = neonLevels(it, x.seed, Math.max(0, t - it.t0), alive);
      const sum = levels.reduce((s, v, i) => s + v * lengths[i], 0);
      if (!(sum > 0)) return colors[0];
      return [0, 1, 2].map(k => levels.reduce((s, v, i) => s + v * lengths[i] * colors[i][k], 0) / sum);
    },
  };

  const cap = it.text === undefined ? undefined : it.cap ?? 0.35;
  return {
    objects: [root], lights: [light],
    metrics: `neon "${it.name}" ${design} ${span.w.toFixed(2)}x${span.h.toFixed(2)} m, ${it.text === undefined ? it.shape : `capitals ${cap!.toFixed(3)} m`}, ${n} tubes, ${dead.filter(Boolean).length} dead`,
    step: s => setLevels(neonLevels(it, x.seed, s, alive)),
  };
}

function mix2(a: RGB, b: RGB, k: number): RGB { return a.map((v, i) => v * (1 - k) + b[i] * k); }

/**
 * Marquee bulb letters on a wall: a word in capitals, built as a sign shop would. Three designs, all drawn with fitted
 * materials (the scan's light falls on them) and all standing well over 0.08 m off the wall's visible front on hardware
 * that bridges the gap:
 *
 *   theater          channel letters (a metal return, a lit acrylic face) standing in a marquee box: a sheet metal
 *                    cabinet with a brass rim, and a ring of bulbs on a brass band round its face
 *   carnival         painted wooden letters with a drop shadow on a painted board, which stands off the wall on
 *                    blocks; colored bulbs along every stroke
 *   cagedIndustrial  steel letters (dark returns, bright faces, rivets) on pipe standoffs between two pipe rails, a
 *                    caged bulb along every stroke
 *
 * A bulb is real: a threaded socket on a flange, a glass envelope (see-through) with a filament coil that glows, and a
 * halo on the see-through layer; the caged ones add a wire guard. Bulbs are instanced (one InstancedMesh a part, at
 * most 2,000 bulbs). The letters come on one by one (0.25 s each), then the bulbs chase. One warm piece light lights the
 * scan, its power following the lit fraction.
 *
 * Draw calls of a default piece (one InstancedMesh or Mesh each; see-through ones are drawn in the second pass):
 * theater 10, carnival 11, cagedIndustrial 9 (the metrics line says each piece's).
 */
import * as THREE from "three/webgpu";
import { attribute, cameraPosition, dot, instancedBufferAttribute, instancedDynamicBufferAttribute, mix, normalWorld, positionWorld, vec3 } from "three/tsl";
import { designOf } from "../gfxDesign.ts";
import { faceGroup } from "../gfxFace.ts";
import { kelvinColor, rng } from "../gfxLook.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import type { Built, Ctx } from "../gfx.ts";
import { marqueeFrame, marqueeLightAt, world, type MarqueeItem, type RGB } from "../gfxPlan.ts";
import { lightPower, lightReach } from "../lightBudget.ts";
import { deadMask, flickerGain, flickerPhase, plateUv } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import {
  bulbLevels, CARNIVAL, INDUSTRIAL, letterLevel, marqueeCheck, marqueeLayout, marqueeRgb, THEATER, type MarqueeDesign, type MarqueeLayout,
} from "./marqueePlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
type Vec = THREE.Vector3;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// --------------------------------------------------------------------------------------------- colors
const lum = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const clamp3 = (c: number[]): RGB => c.map(v => Math.min(1, Math.max(0, v)));
const richer = (c: RGB, k: number): RGB => clamp3(c.map(v => lum(c) + (v - lum(c)) * k));
const warmer = (c: RGB, k: number): RGB => clamp3([c[0] + 0.07 * k, c[1] * (1 - 0.05 * k), c[2] * (1 - 0.2 * k)]);
const scaled = (c: RGB, k: number): RGB => c.map(v => v * k);
const mix2 = (a: RGB, b: RGB, k: number): RGB => a.map((v, i) => v * (1 - k) + b[i] * k);

/** The colored bulbs of a carnival, which cycle along the lettering. */
const CARNIVAL_BULBS: RGB[] = [[1, 0.1, 0.07], [1, 0.58, 0.08], [0.12, 0.85, 0.28], [0.15, 0.42, 1]];
/** The paints of carnival letters, one a letter in turn. */
const CARNIVAL_PAINT: RGB[] = [[0.66, 0.07, 0.05], [0.92, 0.72, 0.14], [0.05, 0.35, 0.55], [0.08, 0.45, 0.2], [0.85, 0.32, 0.05]];

// --------------------------------------------------------------------------------------------- geometry
/**
 * Boxes and cylinders in one buffer. With `track` every vertex also carries a color (`mqColor`) and a lit level
 * (`mqLit`, which `step` fills letter by letter from the ranges `group` recorded).
 */
class Solid {
  position: number[] = []; normal: number[] = []; index: number[] = []; lit: number[] = []; color: number[] = [];
  ranges = new Map<number, [number, number]>();
  current: RGB = [0.5, 0.5, 0.5];
  track: boolean;
  constructor(track = false) { this.track = track; }
  get count() { return this.position.length / 3; }
  group(id: number, add: () => void) {
    const from = this.count;
    add();
    const known = this.ranges.get(id);
    this.ranges.set(id, [known ? known[0] : from, this.count]);
  }
  private vertex(p: Vec, n: Vec) {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    if (this.track) { this.lit.push(0); this.color.push(...this.current); }
  }
  /** A quad seen counterclockwise from outside (its normal `n`), corners given in that order. */
  private quad(a: Vec, b: Vec, c: Vec, d: Vec, n: Vec) {
    const from = this.count;
    for (const p of [a, b, c, d]) this.vertex(p, n);
    this.index.push(from, from + 1, from + 2, from, from + 2, from + 3);
  }
  /** A box on a right-handed basis (ex, ey, ez) with half sizes (hx, hy, hz); `skip` names faces to leave out, like "-z". */
  box(center: Vec, ex: Vec, ey: Vec, ez: Vec, hx: number, hy: number, hz: number, skip: string[] = []) {
    const faces: [string, Vec, Vec, Vec, number, number, number][] = [
      ["+z", ez, ex, ey, hz, hx, hy], ["-z", ez.clone().negate(), ey, ex, hz, hy, hx],
      ["+x", ex, ey, ez, hx, hy, hz], ["-x", ex.clone().negate(), ez, ey, hx, hz, hy],
      ["+y", ey, ez, ex, hy, hz, hx], ["-y", ey.clone().negate(), ex, ez, hy, hx, hz],
    ];
    for (const [name, n, u, v, hn, hu, hv] of faces) {
      if (skip.includes(name)) continue;
      const c = center.clone().addScaledVector(n, hn);
      const at = (su: number, sv: number) => c.clone().addScaledVector(u, su * hu).addScaledVector(v, sv * hv);
      this.quad(at(-1, -1), at(1, -1), at(1, 1), at(-1, 1), n);
    }
  }
  /** An axis-aligned box from its center and full sizes; the back (-z) is against the wall unless asked for. */
  slab(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, skip: string[] = ["-z"]) {
    this.box(V(cx, cy, cz), V(1, 0, 0), V(0, 1, 0), V(0, 0, 1), sx / 2, sy / 2, sz / 2, skip);
  }
  /** A bar between two points in the xy plane, `w` wide (in the plane) from z0 to z1; its ends are flat. */
  bar(a: [number, number], b: [number, number], w: number, z0: number, z1: number, skip: string[] = ["-z"]) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (!(len > 1e-6)) return;
    const ex = V(dx / len, dy / len, 0), ey = V(-dy / len, dx / len, 0);
    this.box(V((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (z0 + z1) / 2), ex, ey, V(0, 0, 1), len / 2, w / 2, (z1 - z0) / 2, skip);
  }
  /** A cylinder from `a` to `b`; `caps` says which ends are closed. */
  cylinder(a: Vec, b: Vec, r: number, caps: "both" | "top" | "none" = "both", segments = 12) {
    const axis = b.clone().sub(a);
    const len = axis.length();
    if (!(len > 1e-9)) return;
    axis.divideScalar(len);
    const helper = Math.abs(axis.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
    const u = helper.clone().cross(axis).normalize(), v = axis.clone().cross(u);
    const ring = (k: number, at: Vec) => {
      const t = (k / segments) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
      const radial = u.clone().multiplyScalar(c).addScaledVector(v, s);
      return { radial, p: at.clone().addScaledVector(radial, r) };
    };
    for (let k = 0; k < segments; k++) {
      const a0 = ring(k, a), a1 = ring(k + 1, a), b0 = ring(k, b), b1 = ring(k + 1, b);
      const from = this.count;
      this.vertex(a0.p, a0.radial); this.vertex(a1.p, a1.radial); this.vertex(b1.p, b1.radial); this.vertex(b0.p, b0.radial);
      this.index.push(from, from + 1, from + 2, from, from + 2, from + 3);
    }
    const cap = (at: Vec, n: Vec, flip: boolean) => {
      const from = this.count;
      this.vertex(at, n);
      for (let k = 0; k <= segments; k++) this.vertex(ring(k, at).p, n);
      for (let k = 0; k < segments; k++) this.index.push(...(flip ? [from, from + k + 2, from + k + 1] : [from, from + k + 1, from + k + 2]));
    };
    if (caps !== "none") cap(b, axis, false);
    if (caps === "both") cap(a, axis.clone().negate(), true);
  }
  /** A flat disc facing +z at height z: the face of a letter's rounded corner. */
  disc(x: number, y: number, z: number, r: number, segments = 10) {
    const from = this.count, n = V(0, 0, 1);
    this.vertex(V(x, y, z), n);
    for (let k = 0; k <= segments; k++) {
      const t = (k / segments) * Math.PI * 2;
      this.vertex(V(x + r * Math.cos(t), y + r * Math.sin(t), z), n);
    }
    for (let k = 0; k < segments; k++) this.index.push(from, from + k + 1, from + k + 2);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    if (this.track) {
      g.setAttribute("mqLit", new THREE.Float32BufferAttribute(this.lit, 1).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute("mqColor", new THREE.Float32BufferAttribute(this.color, 3));
    }
    g.setIndex(this.index);
    return plateUv(g); // wear (grime, rust) finds the solid's edges and bottom on its face
  }
}

/** Several geometries in one (position and normal only). */
function merge(list: THREE.BufferGeometry[]) {
  const position: number[] = [], normal: number[] = [], index: number[] = [];
  for (const g of list) {
    const base = position.length / 3, p = g.getAttribute("position"), n = g.getAttribute("normal"), ix = g.getIndex();
    for (let i = 0; i < p.count; i++) { position.push(p.getX(i), p.getY(i), p.getZ(i)); normal.push(n.getX(i), n.getY(i), n.getZ(i)); }
    if (ix) for (let i = 0; i < ix.count; i++) index.push(base + ix.getX(i));
    else for (let i = 0; i < p.count; i++) index.push(base + i);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  out.setIndex(index);
  return out;
}

// ------------------------------------------------------------------------------------- the bulb's parts
// Unit parts: a bulb's radius is 1 and +z is out of the wall from the flange's back (z = 0). Instanced and scaled by rb.
const lathe = (profile: [number, number][], segments = 18) =>
  new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments).rotateX(Math.PI / 2);

/** The glass: a neck, then a sphere (center 2.35, radius 1) closed at the top. */
function glassGeometry() {
  const profile: [number, number][] = [[0.62, 1.2], [0.63, 1.4]];
  for (let a = -50; a <= 90; a += 10) profile.push([Math.max(0, Math.cos((a * Math.PI) / 180)), 2.35 + Math.sin((a * Math.PI) / 180)]);
  return lathe(profile);
}
/** The threaded socket: three ridges between a flange and the glass. */
function socketGeometry() {
  const profile: [number, number][] = [[0, 0.25], [0.78, 0.25], [0.78, 0.33]];
  for (let k = 0; k < 3; k++) { const z = 0.33 + 0.28 * k; profile.push([0.8, z + 0.05], [0.9, z + 0.14], [0.8, z + 0.23]); }
  profile.push([0.7, 1.25], [0, 1.25]);
  return lathe(profile);
}
const flangeGeometry = () => { const s = new Solid(); s.cylinder(V(0, 0, 0), V(0, 0, 0.25), 1.35, "top", 16); return s.geometry(); };
/** The filament: a coil hairpin between two support wires, inside the glass. */
function filamentGeometry() {
  const pts = [[-0.18, 1.3], [-0.18, 2.0], [-0.12, 2.5], [-0.06, 2.0], [0, 2.5], [0.06, 2.0], [0.12, 2.5], [0.18, 2.0], [0.18, 1.3]];
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => V(x, 0, z)), false, "centripetal");
  return new THREE.TubeGeometry(curve, 48, 0.05, 5, false);
}
const haloGeometry = () => new THREE.SphereGeometry(3, 14, 9).translate(0, 0, 2.3);
/** A wire guard: four hoops over the bulb, rings round it, and legs down to the flange. */
function cageGeometry() {
  const R = 1.55, wire = 0.07;
  const parts: THREE.BufferGeometry[] = [];
  for (const yaw of [0, 45, 90, 135]) {
    const turn = (yaw * Math.PI) / 180;
    const at = (x: number, z: number) => V(x * Math.cos(turn), x * Math.sin(turn), z);
    const pts = [at(-R, 0.3), at(-R, 1.1), at(-R, 1.9)];
    for (let a = 170; a >= 10; a -= 20) pts.push(at(R * Math.cos((a * Math.PI) / 180), 1.9 + 1.8 * Math.sin((a * Math.PI) / 180)));
    pts.push(at(R, 1.9), at(R, 1.1), at(R, 0.3));
    parts.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, "centripetal"), 40, wire, 4, false));
  }
  for (const [z, r] of [[0.3, R], [0.8, R], [1.9, R], [3.1, 1.15]]) parts.push(new THREE.TorusGeometry(r, wire, 4, 22).translate(0, 0, z));
  return merge(parts);
}

// ------------------------------------------------------------------------------------------------ the bulbs
/** The bulbs: five instanced parts (a sixth, the cage, for the caged design) sharing one lit level and one color a bulb. */
function bulbParts(x: Fitted, design: MarqueeDesign, layout: MarqueeLayout, zBase: number, colors: RGB[]) {
  const n = layout.bulbs.length;
  const lit = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
  const tintArray = new Float32Array(3 * n);
  colors.forEach((c, i) => tintArray.set(c, 3 * i));
  const tintAttribute = new THREE.InstancedBufferAttribute(tintArray, 3);
  const level = () => instancedDynamicBufferAttribute(lit, "float") as unknown as THREE.Node<"float">;
  const tint = () => instancedBufferAttribute(tintAttribute, "vec3") as unknown as THREE.Node<"vec3">;
  const facing = dot(normalWorld, cameraPosition.sub(positionWorld).normalize()).abs();
  const plain = (color: RGB, roughness: number, metalness: number) => x.fitted({ color, roughness, metalness });
  const scale = V(layout.rb, layout.rb, layout.rb);
  const place = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, n));
    const m = new THREE.Matrix4();
    layout.bulbs.forEach((b, i) => mesh.setMatrixAt(i, m.compose(V(b.x, b.y, zBase), new THREE.Quaternion(), scale)));
    mesh.count = n;
    mesh.visible = n > 0;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    return mesh;
  };
  const caged = design === "cagedIndustrial";
  const flangeColor: RGB = design === "theater" ? [0.03, 0.03, 0.035] : caged ? [0.78, 0.76, 0.7] : [0.1, 0.085, 0.07];
  const socketColor: RGB = design === "theater" ? [0.72, 0.54, 0.24] : caged ? [0.34, 0.35, 0.37] : [0.62, 0.63, 0.65];
  const flange = place(flangeGeometry(), plain(flangeColor, caged ? 0.3 : 0.55, 0));
  const socket = place(socketGeometry(), plain(socketColor, 0.38, 0.9));
  // the filament: dull tungsten when dark, white-hot in the bulb's color when lit
  const filament = place(filamentGeometry(), x.fitted({ color: [0.34, 0.33, 0.32], roughness: 0.4, metalness: 0.8,
    emissionNode: mix(tint(), vec3(1, 1, 1), 0.6).mul(level()).mul(2.6), elementMask: true }));
  // the glass: clear and faint, brighter at its edge; lit, it glows from within in the bulb's color (lacquered bulbs are deeper)
  const glassMaterial = x.fitted({ color: [0.9, 0.93, 0.95], roughness: 0.05, metalness: 0, seeThrough: true, elementMask: true,
    emissionNode: mix(tint(), vec3(1, 1, 1), facing.pow(2).mul(0.45)).mul(level()).mul(1.1) });
  glassMaterial.opacityNode = facing.oneMinus().pow(2.5).mul(0.55).add(0.1).add(level().mul(0.5));
  const glass = place(glassGeometry(), glassMaterial);
  const haloMaterial = x.fitted({ color: [0, 0, 0], roughness: 0.9, metalness: 0, seeThrough: true, haloOnly: true, elementMask: true,
    emissionNode: tint().mul(level()) });
  haloMaterial.opacityNode = facing.pow(2).mul(level()).mul(caged ? 0.2 : 0.28);
  const halo = place(haloGeometry(), haloMaterial);
  for (const mesh of [glass, halo]) mesh.layers.set(GFX_SEE_THROUGH_LAYER);
  const meshes = [flange, socket, filament, glass, halo];
  if (caged) {
    const cage = place(cageGeometry(), plain([0.5, 0.5, 0.52], 0.45, 0.85));
    cage.name = "cage"; // round wire: it gets no plate wear (gateWear)
    meshes.push(cage);
  }
  // what the meshes were given, for a test to read back
  for (const mesh of meshes) Object.assign(mesh.userData, { marqueeLit: lit.array, marqueeTint: tintArray });
  return { meshes, lit };
}


// ------------------------------------------------------------------------------------------- the letters
type Letter = MarqueeLayout["letters"][number];
type Look = { returns: RGB[]; faces: RGB[]; faceInset: number };
const FACE_LIFT = 0.0015; // the face stands this far above the return

/**
 * The letters as returns (solid, from z0 up `depth`) and faces (a thin skin a hair above them, inset by `faceInset`
 * each side), a color a letter. Every stroke is bars between its points and a rounded corner at each point.
 */
function letterSolids(layout: MarqueeLayout, z0: number, depth: number, look: Look) {
  const returns = new Solid(true), faces = new Solid(true);
  const { sw } = layout;
  const top = z0 + depth;
  const faceWidth = Math.max(sw * 0.4, sw - 2 * look.faceInset);
  layout.letters.forEach((letter, k) => {
    returns.current = look.returns[k];
    faces.current = look.faces[k];
    returns.group(k, () => {
      for (const stroke of letter.strokes) {
        for (let i = 0; i + 1 < stroke.length; i++) returns.bar(stroke[i], stroke[i + 1], sw, z0, top);
        for (const [px, py] of stroke) returns.cylinder(V(px, py, z0), V(px, py, top), sw / 2, "top");
      }
    });
    faces.group(k, () => {
      for (const stroke of letter.strokes) {
        for (let i = 0; i + 1 < stroke.length; i++) {
          faces.bar(stroke[i], stroke[i + 1], faceWidth, top + FACE_LIFT - 0.0001, top + FACE_LIFT, ["-z", "+x", "-x", "+y", "-y"]);
        }
        for (const [px, py] of stroke) faces.disc(px, py, top + FACE_LIFT, faceWidth / 2);
      }
    });
  });
  return { returns, faces };
}

/** Up to three points of a letter's strokes to stand it off the wall on: the leftmost, the rightmost and the one farthest from both. */
function anchors(letter: Letter): [number, number][] {
  const pts = letter.strokes.flat();
  const left = pts.reduce((a, p) => p[0] < a[0] ? p : a), right = pts.reduce((a, p) => p[0] > a[0] ? p : a);
  const far = pts.reduce((a, p) => Math.min(Math.hypot(p[0] - left[0], p[1] - left[1]), Math.hypot(p[0] - right[0], p[1] - right[1])) >
    Math.min(Math.hypot(a[0] - left[0], a[1] - left[1]), Math.hypot(a[0] - right[0], a[1] - right[1])) ? p : a);
  const out: [number, number][] = [];
  for (const p of [left, far, right]) if (out.every(q => Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.04)) out.push([p[0], p[1]]);
  return out;
}

// ------------------------------------------------------------------------------------------------ build
/** How bright a lit bulb's glass is over the local white. */
export const MARQUEE_BULB_GLOW = 15;

export function makeMarquee(x: Ctx, it: MarqueeItem): Built {
  marqueeCheck(it);
  const design = designOf(it).id as MarqueeDesign;
  if (!x.fitted) throw new Error(`graphic "${it.name}" (marquee) requires scan fitting`);
  const fx: Fitted = { ...x, fitted: x.fitted };
  const layout = marqueeLayout(it);
  const { bulbs, letters, w, h } = layout;
  const n = bulbs.length;
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const festive = treatments.includes("festive"), flicker = treatments.includes("flicker");
  const random = rng(x.seed + 211);

  // ------------------------------------------------------------------------------------- the bulbs' colors
  const lamp: RGB = it.bulbColor ? marqueeRgb(it.bulbColor) : kelvinColor(design === "cagedIndustrial" ? 2400 : 2700);
  const lampA: RGB = festive ? richer(warmer(lamp, 1), 1.25) : lamp;
  const lampB: RGB = festive ? richer(warmer(mix2(lamp, [1, 0.7, 0.2], 0.45), 1.5), 1.15) : lamp;
  // festive: two colors alternate in seeded runs of one or two bulbs along the chase
  const second: boolean[] = [];
  for (let flip = random() < 0.5, left = 1 + Math.floor(random() * 2), i = 0; i < n; i++) {
    second.push(flip);
    if (--left === 0) { flip = !flip; left = 1 + Math.floor(random() * 2); }
  }
  const colors: RGB[] = bulbs.map(b => {
    if (design === "carnival" && !it.bulbColor) {
      const c = CARNIVAL_BULBS[b.hue % CARNIVAL_BULBS.length];
      return festive ? richer(c, 1.25) : c;
    }
    return festive && second[b.order] ? lampB : lampA;
  });
  const dead = x.deadBulbSeed === undefined ? Array<boolean>(n).fill(false) : deadMask(x.deadBulbSeed, n);
  const alive = dead.map(d => !d);
  const jitter = (c: RGB, k = 0.08): RGB => scaled(c, 1 + (random() - 0.5) * 2 * k);

  // ---------------------------------------------------------------------------------- materials, solids
  const plain = (color: RGB, roughness: number, metalness: number) => fx.fitted({ color, roughness, metalness });
  const painted = (roughness: number, metalness: number) =>
    fx.fitted({ color: [0.6, 0.6, 0.6], roughness, metalness, albedoNode: attribute("mqColor", "vec3") });
  const root = faceGroup(world(it.at.u, it.at.v, it.at.y), { u: it.at.u + it.normal.u, v: it.at.v + it.normal.v });
  const group = new THREE.Group();
  root.add(group);
  const added: THREE.Mesh[] = [];
  const draw = (solid: Solid, material: THREE.Material) => {
    if (solid.count === 0) return undefined;
    const mesh = new THREE.Mesh(solid.geometry(), material);
    mesh.frustumCulled = false;
    group.add(mesh);
    added.push(mesh);
    return mesh;
  };
  const faceLit = fx.fitted({ color: [0.82, 0.8, 0.74], roughness: 0.3, metalness: 0, elementMask: true,
    albedoNode: mix(vec3(0.82, 0.8, 0.74), attribute("mqColor", "vec3"), 0.3),
    emissionNode: attribute("mqColor", "vec3").mul(attribute("mqLit", "float")).mul(1.15) });
  const per = <T,>(make: (k: number) => T) => letters.map((_, k) => make(k));
  let zBulb: number;
  let litFaces: THREE.Mesh | undefined, faceSolid: Solid | undefined;

  if (design === "theater") {
    const { box, rim, letter, band: lip } = THEATER, { band } = layout;
    const cabinet = new Solid();
    cabinet.slab(0, 0, box / 2, w, h, box);
    draw(cabinet, plain([0.2, 0.022, 0.032], 0.35, 0.1));
    const brass = new Solid();
    const rimZ = (0.1 + rim) / 2, rimDepth = rim - 0.1;
    brass.slab(0, h / 2 - 0.015, rimZ, w, 0.03, rimDepth); brass.slab(0, -h / 2 + 0.015, rimZ, w, 0.03, rimDepth);
    brass.slab(-w / 2 + 0.015, 0, rimZ, 0.03, h - 0.06, rimDepth); brass.slab(w / 2 - 0.015, 0, rimZ, 0.03, h - 0.06, rimDepth);
    const strip = band - 0.04, stripZ = box + lip / 2;
    brass.slab(0, h / 2 - band / 2, stripZ, w - 0.06, strip, lip); brass.slab(0, -h / 2 + band / 2, stripZ, w - 0.06, strip, lip);
    brass.slab(-w / 2 + band / 2, 0, stripZ, strip, h - 2 * band + 0.04, lip); brass.slab(w / 2 - band / 2, 0, stripZ, strip, h - 2 * band + 0.04, lip);
    draw(brass, plain([0.78, 0.58, 0.26], 0.32, 0.9));
    // hanging cleats over the top edge and a conduit that feeds the box from below
    const steel = new Solid();
    for (const s of [-1, 1]) steel.slab(s * w * 0.3, h / 2 + 0.02, 0.05, 0.14, 0.04, 0.1);
    steel.cylinder(V(-w * 0.3, -h / 2 - 0.14, 0.1), V(-w * 0.3, -h / 2, 0.1), 0.013);
    steel.cylinder(V(-w * 0.3, -h / 2 - 0.05, 0.1), V(-w * 0.3, -h / 2 - 0.03, 0.1), 0.018);
    draw(steel, plain([0.4, 0.41, 0.43], 0.4, 0.85));
    const look: Look = { returns: per(() => [0.03, 0.03, 0.035]), faces: per(() => lampA), faceInset: 0.007 };
    const solids = letterSolids(layout, box, letter, look);
    draw(solids.returns, painted(0.4, 0.3));
    litFaces = draw(solids.faces, faceLit);
    if (litFaces) litFaces.userData.marqueeFaces = true;
    faceSolid = solids.faces;
    zBulb = box + lip;
  } else if (design === "carnival") {
    const { standoff, board, letter, frame } = CARNIVAL;
    const boardTop = standoff + board;
    const boardSolid = new Solid();
    boardSolid.slab(0, 0, standoff + board / 2, w, h, board, ["-z"]);
    draw(boardSolid, plain([0.05, 0.08, 0.22], 0.55, 0));
    const trim = new Solid();
    trim.slab(0, h / 2 - 0.0225, boardTop + frame / 2, w, 0.045, frame); trim.slab(0, -h / 2 + 0.0225, boardTop + frame / 2, w, 0.045, frame);
    trim.slab(-w / 2 + 0.0225, 0, boardTop + frame / 2, 0.045, h - 0.09, frame); trim.slab(w / 2 - 0.0225, 0, boardTop + frame / 2, 0.045, h - 0.09, frame);
    draw(trim, plain([0.85, 0.76, 0.52], 0.5, 0));
    const blocks = new Solid();
    const across = Math.max(2, Math.ceil((w - 0.2) / 0.9) + 1);
    for (let k = 0; k < across; k++) for (const s of [-1, 1]) blocks.slab(-w / 2 + 0.1 + (k / (across - 1)) * (w - 0.2), s * (h / 2 - 0.07), standoff / 2, 0.06, 0.06, standoff);
    draw(blocks, plain([0.42, 0.28, 0.16], 0.85, 0));
    // the letters' painted drop shadow, on the board, down and to the right
    const shadow = new Solid();
    const dx = 0.016, dy = -0.018, sw = layout.sw + 0.012;
    for (const l of letters) for (const stroke of l.strokes) {
      for (let i = 0; i + 1 < stroke.length; i++) shadow.bar([stroke[i][0] + dx, stroke[i][1] + dy], [stroke[i + 1][0] + dx, stroke[i + 1][1] + dy], sw, boardTop, boardTop + 0.0125);
      for (const [px, py] of stroke) shadow.cylinder(V(px + dx, py + dy, boardTop), V(px + dx, py + dy, boardTop + 0.0125), sw / 2, "top");
    }
    draw(shadow, plain([0.02, 0.02, 0.03], 0.7, 0));
    const paint = per(k => jitter(CARNIVAL_PAINT[k % CARNIVAL_PAINT.length], 0.06));
    const look: Look = { returns: paint.map(c => scaled(c, 0.6)), faces: paint, faceInset: 0.006 };
    const solids = letterSolids(layout, boardTop, letter, look);
    draw(solids.returns, painted(0.7, 0));
    draw(solids.faces, painted(0.45, 0));
    zBulb = boardTop + letter + FACE_LIFT;
  } else {
    const { standoff, letter, pipe } = INDUSTRIAL;
    const { railY } = layout;
    const steel = new Solid();
    // two pipe rails across the back, on pipe standoffs with wall flanges
    const supports = Math.max(2, Math.ceil((w - 0.14) / 1.2) + 1);
    for (const s of [-1, 1]) {
      steel.cylinder(V(-w / 2, s * railY, 0.08), V(w / 2, s * railY, 0.08), pipe);
      for (let k = 0; k < supports; k++) {
        const px = -w / 2 + 0.07 + (k / (supports - 1)) * (w - 0.14);
        steel.cylinder(V(px, s * railY, 0), V(px, s * railY, 0.06), 0.012, "top");
        steel.cylinder(V(px, s * railY, 0), V(px, s * railY, 0.006), 0.035, "top", 16);
      }
    }
    // each letter on pipe standoffs from the wall, and rivets at the ends of its strokes
    for (const l of letters) for (const [px, py] of anchors(l)) {
      steel.cylinder(V(px, py, 0), V(px, py, standoff), 0.009, "top");
      steel.cylinder(V(px, py, 0), V(px, py, 0.005), 0.026, "top", 14);
    }
    const faceTop = standoff + letter + FACE_LIFT;
    for (const l of letters) for (const stroke of l.strokes) for (const p of [stroke[0], stroke[stroke.length - 1]]) {
      steel.cylinder(V(p[0], p[1], faceTop), V(p[0], p[1], faceTop + 0.005), 0.0085, "top", 8);
    }
    draw(steel, plain([0.36, 0.37, 0.39], 0.45, 0.85));
    const tone = per(() => jitter([1, 1, 1], 0.06));
    const look: Look = { returns: tone.map(t => scaled([0.17, 0.18, 0.19], t[0])), faces: tone.map(t => scaled([0.55, 0.56, 0.58], t[0])), faceInset: 0.008 };
    const solids = letterSolids(layout, standoff, letter, look);
    draw(solids.returns, painted(0.55, 0.6));
    draw(solids.faces, painted(0.38, 0.85));
    zBulb = faceTop;
  }

  // -------------------------------------------------------------------------------------------- the bulbs
  const parts = bulbParts(fx, design, layout, zBulb, colors);
  for (const mesh of parts.meshes) group.add(mesh);
  x.e.scene.add(root);

  const litArray = parts.lit.array as Float32Array;
  const faceAttribute = litFaces?.geometry.getAttribute("mqLit") as THREE.BufferAttribute | undefined;
  const setLevels = (s: number) => {
    litArray.set(bulbLevels(it, s, alive));
    parts.lit.needsUpdate = true;
    if (faceAttribute && faceSolid) {
      for (const l of letters) {
        const [a, b] = faceSolid.ranges.get(l.lit)!;
        (faceAttribute.array as Float32Array).fill(letterLevel(l.lit, s), a, b);
      }
      faceAttribute.needsUpdate = true;
    }
  };

  // ---------------------------------------------------------------------------------------- the light
  // (MARQUEE_BULB_GLOW: a lit bulb over the local white; a filament is far brighter, its frosted glass less)
  const phase = flickerPhase(x.seed);
  const aliveShare = n > 0 ? alive.filter(Boolean).length / n : 0;
  const sums = letters.map(l => [0, 0, 0, 0]); // per letter: the live bulbs' summed color and their count
  bulbs.forEach((b, i) => { if (alive[i]) { const sum = sums[b.letter]; for (let k = 0; k < 3; k++) sum[k] += colors[i][k]; sum[3]++; } });
  const meanColor = (weights: number[]): RGB => {
    let total = 0;
    const c = [0, 0, 0];
    weights.forEach((wt, j) => { for (let k = 0; k < 3; k++) c[k] += wt * sums[j][k]; total += wt * sums[j][3]; });
    return total > 0 ? c.map(v => v / total) : lampA;
  };
  // [spill] a line light along the piece: every bulb's glass (its disc) at MARQUEE_BULB_GLOW times the local white
  const drive = lightPower(n * Math.PI * layout.rb ** 2, MARQUEE_BULB_GLOW);
  const light: PieceLight = {
    name: it.name, at: marqueeLightAt(it), span: marqueeFrame(it).right.map(v => v * w / 2) as [number, number, number],
    color: meanColor(letters.map(() => 1)), radius: lightReach(drive),
    power: t => {
      if (t < it.t0 || t >= (it.until ?? Infinity)) return 0;
      const lit = letters.reduce((sum, l) => sum + letterLevel(l.lit, t - it.t0), 0) / Math.max(1, letters.length);
      return lit * aliveShare * drive * (flicker ? flickerGain(t, phase) : 1);
    },
    colorAt: t => meanColor(letters.map(l => letterLevel(l.lit, Math.max(0, t - it.t0)))),
  };

  let draws = 0;
  root.traverse(o => { if (o instanceof THREE.Mesh && (!(o instanceof THREE.InstancedMesh) || o.count > 0)) draws++; });
  return {
    objects: [root], lights: [light],
    metrics: `marquee "${it.name}" ${design} ${w.toFixed(2)}x${h.toFixed(2)} m, capitals ${layout.cap.toFixed(3)} m, ${n} bulbs, ${dead.filter(Boolean).length} dead, ${draws} draw calls`,
    step: setLevels,
    dispose: () => {
      root.removeFromParent();
      root.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    },
  };
}

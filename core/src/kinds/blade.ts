/**
 * Blade signs: a sign standing out from a wall on a bracket, its face square to the wall so it reads to both sides along
 * the street. Four designs, all drawn with fitted materials (the scan's light falls on them):
 *
 *   enamelShop   a chipped porcelain enamel plate on rings under a scrolled iron bracket
 *   lightbox     a double-sided lit aluminium box on flat steel straps; it lights the scan
 *   wroughtIron  a flat-bar iron frame with a painted infill, hung from a square bar; it sways about the bar
 *   edgeLit      a clear acrylic panel with etched lettering lit from a channel on its lower edge, held on standoff rods
 *
 * Each bracket is hinged to a plate on the wall and swings out from lying flat against it to 90 degrees (a damped settle),
 * then a lit sign strikes on. Every part that is not mounting hardware stands at least 0.08 m off the wall's visible front
 * (ruling R9); the plate, its hinge lugs and the arms are the hardware that bridges the gap.
 */
import * as THREE from "three/webgpu";
import { cameraPosition, dot, exp, float, normalWorld, positionLocal, positionWorld, smoothstep, texture, uniform, uv, vec3 } from "three/tsl";
import { designOf } from "../gfxDesign.ts";
import { canvasTex, css, faceGroup, fit, font } from "../gfxFace.ts";
import { kelvinColor, rng, soften } from "../gfxLook.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import { UNCALIBRATED_BACKLIGHT, type FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import type { Built, Ctx } from "../gfx.ts";
import { bladeFrame, bladeLightAt, world, type BladeItem, type RGB } from "../gfxPlan.ts";
import { lightPower, lightReach } from "../lightBudget.ts";
import { deadMask, flickerPhase } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import {
  bladeAngle, bladeCheck, bladeDefaults, bladeLean, bladeLettering, bladeLit, bladePanel, bladeSway, BLADE_HINGE, type BladeDesign,
} from "./bladePlan.ts";
import {
  DIFFUSER_REFLECTANCE, ENAMEL_DEPTH, ENAMEL_ROLL, FACE_WHITE_LUMA, LIGHTBOX_FACE_GLOW, enamelFace, enamelPlate, haloOpacity, unitTint,
} from "./sign.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
const rgb = (c: RGB) => vec3(c[0], c[1], c[2]);
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const DEG = Math.PI / 180;
const BTPX = 400; // canvas pixels per meter of a face
const RIGHT = Math.PI / 2;

// --------------------------------------------------------------------------------------------- shared pieces
/** Brightness across a face lit by `levels.length` bands (each 1 lit or 0 dead) along `axis`: each band's light spreads over its width. */
function bands(levels: number[], length: number, axis: THREE.Node<"float">) {
  const n = levels.length, pitch = length / n, sigma = 0.55 * pitch;
  const lit = [levels[0], ...levels, levels[n - 1]]; // the box's walls repeat the end bands
  let sum: THREE.Node<"float"> = float(0);
  for (let i = -1; i <= n; i++) {
    const d = axis.sub(-length / 2 + (i + 0.5) * pitch).div(sigma);
    sum = sum.add(exp(d.mul(d).mul(-0.5)).mul(lit[i + 1]));
  }
  let flat = 0; // what a row of live bands adds up to, so a face with none dead reads as even
  for (let k = -3; k <= 3; k++) flat += Math.exp(-(k * k) / (2 * 0.55 * 0.55));
  return sum.div(flat);
}

/** The points of a spiral scroll in the piece's (z, y) plane at x = 0, from the angle `a0` turning `dir` (+1 or -1) for `turns`, tightening. */
function spiral(cz: number, cy: number, r0: number, turns: number, a0: number, dir: 1 | -1) {
  const steps = Math.max(12, Math.round(turns * 28));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const k = i / steps, a = a0 + dir * k * turns * 2 * Math.PI, r = r0 * (1 - 0.78 * k);
    return V(0, cy + r * Math.sin(a), cz + r * Math.cos(a));
  });
}

/** A quadratic Bezier through three points in the (z, y) plane at x = 0. */
function bend(p0: [number, number], p1: [number, number], p2: [number, number], steps = 20) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t;
    return V(0, a * p0[1] + b * p1[1] + c * p2[1], a * p0[0] + b * p1[0] + c * p2[0]);
  });
}

type Rig = { fixed: THREE.Group; lean: THREE.Group; hung: THREE.Group; armY: number; lit?: { value: number } };

/** Adds a mesh at (px, py, pz) in the piece's frame, to the fixed wall part or to the swinging bracket (whose origin is the arm). */
function placer(rig: Rig) {
  const put = (parent: THREE.Group, mesh: THREE.Mesh, px: number, py: number, pz: number, hardware: boolean, rise: number) => {
    mesh.position.set(px, py - rise, pz);
    mesh.userData.hardware = hardware;
    parent.add(mesh);
    return mesh;
  };
  return {
    /** On the wall: the plate and the hinge. */
    wall: (mesh: THREE.Mesh, px: number, py: number, pz: number) => put(rig.fixed, mesh, px, py, pz, true, 0),
    /** Swinging hardware: arms, braces, straps, rods. */
    arm: (mesh: THREE.Mesh, px: number, py: number, pz: number) => put(rig.lean, mesh, px, py, pz, true, rig.armY),
    /** The sign and what hangs it: not hardware (it stands at least 0.08 m off the wall). */
    sign: (mesh: THREE.Mesh, px: number, py: number, pz: number) => put(rig.hung, mesh, px, py, pz, false, rig.armY),
  };
}
type Place = ReturnType<typeof placer>;

const box = (sx: number, sy: number, sz: number, material: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
/** A round rod along z. */
const zRod = (r: number, length: number, material: THREE.Material) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, length, 10).rotateX(RIGHT), material);
const yRod = (r: number, length: number, material: THREE.Material) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, length, 10), material);
const tube = (points: THREE.Vector3[], r: number, material: THREE.Material) =>
  new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), Math.max(16, points.length * 2), r, 8), material);

/** Two planes back to back at x = ±off, each facing out, so a texture reads the right way round from both sides. */
function faces(parent: THREE.Group, width: number, height: number, material: THREE.Material, off: number, py: number, pz: number,
    rise: number) {
  const geometry = new THREE.PlaneGeometry(width, height);
  return [1, -1].map(side => {
    const plane = new THREE.Mesh(geometry, material);
    plane.rotation.y = side * RIGHT;
    plane.position.set(side * off, py - rise, pz);
    parent.add(plane);
    return plane;
  });
}

/** The glow bleeding past a lit sign: a soft plane in the sign's plane on the see-through layer, kept 0.08 m off the wall, as every part of the sign is. */
function hazePlane(material: THREE.Material, width: number, height: number, mid: number, rise: number) {
  const lo = Math.max(0.08, mid - width / 2), hi = mid + width / 2;
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(hi - lo, height), material);
  glow.rotation.y = RIGHT;
  glow.layers.set(GFX_SEE_THROUGH_LAYER);
  glow.frustumCulled = false;
  glow.userData.haze = true;
  glow.position.set(0, -rise, (lo + hi) / 2);
  return glow;
}

/** Draws the sign's words on a face of W by H pixels: the first line, and the second in the body font. Returns the first's capital height in px. */
function lettering(x: Ctx, it: BladeItem, design: BladeDesign, c: CanvasRenderingContext2D, W: number, H: number, ink: RGB, subInk: RGB) {
  const L = bladeLettering(it, design);
  const room = Math.round(L.room * BTPX);
  const size = fit(c, x.head, it.text, L.em * BTPX, room);
  c.font = font(x.head, size);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  c.textAlign = "center";
  c.textBaseline = "alphabetic";
  c.fillStyle = css(ink);
  if (!it.sub) {
    c.fillText(it.text, W / 2, Math.round(H / 2 + cap / 2));
    return cap;
  }
  c.fillText(it.text, W / 2, Math.round(H * 0.43 + cap / 2));
  const subSize = fit(c, x.body, it.sub, L.sub * BTPX, room);
  c.font = font(x.body, subSize);
  const subCap = c.measureText("H").actualBoundingBoxAscent;
  c.fillStyle = css(subInk);
  c.fillText(it.sub, W / 2, Math.round(H * 0.78 + subCap / 2));
  return cap;
}

// -------------------------------------------------------------------------------------------------- the wall plate
/** The plate on the wall with its hinge pin and the lugs that hold it off the plate; `top` is the height it reaches, `tall` its height. */
function wallPlate(place: Place, material: THREE.Material, width: number, tall: number, top: number, bolt: THREE.Material) {
  const mid = top - tall / 2;
  place.wall(box(width, tall, 0.016, material), 0, mid, 0.008);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    place.wall(zRod(0.008, 0.007, bolt), sx * (width / 2 - 0.02), mid + sy * (tall / 2 - 0.025), 0.0195);
  }
  const pin = place.wall(yRod(0.008, tall - 0.03, bolt), 0, mid, BLADE_HINGE);
  pin.userData.pin = true;
  for (const sy of [-1, 1]) place.wall(box(0.026, 0.024, BLADE_HINGE, bolt), 0, mid + sy * (tall / 2 - 0.02), BLADE_HINGE / 2);
}
/** A knuckle round the hinge pin at height `py`: the swinging arm's end. */
const knuckle = (place: Place, material: THREE.Material, py: number, len = 0.04) =>
  place.arm(yRod(0.016, len, material), 0, py, BLADE_HINGE);

// --------------------------------------------------------------------------------------------------- the designs
type Made = { lit?: { levels: number[]; tint: RGB; live: number; what: string }; cap: number; sway?: THREE.Group };

function enamelShop(x: Fitted, it: BladeItem, rig: Rig, place: Place, iron: THREE.Material): Made {
  const { h, out } = bladeDefaults(it), P = bladePanel(it, "enamelShop");
  const { fitted } = x;
  const armY = rig.armY;
  wallPlate(place, iron, 0.13, 0.3, h / 2, iron);
  // the arm, a bar from the hinge past the plate's far edge, and the scroll brace under it
  const end = out + 0.06;
  place.arm(zRod(0.011, end - BLADE_HINGE, iron), 0, armY, (end + BLADE_HINGE) / 2);
  knuckle(place, iron, armY);
  const tip = P.zNear - 0.02;
  const e = Math.min(tip, 0.42), y0 = h / 2 - 0.27;
  place.arm(tube(bend([0.016, y0], [0.016, armY - 0.011], [e, armY - 0.011]), 0.007, iron), 0, 0, 0);
  place.arm(tube(spiral(e * 0.5 + 0.02, armY - 0.07, 0.05, 1.4, Math.PI / 2, -1), 0.0045, iron), 0, 0, 0);
  place.arm(tube(spiral(out + 0.06, armY - 0.05, 0.05, 1.25, Math.PI / 2, -1), 0.0055, iron), 0, 0, 0);
  place.arm(new THREE.Mesh(new THREE.SphereGeometry(0.013, 10, 8), iron), 0, armY, end);
  // the plate hangs by two rings
  const { geometry, flat } = enamelPlate(P.w, P.h);
  const W = Math.round(flat.w * BTPX), H = Math.round(flat.h * BTPX);
  const face = canvasTex(W, H, x.e.renderer);
  const random = rng(x.seed + 55);
  const base = enamelFace(x, W, H, random);
  const c = face.ctx;
  c.drawImage(base, 0, 0);
  const cap = lettering(x, it, "enamelShop", c, W, H, x.c.ink, x.c.inkDim);
  if (x.cfg.textured) soften(c, 0.6);
  face.tex.needsUpdate = true;
  const roll = fitted({ color: x.c.plate, roughness: 0.3, metalness: 0 });
  const body = new THREE.Mesh(geometry, roll);
  body.rotation.y = RIGHT;
  const half = (ENAMEL_DEPTH + 2 * ENAMEL_ROLL) / 2;
  place.sign(body, half, P.center, (P.zNear + P.zFar) / 2);
  const print = fitted({ color: [1, 1, 1], map: face.tex, roughness: 0.28, metalness: 0 });
  faces(rig.hung, flat.w, flat.h, print, half + 0.001, P.center, (P.zNear + P.zFar) / 2, armY);
  for (const z of [P.zNear + 0.1, P.zFar - 0.1]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0035, 6, 18), iron);
    place.sign(ring, 0, armY, z);
    const link = yRod(0.0035, armY - 0.0225 - P.top, iron);
    place.sign(link, 0, (armY - 0.0225 + P.top) / 2, z);
  }
  return { cap };
}

/**
 * How bright an edge-lit panel is, on average over its face, against the local white. Measured on the Chambers check
 * ("Chambers", capitals 0.33 of the panel, frame 572): the etching covers 21 % of the panel and edgeLit's glow draws
 * it at 2.86 in linear light over the glass (1.7 x nearEdge, before the display clips it) by a white of 0.40, so 1.46;
 * the display clips 84 % of it. 1.3 stays under that (fewer letters etch less of the panel).
 */
export const EDGE_LIT_GLOW = 1.3;
/**
 * A lit blade's light, at full ([spill]): a lightbox's face (each side looks one way) at FACE_GLOW times the local
 * white, or an edge-lit panel's etched glass at EDGE_LIT_GLOW; the reach is where it falls to 2 % of the place's light.
 */
export function bladeLight({ w, h }: { w: number; h: number }, design: BladeDesign, live: number) {
  const power = lightPower(Math.max(0, w - 0.08) * Math.max(0, h - 0.08), design === "lightbox" ? LIGHTBOX_FACE_GLOW : EDGE_LIT_GLOW) * live;
  return { radius: lightReach(power), power };
}

function lightbox(x: Fitted, it: BladeItem, rig: Rig, place: Place, iron: THREE.Material, steel: THREE.Material, deadSeed: number | undefined): Made {
  const { h, w } = bladeDefaults(it), P = bladePanel(it, "lightbox");
  const { fitted } = x;
  const D = 0.12, frameW = 0.04;
  wallPlate(place, steel, 0.14, h - 0.04, h / 2 - 0.02, iron);
  const upper = h / 2 - 0.09, lower = -h / 2 + 0.09;
  for (const y of [upper, lower]) {
    const length = P.zNear + 0.02 - BLADE_HINGE;
    place.arm(box(0.008, 0.05, length, steel), 0, y, BLADE_HINGE + length / 2);
    knuckle(place, steel, y, 0.05);
    place.arm(box(0.1, 0.1, 0.01, steel), 0, y, P.zNear - 0.005); // the clamp plate the strap bolts the box to
  }
  const aluminium = fitted({ color: [0.74, 0.75, 0.77], roughness: 0.36, metalness: 0.9 });
  const mid = (P.zNear + P.zFar) / 2;
  for (const sy of [1, -1]) place.sign(box(D, frameW, w, aluminium), 0, sy * (h / 2 - frameW / 2), mid);
  for (const sz of [-1, 1]) place.sign(box(D, h - 2 * frameW, frameW, aluminium), 0, 0, mid + sz * (w / 2 - frameW / 2));
  const fw = w - 2 * frameW, fh = h - 2 * frameW;
  // the diffuser: milky white with dark lettering and the accent line, lit from behind by tubes
  const W = Math.round(fw * BTPX), H = Math.round(fh * BTPX);
  const face = canvasTex(W, H, x.e.renderer);
  const c = face.ctx;
  c.fillStyle = css([0.97, 0.97, 0.95]);
  c.fillRect(0, 0, W, H);
  c.fillStyle = css(x.c.accent);
  const line = Math.max(2, Math.round(H * 0.025)), inset = Math.round(H * 0.07);
  c.fillRect(inset, inset, W - 2 * inset, line);
  c.fillRect(inset, H - inset - line, W - 2 * inset, line);
  const cap = lettering(x, it, "lightbox", c, W, H, x.c.dark, x.c.dark);
  if (x.cfg.textured) soften(c, 0.8);
  face.tex.needsUpdate = true;
  const tubes = Math.min(12, Math.max(5, Math.round(fh / 0.12)));
  const dead = deadSeed === undefined ? Array<boolean>(tubes).fill(false) : deadMask(deadSeed, tubes);
  const random = rng(x.seed + 91);
  const levels = dead.map(isDead => isDead ? 0 : 0.92 + 0.08 * random());
  const kelvin = x.cfg.place?.measured?.kelvin;
  const tint = kelvinColor(kelvin ?? 3500);
  const lit = uniform(0);
  const print = texture(face.tex);
  // The tubes' light through the print: a milky white part is drawn FACE_GLOW times the local white, the lettering
  // stays dark ([face-glow]). The two faces look both ways along the wall and share the backlight: the face that
  // reflects more of the place's light sets it, so neither is drawn brighter.
  const white = FACE_WHITE_LUMA;
  const along = bladeFrame(it).right, r = DIFFUSER_REFLECTANCE;
  const back = Math.min(x.backlight?.(along, r * white) ?? UNCALIBRATED_BACKLIGHT,
    x.backlight?.(along.map(v => -v) as typeof along, r * white) ?? UNCALIBRATED_BACKLIGHT);
  const diffuser = fitted({ color: [r, r, r], map: face.tex, roughness: 0.34, metalness: 0,
    emissionNode: print.rgb.mul(bands(levels, fh, positionLocal.y)).mul(rgb(unitTint(tint))).mul(back / white).mul(lit),
    elementMask: true });
  faces(rig.hung, fw, fh, diffuser, D / 2 - 0.02, 0, mid, rig.armY);
  // the glow bleeding past the box (not over its faces, which it would wash out), on the see-through layer
  const haze = fitted({ color: [0, 0, 0], emissive: unitTint(tint).map(v => v * back), roughness: 1, metalness: 0,
    seeThrough: true, elementMask: true });
  haze.side = THREE.DoubleSide;
  const plane = hazePlane(haze, w + 0.6, h + 0.6, mid, rig.armY);
  const planeW = (plane.geometry as THREE.PlaneGeometry).parameters.width;
  // the plane's local x runs against the sign's z (hazePlane turns it a quarter round)
  haze.opacityNode = haloOpacity(w, h, 0.3, 0.3, { w: planeW, h: h + 0.6, x: plane.position.z - mid }).mul(lit);
  rig.hung.add(plane);
  rig.lit = lit;
  return { cap, lit: { levels, tint, live: levels.reduce((s, v) => s + v, 0) / tubes, what: `${tubes} tubes, ${dead.filter(Boolean).length} dead` } };
}

function wroughtIron(x: Fitted, it: BladeItem, rig: Rig, place: Place, iron: THREE.Material): Made {
  const { h, out } = bladeDefaults(it), P = bladePanel(it, "wroughtIron");
  const { fitted } = x;
  const armY = rig.armY;
  wallPlate(place, iron, 0.11, 0.3, h / 2, iron);
  const end = out + 0.04;
  place.arm(box(0.022, 0.022, end - BLADE_HINGE, iron), 0, armY, (end + BLADE_HINGE) / 2);
  knuckle(place, iron, armY);
  place.arm(new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 10), iron), 0, armY, end + 0.01);
  // a straight strut from the plate's foot to the bar, curled where it meets the plate
  const z1 = Math.min(P.zNear - 0.02, 0.4), y0 = h / 2 - 0.27, run = Math.hypot(z1 - 0.03, armY - 0.011 - y0);
  const strut = box(0.014, 0.014, run, iron);
  strut.rotation.x = -Math.atan2(armY - 0.011 - y0, z1 - 0.03);
  place.arm(strut, 0, (y0 + armY - 0.011) / 2, (z1 + 0.03) / 2);
  place.arm(tube(spiral(0.075, y0 - 0.005, 0.045, 1.25, Math.PI, -1), 0.0045, iron), 0, 0, 0);
  // the frame and its infill hang from two links round the bar, and swing about it
  const sway = new THREE.Group();
  sway.name = "blade-sway";
  rig.lean.add(sway);
  rig.hung = sway;
  const mid = (P.zNear + P.zFar) / 2, bar = 0.024, thick = 0.012;
  place.sign(box(thick, bar, P.w, iron), 0, P.top - bar / 2, mid);
  place.sign(box(thick, bar, P.w, iron), 0, P.top - P.h + bar / 2, mid);
  for (const sz of [-1, 1]) place.sign(box(thick, P.h - 2 * bar, bar, iron), 0, P.center, mid + sz * (P.w / 2 - bar / 2));
  for (const z of [P.zNear + 0.1, P.zFar - 0.1]) {
    const link = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.0038, 6, 18), iron);
    link.scale.set(1, 2.35, 1);
    place.sign(link, 0, armY - 0.03, z);
  }
  for (const sz of [-1, 1]) { // a curl in each top corner of the frame
    place.sign(tube(spiral(mid + sz * (P.w / 2 - bar - 0.045), P.top - bar - 0.045, 0.04, 1.1, sz > 0 ? 0 : Math.PI, sz > 0 ? 1 : -1), 0.0035, iron), 0, 0, 0);
  }
  const iw = P.w - 2 * bar, ih = P.h - 2 * bar;
  const W = Math.round(iw * BTPX), H = Math.round(ih * BTPX);
  const face = canvasTex(W, H, x.e.renderer);
  const c = face.ctx;
  c.fillStyle = css(x.c.plate);
  c.fillRect(0, 0, W, H);
  c.fillStyle = css(x.c.accent);
  const line = Math.max(2, Math.round(H * 0.02)), inset = Math.round(H * 0.06);
  c.fillRect(inset, inset, W - 2 * inset, line);
  c.fillRect(inset, H - inset - line, W - 2 * inset, line);
  const cap = lettering(x, it, "wroughtIron", c, W, H, x.c.ink, x.c.inkDim);
  if (x.cfg.textured) soften(c, 0.6);
  face.tex.needsUpdate = true;
  place.sign(box(0.004, ih, iw, fitted({ color: x.c.plate, roughness: 0.5, metalness: 0.1 })), 0, P.center, mid);
  const paint = fitted({ color: [1, 1, 1], map: face.tex, roughness: 0.5, metalness: 0.1 });
  faces(sway, iw, ih, paint, 0.0021, P.center, mid, armY);
  return { cap, sway };
}

function edgeLit(x: Fitted, it: BladeItem, rig: Rig, place: Place, steel: THREE.Material, deadSeed: number | undefined): Made {
  const { h, w } = bladeDefaults(it), P = bladePanel(it, "edgeLit");
  const { fitted } = x;
  const T = 0.012, mid = (P.zNear + P.zFar) / 2;
  wallPlate(place, steel, 0.12, h - 0.06, h / 2 - 0.03, steel);
  for (const y of [h / 2 - 0.07, -h / 2 + 0.07]) {
    const length = P.zNear + 0.03 - BLADE_HINGE;
    place.arm(zRod(0.007, length, steel), 0, y, BLADE_HINGE + length / 2);
    knuckle(place, steel, y, 0.035);
    place.arm(zRod(0.015, 0.03, steel), 0, y, P.zNear + 0.015); // the barrel clamp on the panel's near edge
  }
  const acrylic = fitted({ color: [0.86, 0.93, 0.97], roughness: 0.05, metalness: 0, seeThrough: true });
  const view = cameraPosition.sub(positionWorld).normalize();
  acrylic.opacityNode = dot(normalWorld, view).abs().oneMinus().pow(3).mul(0.5).add(0.06);
  place.sign(box(T, h, w, acrylic), 0, 0, mid);
  const polish = fitted({ color: [0.9, 0.96, 1], roughness: 0.05, metalness: 0, seeThrough: true });
  polish.opacityNode = float(0.6);
  place.sign(box(T + 0.002, 0.002, w, polish), 0, h / 2, mid);
  place.sign(box(T + 0.002, h, 0.002, polish), 0, 0, P.zFar);
  const aluminium = fitted({ color: [0.74, 0.75, 0.77], roughness: 0.36, metalness: 0.9 });
  place.sign(box(0.03, 0.03, w, aluminium), 0, -h / 2 + 0.012, mid); // the LED channel along the lower edge
  // the etched lettering glows, brightest near the lit edge and under each live LED
  const ph = h - 0.04, pw = w - 0.02, py = 0.01;
  const W = Math.round(pw * BTPX), H = Math.round(ph * BTPX);
  const face = canvasTex(W, H, x.e.renderer);
  const c = face.ctx;
  c.fillStyle = css(0);
  c.fillRect(0, 0, W, H);
  const inset = Math.round(H * 0.07), line = Math.max(2, Math.round(H * 0.012));
  c.fillStyle = css(1);
  c.fillRect(inset, inset, W - 2 * inset, line);
  c.fillRect(inset, H - inset - line, W - 2 * inset, line);
  const cap = lettering(x, it, "edgeLit", c, W, H, [1, 1, 1], [1, 1, 1]);
  face.tex.needsUpdate = true;
  const leds = Math.min(24, Math.max(6, Math.round(w / 0.08)));
  const dead = deadSeed === undefined ? Array<boolean>(leds).fill(false) : deadMask(deadSeed, leds);
  const levels: number[] = dead.map(isDead => isDead ? 0 : 1);
  const tint = kelvinColor(5600);
  const lit = uniform(0);
  const mask = texture(face.tex).r;
  const nearEdge = positionLocal.y.add(ph / 2).div(ph).clamp(0, 1).oneMinus().pow(1.3).mul(0.6).add(0.4);
  const sides = [1, -1].map(side => {
    const along = positionLocal.x.mul(-side); // a plane facing +x has its local x running toward the wall
    const glow = fitted({ color: [0.9, 0.95, 1], roughness: 0.3, metalness: 0, seeThrough: true, elementMask: true,
      emissionNode: rgb(tint).mul(mask).mul(nearEdge).mul(bands(levels, pw, along)).mul(lit).mul(1.7) });
    glow.opacityNode = mask.mul(0.9);
    return glow;
  });
  [1, -1].forEach((side, k) => {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), sides[k]);
    plane.rotation.y = side * RIGHT;
    plane.position.set(side * (T / 2 + 0.0008), py - rig.armY, mid);
    rig.hung.add(plane);
  });
  const haze = fitted({ color: tint, emissive: tint.map(v => v * 0.5), roughness: 1, metalness: 0, seeThrough: true, elementMask: true });
  haze.side = THREE.DoubleSide;
  const edge = uv().sub(0.5).abs().mul(2);
  haze.opacityNode = float(1).sub(smoothstep(0.4, 1, edge.x.max(edge.y))).mul(0.2).mul(lit);
  rig.hung.add(hazePlane(haze, w + 0.5, h + 0.5, mid, rig.armY));
  rig.lit = lit;
  return { cap, lit: { levels, tint, live: levels.reduce((s, v) => s + v, 0) / leds, what: `${leds} LEDs, ${dead.filter(Boolean).length} dead` } };
}

// ------------------------------------------------------------------------------------------------------- build
export function makeBlade(x: Ctx, it: BladeItem): Built {
  bladeCheck(it);
  const design = designOf(it).id as BladeDesign;
  if (!x.fitted) throw new Error(`graphic "${it.name}" (blade) requires scan fitting`);
  const f: Fitted = { ...x, fitted: x.fitted };
  const { h, w, out, swing } = bladeDefaults(it);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const neglected = treatments.includes("neglected");
  const root = faceGroup(world(it.at.u, it.at.v, it.at.y), { u: it.at.u + it.normal.u, v: it.at.v + it.normal.v });
  // the bracket swings about the hinge pin (a vertical axis BLADE_HINGE off the wall); inside it, everything is in the piece's frame
  const swinging = new THREE.Group();
  swinging.name = "blade-swing";
  swinging.position.set(0, 0, BLADE_HINGE);
  const inner = new THREE.Group();
  inner.position.set(0, 0, -BLADE_HINGE);
  swinging.add(inner);
  root.add(swinging);
  const armY = design === "enamelShop" ? h / 2 - 0.02 : design === "lightbox" ? h / 2 - 0.09 : design === "wroughtIron" ? h / 2 - 0.016 : h / 2 - 0.07;
  // a neglected sign hangs off true about its arm
  const lean = new THREE.Group();
  lean.name = "blade-lean";
  lean.position.set(0, armY, 0);
  lean.rotation.z = bladeLean(x.seed, neglected) * DEG;
  inner.add(lean);
  const fixed = new THREE.Group();
  root.add(fixed);
  const rig: Rig = { fixed, lean, hung: lean, armY };
  const place = placer(rig);

  const iron = f.fitted({ color: [0.07, 0.07, 0.08], roughness: 0.55, metalness: 0.55 });
  const steel = f.fitted({ color: [0.6, 0.61, 0.63], roughness: 0.3, metalness: 0.9 });
  const deadSeed = x.deadBulbSeed;
  const made = design === "enamelShop" ? enamelShop(f, it, rig, place, iron)
    : design === "lightbox" ? lightbox(f, it, rig, place, iron, steel, deadSeed)
    : design === "wroughtIron" ? wroughtIron(f, it, rig, place, iron)
    : edgeLit(f, it, rig, place, steel, deadSeed);
  const lit = rig.lit;
  x.e.scene.add(root);
  root.userData.lit = lit;

  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  const lights: PieceLight[] = [];
  if (made.lit) {
    const { radius, power } = bladeLight({ w, h }, design, made.lit.live);
    const { n } = bladeFrame(it), half = w / 2 - 0.04; // the light runs out from the wall along the sign's width
    lights.push({ name: it.name, at: bladeLightAt(it), span: [n[0] * half, 0, n[2] * half], color: made.lit.tint, radius,
      power: t => t < it.t0 || t >= (it.until ?? Infinity) ? 0 : power * bladeLit(x.seed, t - it.t0) *
        (flicker ? 0.72 + 0.28 * Math.sin(31 * t + phase) * Math.sin(13 * t + phase) : 1) });
  }
  const panel = bladePanel(it, design);
  const capM = made.cap / BTPX;
  return {
    objects: [root], lights,
    metrics: `blade "${it.name}" ${design} ${w}x${h} m, out ${out} m, capitals ${capM.toFixed(3)} m (${(capM / panel.h).toFixed(3)} of the panel)${made.lit ? `, ${made.lit.what}` : ""}`,
    step: s => {
      swinging.rotation.y = (90 - bladeAngle(s)) * DEG;
      if (made.sway) made.sway.rotation.z = bladeSway(swing, x.seed, s, neglected) * DEG;
      if (lit) lit.value = bladeLit(x.seed, s);
    },
  };
}

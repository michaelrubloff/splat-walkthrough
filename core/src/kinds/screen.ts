/**
 * Screens on real structure, playing the user's own clip frame-exact (its frames: src/kinds/screenFrames.ts, loaded in
 * Gfx.prepare). Three designs, all drawn with fitted materials, so the scan's light and reflections fall on the
 * hardware and the glass, and each lights the scan with one piece light the color of the frame on show:
 *
 *   ledWall   an LED video wall: 6 mm pitch LEDs in 32 x 32 modules on die-cast cabinets, each module a hair off
 *             its neighbors in brightness and tint, the seams between them, the shade over each row of LEDs; on a wall
 *             it hangs on steel rails, hung it flies from a bar on cables
 *   bezel     a display panel in a thin aluminium bezel: an anti-glare face over the LCD, its black glowing unevenly
 *             (backlight clouding), contrast falling off at an angle, the backlight blooming past the edges; on a wall
 *             it sits on a flat mount, hung it hangs from a ceiling pole
 *   crtStack  six old CRT monitors, three across and two high, on a steel rack: curved glass, the picture bent to it,
 *             scanlines and phosphor stripes, rounded tube corners, each tube a touch warmer or cooler than the next
 *
 * Power-on takes 0.6 s from t0 (LED modules wake in a sweep with a start-up flash, the backlight fades up from black, the
 * CRTs open from a bright line); the clip shows from tOn = t0 + 0.6 s by the frame rule in screenPlan.ts. A hung
 * screen leans up to 2 degrees off true when the theme is neglected. Dead bulbs: 12 % of the LED modules, a few rows
 * of the panel, one monitor of the six. Every value that moves is set each frame from the film's time alone.
 */
import * as THREE from "three/webgpu";
import {
  cameraPosition, cos, dFdx, dFdy, dot, exp, float, floor, fract, fwidth, instancedBufferAttribute, length, log2, max, min, mix,
  mx_noise_float, normalWorld, positionWorld, smoothstep, step, texture, uniform, uv, vec2, vec3,
} from "three/tsl";
import { designOf } from "../gfxDesign.ts";
import { faceGroup } from "../gfxFace.ts";
import { rng } from "../gfxLook.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import type { Built, Ctx } from "../gfx.ts";
import { screenAxes, screenLightAt, world, type RGB, type ScreenItem } from "../gfxPlan.ts";
import { lightReach } from "../lightBudget.ts";
import { DRAIN_KEEP, deadMask, flickerGain, flickerPhase } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import type { ScreenFrames } from "./screenFrames.ts";
import {
  backlightAt, BEZEL, clipFrame, CRT, crtOpen, LED, ledTrim, ledWake, screenCheck, screenLightPower, screenOn, screenSpan,
  SCREEN_GLOW, SCREEN_POWER_ON, type ScreenDesign, type ScreenSpan,
} from "./screenPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
type Node3 = THREE.Node<"vec3">;
type Node1 = THREE.Node<"float">;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const ONE = V(1, 1, 1);
const LUMA = [0.2126, 0.7152, 0.0722] as const;

/** The values a screen's shaders read, set each frame from the film's time (step). */
type Uniforms = {
  s: ReturnType<typeof uniform<"float", number>>; // seconds since t0
  on: ReturnType<typeof uniform<"float", number>>; // 1 once the clip shows (from tOn)
  backlight: ReturnType<typeof uniform<"float", number>>; // a display's backlight, 0 to 1
  line: ReturnType<typeof uniform<"float", number>>; // a CRT's line, then how far it has opened
  open: ReturnType<typeof uniform<"float", number>>;
  avg: ReturnType<typeof uniform<"vec3", THREE.Vector3>>; // the mean of the frame on show (black before tOn)
};
type Materials = { steel: THREE.Material; dark: THREE.Material };
/** What each design builds: its body (origin: the housing's back center), where a hung one's rods meet it, what lit share is alive. */
type Body = {
  group: THREE.Group; alive: number; dead: number; grid: string; hang: { x: number; z: number }[]; masks: Record<string, unknown>;
  textures?: THREE.Texture[]; // made here, released with the piece
};

const place = (p: THREE.Vector3, scale = ONE, q = new THREE.Quaternion()) => new THREE.Matrix4().compose(p, q, scale);
function instances(geometry: THREE.BufferGeometry, material: THREE.Material, parts: THREE.Matrix4[]) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, parts.length));
  parts.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = parts.length;
  mesh.visible = parts.length > 0;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  return mesh;
}
const box = (w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  return mesh;
};
const unitBox = () => new THREE.BoxGeometry(1, 1, 1);
const view = () => cameraPosition.sub(positionWorld).normalize();
const luma = (c: Node3) => dot(c, vec3(...LUMA));
/** A frame's mean (linear, from the manifest) as the picture's own values are stored: display-encoded. */
const encoded = (linear: Node3) => linear.max(0).pow(1 / 2.2);
/** Where the picture's uv lands for a point q of a frame of aspect `frame` (height over width): "cover" crops the clip
 * to fill the frame (an LED wall), "contain" fits it whole with black bars (a display, a CRT's 4:3 tube). */
const fitScale = (clip: number, frame: number, mode: "cover" | "contain"): [number, number] => {
  const wider = clip < frame; // the clip is wider than the frame
  if (mode === "cover") return wider ? [clip / frame, 1] : [1, frame / clip];
  return wider ? [1, frame / clip] : [clip / frame, 1];
};
const inside01 = (p: THREE.Node<"vec2">) => step(0, p.x).mul(step(p.x, 1)).mul(step(0, p.y)).mul(step(p.y, 1));
/** A soft-edged 0..1 of a signed distance (negative inside), a pixel wide whatever the distance. */
const fill = (d: Node1) => { const w = max(fwidth(d), 1e-5); return float(1).sub(smoothstep(w.negate(), w, d)); };

// ------------------------------------------------------------------------------------------------ LED wall
function ledBody(x: Fitted, it: ScreenItem, span: ScreenSpan, frames: ScreenFrames, u: Uniforms, dead: boolean[] | undefined): Body {
  const { cols, rows } = span;
  const W = span.picture.w, H = span.picture.h;
  const nx = cols * LED.module, ny = rows * LED.module;
  const group = new THREE.Group();
  // One texel a module: its gain (0 dead), when it wakes, and its tint's drift. Row 0 is the bottom row of modules.
  const modules = new Uint8Array(cols * rows * 4);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, trim = ledTrim(c, r, cols, x.seed);
    modules.set([dead?.[i] ? 0 : Math.round(trim.gain / 1.25 * 255), Math.round(ledWake(c, r, cols, x.seed) / SCREEN_POWER_ON * 255),
      Math.round((trim.tint * 0.5 + 0.5) * 255), 255], 4 * i);
  }
  const params = new THREE.DataTexture(modules, cols, rows, THREE.RGBAFormat);
  Object.assign(params, { colorSpace: THREE.NoColorSpace, flipY: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter,
    generateMipmaps: false, needsUpdate: true });

  const q = uv();
  const p = q.mul(vec2(nx, ny)); // LED coordinates
  const cell = floor(p), f = fract(p).sub(0.5);
  const aa = max(fwidth(p.x), fwidth(p.y)); // LEDs a pixel spans
  const resolved = float(1).sub(smoothstep(0.3, 0.9, aa)); // 1 while an LED covers about 3 px or more
  const half = 0.3, share = (2 * half) ** 2; // the LED package's half width in cells, and its share of the cell
  const lit = float(1).sub(smoothstep(float(half).sub(max(aa, 0.02)), float(half).add(max(aa, 0.02)), max(f.x.abs(), f.y.abs())));
  const level = mix(float(1), lit.div(share), resolved); // what a pixel of LEDs averages to, whatever their size on screen
  const prm = texture(params, floor(cell.div(LED.module)).add(0.5).div(vec2(cols, rows))).level(float(0));
  const alive = step(0.004, prm.r);
  const drift = prm.b.mul(2).sub(1);
  // the clip, cropped to fill the wall; each LED shows it averaged over its own cell (as the wall's processor scales it)
  const { w: mw, h: mh } = frames.manifest;
  const s = fitScale(mh / mw, H / W, "cover");
  const fitted = q.sub(0.5).mul(vec2(...s)).add(0.5);
  const atCell = cell.add(0.5).div(vec2(nx, ny)).sub(0.5).mul(vec2(...s)).add(0.5);
  const texel = vec2(mw, mh);
  const rho = max(max(length(dFdx(fitted).mul(texel)), length(dFdy(fitted).mul(texel))), Math.max(s[0] * mw / nx, s[1] * mh / ny));
  const picture = texture(frames.texture, atCell).level(log2(max(rho, 1))).rgb
    .mul(prm.r.mul(1.25 * SCREEN_GLOW.ledWall.picture)).mul(vec3(drift.mul(0.03).add(1), 1, drift.mul(-0.03).add(1)));
  // power-on: each module wakes with a white start-up flash that dies away, then holds black until the clip
  const wake = prm.g.mul(SCREEN_POWER_ON), awake = step(wake, u.s);
  const boot = vec3(0.8, 0.86, 1).mul(awake.mul(exp(max(u.s.sub(wake), 0).mul(-1 / LED.flash))).mul(0.9).add(awake.mul(0.004)));
  // seams between modules and, wider, between cabinets: lines a fraction of an LED wide, faded to their coverage far off
  const seamLine = (period: number, width: number) => {
    const m = fract(p.div(period)).mul(period);
    const d = min(min(m.x, float(period).sub(m.x)), min(m.y, float(period).sub(m.y)));
    const w = max(aa, width);
    return float(width).div(w).mul(float(1).sub(smoothstep(0, w, d)));
  };
  const seam = max(seamLine(LED.module, 0.08), seamLine(LED.module * LED.cabinet, 0.25));
  const angle = mix(float(0.6), float(1), dot(normalWorld, view()).abs().pow(0.4)); // LEDs dim toward grazing views
  const emission = mix(boot, picture, u.on).mul(alive).mul(level).mul(angle).mul(float(1).sub(seam.mul(0.5)));
  const louver = smoothstep(0.32, 0.5, f.y).mul(resolved).mul(0.6); // the shade above each row catches the light
  const albedo = mix(vec3(0.016, 0.016, 0.018), vec3(0.1, 0.1, 0.105), lit.mul(resolved).add(resolved.oneMinus().mul(share)).mul(0.7))
    .mul(louver.add(1)).mul(float(1).sub(seam.mul(0.7)));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(W, H), x.fitted({ color: [0.02, 0.02, 0.022], albedoNode: albedo, emissionNode: emission,
    roughness: 0.55, metalness: 0, elementMask: true, rustproof: true }));
  face.position.z = LED.depth;
  face.userData.picture = frames.texture;
  // die-cast cabinets behind the face, 3 x 3 modules each (fewer at the edges), and a trim flush with the face
  const cabinet = fittedMetal(x, [0.09, 0.09, 0.1], 0.5, 0.6), trimMat = fittedMetal(x, [0.025, 0.025, 0.028], 0.4, 0.5);
  const cabinets: THREE.Matrix4[] = [];
  for (let r = 0; r < rows; r += LED.cabinet) for (let c = 0; c < cols; c += LED.cabinet) {
    const wc = Math.min(LED.cabinet, cols - c) * (W / cols), hc = Math.min(LED.cabinet, rows - r) * (H / rows);
    cabinets.push(place(V(-W / 2 + c * (W / cols) + wc / 2, -H / 2 + r * (H / rows) + hc / 2, (LED.depth - 0.002) / 2),
      V(wc - 0.003, hc - 0.003, LED.depth - 0.002)));
  }
  const t = LED.trim;
  group.add(face, instances(unitBox(), cabinet, cabinets), instances(unitBox(), trimMat, [
    place(V(0, H / 2 + t / 2, LED.depth / 2), V(W + 2 * t, t, LED.depth)), place(V(0, -H / 2 - t / 2, LED.depth / 2), V(W + 2 * t, t, LED.depth)),
    place(V(W / 2 + t / 2, 0, LED.depth / 2), V(t, H, LED.depth)), place(V(-W / 2 - t / 2, 0, LED.depth / 2), V(t, H, LED.depth))]));
  const deadCount = dead?.filter(Boolean).length ?? 0;
  const spread = Math.min(0.4 * span.w, span.w / 2 - 0.08);
  return { group, alive: 1 - deadCount / (cols * rows), dead: deadCount, grid: `${cols}x${rows} modules`, masks: { modules }, textures: [params],
    hang: (span.w > 2.4 ? [-spread, 0, spread] : [-spread, spread]).map(px => ({ x: px, z: LED.depth / 2 })) };
}

const fittedMetal = (x: Fitted, color: RGB, roughness: number, metalness: number, rustproof = false) =>
  x.fitted({ color, roughness, metalness, ...(rustproof && { rustproof }) });

/** Steel rails on the wall, bolted through brackets: they carry an LED wall's cabinets `LED.mount` off the wall plane. */
function ledRails(span: ScreenSpan, m: Materials) {
  const W = span.picture.w, H = span.picture.h;
  const count = Math.max(2, Math.ceil(W / 0.6) + 1);
  const xs = Array.from({ length: count }, (_, k) => (-0.5 + k / (count - 1)) * (W - 0.12));
  const group = new THREE.Group();
  group.add(instances(unitBox(), m.steel, xs.map(px => place(V(px, 0, LED.mount / 2), V(0.05, H * 0.96, LED.mount)))));
  const feet = xs.flatMap(px => [-1, 1].map(s => place(V(px, s * H * 0.42, 0.004), V(0.1, 0.06, 0.008))));
  group.add(instances(unitBox(), m.steel, feet));
  const bolts = xs.flatMap(px => [-1, 1].flatMap(s => [-1, 1].map(k => place(V(px + k * 0.035, s * H * 0.42, 0.011), V(0.008, 0.006, 0.008),
    new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), Math.PI / 2)))));
  group.add(instances(new THREE.CylinderGeometry(1, 1, 1, 10), m.dark, bolts));
  return group;
}

// ------------------------------------------------------------------------------------------------ display
function bezelBody(x: Fitted, it: ScreenItem, span: ScreenSpan, frames: ScreenFrames, u: Uniforms, dead: boolean[] | undefined): Body {
  const pw = span.picture.w, ph = span.picture.h, dy = span.picture.dy;
  const group = new THREE.Group();
  // The panel's rows: a few lines of 2 rows of 1024 die when the theme has dead bulbs (seeded places).
  const rows = new Uint8Array(1024).fill(255);
  const where = rng(x.seed + 41);
  const lines = Array.from({ length: 24 }, () => 8 + Math.floor(where() * 1000));
  dead?.forEach((isDead, k) => { if (isDead) rows.fill(0, lines[k], lines[k] + 2); });
  const rowMask = new THREE.DataTexture(rows, 1, 1024, THREE.RedFormat);
  Object.assign(rowMask, { colorSpace: THREE.NoColorSpace, flipY: false, magFilter: THREE.NearestFilter,
    minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true });

  const q = uv();
  const { w: mw, h: mh } = frames.manifest;
  const fit = q.sub(0.5).mul(vec2(...fitScale(mh / mw, ph / pw, "contain"))).add(0.5);
  const picture = texture(frames.texture, fit.clamp(0, 1)).rgb.mul(inside01(fit)).mul(texture(rowMask, vec2(0.5, q.y)).r)
    .mul(SCREEN_GLOW.bezel.picture).mul(u.on);
  // the LCD's black glows, a little brighter at the edges and in patches (backlight clouding), a touch blue
  const edge = q.sub(0.5).abs().mul(2);
  const cloud = max(edge.x, edge.y).pow(6).mul(0.35).add(mx_noise_float(vec3(q.mul(vec2(3, 2)), (x.seed % 97) * 0.37)).mul(0.12)).add(1);
  const black = vec3(0.02, 0.022, 0.028).mul(cloud);
  const lcd = black.add(picture);
  const off = float(1).sub(dot(normalWorld, view()).abs()).pow(2).mul(0.45); // contrast and color fall away at an angle
  const emission = mix(lcd, vec3(luma(lcd)).mul(0.85).add(black.mul(2)), off).mul(u.backlight);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), x.fitted({ color: [0.012, 0.012, 0.014], emissionNode: emission,
    roughness: 0.24, metalness: 0, elementMask: true, rustproof: true })); // an anti-glare face: pristine makes it glossier
  const front = BEZEL.body + BEZEL.panel;
  glass.position.set(0, dy, front - 0.0016);
  glass.userData.picture = frames.texture;
  group.add(glass);
  // the panel's thin aluminium shell, the bezel's lip round the glass, and the rear body the mount takes
  const shell = fittedMetal(x, [0.05, 0.05, 0.055], 0.38, 0.7), plastic = fittedMetal(x, [0.03, 0.03, 0.032], 0.6, 0, true);
  const W = span.w, H = span.h;
  group.add(box(W - 0.002, H - 0.002, BEZEL.panel - 0.004, shell, 0, 0, BEZEL.body + (BEZEL.panel - 0.004) / 2));
  const lipZ = front - 0.002;
  group.add(instances(unitBox(), shell, [
    place(V(0, H / 2 - BEZEL.top / 2, lipZ), V(W, BEZEL.top, 0.004)), place(V(0, -H / 2 + BEZEL.bottom / 2, lipZ), V(W, BEZEL.bottom, 0.004)),
    place(V(W / 2 - BEZEL.side / 2, dy, lipZ), V(BEZEL.side, ph, 0.004)), place(V(-W / 2 + BEZEL.side / 2, dy, lipZ), V(BEZEL.side, ph, 0.004))]));
  group.add(box(pw * 0.78, ph * 0.72, BEZEL.body, plastic, 0, 0, BEZEL.body / 2));
  // the power light in the bottom bezel: on while the backlight is
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.0022, 10, 6), x.fitted({ color: [0.1, 0.12, 0.15], roughness: 0.3, metalness: 0,
    emissionNode: vec3(0.25, 0.55, 1).mul(u.backlight.mul(0.9)), elementMask: true, rustproof: true }));
  led.position.set(W / 2 - 0.05, -H / 2 + BEZEL.bottom / 2, front - 0.0022);
  group.add(led);
  // the backlight blooming past the panel's edges: a haze on the see-through layer, the color of the picture. It is
  // blended over what is behind it, so it is faint and bright (close to adding light) and stays a glow over a lit wall.
  const halo = 0.3;
  const haze = x.fitted({ color: [0, 0, 0], emissionNode: encoded(u.avg).mul(2.6).add(vec3(0.05, 0.055, 0.065)).mul(u.backlight), roughness: 1,
    metalness: 0, seeThrough: true, haloOnly: true, elementMask: true, rustproof: true });
  const out = q.sub(0.5).abs().mul(vec2(pw + 2 * halo, ph + 2 * halo)).sub(vec2(pw / 2, ph / 2)).max(0); // meters outside the panel
  haze.opacityNode = exp(length(out).mul(-1 / 0.08)).mul(0.14).mul(step(1e-4, length(out)).mul(0.8).add(0.2));
  const bloom = new THREE.Mesh(new THREE.PlaneGeometry(pw + 2 * halo, ph + 2 * halo), haze);
  bloom.position.set(0, dy, front + 0.004);
  bloom.layers.set(GFX_SEE_THROUGH_LAYER);
  group.add(bloom);
  const deadCount = dead?.filter(Boolean).length ?? 0;
  return { group, alive: rows.reduce((n, v) => n + (v ? 1 : 0), 0) / rows.length, dead: deadCount, grid: `${pw.toFixed(2)}x${ph.toFixed(2)} m panel`,
    masks: { rows }, textures: [rowMask], hang: [{ x: 0, z: -0.03 }] };
}

/** A flat wall mount: two rails on the wall and two arms hooked onto the display's back, `BEZEL.mount` deep. */
function flatMount(span: ScreenSpan, m: Materials) {
  const pw = span.picture.w, ph = span.picture.h;
  const group = new THREE.Group();
  group.add(instances(unitBox(), m.steel, [-1, 1].map(s => place(V(0, s * ph * 0.22, 0.005), V(pw * 0.55, 0.04, 0.01)))));
  group.add(instances(unitBox(), m.dark, [-1, 1].map(s => place(V(s * pw * 0.2, 0, 0.01 + (BEZEL.mount - 0.01) / 2), V(0.03, ph * 0.62, BEZEL.mount - 0.01)))));
  return group;
}

// ------------------------------------------------------------------------------------------------ CRT stack
/** A CRT's curved face: a plane bulged forward by `sag` in the middle, its edges and corners at z = 0. */
function tubeGeometry(w: number, h: number, sag: number) {
  const g = new THREE.PlaneGeometry(w, h, 24, 18);
  const pos = g.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const a = (2 * pos.getX(i)) / w, b = (2 * pos.getY(i)) / h;
    pos.setZ(i, sag * (1 - a * a) * (1 - b * b));
  }
  g.computeVertexNormals();
  return g;
}
/** A box tapering from its front (z = 0) to a smaller back, flat-shaded: a CRT's rear housing. */
function taperGeometry() {
  const g = new THREE.CylinderGeometry(Math.SQRT1_2 * 0.58, Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).rotateX(-Math.PI / 2).translate(0, 0, -0.5);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

function crtBody(x: Fitted, it: ScreenItem, span: ScreenSpan, frames: ScreenFrames, u: Uniforms, dead: boolean[] | undefined, m: Materials): Body {
  const { caseW, caseH, caseD } = span;
  const body = new THREE.Group(), group = new THREE.Group(); // the cases from z = 0, the shelves' lip half before and after
  group.position.z = CRT.lip / 2;
  body.add(group);
  const random = rng(x.seed + 53);
  const alive = Array.from({ length: CRT.across * CRT.high }, (_, i) => (dead?.[i] ? 0 : 1) as number);
  const tw = span.picture.w, th = span.picture.h, opening = 1.06; // the glass runs a little under the bezel
  const gw = tw * opening, gh = th * opening, sag = 0.014;
  const beige: RGB = [0.6, 0.56, 0.47], charcoal: RGB = [0.085, 0.085, 0.09];
  const frontD = 0.3 * caseD;
  const bars: Record<"beige" | "charcoal", THREE.Matrix4[]> = { beige: [], charcoal: [] }, rears: typeof bars = { beige: [], charcoal: [] };
  const glassAt: THREE.Matrix4[] = [], buttons: THREE.Matrix4[] = [], lamps: THREE.Matrix4[] = [];
  const tints: number[] = [], bezels: number[] = [];
  const H = span.h;
  for (let r = 0; r < CRT.high; r++) for (let c = 0; c < CRT.across; c++) {
    const palette = random() < 0.67 ? "beige" : "charcoal";
    const color = palette === "beige" ? beige : charcoal;
    // a stack of real monitors is never quite square: each sits a few millimeters and a degree off its neighbors
    const cx = (c - 1) * (caseW + CRT.gap) + (random() - 0.5) * 0.008;
    const cy = -H / 2 + r * (caseH + CRT.shelf + CRT.gap) + CRT.shelf + caseH / 2;
    const yaw = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), (random() - 0.5) * 2.4 * Math.PI / 180);
    const at = (px: number, py: number, pz: number) => V(px, py, pz).applyQuaternion(yaw).add(V(cx, cy, 0));
    const monitor = (p: THREE.Vector3, s: THREE.Vector3) => place(p, s, yaw);
    const zf = caseD - frontD / 2, gy = span.picture.dy;
    const side = (caseW - gw) / 2, top = caseH / 2 - gy - gh / 2, bottom = caseH / 2 + gy - gh / 2;
    bars[palette].push(
      monitor(at(0, caseH / 2 - top / 2, zf), V(caseW, top, frontD)), monitor(at(0, -caseH / 2 + bottom / 2, zf), V(caseW, bottom, frontD)),
      monitor(at(caseW / 2 - side / 2, gy, zf), V(side, gh, frontD)), monitor(at(-caseW / 2 + side / 2, gy, zf), V(side, gh, frontD)),
      monitor(at(0, gy, caseD - frontD + 0.004), V(gw, gh, 0.008))); // the plate behind the tube
    rears[palette].push(monitor(at(0, 0.02 * caseH, caseD - frontD), V(caseW * 0.97, caseH * 0.95, caseD - frontD)));
    glassAt.push(monitor(at(0, gy, caseD - 0.008), ONE));
    for (let k = 0; k < 3; k++) buttons.push(monitor(at(caseW / 2 - 0.03 - k * 0.022, -caseH / 2 + bottom / 2, caseD + 0.002), V(0.014, 0.008, 0.006)));
    lamps.push(monitor(at(-caseW / 2 + 0.035, -caseH / 2 + bottom / 2, caseD + 0.001), V(0.004, 0.004, 0.003)));
    const warm = (random() - 0.5) * 0.08; // each tube a touch warmer or cooler
    tints.push(1 + warm, 1, 1 - warm);
    bezels.push(...color);
  }
  for (const palette of ["beige", "charcoal"] as const) {
    const plastic = fittedMetal(x, palette === "beige" ? beige : charcoal, 0.62, 0, true);
    group.add(instances(unitBox(), plastic, bars[palette]), instances(taperGeometry(), plastic, rears[palette]));
  }
  group.add(instances(unitBox(), m.dark, buttons));
  const perTube = (values: number[], size: number) => instancedBufferAttribute(new THREE.InstancedBufferAttribute(new Float32Array(values), size), size === 1 ? "float" : "vec3");
  const live = perTube(alive, 1) as Node1, tint = perTube(tints, 3) as Node3, bezel = perTube(bezels, 3) as Node3;

  const q = uv(), c = q.sub(0.5);
  // the tube's rounded corners, in meters on the glass
  const mtr = c.mul(vec2(gw, gh)), halfSize = vec2(tw / 2, th / 2), corner = 0.09 * th;
  const inTube = fill(length(max(mtr.abs().sub(halfSize.sub(corner)), 0)).sub(corner));
  // the raster, bent outward from the middle (the corners overscan into black)
  const raster = c.mul(vec2(gw / tw, gh / th)).mul(dot(c, c).mul(4).sub(1).mul(0.06).add(1)).add(0.5);
  const inRaster = inside01(raster);
  const { w: mw, h: mh } = frames.manifest;
  const fit = raster.sub(0.5).mul(vec2(...fitScale(mh / mw, 0.75, "contain"))).add(0.5);
  const picture = texture(frames.texture, fit.clamp(0, 1)).rgb.mul(inside01(fit));
  const lineY = raster.y.mul(240), lineX = raster.x.mul(720);
  const scanSeen = float(1).sub(smoothstep(0.25, 0.7, fwidth(lineY))), stripeSeen = float(1).sub(smoothstep(0.3, 0.8, fwidth(lineX)));
  const scan = mix(float(1), cos(lineY.mul(2 * Math.PI)).mul(0.225).add(0.775).div(0.775), scanSeen);
  const k = lineX.mul(2 * Math.PI);
  const stripes = mix(vec3(1), vec3(cos(k), cos(k.sub(2.094)), cos(k.add(2.094))).mul(0.5).add(0.5).mul(2), stripeSeen.mul(0.35));
  const vignette = float(1).sub(length(c).mul(1.414).pow(3).mul(0.45));
  const shown = picture.mul(scan).mul(stripes).mul(vignette).mul(tint).mul(SCREEN_GLOW.crtStack.picture).mul(u.on);
  // power-on: a bright line across the middle that opens to the full raster, grey until the clip comes
  const band = fill(c.y.abs().sub(max(u.open.mul(0.5), 0.006)));
  const boot = vec3(0.8, 0.9, 1).mul(band.mul(mix(float(1.6), float(0.1), u.open)).mul(u.line)).mul(float(1).sub(u.on));
  const emission = shown.add(boot).mul(inRaster).mul(inTube).mul(live);
  const glassMat = x.fitted({ color: [0.055, 0.065, 0.06], albedoNode: mix(bezel, vec3(0.055, 0.065, 0.06), inTube),
    roughness: mix(float(0.55), float(0.2), inTube), metalness: 0, emissionNode: emission, elementMask: true, rustproof: true });
  const glass = instances(tubeGeometry(gw, gh, sag), glassMat, glassAt);
  glass.userData.picture = frames.texture;
  // each live tube's glow past its glass, on the see-through layer
  const haze = x.fitted({ color: [0, 0, 0], emissionNode: encoded(u.avg).mul(2.2).add(boot.mul(0.4)).mul(live), roughness: 1, metalness: 0,
    seeThrough: true, haloOnly: true, elementMask: true, rustproof: true });
  const halo = 0.12, outside = c.abs().mul(vec2(gw + 2 * halo, gh + 2 * halo)).sub(vec2(gw / 2, gh / 2)).max(0);
  haze.opacityNode = exp(length(outside).mul(-1 / 0.035)).mul(0.16).mul(live);
  const glows = instances(new THREE.PlaneGeometry(gw + 2 * halo, gh + 2 * halo), haze, glassAt.map(mx => mx.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, sag + 0.004))));
  glows.layers.set(GFX_SEE_THROUGH_LAYER);
  // the power lights: green on a live set once it is on
  const lampMat = x.fitted({ color: [0.05, 0.08, 0.05], roughness: 0.3, metalness: 0, emissionNode: vec3(0.2, 1, 0.3).mul(live).mul(u.line.max(u.on)),
    elementMask: true, rustproof: true });
  group.add(glass, glows, instances(unitBox(), lampMat, lamps));
  // the steel shelves the monitors stand on, a lip at the front
  const shelfW = span.w, shelfD = span.depth;
  const shelves = Array.from({ length: CRT.high }, (_, r) => -H / 2 + r * (caseH + CRT.shelf + CRT.gap) + CRT.shelf / 2);
  group.add(instances(unitBox(), m.steel, shelves.flatMap(y => [place(V(0, y, shelfD / 2 - CRT.lip / 2), V(shelfW, CRT.shelf, shelfD)),
    place(V(0, y + CRT.shelf, caseD + CRT.lip / 2 - 0.003), V(shelfW, 0.025, 0.006))])));
  const deadCount = alive.filter(v => v === 0).length;
  const zs = [-CRT.lip / 2 + 0.02, caseD + CRT.lip / 2 - 0.02];
  return { group: body, alive: alive.reduce((a, b) => a + b, 0) / alive.length, dead: deadCount, grid: `${CRT.across}x${CRT.high} monitors`,
    masks: { monitors: alive }, hang: [-1, 1].flatMap(s => zs.map(z => ({ x: s * (shelfW / 2 - 0.03), z }))) };
}

/** Wall brackets under each of a CRT stack's shelves: a plate on the wall, an arm under the shelf and a brace. */
function shelfBrackets(span: ScreenSpan, m: Materials) {
  const { caseH, caseD } = span, H = span.h;
  const xs = span.w > 1.8 ? [-0.4, 0, 0.4].map(k => k * span.w) : [-0.36, 0.36].map(k => k * span.w);
  const reach = CRT.mount + caseD * 0.9;
  const parts: THREE.Matrix4[] = [];
  for (let r = 0; r < CRT.high; r++) {
    const y = -H / 2 + r * (caseH + CRT.shelf + CRT.gap); // the shelf's underside
    for (const px of xs) {
      parts.push(place(V(px, y - 0.1, 0.004), V(0.04, 0.2, 0.008)), place(V(px, y - 0.0125, reach / 2), V(0.03, 0.025, reach)));
      const brace = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), Math.atan2(0.17, reach * 0.6));
      parts.push(place(V(px, y - 0.1, reach * 0.3 + 0.004), V(0.02, 0.02, Math.hypot(0.17, reach * 0.6)), brace));
    }
  }
  const group = new THREE.Group();
  group.add(instances(unitBox(), m.steel, parts));
  return group;
}

// ------------------------------------------------------------------------------------------------ hanging
/** Rods (or cables) from the underside overhead down to each point where they meet the housing's top, which leans `tilt` about its middle. */
function hangers(points: { x: number; z: number }[], length: number, tilt: number, radius: number, m: Materials) {
  const group = new THREE.Group();
  const rods = points.map(({ x: px, z }) => {
    const top = V(px, length, z), bottom = V(px * Math.cos(tilt), px * Math.sin(tilt), z);
    const dir = top.clone().sub(bottom);
    return place(top.clone().add(bottom).multiplyScalar(0.5), V(radius, dir.length(), radius), new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.normalize()));
  });
  group.add(instances(new THREE.CylinderGeometry(1, 1, 1, 10), m.steel, rods));
  group.add(instances(new THREE.CylinderGeometry(1, 1, 1, 18), m.steel, points.map(({ x: px, z }) => place(V(px, length + 0.006, z), V(0.04, 0.012, 0.04)))));
  return group;
}

// ------------------------------------------------------------------------------------------------ build
export function makeScreen(x: Ctx, it: ScreenItem): Built {
  screenCheck(it);
  const design = designOf(it).id as ScreenDesign;
  if (!x.fitted) throw new Error(`graphic "${it.name}" (screen) requires scan fitting`);
  const frames = x.frames;
  if (!frames) throw new Error(`graphic "${it.name}" (screen) needs its frames: buildGfx loads public/screens/${it.src}/`);
  const fitted = { ...x, fitted: x.fitted };
  const aspect = frames.manifest.h / frames.manifest.w;
  const span = screenSpan(it, aspect);
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const m: Materials = { steel: fittedMetal(fitted, [0.42, 0.43, 0.45], 0.4, 0.85), dark: fittedMetal(fitted, [0.04, 0.04, 0.045], 0.5, 0.4) };
  const u: Uniforms = { s: uniform(0), on: uniform(0), backlight: uniform(0), line: uniform(0), open: uniform(0), avg: uniform(new THREE.Vector3()) };
  const elements = design === "ledWall" ? span.cols * span.rows : design === "bezel" ? 24 : CRT.across * CRT.high;
  const dead = x.deadBulbSeed === undefined ? undefined : deadMask(x.deadBulbSeed, elements);
  const body = design === "ledWall" ? ledBody(fitted, it, span, frames, u, dead)
    : design === "bezel" ? bezelBody(fitted, it, span, frames, u, dead) : crtBody(fitted, it, span, frames, u, dead, m);

  const root = it.mount === "wall" ? faceGroup(world(it.at.u, it.at.v, it.at.y), { u: it.at.u + it.normal.u, v: it.at.v + it.normal.v })
    : faceGroup(world(it.at.u, it.at.v, it.at.y), it.faceToward);
  if (it.mount === "wall") {
    body.group.position.z = span.hardware;
    root.add(body.group, design === "ledWall" ? ledRails(span, m) : design === "bezel" ? flatMount(span, m) : shelfBrackets(span, m));
  } else {
    const random = rng(x.seed + 7);
    const lean = (0.5 + 0.5 * random()) * (random() < 0.5 ? -1 : 1) * 2 * Math.PI / 180; // up to 2 degrees off true
    const tilt = treatments.includes("neglected") ? lean : 0;
    const swing = new THREE.Group();
    swing.name = "swing";
    swing.rotation.z = tilt;
    body.group.position.set(0, -span.h / 2, -span.depth / 2);
    swing.add(body.group);
    const length = it.hangTo - it.at.y;
    const points = body.hang.map(p => ({ x: p.x, z: p.z - span.depth / 2 }));
    if (design === "ledWall") {
      // a flying bar along the top, on steel cables
      swing.add(box(span.w + 0.06, 0.05, 0.06, m.steel, 0, 0.025, 0));
      root.add(hangers(points.map(p => ({ ...p, z: 0 })), length, tilt, 0.003, m));
    } else if (design === "bezel") {
      // a ceiling pole behind the display, and the bracket that holds it
      const pz = -span.depth / 2 - 0.03, drop = 0.25 * span.h;
      swing.add(box(0.14, 0.09, 0.03, m.dark, 0, -drop, -span.depth / 2 - 0.015));
      const pole = new THREE.Group();
      pole.add(box(0.04, length + drop, 0.04, m.steel, 0, (length - drop) / 2, pz));
      pole.add(instances(new THREE.CylinderGeometry(1, 1, 1, 18), m.steel, [place(V(0, length + 0.006, pz), V(0.06, 0.012, 0.06))]));
      root.add(pole);
    } else {
      // a cage round the rack: corner posts and a top frame, on four rods
      const corners = [-1, 1].flatMap(s => [-span.depth / 2 + 0.01, span.depth / 2 - 0.01].map(z => ({ x: s * (span.w / 2 - 0.012), z })));
      swing.add(instances(unitBox(), m.steel, [
        ...corners.map(p => place(V(p.x, -span.h / 2 + 0.015, p.z), V(0.024, span.h + 0.03, 0.024))),
        ...[-1, 1].map(s => place(V(0, 0.015, s * (span.depth / 2 - 0.01)), V(span.w, 0.024, 0.024))),
        ...[-1, 1].map(s => place(V(s * (span.w / 2 - 0.012), 0.015, 0), V(0.024, 0.024, span.depth)))]));
      root.add(hangers(points.map(p => ({ ...p, z: Math.sign(p.z) * (span.depth / 2 - 0.01) })), length, tilt, 0.006, m));
    }
    root.add(swing);
  }
  x.e.scene.add(root);

  const tOn = screenOn(it);
  const { fps, count, avg } = frames.manifest;
  const loop = it.loop === true;
  const drained = treatments.includes("drained");
  const drain = (c: number[]): RGB => {
    if (!drained) return c;
    const l = c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
    return c.map(v => l + DRAIN_KEEP * (v - l));
  };
  const shownAt = (t: number) => clipFrame(t, tOn, fps, count, loop);
  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  const power = screenLightPower(it, body.alive, aspect);
  const mean = drain([0, 1, 2].map(k => avg.reduce((s, c) => s + c[k], 0) / avg.length));
  // [spill] a line light across the picture, as bright as the frame on show (its luminance, stored values)
  const shownLuma = (t: number) => {
    const k = shownAt(t);
    if (k === undefined) return 0;
    const c = drain(avg[k]);
    return c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
  };
  const { right } = screenAxes(it);
  const light: PieceLight = {
    name: it.name, at: screenLightAt(it, aspect), color: mean, radius: lightReach(power),
    span: [right[0] * span.picture.w / 2, 0, right[2] * span.picture.w / 2],
    power: t => t < tOn || t >= (it.until ?? Infinity) ? 0
      : power * shownLuma(t) * (flicker ? flickerGain(t, phase) : 1),
    colorAt: t => { const k = shownAt(t); return k === undefined ? [0, 0, 0] : drain(avg[k]); },
  };
  root.userData.screen = {
    seed: x.seed, alive: body.alive, ...body.masks,
    state: () => ({ s: u.s.value, on: u.on.value, backlight: u.backlight.value, line: u.line.value, open: u.open.value,
      avg: u.avg.value.toArray(), frame: (frames.texture.image as { url?: string } | null)?.url }),
  };
  let draws = 0;
  root.traverse(o => { if (o instanceof THREE.Mesh) draws++; });
  return {
    objects: [root], lights: [light],
    metrics: `screen "${it.name}" ${design} ${body.grid}, ${span.w.toFixed(2)}x${span.h.toFixed(2)} m, ${it.mount}, clip "${it.src}" `
      + `${count} frame${count === 1 ? "" : "s"} at ${fps} fps, ${loop ? "loops" : "holds"}, ${draws} draws, ${body.dead} dead`,
    prepare: t => frames.prepare(t),
    step: s => {
      const t = it.t0 + s, k = shownAt(t);
      u.s.value = s;
      u.on.value = k === undefined ? 0 : 1;
      u.backlight.value = backlightAt(s);
      const crt = crtOpen(s);
      u.line.value = crt.line;
      u.open.value = crt.open;
      u.avg.value.fromArray(k === undefined ? [0, 0, 0] : avg[k]);
    },
    dispose: () => {
      root.removeFromParent();
      frames.dispose();
      for (const map of body.textures ?? []) map.dispose();
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        const material = o.material as THREE.Material;
        o.geometry.dispose();
        material.dispose();
      });
    },
  };
}

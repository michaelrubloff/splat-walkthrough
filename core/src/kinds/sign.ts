/**
 * Signs hung from a structure overhead. `classic` is the original plate on two rods (the film's own look, drawn with
 * plain materials unless the film is fitted); `lightbox` and `enamel` are drawn with fitted materials, so the scan's
 * light falls on them, and the lightbox lights the scan back.
 */
import * as THREE from "three/webgpu";
import { exp, float, mix, mx_noise_float, normalLocal, positionLocal, smoothstep, texture, uv, vec2, vec3 } from "three/tsl";
import type { Built, Ctx } from "../gfx.ts";
import { accentBar, canvasTex, css, faceGroup, faceOfPlate, fit, font, plateBox, TPX } from "../gfxFace.ts";
import { designOf } from "../gfxDesign.ts";
import { grain, kelvinColor, rng, soften } from "../gfxLook.ts";
import { deadMask, failingTube, flickerGain, flickerPhase } from "../gfxTreat.ts";
import { wearTint } from "../gfxWear.ts";
import { treatmentsFor } from "../themes.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import { UNCALIBRATED_BACKLIGHT, type FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import { lightPower, lightReach } from "../lightBudget.ts";
import { ramp, signFacing, signLightAt, signLightSpan, signState, world, type RGB, type SignItem } from "../gfxPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
const rgb = (c: RGB) => vec3(c[0], c[1], c[2]);

// ------------------------------------------------------------------------------------------------ classic
const makeClassic = (x: Ctx, it: SignItem): Built => {
  const depth = 0.07;
  const W = Math.round(it.w * TPX);
  const H = Math.round(it.h * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  const { base, finish } = faceOfPlate(x, W, H);
  const outer = faceGroup(world(it.at.u, it.at.v, it.at.y), it.faceToward);
  const hinge = new THREE.Group();
  outer.add(hinge);
  const panel = plateBox(x, it.w, it.h, depth, face.tex);
  panel.position.set(-it.w / 2, -it.h / 2, 0);
  hinge.add(panel);
  const bar = new THREE.Mesh(new THREE.BoxGeometry(it.w * 0.94, 0.06, 0.06), x.basic(x.c.steel));
  bar.position.set(0, 0.02, -depth / 2);
  outer.add(bar);
  const rodLen = Math.max(0.05, it.hangTo - it.at.y);
  const rods = [-0.42, 0.42].map((k) => {
    const r = new THREE.Mesh(new THREE.BoxGeometry(0.045, 1, 0.045), x.basic(x.c.steel));
    r.position.set(k * it.w, 0, -depth / 2);
    outer.add(r);
    return r;
  });
  x.e.scene.add(outer);
  const letters = [...it.text];
  const c = face.ctx;
  const x0 = accentBar(x, c, H);
  const size = fit(c, x.head, it.text, H * 0.42, W - x0 - Math.round(H * 0.16));
  c.font = font(x.head, size);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  const baseY = Math.round(H / 2 + cap / 2);
  // Drawn without fitting, its plain materials take no treatment: a wear theme's grime and rust are multiplied onto the
  // face instead, the shader's own field (fitted, the materials wear in the shader).
  const tint = x.fitted ? undefined : wearTint(W, H, x.seed, treatmentsFor(x.cfg.theme, it.treat).treatments);
  let wear: HTMLCanvasElement | undefined;
  if (tint) {
    wear = document.createElement("canvas");
    wear.width = W;
    wear.height = H;
    const g = wear.getContext("2d")!;
    const image = g.createImageData(W, H);
    image.data.set(tint);
    g.putImageData(image, 0, 0);
  }
  return {
    objects: [outer],
    metrics: `sign "${it.name}" ${it.w}x${it.h} m, capitals ${((cap / H) * it.h).toFixed(3)} m (${(cap / H).toFixed(3)} of the plate)`,
    step: (s) => {
      const st = signState(s, letters.length);
      rods.forEach((r) => {
        const L = Math.max(1e-4, st.rods * rodLen);
        r.visible = st.rods > 0;
        r.scale.set(1, L, 1);
        r.position.y = rodLen - L / 2; // they come down from the structure
      });
      bar.visible = hinge.visible = st.hung;
      hinge.rotation.set(st.angle, 0, 0);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      accentBar(x, c, H);
      c.save();
      c.beginPath();
      c.rect(0, 0, W, baseY + size * 0.24); // the mask the letters rise out of
      c.clip();
      c.font = font(x.head, size);
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      c.fillStyle = css(x.c.ink);
      letters.forEach((ch, i) => {
        if (st.letters[i] <= 0) return;
        const lx = x0 + c.measureText(it.text.slice(0, letters.slice(0, i).join("").length)).width; // keeps the font's spacing
        c.fillText(ch, lx, baseY + (1 - st.letters[i]) * size * 1.05);
      });
      c.restore();
      finish(c, 1.0);
      if (wear) {
        c.globalCompositeOperation = "multiply";
        c.drawImage(wear, 0, 0);
        c.globalCompositeOperation = "source-over";
      }
      face.tex.needsUpdate = true;
    },
  };
};

// ------------------------------------------------------------------------------------------- shared parts
const WARM_WHITE_K = 3500;
function check(it: SignItem, design: string) {
  const bad = (what: string) => new Error(`graphic "${it.name}" (sign): ${what}`);
  if (it.rods !== undefined && it.rods !== "rods" && it.rods !== "chains") {
    throw bad(`rods must be "rods" or "chains", not ${JSON.stringify(it.rods)}`);
  }
  for (const key of ["w", "h"] as const) {
    if (!(it[key] > 0) || !Number.isFinite(it[key])) throw bad(`${key} must be a positive number of meters, not ${it[key]}`);
  }
  if (design === "classic") return;
  if (it.w < 0.3 || it.h < 0.15) throw bad(`a ${design} needs w of at least 0.3 m and h of at least 0.15 m, not ${it.w} by ${it.h}`);
  if (!(it.hangTo - it.at.y >= 0.05)) {
    throw bad(`hangTo ${it.hangTo} must be at least 0.05 m above the plate's top edge (at.y ${it.at.y})`);
  }
}

type Hanger = { update(progress: number): void };
/** Rods or chains from the structure overhead (tops) down to the sign's mounting points (bottoms), in the sign's frame. */
function hangers(root: THREE.Group, x: Fitted, kind: "rods" | "chains", tops: [number, number][],
    bottoms: [number, number][], z: number): Hanger {
  const metal = x.fitted({ color: [0.46, 0.47, 0.49], roughness: 0.42, metalness: 0.85 });
  const parts: Hanger[] = tops.map((top, i) => {
    const [dx, dy] = [bottoms[i][0] - top[0], bottoms[i][1] - top[1]];
    const length = Math.hypot(dx, dy);
    const angle = Math.atan2(dx, -dy); // turns the downward direction toward the mounting point
    if (kind === "rods") {
      const geometry = new THREE.CylinderGeometry(0.011, 0.011, 1, 10);
      geometry.translate(0, -0.5, 0);
      const rod = new THREE.Mesh(geometry, metal);
      rod.position.set(top[0], top[1], z);
      rod.rotation.z = angle;
      root.add(rod);
      return { update: p => { rod.visible = p > 0; rod.scale.y = Math.max(1e-4, p * length); } };
    }
    const links = Math.max(2, Math.round(length / 0.027));
    const link = new THREE.TorusGeometry(0.011, 0.0035, 6, 14);
    link.scale(1, 1.5, 1);
    const chain = new THREE.InstancedMesh(link, metal, links);
    const down = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
    for (let k = 0; k < links; k++) {
      const along = ((k + 0.5) / links) * length;
      const roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (k % 2) * Math.PI / 2);
      chain.setMatrixAt(k, new THREE.Matrix4().compose(
        new THREE.Vector3(top[0] + (dx / length) * along, top[1] + (dy / length) * along, z),
        down.clone().multiply(roll), new THREE.Vector3(1, 1, 1)));
    }
    chain.frustumCulled = false; // its count changes as it pays out
    root.add(chain);
    return { update: p => { chain.count = Math.round(p * links); chain.visible = chain.count > 0; } };
  });
  return { update: p => parts.forEach(part => part.update(p)) };
}

/** The common frame of a hung sign: the root at the top edge's middle, the tilt a neglected one hangs with, the swing. */
function scaffold(x: Fitted, it: SignItem, attach: { x: number; y: number }, kind: "rods" | "chains", z: number) {
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const random = rng(x.seed + 7);
  const lean = (0.5 + 0.5 * random()) * (random() < 0.5 ? -1 : 1) * 2 * Math.PI / 180; // up to 2 degrees off true
  const tilt = treatments.includes("neglected") ? lean : 0;
  const outer = faceGroup(world(it.at.u, it.at.v, it.at.y), it.faceToward);
  const lean0 = new THREE.Group();
  lean0.rotation.z = tilt;
  const hinge = new THREE.Group();
  lean0.add(hinge);
  outer.add(lean0);
  const rodLen = Math.max(0.05, it.hangTo - it.at.y);
  const sides = [-1, 1];
  const tops = sides.map((s): [number, number] => [s * attach.x, rodLen]);
  // The plate turns about its top middle, so its mounting points lean with it and the two hangers differ in length.
  const bottoms = sides.map((s): [number, number] => [
    s * attach.x * Math.cos(tilt) - attach.y * Math.sin(tilt), s * attach.x * Math.sin(tilt) + attach.y * Math.cos(tilt)]);
  const hanger = hangers(outer, x, kind, tops, bottoms, z);
  x.e.scene.add(outer);
  return { outer, hinge, hanger, treatments, tilt, random };
}

/** Draws letters rising out of a mask at the baseline, as the classic plate does. */
function lettering(c: CanvasRenderingContext2D, x: Ctx, text: string, letters: number[], size: number, x0: number,
    baseY: number, W: number, ink: RGB) {
  const chars = [...text];
  c.save();
  c.beginPath();
  c.rect(0, 0, W, baseY + size * 0.24);
  c.clip();
  c.font = font(x.head, size);
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.fillStyle = css(ink);
  chars.forEach((ch, i) => {
    if (letters[i] <= 0) return;
    const lx = x0 + c.measureText(text.slice(0, chars.slice(0, i).join("").length)).width;
    c.fillText(ch, lx, baseY + (1 - letters[i]) * size * 1.05);
  });
  c.restore();
}

// ---------------------------------------------------------------------------------------------- lightbox
const BOX_DEPTH = 0.12;
const FACE_WHITE: RGB = [0.97, 0.97, 0.95]; // the diffuser's own color: a milky white print
const BOX_FRAME = 0.04;
const luma = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** A lightbox diffuser's milky white print, its luminance: the part of a face drawn at FACE_GLOW times the local white. */
export const FACE_WHITE_LUMA = luma(FACE_WHITE);
/** A light's color at a luminance of 1 (stored values), so a face's backlight sets its brightness alone. */
export const unitTint = (tint: RGB): RGB => tint.map(v => v / Math.max(luma(tint), 1e-6));
/** A lit face's glow over the local white (fitLight.ts FACE_GLOW): the light a box's face throws ([spill]). */
export const LIGHTBOX_FACE_GLOW = 1.3;
/**
 * How much of the place's light a lightbox's opal diffuser reflects (its print times this): opal acrylic passes much of
 * what falls on it into the box, so in a bright place the face is not brighter than its glow allows ([face-glow]).
 */
export const DIFFUSER_REFLECTANCE = 0.62;

/**
 * A lightbox's light, at full, in the film's units ([spill]): its face (inside the frame), FACE_GLOW times as bright
 * as the local white, as a light of that area and glow; the reach is where it falls to 2 % of the place's light.
 */
export const lightboxLight = (it: Pick<SignItem, "w" | "h">, live: number) => {
  const power = lightPower(Math.max(0, it.w - 2 * BOX_FRAME) * Math.max(0, it.h - 2 * BOX_FRAME), LIGHTBOX_FACE_GLOW) * live;
  return { radius: lightReach(power), power };
};

/**
 * A see-through glow plane round a face w x h: clear over the face, `peak` at its edge, fading to nothing `out` from
 * it. The plane is `out` larger than the face on every side unless `plane` gives its size and where the face's middle
 * is on it (along its width, from its middle).
 */
export function haloOpacity(w: number, h: number, out: number, peak: number,
  plane: { w: number; h: number; x: number } = { w: w + 2 * out, h: h + 2 * out, x: 0 }) {
  const p = uv().sub(0.5).mul(vec2(plane.w, plane.h)).sub(vec2(plane.x, 0)).abs();
  const beyond = p.sub(vec2(w / 2, h / 2)).max(0).length();
  const inside = p.x.lessThan(w / 2).and(p.y.lessThan(h / 2));
  return inside.select(float(0), float(1).sub(smoothstep(0, out, beyond)).mul(peak));
}

/** Brightness down a face lit by `levels.length` horizontal tubes, each 1 (lit) or 0 (dead): the diffuser spreads each tube's light over a band. */
function tubeLight(levels: number[], height: number) {
  const n = levels.length, pitch = height / n, sigma = 0.55 * pitch;
  const lit = [levels[0], ...levels, levels[n - 1]]; // the box's mirrored walls repeat the end tubes
  let sum: THREE.Node<"float"> = float(0);
  for (let i = -1; i <= n; i++) {
    const d = positionLocal.y.sub(-height / 2 + (i + 0.5) * pitch).div(sigma);
    sum = sum.add(exp(d.mul(d).mul(-0.5)).mul(lit[i + 1]));
  }
  let flat = 0; // what one row of live tubes adds up to, so a face with none dead reads as even
  for (let k = -3; k <= 3; k++) flat += Math.exp(-(k * k) / (2 * 0.55 * 0.55));
  return sum.div(flat);
}

function makeLightbox(x: Fitted, it: SignItem): Built {
  const attachX = Math.min(0.42 * it.w, it.w / 2 - 0.06);
  const { outer, hinge, hanger, treatments, random: roll } = scaffold(x, it, { x: attachX, y: 0.03 }, it.rods ?? "rods", -BOX_DEPTH / 2);
  const fw = it.w - 2 * BOX_FRAME, fh = it.h - 2 * BOX_FRAME;
  const W = Math.round(fw * TPX), H = Math.round(fh * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  // The diffuser's print: milky white with dark vinyl lettering and the accent bar, lit from behind.
  const base = document.createElement("canvas");
  base.width = W;
  base.height = H;
  const g = base.getContext("2d")!;
  g.fillStyle = css(FACE_WHITE);
  g.fillRect(0, 0, W, H);
  if (x.cfg.textured) {
    g.globalCompositeOperation = "multiply";
    g.drawImage(grain(W, H, x.seed + 31, { fine: 0.03, blotch: 0.05, streaks: 0 }), 0, 0);
    g.globalCompositeOperation = "source-over";
  }
  const c = face.ctx;
  const x0 = accentBar(x, c, H);
  const size = fit(c, x.head, it.text, H * 0.42, W - x0 - Math.round(H * 0.16));
  c.font = font(x.head, size);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  const baseY = Math.round(H / 2 + cap / 2);

  const tubes = Math.min(12, Math.max(5, Math.round(fh / 0.12)));
  const dead = x.deadBulbSeed === undefined ? Array<boolean>(tubes).fill(false) : deadMask(x.deadBulbSeed, tubes);
  const levels = dead.map(isDead => isDead ? 0 : 0.92 + 0.08 * roll());
  // Under flicker one live tube fails and stutters; the others hold, so a horror box stays lit ([horror]).
  const flicker = treatments.includes("flicker");
  const failing = flicker ? failingTube(dead, x.seed) : undefined;
  const total = levels.reduce((sum, v) => sum + v, 0);
  const failingPart = failing === undefined || !(total > 0) ? 0 : levels[failing] / total; // its share of the box's light
  const kelvin = x.cfg.place?.measured?.kelvin;
  const tint = kelvinColor(kelvin ?? WARM_WHITE_K);

  const aluminium = x.fitted({ color: [0.74, 0.75, 0.77], roughness: 0.36, metalness: 0.9,
    albedoNode: rgb([0.74, 0.75, 0.77]).mul(mx_noise_float(positionLocal.mul(vec3(3, 160, 3)).add(x.seed % 97)).mul(0.07).add(0.93)) });
  const print = texture(face.tex);
  // The tubes' light through the print: a milky white part is drawn FACE_GLOW times the local white, the vinyl
  // lettering stays dark ([face-glow]).
  const back = x.backlight?.(signFacing(it), DIFFUSER_REFLECTANCE * FACE_WHITE_LUMA) ?? UNCALIBRATED_BACKLIGHT;
  const steady = tubeLight(levels, fh);
  // The failing tube's share down the face takes the flicker's gain (gfxTreat.ts), not the whole face.
  const share = failing === undefined ? undefined : tubeLight(levels.map((v, i) => i === failing ? v : 0), fh).div(steady.max(1e-4));
  const diffuser = x.fitted({ color: [DIFFUSER_REFLECTANCE, DIFFUSER_REFLECTANCE, DIFFUSER_REFLECTANCE], map: face.tex, roughness: 0.34, metalness: 0,
    emissionNode: print.rgb.mul(steady).mul(rgb(unitTint(tint))).mul(back / FACE_WHITE_LUMA), elementMask: true,
    ...(share && { flicker: (emission, gain) => emission.mul(float(1).sub(share.mul(gain.oneMinus()))) }) });
  const frame = (w: number, h: number, px: number, py: number) => {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, BOX_DEPTH), aluminium);
    bar.position.set(px, py, -BOX_DEPTH / 2);
    hinge.add(bar);
  };
  frame(it.w, BOX_FRAME, 0, -BOX_FRAME / 2);
  frame(it.w, BOX_FRAME, 0, -it.h + BOX_FRAME / 2);
  for (const s of [-1, 1]) frame(BOX_FRAME, fh, s * (it.w / 2 - BOX_FRAME / 2), -it.h / 2);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh), diffuser);
  screen.position.set(0, -it.h / 2, -0.022);
  hinge.add(screen);
  // The glow bleeding past the face: drawn on the see-through layer round the box (not over its face, which it would
  // wash out), as bright as the backlight and gone 0.3 m out.
  const haze = x.fitted({ color: [0, 0, 0], emissive: unitTint(tint).map(v => v * back), roughness: 1, metalness: 0,
    seeThrough: true, elementMask: true,
    ...(failing !== undefined && { flicker: (emission, gain) => emission.mul(float(1).sub(gain.oneMinus().mul(failingPart))) }) });
  haze.opacityNode = haloOpacity(it.w, it.h, 0.3, 0.32);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(it.w + 0.6, it.h + 0.6), haze);
  glow.position.set(0, -it.h / 2, 0.03);
  glow.layers.set(GFX_SEE_THROUGH_LAYER);
  hinge.add(glow);
  const dark = x.fitted({ color: x.c.dark, roughness: 0.5, metalness: 0.4 });
  for (const s of [-1, 1]) { // the mounting lugs the hangers carry the box by
    const lug = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.03, 0.07), dark);
    lug.position.set(s * attachX, 0.015, -BOX_DEPTH / 2);
    hinge.add(lug);
  }

  const live = total / tubes;
  const phase = flickerPhase(x.seed);
  const { radius, power } = lightboxLight(it, live);
  const light: PieceLight = { name: it.name, at: signLightAt(it), span: signLightSpan(it, it.w / 2 - BOX_FRAME), color: tint, radius,
    power: t => t < it.t0 || t >= (it.until ?? Infinity) ? 0 : power * ramp(t - it.t0, 1.4, 2) *
      (failing === undefined ? 1 : 1 - failingPart * (1 - flickerGain(t, phase))) };
  const letters = [...it.text];
  return {
    objects: [outer], lights: [light],
    metrics: `sign "${it.name}" lightbox ${it.w}x${it.h} m, capitals ${((cap / H) * fh).toFixed(3)} m (${(cap / H * fh / it.h).toFixed(3)} of the plate), ${tubes} tubes, ${dead.filter(Boolean).length} dead`,
    step: s => {
      const st = signState(s, letters.length);
      hanger.update(st.rods);
      hinge.visible = st.hung;
      hinge.rotation.set(st.angle, 0, 0);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      accentBar(x, c, H);
      lettering(c, x, it.text, st.letters, size, x0, baseY, W, x.c.dark);
      if (x.cfg.textured) soften(c, 0.8);
      face.tex.needsUpdate = true;
    },
  };
}

// ------------------------------------------------------------------------------------------------ enamel
export const ENAMEL_DEPTH = 0.006;
export const ENAMEL_ROLL = 0.011;

/** A porcelain enamel sign's face: the plate color, an inset border band, and chips at its corners where the enamel flew off. */
export function enamelFace(x: Ctx, W: number, H: number, random: () => number) {
  const base = document.createElement("canvas");
  base.width = W;
  base.height = H;
  const g = base.getContext("2d")!;
  g.fillStyle = css(x.c.plate);
  g.fillRect(0, 0, W, H);
  if (x.cfg.textured) {
    g.globalCompositeOperation = "multiply";
    g.drawImage(grain(W, H, x.seed + 41, { fine: 0.04, blotch: 0.06, streaks: 0 }), 0, 0);
    g.globalCompositeOperation = "source-over";
  }
  const inset = Math.round(H * 0.07), band = Math.max(2, Math.round(H * 0.028)), line = Math.max(1, Math.round(H * 0.008));
  const ring = (at: number, thick: number, color: RGB) => {
    g.fillStyle = css(color);
    g.fillRect(at, at, W - 2 * at, thick);
    g.fillRect(at, H - at - thick, W - 2 * at, thick);
    g.fillRect(at, at, thick, H - 2 * at);
    g.fillRect(W - at - thick, at, thick, H - 2 * at);
  };
  ring(inset, band, x.c.ink);
  ring(inset + band + 2 * line, line, x.c.accent);
  const blob = (px: number, py: number, r: number, color: RGB) => {
    g.fillStyle = css(color);
    g.beginPath();
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * 2 * Math.PI, rr = r * (0.7 + 0.6 * random());
      if (k === 0) g.moveTo(px + rr * Math.cos(a), py + rr * Math.sin(a));
      else g.lineTo(px + rr * Math.cos(a), py + rr * Math.sin(a));
    }
    g.closePath();
    g.fill();
  };
  for (const [cx, cy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    for (let n = 1 + Math.floor(random() * 3); n > 0; n--) {
      const px = cx + (cx ? -1 : 1) * random() * H * 0.1, py = cy + (cy ? -1 : 1) * random() * H * 0.1;
      const r = H * (0.012 + 0.02 * random());
      blob(px, py, r * 1.45, [0.8, 0.76, 0.66]); // the undercoat, then the iron under it
      blob(px, py, r, [0.27, 0.2, 0.16]);
    }
  }
  return base;
}

/** A rounded plate with rolled edges: the front cap carries the print, the roll is plain enamel. Its front is z = 0. */
export function enamelPlate(w: number, h: number) {
  const hw = w / 2 - ENAMEL_ROLL, hh = h / 2 - ENAMEL_ROLL, r = Math.min(0.04, hh / 2);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: ENAMEL_DEPTH, curveSegments: 5, bevelEnabled: true,
    bevelThickness: ENAMEL_ROLL, bevelSize: ENAMEL_ROLL, bevelSegments: 5 });
  geometry.translate(0, 0, -(ENAMEL_DEPTH + ENAMEL_ROLL));
  const position = geometry.getAttribute("position"), uv = geometry.getAttribute("uv");
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, THREE.MathUtils.clamp((position.getX(i) + hw) / (2 * hw), 0, 1),
      THREE.MathUtils.clamp((position.getY(i) + hh) / (2 * hh), 0, 1));
  }
  return { geometry, flat: { w: 2 * hw, h: 2 * hh } };
}

function makeEnamel(x: Fitted, it: SignItem): Built {
  const hole = 0.045;
  const { outer, hinge, hanger, random } = scaffold(x, it, { x: it.w / 2 - hole, y: -hole }, it.rods ?? "chains", -0.012);
  const { geometry, flat } = enamelPlate(it.w, it.h);
  const W = Math.round(flat.w * TPX), H = Math.round(flat.h * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  const base = enamelFace(x, W, H, random);
  const c = face.ctx;
  const margin = Math.round(H * 0.2);
  const size = fit(c, x.head, it.text, H * 0.4, W - 2 * margin);
  c.font = font(x.head, size);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  const baseY = Math.round(H / 2 + cap / 2);
  const x0 = Math.round((W - c.measureText(it.text).width) / 2);

  const printed = texture(face.tex);
  const back = normalLocal.z.lessThan(-0.5).select(float(1), float(0));
  const front = x.fitted({ color: [1, 1, 1], roughness: 0.28, metalness: 0,
    albedoNode: mix(printed.rgb, vec3(0.2, 0.19, 0.18), back) });
  const roll = x.fitted({ color: x.c.plate, roughness: 0.3, metalness: 0 });
  const plate = new THREE.Mesh(geometry, [front, roll]);
  plate.position.set(0, -it.h / 2, 0);
  hinge.add(plate);
  const iron = x.fitted({ color: [0.3, 0.3, 0.32], roughness: 0.4, metalness: 0.85 });
  for (const s of [-1, 1]) { // an eyelet through each top corner
    const eyelet = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.004, 14), iron);
    eyelet.rotation.x = Math.PI / 2;
    eyelet.position.set(s * (it.w / 2 - hole), -hole, 0.002);
    hinge.add(eyelet);
  }
  const letters = [...it.text];
  return {
    objects: [outer],
    metrics: `sign "${it.name}" enamel ${it.w}x${it.h} m, capitals ${((cap / H) * flat.h).toFixed(3)} m (${(cap / H * flat.h / it.h).toFixed(3)} of the plate)`,
    step: s => {
      const st = signState(s, letters.length);
      hanger.update(st.rods);
      hinge.visible = st.hung;
      hinge.rotation.set(st.angle, 0, 0);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      lettering(c, x, it.text, st.letters, size, x0, baseY, W, x.c.ink);
      if (x.cfg.textured) soften(c, 0.6);
      face.tex.needsUpdate = true;
    },
  };
}

// --------------------------------------------------------------------------------------------------- sign
export function makeSign(x: Ctx, it: SignItem): Built {
  const design = designOf(it).id;
  check(it, design);
  if (design === "classic") return makeClassic(x, it);
  if (!x.fitted) throw new Error(`graphic "${it.name}" (sign) requires scan fitting`);
  const fitted = { ...x, fitted: x.fitted };
  return design === "lightbox" ? makeLightbox(fitted, it) : makeEnamel(fitted, it);
}

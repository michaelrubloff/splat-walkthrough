/**
 * Labels: a plate pinned to a real object by a rod (anchor), or standing on a post. `classic` is the original plate
 * (the film's own look, drawn with plain materials unless the film is fitted).
 */
import * as THREE from "three/webgpu";
import { float, mix, normalLocal, texture, vec3 } from "three/tsl";
import type { Built, Ctx } from "../gfx.ts";
import { accentBar, canvasTex, css, faceGroup, faceOfPlate, fit, font, groundShadow, plateBox, TPX } from "../gfxFace.ts";
import { designOf } from "../gfxDesign.ts";
import { grain, rng } from "../gfxLook.ts";
import { flickerPhase } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import { lightPower, lightReach } from "../lightBudget.ts";
import { calloutLightAt, labelState, ramp, world, type LabelItem, type RGB } from "../gfxPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
const rgb = (c: RGB) => vec3(c[0], c[1], c[2]);

const makeClassic = (x: Ctx, it: LabelItem): Built => {
  if (!it.anchor && !it.post) throw new Error(`src/gfxItems.ts: label "${it.name}" needs an anchor or a post`);
  const W = Math.round(it.w * TPX);
  const Hc = Math.round(it.h * TPX);
  const face = canvasTex(W, Hc, x.e.renderer);
  const { base, finish } = faceOfPlate(x, W, Hc);
  const holder = faceGroup(world(it.at.u, it.at.v, it.at.y), it.faceToward);
  const panel = plateBox(x, it.w, it.h, 0.05, face.tex);
  panel.position.set(-it.w / 2, 0, it.post ? 0.06 : 0); // on a post the plate sits on the front of it
  holder.add(panel);
  x.e.scene.add(holder);
  holder.updateMatrixWorld(true);
  // rod-mounted: a = the pin on the real object, b = where the rod meets the plate's edge.
  // post-mounted: a = the post's foot on the ground, b = its top behind the plate.
  const post = it.post;
  const a = post ? new THREE.Vector3(...world(it.at.u, it.at.v, post.floor)) : new THREE.Vector3(...world(it.anchor!.u, it.anchor!.v, it.anchor!.y));
  const b = post
    ? new THREE.Vector3(...world(it.at.u, it.at.v, it.at.y + it.h * 0.42))
    : new THREE.Vector3(it.w * (it.attach ?? 0.9), it.anchor!.y > it.at.y ? it.h / 2 : -it.h / 2, -0.025).applyMatrix4(panel.matrixWorld);
  const rodW = post ? 0.06 : 0.035;
  const rod = new THREE.Mesh(new THREE.BoxGeometry(rodW, 1, rodW), x.basic(x.c.steel));
  const pin = post
    ? new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.03, 0.42), x.basic(x.c.steel)) // a base plate
    : new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 16), x.basic(x.c.accent));
  pin.position.copy(a);
  if (post) pin.position.y += 0.015;
  x.e.scene.add(rod, pin);
  const objects: THREE.Object3D[] = [holder, rod, pin];
  let shadow: THREE.Mesh | null = null;
  if (post && !x.e.fit) {
    shadow = groundShadow(x, 1.3, 1.3);
    shadow.position.copy(a);
    shadow.position.y += 0.02;
    x.e.scene.add(shadow);
    objects.push(shadow);
  }
  const up = new THREE.Vector3(0, 1, 0);
  const c = face.ctx;
  const x0 = accentBar(x, c, Hc);
  const maxW = W - x0 - Math.round(Hc * 0.12);
  const s1 = fit(c, x.head, it.text, Hc * (it.sub ? 0.36 : 0.46), maxW);
  const s2 = it.sub ? fit(c, x.body, it.sub, Hc * 0.24, maxW) : 0;
  c.font = font(x.head, s1);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  return {
    objects,
    metrics: `label "${it.name}" ${it.w}x${it.h} m, capitals ${((cap / Hc) * it.h).toFixed(3)} m (${(cap / Hc).toFixed(3)} of the plate)`,
    step: (s) => {
      const st = labelState(s);
      pin.visible = st.pin > 0;
      pin.scale.setScalar(Math.max(1e-3, st.pin));
      if (shadow) shadow.visible = st.pin > 0.5;
      rod.visible = st.rod > 0;
      const end = a.clone().lerp(b, Math.max(1e-3, st.rod));
      const dir = end.clone().sub(a);
      rod.position.copy(a).addScaledVector(dir, 0.5);
      rod.scale.set(1, Math.max(1e-3, dir.length()), 1);
      rod.quaternion.setFromUnitVectors(up, dir.clone().normalize());
      panel.visible = st.plate > 0;
      panel.scale.set(Math.max(1e-3, st.plate), 1, 1);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      accentBar(x, c, Hc);
      c.save();
      c.beginPath();
      c.rect(x0 - 2, 0, (W - x0) * (1 - Math.pow(1 - st.text, 2.2)), Hc); // the text wipes on from the left
      c.clip();
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      c.fillStyle = css(x.c.ink);
      c.font = font(x.head, s1);
      c.fillText(it.text, x0, Math.round(it.sub ? Hc * 0.48 : Hc / 2 + cap / 2));
      if (it.sub) {
        c.fillStyle = css(x.c.inkDim);
        c.font = font(x.body, s2);
        c.fillText(it.sub, x0, Math.round(Hc * 0.82));
      }
      c.restore();
      finish(c, 1.0);
      face.tex.needsUpdate = true;
    },
  };
};

/**
 * A callout's light at full ([spill]): its dot (22 mm round) an LED at 120 times the local white (5,000 cd/m2 or so)
 * and its ring (55 mm round, 7 mm thick) at 15: a pool of light on the object round the pin.
 */
export const CALLOUT_LIGHT = (() => {
  const power = lightPower(Math.PI * 0.022 ** 2, 120) + lightPower(2 * Math.PI * 0.055 * 0.007, 15);
  return { power, radius: lightReach(power) };
})();

// ------------------------------------------------------------------------------------------- shared parts
function check(it: LabelItem, design: string) {
  const bad = (what: string) => new Error(`graphic "${it.name}" (label): ${what}`);
  if (design === "classic") return;
  for (const key of ["w", "h"] as const) {
    if (!(it[key] > 0) || !Number.isFinite(it[key])) throw bad(`${key} must be a positive number of meters, not ${it[key]}`);
  }
  if (it.w < 0.3 || it.h < 0.15) throw bad(`a ${design} needs w of at least 0.3 m and h of at least 0.15 m, not ${it.w} by ${it.h}`);
  if (design === "callout" && !it.anchor) throw bad("a callout needs an anchor: the point on the real object it points at");
  if (design === "placard") {
    if (!it.post) throw bad("a placard needs a post: { floor: <ground height> }");
    if (!(it.at.y - it.h / 2 - it.post.floor >= 0.3)) {
      throw bad(`the post's floor ${it.post.floor} must be at least 0.3 m below the plate's lower edge (at.y ${it.at.y}, h ${it.h})`);
    }
  }
}

/** A rounded plate with rolled edges: the front cap carries the print, the roll is plain. Its front is z = 0. */
function roundedPlate(w: number, h: number, depth: number, roll: number, radius: number) {
  const hw = w / 2 - roll, hh = h / 2 - roll, r = Math.min(radius, hh / 2);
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
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, curveSegments: 5, bevelEnabled: true,
    bevelThickness: roll, bevelSize: roll, bevelSegments: 4 });
  geometry.translate(0, 0, -(depth + roll));
  const position = geometry.getAttribute("position"), uv = geometry.getAttribute("uv");
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, THREE.MathUtils.clamp((position.getX(i) + hw) / (2 * hw), 0, 1),
      THREE.MathUtils.clamp((position.getY(i) + hh) / (2 * hh), 0, 1));
  }
  return { geometry, flat: { w: 2 * hw, h: 2 * hh }, thickness: depth + 2 * roll };
}

/** The print on the front cap; the back is plain dark. */
const printOf = (x: Fitted, tex: THREE.Texture, roughness: number, metalness: number) => {
  const printed = texture(tex);
  const back = normalLocal.z.lessThan(-0.5).select(float(1), float(0));
  return x.fitted({ color: [1, 1, 1], roughness, metalness, albedoNode: mix(printed.rgb, vec3(0.05, 0.05, 0.055), back) });
};

// ------------------------------------------------------------------------------------------------ callout
const CALLOUT_DEPTH = 0.004;
const CALLOUT_ROLL = 0.007;

function makeCallout(x: Fitted, it: LabelItem): Built {
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const { geometry, flat, thickness } = roundedPlate(it.w, it.h, CALLOUT_DEPTH, CALLOUT_ROLL, 0.035);
  const W = Math.round(flat.w * TPX), H = Math.round(flat.h * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  // The panel: the film's plate color as a smoked, satin lacquer; a hairline in the accent inside its edge, a short
  // accent rule under the first line, and the words wiping on.
  const base = document.createElement("canvas");
  base.width = W;
  base.height = H;
  const g = base.getContext("2d")!;
  g.fillStyle = css(x.c.plate);
  g.fillRect(0, 0, W, H);
  if (x.cfg.textured) {
    g.globalCompositeOperation = "multiply";
    g.drawImage(grain(W, H, x.seed + 51, { fine: 0.03, blotch: 0.05, streaks: 0 }), 0, 0);
    g.globalCompositeOperation = "source-over";
  }
  const inset = Math.round(H * 0.07), line = Math.max(1, Math.round(H * 0.012));
  g.globalAlpha = 0.45;
  g.fillStyle = css(x.c.accent);
  g.fillRect(inset, inset, W - 2 * inset, line);
  g.fillRect(inset, H - inset - line, W - 2 * inset, line);
  g.fillRect(inset, inset, line, H - 2 * inset);
  g.fillRect(W - inset - line, inset, line, H - 2 * inset);
  g.globalAlpha = 1;
  const c = face.ctx;
  const pad = Math.round(H * 0.2);
  const maxW = W - 2 * pad;
  const s1 = fit(c, x.head, it.text, H * (it.sub ? 0.3 : 0.38), maxW);
  const s2 = it.sub ? fit(c, x.body, it.sub, H * 0.18, maxW) : 0;
  c.font = font(x.head, s1);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  const y1 = Math.round(it.sub ? H * 0.43 : H / 2 + cap / 2);
  const ruleY = Math.round(H * 0.53), ruleW = Math.round(Math.min(W * 0.18, H * 0.5));
  g.fillStyle = css(x.c.accent);
  if (it.sub) g.fillRect(pad, ruleY, ruleW, Math.max(2, Math.round(H * 0.022)));

  const holder = faceGroup(world(it.at.u, it.at.v, it.at.y), it.faceToward);
  x.e.scene.add(holder);
  holder.updateMatrixWorld(true);
  const lacquer = printOf(x, face.tex, 0.24, 0);
  const rim = x.fitted({ color: [0.62, 0.63, 0.66], roughness: 0.38, metalness: 0.9 });
  const panel = new THREE.Mesh(geometry, [lacquer, rim]);
  holder.add(panel);

  // Where the leader meets the panel: the nearest point of its outline to the anchor, on the back of the plate.
  const target = holder.worldToLocal(new THREE.Vector3(...world(it.anchor!.u, it.anchor!.v, it.anchor!.y)));
  const [hw, hh] = [it.w / 2, it.h / 2];
  const edge = new THREE.Vector3(THREE.MathUtils.clamp(target.x, -hw, hw), THREE.MathUtils.clamp(target.y, -hh, hh), -thickness / 2);
  if (Math.abs(target.x) < hw && Math.abs(target.y) < hh) { // behind the panel: leave by its nearest side
    const toSide = [hw - Math.abs(target.x), hh - Math.abs(target.y)];
    if (toSide[0] < toSide[1]) edge.x = Math.sign(target.x || 1) * hw; else edge.y = Math.sign(target.y || 1) * hh;
  }
  const direction = target.clone().sub(edge);
  const length = Math.max(1e-3, direction.length());
  const dead = x.deadBulbSeed !== undefined;
  const glow = (k: number): THREE.Node<"vec3"> => dead ? vec3(0, 0, 0) : rgb(x.c.accent).mul(k);
  const leaderGeometry = new THREE.CylinderGeometry(0.0035, 0.0035, 1, 8);
  leaderGeometry.translate(0, 0.5, 0); // from the dot toward the panel
  const leader = new THREE.Mesh(leaderGeometry, x.fitted({ color: x.c.accent, roughness: 0.5, metalness: 0.2,
    emissionNode: glow(0.35), elementMask: true }));
  leader.name = "leader";
  leader.position.copy(target);
  leader.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().multiplyScalar(-1).normalize());
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 20, 14), x.fitted({ color: [0.04, 0.04, 0.04], roughness: 0.4,
    metalness: 0, emissionNode: glow(1.8), elementMask: true }));
  dot.name = "dot";
  dot.position.copy(target);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.0035, 8, 40), x.fitted({ color: x.c.accent, roughness: 0.5, metalness: 0,
    emissionNode: glow(0.6), elementMask: true }));
  halo.name = "halo";
  halo.position.copy(target);
  holder.add(leader, dot, halo);

  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  const top = Math.max(...x.c.accent, 1e-3);
  const light: PieceLight = { name: it.name, at: calloutLightAt(it), color: x.c.accent.map(v => v / top) as unknown as RGB,
    radius: CALLOUT_LIGHT.radius,
    power: t => dead || t < it.t0 || t >= (it.until ?? Infinity) ? 0 : CALLOUT_LIGHT.power * ramp(t - it.t0, 0.05, 0.5) *
      (flicker ? 0.72 + 0.28 * Math.sin(31 * t + phase) * Math.sin(13 * t + phase) : 1) };
  return {
    objects: [holder], lights: [light],
    metrics: `label "${it.name}" callout ${it.w}x${it.h} m, capitals ${((cap / H) * flat.h).toFixed(3)} m (${(cap / H * flat.h / it.h).toFixed(3)} of the plate), dot ${dead ? "dead" : "lit"}`,
    step: s => {
      const st = labelState(s);
      for (const part of [dot, halo]) {
        part.visible = st.pin > 0;
        part.scale.setScalar(Math.max(1e-3, st.pin));
      }
      leader.visible = st.rod > 0;
      leader.scale.set(1, Math.max(1e-4, length * st.rod), 1);
      panel.visible = st.plate > 0;
      panel.scale.setScalar(Math.max(1e-3, st.plate));
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      c.save();
      c.beginPath();
      c.rect(pad - 2, 0, (W - pad) * (1 - Math.pow(1 - st.text, 2.2)), H); // the words wipe on from the left
      c.clip();
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      c.fillStyle = css(x.c.ink);
      c.font = font(x.head, s1);
      c.fillText(it.text, pad, y1);
      if (it.sub) {
        c.fillStyle = css(x.c.inkDim);
        c.font = font(x.body, s2);
        c.fillText(it.sub, pad, Math.round(H * 0.8));
      }
      c.restore();
      face.tex.needsUpdate = true;
    },
  };
}

// ------------------------------------------------------------------------------------------------ placard
const PLACARD_TILT = 28 * Math.PI / 180; // the plate leans back so its face looks up toward a standing viewer's eyes
const PLACARD_DEPTH = 0.012;
const PLACARD_ROLL = 0.008;
const BRONZE: RGB = [0.36, 0.27, 0.16];

function makePlacard(x: Fitted, it: LabelItem): Built {
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const random = rng(x.seed + 7);
  const lean = (0.5 + 0.5 * random()) * (random() < 0.5 ? -1 : 1) * 2 * Math.PI / 180; // up to 2 degrees off true
  const height = it.at.y - it.post!.floor;
  const { geometry, flat, thickness } = roundedPlate(it.w, it.h, PLACARD_DEPTH, PLACARD_ROLL, 0.012);
  const W = Math.round(flat.w * TPX), H = Math.round(flat.h * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  // The plate: the film's plate color, matte, with a double rule inside the edge; the words are engraved and paint-filled.
  const base = document.createElement("canvas");
  base.width = W;
  base.height = H;
  const g = base.getContext("2d")!;
  g.fillStyle = css(x.c.plate);
  g.fillRect(0, 0, W, H);
  if (x.cfg.textured) {
    g.globalCompositeOperation = "multiply";
    g.drawImage(grain(W, H, x.seed + 61, { fine: 0.06, blotch: 0.08, streaks: 0 }), 0, 0);
    g.globalCompositeOperation = "source-over";
  }
  const inset = Math.round(H * 0.06), line = Math.max(1, Math.round(H * 0.01));
  g.fillStyle = css(x.c.inkDim);
  g.globalAlpha = 0.5;
  for (const k of [0, 3 * line]) {
    const at = inset + k;
    g.fillRect(at, at, W - 2 * at, line);
    g.fillRect(at, H - at - line, W - 2 * at, line);
    g.fillRect(at, at, line, H - 2 * at);
    g.fillRect(W - at - line, at, line, H - 2 * at);
  }
  g.globalAlpha = 1;
  const c = face.ctx;
  const pad = Math.round(H * 0.2);
  const maxW = W - 2 * pad;
  const s1 = fit(c, x.head, it.text, H * (it.sub ? 0.26 : 0.34), maxW);
  const s2 = it.sub ? fit(c, x.body, it.sub, H * 0.15, maxW) : 0;
  c.font = font(x.head, s1);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  const y1 = Math.round(it.sub ? H * 0.4 : H / 2 + cap / 2);
  g.fillStyle = css(x.c.accent);
  if (it.sub) g.fillRect(pad, Math.round(H * 0.5), Math.round(Math.min(W * 0.16, H * 0.4)), Math.max(2, Math.round(H * 0.02)));

  // The stand: a root at the post's foot, the leaning post, and the plate on its bracket at the top.
  const root = faceGroup(world(it.at.u, it.at.v, it.post!.floor), it.faceToward);
  const leaning = new THREE.Group();
  leaning.rotation.z = treatments.includes("neglected") ? lean : 0;
  root.add(leaning);
  const steel = x.fitted({ color: [0.2, 0.21, 0.23], roughness: 0.55, metalness: 0.85 });
  const plateGroup = new THREE.Group();
  plateGroup.name = "plate";
  plateGroup.position.set(0, height, 0);
  plateGroup.rotation.x = -PLACARD_TILT;
  leaning.add(plateGroup);
  const matte = printOf(x, face.tex, 0.88, 0);
  const frame = x.fitted({ color: BRONZE, roughness: 0.5, metalness: 0.8 });
  plateGroup.add(new THREE.Mesh(geometry, [matte, frame]));
  // the bracket: a block on the back of the plate, and the post's top inside it
  const back = new THREE.Vector3(0, 0, -(thickness + 0.04)).applyEuler(plateGroup.rotation);
  const block = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.07), steel);
  block.position.set(0, 0, -(thickness + 0.035));
  plateGroup.add(block);
  const postGeometry = new THREE.CylinderGeometry(0.017, 0.026, 1, 14);
  postGeometry.translate(0, 0.5, 0);
  const post = new THREE.Mesh(postGeometry, steel);
  post.name = "post";
  const top = height + back.y;
  post.position.set(0, 0, back.z);
  leaning.add(post);
  const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.17, 0.016, 28), steel);
  flange.position.set(0, 0.008, back.z);
  leaning.add(flange);
  x.e.scene.add(root);
  return {
    objects: [root],
    metrics: `label "${it.name}" placard ${it.w}x${it.h} m, capitals ${((cap / H) * flat.h).toFixed(3)} m (${(cap / H * flat.h / it.h).toFixed(3)} of the plate), post ${height.toFixed(2)} m`,
    step: s => {
      const st = labelState(s);
      flange.visible = st.pin > 0;
      flange.scale.setScalar(Math.max(1e-3, st.pin));
      post.visible = st.rod > 0;
      post.scale.set(1, Math.max(1e-3, top * st.rod), 1);
      plateGroup.visible = st.plate > 0;
      plateGroup.scale.setScalar(Math.max(1e-3, st.plate));
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      c.save();
      c.beginPath();
      c.rect(pad - 2, 0, (W - pad) * (1 - Math.pow(1 - st.text, 2.2)), H);
      c.clip();
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      // engraved: a shadow on the cut's upper lip, a catch-light on its lower, the paint in between
      const engrave = (text: string, spec: string, size: number, at: number, ink: RGB) => {
        c.font = font(spec, size);
        c.fillStyle = "rgba(0,0,0,0.55)";
        c.fillText(text, pad - 1, at - 1);
        c.fillStyle = "rgba(255,255,255,0.22)";
        c.fillText(text, pad + 1, at + 1);
        c.fillStyle = css(ink);
        c.fillText(text, pad, at);
      };
      engrave(it.text, x.head, s1, y1, x.c.ink);
      if (it.sub) engrave(it.sub, x.body, s2, Math.round(H * 0.78), x.c.inkDim);
      c.restore();
      face.tex.needsUpdate = true;
    },
  };
}

// --------------------------------------------------------------------------------------------------- label
export function makeLabel(x: Ctx, it: LabelItem): Built {
  const design = designOf(it).id;
  check(it, design);
  if (design === "classic") return makeClassic(x, it);
  if (!x.fitted) throw new Error(`graphic "${it.name}" (label) requires scan fitting`);
  const fitted = { ...x, fitted: x.fitted };
  return design === "callout" ? makeCallout(fitted, it) : makePlacard(fitted, it);
}

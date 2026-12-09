/**
 * Graphics that stand INSIDE the scan (experimental; Remotion and HyperFrames): the items of src/gfxItems.ts as
 * three.js objects in the splat scene (src/phone.ts Engine.scene). src/gfxPlan.ts holds what an item is and every
 * moment of its animation; src/gfxLook.ts the painted, worn look.
 *
 * The six original kinds are opaque and write depth (cut-outs by alphaTest). By default three.js draws opaque objects
 * first, then Radix draws the splats with the depth test on and no depth write, so a splat in front of a graphic
 * covers it and a splat behind it is hidden ([gfx-depth]). Colors are raw values, written as the splats store
 * theirs (textures with no color space, materials not tone-mapped), so the phone's passes (distortion, glare,
 * grain, exposure, white balance, the hand's motion blur) treat graphics and capture alike. Graphics stay sharp
 * by default. With fitting enabled, the pieces pass applies the phone's depth of field before the sensor.
 * Every frame sets every animated property from the film's time alone ([pure-time]); canvas textures are redrawn.
 */
import * as THREE from "three/webgpu";
import type { Engine } from "./phone.ts";
import { roomToWorld } from "./room.ts";
import {
  dimensionPlate,
  dimensionState,
  labelState,
  paintGroundAt,
  routeDefaults,
  routeGround,
  routeUV,
  signState,
  titleState,
  tickerFrame,
  world,
  type DimensionItem,
  type GfxConfig,
  type GfxItem,
  type LabelItem,
  type PaintItem,
  type RouteItem,
  type SignItem,
  type TitleItem,
  type UV,
  type V3,
} from "./gfxPlan.ts";
import { designOf, itemNeedsFit, itemSeed } from "./gfxDesign.ts";
import {
  WHITE_ALBEDO, bakeLight, bakeProbe, fittedMaterial, type FitLight, type FitMaterialFactory,
} from "./fitLight.ts";
import { applyTreatments } from "./gfxTreat.ts";
import type { SceneLight } from "./fxMath.ts";
import { treatmentsFor } from "./themes.ts";
import { setFitLayers } from "./fitLayer.ts";
import { budgetLights, lightsLine, setPieceLights, type PieceLight } from "./fitShade.ts";
import { grain, matched, plate, soften, stipple, wear } from "./gfxLook.ts";
import { makeTicker } from "./gfxTicker.ts";
import { createRouteMaterial, makeRoute } from "./kinds/route.ts";
import { makeArrow } from "./kinds/arrow.ts";
import { makePaint } from "./kinds/paint.ts";
import { createPaintSeat } from "./kinds/paintSeat.ts";

export { createRouteMaterial };

const TPX = 250; // canvas pixels per meter of a face (4 mm a pixel)
const STEEL = [0.16, 0.17, 0.18] as const; // rods, posts, brackets and the plates' edges
type RGB = readonly number[];

const hex = (c: string): RGB => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) throw new Error(`src/gfxItems.ts: "${c}" is not a #rrggbb color`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
};
const css = (rgb: RGB | number) => {
  const c = typeof rgb === "number" ? [rgb, rgb, rgb] : rgb;
  return `rgb(${c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)).join(",")})`;
};
export const rawColor = (rgb: RGB | number) => {
  const c = new THREE.Color();
  const v = typeof rgb === "number" ? [rgb, rgb, rgb] : rgb;
  c.r = v[0];
  c.g = v[1];
  c.b = v[2];
  return c;
};
export const createBasicMaterial = (rgb: RGB | number) =>
  new THREE.MeshBasicNodeMaterial({ color: rawColor(rgb), toneMapped: false, fog: false });
const canvasTex = (w: number, h: number, renderer: THREE.WebGPURenderer) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(2, Math.round(w));
  canvas.height = Math.max(2, Math.round(h));
  const ctx = canvas.getContext("2d")!;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // raw values, as the splats'
  tex.premultiplyAlpha = false;
  tex.anisotropy = renderer.getMaxAnisotropy();
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  return { canvas, ctx, tex };
};
export const createTexMaterial = (tex: THREE.Texture, tint: RGB | number = 1) => {
  const mat = new THREE.MeshBasicNodeMaterial({ map: tex, toneMapped: false, fog: false });
  mat.color = rawColor(tint);
  return mat;
};
export const createCutoutMaterial = (tex: THREE.Texture, tint: RGB | number = 1) => {
  const m = new THREE.MeshBasicNodeMaterial({
    map: tex,
    alphaTest: 0.5,
    toneMapped: false,
    fog: false,
    side: THREE.DoubleSide,
  });
  m.color = rawColor(tint);
  return m;
};
/** A group at `pos` whose +Z looks at a point of the room: +X is then the walker's right, +Y up. */
const faceGroup = (pos: V3, toward: UV) => {
  const g = new THREE.Group();
  g.position.set(...pos);
  const [tx, tz] = roomToWorld(toward.u, toward.v);
  g.lookAt(tx, pos[1], tz);
  return g;
};

/** What the builders share: the engine, the project's look, and its colors already in the light of the place. */
export type Ctx = {
  e: Engine;
  cfg: GfxConfig;
  head: string; // canvas font shorthand up to the size, e.g. `800 ` ... `px "Family"`
  body: string;
  c: { plate: RGB; accent: RGB; ink: RGB; inkDim: RGB; steel: RGB; dark: RGB };
  seed: number;
  basic: typeof createBasicMaterial; texMat: typeof createTexMaterial; cutout: typeof createCutoutMaterial;
  fitted?: FitMaterialFactory;
  deadBulbSeed?: number;
};
const font = (spec: string, px: number) => spec.replace("$", String(Math.round(px)));

/** A plate with thickness: the drawn face toward +Z, steel edges, a dark back. Its origin is the middle of its LEFT edge. */
const plateBox = (x: Ctx, w: number, h: number, depth: number, tex: THREE.Texture) => {
  const edge = x.basic(x.c.steel);
  const dark = x.basic(x.c.dark);
  const g = new THREE.BoxGeometry(w, h, depth);
  g.translate(w / 2, 0, -depth / 2);
  return new THREE.Mesh(g, [edge, edge, edge, dark, x.texMat(tex), dark]);
};
/** A dithered contact shadow lying on the ground under an object (sx by sz meters). */
const groundShadow = (x: Ctx, sx: number, sz: number) => {
  const { ctx, tex } = canvasTex(sx * 90, sz * 90, x.e.renderer);
  ctx.drawImage(stipple(ctx.canvas.width, ctx.canvas.height, x.seed + 5, 0.85), 0, 0);
  tex.needsUpdate = true;
  tex.magFilter = THREE.NearestFilter;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sx, sz), x.cutout(tex, 0.02));
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
};
type Finish = (ctx: CanvasRenderingContext2D, blur: number) => void;
const flat: Finish = () => undefined;
/** A plate's face, drawn once (painted and worn, or a flat fill), and the grain to wear its lettering with. */
const faceOfPlate = (x: Ctx, W: number, H: number) => {
  if (!x.cfg.textured) {
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    g.fillStyle = css(x.c.plate);
    g.fillRect(0, 0, W, H);
    return { base: c, finish: flat };
  }
  const base = plate(W, H, x.c.plate, x.seed + 21);
  const textWear = grain(W, H, x.seed + 22, { fine: 0.16, blotch: 0.14, streaks: 5 });
  const finish: Finish = (ctx, blur) => {
    wear(ctx, textWear);
    soften(ctx, blur);
  };
  return { base, finish };
};
/** The accent bar down a plate's left edge; returns where text starts. */
const accentBar = (x: Ctx, ctx: CanvasRenderingContext2D, Hc: number) => {
  const pad = Math.round(Hc * 0.11);
  const bar = Math.round(Hc * 0.045);
  ctx.fillStyle = css(x.c.accent);
  ctx.fillRect(pad, pad, bar, Hc - 2 * pad);
  return pad + bar + Math.round(Hc * 0.09);
};
/** Text no wider than maxW: the size that fits, at most `size`. */
const fit = (ctx: CanvasRenderingContext2D, spec: string, text: string, size: number, maxW: number) => {
  ctx.font = font(spec, size);
  const w = ctx.measureText(text).width;
  return w > maxW ? Math.floor((size * maxW) / w) : Math.round(size);
};

export type Built = {
  objects: THREE.Object3D[]; step: (s: number) => void; metrics: string; lights?: PieceLight[];
  dispose?: () => void; // Detach the piece and release resources owned by this build.
};

// -------------------------------------------------------------------------------------------------------- sign
const makeSign = (x: Ctx, it: SignItem): Built => {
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
      face.tex.needsUpdate = true;
    },
  };
};

// ------------------------------------------------------------------------------------------------------- label
const makeLabel = (x: Ctx, it: LabelItem): Built => {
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

// --------------------------------------------------------------------------------------------------- dimension
const makeDimension = (x: Ctx, it: DimensionItem): Built => {
  const H = it.top - it.ground;
  if (!(H > 0.2)) throw new Error(`src/gfxItems.ts: dimension "${it.name}" has top ${it.top} not above ground ${it.ground}`);
  const root = faceGroup(world(it.at.u, it.at.v, it.ground), it.faceToward);
  // the pole: a ranging rod in half-meter bands of the accent and off-white, grimy toward the ground
  const pw = 0.075;
  const bandPx = 120; // per meter
  const bc = canvasTex(48, H * bandPx, x.e.renderer);
  {
    const g = bc.ctx;
    const Hp = g.canvas.height;
    for (let k = 0; k * 0.5 < H; k++) {
      g.fillStyle = css(k % 2 === 0 ? x.c.accent : matched(0.86, x.cfg.light));
      g.fillRect(0, Hp - (k + 1) * 0.5 * bandPx, 48, 0.5 * bandPx + 1); // the canvas's bottom is the ground
    }
    if (x.cfg.textured) {
      const gr = g.createLinearGradient(0, Hp, 0, Hp - 1.2 * bandPx);
      gr.addColorStop(0, "rgba(0,0,0,0.45)");
      gr.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = gr;
      g.fillRect(0, Hp - 1.2 * bandPx, 48, 1.2 * bandPx);
      g.globalCompositeOperation = "multiply";
      g.drawImage(grain(48, Hp, x.seed + 11, { fine: 0.14, blotch: 0.22, streaks: 0 }), 0, 0);
      g.globalCompositeOperation = "source-over";
    }
    bc.tex.needsUpdate = true;
  }
  const side = x.texMat(bc.tex, 0.62);
  const steel = x.basic(x.c.steel);
  const pole = new THREE.Mesh(new THREE.BoxGeometry(pw, 1, pw), [side, side, steel, steel, x.texMat(bc.tex), side]);
  const basePlate = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.03, 0.44), steel);
  basePlate.position.set(0, 0.015, 0);
  const shadow = x.e.fit ? null : groundShadow(x, 1.5, 1.5);
  shadow?.position.set(0, 0.02, 0);
  const topPlate = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.035, 0.3), steel);
  topPlate.position.set(0, H - 0.018, 0);
  const tick = Math.min(0.9, Math.max(0.3, H * 0.14));
  const tickMat = x.basic(x.c.accent);
  const foot = new THREE.Mesh(new THREE.BoxGeometry(tick, 0.05, 0.05), tickMat);
  foot.position.set(0, 0.06, 0.03);
  const head = new THREE.Mesh(new THREE.BoxGeometry(tick, 0.05, 0.05), tickMat);
  head.position.set(0, H - 0.06, 0.03);
  // the value: a plate on two brackets off the pole, to the walker's right
  const P = dimensionPlate(it);
  const W = Math.round(P.w * TPX);
  const Hc = Math.round(P.h * TPX);
  const face = canvasTex(W, Hc, x.e.renderer);
  const { base, finish } = faceOfPlate(x, W, Hc);
  const holder = new THREE.Group(); // grows from the pole's side
  holder.position.set(pw / 2 + 0.18, P.y, 0.05);
  holder.add(plateBox(x, P.w, P.h, 0.055, face.tex));
  const brackets = [0.3, -0.3].map((k) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.03), steel);
    b.position.set(0.25, P.y + k * P.h, 0.0);
    return b;
  });
  root.add(pole, basePlate);
  if (shadow) root.add(shadow);
  root.add(topPlate, foot, head, holder, ...brackets);
  x.e.scene.add(root);
  const c = face.ctx;
  const big = Math.round(Hc * 0.5);
  c.font = font(x.head, big);
  const capShare = c.measureText("0").actualBoundingBoxAscent / Hc;
  return {
    objects: [root],
    metrics: `dimension "${it.name}" ${H.toFixed(3)} m, plate ${P.w.toFixed(2)}x${P.h.toFixed(2)} m, figures ${(capShare * P.h).toFixed(3)} m (${capShare.toFixed(3)} of the plate)`,
    step: (s) => {
      const st = dimensionState(s, H);
      const L = Math.max(1e-4, st.line * H);
      pole.visible = st.line > 0;
      pole.scale.set(1, L, 1);
      pole.position.set(0, L / 2, 0);
      bc.tex.repeat.set(1, L / H); // the bands stay where they are as the pole rises
      basePlate.visible = st.foot > 0;
      if (shadow) shadow.visible = basePlate.visible;
      basePlate.scale.setScalar(Math.max(1e-3, Math.min(1, st.foot)));
      foot.visible = st.foot > 0;
      foot.scale.set(Math.max(1e-3, st.foot), 1, 1);
      head.visible = topPlate.visible = st.head > 0;
      head.scale.set(Math.max(1e-3, st.head), 1, 1);
      holder.visible = st.plate > 0;
      holder.scale.set(Math.max(1e-3, st.plate), 1, 1);
      brackets.forEach((b) => {
        b.visible = st.plate > 0;
        b.scale.set(Math.max(1e-3, st.plate), 1, 1);
        b.position.x = 0.25 * st.plate;
      });
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      const tx = accentBar(x, c, Hc);
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      c.fillStyle = css(x.c.inkDim);
      c.font = font(x.body, fit(c, x.body, it.caption, Hc * 0.2, W - tx - Math.round(Hc * 0.1)));
      c.fillText(it.caption, tx, Math.round(Hc * 0.31));
      // the number counts with the pole; every figure takes a zero's width, so it does not jitter
      c.font = font(x.head, big);
      c.fillStyle = css(x.c.ink);
      const digitW = c.measureText("0").width;
      let cx = tx;
      for (const ch of `${st.value.toFixed(1)} m`) {
        const isD = /[0-9]/.test(ch);
        const w = isD ? digitW : c.measureText(ch).width;
        c.fillText(ch, cx + (isD ? (digitW - c.measureText(ch).width) / 2 : 0), Math.round(Hc * 0.82));
        cx += w;
      }
      if (it.feet && st.feet > 0) {
        c.save();
        c.beginPath();
        c.rect(cx, 0, (W - cx) * (1 - Math.pow(1 - st.feet, 2.2)), Hc);
        c.clip();
        c.font = font(x.body, big * 0.52);
        c.fillStyle = css(x.c.inkDim);
        c.fillText(`${Math.round(H / 0.3048)} ft`, cx + Math.round(Hc * 0.08), Math.round(Hc * 0.82));
        c.restore();
      }
      finish(c, 1.1);
      face.tex.needsUpdate = true;
    },
  };
};

// ------------------------------------------------------------------------------------------------------- title
const makeTitle = (x: Ctx, it: TitleItem): Built => {
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = font(x.head, 1000);
  const capShare = probe.measureText("H").actualBoundingBoxAscent / 1000;
  const size = Math.round((it.cap * TPX) / capShare);
  probe.font = font(x.head, size);
  const track = size * 0.02;
  const lines = it.lines.map((l) => [...l]);
  const widths = lines.map((l) => l.reduce((a, ch) => a + probe.measureText(ch).width + track, -track));
  const pad = Math.round(0.12 * TPX);
  const W = Math.ceil(Math.max(...widths)) + 2 * pad;
  const capPx = it.cap * TPX;
  const gapPx = (it.gap ?? it.cap * 0.38) * TPX;
  const H = Math.ceil(lines.length * capPx + (lines.length - 1) * gapPx) + pad; // the last line's feet are the canvas's bottom edge
  const wM = W / TPX;
  const hM = H / TPX;
  const { ctx, tex } = canvasTex(W, H, x.e.renderer);
  const g = x.cfg.textured ? grain(W, H, x.seed + 31, { fine: 0.12, blotch: 0.13, streaks: 14 }) : null;
  const root = faceGroup(world(it.at.u, it.at.v, it.base), it.faceToward);
  const geo = new THREE.PlaneGeometry(wM, hM);
  geo.translate(0, hM / 2, 0);
  const face = new THREE.Mesh(geo, x.cutout(tex));
  // the letters' body: the same cut-out four times behind the face, dark, so the lettering has thickness from the side
  const body = [0.25, 0.5, 0.75, 1].map((k) => {
    const b = new THREE.Mesh(geo, x.cutout(tex, 0.2));
    b.position.set(0, 0, -0.11 * k);
    return b;
  });
  const shadow = x.e.fit ? null : groundShadow(x, wM + 0.8, 1.3);
  shadow?.position.set(0, 0.03, 0.25);
  root.add(...body, face);
  if (shadow) root.add(shadow);
  x.e.scene.add(root);
  // the lines' baselines, top to bottom; the last one stands on the ground
  const lineAt = lines.map((_, k) => H - (lines.length - 1 - k) * (capPx + gapPx));
  const lift = (rgb: RGB, k: number) => rgb.map((v) => Math.min(1, v * k));
  return {
    objects: [root],
    metrics: `title "${it.name}" ${wM.toFixed(2)}x${hM.toFixed(2)} m, lines ${widths.map((w) => (w / TPX).toFixed(2)).join(" and ")} m wide, capitals ${it.cap} m`,
    step: (s) => {
      const st = titleState(s, it);
      if (shadow) shadow.visible = st[st.length - 1][0] > 0.5;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.font = font(x.head, size);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      lines.forEach((l, k) => {
        // the last of several lines takes the accent; the others the ink
        const base = lines.length > 1 && k === lines.length - 1 ? x.c.accent : x.c.ink;
        let lx = pad;
        l.forEach((ch, i) => {
          const r = st[k][i];
          if (r > 0) {
            // every letter comes up out of the ground: it starts wholly below the canvas's bottom edge
            const y = lineAt[k] + (1 - r) * (H - (lineAt[k] - capPx) + 8);
            if (g) {
              // paint that is lighter toward the top of each letter and grimy toward its foot
              const gr = ctx.createLinearGradient(0, y - capPx, 0, y);
              gr.addColorStop(0, css(lift(base, 1.08)));
              gr.addColorStop(0.7, css(base));
              gr.addColorStop(1, css(lift(base, 0.8)));
              ctx.fillStyle = gr;
            } else ctx.fillStyle = css(base);
            ctx.fillText(ch, lx, y);
          }
          lx += ctx.measureText(ch).width + track;
        });
      });
      if (g) {
        soften(ctx, 0.8); // before the wear: wear() makes the letters' alpha whole again ([gfx-cutout])
        wear(ctx, g);
      }
      tex.needsUpdate = true;
    },
  };
};

/**
 * Debug calibration check (debug.whitePlate): a matte 0.85 white plate, 0.4 m square, through the fitted material
 * path pieces take (the place's light and the film's trim, no theme treatments), to compare with the scan's whites.
 */
function makeWhitePlate(e: Engine, plate: NonNullable<Engine["debugWhitePlate"]>, light: THREE.CubeTexture | FitLight,
  trim: number[]) {
  const albedo = [WHITE_ALBEDO, WHITE_ALBEDO, WHITE_ALBEDO];
  const { material, setLight } = fittedMaterial({ color: albedo, roughness: 1, metalness: 0, trim }, light);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4), material);
  mesh.name = "debug white plate";
  mesh.position.fromArray(world(plate.at.u, plate.at.v, plate.at.y));
  if (plate.normal) {
    const [x, z] = roomToWorld(plate.normal.u, plate.normal.v), [x0, z0] = roomToWorld(0, 0);
    mesh.lookAt(mesh.position.clone().add(new THREE.Vector3(x - x0, 0, z - z0)));
  } else mesh.rotation.x = -Math.PI / 2;
  e.scene.add(mesh);
  return { mesh, setLight, dispose: () => {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    material.dispose();
  } };
}

// ------------------------------------------------------------------------------------------------- all of them
export type Gfx = { update: (t: number) => void; setVisible: (v: boolean) => void; objects: THREE.Object3D[] };

const build = (x: Ctx, it: GfxItem, walk?: typeof import("./motion.ts")): Built =>
  it.kind === "arrow" ? makeArrow(x, it, walk!) :
  it.kind === "paint" ? makePaint(x, it) :
  it.kind === "ticker" ? makeTicker(x.e, it, matched(1, x.cfg.light), x.fitted, x.deadBulbSeed) : it.kind === "sign" ? makeSign(x, it) : it.kind === "label" ? makeLabel(x, it) : it.kind === "dimension" ? makeDimension(x, it) : it.kind === "title" ? makeTitle(x, it) : makeRoute(x, it);

function settledCenter(it: GfxItem): V3 {
  if (it.kind === "paint") return world(it.at.u, it.at.v, paintGroundAt(it.ground, it.at.u, it.at.v).y);
  if (it.kind === "ticker") return tickerFrame(it).center;
  if (it.kind === "route") {
    const r = routeDefaults(it);
    const s = (r.s0 + r.len) / 2;
    return world(...routeUV(it, s), routeGround(it, s) + r.lift);
  }
  let y: number;
  if (it.kind === "label" || it.kind === "arrow") y = it.at.y;
  else if (it.kind === "sign") y = it.at.y - it.h / 2;
  else if (it.kind === "dimension") y = (it.top + it.ground) / 2;
  else y = it.base + (it.cap * it.lines.length + (it.gap ?? it.cap * 0.38) * (it.lines.length - 1)) / 2;
  return world(it.at.u, it.at.v, y);
}

/**
 * The graphics' fonts, loaded here so that every engine draws the same glyphs: the latin file of each Google Fonts
 * family named in cfg.fonts, registered under a name of its own. It needs the network once per render, as the
 * branding layer's fonts do. A fallback font would be baked into the textures without a word (document.fonts.check
 * is true for a family nobody has loaded), so anything short of a loaded face stops the render ([gfx-font]).
 */
const loadFont = async (alias: string, family: string, weight: number) => {
  const have = () => {
    let ok = false;
    document.fonts.forEach((f) => {
      if (f.family.replace(/["']/g, "") === alias && f.status === "loaded") ok = true;
    });
    return ok;
  };
  if (have()) return;
  const css = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${weight}&display=block`;
  let text: string;
  try {
    const r = await fetch(css);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    text = await r.text();
  } catch (err) {
    throw new Error(`src/gfxItems.ts: could not fetch the font "${family}" ${weight} from Google Fonts (${String(err)}): check the family's name and the network`);
  }
  const m = /\/\* latin \*\/\s*@font-face\s*\{[^}]*?src:\s*url\(([^)]+)\)/.exec(text) ?? /@font-face\s*\{[^}]*?src:\s*url\(([^)]+)\)/.exec(text);
  if (!m) throw new Error(`src/gfxItems.ts: Google Fonts returned no font file for "${family}" ${weight}`);
  const face = new FontFace(alias, `url(${m[1]})`, { weight: String(weight) });
  await face.load();
  // (TypeScript's DOM library has no FontFaceSet.add; every browser these engines run in does)
  (document.fonts as unknown as { add: (f: FontFace) => void }).add(face);
  if (!have()) throw new Error(`src/gfxItems.ts: the font "${family}" ${weight} did not load`);
};

/**
 * Builds the project's items into the engine's scene (once per page; src/gfxItems.ts is the list).
 * Expects an already-resolved config (call resolveGfx first when any item has a wake).
 */
export const buildGfx = async (e: Engine, cfg: GfxConfig): Promise<Gfx> => {
  for (const it of cfg.items) {
    designOf(it);
    if (itemNeedsFit(cfg, it)) {
      const graphic = `graphic "${it.name}" (${it.kind})`;
      if (e.gpu.backend === "webgl2") throw new Error(`${graphic} needs WebGPU; this browser fell back to WebGL2`);
      if (!e.fit) throw new Error(`${graphic} needs scan fitting`);
    }
    if (it.wake) throw new Error(`graphic "${it.name}": unresolved wake (call resolveGfx before buildGfx)`);
  }
  const walk = cfg.items.some(it => it.kind === "arrow") ? await import("./motion.ts") : undefined;
  const F = cfg.fonts;
  if (cfg.items.some(it => it.kind !== "arrow")) {
    await loadFont("Gfx Head", F.head, F.headWeight);
    await loadFont("Gfx Body", F.body, F.bodyWeight);
  }
  const head = `${F.headWeight} $px "Gfx Head"`;
  const body = `${F.bodyWeight} $px "Gfx Body"`;
  const colors = (look: GfxConfig) => {
    const m = (c: RGB) => matched(c, look.light), C = look.colors;
    return { plate: m(hex(C.plate)), accent: m(hex(C.accent)), ink: m(hex(C.ink)), inkDim: m(hex(C.inkDim)),
      steel: m(STEEL), dark: m([0.05, 0.052, 0.056]) };
  };
  const raw = { ...cfg, light: { exposure: 1, wb: [1, 1, 1] as const } };
  const ctx = { e, cfg, head, body, c: colors(cfg), basic: createBasicMaterial, texMat: createTexMaterial, cutout: createCutoutMaterial };
  const lights: ((l: SceneLight) => void)[] = [];
  let on = true;
  const pieceLights: PieceLight[] = [];
  let budgeted: PieceLight[] = [];
  const trim = cfg.light.wb.map(v => v * cfg.light.exposure);
  // A sheet measured with its whites calibrates the fitted light; without them every probe bakes as on slim-guide.
  const white = cfg.place?.measured?.white ?? undefined;
  const bake = (at: V3) => white ? bakeLight(e, at, 0, white) : bakeProbe(e, at, 0);
  const probes: (THREE.CubeTexture | FitLight | undefined)[] = [];
  const plate = e.debugWhitePlate;
  if (plate && !e.fit) throw new Error("debug.whitePlate needs the fitting layer: a film with a fitted piece");
  let whitePlate: ReturnType<typeof makeWhitePlate> | undefined;
  let seat: Engine["paintSeat"];
  const built: { it: GfxItem; b: Built }[] = [];
  function buildItem(it: GfxItem, i: number): Built {
    const seed = itemSeed(cfg.project ?? "", it, i);
    const probe = probes[i];
    if (!probe) return build({ ...ctx, seed }, it, walk);
    // Let a fitted label act as a controlled light source in diagnostic stills.
    const debug = it.kind === "label" && e.debugPieceLight?.name === it.name ? e.debugPieceLight : undefined;
    if (debug) pieceLights.push({
      at: settledCenter(it), name: it.name, color: debug.color, radius: debug.radius,
      power: t => on && t >= it.t0 && t < (it.until ?? Infinity) ? debug.power * labelState(t - it.t0).plate : 0,
    });
    const { treatments } = treatmentsFor(cfg.theme, it.treat);
    const fitted: FitMaterialFactory = options => {
      const { material, setLight } = fittedMaterial({ ...options, trim }, probe);
      applyTreatments(material, treatments, seed);
      lights.push(setLight);
      return material;
    };
    const paint = (color: RGB | number, map?: THREE.Texture) =>
      fitted({ color: typeof color === "number" ? [color, color, color] : color, map, roughness: 0.9, metalness: 0,
        emissive: debug && map ? debug.color.map(v => v * debug.power) : undefined });
    return build({ ...ctx, cfg: raw, c: colors(raw), seed, fitted, basic: c => paint(c),
      deadBulbSeed: treatments.includes("deadBulbs") ? seed : undefined,
      texMat: (map, c = 1) => paint(c, map), cutout: (map, c = 1) => {
        const mat = paint(c, map);
        mat.alphaTest = 0.5;
        mat.side = THREE.DoubleSide;
        return mat;
      } }, it, walk);
  }
  let existing: Set<THREE.Object3D> | undefined;
  try {
    for (const it of cfg.items) probes.push(e.fit && itemNeedsFit(cfg, it) ? await bake(settledCenter(it)) : undefined);
    const plateLight = plate && await bake(world(plate.at.u, plate.at.v, plate.at.y));
    if (plateLight) probes.push(plateLight);
    // Builders add roots synchronously. A failed build can be retried on the same engine.
    existing = new Set(e.scene.children);
    for (const [i, it] of cfg.items.entries()) built.push({ it, b: buildItem(it, i) });
    if (plate && plateLight) {
      whitePlate = makeWhitePlate(e, plate, plateLight, trim);
      lights.push(whitePlate.setLight);
    }
    for (const { b } of built) if (b.lights) pieceLights.push(...b.lights.map(l => ({ ...l, power: (t: number) => (on ? l.power(t) : 0) })));
    if (e.fit) {
      const ground = cfg.items.filter((it): it is PaintItem | RouteItem =>
        it.kind === "paint" || (it.kind === "route" && itemNeedsFit(cfg, it)));
      seat = createPaintSeat(ground, e.film?.places);
      // More lights than a film can draw merge, closest first, and the render log names them.
      const budget = budgetLights(pieceLights);
      budgeted = budget.lights;
      const line = lightsLine(budget);
      if (line) console.log(`gfx-${line}`);
      setPieceLights(e, budgeted, 0);
      e.fitKeyLight = cfg.place?.measured?.keyLight;
    }
  } catch (error) {
    seat?.dispose();
    whitePlate?.dispose();
    for (const { b } of built) b.dispose?.();
    if (existing) for (const child of [...e.scene.children]) if (!existing.has(child)) child.removeFromParent();
    const textures = probes.map(light => light && "sh" in light ? light.probe : light);
    for (const target of e.probeTargets ?? []) if (textures.includes(target.texture)) {
      e.probeTargets!.delete(target);
      target.dispose();
    }
    throw error;
  }
  // one line per item in the render log: the text's measured size (scripts/export-gfx.mts estimates it)
  for (const { b } of built) console.log(`gfx-metrics ${b.metrics}`);
  const gain = probes.find((light): light is FitLight => !!light && "sh" in light)?.gain;
  if (white && gain !== undefined) {
    console.log(`gfx-light calibrated: white level ${white.level}, gain [${gain.map(g => g.toFixed(3)).join(", ")}]`);
  }
  const objects = built.flatMap(({ b }) => b.objects);
  if (whitePlate) objects.push(whitePlate.mesh);
  if (e.fit) setFitLayers(e, objects);
  e.disposeGfxPieces?.();
  const disposers = built.flatMap(({ b }) => b.dispose ? [b.dispose] : []);
  if (whitePlate) disposers.push(whitePlate.dispose);
  e.disposeGfxPieces = disposers.length ? () => { for (const dispose of disposers) dispose(); } : undefined;
  e.paintSeat?.dispose();
  e.paintSeat = seat;
  const updateLights = (light: SceneLight) => {
    e.fitDaylight = light.cues.reduce((day, cue) => cue.kind === "night" ? day * (1 - cue.weight) : day, 1);
    for (const setLight of lights) setLight(light);
  };
  // Effects use mid-readout time, while the item animation starts at the frame timestamp.
  if (lights.length) e.effects?.bindLight(updateLights);
  return {
    objects,
    setVisible: (v) => {
      on = v;
      if (seat) seat.enabled = v;
    },
    update: (t) => {
      if (lights.length && !e.effects) updateLights({ time: t, cues: [] });
      for (const { it, b } of built) {
        const show = on && t >= it.t0 && (it.until === undefined || t < it.until);
        for (const o of b.objects) o.visible = show;
        if (show) b.step(t - it.t0);
      }
      if (whitePlate) whitePlate.mesh.visible = on;
      if (budgeted.length) setPieceLights(e, budgeted, t);
    },
  };
};

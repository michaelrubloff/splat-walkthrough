import { GfxProfile } from "./gfxProfile.ts";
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
  bladeCenter,
  bladeFrame,
  dimensionPlate,
  dimensionState,
  boardFrame,
  faceOf,
  screenAxes,
  labelState,
  marqueeFrame,
  neonFrame,
  paintGroundAt,
  routeDefaults,
  routeGround,
  routeUV,
  titleState,
  tickerFrame,
  world,
  type DimensionItem,
  type GatherItem,
  type GfxConfig,
  type GfxItem,
  type PaintItem,
  type RouteItem,
  type TitleItem,
  type UV,
  type V3,
} from "./gfxPlan.ts";
import { isFormation } from "./formation.ts";
import { figureRaster } from "./formationRaster.ts";
import { designOf, itemNeedsFit, itemSeed } from "./gfxDesign.ts";
import {
  WHITE_ALBEDO, WhiteGainError, backlight, bakeLight, bakeProbe, fittedMaterial, nearestWhite, placeGain, type FitLight, type FitMaterialFactory,
} from "./fitLight.ts";
import { applyTreatments, gateWear } from "./gfxTreat.ts";
import type { SceneLight } from "./fxMath.ts";
import { treatmentsFor } from "./themes.ts";
import { setFitLayers } from "./fitLayer.ts";
import { budgetLights, lightsLine, setPieceLights, type PieceLight } from "./fitShade.ts";
import { lightLine } from "./lightBudget.ts";
import { grain, matched, soften, wear } from "./gfxLook.ts";
import { makeTicker } from "./kinds/ticker.ts";
import { createRouteMaterial, makeRoute } from "./kinds/route.ts";
import { makeArrow } from "./kinds/arrow.ts";
import { makeSign } from "./kinds/sign.ts";
import { accentBar, canvasTex, css, faceGroup, faceOfPlate, fit, font, groundShadow, plateBox, TPX } from "./gfxFace.ts";
import { makeLabel } from "./kinds/label.ts";
import { makeBoard } from "./kinds/board.ts";
import { makeBlade } from "./kinds/blade.ts";
import { makeMarquee } from "./kinds/marquee.ts";
import { makeNeon } from "./kinds/neon.ts";
import { makePylon } from "./kinds/pylon.ts";
import { makePaint } from "./kinds/paint.ts";
import { createPaintSeat } from "./kinds/paintSeat.ts";
import { loadScreenFrames, type ScreenFrames } from "./kinds/screenFrames.ts";
import { makeScreen } from "./kinds/screen.ts";
import { screenCheck, screenOn } from "./kinds/screenPlan.ts";

export { createRouteMaterial };

const STEEL = [0.16, 0.17, 0.18] as const; // rods, posts, brackets and the plates' edges
type RGB = readonly number[];

const hex = (c: string): RGB => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) throw new Error(`src/gfxItems.ts: "${c}" is not a #rrggbb color`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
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
  /** Lamp emission in stored color units for a given multiple of the local white (fitLight.ts). */
  backlight?: (glow?: number) => number;
  deadBulbSeed?: number;
  frames?: ScreenFrames; // a screen's clip (src/kinds/screenFrames.ts), loaded by buildGfx before it builds
};
export type Built = {
  objects: THREE.Object3D[]; step: (s: number) => void; metrics: string; lights?: PieceLight[];
  dispose?: () => void; // Detach the piece and release resources owned by this build.
  prepare?: (t: number) => Promise<void>; // load what the frame at film time t shows (a screen's clip frame)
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

/**
 * Debug playback check (debug.screenTest): a plain quad showing a screen's frames (src/kinds/screenFrames.ts), in the
 * scan or in front of the lens. Its frame loads in Gfx.prepare, which each engine awaits before it draws.
 */
async function makeScreenTest(e: Engine, o: NonNullable<Engine["debugScreenTest"]>) {
  if (!/^[\w-]+$/.test(o.name)) throw new Error(`debug.screenTest: name "${o.name}" is a folder in public/screens/ (letters, digits, - and _)`);
  const fileUrl = e.fileUrl;
  if (!fileUrl) throw new Error("debug.screenTest needs the engine's file URLs (EngineOptions.fileUrl)");
  const frames: ScreenFrames = await loadScreenFrames(file => fileUrl(`screens/${o.name}/${file}`), o.tOn);
  const w = o.w ?? (o.at ? 1.6 : 0.3);
  const material = new THREE.MeshBasicNodeMaterial({ map: frames.texture, toneMapped: false, fog: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, (w * frames.manifest.h) / frames.manifest.w), material);
  mesh.name = `debug screen "${o.name}"`;
  if (o.at) {
    mesh.position.fromArray(world(o.at.u, o.at.v, o.at.y));
    if (o.normal) {
      const [x, z] = roomToWorld(o.normal.u, o.normal.v), [x0, z0] = roomToWorld(0, 0);
      mesh.lookAt(mesh.position.clone().add(new THREE.Vector3(x - x0, 0, z - z0)));
    }
    e.scene.add(mesh);
  } else {
    // The lens carries the quad; the lens joins the scene so the quad is drawn with it, and leaves it with its last.
    mesh.position.set(0, 0, -(o.dist ?? 0.35));
    e.refCam.add(mesh);
    if (!e.refCam.parent) {
      e.scene.add(e.refCam);
      e.refCam.userData.carriesScreen = true;
    }
  }
  return { frames, mesh, tOn: o.tOn, dispose: () => {
    mesh.removeFromParent();
    if (e.refCam.userData.carriesScreen && !e.refCam.children.length) {
      e.refCam.removeFromParent();
      delete e.refCam.userData.carriesScreen;
    }
    mesh.geometry.dispose();
    material.dispose();
    frames.dispose();
  } };
}

// ------------------------------------------------------------------------------------------------- all of them
export type Gfx = {
  /** Loads what the frame at film time t needs before it is drawn (a screen's frame); await it before update(t). */
  prepare: (t: number) => Promise<void>;
  update: (t: number) => void; setVisible: (v: boolean) => void; objects: THREE.Object3D[];
};

const build = (x: Ctx, it: GfxItem, walk?: typeof import("./motion.ts")): Built =>
  it.kind === "arrow" ? makeArrow(x, it, walk!) :
  it.kind === "paint" ? makePaint(x, it) :
  it.kind === "neon" ? makeNeon(x, it) :
  it.kind === "board" ? makeBoard(x, it) :
  it.kind === "blade" ? makeBlade(x, it) :
  it.kind === "pylon" ? makePylon(x, it) :
  it.kind === "marquee" ? makeMarquee(x, it) :
  it.kind === "screen" ? makeScreen(x, it) :
  it.kind === "ticker" ? makeTicker(x, it) : it.kind === "sign" ? makeSign(x, it) : it.kind === "label" ? makeLabel(x, it) : it.kind === "dimension" ? makeDimension(x, it) : it.kind === "title" ? makeTitle(x, it) : makeRoute(x, it);

function settledCenter(it: GfxItem): V3 {
  if (it.kind === "paint") return world(it.at.u, it.at.v, paintGroundAt(it.ground, it.at.u, it.at.v).y);
  if (it.kind === "ticker") return tickerFrame(it).center;
  if (it.kind === "neon" || it.kind === "board" || it.kind === "pylon" || it.kind === "marquee" || it.kind === "screen") return faceOf(it).center;
  if (it.kind === "blade") return bladeCenter(it);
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
 * The way a piece faces, for choosing its local white (nearestWhite): a face turned toward `faceToward`
 * (horizontally), up for a piece lying on the ground, none for an arrow (it turns). A new kind adds its facing here.
 */
export function mainFacing(it: GfxItem, center: V3): V3 | undefined {
  if (it.kind === "paint" || it.kind === "route") return [0, 1, 0];
  if (it.kind === "arrow") return undefined;
  if (it.kind === "neon") return neonFrame(it).n; // its normal, out of the wall
  if (it.kind === "board") return boardFrame(it).n; // out of the wall, or toward where it is read
  if (it.kind === "blade") return bladeFrame(it).right; // its face is square to the wall: it faces along it
  if (it.kind === "marquee") return marqueeFrame(it).n; // its normal, out of the wall
  if (it.kind === "screen") return screenAxes(it).n; // out of the wall, or toward where it is watched
  const [x, , z] = world(it.faceToward.u, it.faceToward.v, 0);
  const d: V3 = [x - center[0], 0, z - center[2]];
  return Math.hypot(...d) > 1e-6 ? d : undefined;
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
  const profile = e.debugProfileGfx ? new GfxProfile() : undefined;
  // A piece made of splats is drawn by the film's effects. Here it only gets its points, once the fonts are in.
  const authored: (GfxItem | GatherItem)[] = cfg.items, formed = authored.filter(isFormation);
  if (formed.length) {
    if (e.gpu.backend === "webgl2") throw new Error(`graphic "${formed[0].name}" (${formed[0].kind}) needs WebGPU; this browser fell back to WebGL2`);
    cfg = { ...cfg, items: cfg.items.filter(it => !isFormation(it)) };
  }
  for (const it of cfg.items) {
    designOf(it);
    if (itemNeedsFit(cfg, it)) {
      const graphic = `graphic "${it.name}" (${it.kind})`;
      if (e.gpu.backend === "webgl2") throw new Error(`${graphic} needs WebGPU; this browser fell back to WebGL2`);
      if (!e.fit) throw new Error(`${graphic} needs scan fitting`);
    }
    if (it.wake) throw new Error(`graphic "${it.name}": unresolved wake (call resolveGfx before buildGfx)`);
    if (it.kind === "screen") screenCheck(it);
  }
  const walk = cfg.items.some(it => it.kind === "arrow") ? await import("./motion.ts") : undefined;
  const F = cfg.fonts;
  if (cfg.items.some(it => it.kind !== "arrow" && it.kind !== "screen") || formed.some(it => "lines" in it.figure)) { // neither draws lettering
    await loadFont("Gfx Head", F.head, F.headWeight);
    await loadFont("Gfx Body", F.body, F.bodyWeight);
  }
  const head = `${F.headWeight} $px "Gfx Head"`;
  const body = `${F.bodyWeight} $px "Gfx Body"`;
  if (formed.length) e.formations?.fill(await figureRaster(formed, head, e.fileUrl));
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
  // A sheet measured with its white calibrates the fitted light, at the nearest local white within reach of each
  // piece when it lists them (measured.whites), else at the place's white; without one every probe bakes as on
  // slim-guide.
  const white = cfg.place?.measured?.white ?? undefined;
  const whites = cfg.place?.measured?.whites ?? [];
  let remaining = whites; // a rejected white has the same gain for every piece in this film
  const calibrations: string[] = [];
  const bake = async (at: V3, facing: V3 | undefined, name: string) => {
    if (!white) return bakeProbe(e, at, 0);
    const place = await placeGain(e, 0, white, white.level);
    const rgb = white.rgb;
    const scale = rgb && place.drawn ? place.drawn.map((v, c) => v / rgb[c]) as V3 : undefined;
    let calibration = place;
    let local = white;
    for (let patch = nearestWhite(remaining, at, facing); patch; patch = nearestWhite(remaining, at, facing)) {
      const field = `measured.whites[${whites.indexOf(patch)}]`;
      try {
        calibration = await placeGain(e, 0, patch, white.level, { field, reference: place.raw, scale });
        local = patch;
        break;
      } catch (error) {
        if (!(error instanceof WhiteGainError)) throw error;
        calibrations.push(`gfx-light "${name}": warning: skipping ${error.message}`);
      }
      remaining = remaining.filter(w => w !== patch);
    }
    const light = await bakeLight(e, at, 0, local, white.level, calibration);
    const format = (v: V3) => `[${v.map(c => c.toFixed(3)).join(", ")}]`;
    const source = light.drawn ? `, drawn ${format(light.drawn)}`
      : calibration.scale ? `, sheet color scaled by ${format(calibration.scale)}`
      : local.rgb ? ", sheet color, unscaled" : "";
    const held = light.gain.some((g, c) => g !== calibration.raw[c]) ? ", channels held to 25 %" : "";
    calibrations.push(`gfx-light "${name}": the white at [${local.at.join(", ")}] (level ${local.level}${source}), `
      + `gain ${format(light.gain)}${held}`);
    return light;
  };
  const probes: (THREE.CubeTexture | FitLight | undefined)[] = [];
  const plate = e.debugWhitePlate;
  if (plate && !e.fit) throw new Error("debug.whitePlate needs the fitting layer: a film with a fitted piece");
  let whitePlate: ReturnType<typeof makeWhitePlate> | undefined;
  let screenTest: Awaited<ReturnType<typeof makeScreenTest>> | undefined;
  let seat: Engine["paintSeat"];
  const built: { it: GfxItem; b: Built }[] = [];
  // A screen's clip: its manifest now, each frame in prepare(t) (public/screens/<src>/, tools/screenframes.py).
  const clips = new Map<GfxItem, ScreenFrames>();
  const lampsOff = (it: GfxItem) => e.debugUnlitPiece === true || it.name === e.debugUnlitPiece;
  function buildItem(it: GfxItem, i: number): Built {
    const seed = itemSeed(cfg.project ?? "", it, authored.indexOf(it));
    const probe = probes[i];
    if (!probe) return build({ ...ctx, seed }, it, walk);
    // Let a fitted label act as a controlled light source in diagnostic stills.
    const unlit = lampsOff(it);
    const debug = !unlit && it.kind === "label" && e.debugPieceLight?.name === it.name ? e.debugPieceLight : undefined;
    if (debug) pieceLights.push({
      at: settledCenter(it), name: it.name, color: debug.color, radius: debug.radius,
      power: t => on && t >= it.t0 && t < (it.until ?? Infinity) ? debug.power * labelState(t - it.t0).plate : 0,
    });
    const { treatments } = treatmentsFor(cfg.theme, it.treat);
    const fitted: FitMaterialFactory = options => {
      const { material, setLight } = fittedMaterial({ ...options, trim,
        ...(unlit && { emissionNode: undefined, emissive: undefined }) }, probe);
      if (unlit && options.haloOnly) material.visible = false;
      applyTreatments(material, treatments, seed, options.wearRivets);
      lights.push(setLight);
      return material;
    };
    const paint = (color: RGB | number, map?: THREE.Texture) =>
      fitted({ color: typeof color === "number" ? [color, color, color] : color, map, roughness: 0.9, metalness: 0,
        emissive: debug && map ? debug.color.map(v => v * debug.power) : undefined });
    const made = build({ ...ctx, cfg: raw, c: colors(raw), seed, fitted, basic: c => paint(c), frames: clips.get(it),
      backlight: glow => backlight(probe, glow),
      deadBulbSeed: treatments.includes("deadBulbs") ? seed : undefined,
      texMat: (map, c = 1) => paint(c, map), cutout: (map, c = 1) => {
        const mat = paint(c, map);
        mat.alphaTest = 0.5;
        mat.side = THREE.DoubleSide;
        return mat;
      } }, it, walk);
    gateWear(made.objects); // per mesh: plates keep wear; tubes, bulbs and uv-less meshes get the material without it
    return made;
  }
  let existing: Set<THREE.Object3D> | undefined;
  try {
    for (const it of cfg.items) {
      if (it.kind !== "screen") continue;
      const fileUrl = e.fileUrl;
      if (!fileUrl) throw new Error(`graphic "${it.name}" (screen) needs the engine's file URLs (EngineOptions.fileUrl)`);
      clips.set(it, await loadScreenFrames(file => fileUrl(`screens/${it.src}/${file}`), screenOn(it), undefined, it.loop === true));
    }
    for (const it of cfg.items) {
      const center = settledCenter(it);
      const started = profile?.start();
      probes.push(e.fit && itemNeedsFit(cfg, it) ? await bake(center, mainFacing(it, center), it.name) : undefined);
      if (started !== undefined) profile!.end("probe", it.name, started);
    }
    const plateFacing = (normal: UV) => {
      const [x, z] = roomToWorld(normal.u, normal.v), [x0, z0] = roomToWorld(0, 0);
      return [x - x0, 0, z - z0] as V3;
    };
    const plateLight = plate && await bake(world(plate.at.u, plate.at.v, plate.at.y),
      plate.normal ? plateFacing(plate.normal) : [0, 1, 0], "debug white plate");
    if (plateLight) probes.push(plateLight);
    // Builders add roots synchronously. A failed build can be retried on the same engine.
    existing = new Set(e.scene.children);
    for (const [i, it] of cfg.items.entries()) {
      const started = profile?.start();
      built.push({ it, b: buildItem(it, i) });
      if (started !== undefined) profile!.end("build", it.name, started);
    }
    if (plate && plateLight) {
      whitePlate = makeWhitePlate(e, plate, plateLight, trim);
      lights.push(whitePlate.setLight);
    }
    if (e.debugScreenTest) screenTest = await makeScreenTest(e, e.debugScreenTest);
    for (const { it, b } of built) if (b.lights) {
      const unlit = lampsOff(it);
      pieceLights.push(...b.lights.map(l => ({ ...l, power: (t: number) => on && !unlit ? l.power(t) : 0 })));
    }
    if (e.fit) {
      const ground = cfg.items.filter((it): it is PaintItem | RouteItem =>
        it.kind === "paint" || (it.kind === "route" && itemNeedsFit(cfg, it)));
      seat = createPaintSeat(ground, e.film?.places);
      // More lights than a film can draw merge, closest first, and the render log names them.
      const budget = budgetLights(pieceLights);
      budgeted = budget.lights;
      const line = lightsLine(budget);
      if (line) console.log(`gfx-${line}`);
      for (const light of budgeted) console.log(lightLine(light));
      setPieceLights(e, budgeted, 0);
      e.fitKeyLight = cfg.place?.measured?.keyLight;
    }
  } catch (error) {
    for (const [it, frames] of clips) if (!built.some(b => b.it === it)) frames.dispose(); // a built screen disposes its own
    seat?.dispose();
    whitePlate?.dispose();
    screenTest?.dispose();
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
  // one line per calibrated piece: the white it was calibrated against and its gain
  for (const line of calibrations) console.log(line);
  const objects = built.flatMap(({ b }) => b.objects);
  if (whitePlate) objects.push(whitePlate.mesh);
  if (screenTest) objects.push(screenTest.mesh);
  if (e.fit) setFitLayers(e, objects);
  e.disposeGfxPieces?.();
  const disposers = built.flatMap(({ b }) => b.dispose ? [b.dispose] : []);
  if (whitePlate) disposers.push(whitePlate.dispose);
  if (screenTest) disposers.push(screenTest.dispose);
  e.disposeGfxPieces = disposers.length ? () => { for (const dispose of disposers) dispose(); } : undefined;
  e.paintSeat?.dispose();
  e.paintSeat = seat;
  const updateLights = (light: SceneLight) => {
    e.fitDaylight = light.cues.reduce((day, cue) => cue.kind === "night" ? day * (1 - cue.weight) : day, 1);
    for (const setLight of lights) setLight(light);
  };
  // Effects use mid-readout time, while the item animation starts at the frame timestamp.
  e.bindLights = lights.length ? fx => fx.bindLight(updateLights) : undefined;
  if (e.effects) e.bindLights?.(e.effects);
  const preparers = built.filter(({ b }) => b.prepare);
  const prepared = Promise.resolve();
  return {
    objects,
    prepare: (t) => {
      // A screen loads its frame while it is up (from t0, so its first frame is ready at tOn), never after it is taken away.
      if (!screenTest && !preparers.length) return prepared;
      const waiting: Promise<void>[] = [];
      if (screenTest) waiting.push(screenTest.frames.prepare(t));
      for (const { it, b } of preparers) if (t >= it.t0 && (it.until === undefined || t < it.until)) {
        waiting.push(b.prepare!(t));
      }
      return waiting.length ? Promise.all(waiting).then(() => {}) : prepared;
    },
    setVisible: (v) => {
      on = v;
      if (seat) seat.enabled = v;
      if (e.formations) e.formations.visible = v;
    },
    update: (t) => {
      if (lights.length && !e.effects) updateLights({ time: t, cues: [] });
      for (const { it, b } of built) {
        const show = on && t >= it.t0 && (it.until === undefined || t < it.until);
        for (const o of b.objects) o.visible = show;
        if (show) {
          const started = profile?.start();
          b.step(t - it.t0);
          if (started !== undefined) profile!.end("update", it.name, started);
        }
      }
      if (whitePlate) whitePlate.mesh.visible = on;
      if (screenTest) screenTest.mesh.visible = on && t >= screenTest.tOn;
      if (budgeted.length) setPieceLights(e, budgeted, t);
    },
  };
};

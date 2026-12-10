/**
 * Wayfinding pylons standing on the ground, as a signage shop would make them. Four designs, all drawn with fitted
 * materials (the scan's light falls on them):
 *
 *   transitEnamel  a porcelain enamel slab on a steel post and base plate: a color band across the top, an inset border,
 *                  lettering and arrows printed in the enamel, chipped at the corners
 *   parkTimber     a square timber post in a steel shoe with a pyramid cap and a finger board for every line, pointed
 *                  toward its arrow, the lettering routed and painted
 *   glassSteel     a glass fin in a steel frame on base plates, the lettering and arrows printed on the glass as ceramic frit
 *   digital        a steel cabinet with a rain hood and a screen: white words and chevron arrows that run, lit by the
 *                  screen, which lights the scan with one piece light and a glow on the see-through layer
 *
 * Each rises out of the ground (everything below the ground is cut away while it does), its panels turn into place and
 * its arrows pulse. The words are the item's: their capital height is its `cap`, and what does not fit is reported in the
 * render log, never resized (src/kinds/pylonPlan.ts).
 */
import * as THREE from "three/webgpu";
import { float, mix, mx_noise_float, normalLocal, positionLocal, positionWorld, smoothstep, texture, uv, vec3 } from "three/tsl";
import { designOf } from "../gfxDesign.ts";
import { canvasTex, css, faceGroup, font, TPX } from "../gfxFace.ts";
import { grain, kelvinColor, rng, soften } from "../gfxLook.ts";
import { deadMask, flickerPhase } from "../gfxTreat.ts";
import { treatmentsFor } from "../themes.ts";
import { GFX_SEE_THROUGH_LAYER } from "../fitLayer.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import type { Built, Ctx } from "../gfx.ts";
import { pylonLightAt, ramp, world, type PylonItem, type RGB } from "../gfxPlan.ts";
import {
  PYLON_ARROW_W, PYLON_MARGIN, PYLON_TIP, pylonCheck, pylonLayout, pylonLean, pylonProblems, pylonState, type PylonDesign,
  type PylonLayout, type PylonRow,
} from "./pylonPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };
const rgb = (c: RGB) => vec3(c[0], c[1], c[2]);
const scale = (c: RGB, k: number): RGB => c.map(v => Math.min(1, v * k));

// ------------------------------------------------------------------------------------------------ shared parts
/** The root at the pylon's foot, the lean a neglected one stands with, and the body that rises out of the ground. */
function scaffold(x: Fitted, it: PylonItem) {
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const outer = faceGroup(world(it.at.u, it.at.v, it.ground), it.faceToward);
  const lean = new THREE.Group();
  if (treatments.includes("neglected")) {
    const { tilt, direction } = pylonLean(x.seed);
    // up tilts toward the horizontal direction (cos d, 0, sin d): about the axis (sin d, 0, -cos d)
    lean.quaternion.setFromAxisAngle(new THREE.Vector3(Math.sin(direction), 0, -Math.cos(direction)), tilt);
  }
  const body = new THREE.Group();
  lean.add(body);
  outer.add(lean);
  x.e.scene.add(outer);
  return { outer, body, treatments };
}

/** Cuts away what is below the ground: the pylon rises out of it, and a lean sinks a corner into it. */
const cut = <M extends THREE.MeshBasicNodeMaterial>(material: M, ground: number): M => {
  material.maskNode = positionWorld.y.greaterThanEqual(float(ground - 1e-4)) as unknown as typeof material.maskNode;
  return material;
};

const addMesh = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[],
    px: number, py: number, pz: number) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(px, py, pz);
  parent.add(mesh);
  return mesh;
};
const addBox = (parent: THREE.Object3D, w: number, h: number, d: number, material: THREE.Material, px: number, py: number, pz: number) =>
  addMesh(parent, new THREE.BoxGeometry(w, h, d), material, px, py, pz);

/** A bolt head standing out of a face: a shallow dome, its axis along z. */
const bolt = (parent: THREE.Object3D, material: THREE.Material, px: number, py: number, pz: number, r = 0.011) => {
  const head = addMesh(parent, new THREE.SphereGeometry(r, 10, 6), material, px, py, pz);
  head.scale.z = 0.45;
  return head;
};

/** The font size whose capitals are `capPx` tall, and the capital height it gives. */
function capFont(x: Ctx, c: CanvasRenderingContext2D, capPx: number) {
  c.font = font(x.head, 100);
  const ratio = c.measureText("H").actualBoundingBoxAscent / 100;
  const size = Math.max(4, Math.round(capPx / (ratio || 0.7)));
  c.font = font(x.head, size);
  return { size, cap: c.measureText("H").actualBoundingBoxAscent };
}

type Arrow = "left" | "right" | "up";
/** A solid arrow pointing `dir`, `size` px long, centered on (cx, cy). */
function arrowShape(c: CanvasRenderingContext2D, dir: Arrow, cx: number, cy: number, size: number, fill: string) {
  c.save();
  c.translate(cx, cy);
  c.rotate(dir === "right" ? 0 : dir === "left" ? Math.PI : -Math.PI / 2);
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(-0.5 * size, -0.13 * size);
  c.lineTo(0.06 * size, -0.13 * size);
  c.lineTo(0.06 * size, -0.36 * size);
  c.lineTo(0.55 * size, 0);
  c.lineTo(0.06 * size, 0.36 * size);
  c.lineTo(0.06 * size, 0.13 * size);
  c.lineTo(-0.5 * size, 0.13 * size);
  c.closePath();
  c.fill();
  c.restore();
}

/** A train of three chevrons pointing `dir`, each at its own brightness (0..1) of `color`. */
function chevrons(c: CanvasRenderingContext2D, dir: Arrow, cx: number, cy: number, size: number, levels: number[], color: RGB) {
  c.save();
  c.translate(cx, cy);
  c.rotate(dir === "right" ? 0 : dir === "left" ? Math.PI : -Math.PI / 2);
  c.lineWidth = size * 0.17;
  c.lineJoin = "miter";
  levels.forEach((level, k) => {
    const at = (k - 1) * 0.42 * size;
    c.strokeStyle = css(scale(color, 0.15 + 0.85 * level));
    c.beginPath();
    c.moveTo(at - 0.17 * size, -0.36 * size);
    c.lineTo(at + 0.17 * size, 0);
    c.lineTo(at - 0.17 * size, 0.36 * size);
    c.stroke();
  });
  c.restore();
}

/** Where a row's words and arrow stand on a face `W` px wide: the words' left edge, the arrow's middle, the arrow's size (px). */
function rowSpots(row: PylonRow, W: number, cap: number) {
  const margin = PYLON_MARGIN * cap * TPX, room = PYLON_ARROW_W * cap * TPX;
  const size = 1.2 * cap * TPX;
  if (row.arrow === "right") return { textX: margin, arrowX: W - margin - room / 2, size };
  return { textX: margin + (row.arrow === "none" ? 0 : room), arrowX: margin + room / 2, size };
}

/** What the font measures against what the panel was planned for: a line wider than its plan is reported, not shrunk. */
function measuredProblems(c: CanvasRenderingContext2D, layout: PylonLayout) {
  return layout.rows.flatMap(row => {
    const wide = c.measureText(row.text).width / TPX;
    return wide > row.textW * 1.02 ? [`line "${row.text}" measures ${wide.toFixed(2)} m in the font, more than the ${row.textW.toFixed(2)} m its panel was planned for`] : [];
  });
}

/** A rounded slab of two corner radii, rolled at its edge: its front cap carries the print, the roll is plain. The front is z = 0. */
function slab(w: number, h: number, roll: number, depth: number, rTop: number, rBottom: number) {
  const hw = w / 2 - roll, hh = h / 2 - roll;
  const top = Math.min(rTop, hw), bottom = Math.min(rBottom, hw);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + bottom, -hh);
  shape.lineTo(hw - bottom, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + bottom);
  shape.lineTo(hw, hh - top);
  shape.quadraticCurveTo(hw, hh, hw - top, hh);
  shape.lineTo(-hw + top, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - top);
  shape.lineTo(-hw, -hh + bottom);
  shape.quadraticCurveTo(-hw, -hh, -hw + bottom, -hh);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, curveSegments: 6, bevelEnabled: true,
    bevelThickness: roll, bevelSize: roll, bevelSegments: 5 });
  geometry.translate(0, 0, -(depth + roll));
  const position = geometry.getAttribute("position"), coords = geometry.getAttribute("uv");
  for (let i = 0; i < position.count; i++) {
    coords.setXY(i, THREE.MathUtils.clamp((position.getX(i) + hw) / (2 * hw), 0, 1), THREE.MathUtils.clamp((position.getY(i) + hh) / (2 * hh), 0, 1));
  }
  return { geometry, flat: { w: 2 * hw, h: 2 * hh } };
}

type Common = ReturnType<typeof scaffold> & {
  x: Fitted; it: PylonItem; layout: PylonLayout; h: number;
  surface: FitMaterialFactory; // a fitted material cut at the ground
};
type Part = { built: Built; problems: string[]; detail?: string };

// ---------------------------------------------------------------------------------------------- transitEnamel
const ENAMEL_ROLL = 0.011;
const ENAMEL_DEPTH = 0.006;
const SLAB_FOOT = 0.45; // the slab's bottom edge above the ground
const BAND = 0.34; // the color band's height

function makeEnamel(k: Common): Part {
  const { x, it, layout, body, surface, h } = k;
  const random = rng(x.seed + 41);
  const sh = h - SLAB_FOOT, w = layout.w;
  const { geometry, flat } = slab(w, sh, ENAMEL_ROLL, ENAMEL_DEPTH, 0.14, 0.03);
  const W = Math.round(flat.w * TPX), H = Math.round(flat.h * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  const base = document.createElement("canvas");
  base.width = W;
  base.height = H;
  const g = base.getContext("2d")!;
  g.fillStyle = css(x.c.plate);
  g.fillRect(0, 0, W, H);
  if (x.cfg.textured) {
    g.globalCompositeOperation = "multiply";
    g.drawImage(grain(W, H, x.seed + 42, { fine: 0.04, blotch: 0.06, streaks: 0 }), 0, 0);
    g.globalCompositeOperation = "source-over";
  }
  g.fillStyle = css(x.c.accent); // the color band across the top, a rule under it
  g.fillRect(0, 0, W, Math.round(BAND * TPX));
  g.fillStyle = css(x.c.ink);
  g.fillRect(0, Math.round((BAND + 0.018) * TPX), W, Math.max(2, Math.round(0.012 * TPX)));
  const inset = Math.round(0.035 * TPX), line = Math.max(2, Math.round(0.012 * TPX));
  g.fillRect(inset, inset, W - 2 * inset, line); // the inset border: the same rule all round
  g.fillRect(inset, H - inset - line, W - 2 * inset, line);
  g.fillRect(inset, inset, line, H - 2 * inset);
  g.fillRect(W - inset - line, inset, line, H - 2 * inset);
  for (const [cx, cy] of [[0, H], [W, H], [W, 0], [0, 0]]) { // chips where the enamel flew off: undercoat, then the iron
    for (let n = 1 + Math.floor(random() * 3); n > 0; n--) {
      const px = cx + (cx ? -1 : 1) * random() * 0.06 * TPX, py = cy + (cy ? -1 : 1) * random() * 0.06 * TPX;
      const r = TPX * (0.006 + 0.012 * random());
      for (const [rr, color] of [[r * 1.45, [0.8, 0.76, 0.66]], [r, [0.27, 0.2, 0.16]]] as [number, RGB][]) {
        g.fillStyle = css(color);
        g.beginPath();
        for (let j = 0; j < 7; j++) {
          const a = (j / 7) * 2 * Math.PI, rj = rr * (0.7 + 0.6 * random());
          if (j === 0) g.moveTo(px + rj * Math.cos(a), py + rj * Math.sin(a));
          else g.lineTo(px + rj * Math.cos(a), py + rj * Math.sin(a));
        }
        g.closePath();
        g.fill();
      }
    }
  }
  const c = face.ctx;
  const { size, cap } = capFont(x, c, layout.cap * TPX);
  const problems = measuredProblems(c, layout);
  const printed = texture(face.tex);
  const back = normalLocal.z.lessThan(-0.5).select(float(1), float(0));
  const front = surface({ color: [1, 1, 1], roughness: 0.28, metalness: 0, albedoNode: mix(printed.rgb, vec3(0.2, 0.19, 0.18), back) });
  const roll = surface({ color: x.c.plate, roughness: 0.3, metalness: 0 });
  const panel = new THREE.Group();
  panel.position.set(0, SLAB_FOOT + sh / 2, 0);
  body.add(panel);
  addMesh(panel, geometry, [front, roll], 0, 0, 0);
  const iron = surface({ color: [0.3, 0.3, 0.32], roughness: 0.4, metalness: 0.85 });
  const steel = surface({ color: x.c.steel, roughness: 0.45, metalness: 0.85 });
  for (const s of [-1, 1]) { // the dome bolts the slab hangs on
    bolt(panel, iron, s * (w / 2 - 0.07), sh / 2 - BAND - 0.08, 0.004);
    bolt(panel, iron, s * (w / 2 - 0.07), -sh / 2 + 0.1, 0.004);
  }
  // the post behind the slab, on a base plate with four bolts
  const zPost = -(ENAMEL_DEPTH + 2 * ENAMEL_ROLL) - 0.05;
  addBox(body, 0.1, h - 0.24, 0.1, steel, 0, 0.04 + (h - 0.24) / 2, zPost);
  addBox(body, 0.4, 0.04, 0.4, iron, 0, 0.02, zPost);
  addBox(body, 0.16, 0.1, 0.16, iron, 0, 0.09, zPost); // the collar where the post meets its plate
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) bolt(body, steel, sx * 0.15, 0.045, zPost + sz * 0.15, 0.014);
  const flatTop = h - ENAMEL_ROLL;
  return { problems, built: {
    objects: [k.outer], metrics: "",
    step: s => {
      const st = pylonState(s, it, 1);
      body.position.y = st.rise - h;
      panel.rotation.y = st.turn[0];
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(base, 0, 0);
      c.font = font(x.head, size);
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      for (const row of layout.rows) {
        const spot = rowSpots(row, W, layout.cap), cy = (flatTop - row.y) * TPX;
        c.fillStyle = css(x.c.ink);
        c.fillText(row.text, spot.textX, cy + cap / 2);
        if (row.arrow !== "none") arrowShape(c, row.arrow, spot.arrowX, cy, spot.size * (1 + 0.1 * st.pulse), css(x.c.accent));
      }
      if (x.cfg.textured) soften(c, 0.6);
      face.tex.needsUpdate = true;
    },
  } };
}

// ------------------------------------------------------------------------------------------------ parkTimber
const POST = 0.14; // the timber post's side
const BOARD_T = 0.035;
const WOOD: RGB = [0.36, 0.23, 0.13];
const ROUTED_PAINT: RGB = [0.94, 0.89, 0.72];
const ROUTED_SHADOW = "rgba(18,9,3,0.8)";

function makeTimber(k: Common): Part {
  const { x, it, layout, body, surface, h } = k;
  const random = rng(x.seed + 55);
  const grainOf = (stretch: [number, number, number], strength: number) =>
    rgb(WOOD).mul(mx_noise_float(positionLocal.mul(vec3(...stretch)).add(x.seed % 89)).mul(strength).add(1 - strength));
  const wood = surface({ color: WOOD, roughness: 0.86, metalness: 0, albedoNode: grainOf([4, 38, 4], 0.22) });
  const steel = surface({ color: [0.36, 0.37, 0.39], roughness: 0.5, metalness: 0.85 });
  const dark = surface({ color: [0.1, 0.1, 0.11], roughness: 0.45, metalness: 0.8 });
  // the post in its steel shoe, a pyramid cap on top (the tallest point, h)
  const shoe = 0.16, peak = 0.06;
  addBox(body, POST, h - shoe - peak + 0.02, POST, wood, 0, shoe - 0.02 + (h - shoe - peak + 0.02) / 2, 0);
  addBox(body, POST + 0.03, shoe, POST + 0.03, steel, 0, shoe / 2, 0);
  addBox(body, POST + 0.07, 0.012, POST + 0.07, dark, 0, 0.006, 0);
  const pyramid = addMesh(body, new THREE.ConeGeometry((POST + 0.04) / Math.SQRT2, peak, 4), wood, 0, h - peak / 2, 0);
  pyramid.rotation.y = Math.PI / 4;
  const probe = canvasTex(8, 8, x.e.renderer).ctx;
  const { size, cap } = capFont(x, probe, layout.cap * TPX);
  const problems = measuredProblems(probe, layout);
  const boardH = layout.cap * 1.8;
  const boards = layout.rows.map(row => {
    const point = row.arrow === "left" || row.arrow === "right";
    const length = row.boardW;
    // an arrow board's tail is at the post; a board with none is centered on it
    const xa = row.arrow === "right" ? -(POST / 2 + 0.06) : row.arrow === "left" ? POST / 2 + 0.06 - length : -length / 2;
    const xb = xa + length;
    const tip = point ? Math.min(PYLON_TIP * layout.cap, length / 2) : 0;
    const outline: [number, number][] = row.arrow === "right"
      ? [[xa, -boardH / 2], [xb - tip, -boardH / 2], [xb, 0], [xb - tip, boardH / 2], [xa, boardH / 2]]
      : row.arrow === "left"
        ? [[xb, -boardH / 2], [xa + tip, -boardH / 2], [xa, 0], [xa + tip, boardH / 2], [xb, boardH / 2]]
        : [[xa, -boardH / 2], [xb, -boardH / 2], [xb, boardH / 2], [xa, boardH / 2]];
    const geometry = new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b))),
      { depth: BOARD_T, bevelEnabled: false });
    const position = geometry.getAttribute("position"), coords = geometry.getAttribute("uv");
    for (let i = 0; i < position.count; i++) coords.setXY(i, (position.getX(i) - xa) / length, (position.getY(i) + boardH / 2) / boardH);
    const W = Math.round(length * TPX), H = Math.round(boardH * TPX);
    const face = canvasTex(W, H, x.e.renderer);
    const woodBase = document.createElement("canvas");
    woodBase.width = W;
    woodBase.height = H;
    const g = woodBase.getContext("2d")!;
    g.fillStyle = css(WOOD);
    g.fillRect(0, 0, W, H);
    for (let n = 0; n < 26; n++) { // the grain along the board
      g.fillStyle = `rgba(30,16,6,${(0.05 + 0.1 * random()).toFixed(3)})`;
      g.fillRect(random() * W * 0.4, random() * H, W * (0.3 + 0.7 * random()), 1 + random() * 1.5);
    }
    if (x.cfg.textured) {
      g.globalCompositeOperation = "multiply";
      g.drawImage(grain(W, H, x.seed + 56 + Math.round(row.y * 100), { fine: 0.05, blotch: 0.1, streaks: 0 }), 0, 0);
      g.globalCompositeOperation = "source-over";
    }
    const printed = texture(face.tex);
    const back = normalLocal.z.lessThan(0.5).select(float(1), float(0));
    const front = surface({ color: [1, 1, 1], roughness: 0.82, metalness: 0, albedoNode: mix(printed.rgb, grainOf([4, 38, 4], 0.22), back) });
    const board = new THREE.Group();
    board.position.set(0, row.y, 0);
    body.add(board);
    addMesh(board, geometry, [front, wood], 0, 0, POST / 2);
    for (const side of [-1, 1]) bolt(board, dark, 0, side * 0.39 * boardH, POST / 2 + BOARD_T + 0.002, 0.008); // above and below the words
    return { row, board, face, woodBase, W, H };
  });
  return { problems, built: {
    objects: [k.outer], metrics: "",
    step: s => {
      const st = pylonState(s, it, boards.length);
      body.position.y = st.rise - h;
      boards.forEach(({ row, board, face, woodBase, W, H }, i) => {
        board.rotation.y = st.turn[i];
        const c = face.ctx;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.drawImage(woodBase, 0, 0);
        c.font = font(x.head, size);
        c.textAlign = "left";
        c.textBaseline = "alphabetic";
        // the words and the arrow sit toward the tip, clear of the post
        const margin = PYLON_MARGIN * layout.cap * TPX, room = row.arrow === "none" ? 0 : PYLON_ARROW_W * layout.cap * TPX;
        const tip = row.arrow === "left" || row.arrow === "right" ? PYLON_TIP * layout.cap * TPX : 0;
        const textX = row.arrow === "left" ? tip + margin + room : row.arrow === "right" ? margin : margin + room;
        const arrowX = row.arrow === "left" ? tip + margin + room / 2 : row.arrow === "right" ? W - tip - margin - room / 2 : margin + room / 2;
        const size1 = 1.2 * layout.cap * TPX * (1 + 0.1 * st.pulse), cy = H / 2;
        // routed: the shadow of the cut along the top, the paint a hair lower
        c.fillStyle = ROUTED_SHADOW;
        c.fillText(row.text, textX, cy + cap / 2);
        c.fillStyle = css(ROUTED_PAINT);
        c.fillText(row.text, textX + 1.5, cy + cap / 2 + 1.5);
        if (row.arrow !== "none") {
          arrowShape(c, row.arrow, arrowX, cy, size1, ROUTED_SHADOW);
          arrowShape(c, row.arrow, arrowX + 1.5, cy + 1.5, size1, css(ROUTED_PAINT));
        }
        face.tex.needsUpdate = true;
      });
    },
  } };
}

// ------------------------------------------------------------------------------------------------ glassSteel
const GLASS_T = 0.012;
const GLASS_FOOT = 0.18;
const GLASS_TINT: RGB = [0.6, 0.8, 0.76];

function makeGlass(k: Common): Part {
  const { x, it, layout, body, surface, h } = k;
  const w = layout.w;
  const steel = surface({ color: [0.55, 0.57, 0.6], roughness: 0.38, metalness: 0.9,
    albedoNode: rgb([0.55, 0.57, 0.6]).mul(mx_noise_float(positionLocal.mul(vec3(3, 150, 3)).add(x.seed % 97)).mul(0.07).add(0.93)) });
  const dark = surface({ color: x.c.dark, roughness: 0.5, metalness: 0.5 });
  const post = 0.045, depth = 0.07, rail = 0.08;
  for (const s of [-1, 1]) { // the frame's two uprights, each on a base plate with four bolts
    const px = s * (w / 2 + post / 2);
    addBox(body, post, h - 0.015, depth, steel, px, 0.015 + (h - 0.015) / 2, 0);
    addBox(body, 0.2, 0.015, 0.2, steel, px, 0.0075, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bolt(body, dark, px + sx * 0.07, 0.017, sz * 0.07, 0.009);
  }
  addBox(body, w + 2 * post, rail, depth, steel, 0, GLASS_FOOT - rail / 2 + 0.02, 0);
  addBox(body, w + 2 * post, 0.06, depth, steel, 0, h - 0.03, 0);
  const ph = h - 0.06 - GLASS_FOOT;
  const W = Math.round(w * TPX), H = Math.round(ph * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  const c = face.ctx;
  const { size, cap } = capFont(x, c, layout.cap * TPX);
  const problems = measuredProblems(c, layout);
  const frit = texture(face.tex);
  const pane = cut(x.fitted({ color: GLASS_TINT, roughness: 0.05, metalness: 0, seeThrough: true,
    albedoNode: mix(rgb(GLASS_TINT), frit.rgb, frit.a) }), it.ground);
  pane.opacityNode = float(0.16).add(frit.a.mul(0.84));
  const edge = surface({ color: [0.28, 0.5, 0.44], roughness: 0.1, metalness: 0 }); // the green of glass seen edge on
  const panel = new THREE.Group();
  panel.position.set(0, GLASS_FOOT + ph / 2, 0);
  body.add(panel);
  const glass = addMesh(panel, new THREE.BoxGeometry(w, ph, GLASS_T), [edge, edge, edge, edge, pane, pane], 0, 0, 0);
  glass.layers.set(GFX_SEE_THROUGH_LAYER);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) { // point fixings through the corners
    const stud = addMesh(panel, new THREE.CylinderGeometry(0.014, 0.014, 0.03, 12), steel, sx * (w / 2 - 0.05), sy * (ph / 2 - 0.05), 0);
    stud.rotation.x = Math.PI / 2;
  }
  const flatTop = h - 0.06;
  return { problems, built: {
    objects: [k.outer], metrics: "",
    step: s => {
      const st = pylonState(s, it, 1);
      body.position.y = st.rise - h;
      panel.rotation.y = st.turn[0];
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, W, H);
      c.fillStyle = css(x.c.accent); // a band of frit across the top of the lettering
      c.fillRect(0, Math.round(0.02 * TPX), W, Math.round(0.07 * TPX));
      c.font = font(x.head, size);
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      for (const row of layout.rows) {
        const spot = rowSpots(row, W, layout.cap), cy = (flatTop - row.y) * TPX;
        c.fillStyle = css(x.c.ink);
        c.fillText(row.text, spot.textX, cy + cap / 2);
        if (row.arrow !== "none") arrowShape(c, row.arrow, spot.arrowX, cy, spot.size * (1 + 0.1 * st.pulse), css(x.c.ink));
      }
      face.tex.needsUpdate = true;
    },
  } };
}

// -------------------------------------------------------------------------------------------------- digital
const SCREEN_NAVY: RGB = [0.03, 0.05, 0.1];
const SCREEN_WHITE: RGB = [0.96, 0.97, 0.98];
const SCREEN_GLOW = 1.15; // what the screen emits is its picture times this
const BANDS = 24; // the screen's driver bands, 12 % of which die
const CABINET = 0.14;
const BEZEL = 0.03;

/** A digital pylon's light, in the film's units at its settled spot: the radius it reaches and the power at full. */
export const digitalLight = (w: number, zoneHeight: number, live: number) => ({
  radius: 4 + 1.2 * w, power: 0.9 * live * Math.sqrt(Math.min(2, Math.max(0.3, w * zoneHeight))) });

function makeDigital(k: Common): Part {
  const { x, it, layout, body, surface, treatments, h } = k;
  const w = layout.w;
  const dark = surface({ color: [0.06, 0.065, 0.07], roughness: 0.45, metalness: 0.7 });
  const shell = surface({ color: [0.09, 0.095, 0.1], roughness: 0.5, metalness: 0.65,
    albedoNode: rgb([0.09, 0.095, 0.1]).mul(mx_noise_float(positionLocal.mul(vec3(30, 30, 30)).add(x.seed % 83)).mul(0.1).add(0.9)) });
  const cw = w + 0.1;
  addBox(body, cw + 0.06, 0.12, 0.2, dark, 0, 0.06, 0); // the plinth
  addBox(body, cw, h - 0.18, CABINET, shell, 0, 0.12 + (h - 0.18) / 2, 0); // the cabinet
  addBox(body, cw + 0.04, 0.06, CABINET + 0.06, dark, 0, h - 0.03, 0.02); // the rain hood
  // the screen between the hood and the plinth, around the lettering
  const y1 = Math.min(h - 0.2, layout.zone.top + 0.1), y0 = Math.max(0.3, layout.zone.bottom - 0.1);
  const sh = y1 - y0;
  const W = Math.round(w * TPX), H = Math.round(sh * TPX);
  const face = canvasTex(W, H, x.e.renderer);
  const c = face.ctx;
  const { size, cap } = capFont(x, c, layout.cap * TPX);
  const problems = measuredProblems(c, layout);
  const deadBands = x.deadBulbSeed === undefined ? Array<boolean>(BANDS).fill(false) : deadMask(x.deadBulbSeed, BANDS);
  const dead = deadBands.filter(Boolean).length;
  const print = texture(face.tex);
  const glass = cut(x.fitted({ color: [0.02, 0.02, 0.025], roughness: 0.1, metalness: 0,
    emissionNode: print.rgb.mul(SCREEN_GLOW), elementMask: true }), it.ground);
  const panel = new THREE.Group();
  panel.position.set(0, (y0 + y1) / 2, CABINET / 2 + 0.002);
  body.add(panel);
  addMesh(panel, new THREE.PlaneGeometry(w, sh), glass, 0, 0, 0.002);
  for (const s of [-1, 1]) {
    addBox(panel, w + 2 * BEZEL, BEZEL, 0.012, dark, 0, s * (sh / 2 + BEZEL / 2), 0);
    addBox(panel, BEZEL, sh, 0.012, dark, s * (w / 2 + BEZEL / 2), 0, 0);
  }
  // the glow past the screen: soft at its edges, on the see-through layer
  const tint = kelvinColor(x.cfg.place?.measured?.kelvin ?? 6500);
  const haze = cut(x.fitted({ color: tint, emissive: tint.map(v => v * 0.45), roughness: 1, metalness: 0, seeThrough: true, elementMask: true }), it.ground);
  const fall = uv().sub(0.5).abs().mul(2);
  haze.opacityNode = float(1).sub(smoothstep(0.4, 1, fall.x.max(fall.y))).mul(0.26);
  const spill = Math.min(0.25, h - y1, y0); // the glow stays inside the pylon's height
  addMesh(panel, new THREE.PlaneGeometry(w + 2 * spill, sh + 2 * spill), haze, 0, 0, 0.05).layers.set(GFX_SEE_THROUGH_LAYER);
  const live = (BANDS - dead) / BANDS;
  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  const { radius, power } = digitalLight(w, layout.zone.top - layout.zone.bottom, live);
  const light: PieceLight = { name: it.name, at: pylonLightAt(it), color: tint, radius,
    power: t => t < it.t0 || t >= (it.until ?? Infinity) ? 0 : power * ramp(t - it.t0, 1.2, 1.8) *
      (flicker ? 0.72 + 0.28 * Math.sin(31 * t + phase) * Math.sin(13 * t + phase) : 1) };
  return { problems, detail: `${dead} dead`, built: {
    objects: [k.outer], lights: [light], metrics: "",
    step: s => {
      const st = pylonState(s, it, 1);
      body.position.y = st.rise - h;
      panel.rotation.y = st.turn[0];
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = css(SCREEN_NAVY);
      c.fillRect(0, 0, W, H);
      c.fillStyle = css(x.c.accent); // a rule across the top of the picture
      c.fillRect(0, 0, W, Math.max(2, Math.round(0.02 * TPX)));
      c.font = font(x.head, size);
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      for (const row of layout.rows) {
        const spot = rowSpots(row, W, layout.cap), cy = (y1 - row.y) * TPX;
        c.fillStyle = css(SCREEN_WHITE);
        c.fillText(row.text, spot.textX, cy + cap / 2);
        if (row.arrow !== "none") {
          // three chevrons, each brightest in turn: the arrow runs toward where it points
          const levels = [0, 1, 2].map(n => 0.5 + 0.5 * Math.cos(2 * Math.PI * (st.phase - n / 3)));
          chevrons(c, row.arrow, spot.arrowX, cy, spot.size, row.arrow === "left" ? [...levels].reverse() : levels, x.c.accent);
        }
        c.fillStyle = css(scale(SCREEN_WHITE, 0.16)); // the rule under a row
        c.fillRect(Math.round(0.03 * TPX), Math.round(cy + layout.pitch * TPX / 2), W - Math.round(0.06 * TPX), 1);
      }
      deadBands.forEach((isDead, band) => { // a dead driver band: a row of pixels that never lights
        if (!isDead) return;
        c.fillStyle = "rgb(0,0,0)";
        c.fillRect(0, Math.floor(band * H / BANDS), W, Math.ceil(H / BANDS));
      });
      face.tex.needsUpdate = true;
    },
  } };
}

// ----------------------------------------------------------------------------------------------------- pylon
export function makePylon(x: Ctx, it: PylonItem): Built {
  const design = designOf(it).id as PylonDesign;
  pylonCheck(it);
  if (!x.fitted) throw new Error(`graphic "${it.name}" (pylon) requires scan fitting`);
  const fitted: Fitted = { ...x, fitted: x.fitted };
  const layout = pylonLayout(it);
  const root = scaffold(fitted, it);
  const common: Common = { ...root, x: fitted, it, layout, h: layout.h, surface: options => cut(fitted.fitted(options), it.ground) };
  const part = design === "digital" ? makeDigital(common) : design === "parkTimber" ? makeTimber(common)
    : design === "glassSteel" ? makeGlass(common) : makeEnamel(common);
  const problems = [...pylonProblems(it), ...part.problems];
  return { ...part.built,
    metrics: `pylon "${it.name}" ${design} ${layout.h} m, panel ${layout.w.toFixed(2)} m, capitals ${layout.cap.toFixed(3)} m, `
      + `${layout.rows.length} lines${part.detail ? `, ${part.detail}` : ""}${problems.map(p => `; does not fit: ${p}`).join("")}` };
}

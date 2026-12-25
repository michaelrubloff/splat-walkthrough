/**
 * The parts the pylon designs share (src/kinds/pylon.ts): the ground cut, meshes and bolts, the capital-height font, the
 * solid arrow and the chevron train, where a row's words and arrow stand, and the rounded slab.
 */
import * as THREE from "three/webgpu";
import { float, positionWorld } from "three/tsl";
import { css, font, TPX } from "../gfxFace.ts";
import type { Ctx } from "../gfx.ts";
import type { RGB } from "../gfxPlan.ts";
import { PYLON_ARROW_W, PYLON_MARGIN, type PylonLayout, type PylonRow } from "./pylonPlan.ts";

export const scale = (c: RGB, k: number): RGB => c.map(v => Math.min(1, v * k));

/** Cuts away what is below the ground: the pylon rises out of it, and a lean sinks a corner into it. */
export const cut = <M extends THREE.MeshBasicNodeMaterial>(material: M, ground: number): M => {
  material.maskNode = positionWorld.y.greaterThanEqual(float(ground - 1e-4)) as unknown as typeof material.maskNode;
  return material;
};

export const addMesh = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[],
    px: number, py: number, pz: number) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(px, py, pz);
  parent.add(mesh);
  return mesh;
};
export const addBox = (parent: THREE.Object3D, w: number, h: number, d: number, material: THREE.Material, px: number, py: number, pz: number) =>
  addMesh(parent, new THREE.BoxGeometry(w, h, d), material, px, py, pz);

/** A bolt head standing out of a face: a shallow dome, its axis along z. */
export const bolt = (parent: THREE.Object3D, material: THREE.Material, px: number, py: number, pz: number, r = 0.011) => {
  const head = addMesh(parent, new THREE.SphereGeometry(r, 10, 6), material, px, py, pz);
  head.scale.z = 0.45;
  return head;
};

/** The font size whose capitals are `capPx` tall, and the capital height it gives. */
export function capFont(x: Ctx, c: CanvasRenderingContext2D, capPx: number) {
  c.font = font(x.head, 100);
  const ratio = c.measureText("H").actualBoundingBoxAscent / 100;
  const size = Math.max(4, Math.round(capPx / (ratio || 0.7)));
  c.font = font(x.head, size);
  return { size, cap: c.measureText("H").actualBoundingBoxAscent };
}

export type Arrow = "left" | "right" | "up";
/** A solid arrow pointing `dir`, `size` px long, centered on (cx, cy). */
export function arrowShape(c: CanvasRenderingContext2D, dir: Arrow, cx: number, cy: number, size: number, fill: string) {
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
export function chevrons(c: CanvasRenderingContext2D, dir: Arrow, cx: number, cy: number, size: number, levels: number[], color: RGB) {
  c.save();
  c.translate(cx, cy);
  c.rotate(dir === "right" ? 0 : dir === "left" ? Math.PI : -Math.PI / 2);
  c.lineWidth = size * 0.17;
  c.lineJoin = "miter";
  levels.forEach((level, k) => {
    const at = (k - 1) * 0.42 * size;
    c.strokeStyle = css(scale(color, 0.5 + 0.5 * level));
    c.beginPath();
    c.moveTo(at - 0.17 * size, -0.36 * size);
    c.lineTo(at + 0.17 * size, 0);
    c.lineTo(at - 0.17 * size, 0.36 * size);
    c.stroke();
  });
  c.restore();
}

/**
 * Where a row's words and arrow stand on a face `W` px wide: the words' left edge, the arrow's middle, the arrow's size (px).
 * `tip` (px) is a finger board's pointed end, which the words and arrow stand clear of.
 */
export function rowSpots(row: PylonRow, W: number, cap: number, tip = 0) {
  const margin = PYLON_MARGIN * cap * TPX, room = PYLON_ARROW_W * cap * TPX;
  const size = 1.2 * cap * TPX;
  if (row.arrow === "right") return { textX: margin, arrowX: W - tip - margin - room / 2, size };
  const lead = row.arrow === "left" ? tip : 0;
  return { textX: lead + margin + (row.arrow === "none" ? 0 : room), arrowX: lead + margin + room / 2, size };
}

/** Draws a row's words at (x, y), narrowing horizontally to `row.textW` when the font measures wider than planned. */
export function drawRowText(c: CanvasRenderingContext2D, row: PylonRow, x: number, y: number) {
  const maxW = row.textW * TPX;
  if (c.measureText(row.text).width > maxW) c.fillText(row.text, x, y, maxW);
  else c.fillText(row.text, x, y);
}

/** What the font measures against what the panel was planned for: a line wider than its plan is reported and narrowed when drawn. */
export function measuredProblems(c: CanvasRenderingContext2D, layout: PylonLayout) {
  return layout.rows.flatMap(row => {
    const wide = c.measureText(row.text).width / TPX;
    return wide > row.textW * 1.02 ? [`line "${row.text}" measures ${wide.toFixed(2)} m in the font, more than the ${row.textW.toFixed(2)} m its panel was planned for`] : [];
  });
}

/** A rounded slab of two corner radii, rolled at its edge: its front cap carries the print, the roll is plain. The front is z = 0. */
export function slab(w: number, h: number, roll: number, depth: number, rTop: number, rBottom: number) {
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

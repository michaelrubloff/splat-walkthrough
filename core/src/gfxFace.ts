/** The canvas-drawn plate faces that the signage builders share (src/gfx.ts and src/kinds/sign.ts). */
import * as THREE from "three/webgpu";
import type { Ctx } from "./gfx.ts";
import type { RGB, UV, V3 } from "./gfxPlan.ts";
import { grain, plate, soften, stipple, wear } from "./gfxLook.ts";
import { roomToWorld } from "./room.ts";

export const TPX = 250; // canvas pixels per meter of a face (4 mm a pixel)

export const css = (rgb: RGB | number) => {
  const c = typeof rgb === "number" ? [rgb, rgb, rgb] : rgb;
  return `rgb(${c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)).join(",")})`;
};

export const canvasTex = (w: number, h: number, renderer: THREE.WebGPURenderer) => {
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

/** A group at `pos` whose +Z looks at a point of the room: +X is then the walker's right, +Y up. */
export const faceGroup = (pos: V3, toward: UV) => {
  const g = new THREE.Group();
  g.position.set(...pos);
  const [tx, tz] = roomToWorld(toward.u, toward.v);
  g.lookAt(tx, pos[1], tz);
  return g;
};

export const font = (spec: string, px: number) => spec.replace("$", String(Math.round(px)));

/** A plate with thickness: the drawn face toward +Z, steel edges, a dark back. Its origin is the middle of its LEFT edge. */
export const plateBox = (x: Ctx, w: number, h: number, depth: number, tex: THREE.Texture) => {
  const edge = x.basic(x.c.steel);
  const dark = x.basic(x.c.dark);
  const g = new THREE.BoxGeometry(w, h, depth);
  g.translate(w / 2, 0, -depth / 2);
  return new THREE.Mesh(g, [edge, edge, edge, dark, x.texMat(tex), dark]);
};

export type Finish = (ctx: CanvasRenderingContext2D, blur: number) => void;
export const flat: Finish = () => undefined;
/** A plate's face, drawn once (painted and worn, or a flat fill), and the grain to wear its lettering with. */
export const faceOfPlate = (x: Ctx, W: number, H: number) => {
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
export const accentBar = (x: Ctx, ctx: CanvasRenderingContext2D, Hc: number) => {
  const pad = Math.round(Hc * 0.11);
  const bar = Math.round(Hc * 0.045);
  ctx.fillStyle = css(x.c.accent);
  ctx.fillRect(pad, pad, bar, Hc - 2 * pad);
  return pad + bar + Math.round(Hc * 0.09);
};
/** Text no wider than maxW: the size that fits, at most `size`. */
export const fit = (ctx: CanvasRenderingContext2D, spec: string, text: string, size: number, maxW: number) => {
  ctx.font = font(spec, size);
  const w = ctx.measureText(text).width;
  return w > maxW ? Math.floor((size * maxW) / w) : Math.round(size);
};

/** A dithered contact shadow lying on the ground under an object (sx by sz meters). */
export const groundShadow = (x: Ctx, sx: number, sz: number) => {
  const { ctx, tex } = canvasTex(sx * 90, sz * 90, x.e.renderer);
  ctx.drawImage(stipple(ctx.canvas.width, ctx.canvas.height, x.seed + 5, 0.85), 0, 0);
  tex.needsUpdate = true;
  tex.magFilter = THREE.NearestFilter;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sx, sz), x.cutout(tex, 0.02));
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
};

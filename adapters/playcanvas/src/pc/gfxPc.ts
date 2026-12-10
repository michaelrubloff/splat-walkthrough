/**
 * Graphics that stand INSIDE the scan for the PlayCanvas adapter: the items of src/gfxItems.ts as opaque,
 * depth-writing PlayCanvas entities in the splat scene. src/gfxPlan.ts holds what an item is and every moment of its
 * animation; src/gfxLook.ts holds the painted, worn look.
 *
 * Everything is opaque and writes depth (cut-outs by discard at alpha < 0.5, never by blending): PlayCanvas draws
 * opaque meshes first, then the splats with the depth test on and no depth write, so a splat in front of a graphic
 * covers it and a splat behind it is hidden ([gfx-depth]). Colors are written raw (no sRGB decode on the canvas
 * textures, no gamma or tone mapping in the shader), matching the splats in both per-splat and post-process depth of
 * field modes; in post-process depth of field the shader also writes linear depth in PREPASS_PASS / SCENE_TEXTURE_DEPTH.
 * Every frame sets every animated property from the film's time alone ([pure-time]); canvas textures are redrawn.
 */
import * as pc from "playcanvas";
import { grain, matched, plate, soften, stipple, wear } from "../gfxLook.ts";
import {
  dimensionPlate,
  dimensionState,
  labelState,
  routeDefaults,
  routeGround,
  routeState,
  routeUV,
  signState,
  titleState,
  world,
  type DimensionItem,
  type GfxConfig,
  type GfxItem,
  type LabelItem,
  type RouteItem,
  type SignItem,
  type TitleItem,
  type UV,
  type V3,
} from "../gfxPlan.ts";
import { itemSeed } from "../gfxDesign.ts";
import { resolveGfx, type FilmCam } from "../gfxResolve.ts";
import { roomToWorld } from "../room.ts";
import { makeTicker } from "./gfxTickerPc.ts";

const TPX = 250; // canvas pixels per meter of a face (4 mm a pixel)
const STEEL = [0.16, 0.17, 0.18] as const; // rods, posts, brackets and the plates' edges
const RAD2DEG = 180 / Math.PI;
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
const rgb3 = (rgb: RGB | number): Float32Array => {
  const v = typeof rgb === "number" ? [rgb, rgb, rgb] : rgb;
  return new Float32Array([v[0], v[1], v[2]]);
};

// Raw unlit shaders: colors pass straight through in the splats' gamma-encoded space in every DoF mode, and linear
// depth is written during CameraFrame's prepass and MRT depth passes so `--dof post` blurs objects at their true depth.
const rawVert = /* glsl */ `
attribute vec3 aPosition;
#ifdef GFX_MAP
attribute vec2 aUv0;
varying vec2 vUv;
#endif
uniform mat4 matrix_model;
uniform mat4 matrix_viewProjection;
#if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
uniform mat4 matrix_view;
varying float vLinearDepth;
#endif
void main(void) {
  vec4 worldPos = matrix_model * vec4(aPosition, 1.0);
  gl_Position = matrix_viewProjection * worldPos;
  #ifdef GFX_MAP
  vUv = aUv0;
  #endif
  #if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
  vLinearDepth = -(matrix_view * worldPos).z;
  #endif
}
`;
const rawFrag = /* glsl */ `
#include "sceneTexturesPS"
#if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
varying float vLinearDepth;
#endif
#ifdef PREPASS_PASS
#include "floatAsUintPS"
#endif
#ifdef GFX_MAP
uniform sampler2D uMap;
uniform vec2 uUvRepeat;
varying vec2 vUv;
#endif
uniform vec3 uColor;
void main(void) {
  vec3 rgb = uColor;
  #ifdef GFX_MAP
  vec4 t = texture2D(uMap, vUv * uUvRepeat);
  #ifdef GFX_CUTOUT
  if (t.a < 0.5) discard;
  #endif
  rgb *= t.rgb;
  #endif
  #ifdef PREPASS_PASS
  gl_FragColor = float2vec4(vLinearDepth);
  #else
  gl_FragColor = vec4(rgb, 1.0);
  #ifdef SCENE_TEXTURE_DEPTH
  writeSceneTextureDepth(vLinearDepth, 1.0);
  #endif
  #endif
}
`;

type ShaderDesc = NonNullable<ConstructorParameters<typeof pc.ShaderMaterial>[0]>;

const flatDesc: ShaderDesc = {
  uniqueName: "GfxRawFlat",
  attributes: { aPosition: pc.SEMANTIC_POSITION },
  vertexGLSL: rawVert,
  fragmentGLSL: rawFrag,
};
const mapDesc: ShaderDesc = {
  uniqueName: "GfxRawMap",
  attributes: { aPosition: pc.SEMANTIC_POSITION, aUv0: pc.SEMANTIC_TEXCOORD0 },
  vertexGLSL: rawVert,
  fragmentGLSL: rawFrag,
};

const makeMat = (desc: ShaderDesc, color: RGB | number, opts?: { map?: pc.Texture; cutout?: boolean; doubleSided?: boolean }) => {
  const m = new pc.ShaderMaterial(desc);
  m.blendType = pc.BLEND_NONE;
  m.depthWrite = true;
  m.depthTest = true;
  m.sceneTexturesWrite = true;
  m.cull = opts?.doubleSided ? pc.CULLFACE_NONE : pc.CULLFACE_BACK;
  m.setParameter("uColor", rgb3(color));
  if (opts?.map) {
    m.setDefine("GFX_MAP", true);
    m.setParameter("uMap", opts.map);
    m.setParameter("uUvRepeat", new Float32Array([1, 1]));
  }
  if (opts?.cutout) m.setDefine("GFX_CUTOUT", true);
  m.update();
  return m;
};
const basic = (rgb: RGB | number) => makeMat(flatDesc, rgb);
const texMat = (tex: pc.Texture, tint: RGB | number = 1) => makeMat(mapDesc, tint, { map: tex });
const cutout = (tex: pc.Texture, tint: RGB | number = 1) => makeMat(mapDesc, tint, { map: tex, cutout: true, doubleSided: true });

const canvasTex = (w: number, h: number, device: pc.GraphicsDevice) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(2, Math.round(w));
  canvas.height = Math.max(2, Math.round(h));
  const ctx = canvas.getContext("2d")!;
  const tex = new pc.Texture(device, {
    name: "gfxCanvas",
    width: canvas.width,
    height: canvas.height,
    format: pc.PIXELFORMAT_RGBA8, // raw values, as the splats'
    mipmaps: true,
    flipY: true,
    anisotropy: device.maxAnisotropy,
    minFilter: pc.FILTER_LINEAR_MIPMAP_LINEAR,
    magFilter: pc.FILTER_LINEAR,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE,
    addressV: pc.ADDRESS_CLAMP_TO_EDGE,
  });
  tex.setSource(canvas);
  return { canvas, ctx, tex };
};

// ---- geometry helpers (CCW winding, UV v = 0 at bottom, v = 1 at top, matching three.js BoxGeometry / PlaneGeometry)
const meshFromQuads = (device: pc.GraphicsDevice, quads: [V3, V3, V3, V3][]) => {
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  quads.forEach(([bl, br, tr, tl], q) => {
    pos.push(...bl, ...br, ...tr, ...tl);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    const b = q * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const m = new pc.Mesh(device);
  m.setPositions(pos);
  m.setUvs(0, uvs);
  m.setIndices(idx);
  m.update();
  return m;
};
const boxQuads = (w: number, h: number, d: number, ox = 0, oy = 0, oz = 0): [V3, V3, V3, V3][] => {
  const [x0, x1] = [ox - w / 2, ox + w / 2];
  const [y0, y1] = [oy - h / 2, oy + h / 2];
  const [z0, z1] = [oz - d / 2, oz + d / 2];
  // order matches three.js BoxGeometry material groups: [+X, -X, +Y, -Y, +Z, -Z]
  return [
    [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], // +X
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], // -X
    [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], // +Y
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], // -Y
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], // +Z
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], // -Z
  ];
};
const attachMesh = (e: pc.Entity, parts: { mesh: pc.Mesh; mat: pc.Material }[]) => {
  const instances = parts.map(({ mesh, mat }) => {
    const mi = new pc.MeshInstance(mesh, mat, e);
    mi.cull = false;
    return mi;
  });
  e.addComponent("render", { meshInstances: instances, castShadows: false, receiveShadows: false });
  return e;
};
const boxEntity = (device: pc.GraphicsDevice, name: string, w: number, h: number, d: number, mats: pc.Material | pc.Material[], ox = 0, oy = 0, oz = 0) => {
  const quads = boxQuads(w, h, d, ox, oy, oz);
  const e = new pc.Entity(name);
  if (!Array.isArray(mats)) {
    return attachMesh(e, [{ mesh: meshFromQuads(device, quads), mat: mats }]);
  }
  // group faces that share one material into a single mesh per material
  const byMat = new Map<pc.Material, [V3, V3, V3, V3][]>();
  quads.forEach((q, i) => {
    const mat = mats[i];
    const list = byMat.get(mat);
    if (list) list.push(q);
    else byMat.set(mat, [q]);
  });
  return attachMesh(
    e,
    Array.from(byMat.entries()).map(([mat, qs]) => ({ mesh: meshFromQuads(device, qs), mat })),
  );
};
const xyPlaneMesh = (device: pc.GraphicsDevice, w: number, h: number, oy = 0) => {
  const [x0, x1] = [-w / 2, w / 2];
  const [y0, y1] = [oy - h / 2, oy + h / 2];
  return meshFromQuads(device, [[[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]]]);
};
const sphereEntity = (device: pc.GraphicsDevice, name: string, radius: number, mat: pc.Material) => {
  const mesh = pc.Mesh.fromGeometry(device, new pc.SphereGeometry({ radius, latitudeBands: 16, longitudeBands: 24 }));
  return attachMesh(new pc.Entity(name), [{ mesh, mat }]);
};

/** An entity at `pos` whose +Z looks at a point of the room: +X is then the walker's right, +Y up. */
const faceEntity = (name: string, pos: V3, toward: UV) => {
  const e = new pc.Entity(name);
  e.setLocalPosition(pos[0], pos[1], pos[2]);
  const [tx, tz] = roomToWorld(toward.u, toward.v);
  e.setLocalEulerAngles(0, Math.atan2(tx - pos[0], tz - pos[2]) * RAD2DEG, 0);
  return e;
};

/** Unit quaternion rotating unit vector `from` onto unit vector `to` (matching THREE.Quaternion.setFromUnitVectors). */
const quatFromUnitVectors = (from: pc.Vec3, to: pc.Vec3) => {
  const r = from.dot(to) + 1;
  if (r < 1e-6) {
    if (Math.abs(from.x) > Math.abs(from.z)) return new pc.Quat(-from.y, from.x, 0, 0).normalize();
    return new pc.Quat(0, -from.z, from.y, 0).normalize();
  }
  const c = new pc.Vec3().cross(from, to);
  return new pc.Quat(c.x, c.y, c.z, r).normalize();
};

export type GfxEngine = {
  app: pc.AppBase;
  device: pc.GraphicsDevice;
};

export type Gfx = {
  update: (t: number) => void;
  setVisible: (v: boolean) => void;
  objects: pc.Entity[];
};

type Built = {
  objects: pc.Entity[];
  step: (s: number) => void;
  metrics: string;
};

/** What the builders share: the PlayCanvas engine, the project's look, and its colors already in the light of the place. */
type Ctx = {
  e: GfxEngine;
  cfg: GfxConfig;
  head: string; // canvas font shorthand up to the size, e.g. `800 $px "Gfx Head"`
  body: string;
  c: { plate: RGB; accent: RGB; ink: RGB; inkDim: RGB; steel: RGB; dark: RGB };
  seed: number;
};
const font = (spec: string, px: number) => spec.replace("$", String(Math.round(px)));
// Pre-populate the browser's GPU glyph atlas in a fixed order so large glyphs pack identically regardless of frame order.
const warmGlyphs = (spec: string, px: number, text: string) => {
  const s = Math.max(16, Math.ceil(px * 1.4));
  const cv = document.createElement("canvas");
  cv.width = s;
  cv.height = s;
  const g = cv.getContext("2d")!;
  g.font = font(spec, px);
  for (const ch of new Set([...text])) g.fillText(ch, 0, Math.round(px));
  g.getImageData(0, 0, 1, 1); // flushes Skia's deferred draw list onto the GPU atlas (1st readback stays GPU)
};

/** A plate with thickness: the drawn face toward +Z, steel edges, a dark back. Its origin is the middle of its LEFT edge. */
const plateBox = (x: Ctx, name: string, w: number, h: number, depth: number, tex: pc.Texture) => {
  const edge = basic(x.c.steel);
  const dark = basic(x.c.dark);
  return boxEntity(x.e.device, name, w, h, depth, [edge, edge, edge, dark, texMat(tex), dark], w / 2, 0, -depth / 2);
};
/** A dithered contact shadow lying on the ground under an object (sx by sz meters). */
const groundShadow = (x: Ctx, name: string, sx: number, sz: number) => {
  const { ctx, tex } = canvasTex(sx * 90, sz * 90, x.e.device);
  ctx.drawImage(stipple(ctx.canvas.width, ctx.canvas.height, x.seed + 5, 0.85), 0, 0);
  tex.magFilter = pc.FILTER_NEAREST;
  tex.upload();
  const [hx, hz] = [sx / 2, sz / 2];
  const mesh = meshFromQuads(x.e.device, [[[-hx, 0, hz], [hx, 0, hz], [hx, 0, -hz], [-hx, 0, -hz]]]);
  return attachMesh(new pc.Entity(name), [{ mesh, mat: cutout(tex, 0.02) }]);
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

// -------------------------------------------------------------------------------------------------------- sign
const makeSign = (x: Ctx, it: SignItem): Built => {
  const depth = 0.07;
  const W = Math.round(it.w * TPX);
  const H = Math.round(it.h * TPX);
  const face = canvasTex(W, H, x.e.device);
  const { base, finish } = faceOfPlate(x, W, H);
  const outer = faceEntity(`sign:${it.name}`, world(it.at.u, it.at.v, it.at.y), it.faceToward);
  const hinge = new pc.Entity("hinge");
  outer.addChild(hinge);
  const panel = plateBox(x, "panel", it.w, it.h, depth, face.tex);
  panel.setLocalPosition(-it.w / 2, -it.h / 2, 0);
  hinge.addChild(panel);
  const steel = basic(x.c.steel);
  const bar = boxEntity(x.e.device, "bar", it.w * 0.94, 0.06, 0.06, steel);
  bar.setLocalPosition(0, 0.02, -depth / 2);
  outer.addChild(bar);
  const rodLen = Math.max(0.05, it.hangTo - it.at.y);
  const rods = [-0.42, 0.42].map((k, idx) => {
    const r = boxEntity(x.e.device, `rod${idx}`, 0.045, 1, 0.045, steel);
    r.setLocalPosition(k * it.w, 0, -depth / 2);
    outer.addChild(r);
    return r;
  });
  x.e.app.root.addChild(outer);
  const letters = [...it.text];
  const c = face.ctx;
  const x0 = accentBar(x, c, H);
  const size = fit(c, x.head, it.text, H * 0.42, W - x0 - Math.round(H * 0.16));
  c.font = font(x.head, size);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  const baseY = Math.round(H / 2 + cap / 2);
  warmGlyphs(x.head, size, it.text);
  return {
    objects: [outer],
    metrics: `sign "${it.name}" ${it.w}x${it.h} m, capitals ${((cap / H) * it.h).toFixed(3)} m (${(cap / H).toFixed(3)} of the plate)`,
    step: (s) => {
      const st = signState(s, letters.length);
      rods.forEach((r) => {
        const L = Math.max(1e-4, st.rods * rodLen);
        r.enabled = st.rods > 0;
        r.setLocalScale(1, L, 1);
        const p = r.getLocalPosition();
        r.setLocalPosition(p.x, rodLen - L / 2, p.z); // they come down from the structure
      });
      bar.enabled = st.hung;
      hinge.enabled = st.hung;
      hinge.setLocalEulerAngles(st.angle * RAD2DEG, 0, 0);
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
      face.tex.upload();
    },
  };
};

// ------------------------------------------------------------------------------------------------------- label
const makeLabel = (x: Ctx, it: LabelItem): Built => {
  if (!it.anchor && !it.post) throw new Error(`src/gfxItems.ts: label "${it.name}" needs an anchor or a post`);
  const W = Math.round(it.w * TPX);
  const Hc = Math.round(it.h * TPX);
  const face = canvasTex(W, Hc, x.e.device);
  const { base, finish } = faceOfPlate(x, W, Hc);
  const holder = faceEntity(`label:${it.name}`, world(it.at.u, it.at.v, it.at.y), it.faceToward);
  const panel = plateBox(x, "panel", it.w, it.h, 0.05, face.tex);
  panel.setLocalPosition(-it.w / 2, 0, it.post ? 0.06 : 0); // on a post the plate sits on the front of it
  holder.addChild(panel);
  x.e.app.root.addChild(holder);
  // rod-mounted: a = the pin on the real object, b = where the rod meets the plate's edge.
  // post-mounted: a = the post's foot on the ground, b = its top behind the plate.
  const post = it.post;
  const aW = post ? world(it.at.u, it.at.v, post.floor) : world(it.anchor!.u, it.anchor!.v, it.anchor!.y);
  const a = new pc.Vec3(aW[0], aW[1], aW[2]);
  const b = post
    ? (() => {
        const bW = world(it.at.u, it.at.v, it.at.y + it.h * 0.42);
        return new pc.Vec3(bW[0], bW[1], bW[2]);
      })()
    : panel
        .getWorldTransform()
        .transformPoint(new pc.Vec3(it.w * (it.attach ?? 0.9), it.anchor!.y > it.at.y ? it.h / 2 : -it.h / 2, -0.025));
  const rodW = post ? 0.06 : 0.035;
  const steel = basic(x.c.steel);
  const rod = boxEntity(x.e.device, `label:${it.name}:rod`, rodW, 1, rodW, steel);
  const pin = post
    ? boxEntity(x.e.device, `label:${it.name}:base`, 0.42, 0.03, 0.42, steel) // a base plate
    : sphereEntity(x.e.device, `label:${it.name}:pin`, 0.1, basic(x.c.accent));
  pin.setLocalPosition(a.x, a.y + (post ? 0.015 : 0), a.z);
  x.e.app.root.addChild(rod);
  x.e.app.root.addChild(pin);
  const objects: pc.Entity[] = [holder, rod, pin];
  let shadow: pc.Entity | null = null;
  if (post) {
    shadow = groundShadow(x, `label:${it.name}:shadow`, 1.3, 1.3);
    shadow.setLocalPosition(a.x, a.y + 0.02, a.z);
    x.e.app.root.addChild(shadow);
    objects.push(shadow);
  }
  const up = new pc.Vec3(0, 1, 0);
  const c = face.ctx;
  const x0 = accentBar(x, c, Hc);
  const maxW = W - x0 - Math.round(Hc * 0.12);
  const s1 = fit(c, x.head, it.text, Hc * (it.sub ? 0.36 : 0.46), maxW);
  const s2 = it.sub ? fit(c, x.body, it.sub, Hc * 0.24, maxW) : 0;
  c.font = font(x.head, s1);
  const cap = c.measureText("H").actualBoundingBoxAscent;
  warmGlyphs(x.head, s1, it.text);
  if (it.sub) warmGlyphs(x.body, s2, it.sub);
  return {
    objects,
    metrics: `label "${it.name}" ${it.w}x${it.h} m, capitals ${((cap / Hc) * it.h).toFixed(3)} m (${(cap / Hc).toFixed(3)} of the plate)`,
    step: (s) => {
      const st = labelState(s);
      pin.enabled = st.pin > 0;
      const ps = Math.max(1e-3, st.pin);
      pin.setLocalScale(ps, ps, ps);
      if (shadow) shadow.enabled = st.pin > 0.5;
      rod.enabled = st.rod > 0;
      const end = new pc.Vec3().lerp(a, b, Math.max(1e-3, st.rod));
      const dir = new pc.Vec3().sub2(end, a);
      const len = dir.length();
      rod.setLocalPosition(a.x + dir.x * 0.5, a.y + dir.y * 0.5, a.z + dir.z * 0.5);
      rod.setLocalScale(1, Math.max(1e-3, len), 1);
      if (len > 1e-9) rod.setLocalRotation(quatFromUnitVectors(up, dir.mulScalar(1 / len)));
      panel.enabled = st.plate > 0;
      panel.setLocalScale(Math.max(1e-3, st.plate), 1, 1);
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
      face.tex.upload();
    },
  };
};

// --------------------------------------------------------------------------------------------------- dimension
const makeDimension = (x: Ctx, it: DimensionItem): Built => {
  const H = it.top - it.ground;
  if (!(H > 0.2)) throw new Error(`src/gfxItems.ts: dimension "${it.name}" has top ${it.top} not above ground ${it.ground}`);
  const root = faceEntity(`dim:${it.name}`, world(it.at.u, it.at.v, it.ground), it.faceToward);
  // the pole: a ranging rod in half-meter bands of the accent and off-white, grimy toward the ground
  const pw = 0.075;
  const bandPx = 120; // per meter
  const bc = canvasTex(48, H * bandPx, x.e.device);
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
    bc.tex.upload();
  }
  const front = texMat(bc.tex);
  const side = texMat(bc.tex, 0.62);
  const uvRepeat = new Float32Array([1, 1]);
  front.setParameter("uUvRepeat", uvRepeat);
  side.setParameter("uUvRepeat", uvRepeat);
  const steel = basic(x.c.steel);
  const pole = boxEntity(x.e.device, "pole", pw, 1, pw, [side, side, steel, steel, front, side]);
  const basePlate = boxEntity(x.e.device, "basePlate", 0.44, 0.03, 0.44, steel);
  basePlate.setLocalPosition(0, 0.015, 0);
  const shadow = groundShadow(x, "shadow", 1.5, 1.5);
  shadow.setLocalPosition(0, 0.02, 0);
  const topPlate = boxEntity(x.e.device, "topPlate", 0.5, 0.035, 0.3, steel);
  topPlate.setLocalPosition(0, H - 0.018, 0);
  const tick = Math.min(0.9, Math.max(0.3, H * 0.14));
  const tickMat = basic(x.c.accent);
  const foot = boxEntity(x.e.device, "foot", tick, 0.05, 0.05, tickMat);
  foot.setLocalPosition(0, 0.06, 0.03);
  const head = boxEntity(x.e.device, "head", tick, 0.05, 0.05, tickMat);
  head.setLocalPosition(0, H - 0.06, 0.03);
  // the value: a plate on two brackets off the pole, to the walker's right
  const P = dimensionPlate(it);
  const W = Math.round(P.w * TPX);
  const Hc = Math.round(P.h * TPX);
  const face = canvasTex(W, Hc, x.e.device);
  const { base, finish } = faceOfPlate(x, W, Hc);
  const holder = new pc.Entity("holder"); // grows from the pole's side
  holder.setLocalPosition(pw / 2 + 0.18, P.y, 0.05);
  holder.addChild(plateBox(x, "panel", P.w, P.h, 0.055, face.tex));
  const brackets = [0.3, -0.3].map((k, idx) => {
    const b = boxEntity(x.e.device, `bracket${idx}`, 0.5, 0.05, 0.03, steel);
    b.setLocalPosition(0.25, P.y + k * P.h, 0.0);
    return b;
  });
  for (const ch of [pole, basePlate, shadow, topPlate, foot, head, holder, ...brackets]) root.addChild(ch);
  x.e.app.root.addChild(root);
  const c = face.ctx;
  const big = Math.round(Hc * 0.5);
  c.font = font(x.head, big);
  const capShare = c.measureText("0").actualBoundingBoxAscent / Hc;
  warmGlyphs(x.head, big, "0123456789. m");
  if (it.feet) warmGlyphs(x.body, big * 0.52, "0123456789 ft");
  return {
    objects: [root],
    metrics: `dimension "${it.name}" ${H.toFixed(3)} m, plate ${P.w.toFixed(2)}x${P.h.toFixed(2)} m, figures ${(capShare * P.h).toFixed(3)} m (${capShare.toFixed(3)} of the plate)`,
    step: (s) => {
      const st = dimensionState(s, H);
      const L = Math.max(1e-4, st.line * H);
      pole.enabled = st.line > 0;
      pole.setLocalScale(1, L, 1);
      pole.setLocalPosition(0, L / 2, 0);
      uvRepeat[1] = L / H; // the bands stay where they are as the pole rises
      basePlate.enabled = st.foot > 0;
      shadow.enabled = st.foot > 0;
      const bs = Math.max(1e-3, Math.min(1, st.foot));
      basePlate.setLocalScale(bs, bs, bs);
      foot.enabled = st.foot > 0;
      foot.setLocalScale(Math.max(1e-3, st.foot), 1, 1);
      head.enabled = st.head > 0;
      topPlate.enabled = st.head > 0;
      head.setLocalScale(Math.max(1e-3, st.head), 1, 1);
      holder.enabled = st.plate > 0;
      holder.setLocalScale(Math.max(1e-3, st.plate), 1, 1);
      brackets.forEach((b) => {
        b.enabled = st.plate > 0;
        b.setLocalScale(Math.max(1e-3, st.plate), 1, 1);
        const bp = b.getLocalPosition();
        b.setLocalPosition(0.25 * st.plate, bp.y, bp.z);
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
      face.tex.upload();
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
  const { ctx, tex } = canvasTex(W, H, x.e.device);
  const g = x.cfg.textured ? grain(W, H, x.seed + 31, { fine: 0.12, blotch: 0.13, streaks: 14 }) : null;
  const root = faceEntity(`title:${it.name}`, world(it.at.u, it.at.v, it.base), it.faceToward);
  const planeMesh = xyPlaneMesh(x.e.device, wM, hM, hM / 2);
  const face = attachMesh(new pc.Entity("face"), [{ mesh: planeMesh, mat: cutout(tex) }]);
  // the letters' body: the same cut-out four times behind the face, dark, so the lettering has thickness from the side
  const bodyMat = cutout(tex, 0.2);
  const body = [0.25, 0.5, 0.75, 1].map((k, idx) => {
    const b = attachMesh(new pc.Entity(`body${idx}`), [{ mesh: planeMesh, mat: bodyMat }]);
    b.setLocalPosition(0, 0, -0.11 * k);
    return b;
  });
  const shadow = groundShadow(x, "shadow", wM + 0.8, 1.3);
  shadow.setLocalPosition(0, 0.03, 0.25);
  for (const ch of [...body, face, shadow]) root.addChild(ch);
  x.e.app.root.addChild(root);
  // the lines' baselines, top to bottom; the last one stands on the ground
  const lineAt = lines.map((_, k) => H - (lines.length - 1 - k) * (capPx + gapPx));
  const lift = (rgb: RGB, k: number) => rgb.map((v) => Math.min(1, v * k));
  warmGlyphs(x.head, size, it.lines.join(""));
  return {
    objects: [root],
    metrics: `title "${it.name}" ${wM.toFixed(2)}x${hM.toFixed(2)} m, lines ${widths.map((w) => (w / TPX).toFixed(2)).join(" and ")} m wide, capitals ${it.cap} m`,
    step: (s) => {
      const st = titleState(s, it);
      shadow.enabled = st[st.length - 1][0] > 0.5;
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
      tex.upload();
    },
  };
};

// ------------------------------------------------------------------------------------------------------- route
const ribbonVert = /* glsl */ `
attribute vec3 aPosition;
attribute vec3 aOffs;
attribute vec3 aData;
uniform mat4 matrix_model;
uniform mat4 matrix_viewProjection;
uniform float uArrow;
#if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
uniform mat4 matrix_view;
varying float vLinearDepth;
#endif
varying float vS;
varying float vX;
varying float vArrow;
void main(void) {
  vec3 p = aPosition + aOffs * mix(1.0, uArrow, aData.x);
  vec4 worldPos = matrix_model * vec4(p, 1.0);
  vArrow = aData.x;
  vS = aData.y;
  vX = aData.z;
  gl_Position = matrix_viewProjection * worldPos;
  #if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
  vLinearDepth = -(matrix_view * worldPos).z;
  #endif
}
`;
const ribbonFrag = /* glsl */ `
#include "sceneTexturesPS"
#if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
varying float vLinearDepth;
#endif
#ifdef PREPASS_PASS
#include "floatAsUintPS"
#endif
varying float vS;
varying float vX;
varying float vArrow;
uniform float uFlow;
uniform float uEvery;
uniform vec3 cBase;
uniform vec3 cLight;
uniform vec3 cEdge;
void main(void) {
  #ifdef PREPASS_PASS
  gl_FragColor = float2vec4(vLinearDepth);
  #else
  float ax = abs(vX);
  vec3 c = cBase;
  float fe = fwidth(ax) * 1.2 + 1e-4;
  if (vArrow < 0.5) {
    // chevrons pointing the way (toward larger s), running along with the flow
    float ph = fract((vS - uFlow + ax * 0.42) / uEvery);
    float fp = fwidth(vS) / uEvery * 1.2 + 1e-4;
    float band = smoothstep(0.0, fp, ph) * (1.0 - smoothstep(0.34, 0.34 + fp, ph));
    c = mix(c, cLight, band * (1.0 - smoothstep(0.74, 0.74 + fe, ax)));
    c = mix(c, cEdge, smoothstep(0.86, 0.86 + fe, ax));
  } else {
    c = mix(c, cEdge, smoothstep(0.8, 0.8 + fe, ax));
  }
  gl_FragColor = vec4(c, 1.0);
  #ifdef SCENE_TEXTURE_DEPTH
  writeSceneTextureDepth(vLinearDepth, 1.0);
  #endif
  #endif
}
`;
const ribbonDesc: ShaderDesc = {
  uniqueName: "GfxRouteRibbon",
  attributes: {
    aPosition: pc.SEMANTIC_POSITION,
    aOffs: pc.SEMANTIC_NORMAL,
    aData: pc.SEMANTIC_TEXCOORD0,
  },
  vertexGLSL: ribbonVert,
  fragmentGLSL: ribbonFrag,
};

const makeRoute = (x: Ctx, it: RouteItem): Built => {
  const R = routeDefaults(it);
  const step = 0.1;
  // across the line, in the world
  const [fx, fz] = roomToWorld(it.from.u, it.from.v);
  const [tx, tz] = roomToWorld(it.to.u, it.to.v);
  const dLen = Math.hypot(tx - fx, tz - fz) || 1;
  const alongX = (tx - fx) / dLen;
  const alongZ = (tz - fz) / dLen;
  const sideX = -alongZ;
  const sideZ = alongX;
  const pos: number[] = [];
  const offs: number[] = [];
  const data: number[] = [];
  const sections: number[] = []; // s of each section, in order
  const section = (s: number, half: number, isArrow: boolean) => {
    const p = world(...routeUV(it, s), routeGround(it, s, { fitted: false }) + R.lift);
    for (const k of [-1, 1]) {
      pos.push(...p);
      offs.push(sideX * half * k, 0, sideZ * half * k);
      data.push(isArrow ? 1 : 0, s, k);
    }
    sections.push(s);
  };
  for (let s = R.s0; s < R.s1 - 1e-6; s += step) section(s, R.width / 2, false);
  section(R.s1, R.width / 2, false);
  const n = Math.max(1, Math.round(R.arrowLen / step));
  for (let i = 0; i <= n; i++) section(R.s1 + (R.arrowLen * i) / n, (R.arrowW / 2) * (1 - i / n) + 1e-3, true);
  const idx: number[] = [];
  for (let i = 0; i + 1 < sections.length; i++) {
    const a = 2 * i;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const mesh = new pc.Mesh(x.e.device);
  mesh.setPositions(pos);
  mesh.setVertexStream(pc.SEMANTIC_NORMAL, offs, 3);
  mesh.setVertexStream(pc.SEMANTIC_TEXCOORD0, data, 3);
  mesh.setIndices(idx);
  mesh.update();
  const mat = new pc.ShaderMaterial(ribbonDesc);
  mat.blendType = pc.BLEND_NONE;
  mat.depthWrite = true;
  mat.depthTest = true;
  mat.sceneTexturesWrite = true;
  mat.cull = pc.CULLFACE_NONE;
  mat.setParameter("uArrow", 0);
  mat.setParameter("uFlow", 0);
  mat.setParameter("uEvery", R.chevronEvery);
  mat.setParameter("cBase", rgb3(x.c.accent));
  mat.setParameter("cLight", rgb3(x.c.accent.map((v) => v + (1 - v) * 0.62))); // the chevrons: the accent lifted toward white
  mat.setParameter("cEdge", rgb3(x.c.ink));
  mat.update();
  const entity = attachMesh(new pc.Entity(`route:${it.name}`), [{ mesh, mat }]);
  x.e.app.root.addChild(entity);
  return {
    objects: [entity],
    metrics: `route "${it.name}" ${R.len.toFixed(1)} m, ribbon ${R.width} m wide from ${R.s0} m, arrowhead ${R.arrowLen.toFixed(1)} m`,
    step: (s) => {
      const st = routeState(s, it);
      // sections up to the head (0.1 m steps: the last one moves no further than its own place)
      let k = 0;
      while (k + 1 < sections.length && sections[k + 1] <= st.head + 1e-6) k++;
      entity.enabled = s > 0 && k >= 1;
      mesh.primitive[pc.RENDERSTYLE_SOLID].count = k * 6;
      mat.setParameter("uArrow", st.arrow);
      mat.setParameter("uFlow", st.flow);
    },
  };
};

// ------------------------------------------------------------------------------------------------- all of them
/**
 * The graphics' fonts, loaded here so that every engine draws the same glyphs: the latin file of each Google Fonts
 * family named in cfg.fonts, registered under a name of its own. A fallback font would be baked into the textures
 * without a word (document.fonts.check is true for a family nobody has loaded), so anything short of a loaded face
 * stops the render ([gfx-font]).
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
  const cssUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${weight}&display=block`;
  let text: string;
  try {
    const r = await fetch(cssUrl);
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

const tickerKit = { basic, attachMesh, boxEntity, xyPlaneMesh };

const build = (x: Ctx, it: GfxItem): Built => {
  if (it.kind === "ticker") return makeTicker(x.e, it, matched(1, x.cfg.light), tickerKit);
  if (it.kind === "sign") return makeSign(x, it);
  if (it.kind === "label") return makeLabel(x, it);
  if (it.kind === "dimension") return makeDimension(x, it);
  if (it.kind === "title") return makeTitle(x, it);
  if (it.kind === "route") return makeRoute(x, it);
  const bad = it as { kind: string; name: string };
  throw new Error(`src/pc/gfxPc.ts: graphics kind "${bad.kind}" ("${bad.name}") is not implemented in the PlayCanvas adapter yet`);
};

/** Builds the project's items into the PlayCanvas scene (once per page; src/gfxItems.ts is the list). */
export const buildGfx = async (e: GfxEngine, authored: GfxConfig, camera: FilmCam): Promise<Gfx> => {
  const cfg = resolveGfx(authored, camera);
  const F = cfg.fonts;
  await loadFont("Gfx Head", F.head, F.headWeight);
  await loadFont("Gfx Body", F.body, F.bodyWeight);
  console.log(`[gfx] fonts loaded: ${F.head} ${F.headWeight}, ${F.body} ${F.bodyWeight}`);
  const head = `${F.headWeight} $px "Gfx Head"`;
  const body = `${F.bodyWeight} $px "Gfx Body"`;
  const m = (col: RGB | number) => matched(col, cfg.light);
  const C = cfg.colors;
  const c = { plate: m(hex(C.plate)), accent: m(hex(C.accent)), ink: m(hex(C.ink)), inkDim: m(hex(C.inkDim)), steel: m(STEEL), dark: m([0.05, 0.052, 0.056]) };
  const built = cfg.items.map((it, i) => ({ it, b: build({ e, cfg, head, body, c, seed: itemSeed(cfg.project ?? "", it, i) }, it) }));
  // one line per item in the render log: the text's measured size (scripts/export-gfx.mts estimates it)
  for (const { b } of built) console.log(`gfx-metrics ${b.metrics}`);
  const objects = built.flatMap(({ b }) => b.objects);
  let on = true;
  return {
    objects,
    setVisible: (v) => {
      on = v;
      if (!v) for (const o of objects) o.enabled = false;
    },
    update: (t) => {
      for (const { it, b } of built) {
        const show = on && t >= it.t0 && (it.until === undefined || t < it.until);
        for (const o of b.objects) o.enabled = show;
        if (show) b.step(t - it.t0);
      }
    },
  };
};

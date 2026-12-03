/**
 * An LED ticker (a "zipper" sign) standing in the scan for the PlayCanvas adapter: one kind of src/gfxPlan.ts item,
 * built here for src/pc/gfxPc.ts. A long dot-matrix band between two points of the room frame, in a steel housing
 * with a sun shade, and optional rods up to a structure overhead. Opaque PlayCanvas meshes that write depth, drawn
 * before the splats ([gfx-depth]), so every real thing between the lens and the band passes in front of it.
 *
 * The display is a raw unlit shader: one LED per cell, lit from a message bitmap (5x7 dot-matrix capitals at double
 * width, and "bullets", single characters on a coloured disc), stepping one column at a time as hardware does.
 * Per-LED brightness varies, a few LEDs are dead or weak, modules differ a little and show their seams. Far away,
 * where an LED is smaller than a pixel, the dots give way to the message's local average ([gfx-led]). It powers on
 * module by module from its left end, each with a flicker. Everything is a closed-form function of the film's time
 * ([pure-time]). The LEDs are lights: their colour is not pulled toward the light of the place; the housing's is.
 */
import * as pc from "playcanvas";
import { messageCells, TICKER_POWER, tickerFrame, type RGB, type TickerItem } from "../gfxPlan.ts";
import type { GfxEngine } from "./gfxPc.ts";

const RAD2DEG = 180 / Math.PI;

// The LED shader mirrors src/gfxTicker.ts in PlayCanvas's GLSL dialect (font, cells and power-on timing live in
// src/gfxPlan.ts): change both shaders together.
const tickerVert = /* glsl */ `
attribute vec3 aPosition;
attribute vec2 aUv0;
varying vec2 vUv;
uniform mat4 matrix_model;
uniform mat4 matrix_viewProjection;
#if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
uniform mat4 matrix_view;
varying float vLinearDepth;
#endif
void main(void) {
  vec4 worldPos = matrix_model * vec4(aPosition, 1.0);
  gl_Position = matrix_viewProjection * worldPos;
  vUv = aUv0;
  #if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
  vLinearDepth = -(matrix_view * worldPos).z;
  #endif
}
`;
const tickerFrag = /* glsl */ `
#include "sceneTexturesPS"
#if defined(PREPASS_PASS) || defined(SCENE_TEXTURE_DEPTH)
varying float vLinearDepth;
#endif
#ifdef PREPASS_PASS
#include "floatAsUintPS"
#endif
precision highp float;
varying vec2 vUv;
uniform sampler2D tMsg;    // nearest: one texel per LED
uniform sampler2D tMsgAvg; // the same, filtered: what the band shows where LEDs are smaller than a pixel
uniform float cols, rows, msgCols, module, nModules;
uniform float scrollCols; // whole columns scrolled so far
uniform float uTime;      // seconds since the item's t0
uniform vec3 uPower;      // first module on at, seconds for the rest to follow, flicker
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
void main(void) {
  #ifdef PREPASS_PASS
  gl_FragColor = float2vec4(vLinearDepth);
  #else
  vec2 g = vec2(vUv.x * cols, vUv.y * rows);
  vec2 cell = floor(g);
  vec2 f = fract(g) - 0.5;
  // modules, counted from the left end as the viewer reads it: each comes on in turn, with a flicker
  float mi = floor(cell.x / module);
  float onT = uPower.x + uPower.y * mi / max(1.0, nModules - 1.0);
  float since = uTime - onT;
  float on = step(0.0, since);
  if (since >= 0.0 && since < uPower.z) on *= step(0.45, hash(vec2(mi, floor(uTime * 30.0))));
  float modGain = 0.86 + 0.14 * hash(vec2(mi, 7.0));
  // the message steps by whole LEDs, right to left
  float mc = mod(cell.x + scrollCols, msgCols);
  vec4 m = texture2D(tMsg, vec2((mc + 0.5) / msgCols, (cell.y + 0.5) / rows));
  float var = 0.8 + 0.2 * hash(cell);
  float dead = step(0.004, hash(cell + 31.7));
  float weak = mix(0.35, 1.0, step(0.012, hash(cell + 77.1)));
  float lit = m.a * on * var * dead * weak * modGain;
  float d = length(f);
  float core = smoothstep(0.43, 0.27, d);
  float halo = exp(-d * d * 9.0);
  vec3 led = m.rgb * lit * (core + halo * 0.28);
  // an unlit LED is a dark lens in a black face; module seams are a hair darker
  vec3 face = vec3(0.022, 0.022, 0.024) + vec3(0.03, 0.02, 0.014) * core;
  float seam = step(fract(cell.x / module) * module, 0.5) * step(f.x, -0.38);
  face *= 1.0 - 0.6 * seam;
  vec3 dotted = face + led;
  // where LEDs are smaller than a pixel: the local average of what is lit (about a third of each cell is lens)
  vec2 fw = fwidth(g);
  float k = clamp((max(fw.x, fw.y) - 0.45) / 0.5, 0.0, 1.0);
  vec4 a = texture2D(tMsgAvg, vec2((g.x + scrollCols) / msgCols, g.y / rows));
  vec3 avg = vec3(0.03, 0.026, 0.024) + a.rgb * a.a * on * modGain * 0.5;
  gl_FragColor = vec4(mix(dotted, avg, k), 1.0);
  #ifdef SCENE_TEXTURE_DEPTH
  writeSceneTextureDepth(vLinearDepth, 1.0);
  #endif
  #endif
}
`;

type ShaderDesc = NonNullable<ConstructorParameters<typeof pc.ShaderMaterial>[0]>;
const tickerDesc: ShaderDesc = {
  uniqueName: "GfxTickerLed",
  attributes: { aPosition: pc.SEMANTIC_POSITION, aUv0: pc.SEMANTIC_TEXCOORD0 },
  vertexGLSL: tickerVert,
  fragmentGLSL: tickerFrag,
};

export type TickerKit = {
  basic: (rgb: RGB | number) => pc.ShaderMaterial;
  attachMesh: (e: pc.Entity, parts: { mesh: pc.Mesh; mat: pc.Material }[]) => pc.Entity;
  boxEntity: (device: pc.GraphicsDevice, name: string, w: number, h: number, d: number, mats: pc.Material | pc.Material[], ox?: number, oy?: number, oz?: number) => pc.Entity;
  xyPlaneMesh: (device: pc.GraphicsDevice, w: number, h: number, oy?: number) => pc.Mesh;
};

/** Builds the ticker into the PlayCanvas scene. `steelGain` is the light of the place (src/gfxItems.ts `light`) on its housing. */
export const makeTicker = (e: GfxEngine, it: TickerItem, steelGain: RGB, kit: TickerKit) => {
  const F = tickerFrame(it);
  const { data, W, rows } = messageCells(it);
  const mk = (name: string, mips: boolean) =>
    new pc.Texture(e.device, {
      name,
      width: W,
      height: rows,
      format: pc.PIXELFORMAT_RGBA8, // raw values, matching the splats
      mipmaps: mips,
      flipY: false, // data row 0 is already the bottom row
      minFilter: mips ? pc.FILTER_LINEAR_MIPMAP_LINEAR : pc.FILTER_NEAREST,
      magFilter: mips ? pc.FILTER_LINEAR : pc.FILTER_NEAREST,
      addressU: pc.ADDRESS_REPEAT,
      addressV: pc.ADDRESS_CLAMP_TO_EDGE,
      levels: [data],
    });
  const root = new pc.Entity(`ticker:${it.name}`);
  root.setLocalPosition(F.centre[0], F.centre[1], F.centre[2]);
  // +X = F.right = [nz, 0, -nx], +Y = (0, 1, 0), +Z = F.normal = [nx, 0, nz]
  root.setLocalEulerAngles(0, Math.atan2(F.normal[0], F.normal[2]) * RAD2DEG, 0);
  const module = it.module ?? 32;
  const mat = new pc.ShaderMaterial(tickerDesc);
  mat.blendType = pc.BLEND_NONE;
  mat.depthWrite = true;
  mat.depthTest = true;
  mat.sceneTexturesWrite = true;
  mat.cull = pc.CULLFACE_BACK;
  mat.setParameter("tMsg", mk(`tickerMsg:${it.name}`, false));
  mat.setParameter("tMsgAvg", mk(`tickerAvg:${it.name}`, true));
  mat.setParameter("cols", F.cols);
  mat.setParameter("rows", rows);
  mat.setParameter("msgCols", W);
  mat.setParameter("module", module);
  mat.setParameter("nModules", Math.ceil(F.cols / module));
  mat.setParameter("scrollCols", 0);
  mat.setParameter("uTime", 0);
  mat.setParameter("uPower", new Float32Array([TICKER_POWER.t0, TICKER_POWER.span, TICKER_POWER.flicker]));
  mat.update();
  const steel = (v: number) => kit.basic([v * steelGain[0], v * 1.02 * steelGain[1], v * 1.04 * steelGain[2]]);
  const depth = 0.16;
  const rim = 0.07;
  // the housing: lighter on top (the sky's side), dark underneath
  const side = steel(0.05);
  const housing = kit.boxEntity(e.device, "housing", F.w + 2 * rim, F.h + 2 * rim, depth, [side, side, steel(0.11), steel(0.025), steel(0.04), steel(0.035)]);
  housing.setLocalPosition(0, 0, -depth / 2 - 0.004);
  const face = kit.attachMesh(new pc.Entity("face"), [{ mesh: kit.xyPlaneMesh(e.device, F.w, F.h, 0), mat }]);
  // a sun shade along the top edge, as outdoor displays carry
  const shade = kit.boxEntity(e.device, "shade", F.w + 2 * rim, 0.03, 0.14, steel(0.07));
  shade.setLocalPosition(0, F.h / 2 + rim + 0.015, 0.05);
  root.addChild(housing);
  root.addChild(face);
  root.addChild(shade);
  // rods up to what it hangs from, where that height was measured
  if (it.rods) {
    const topY = F.h / 2 + rim;
    const L = it.rods.toY - (it.y + topY);
    if (!(L > 0)) throw new Error(`src/gfxItems.ts: ticker "${it.name}" rods.toY ${it.rods.toY} is not above its housing`);
    const every = Math.max(0.5, it.rods.every);
    const n = Math.max(2, Math.floor(F.w / every) + 1);
    const rodMat = steel(0.1);
    for (let k = 0; k < n; k++) {
      const rod = kit.boxEntity(e.device, `rod${k}`, 0.035, L, 0.035, rodMat);
      rod.setLocalPosition(-F.w / 2 + 0.15 + ((F.w - 0.3) * k) / (n - 1), topY + L / 2, -depth / 2);
      root.addChild(rod);
    }
  }
  e.app.root.addChild(root);
  const scroll = it.scroll ?? 20;
  return {
    objects: [root],
    metrics: `ticker "${it.name}" ${F.w.toFixed(2)}x${F.h.toFixed(2)} m, ${F.cols}x${rows} LEDs at ${(F.pitch * 1000).toFixed(0)} mm, message ${W} columns (${(W / scroll).toFixed(1)} s a pass), capitals ${(7 * F.pitch).toFixed(3)} m`,
    step: (s: number) => {
      mat.setParameter("uTime", s);
      mat.setParameter("scrollCols", Math.floor(scroll * Math.max(0, s))); // whole LEDs, as hardware steps
    },
  };
};

/**
 * An LED ticker (a "zipper" sign) standing in the scan: one kind of src/gfxPlan.ts item, built here for src/gfx.ts.
 * A long dot-matrix band between two points of the room frame, in a steel housing with a sun shade, and optional
 * rods up to a structure overhead. Opaque three.js objects that write depth, drawn before the splats ([gfx-depth]),
 * so every real thing between the lens and the band passes in front of it.
 *
 * The display is a shader: one LED per cell, lit from a message bitmap (5x7 dot-matrix capitals at double width,
 * and "bullets", single characters on a coloured disc), stepping one column at a time as hardware does. Per-LED
 * brightness varies, a few LEDs are dead or weak, modules differ a little and show their seams. Far away, where an
 * LED is smaller than a pixel, the dots give way to the message's local average ([gfx-led]). It powers on module
 * by module from its left end, each with a flicker. Everything is a closed-form function of the film's time
 * ([pure-time]). The LEDs are lights: their colour is not pulled toward the light of the place; the housing's is.
 */
import * as THREE from "three";
import type { Engine } from "./phone.ts";
import { messageCells, TICKER_POWER, tickerFrame, type RGB, type TickerItem } from "./gfxPlan.ts";

// The LED shader has a PlayCanvas counterpart in src/pc/gfxTickerPc.ts (different GLSL dialects): change both together.
const vert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const frag = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tMsg;    // nearest: one texel per LED
uniform sampler2D tMsgAvg; // the same, filtered: what the band shows where LEDs are smaller than a pixel
uniform float cols, rows, msgCols, module, nModules;
uniform float scrollCols; // whole columns scrolled so far
uniform float uTime;      // seconds since the item's t0
uniform vec3 uPower;      // first module on at, seconds for the rest to follow, flicker
layout(location = 0) out highp vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
void main() {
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
  vec4 m = texture(tMsg, vec2((mc + 0.5) / msgCols, (cell.y + 0.5) / rows));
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
  vec4 a = texture(tMsgAvg, vec2((g.x + scrollCols) / msgCols, g.y / rows));
  vec3 avg = vec3(0.03, 0.026, 0.024) + a.rgb * a.a * on * modGain * 0.5;
  outColor = vec4(mix(dotted, avg, k), 1.0);
}
`;

/** Builds the ticker into the engine's scene. `steelGain` is the light of the place (src/gfxItems.ts `light`) on its housing. */
export const makeTicker = (e: Engine, it: TickerItem, steelGain: RGB) => {
  const F = tickerFrame(it);
  const { data, W, rows } = messageCells(it);
  const mk = (filter: THREE.MagnificationTextureFilter, mips: boolean) => {
    const tex = new THREE.DataTexture(data, W, rows, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.magFilter = filter;
    tex.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    tex.generateMipmaps = mips;
    tex.needsUpdate = true;
    return tex;
  };
  const root = new THREE.Group();
  root.position.set(...F.centre);
  const X = new THREE.Vector3(...F.right);
  const Y = new THREE.Vector3(0, 1, 0);
  const Z = new THREE.Vector3(...F.normal); // the face looks this way
  root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
  const module = it.module ?? 32;
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: vert,
    fragmentShader: frag,
    toneMapped: false,
    uniforms: {
      tMsg: { value: mk(THREE.NearestFilter, false) },
      tMsgAvg: { value: mk(THREE.LinearFilter, true) },
      cols: { value: F.cols },
      rows: { value: rows },
      msgCols: { value: W },
      module: { value: module },
      nModules: { value: Math.ceil(F.cols / module) },
      scrollCols: { value: 0 },
      uTime: { value: 0 },
      uPower: { value: new THREE.Vector3(TICKER_POWER.t0, TICKER_POWER.span, TICKER_POWER.flicker) },
    },
  });
  const steel = (v: number) => {
    const m = new THREE.MeshBasicMaterial({ toneMapped: false });
    m.color.setRGB(v * steelGain[0], v * 1.02 * steelGain[1], v * 1.04 * steelGain[2], THREE.NoColorSpace);
    return m;
  };
  const depth = 0.16;
  const rim = 0.07;
  // the housing: lighter on top (the sky's side), dark underneath
  const housing = new THREE.Mesh(new THREE.BoxGeometry(F.w + 2 * rim, F.h + 2 * rim, depth), [steel(0.05), steel(0.05), steel(0.11), steel(0.025), steel(0.04), steel(0.035)]);
  housing.position.set(0, 0, -depth / 2 - 0.004);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(F.w, F.h), mat);
  // a sun shade along the top edge, as outdoor displays carry
  const shade = new THREE.Mesh(new THREE.BoxGeometry(F.w + 2 * rim, 0.03, 0.14), steel(0.07));
  shade.position.set(0, F.h / 2 + rim + 0.015, 0.05);
  root.add(housing, face, shade);
  // rods up to what it hangs from, where that height was measured
  if (it.rods) {
    const topY = F.h / 2 + rim;
    const L = it.rods.toY - (it.y + topY);
    if (!(L > 0)) throw new Error(`src/gfxItems.ts: ticker "${it.name}" rods.toY ${it.rods.toY} is not above its housing`);
    const every = Math.max(0.5, it.rods.every);
    const n = Math.max(2, Math.floor(F.w / every) + 1);
    for (let k = 0; k < n; k++) {
      const rod = new THREE.Mesh(new THREE.BoxGeometry(0.035, L, 0.035), steel(0.1));
      rod.position.set(-F.w / 2 + 0.15 + ((F.w - 0.3) * k) / (n - 1), topY + L / 2, -depth / 2);
      root.add(rod);
    }
  }
  e.scene.add(root);
  const scroll = it.scroll ?? 20;
  return {
    objects: [root] as THREE.Object3D[],
    metrics: `ticker "${it.name}" ${F.w.toFixed(2)}x${F.h.toFixed(2)} m, ${F.cols}x${rows} LEDs at ${(F.pitch * 1000).toFixed(0)} mm, message ${W} columns (${(W / scroll).toFixed(1)} s a pass), capitals ${(7 * F.pitch).toFixed(3)} m`,
    step: (s: number) => {
      mat.uniforms.uTime.value = s;
      mat.uniforms.scrollCols.value = Math.floor(scroll * Math.max(0, s)); // whole LEDs, as hardware steps
    },
  };
};

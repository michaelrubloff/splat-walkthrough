/**
 * An LED ticker (a "zipper" sign) standing in the scan: one kind of src/gfxPlan.ts item, built here for src/gfx.ts.
 * A long dot-matrix band between two points of the room frame, in a steel housing with a sun shade, and optional
 * rods up to a structure overhead. Opaque three.js objects that write depth, drawn before the splats ([gfx-depth]),
 * so every real thing between the lens and the band passes in front of it.
 *
 * The display is a shader: one LED per cell, lit from a message bitmap (5x7 dot-matrix capitals at double width,
 * and "bullets", single characters on a colored disc), stepping one column at a time as hardware does. Per-LED
 * brightness varies, a few LEDs are dead or weak, modules differ a little and show their seams. Far away, where an
 * LED is smaller than a pixel, the dots give way to the message's local average ([gfx-led]). It powers on module
 * by module from its left end, each with a flicker. Everything is a closed-form function of the film's time
 * ([pure-time]). The LEDs are lights: their color is not pulled toward the light of the place; the housing's is.
 */
import * as THREE from "three/webgpu";
import {
  Fn,
  clamp,
  dot,
  exp,
  floor,
  fract,
  fwidth,
  length,
  max,
  mix,
  mod,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { Engine } from "./phone.ts";
import type { FitMaterialFactory } from "./fitLight.ts";
import { deadMask } from "./gfxTreat.ts";
import { messageCells, TICKER_POWER, tickerFrame, type RGB, type TickerItem } from "./gfxPlan.ts";

export const createTickerTextures = (data: Uint8Array, width: number, rows: number) => {
  const mk = (filter: THREE.MagnificationTextureFilter, mips: boolean) => {
    const tex = new THREE.DataTexture(data, width, rows, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.premultiplyAlpha = false;
    tex.flipY = false; // messageCells stores texture row 0 as the bottom row
    tex.wrapS = THREE.RepeatWrapping;
    tex.magFilter = filter;
    tex.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    tex.generateMipmaps = mips;
    tex.needsUpdate = true;
    return tex;
  };
  return {
    tMsg: mk(THREE.NearestFilter, false),
    tMsgAvg: mk(THREE.LinearFilter, true),
  };
};

// The LED shader has a PlayCanvas counterpart in src/pc/gfxTickerPc.ts: change both together.
export const createTickerMaterial = (o: {
  tMsg: THREE.Texture;
  tMsgAvg: THREE.Texture;
  cols: number;
  rows: number;
  msgCols: number;
  module: number;
  nModules: number;
  power?: { t0: number; span: number; flicker: number };
}, fitted?: FitMaterialFactory, deadBulbSeed?: number) => {
  const power = o.power ?? TICKER_POWER;
  // One texel per physical LED. Scrolling changes the message, never the broken bulbs.
  let bulbMask: THREE.DataTexture | undefined;
  if (deadBulbSeed !== undefined) {
    const data = Uint8Array.from(deadMask(deadBulbSeed, o.cols * o.rows), off => off ? 0 : 255);
    bulbMask = new THREE.DataTexture(data, o.cols, o.rows, THREE.RedFormat);
    bulbMask.generateMipmaps = true;
    bulbMask.minFilter = THREE.LinearMipmapLinearFilter;
    bulbMask.magFilter = THREE.NearestFilter;
    bulbMask.needsUpdate = true;
  }
  const uniforms = {
    tMsg: texture(o.tMsg), // nearest: one texel per LED
    tMsgAvg: texture(o.tMsgAvg), // the same, filtered: what the band shows where LEDs are smaller than a pixel
    cols: uniform(o.cols),
    rows: uniform(o.rows),
    msgCols: uniform(o.msgCols),
    module: uniform(o.module),
    nModules: uniform(o.nModules),
    scrollCols: uniform(0), // whole columns scrolled so far
    uTime: uniform(0), // seconds since the item's t0
    uPower: uniform(new THREE.Vector3(power.t0, power.span, power.flicker)), // first module on at, seconds for the rest to follow, flicker
  };
  uniforms.tMsg.updateMatrix = false;
  uniforms.tMsgAvg.updateMatrix = false;
  const sampleRaw = (texNode: typeof uniforms.tMsg, uvNode: THREE.Node<"vec2">) => {
    const node = texNode.sample(uvNode);
    node.updateMatrix = false;
    return node;
  };
  // frag hash(vec2): per-LED and per-module pseudo-random value in [0, 1)
  const hash = (p: THREE.Node<"vec2">) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));

  // vert passes geometry uv; frag draws the LED matrix, power-on flicker, module seams, and far average
  const display = (part: "face" | "emission" | "both") => Fn(() => {
    const vUv = uv();
    const g = vec2(vUv.x.mul(uniforms.cols), vUv.y.mul(uniforms.rows));
    const cell = floor(g);
    const f = fract(g).sub(0.5);
    // frag power-on: modules counted from the left end as the viewer reads it, each with a flicker
    const mi = floor(cell.x.div(uniforms.module));
    const onT = uniforms.uPower.x.add(uniforms.uPower.y.mul(mi).div(max(1, uniforms.nModules.sub(1))));
    const since = uniforms.uTime.sub(onT);
    const flickering = since.greaterThanEqual(0).and(since.lessThan(uniforms.uPower.z));
    const flicker = step(0.45, hash(vec2(mi, floor(uniforms.uTime.mul(30)))));
    const on = flickering.select(flicker, step(0, since));
    const modGain = hash(vec2(mi, 7)).mul(0.14).add(0.86);
    // frag LED cells: message steps by whole LEDs, right to left, with variation and dead or weak LEDs
    const mc = mod(cell.x.add(uniforms.scrollCols), uniforms.msgCols);
    const m = sampleRaw(
      uniforms.tMsg,
      vec2(mc.add(0.5).div(uniforms.msgCols), cell.y.add(0.5).div(uniforms.rows)),
    );
    const ledVar = hash(cell).mul(0.2).add(0.8);
    const dead = bulbMask ? 1 : step(0.004, hash(cell.add(31.7)));
    const weak = mix(0.35, 1, step(0.012, hash(cell.add(77.1))));
    const lit = m.a.mul(on).mul(ledVar).mul(dead).mul(weak).mul(modGain);
    const d = length(f);
    // smoothstep(0.43, 0.27, d) rewritten with ascending edges for WGSL validity
    const core = smoothstep(0.27, 0.43, d).oneMinus();
    const halo = exp(d.mul(d).mul(-9));
    const led = m.rgb.mul(lit).mul(core.add(halo.mul(0.28)));
    // frag housing face and module seams: an unlit LED is a dark lens in a black face; seams are a hair darker
    const baseFace = vec3(0.022, 0.022, 0.024).add(vec3(0.03, 0.02, 0.014).mul(core));
    const seam = step(fract(cell.x.div(uniforms.module)).mul(uniforms.module), 0.5).mul(step(f.x, -0.38));
    const face = baseFace.mul(seam.mul(0.6).oneMinus());
    const dotted = face.add(led);
    // frag far average: where LEDs are smaller than a pixel, blend to the filtered local average
    const fw = fwidth(g);
    const k = clamp(max(fw.x, fw.y).sub(0.45).div(0.5), 0, 1);
    const a = sampleRaw(
      uniforms.tMsgAvg,
      vec2(g.x.add(uniforms.scrollCols).div(uniforms.msgCols), g.y.div(uniforms.rows)),
    );
    const avg = vec3(0.03, 0.026, 0.024).add(a.rgb.mul(a.a).mul(on).mul(modGain).mul(0.5));
    if (part === "face") return vec4(mix(face, vec3(0.03, 0.026, 0.024), k), 1);
    if (part === "emission") {
      const emission = mix(led, a.rgb.mul(a.a).mul(on).mul(modGain).mul(0.5), k);
      return vec4(bulbMask ? emission.mul(texture(bulbMask, vUv).r) : emission, 1);
    }
    return vec4(mix(dotted, avg, k), 1);
  })();
  const material = fitted ? fitted({ color: [1, 1, 1], albedoNode: display("face").rgb,
    emissionNode: display("emission").rgb, elementMask: true, roughness: 0.8, metalness: 0 }) : new THREE.NodeMaterial();
  if (!fitted) material.fragmentNode = display("both");
  if (bulbMask) material.addEventListener("dispose", () => bulbMask.dispose());
  material.toneMapped = false;
  material.fog = false;
  return { material, uniforms };
};

/** Builds the ticker into the engine's scene. `steelGain` is the light of the place (src/gfxItems.ts `light`) on its housing. */
export const makeTicker = (e: Engine, it: TickerItem, steelGain: RGB, fitted?: FitMaterialFactory, deadBulbSeed?: number) => {
  const F = tickerFrame(it);
  const { data, W, rows } = messageCells(it);
  const { tMsg, tMsgAvg } = createTickerTextures(data, W, rows);
  const root = new THREE.Group();
  root.position.set(...F.center);
  const X = new THREE.Vector3(...F.right);
  const Y = new THREE.Vector3(0, 1, 0);
  const Z = new THREE.Vector3(...F.normal); // the face looks this way
  root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
  const module = it.module ?? 32;
  const { material: mat, uniforms } = createTickerMaterial({
    tMsg,
    tMsgAvg,
    cols: F.cols,
    rows,
    msgCols: W,
    module,
    nModules: Math.ceil(F.cols / module),
  }, fitted, deadBulbSeed);
  const steel = (v: number) => {
    if (fitted) return fitted({ color: [v, v * 1.02, v * 1.04], roughness: 0.65, metalness: 0.6 });
    const m = new THREE.MeshBasicNodeMaterial({ toneMapped: false, fog: false });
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
      uniforms.uTime.value = s;
      uniforms.scrollCols.value = Math.floor(scroll * Math.max(0, s)); // whole LEDs, as hardware steps
    },
  };
};

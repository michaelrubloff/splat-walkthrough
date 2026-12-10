/**
 * LED tickers. `classic` is the original amber band (src/gfxTicker.ts, drawn with plain materials unless the film is
 * fitted, and left exactly as it was). `fullColor` is an RGB video board: black cabinets with a recessed face, each
 * pixel three tiny emitters, the message's {#rrggbb} marks coloring what follows, and its light on the scan follows
 * the colors on show. `newsCrawl` is a slim backlit panel in a brushed bezel: a fixed label block at the left on the
 * film's accent color and the crawl in white square pixels beside it. Both draw with fitted materials, so the scan's
 * light falls on their housings, and they light the scan a little in return.
 */
import * as THREE from "three/webgpu";
import { Fn, abs, dot, exp, floor, fract, fwidth, clamp, length, max, mix, mod, mx_noise_float, positionLocal,
  sin, smoothstep, step, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import type { Built, Ctx } from "../gfx.ts";
import { canvasTex, css, fit, font, TPX } from "../gfxFace.ts";
import { designOf } from "../gfxDesign.ts";
import { kelvinColor, matched } from "../gfxLook.ts";
import { deadMask, flickerPhase } from "../gfxTreat.ts";
import { createTickerTextures, makeTicker as makeClassicTicker } from "../gfxTicker.ts";
import { treatmentsFor } from "../themes.ts";
import type { FitMaterialFactory } from "../fitLight.ts";
import type { PieceLight } from "../fitShade.ts";
import { lightPower, lightReach } from "../lightBudget.ts";
import { messageCells, ramp, tickerFrame, tickerLabelCols, tickerLightAt, tickerTopAbove, TICKER_POWER, type RGB, type TickerItem } from "../gfxPlan.ts";
import "./designs.ts";

type Fitted = Ctx & { fitted: FitMaterialFactory };

function check(it: TickerItem, design: string) {
  const bad = (what: string) => new Error(`graphic "${it.name}" (ticker): ${what}`);
  if (it.label !== undefined) {
    if (design !== "newsCrawl") throw bad(`a label belongs to the newsCrawl design, not ${design}`);
    if (typeof it.label !== "string" || !it.label.trim() || [...it.label].length > 24) {
      throw bad(`label must be one to 24 characters, not ${JSON.stringify(it.label)}`);
    }
  }
  if (design === "classic") return;
  const within = (key: "pitch" | "rows" | "scroll" | "module", lo: number, hi: number, whole: boolean, value = it[key]) => {
    if (value === undefined) return;
    if (!Number.isFinite(value) || value < lo || value > hi || (whole && !Number.isInteger(value))) {
      throw bad(`${key} must be ${whole ? "a whole number " : "a number "}from ${lo} to ${hi}, not ${value}`);
    }
  };
  within("pitch", 0.01, 0.2, false);
  within("rows", 7, 40, true);
  within("scroll", 1, 200, false);
  within("module", 4, 128, true);
  if (it.rods && !(it.rods.every > 0 && Number.isFinite(it.rods.every))) {
    throw bad(`rods.every must be a positive number of meters, not ${it.rods.every}`);
  }
  const F = tickerFrame(it);
  if (it.label !== undefined && F.cols < 40) throw bad(`a ${F.cols} LED band is too short for a label (40 LEDs at least)`);
}

/** The lit LEDs' mean color over a window of the message, and a light that follows it. */
function colorFollower(data: Uint8Array, W: number, rows: number) {
  const sums: number[][] = [];
  let all = [0, 0, 0, 0];
  for (let x = 0; x < W; x++) {
    const sum = [0, 0, 0, 0];
    for (let y = 0; y < rows; y++) {
      const k = 4 * (y * W + x), a = data[k + 3] / 255;
      for (let c = 0; c < 3; c++) sum[c] += (data[k + c] / 255) * a;
      sum[3] += a;
    }
    sums.push(sum);
    all = all.map((v, c) => v + sum[c]);
  }
  const prefix: number[][] = [[0, 0, 0, 0]];
  for (let x = 0; x < 2 * W; x++) prefix.push(prefix[x].map((v, c) => v + sums[x % W][c]));
  return (start: number, span: number): RGB => {
    const full = Math.floor(span / W), rest = span - full * W, from = ((start % W) + W) % W;
    const part = prefix[from + rest].map((v, c) => v - prefix[from][c]);
    const sum = part.map((v, c) => v + full * all[c]);
    const use = sum[3] > 1e-6 ? sum : all;
    const top = Math.max(use[0], use[1], use[2], 1e-9);
    return [use[0] / top, use[1] / top, use[2] / top];
  };
}

/**
 * A ticker panel's average glow over the local white while its message runs: a quarter or so of its LEDs lit, each far
 * brighter than a lit wall, averaged over the dark band (about 150 cd/m2 by a wall's 50; a newsCrawl's thinner white
 * crawl lights less of it).
 */
export const TICKER_GLOW = { fullColor: 3, newsCrawl: 2.5 } as const;
/** A ticker's light at full ([spill]): its face's area at its design's average glow. */
export function tickerLight(w: number, h: number, news: boolean) {
  const power = lightPower(w * h, news ? TICKER_GLOW.newsCrawl : TICKER_GLOW.fullColor);
  return { power, radius: lightReach(power) };
}

/** One display's LED shader: a cell per LED, a message that steps by whole columns, module power-on and seams. */
function ledSurface(x: Fitted, o: {
  news: boolean; warm: boolean; tMsg: THREE.Texture; tMsgAvg: THREE.Texture; cols: number; rows: number; msgCols: number;
  module: number; nModules: number; offset: number; mask?: THREE.DataTexture;
}) {
  const uniforms = {
    tMsg: texture(o.tMsg), tMsgAvg: texture(o.tMsgAvg), cols: uniform(o.cols), rows: uniform(o.rows),
    msgCols: uniform(o.msgCols), module: uniform(o.module), nModules: uniform(o.nModules),
    scrollCols: uniform(0), uTime: uniform(0),
    uPower: uniform(new THREE.Vector3(TICKER_POWER.t0, TICKER_POWER.span, TICKER_POWER.flicker)),
  };
  uniforms.tMsg.updateMatrix = false;
  uniforms.tMsgAvg.updateMatrix = false;
  const sampleRaw = (node: typeof uniforms.tMsg, at: THREE.Node<"vec2">) => {
    const sample = node.sample(at);
    sample.updateMatrix = false;
    return sample;
  };
  const hash = (p: THREE.Node<"vec2">) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
  const part = (which: "face" | "emission") => Fn(() => {
    const vUv = uv();
    const g = vec2(vUv.x.mul(uniforms.cols), vUv.y.mul(uniforms.rows));
    const cell = floor(g);
    const f = fract(g).sub(0.5);
    // power-on: modules counted from the band's left end (the label block is the first), each with a flicker
    const mi = floor(cell.x.add(o.offset).div(uniforms.module));
    const onT = uniforms.uPower.x.add(uniforms.uPower.y.mul(mi).div(max(1, uniforms.nModules.sub(1))));
    const since = uniforms.uTime.sub(onT);
    const flickering = since.greaterThanEqual(0).and(since.lessThan(uniforms.uPower.z));
    const flicker = step(0.45, hash(vec2(mi, floor(uniforms.uTime.mul(30)))));
    const on = flickering.select(flicker, step(0, since));
    const modGain = hash(vec2(mi, 7)).mul(0.1).add(0.9); // cabinets differ a little
    const mc = mod(cell.x.add(uniforms.scrollCols), uniforms.msgCols);
    const m = sampleRaw(uniforms.tMsg, vec2(mc.add(0.5).div(uniforms.msgCols), cell.y.add(0.5).div(uniforms.rows)));
    const ledVar = hash(cell).mul(0.12).add(0.88);
    const weak = mix(0.4, 1, step(0.01, hash(cell.add(77.1))));
    const lit = m.a.mul(on).mul(ledVar).mul(weak).mul(modGain);
    const d = length(f);
    // a lens: for the RGB board its disc and three emitters in a triangle, for the news panel a square pixel
    let led: THREE.Node<"vec3">, glint: THREE.Node<"float">;
    if (o.news) {
      const pixel = smoothstep(0.34, 0.46, max(abs(f.x), abs(f.y))).oneMinus();
      led = m.rgb.mul(lit).mul(pixel.mul(0.85).add(exp(d.mul(d).mul(-7)).mul(0.2)));
      glint = pixel;
    } else {
      const core = smoothstep(0.3, 0.42, d).oneMinus();
      const emitter = (cx: number, cy: number) => smoothstep(0.1, 0.19, length(f.sub(vec2(cx, cy)))).oneMinus();
      const triad = vec3(emitter(-0.2, -0.13), emitter(0.2, -0.13), emitter(0, 0.21));
      led = m.rgb.mul(lit).mul(vec3(core.mul(0.45).add(exp(d.mul(d).mul(-9)).mul(0.12))).add(triad.mul(0.6)));
      glint = core;
    }
    // the face: an unlit LED is a dark lens in a black (RGB) or smoked (news) face; each module has its own seam and tone
    const tone = hash(vec2(mi, 3)).mul(0.5).add(0.75);
    const ground = o.news ? vec3(0.02, 0.022, 0.027) : vec3(0.012, 0.012, 0.014);
    const baseFace = ground.mul(tone).add(vec3(0.022, 0.022, 0.025).mul(glint));
    const seam = step(fract(cell.x.add(o.offset).div(uniforms.module)).mul(uniforms.module), 0.5).mul(step(f.x, -0.4));
    const face = mix(baseFace, vec3(0.1, 0.1, 0.11), seam);
    // far away, where an LED is smaller than a pixel, the dots give way to the message's local average
    const fw = fwidth(g);
    const k = clamp(max(fw.x, fw.y).sub(0.45).div(0.5), 0, 1);
    const a = sampleRaw(uniforms.tMsgAvg, vec2(g.x.add(uniforms.scrollCols).div(uniforms.msgCols), g.y.div(uniforms.rows)));
    const fill = o.news ? 0.7 : 0.5;
    const average = a.rgb.mul(a.a).mul(on).mul(modGain).mul(fill);
    if (which === "face") return vec4(mix(face, vec3(0.025, 0.025, 0.028), k), 1);
    let emission = mix(led, average, k);
    if (o.warm) { // a festive board runs warmer and richer
      const luma = dot(emission, vec3(0.2126, 0.7152, 0.0722));
      emission = max(mix(vec3(luma), emission, 1.25), 0).mul(vec3(1.1, 0.9, 0.62));
    }
    return vec4(o.mask ? emission.mul(texture(o.mask, vUv).r) : emission, 1);
  })();
  const material = x.fitted({ color: [1, 1, 1], albedoNode: part("face").rgb, emissionNode: part("emission").rgb,
    elementMask: true, roughness: o.news ? 0.22 : 0.55, metalness: 0 });
  material.toneMapped = false;
  material.fog = false;
  if (o.mask) material.addEventListener("dispose", () => o.mask!.dispose());
  return { material, uniforms };
}

function makeBoard(x: Fitted, it: TickerItem, news: boolean): Built {
  const F = tickerFrame(it);
  const labelCols = tickerLabelCols(it, F.cols);
  const crawlCols = F.cols - labelCols;
  const { treatments } = treatmentsFor(x.cfg.theme, it.treat);
  const { data, W, rows } = messageCells(news ? { ...it, color: it.color ?? "#ffffff" } : it);
  const { tMsg, tMsgAvg } = createTickerTextures(data, W, rows);
  const module = it.module ?? 32;
  const scroll = it.scroll ?? 20;

  // One texel per physical LED of the crawl. Scrolling changes the message, never the broken LEDs.
  let mask: THREE.DataTexture | undefined;
  let dead = 0;
  if (x.deadBulbSeed !== undefined) {
    const off = deadMask(x.deadBulbSeed, crawlCols * rows);
    dead = off.filter(Boolean).length;
    mask = new THREE.DataTexture(Uint8Array.from(off, v => v ? 0 : 255), crawlCols, rows, THREE.RedFormat);
    mask.generateMipmaps = true;
    mask.minFilter = THREE.LinearMipmapLinearFilter;
    mask.magFilter = THREE.NearestFilter;
    mask.needsUpdate = true;
  }
  const { material: led, uniforms } = ledSurface(x, {
    news, warm: !news && treatments.includes("festive"), tMsg, tMsgAvg, cols: crawlCols, rows, msgCols: W, module,
    nModules: Math.ceil(F.cols / module), offset: labelCols, mask,
  });

  const root = new THREE.Group();
  root.position.set(...F.center);
  root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
    new THREE.Vector3(...F.right), new THREE.Vector3(0, 1, 0), new THREE.Vector3(...F.normal)));
  const metal = (v: number, roughness = 0.5, metalness = 0.75) =>
    x.fitted({ color: [v, v * 1.02, v * 1.04], roughness, metalness });
  const depth = news ? 0.075 : 0.12;
  const rim = news ? 0.05 : 0.04;
  const box = (w: number, h: number, d: number, material: THREE.Material | THREE.Material[], px: number, py: number, pz: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(px, py, pz);
    root.add(mesh);
    return mesh;
  };

  // the housing: lighter on top (the sky's side), dark underneath
  const body = news
    ? x.fitted({ color: [0.7, 0.71, 0.73], roughness: 0.34, metalness: 0.9,
      albedoNode: vec3(0.7, 0.71, 0.73).mul(mx_noise_float(positionLocal.mul(vec3(3, 140, 3)).add(x.seed % 97)).mul(0.07).add(0.93)) })
    : undefined;
  const shell = (v: number) => body ?? metal(v);
  box(F.w + 2 * rim, F.h + 2 * rim, depth, news ? body! : [shell(0.05), shell(0.05), shell(0.1), shell(0.025), shell(0.04), shell(0.035)],
    0, 0, -depth / 2 - 0.004);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(crawlCols * F.pitch, F.h), led);
  const labelW = labelCols * F.pitch;
  face.position.set(labelW / 2, 0, 0);
  root.add(face);

  const frame = metal(news ? 0.5 : 0.06, 0.45, 0.8);
  let state = (s: number) => { void s; };
  if (news) {
    // the smoked acrylic's lip, a lit accent line along the bottom, and (with a label) the block and its divider
    for (const side of [-1, 1]) box(F.w + 2 * rim, 0.012, 0.016, frame, 0, side * (F.h / 2 + 0.006), 0.004);
    const accent = x.fitted({ color: x.c.accent, roughness: 0.3, metalness: 0, emissive: x.c.accent.map(v => v * 0.9) });
    box(F.w + 2 * rim, 0.018, 0.012, accent, 0, -(F.h / 2 + rim) + 0.012, 0.004);
    if (labelCols) {
      const lw = Math.round(labelW * TPX), lh = Math.round(F.h * TPX);
      const lab = canvasTex(lw, lh, x.e.renderer);
      const c = lab.ctx;
      c.fillStyle = css(x.c.accent);
      c.fillRect(0, 0, lw, lh);
      const sheen = c.createLinearGradient(0, 0, 0, lh);
      sheen.addColorStop(0, "rgba(255,255,255,0.16)");
      sheen.addColorStop(0.5, "rgba(255,255,255,0)");
      sheen.addColorStop(1, "rgba(0,0,0,0.2)");
      c.fillStyle = sheen;
      c.fillRect(0, 0, lw, lh);
      const text = it.label!.toUpperCase();
      const size = fit(c, x.head, text, lh * 0.5, lw - 2 * Math.round(lh * 0.12));
      c.font = font(x.head, size);
      c.textAlign = "center";
      c.textBaseline = "alphabetic";
      const cap = c.measureText("H").actualBoundingBoxAscent;
      c.fillStyle = css(x.c.ink);
      c.fillText(text, lw / 2, Math.round(lh / 2 + cap / 2));
      lab.tex.needsUpdate = true;
      const glow = uniform(0);
      const block = new THREE.Mesh(new THREE.PlaneGeometry(labelW, F.h), x.fitted({ color: [1, 1, 1], map: lab.tex, roughness: 0.28,
        metalness: 0, emissionNode: texture(lab.tex).rgb.mul(glow).mul(0.85), elementMask: true }));
      block.position.set(-F.w / 2 + labelW / 2, 0, 0);
      root.add(block);
      box(0.014, F.h + 0.002, 0.014, frame, -F.w / 2 + labelW, 0, 0.005);
      state = s => { glow.value = ramp(s, TICKER_POWER.t0, TICKER_POWER.t0 + 0.3); };
    }
  } else {
    // a lip around the recessed face, a lifting lug on each cabinet's top, and a vent along the bottom
    for (const side of [-1, 1]) {
      box(F.w + 2 * rim, 0.03, 0.014, frame, 0, side * (F.h / 2 + 0.015), 0.003);
      box(0.03, F.h, 0.014, frame, side * (F.w / 2 + 0.015), 0, 0.003);
    }
    const lug = metal(0.12);
    const modules = Math.ceil(F.cols / module);
    for (let k = 0; k < modules; k++) {
      const px = -F.w / 2 + ((k * module + Math.min(F.cols, (k + 1) * module)) / 2) * F.pitch;
      box(0.12, 0.05, 0.015, lug, px, F.h / 2 + rim + 0.025, -depth / 2);
    }
    box(F.w * 0.98, 0.018, 0.02, metal(0.02, 0.7, 0.3), 0, -(F.h / 2 + rim) - 0.009, -depth / 2);
  }

  // what it hangs from, where that height was measured: square bars (the board) or thin steel cables (the panel)
  if (it.rods) {
    const topY = tickerTopAbove(news ? "newsCrawl" : "fullColor", rows, F.pitch);
    const L = it.rods.toY - (it.y + topY);
    if (!(L > 0)) throw new Error(`graphic "${it.name}" (ticker): rods.toY ${it.rods.toY} is not above its housing`);
    const every = Math.max(0.5, it.rods.every);
    const n = Math.max(2, Math.floor(F.w / every) + 1);
    const hanger = metal(news ? 0.45 : 0.1, 0.4, 0.9);
    for (let k = 0; k < n; k++) {
      const px = -F.w / 2 + 0.15 + ((F.w - 0.3) * k) / (n - 1);
      if (news) {
        const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, L, 8), hanger);
        cable.position.set(px, topY + L / 2, -depth / 2);
        root.add(cable);
        box(0.03, 0.04, 0.03, hanger, px, topY + 0.02, -depth / 2); // the crimp where it meets the bezel
      } else box(0.035, L, 0.035, hanger, px, topY + L / 2, -depth / 2);
    }
  }
  x.e.scene.add(root);

  // the light it throws on the scan: a little, in the colors on show (the board) or a cool white (the panel)
  const live = 1 - dead / (crawlCols * rows);
  const flicker = treatments.includes("flicker");
  const phase = flickerPhase(x.seed);
  const tint = kelvinColor(x.cfg.place?.measured?.kelvin ?? 6500);
  const follow = colorFollower(data, W, rows);
  // [spill] a line light along its face: the panel's area at its average glow over the local white
  const full = tickerLight(F.w, F.h, news);
  const light: PieceLight = { name: it.name, at: tickerLightAt(it), radius: full.radius,
    span: [F.right[0] * F.w / 2, 0, F.right[2] * F.w / 2],
    color: news ? tint : follow(0, W),
    ...(news ? {} : { colorAt: (t: number) => follow(Math.floor(scroll * Math.max(0, t - it.t0)), crawlCols) }),
    power: t => t < it.t0 || t >= (it.until ?? Infinity) ? 0 : live * full.power *
      ramp(t - it.t0, TICKER_POWER.t0, TICKER_POWER.t0 + TICKER_POWER.span) *
      (flicker ? 0.72 + 0.28 * Math.sin(31 * t + phase) * Math.sin(13 * t + phase) : 1) };
  return {
    objects: [root], lights: [light],
    metrics: `ticker "${it.name}" ${news ? "newsCrawl" : "fullColor"} ${F.w.toFixed(2)}x${F.h.toFixed(2)} m, ${F.cols}x${rows} LEDs at ${(F.pitch * 1000).toFixed(0)} mm, ` +
      `message ${W} columns (${(W / scroll).toFixed(1)} s a pass), capitals ${(7 * F.pitch).toFixed(3)} m, ${dead} dead` +
      (labelCols ? `, label block ${labelCols} LEDs` : ""),
    step: s => {
      uniforms.uTime.value = s;
      uniforms.scrollCols.value = Math.floor(scroll * Math.max(0, s)); // whole LEDs, as hardware steps
      state(s);
    },
  };
}

export function makeTicker(x: Ctx, it: TickerItem): Built {
  const design = designOf(it).id;
  check(it, design);
  if (design === "classic") return makeClassicTicker(x.e, it, matched(1, x.cfg.light), x.fitted, x.deadBulbSeed);
  if (!x.fitted) throw new Error(`graphic "${it.name}" (ticker) requires scan fitting`);
  return makeBoard({ ...x, fitted: x.fitted }, it, design === "newsCrawl");
}

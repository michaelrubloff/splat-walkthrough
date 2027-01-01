import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import {
  FX_DISSOLVE as D, FX_FLOW, FX_LUMA, FX_NIGHT as N, FX_RIPPLE as R, FX_SCAN as S, FX_SNOW as W, FX_UNROLL as U,
  fxHash, fxItemActive, fxMathGlsl, fxNightCall, fxUnitColor,
} from "../src/fxMath.ts";
import { PATTERN_DEFAULTS, PATTERN_SHOWCASE, type PatternSettings } from "../src/morphlab/defaults.ts";
import { PATTERN_MODES, type PatternMode } from "../src/morphlab/modes.ts";
import type { FxItem } from "../src/track.ts";
import { compileGlsl, type Kernel } from "../scripts/glslCpu.mts";
import { fxKernel, fxShader, kernelOf, SPLAT_FLOATS } from "../scripts/fxKernel.mts";

// The kernel imports three and Radix when it is asked for: a project has its own, the core tests use review's.
const review = new URL("../../review/package.json", import.meta.url).href;
registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const { Matrix4, Quaternion, Vector3 } = await import("three");

type Kind<K extends FxItem["kind"]> = Extract<FxItem, { kind: K }>;
const FIELDS = "center.x center.y center.z scale.x scale.y scale.z quat.x quat.y quat.z quat.w r g b opacity".split(" ");
const lens = [1.5, 1.6, -2];
const glowKey = 1.4;
// A place that is turned, moved and scaled.
const place = new Matrix4().compose(new Vector3(0.7, -0.4, 1.1), new Quaternion(0.18, 0.36, -0.12, 0.9).normalize(), new Vector3(1.7, 1.7, 1.7));
const opts = (time: number) => ({ time, lens, matrix: place.toArray(), glowKey });
const COUNT = 2000, FIRST = 123_456;

/** Seeded splats in the scan's own coordinates, spread over about 12 m of the world. */
const cloud = (() => {
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
  const rows = new Float32Array(COUNT * SPLAT_FLOATS), back = place.clone().invert();
  for (let i = 0; i < COUNT; i++) {
    const p = new Vector3(random() * 12 - 6, random() * 5 - 0.5, random() * 12 - 6).applyMatrix4(back);
    const q = new Quaternion(random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5).normalize();
    const size = () => 0.003 * 60 ** random();
    // Some colors match the night's pick, some are over white.
    const rgb = i % 5 ? [random(), random(), random()] : [0.9 * random() + 0.1, 0.02, 0.03].map(v => v * (i % 3 ? 1 : 1.6));
    rows.set([p.x, p.y, p.z, size(), size(), size(), q.x, q.y, q.z, q.w, ...rgb, 0.05 + 0.95 * random()], i * SPLAT_FLOATS);
  }
  return rows;
})();
function run(kernel: Kernel, rows = cloud) {
  const out = new Float32Array(rows.length);
  kernel.run(rows, out, rows.length / SPLAT_FLOATS, FIRST);
  return out;
}
const changed = (out: Float32Array, rows = cloud) => {
  const list: number[] = [];
  for (let i = 0; i < COUNT; i++) {
    if (Array.from({ length: SPLAT_FLOATS }, (_, k) => Math.abs(out[i * SPLAT_FLOATS + k] - rows[i * SPLAT_FLOATS + k])).some(d => d > 1e-3)) list.push(i);
  }
  return list;
};
/** The largest difference as a share of its tolerance's unit. A failure names the splat, the field and both values. */
function same(label: string, actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number) {
  assert.equal(actual.length, expected.length, label);
  let worst = 0;
  for (let i = 0; i < actual.length; i++) {
    const off = Math.abs(actual[i] - expected[i]) / Math.max(1, Math.abs(expected[i]));
    if (!(off <= tolerance)) {
      assert.fail(`${label}: splat ${Math.floor(i / SPLAT_FLOATS)} ${FIELDS[i % SPLAT_FLOATS]}: ${actual[i]}, expected ${expected[i]}`);
    }
    worst = Math.max(worst, off);
  }
  return worst;
}

const NEVER = 1e9;
const at = { place: 0, t0: 1 };
const night: Kind<"night"> = { ...at, kind: "night", fall: 2, tDawn: 6, rise: 2, stars: null, sky: null, pick: null };
const pick = { rgb: [0.9, 0.02, 0.03], tol: 0.5, minY: 0.4, at: [1, 1, 0.5], normal: null, half: 2, lit: [1, 0.3, 0.1], gain: 2.5, reach: 4 };
const KINDS: { name: string; item: FxItem; times: number[] }[] = [
  { name: "dissolve", item: { ...at, kind: "dissolve", tBack: 5, anchor: [0.5, 1, 0], speed: 2, reach: 6, minY: -0.2, edge: 0.7 }, times: [1.8, 3.1, 6.2] },
  { name: "scan", item: { ...at, kind: "scan", from: [-6, 0, 0], dir: [0.8, 0, 0.6], speed: 3, reach: 9, depth: 4, low: [0.1, 0.85, 1], high: [0.75, 0.35, 1] }, times: [2.2, 3.4, 5] },
  { name: "night", item: night, times: [1.7, 4, 7.1] },
  { name: "night with a pick", item: { ...night, pick }, times: [1.7, 4, 7.1] },
  { name: "night with a pick on a plane", item: { ...night, pick: { ...pick, normal: [0.6, 0, 0.8] } }, times: [2.6, 4] },
  { name: "snow", item: { ...at, kind: "snow", grow: 3, tMelt: 7, melt: 2, fog: 0.05, flakes: 100, box: [20, 10, 20], ground: 0 }, times: [2, 5, 8.3] },
  { name: "unroll", item: { ...at, kind: "unroll", from: [-3, 1, 0], dir: [1, 0, 0], speed: 1.5, lead: 1, zone: 5, twist: 3, reach: 12 }, times: [0.2, 2, 4.5] },
  { name: "ripple", item: { ...at, kind: "ripple", anchor: [0, 0, 0], speed: 3, amp: 0.3, wave: 2, life: 4 }, times: [1.9, 3, 5.4] },
  { name: "night with a local pick", item: { ...night, pick: { ...pick, radius: 1.5 } }, times: [2.6, 4] },
];

const list = (v: readonly number[]) => v.map(x => Number(x).toExponential()).join(", ");
/** The hand-written GLSL of fxMath.ts, called in world space as the picture's shader calls its own. */
function twin(it: FxItem, time: number) {
  const x = (v: number) => Number(v).toExponential(), v3 = (v: readonly number[]) => `vec3(${list(v)})`;
  const call = (() => {
    switch (it.kind) {
      case "dissolve": return `fxDissolveSplat(int(inRow), fxTime, ${x(it.t0)}, ${x(it.tBack)}, ${v3(it.anchor)}, ${x(it.speed)}, ${x(it.reach)}, ${x(it.minY)}, ${x(it.edge)}, ${x(glowKey)}, pos, scl, rgba)`;
      case "scan": return `fxScanSplat(int(inRow), fxTime, ${x(it.t0)}, ${v3(it.from)}, ${v3(it.dir)}, ${x(it.speed)}, ${x(it.reach)}, ${x(it.depth)}, ${v3(it.low)}, ${v3(it.high)}, ${x(glowKey)}, pos, scl, rgba)`;
      case "night": return fxNightCall(it, glowKey, "fxTime");
      // The haze depends on the lens and is never saved.
      case "snow": return `fxSnowSettleSplat(fxTime, fxLens, ${x(it.t0)}, ${x(it.grow)}, ${x(it.tMelt)}, ${x(it.melt)}, 0.0, pos, scl, quat, rgba)`;
      case "unroll": return `fxUnrollSplat(int(inRow), fxTime, ${x(it.t0)}, ${v3(it.from)}, ${v3(it.dir)}, ${x(it.speed)}, ${x(it.lead)}, ${x(it.zone)}, ${x(it.twist)}, ${x(it.reach)}, ${x(glowKey)}, pos, scl, rgba, quat)`;
      case "ripple": return `fxRippleSplat(fxTime, ${x(it.t0)}, ${v3(it.anchor)}, ${x(it.speed)}, ${x(it.amp)}, ${x(it.wave)}, ${x(it.life)}, pos, rgba)`;
      default: throw new Error(`no twin for ${it.kind}`);
    }
  })();
  const turn = new Quaternion(), size = new Vector3();
  place.decompose(new Vector3(), turn, size);
  const q = list(turn.toArray()), back = list(turn.clone().conjugate().toArray());
  const source = `#version 300 es
    layout( std140 ) uniform object { vec3 inCenter; vec3 inScales; vec4 inQuaternion; vec3 inRgb; float inOpacity; uint inRow; float fxTime; vec3 fxLens; };
    vec3 outCenter; vec3 outScales; vec4 outQuaternion; vec3 outRgb; float outOpacity;
    ${fxMathGlsl()}
    void main() {
      vec3 world = (mat4(${list(place.toArray())}) * vec4(inCenter, 1.0)).xyz;
      vec3 pos = world;
      vec3 scl = inScales * ${x(size.x)};
      vec4 quat = fxQuatMul(vec4(${q}), inQuaternion);
      vec4 rgba = vec4(inRgb, inOpacity);
      ${call}${it.kind === "night" ? "" : ";"}
      outCenter = inCenter + (mat4(${list(place.clone().invert().toArray())}) * vec4(pos - world, 0.0)).xyz;
      outScales = scl / ${x(size.x)};
      outQuaternion = fxQuatMul(vec4(${back}), quat);
      outRgb = rgba.rgb;
      outOpacity = rgba.a;
    }`;
  return kernelOf(source, { fxTime: time, fxLens: lens });
}

for (const { name, item, times } of KINDS) {
  test(`${name}: the CPU bake matches the hand-written GLSL twin`, { timeout: 30000 }, async t => {
    let worst = 0;
    for (const time of times) {
      assert.ok(fxItemActive(item, time));
      const out = run(await fxKernel([item], opts(time)));
      assert.ok(changed(out).length > 20, `${name} at ${time} s changes too few splats for a comparison`);
      worst = Math.max(worst, same(`${name} at ${time} s`, out, run(twin(item, time)), 1e-5));
    }
    t.diagnostic(`largest difference ${worst.toExponential(1)}`);
  });
}

// ---- The same formulas worked in 64-bit arithmetic, without the compiler ----
type V = number[];
const clamp = (x: number, a = 0, b = 1) => Math.min(Math.max(x, a), b);
const smooth = (x: number) => { const u = clamp(x); return u * u * (3 - 2 * u); };
const smoothstep = (a: number, b: number, x: number) => smooth((x - a) / (b - a));
const step = (edge: number, x: number) => Number(x >= edge);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const mix = (a: V, b: V, k: number) => a.map((v, i) => lerp(v, b[i], k));
const add = (a: V, b: V, k = 1) => a.map((v, i) => v + b[i] * k);
const sub = (a: V, b: V) => add(a, b, -1);
const dot = (a: V, b: V) => a.reduce((s, v, i) => s + v * b[i], 0);
const len = (a: V) => Math.hypot(...a);
const unit = (a: V) => a.map(v => v / len(a));
const cross = (a: V, b: V) => [a[1] * b[2] - b[1] * a[2], a[2] * b[0] - b[2] * a[0], a[0] * b[1] - b[0] * a[1]];
const luma = (c: V) => dot(c, [...FX_LUMA]);
const lit = (tint: V, gain: number) => {
  const n = tint.map(v => v / Math.max(...tint, 0.001));
  return n.map(v => v * (1 + v ** 6 * (glowKey * gain - 1)));
};
const envelope = (t: number, a: number, up: number, b: number, down: number) => smooth((t - a) / up) * (1 - smooth((t - b) / down));
type Fields = { pos: V; scl: V; quat: InstanceType<typeof Quaternion>; rgb: V; a: number };
const flow = (p: V, t: number, F = FX_FLOW) => [
  Math.sin(p[1] * F.xFreqY + t * F.xSpeedY) + Math.sin(p[2] * F.xFreqZ + t * F.xSpeedZ),
  Math.sin(p[2] * F.yFreqZ + t * F.ySpeedZ) + Math.sin(p[0] * F.yFreqX + t * F.ySpeedX),
  Math.sin(p[0] * F.zFreqX + t * F.zSpeedX) + Math.sin(p[1] * F.zFreqY + t * F.zSpeedY)].map(v => v * F.scale);

const TAU = 2 * Math.PI;
const palette = (t: number) => [0.263, 0.416, 0.557].map(d => 0.5 + 0.5 * Math.cos(TAU * (t + d)));
const tessellation = (p: V, field: number, phase: number, displacement: number, f: number) => {
  const wave = [Math.sin(p[1] * f + phase), Math.cos(p[2] * f * 1.3 - phase), Math.sin(p[0] * f * 1.1 + phase * 0.7)];
  return unit(add(wave, unit(p.map(v => v + 1e-4)), 0.7)).map(v => v * displacement * field);
};
const decagon = (p: V, phase: number, f: number) => {
  const wrap = (v: number) => { const x = v * f + 0.5; return x - Math.floor(x) - 0.5; };
  const q0 = [wrap(p[0]), wrap(p[2])];
  const q = [q0[0] + 0.08 * Math.sin(q0[1] * 5 + phase), q0[1] + 0.08 * Math.sin(q0[0] * 5 + phase)];
  const angle = Math.atan2(q[1], q[0]) + phase * 0.03, sector = TAU / 10;
  const edge = Math.cos(Math.floor(0.5 + angle / sector) * sector - angle) * len(q);
  return 1 - smoothstep(0.018, 0.018 * 2.2, Math.abs(edge - 0.38));
};
const breath = (p: V, time: number, f: number) => {
  let q = p.map(v => v * f), total = 0, amplitude = 0.58;
  for (let k = 0; k < 4; k++) {
    q = q.map(v => v * 1.55 - Math.floor(v * 1.55) - 0.5);
    const d = Math.abs(Math.sin(len(q) * Math.exp(-len(p) * 0.18) * 8 + time));
    total += (0.018 / Math.max(d, 0.025)) ** 1.08 * amplitude;
    amplitude *= 0.48;
  }
  return clamp(total);
};

function byHand(it: FxItem, t: number, i: number, s: Fields) {
  const hash = (salt: number) => fxHash(i, salt);
  switch (it.kind) {
    case "dissolve": {
      const d = len(sub(s.pos, it.anchor));
      const front = Math.max(0, Math.min(it.reach, it.speed * Math.max(0, t - it.t0)) - it.speed * D.backSpeedScale * Math.max(0, t - it.tBack));
      const k = smooth((front - d) / (D.softBase + D.softSpan * hash(D.softSalt))) * smooth((s.pos[1] - it.minY) / D.minYBand);
      if (!(k > 0)) return;
      const [x, y, z] = [hash(1), hash(2), hash(3)];
      const shrink = smooth(k * D.shrinkRate), loose = smooth((k - D.looseStart) / D.looseSpan);
      const drift = flow(s.pos.map(v => v * D.flowPosScale), t).map(v => v * (D.flowBase + D.flowSpan * x));
      drift[1] += D.liftBase + D.liftSpan * y;
      s.pos = add(s.pos, drift, loose * (D.driftAgeBase + D.driftAgeRate * Math.min(Math.max(0, (front - d) / it.speed), D.driftAgeMax)));
      s.scl = mix(s.scl, Array(3).fill(D.scaleBase + D.scaleSpan * z), shrink);
      s.a *= lerp(1, step(x, D.keepCut) * (D.alphaBase + D.alphaSpan * y), loose);
      s.rgb = mix(s.rgb, s.rgb.map((v, c) => Math.min(v * D.moteLiftScale + D.moteLiftAdd[c], 1)), loose);
      s.rgb = mix(s.rgb, lit([...D.rimTint], D.rimGain), Math.exp(-D.rimDecay * Math.abs(front - d)) * step(D.rimFrontMin, front) * shrink * Math.min(1, it.edge));
      return;
    }
    case "scan": {
      const along = dot(sub(s.pos, it.from), it.dir), run = it.speed * (t - it.t0), behind = run - along;
      const fade = (1 - smooth((run - it.reach) / Math.max(it.depth, S.fadeDepthMin))) * smooth(along / S.originBand) * smooth(run / S.runBand);
      if (!(behind > S.behindMin && fade > 0)) return;
      const k = smooth(behind / S.leadBand) * (1 - smooth((behind - it.depth) / S.tailBand)) * fade;
      const band = 0.5 + 0.5 * Math.sin(s.pos[1] * S.bandFreqY + t * S.bandSpeed);
      const bright = S.lumBase + S.lumSpan * Math.min(luma(s.rgb), 1);
      s.scl = mix(s.scl, Array(3).fill(S.scaleBase + S.scaleSpan * hash(1)), k);
      s.rgb = mix(s.rgb, mix(it.low, it.high, band).map(v => Math.min(v * bright, 1)), k);
      s.a = lerp(s.a, S.alpha, k);
      s.rgb = mix(s.rgb, lit(mix(it.low, [1, 1, 1], S.lineWhiteMix), S.lineGain), Math.exp(-S.lineDecay * Math.abs(behind)) * fade);
      return;
    }
    case "night": {
      const n = envelope(t, it.t0, it.fall, it.tDawn, it.rise), base = s.rgb, l = Math.min(luma(base), 1), p = it.pick;
      let dark = base.map((v, c) => l * N.darkLumTint[c] + Math.min(v, 1) * N.darkBaseTint[c]), match = 0, glow = [0, 0, 0];
      if (p) {
        const top = Math.max(...base), tint = fxUnitColor(p.lit), off = len(sub(s.pos, p.at));
        match = (1 - smoothstep(N.pickTolInner * p.tol, p.tol, len(sub(base.map(v => v / Math.max(top, 0.001)), fxUnitColor(p.rgb)))))
          * step(N.pickMinMax, top) * step(p.minY, s.pos[1]);
        if (p.normal) match *= step(Math.abs(dot(sub(s.pos, p.at), p.normal)), p.half);
        if (p.radius !== undefined) match *= step(off, p.radius);
        dark = add(dark, tint, n * N.pickSpillStrength / (1 + (off / p.reach) ** 2) * (N.pickSpillLumBase + l));
        const flick = N.pickFlickBase + N.pickFlickAmp * Math.sin(t * N.pickFlickFreq1 + s.pos[0] * N.pickFlickPosX) * Math.sin(t * N.pickFlickFreq2);
        glow = lit(tint, p.gain * flick);
      }
      s.rgb = mix(mix(base, dark.map(v => Math.min(v, 1)), n), mix(base, glow, n), match);
      return;
    }
    case "snow": {
      const w = envelope(t, it.t0, it.grow, it.tMelt, it.melt);
      const thin = s.scl[0] < s.scl[1] && s.scl[0] < s.scl[2] ? [1, 0, 0] : s.scl[1] < s.scl[2] ? [0, 1, 0] : [0, 0, 1];
      let normal: V = new Vector3(...thin).applyQuaternion(s.quat).toArray();
      if (dot(normal, sub(lens, s.pos)) < 0) normal = normal.map(v => -v);
      const patch = W.patchBase + W.patchAmp * Math.sin(s.pos[0] * W.patchFreqX + Math.sin(s.pos[2] * W.patchWarpZ)) * Math.sin(s.pos[2] * W.patchFreqZ);
      const settled = w * smoothstep(W.upEdge0, W.upEdge1, normal[1]) * smoothstep(W.patchEdge0, W.patchEdge1, patch + W.patchGrowBias * w);
      const base = s.rgb.map(v => Math.min(v, 1));
      const cold = mix(base, [...W.coldLumTint].map(v => Math.min(luma(base) * v, 1)), W.coldMix * w);
      s.rgb = mix(s.rgb, mix(cold, [...W.snowRgb], settled), Math.min(1, w * W.settleRamp));
      return;
    }
    case "unroll": {
      const rel = sub(s.pos, it.from), along = dot(rel, it.dir), front = it.lead + it.speed * Math.max(0, t - it.t0);
      const k = smooth((along - front) / it.zone) * (1 - smooth((front - it.reach) / it.speed));
      if (!(k > 0)) return;
      const radial = add(rel, it.dir, -along), angle = k * k * it.twist * (1 + U.twistJitter * (hash(1) - 0.5));
      const turned = add(radial.map(v => v * Math.cos(angle)), cross(it.dir, radial), Math.sin(angle));
      s.pos = add(add(add(it.from, it.dir, along), turned, 1 + (U.radialBase + U.radialSpan * hash(3)) * k * k), it.dir, k * k * (U.axisBase + U.axisSpan * hash(2)));
      s.quat = new Quaternion().setFromAxisAngle(new Vector3(...it.dir), angle).multiply(s.quat);
      const big = Math.max(...s.scl);
      s.scl = s.scl.map(v => v * lerp(1, U.scaleMin, k));
      s.a *= (1 - smooth((k - U.alphaStart) / U.alphaSpan)) * (1 - step(U.bigCut, big) * smooth(k * U.bigFadeRate));
      s.rgb = mix(s.rgb, lit([...U.edgeTint], U.edgeGain), U.edgeMix * Math.exp(-U.edgeDecay * Math.abs(along - front)) * smooth(k * U.edgeRamp));
      return;
    }
    case "ripple": {
      const rel = sub(s.pos, it.anchor), r = Math.hypot(rel[0], rel[2]), age = t - it.t0, reached = it.speed * age - r;
      const env = smooth(reached / R.frontBand) * Math.exp(-Math.max(reached, 0) / (it.speed * it.life * R.decayFrac))
        * (1 - smooth((age - it.life) / R.endBand)) / (1 + R.distFalloff * r);
      if (!(env > 0)) return;
      const phase = R.twoPi * reached / it.wave, a = it.amp * env, out = r > R.radialEps ? a * R.radialScale * Math.cos(phase) / r : 0;
      s.pos = add(s.pos, [rel[0] * out, a * Math.sin(phase), rel[2] * out]);
      const crest = env * Math.sin(phase);
      s.rgb = s.rgb.map((v, c) => Math.min(v * (1 + R.crestBright * crest) + Math.max(crest, 0) * env * R.crestTint[c], Math.max(v, 1)));
      return;
    }
    case "pattern": {
      const u = it.settings, progress = clamp((t - it.t0) / it.ramp), elapsed = t - it.t0, p = sub(s.pos, it.center), r = u.radiusMeters;
      if (it.mode === PATTERN_MODES.twist) { // about y, one emitter
        const strength = lerp(u.strengthStart, u.strengthEnd, progress) * u.effectScale / (1 + (len(p) / u.influenceRadius) ** u.falloff);
        const angle = Math.atan2(p[2], p[0]) + p[1] * strength * TAU, radius = Math.hypot(p[0], p[2]);
        s.pos = add(it.center, [Math.cos(angle) * radius, p[1], Math.sin(angle) * radius]);
        return;
      }
      if (it.mode === PATTERN_MODES.displacementReveal) { // its default field is the decagon
        const q = p.map(v => v / r), field = decagon(q, 0.35, u.fieldScale);
        const order = 0.5 + 0.5 * Math.sin(q[1] * 4.1 + q[0] * 2.3 - q[2] * 3.2), threshold = clamp(lerp(field, order, 0.28) * 0.84 + 0.08, 0.04, 0.96);
        const front = 1 - smoothstep(u.frontWidth, 2 * u.frontWidth, Math.abs(progress - threshold));
        s.pos = add(s.pos, tessellation(p, front, progress * 4.5, u.displacementRevealAmount * (1 - smoothstep(0.78, 1, progress)), u.fieldScale));
        s.a *= progress >= 0.999 ? 1 : smoothstep(threshold - u.frontWidth, threshold + u.frontWidth, progress) * smoothstep(0, 0.02, progress);
        return;
      }
      if (it.mode === PATTERN_MODES.fractalBreathing) {
        const phase = progress * TAU + elapsed * 0.45, f = u.frequency, field = breath(p.map(v => v / r), phase, f);
        const weight = field * (1 - smoothstep(0.35 * r, r, len(p))), out = unit(add(p, [1e-4, 2e-4, 3e-4]));
        const wave = [Math.sin(p[1] * f * 2.7 + phase), Math.sin(p[2] * f * 2.1 + phase * 1.17), Math.sin(p[0] * f * 2.4 - phase * 0.91)];
        s.pos = add(s.pos, add(out.map(v => v * Math.sin(phase)), wave, 0.38), u.displacementMeters * progress * weight);
        s.rgb = mix(s.rgb, palette(field + len(p) * 0.13 + progress * 0.75), u.colorIntensity * weight);
        return;
      }
      assert.equal(it.mode, PATTERN_MODES.girihDecagon);
      const phase = progress * TAU + elapsed * 0.35, field = decagon(p.map(v => v / r), phase, u.frequency);
      const weight = field * (1 - smoothstep(0.45 * r, r, len(p)));
      s.pos = add(s.pos, tessellation(p, weight, phase, u.displacementMeters * progress, u.frequency));
      s.rgb = mix(s.rgb, palette(field + progress + it.mode * 0.11), u.colorIntensity * weight);
      return;
    }
    default: throw new Error(`no hand-worked values for ${it.kind}`);
  }
}
/** One row through the formula above, in and out of the world. */
function handRow(items: FxItem[], time: number, i: number) {
  const row = Array.from(cloud.subarray(i * SPLAT_FLOATS, (i + 1) * SPLAT_FLOATS));
  const turn = new Quaternion(), size = new Vector3();
  place.decompose(new Vector3(), turn, size);
  const s: Fields = {
    pos: new Vector3(...row.slice(0, 3)).applyMatrix4(place).toArray(), scl: row.slice(3, 6).map(v => v * size.x),
    quat: turn.clone().multiply(new Quaternion(...row.slice(6, 10))), rgb: row.slice(10, 13), a: row[13],
  };
  for (const it of items) byHand(it, time, FIRST + i, s);
  return [...new Vector3(...s.pos).applyMatrix4(place.clone().invert()).toArray(), ...s.scl.map(v => v / size.x),
    ...turn.clone().conjugate().multiply(s.quat).toArray(), ...s.rgb, s.a];
}
const pattern = (mode: PatternMode, settings: Partial<PatternSettings> = {}): Kind<"pattern"> => ({
  ...at, kind: "pattern", tBack: NEVER, ramp: 4, mode: PATTERN_MODES[mode], center: [0.3, 1, -0.2],
  settings: { ...PATTERN_DEFAULTS, ...PATTERN_SHOWCASE[mode], ...settings },
});
const PATTERNS = (["twist", "fractalBreathing", "girihDecagon", "displacementReveal"] as const).map(name => ({ name, item: pattern(name), times: [3.1] }));

for (const { name, item, times } of [...KINDS, ...PATTERNS]) {
  test(`${name}: the CPU bake matches values worked by hand in 64 bits`, { timeout: 30000 }, async t => {
    let worst = 0;
    for (const time of times) {
      const out = run(await fxKernel([item], opts(time)));
      const rows = changed(out), chosen = [rows[0], rows[rows.length >> 1], rows[rows.length - 1]];
      assert.ok(new Set(chosen).size === 3, `${name} at ${time} s changes ${rows.length} splats`);
      for (const i of chosen) {
        worst = Math.max(worst, same(`${name} at ${time} s, splat ${i}`, out.subarray(i * SPLAT_FLOATS, (i + 1) * SPLAT_FLOATS), handRow([item], time, i), 1e-4));
      }
    }
    t.diagnostic(`largest difference ${worst.toExponential(1)}`);
  });
}

test("a night pick includes the radius boundary and keeps its spill beyond it", { timeout: 30000 }, async () => {
  const samples = [[0, 1, 0], [0, 1.5, 0], [0, 1.501, 0], [0, 1, -1], [0.4, 1, 0]];
  const rows = new Float32Array(samples.flatMap(pos => [...pos, 1, 1, 1, 0, 0, 0, 1, ...pick.rgb, 1]));
  const options = { ...opts(4), matrix: new Matrix4().toArray() };
  const lamp = { ...pick, at: [0, 1, 0], normal: [1, 0, 0], half: 0.25 };
  const bake = async (p: Kind<"night">["pick"]) => run(await fxKernel([{ ...night, pick: p }], options), rows);
  const original = await bake(lamp), bounded = await bake({ ...lamp, radius: 0.5 });
  const spill = await bake({ ...lamp, rgb: [0, 1, 0] }), dark = await bake(null);
  const color = (values: Float32Array, i: number) => values.slice(i * SPLAT_FLOATS + 10, i * SPLAT_FLOATS + 13);
  for (let i = 0; i < samples.length; i++) {
    assert.deepEqual(color(bounded, i), color(i < 2 ? original : spill, i));
    assert.notDeepEqual(color(spill, i), color(dark, i));
    if (i < 4) assert.notDeepEqual(color(original, i), color(spill, i));
  }
});

test("night lights read the same color, darken once and never stack emission or spill", { timeout: 30000 }, async () => {
  const a = { ...pick, at: [0, 1, 0], radius: 0.5 };
  const b = { ...a, at: [3, 1, 0], lit: [0.3, 0.8, 1], gain: 3 };
  const samples = [0, 0.5, 1, 2, 2.5, 3, 50];
  const rows = new Float32Array(samples.flatMap(x => [x, 1, 0, 1, 1, 1, 0, 0, 0, 1, ...a.rgb, 1]));
  const row = (data: Float32Array, i: number) => data.slice(i * SPLAT_FLOATS, (i + 1) * SPLAT_FLOATS);
  for (const time of [0, 2, 4, 7, 9]) {
    const bake = async (first: typeof a, ...more: typeof a[]) =>
      run(await fxKernel([{ ...night, pick: first, morePicks: more }], { ...opts(time), matrix: new Matrix4().toArray() }), rows);
    const first = await bake(a), second = await bake(b), pair = await bake(a, b);
    assert.deepEqual(await bake(a, a), first);
    assert.deepEqual(await bake(b, a), pair);
    assert.deepEqual(await bake(a, b, b, a), pair);
    for (const i of [0, 1, 4, 5]) assert.deepEqual(row(pair, i), row(i < 2 ? first : second, i));
    for (const i of [2, 3, 6]) {
      const expected = row(first, i).map((v, k) => Math.max(v, row(second, i)[k]));
      assert.deepEqual(row(pair, i), expected);
    }
    const overlap = await bake(a, { ...b, at: a.at });
    assert.deepEqual(row(overlap, 0), row(await bake({ ...b, at: a.at }), 0));
    if (time === 0 || time === 9) assert.deepEqual(pair, rows);
    else {
      const it = { ...night, pick: a, morePicks: [b] };
      same("multiple lights", run(await fxKernel([it], opts(time))), run(twin(it, time)), 1e-5);
    }
  }
});

test("the shader's index hash gives the engine's exact values", { timeout: 10000 }, async () => {
  const { source } = await fxShader([KINDS[0].item], opts(3));
  // The dissolve's own words for its softness: the row, the salt 4 and the division.
  const word = /(nodeVar\d+) = \( \( \( nodeVar0\.index \* \d+u \) \+ \d+u \) \+ uint\( \( 4\.0 \* 977\.0 \) \) \);\s*(nodeVar\d+) = ([^;]+);/.exec(source);
  assert.ok(word);
  const kernel = compileGlsl(`layout( std140 ) uniform object { uint row; }; struct Splat { uint index; }; float hash; void main() {
    Splat nodeVar0 = Splat( row ); uint ${word[0].replace(/\s*(nodeVar\d+) = ([^;]+);$/, " uint $1 = $2;")}
    hash = ( float( ( ( ${word[2]} >> 22u ) ^ ${word[2]} ) ) / 4294967295.0 ); }`, { inputs: [], outputs: ["hash"], row: "row" });
  assert.ok(source.includes(`( float( ( ( ${word[2]} >> 22u ) ^ ${word[2]} ) ) / 4294967295.0 )`));
  const out = new Float32Array(1000);
  kernel.run(new Float32Array(0), out, 1000, 8_000_000);
  out.forEach((v, i) => assert.equal(v, Math.fround(fxHash(8_000_000 + i, D.softSalt))));
});

test("every pattern mode gives finite splats and changes some of them", { timeout: 120000 }, async () => {
  const still = new Set<string>(["off", "screenKaleidoscope"]);
  for (const mode of Object.keys(PATTERN_MODES) as PatternMode[]) {
    if (mode === "volumetricKaleidoscope") continue; // adds copies of the scan: refused below
    const out = run(await fxKernel([pattern(mode, { radiusMeters: 8 })], opts(3)));
    assert.ok(out.every(Number.isFinite), `${mode} gives a number that is not finite`);
    assert.equal(changed(out).length > 0, !still.has(mode), `${mode} changes ${changed(out).length} splats`);
  }
});

test("effects run in film order, each on what the one before it left", { timeout: 30000 }, async () => {
  const [dissolve, , , picked, , snow, , ripple] = KINDS.map(k => k.item);
  // The second kernel starts from positions rounded once more, and a pattern's thin lines magnify that.
  for (const [pair, tolerance] of [[[dissolve, picked], 1e-5], [[picked, dissolve], 1e-5], [[snow, ripple], 1e-5],
    [[ripple, pattern("girihDecagon")], 1e-4]] as [FxItem[], number][]) {
    const both = run(await fxKernel(pair, opts(3)));
    const [first, second] = [await fxKernel([pair[0]], opts(3)), await fxKernel([pair[1]], opts(3))];
    same(pair.map(it => it.kind).join(" then "), both, run(second, run(first)), tolerance);
  }
});

test("an effect that is not at work returns every splat exactly", { timeout: 30000 }, async () => {
  for (const { name, item } of [...KINDS, ...PATTERNS]) {
    const time = item.kind === "unroll" ? 40 : 0.5;
    assert.ok(!fxItemActive(item, time));
    assert.deepEqual(run(await fxKernel([item], opts(time))), cloud, name);
  }
});

test("snow is saved without its haze and the film's own item is left alone", { timeout: 10000 }, async () => {
  const { item } = KINDS.find(k => k.name === "snow")! as { item: Kind<"snow"> };
  const before = structuredClone(item);
  const thick = run(await fxKernel([{ ...item, fog: 5 }], opts(5)));
  assert.deepEqual(thick, run(await fxKernel([{ ...item, fog: 0 }], opts(5))));
  await fxKernel([item], opts(5));
  assert.deepEqual(item, before);
});

test("a morph and a layout that adds copies are refused", { timeout: 10000 }, async () => {
  const morph: Kind<"morph"> = { ...at, kind: "morph", to: 1, via: 0, dur: 2, mask: 0, style: 0, center: [0, 0, 0], radius: 5, softness: 1 };
  await assert.rejects(fxKernel([morph], opts(2)), /morph cannot/);
  await assert.rejects(fxKernel([{ ...pattern("volumetricKaleidoscope"), layout: "volumetricKaleidoscope" }], opts(2)), /pattern cannot/);
});

test("the comparison sees one altered constant in any kind's shader", { timeout: 60000 }, async t => {
  // One number per kind, as the shader prints it, and what it is changed to.
  const altered: [string, string, string][] = [
    ["dissolve", "0.012 ) + 0.006", "0.012 ) + 0.0062"], ["scan", "1.6", "1.61"], ["night", "0.14", "0.1402"], ["snow", "0.85", "0.851"],
    ["unroll", "0.35", "0.351"], ["ripple", "0.55", "0.551"],
  ];
  for (const [name, from, to] of altered) {
    const { item, times } = KINDS.find(k => k.name === name)!;
    const { source, values } = await fxShader([item], opts(times[1]));
    assert.ok(source.includes(from), `${name}'s shader has no ${from}`);
    const expected = run(twin(item, times[1]));
    same(name, run(kernelOf(source, values)), expected, 1e-5);
    assert.throws(() => same(name, run(kernelOf(source.replaceAll(from, to), values)), expected, 1e-5), (error: Error) => {
      t.diagnostic(`${from} -> ${to}: ${error.message}`);
      return error.message.includes(name);
    });
  }
  for (const { name, item, times: [time] } of PATTERNS) {
    const { source, values } = await fxShader([item], opts(time));
    const [from, to] = { twist: ["6.28318530718", "6.29"], fractalBreathing: ["0.018", "0.0182"], girihDecagon: ["0.38", "0.381"], displacementReveal: ["0.84", "0.841"] }[name];
    assert.ok(source.includes(from), `${name}'s shader has no ${from}`);
    const rows = changed(run(kernelOf(source, values))), out = run(kernelOf(source.replaceAll(from, to), values));
    assert.throws(() => {
      for (const i of rows) same(name, out.subarray(i * SPLAT_FLOATS, (i + 1) * SPLAT_FLOATS), handRow([item], time, i), 1e-4);
    }, (error: Error) => {
      t.diagnostic(`${from} -> ${to}: ${error.message}`);
      return error.message.includes(name);
    });
  }
});

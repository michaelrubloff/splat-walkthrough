import { TSL, type TslNode as N } from "@sparkjsdev/radix";
import {
  FX_DISSOLVE as Dissolve, FX_FLOW as Flow, FX_HASH as Hash, FX_LUMA, FX_NIGHT as Night, FX_RIPPLE as Ripple,
  FX_SCAN as Scan, FX_SNOW as Snow, FX_UNROLL as Unroll, fxUnitColor, nightLights, type FxItemOf, gradeFormula, weatherEnvelope, type Grade, type GradeMath,
} from "./fxMath.ts";

const { If, abs, asin, clamp, cos, cross, dot, exp, float, length, max, min, mix, mod,
  pow, select, sin, smoothstep, step, uint, vec2, vec3, vec4 } = TSL;

// The fields correspond to the GLSL inout arguments, in world meters with +Y up.
export type FxFields = { pos: N; scl: N; rgba: N; quat: N };

// GLSL twin: fxHashI. Cast the index directly to uint so high bits survive.
export function fxHashI(index: N, salt: N) {
  const x = uint(index).mul(uint(Hash.mul1)).add(uint(Hash.add)).add(uint(float(salt).mul(Hash.saltMul))).toVar();
  const shift = x.shiftRight(uint(Hash.shift1)).add(uint(Hash.shiftAdd));
  const y = x.shiftRight(shift).bitXor(x).mul(uint(Hash.mul2)).toVar();
  return float(y.shiftRight(uint(Hash.shift2)).bitXor(y)).div(float(Hash.norm));
}

export const fxHashWordCpu = (index: number, salt: number) => {
  const saltWord = Math.fround(Math.fround(salt) * Hash.saltMul) >>> 0;
  const x = (Math.imul(index >>> 0, Hash.mul1) + Hash.add + saltWord) >>> 0;
  const y = Math.imul((x >>> ((x >>> Hash.shift1) + Hash.shiftAdd)) ^ x, Hash.mul2) >>> 0;
  return ((y >>> Hash.shift2) ^ y) >>> 0;
};
export const fxHashCpu = (index: number, salt: number) =>
  Math.fround(Math.fround(fxHashWordCpu(index, salt)) / Math.fround(Hash.norm));

// GLSL twin: fxHash3.
const fxHash3 = (i: N) => vec3(fxHashI(i, 1), fxHashI(i, 2), fxHashI(i, 3));

// GLSL twin: fxSmooth.
function fxSmooth(x: N) {
  const u = clamp(x, 0, 1);
  return u.mul(u).mul(float(3).sub(u.mul(2)));
}

// GLSL twin: fxFlow.
function fxFlow(p: N, t: N) {
  return vec3(
    sin(p.y.mul(Flow.xFreqY).add(t.mul(Flow.xSpeedY))).add(sin(p.z.mul(Flow.xFreqZ).add(t.mul(Flow.xSpeedZ)))),
    sin(p.z.mul(Flow.yFreqZ).add(t.mul(Flow.ySpeedZ))).add(sin(p.x.mul(Flow.yFreqX).add(t.mul(Flow.ySpeedX)))),
    sin(p.x.mul(Flow.zFreqX).add(t.mul(Flow.zSpeedX))).add(sin(p.y.mul(Flow.zFreqY).add(t.mul(Flow.zSpeedY)))),
  ).mul(Flow.scale);
}

// GLSL twin: fxQuatRot.
const fxQuatRot = (q: N, v: N) => v.add(cross(q.xyz, cross(q.xyz, v).add(q.w.mul(v))).mul(2));

// GLSL twin: fxQuatMul. Both engines use xyzw.
export const fxQuatMul = (a: N, b: N) => vec4(a.w.mul(b.xyz).add(b.w.mul(a.xyz)).add(cross(a.xyz, b.xyz)),
  a.w.mul(b.w).sub(dot(a.xyz, b.xyz)));

// GLSL twin: fxAxisAngle.
const fxAxisAngle = (axis: N, angle: N) => vec4(axis.mul(sin(angle.mul(0.5))), cos(angle.mul(0.5)));

// GLSL twin: fxNormal.
function fxNormal(q: N, s: N) {
  const axis = select(s.x.lessThan(s.y).and(s.x.lessThan(s.z)), vec3(1, 0, 0),
    select(s.y.lessThan(s.z), vec3(0, 1, 0), vec3(0, 0, 1)));
  return fxQuatRot(q, axis);
}

// GLSL twin: fxLum.
const fxLum = (rgb: N) => dot(rgb, vec3(...FX_LUMA));

// GLSL twin: fxLit.
function fxLit(tint: N, gain: N, glowKey: N) {
  const n = tint.div(max(max(tint.r, max(tint.g, tint.b)), 0.001));
  const w = n.mul(n).mul(n);
  return n.mul(w.mul(w).mul(glowKey.mul(gain).sub(1)).add(1));
}

// GLSL twin: fxDissolveSplat.
export function fxDissolveSplat(i: N, t: N, t0: N, tBack: N, anchor: N, speed: N, reach: N,
  minY: N, edge: N, glowKey: N, fields: FxFields) {
  const { pos, scl, rgba } = fields;
  const d = length(pos.sub(anchor)).toVar();
  const outward = min(reach, speed.mul(max(0, t.sub(t0))));
  const back = speed.mul(Dissolve.backSpeedScale).mul(max(0, t.sub(tBack)));
  const front = max(0, outward.sub(back));
  const soft = float(Dissolve.softBase).add(fxHashI(i, Dissolve.softSalt).mul(Dissolve.softSpan));
  const k = fxSmooth(front.sub(d).div(soft)).mul(fxSmooth(pos.y.sub(minY).div(Dissolve.minYBand))).toVar();
  If(k.greaterThan(0), () => {
    const h = fxHash3(i).toVar();
    const shrink = fxSmooth(k.mul(Dissolve.shrinkRate));
    const loose = fxSmooth(k.sub(Dissolve.looseStart).div(Dissolve.looseSpan));
    const age = max(0, front.sub(d).div(speed));
    const drift = fxFlow(pos.mul(Dissolve.flowPosScale), t).mul(h.x.mul(Dissolve.flowSpan).add(Dissolve.flowBase))
      .add(vec3(0, h.y.mul(Dissolve.liftSpan).add(Dissolve.liftBase), 0));
    pos.addAssign(drift.mul(loose).mul(min(age, Dissolve.driftAgeMax).mul(Dissolve.driftAgeRate).add(Dissolve.driftAgeBase)));
    scl.assign(mix(scl, vec3(h.z.mul(Dissolve.scaleSpan).add(Dissolve.scaleBase)), shrink));
    rgba.a.mulAssign(mix(1, step(h.x, Dissolve.keepCut).mul(h.y.mul(Dissolve.alphaSpan).add(Dissolve.alphaBase)), loose));
    const rim = exp(abs(front.sub(d)).mul(-Dissolve.rimDecay)).mul(step(Dissolve.rimFrontMin, front)).mul(shrink);
    rgba.rgb.assign(mix(rgba.rgb, min(rgba.rgb.mul(Dissolve.moteLiftScale).add(vec3(...Dissolve.moteLiftAdd)), vec3(1)), loose));
    rgba.rgb.assign(mix(rgba.rgb, fxLit(vec3(...Dissolve.rimTint), Dissolve.rimGain, glowKey), rim.mul(min(1, edge))));
  });
  return fields;
}

// GLSL twin: fxScanSplat.
export function fxScanSplat(i: N, t: N, t0: N, fromPos: N, dir: N, speed: N, reach: N, depth: N,
  lowRgb: N, highRgb: N, glowKey: N, fields: FxFields) {
  const { pos, scl, rgba } = fields;
  const s = dot(pos.sub(fromPos), dir);
  const run = speed.mul(t.sub(t0));
  const fade = fxSmooth(run.sub(reach).div(max(depth, Scan.fadeDepthMin))).oneMinus().toVar();
  const behind = run.sub(s);
  fade.mulAssign(fxSmooth(s.div(Scan.originBand)).mul(fxSmooth(run.div(Scan.runBand))));
  If(behind.greaterThan(Scan.behindMin).and(fade.greaterThan(0)), () => {
    const k = fxSmooth(behind.div(Scan.leadBand)).mul(fxSmooth(behind.sub(depth).div(Scan.tailBand)).oneMinus()).mul(fade);
    const h = fxHash3(i);
    const band = sin(pos.y.mul(Scan.bandFreqY).add(t.mul(Scan.bandSpeed))).mul(0.5).add(0.5);
    const pt = mix(lowRgb, highRgb, band).mul(min(fxLum(rgba.rgb), 1).mul(Scan.lumSpan).add(Scan.lumBase));
    scl.assign(mix(scl, vec3(h.x.mul(Scan.scaleSpan).add(Scan.scaleBase)), k));
    rgba.rgb.assign(mix(rgba.rgb, min(pt, vec3(1)), k));
    rgba.a.assign(mix(rgba.a, Scan.alpha, k));
    const line = exp(abs(behind).mul(-Scan.lineDecay)).mul(fade);
    rgba.rgb.assign(mix(rgba.rgb, fxLit(mix(lowRgb, vec3(1), Scan.lineWhiteMix), Scan.lineGain, glowKey), line));
  });
  return fields;
}

const weatherWeight = (t: N, start: N, grow: N, end: N, melt: N) =>
  weatherEnvelope<N>(start, grow, end, melt, (a, span) => fxSmooth(t.sub(a).div(span)), (up, down) => up.mul(down.oneMinus()));

export const nightDark = (base: N, lum = min(fxLum(base), 1)) =>
  vec3(lum).mul(vec3(...Night.darkLumTint)).add(min(base, vec3(1)).mul(vec3(...Night.darkBaseTint)));
export const nightColor = (base: N, n: N, dark = nightDark(base)) => mix(base, min(dark, vec3(1)), n);
export function snowCold(rgb: N, w: N) {
  const base = min(rgb, vec3(1));
  return mix(base, min(vec3(fxLum(base)).mul(vec3(...Snow.coldLumTint)), vec3(1)), w.mul(Snow.coldMix));
}
export const snowHaze = (w: N, distance: N, fog: N) => w.mul(exp(distance.negate().mul(fog)).oneMinus());
export const snowHazeColor = (rgb: N, haze: N) => mix(rgb, vec3(...Snow.hazeRgb), haze);
export const snowBlend = (w: N) => min(1, w.mul(Snow.settleRamp));

/** Split the capture's mix(raw, mix(cold, hazeColor, h), r) around surface shading.
 * At full haze the sample contributes zero, so its cold weight can also be zero. */
export function snowSurfaceWeights(w: N, distance: N, fog: N) {
  const h = snowHaze(w, distance, fog);
  const r = snowBlend(w);
  const haze = r.mul(h);
  const cold = r.mul(h.oneMinus()).div(max(haze.oneMinus(), 1e-20));
  return { cold, haze };
}

// GLSL twin: fxNightCall, fxNightPick and fxNightSplat.
export function fxNightSplat(t: N, it: FxItemOf<"night">, glowKey: N, fields: FxFields) {
  const { pos, rgba } = fields;
  const n = weatherWeight(t, float(it.t0), it.fall, it.tDawn, it.rise);
  const lights = nightLights(it);
  If(n.greaterThan(0), () => {
    const base = rgba.rgb.toVar();
    const lum = min(fxLum(base), 1);
    const dark = nightDark(base, lum).toVar();
    const best = float(0).toVar();
    const lit = vec3(0).toVar();
    const spill = vec3(0).toVar();
    const mx = max(base.r, max(base.g, base.b));
    const flick = sin(t.mul(Night.pickFlickFreq1).add(pos.x.mul(Night.pickFlickPosX))).mul(Night.pickFlickAmp)
      .mul(sin(t.mul(Night.pickFlickFreq2))).add(Night.pickFlickBase);
    for (const p of lights) {
      const tint = vec3(...fxUnitColor(p.lit));
      const delta = pos.sub(vec3(...p.at));
      const distance = length(delta);
      const tol = float(p.tol);
      const match = smoothstep(tol.mul(Night.pickTolInner), tol, length(base.div(max(mx, 0.001)).sub(vec3(...fxUnitColor(p.rgb)))))
        .oneMinus().mul(step(Night.pickMinMax, mx)).mul(step(p.minY, pos.y)).toVar();
      if (p.normal) match.mulAssign(step(abs(dot(delta, vec3(...p.normal))), p.half));
      if (p.radius !== undefined) match.mulAssign(step(distance, float(p.radius)));
      // Repeated selections must not stack the same pool or emit twice.
      const pool = n.mul(Night.pickSpillStrength).div(pow(distance.div(p.reach), 2).add(1)).mul(tint);
      spill.assign(max(spill, pool));
      If(match.greaterThan(best), () => {
        lit.assign(fxLit(tint, float(p.gain).mul(flick), glowKey));
        best.assign(match);
      });
    }
    if (lights.length) dark.addAssign(spill.mul(lum.add(Night.pickSpillLumBase)));
    rgba.rgb.assign(mix(nightColor(base, n, dark), mix(base, lit, n), best));
  });
  return fields;
}

// GLSL twin: fxNightStarSplat.
export function fxNightStarSplat(i: N, t: N, cam: N, t0: N, fall: N, tDawn: N, rise: N, radius: N, glowKey: N) {
  const h = fxHash3(i).toVar();
  const az = h.x.mul(Night.starsTwoPi);
  const el = asin(mix(Night.starsMinSinEl, 1, h.y));
  const pos = cam.add(radius.mul(vec3(cos(az).mul(cos(el)), sin(el), sin(az).mul(cos(el)))));
  const n = fxSmooth(t.sub(t0.add(fall.mul(Night.starsFallDelay))).div(fall))
    .mul(fxSmooth(t.sub(tDawn).div(rise.mul(Night.starsRiseScale))).oneMinus());
  const tw = sin(t.mul(h.z.mul(Night.starsTwinkleFreqSpan).add(Night.starsTwinkleFreqBase)).add(h.x.mul(Night.starsTwinklePhase)))
    .mul(Night.starsTwinkleAmp).add(Night.starsTwinkleBase);
  const big = step(Night.starsBigCut, h.z);
  const scl = vec3(radius.mul(h.z.mul(Night.starsScaleSpan).add(Night.starsScaleBase).add(big.mul(Night.starsScaleBig))));
  const col = mix(vec3(...Night.starsCoolRgb), vec3(...Night.starsWarmRgb), h.y);
  return { pos, scl, rgba: vec4(mix(col, fxLit(col, Night.starsBigGain, glowKey), big).mul(tw), n) };
}

// The added surface already carries the light and track shading. Keep the falling snow's haze.
export function builtSnowHaze(t: N, cam: N, t0: N, grow: N, tMelt: N, melt: N, fog: N, { pos, rgba }: FxFields) {
  const w = weatherWeight(t, t0, grow, tMelt, melt);
  rgba.rgb.assign(snowHazeColor(rgba.rgb, snowHaze(w, length(pos.sub(cam)), fog).mul(snowBlend(w))));
}

// GLSL twin: fxSnowSettleSplat.
export function fxSnowSettleSplat(t: N, cam: N, t0: N, grow: N, tMelt: N, melt: N, fog: N, fields: FxFields) {
  const { pos, scl, quat, rgba } = fields;
  const w = weatherWeight(t, t0, grow, tMelt, melt);
  If(w.greaterThan(0), () => {
    const normal = fxNormal(quat, scl).toVar();
    If(dot(normal, cam.sub(pos)).lessThan(0), () => { normal.assign(normal.negate()); });
    const patch = sin(pos.x.mul(Snow.patchFreqX).add(sin(pos.z.mul(Snow.patchWarpZ)))).mul(Snow.patchAmp)
      .mul(sin(pos.z.mul(Snow.patchFreqZ))).add(Snow.patchBase);
    const snow = w.mul(smoothstep(Snow.upEdge0, Snow.upEdge1, normal.y))
      .mul(smoothstep(Snow.patchEdge0, Snow.patchEdge1, patch.add(w.mul(Snow.patchGrowBias))));
    const cold = snowCold(rgba.rgb, w);
    const c = mix(cold, vec3(...Snow.snowRgb), snow);
    const haze = snowHaze(w, length(pos.sub(cam)), fog);
    rgba.rgb.assign(mix(rgba.rgb, snowHazeColor(c, haze), snowBlend(w)));
  });
  return fields;
}

// GLSL twin: fxSnowFlakeSplat.
export function fxSnowFlakeSplat(i: N, t: N, cam: N, t0: N, grow: N, tMelt: N, melt: N, box: N, ground: N) {
  const h = fxHash3(i);
  const g = vec3(fxHashI(i, Snow.flakeSaltAppear), fxHashI(i, Snow.flakeSaltSpeed), fxHashI(i, Snow.flakeSaltSize)).toVar();
  const p = h.mul(box).toVar();
  p.y.subAssign(g.y.mul(Snow.flakeFallSpan).add(Snow.flakeFallBase).mul(t));
  p.x.addAssign(sin(t.mul(g.x.add(Snow.flakeSwayXFreqBase)).add(g.z.mul(Snow.flakeSwayPhase))).mul(Snow.flakeSwayAmp)
    .add(t.mul(Snow.flakeWindX)));
  p.z.addAssign(cos(t.mul(g.z.add(Snow.flakeSwayZFreqBase)).add(g.x.mul(Snow.flakeSwayPhase))).mul(Snow.flakeSwayAmp));
  const lo = cam.sub(box.mul(0.5)).toVar();
  lo.y.assign(ground.sub(Snow.flakeGroundPad));
  p.assign(lo.add(mod(p.sub(lo), box)));
  const w = fxSmooth(t.sub(t0).div(grow.mul(Snow.flakeGrowScale))).mul(fxSmooth(t.sub(tMelt).div(melt)).oneMinus());
  const nearFade = smoothstep(Snow.flakeNearEdge0, Snow.flakeNearEdge1, length(p.sub(cam)));
  const scl = vec3(g.z.mul(Snow.flakeScaleSpan).add(Snow.flakeScaleBase));
  const alpha = float(Snow.flakeAlpha).mul(step(g.x, w)).mul(nearFade).mul(smoothstep(0, Snow.flakeGroundFadeTop, p.y.sub(ground)));
  return { pos: p, scl, rgba: vec4(vec3(...Snow.flakeRgb), alpha) };
}

const GRADE_NODES: GradeMath<N> = {
  num: x => float(x), add: (a, b) => a.add(b), sub: (a, b) => a.sub(b), mul: (a, b) => a.mul(b), div: (a, b) => a.div(b),
  min: (a, b) => min(a, b), max: (a, b) => max(a, b), keep: a => a.toVar(),
};

/** The stored RGB transform shared by the capture and fitted surfaces. */
export function gradeColorNode(color: N, grade: Grade, weight: N) {
  const c = color.toVar();
  return vec3(...gradeFormula(GRADE_NODES, [c.r, c.g, c.b], grade, weight));
}

/** Only the color changes. src/fxMath.ts gradeFormula is the arithmetic, shared with the CPU. */
export function fxGradeSplat(t: N, t0: N, grow: N, tClear: N, clearS: N, grade: Grade, fields: FxFields) {
  const { rgba } = fields;
  const w = weatherWeight(t, t0, grow, tClear, clearS).toVar();
  If(w.greaterThan(0), () => {
    rgba.rgb.assign(gradeColorNode(rgba.rgb, grade, w));
  });
  return fields;
}

// GLSL twin: fxUnrollSplat.
export function fxUnrollSplat(i: N, t: N, t0: N, fromPos: N, axis: N, speed: N, lead: N, zone: N, twist: N,
  reach: N, glowKey: N, fields: FxFields) {
  const { pos, scl, rgba, quat } = fields;
  const rel = pos.sub(fromPos);
  const s = dot(rel, axis).toVar();
  const front = lead.add(speed.mul(max(0, t.sub(t0))));
  const k = fxSmooth(s.sub(front).div(zone)).mul(fxSmooth(front.sub(reach).div(speed)).oneMinus());
  If(k.greaterThan(0), () => {
    const h = fxHash3(i).toVar();
    const radial = rel.sub(s.mul(axis));
    const ang = k.mul(k).mul(twist).mul(h.x.sub(0.5).mul(Unroll.twistJitter).add(1));
    const turned = radial.mul(cos(ang)).add(cross(axis, radial).mul(sin(ang)));
    pos.assign(fromPos.add(s.mul(axis)).add(turned.mul(h.z.mul(Unroll.radialSpan).add(Unroll.radialBase).mul(k).mul(k).add(1)))
      .add(axis.mul(k.mul(k).mul(h.y.mul(Unroll.axisSpan).add(Unroll.axisBase)))));
    quat.assign(fxQuatMul(fxAxisAngle(axis, ang), quat));
    const big = max(scl.x, max(scl.y, scl.z)).toVar();
    scl.mulAssign(mix(1, Unroll.scaleMin, k));
    rgba.a.mulAssign(fxSmooth(k.sub(Unroll.alphaStart).div(Unroll.alphaSpan)).oneMinus()
      .mul(step(Unroll.bigCut, big).mul(fxSmooth(k.mul(Unroll.bigFadeRate))).oneMinus()));
    const edge = exp(abs(s.sub(front)).mul(-Unroll.edgeDecay)).mul(fxSmooth(k.mul(Unroll.edgeRamp)));
    rgba.rgb.assign(mix(rgba.rgb, fxLit(vec3(...Unroll.edgeTint), Unroll.edgeGain, glowKey), edge.mul(Unroll.edgeMix)));
  });
  return fields;
}

// GLSL twin: fxRippleSplat.
export function fxRippleSplat(t: N, t0: N, anchor: N, speed: N, amp: N, wave: N, life: N, fields: FxFields) {
  const { pos, rgba } = fields;
  const rel = pos.sub(anchor).toVar();
  const r = length(rel.xz);
  const age = t.sub(t0);
  const reached = speed.mul(age).sub(r);
  const env = fxSmooth(reached.div(Ripple.frontBand)).mul(exp(max(reached, 0).negate().div(speed.mul(life).mul(Ripple.decayFrac))))
    .mul(fxSmooth(age.sub(life).div(Ripple.endBand)).oneMinus()).div(r.mul(Ripple.distFalloff).add(1));
  If(env.greaterThan(0), () => {
    const ph = float(Ripple.twoPi).mul(reached).div(wave);
    const a = amp.mul(env);
    const outw = select(r.greaterThan(Ripple.radialEps), rel.xz.div(r), vec2(0));
    pos.y.addAssign(a.mul(sin(ph)));
    pos.xz.addAssign(outw.mul(a).mul(Ripple.radialScale).mul(cos(ph)));
    const crest = env.mul(sin(ph));
    rgba.rgb.assign(min(rgba.rgb.mul(crest.mul(Ripple.crestBright).add(1))
      .add(max(crest, 0).mul(env).mul(vec3(...Ripple.crestTint))), max(rgba.rgb, vec3(1))));
  });
  return fields;
}

/**
 * Shared portal per-splat equations: constants, GLSL functions and a TypeScript centre evaluator.
 *
 * One copy read by both the Spark engines (src/portalFx.ts) and the PlayCanvas adapter (shader + CPU sorter).
 * No three.js, no Spark, no PlayCanvas and no DOM, so Node scripts and every engine's bundler can import it directly.
 *
 * Every splat's state is a closed-form function of its index, the film's clock, the portal's clock and the lens pose
 * ([pure-time]). The GLSL functions take all inputs and outputs explicitly (no hardcoded uniform names), and the
 * TypeScript evaluator mirrors their float32 arithmetic so the CPU sorter and GPU vertex shader compute the same
 * moved centres.
 */
import type { PortalClock, PortalLook } from "./track.ts";

export type Vec3Tuple = readonly [number, number, number];
export type Vec3Mut = [number, number, number];

export type PortalPose = {
  /** Portal disc centre in world metres. */
  C: Vec3Tuple;
  /** Portal +X unit axis in world coordinates. */
  EX: Vec3Tuple;
  /** Portal +Y unit axis in world coordinates. */
  EY: Vec3Tuple;
  /** Portal +Z unit normal in world coordinates, pointing toward the `from` side. */
  N: Vec3Tuple;
  /** Maximum open radius, metres. */
  radius: number;
  /** Floor height in the portal's local frame, metres (negative of disc centre height above floor). */
  ground: number;
  /** Portal timing in seconds on the film clock. */
  clock: PortalClock;
};

// ---- constants shared by the GLSL functions and the TypeScript evaluator ----

/** 32-bit unsigned PCG-style index hash constants. */
export const PORTAL_HASH = {
  mul1: 747796405,
  add: 2891336453,
  saltMul: 977,
  shift1: 28,
  shiftAdd: 4,
  mul2: 277803737,
  shift2: 22,
  norm: 4294967295,
} as const;

/** Timing, lifetimes, envelopes and radius thresholds (seconds / metres). */
export const PORTAL_TIMING = {
  minRadius: 0.004,
  openRadius: 0.012,
  igniteFadeStart: -0.03,
  igniteFadeEnd: 0.08,
  ringLifeBase: 0.16,
  ringLifeSpan: 0.42,
  sparkLifeBase: 0.45,
  sparkLifeSpan: 1.0,
  sparkTrailStep: 0.011,
  sparkBirthLead: 0.02,
  sparkBusyOpenTail: 0.7,
  sparkBusyClosePeak: 0.55,
  sparkBusyCloseHalf: 0.2,
  sparkRateMin: 0.3,
  sparkRateMax: 1.0,
  sparkTailMax: 1.6,
  peelRushBase: 0.38,
  peelRushSpan: 0.5,
  peelFlightLifeBase: 0.35,
  peelFlightLifeSpan: 0.9,
  peelOrbitFadeStart: 0.4,
  peelOrbitFadeEnd: 1.8,
} as const;

/** Peeled capture splat fate thresholds (from hash salt 29). */
export const PORTAL_FATES = {
  orbit: 0.012,
  flier: 0.065,
} as const;

/** Trajectories, drag, gravity, ground bounce, ring geometry and peel displacement. */
export const PORTAL_MOTION = {
  twoPi: 6.2831853,
  phaseTwoPi: 6.28,
  drag: 1.7,
  gravity: 2.3,
  groundOffset: 0.012,
  bounceRestitution: 0.25,
  ringRadiusBase: 0.012,
  ringRadiusArc: 0.05,
  ringRadiusJitter: 0.01,
  ringZBase: 0.012,
  ringZSpan: 0.035,
  sparkZBase: 0.02,
  sparkTangentBase: 1.4,
  sparkTangentSpan: 4.2,
  sparkTangentScale: 1.6,
  sparkRadialBase: 0.2,
  sparkRadialSpan: 1.3,
  sparkNormalBase: -0.1,
  sparkNormalSpan: 1.1,
  hazeSpin: 0.4,
  hazeZ: 0.03,
  peelRayEps: 1e-4,
  peelMaxBehind: 40.0,
  peelSwirlBase: 1.2,
  peelSwirlSpan: 2.4,
  peelMinRim: 0.02,
  peelRimJitter: 0.06,
  peelNormalBase: 0.015,
  peelNormalSpan: 0.03,
  peelOrbitSpinBase: 0.8,
  peelOrbitSpinSpan: 0.4,
  peelOrbitWobJitter: 0.05,
  peelOrbitWobAmp: 0.03,
  peelOrbitWobFreqBase: 3.0,
  peelOrbitWobFreqSpan: 4.0,
  peelFlightTangentBase: 1.2,
  peelFlightTangentSpan: 3.6,
  peelFlightRadialBase: 0.2,
  peelFlightRadialSpan: 1.2,
  peelFlightNormalBase: -0.1,
  peelFlightNormalSpan: 1.0,
} as const;

/** Ember colour ramp, hot arcs, scales, opacity and surface light constants. */
export const PORTAL_COLORS = {
  emberMidStop: 0.45,
  arcBase: 0.3,
  arcAmp: 0.7,
  arcFreq1: 3.0,
  arcModAmp: 1.9,
  arcFreq2: 2.0,
  arcSpeed2: -0.7,
  arcSpeed1: 0.4,
  ringEmberBase: 0.75,
  ringEmberHot: 0.7,
  ringAlphaBase: 0.15,
  ringAlphaHot: 0.85,
  ringKeepBase: 0.25,
  ringKeepArc: 0.75,
  ringKeepRadiusMax: 0.3,
  ringScaleBase: 0.0035,
  ringScaleHot: 0.009,
  sparkRateArcBase: 0.35,
  sparkRateArcSpan: 0.65,
  sparkEmberAge: 0.9,
  sparkEmberTail: 0.12,
  sparkAlphaRadiusBase: 0.35,
  sparkAlphaRadiusSpan: 0.65,
  sparkScaleMax: 0.0085,
  sparkScaleAgeFade: 0.55,
  sparkScaleTailBase: 0.45,
  sparkScaleTailSpan: 0.55,
  hazeRgbScale: 0.9,
  hazeAlpha: 0.03,
  hazeArcSpin: -2.2,
  hazeRadiusMin: 0.05,
  hazeRadiusMax: 0.4,
  hazeScaleBase: 0.1,
  hazeScaleAmp: 0.02,
  hazeScaleFreq: 9.0,
  surfaceFlickBase: 0.82,
  surfaceFlickAmp: 0.18,
  surfaceFlickFreq1: 23.0,
  surfaceFlickFreq2: 7.3,
  surfaceFlickPhase2: 1.0,
  surfaceFalloff: 0.9,
  surfaceWarmMax: 0.98,
  surfaceMixGain: 1.6,
  surfaceMixMax: 0.7,
  peelSmallMin: 0.0035,
  peelSmallMax: 0.016,
  peelSmallFactor: 0.5,
  peelOwnLift: 1.2,
  peelOrbitFlickFreqBase: 9.0,
  peelOrbitFlickFreqSpan: 14.0,
  peelOrbitEmberBase: 0.1,
  peelOrbitEmberFlick: 0.5,
  peelOrbitAlphaBase: 0.55,
  peelOrbitAlphaFlick: 0.45,
  peelOrbitScaleBase: 0.45,
  peelOrbitScaleFlick: 0.4,
  peelFlierHeatStart: 0.55,
  peelBurnHeatScale: 0.3,
  peelBurnHeatStart: 0.7,
  peelFlightEmberBase: 0.1,
  peelFlightEmberAge: 0.9,
  peelFlierAlphaScale: 0.9,
  peelFlierFadeStart: 0.55,
  peelBurnFadeStart: 0.7,
  peelBurnFadeEnd: 1.15,
  peelBurnScaleFactor: 1.7,
  peelFlightScaleFade: 0.5,
} as const;

/** Half-float bloom pass constants and edge-on glow easing. */
export const PORTAL_GLOW = {
  defaultKey: 1.05,
  brightCap: 1.5,
  downsample: 4,
  minTargetSize: 8,
  spreads: [1.0, 2.2, 4.5] as readonly number[],
  unitDivisor: 1400,
  blurCenterWeight: 0.227,
  blurTap1Offset: 1.385,
  blurTap1Weight: 0.316,
  blurTap2Offset: 3.231,
  blurTap2Weight: 0.0703,
  nearBase: 0.3,
  nearSpan: 0.7,
  nearHalfDist: 0.7,
} as const;

/** Total procedural splats in the ring mesh (ring points + spark trail points + at least 1 haze blob). */
export const portalRingCount = (look: Pick<PortalLook, "ring" | "sparks" | "trail" | "haze">): number =>
  look.ring + look.sparks * look.trail + Math.max(1, look.haze);

/** Ease the ring's glow as the lens nears its plane so an edge-on stack of sparks does not burn out the frame. */
export const portalGlowStrength = (glow: number, planeDist: number): number => {
  const d = Math.abs(planeDist);
  return glow * (PORTAL_GLOW.nearBase + PORTAL_GLOW.nearSpan * (d / (d + PORTAL_GLOW.nearHalfDist)));
};

/** Extract a portal's world frame and parameters from a FilmDef portal entry (column-major 4x4 matrix). */
export const portalPoseFromDef = (portal: {
  radius: number;
  matrix: readonly number[];
  ground: number;
  clock: PortalClock;
}): PortalPose => {
  const m = portal.matrix;
  return {
    EX: [m[0], m[1], m[2]],
    EY: [m[4], m[5], m[6]],
    N: [m[8], m[9], m[10]],
    C: [m[12], m[13], m[14]],
    radius: portal.radius,
    ground: portal.ground,
    clock: portal.clock,
  };
};

// ---- GLSL generation ----

const glFloat = (x: number): string => (Number.isInteger(x) ? `${x}.0` : String(x));
const glSigned = (x: number): string => (x < 0 ? `- ${glFloat(-x)}` : `+ ${glFloat(x)}`);
const glVec3 = (c: readonly number[]): string => `vec3(${c.map((x) => x.toFixed(4)).join(", ")})`;

/**
 * 32-bit unsigned index hash in GLSL ES 3.00 (both uint and int overloads), matching `portalHash` bit-for-bit.
 * Exported so other shared splat modules reuse one hash definition under their own function name without colliding
 * when portals and effects compile into the same shader.
 */
export const portalHashGlsl = (fnName = "pHash"): string => {
  const H = PORTAL_HASH;
  return /* glsl */ `
float ${fnName}(uint n, float salt) {
  uint x = n * ${H.mul1}u + ${H.add}u + uint(salt * ${glFloat(H.saltMul)});
  x = ((x >> ((x >> ${H.shift1}u) + ${H.shiftAdd}u)) ^ x) * ${H.mul2}u;
  x = (x >> ${H.shift2}u) ^ x;
  return float(x) / ${glFloat(H.norm)};
}
float ${fnName}(int n, float salt) {
  return ${fnName}(uint(n), salt);
}
`.trim();
};

/**
 * Common GLSL helpers: 32-bit unsigned index hash, easing/radius curve, ember colour ramp and hot-arc modulation.
 * Valid GLSL ES 3.00 with no hardcoded uniform names.
 */
export const portalCommonGlsl = (L: Pick<PortalLook, "ember">): string => {
  const C = PORTAL_COLORS;
  return /* glsl */ `
${portalHashGlsl("pHash")}
float pEase(float x) { x = clamp(x, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x) * (1.0 - x); }
float pSmooth(float x) { x = clamp(x, 0.0, 1.0); return x * x * (3.0 - 2.0 * x); }
// the ring's radius at time t: the same curve as src/portalState.ts radiusAt (clk = ignite, openS, close, closeS)
float pRadius(float t, vec4 clk, float rm) {
  return rm * pEase((t - clk.x) / clk.y) * (1.0 - pSmooth((t - clk.z) / clk.w));
}
vec3 pEmber(float u) { // white-hot -> mid -> dying as u goes 0 -> 1
  vec3 c = mix(${glVec3(L.ember[0])}, ${glVec3(L.ember[1])}, smoothstep(0.0, ${glFloat(C.emberMidStop)}, u));
  return mix(c, ${glVec3(L.ember[2])}, smoothstep(${glFloat(C.emberMidStop)}, 1.0, u));
}
// how hot the ring is at an angle in its own turning frame: a few bright arcs and thin stretches, slowly shifting
float pArc(float a, float t) {
  return ${glFloat(C.arcBase)} + ${glFloat(C.arcAmp)} * pSmooth(0.5 + 0.5 * sin(${glFloat(C.arcFreq1)} * a + ${glFloat(C.arcModAmp)} * sin(${glFloat(C.arcFreq2)} * a ${glSigned(C.arcSpeed2)} * t) ${glSigned(C.arcSpeed1)} * t));
}
`.trim();
};

/**
 * GLSL per-splat functions for the procedural ring mesh (ring points, spark trajectories with ground bounce, haze).
 * Requires `portalCommonGlsl(L)` ahead of it in the shader.
 */
export const portalRingGlsl = (
  L: Pick<PortalLook, "ring" | "sparks" | "trail" | "haze" | "hazeRgb" | "spin">,
): string => {
  const N_RING = L.ring;
  const N_SPARK = L.sparks;
  const TRAIL = L.trail;
  const N_HAZE = Math.max(1, L.haze);
  const T = PORTAL_TIMING;
  const M = PORTAL_MOTION;
  const C = PORTAL_COLORS;
  return /* glsl */ `
vec3 portalLocalToWorld(vec3 p, vec3 C, vec3 EX, vec3 EY, vec3 N) {
  return C + EX * p.x + EY * p.y + N * p.z;
}
void portalRingSplat(
  int i,
  float t,
  vec4 clk,
  float RM,
  float sgn,
  float gain,
  float gnd,
  out vec3 outCenter,
  out vec3 outScales,
  out vec4 outRgba
) {
  float R = pRadius(t, clk, RM);
  float tEnd = clk.z + clk.w;
  float lit = smoothstep(clk.x ${glSigned(T.igniteFadeStart)}, clk.x ${glSigned(T.igniteFadeEnd)}, t) * step(${glFloat(T.minRadius)}, R);
  const float SPIN = ${L.spin.toFixed(4)};
  vec3 p = vec3(0.0); vec3 rgb = vec3(0.0); float a = 0.0; float sc = 0.0;
  if (i < ${N_RING}) {
    // the ring: a ragged band of hot points turning with it, thick and bright in its hot arcs
    float life = ${glFloat(T.ringLifeBase)} + ${glFloat(T.ringLifeSpan)} * pHash(i, 1.0);
    float cyc = t / life + pHash(i, 2.0);
    float n = floor(cyc);
    float ph = cyc - n;
    float a0 = pHash(i, 3.0 + n) * ${glFloat(M.twoPi)};
    float w = pArc(a0, t);
    float ang = a0 + SPIN * t;
    float rr = R * (1.0 + (${glFloat(M.ringRadiusBase)} + ${glFloat(M.ringRadiusArc)} * w) * (pHash(i, 4.0 + n) - 0.5)) + ${glFloat(M.ringRadiusJitter)} * (pHash(i, 5.0) - 0.5);
    p = vec3(cos(ang) * rr, sin(ang) * rr, sgn * (${glFloat(M.ringZBase)} + ${glFloat(M.ringZSpan)} * pHash(i, 6.0)));
    float hot = (1.0 - ph) * w;
    rgb = pEmber(${glFloat(C.ringEmberBase)} - ${glFloat(C.ringEmberHot)} * hot);
    a = (${glFloat(C.ringAlphaBase)} + ${glFloat(C.ringAlphaHot)} * hot) * lit * step(pHash(i, 7.0 + n), (${glFloat(C.ringKeepBase)} + ${glFloat(C.ringKeepArc)} * w) * smoothstep(0.0, ${glFloat(C.ringKeepRadiusMax)}, R / RM));
    sc = ${glFloat(C.ringScaleBase)} + ${glFloat(C.ringScaleHot)} * hot;
  } else if (i < ${N_RING + N_SPARK * TRAIL}) {
    // sparks thrown off along the turn; TRAIL points per spark, each a little behind the last
    int k = i - ${N_RING};
    int s = k / ${TRAIL};
    int j = k - s * ${TRAIL};
    float life = ${glFloat(T.sparkLifeBase)} + ${glFloat(T.sparkLifeSpan)} * pHash(s, 11.0);
    float cyc = t / life + pHash(s, 12.0);
    float n = floor(cyc);
    float ageHead = (cyc - n) * life;
    float tb = t - ageHead;
    float age = ageHead - float(j) * ${glFloat(T.sparkTrailStep)};
    float Rb = pRadius(tb, clk, RM);
    float a0 = pHash(s, 14.0 + n) * ${glFloat(M.twoPi)};
    // many while it opens and while it collapses, fewer while it holds; more from the hot arcs
    float busy = max(1.0 - smoothstep(clk.x + clk.y, clk.x + clk.y + ${glFloat(T.sparkBusyOpenTail)}, tb), ${glFloat(T.sparkBusyClosePeak)} * smoothstep(clk.z - ${glFloat(T.sparkBusyCloseHalf)}, clk.z + ${glFloat(T.sparkBusyCloseHalf)}, tb));
    float rate = mix(${glFloat(T.sparkRateMin)}, ${glFloat(T.sparkRateMax)}, busy) * (${glFloat(C.sparkRateArcBase)} + ${glFloat(C.sparkRateArcSpan)} * pArc(a0, tb));
    if (age > 0.0 && tb > clk.x - ${glFloat(T.sparkBirthLead)} && tb < tEnd && pHash(s, 13.0 + n) < rate) {
      float ang = a0 + SPIN * tb;
      vec3 er = vec3(cos(ang), sin(ang), 0.0);
      vec3 et = vec3(-sin(ang), cos(ang), 0.0);
      float v = ${glFloat(M.sparkTangentBase)} + ${glFloat(M.sparkTangentSpan)} * pHash(s, 15.0 + n) * pHash(s, 18.0 + n) * ${glFloat(M.sparkTangentScale)};
      vec3 vel = et * v + er * (${glFloat(M.sparkRadialBase)} + ${glFloat(M.sparkRadialSpan)} * pHash(s, 16.0 + n)) + vec3(0.0, 0.0, sgn * (${glFloat(M.sparkNormalBase)} + ${glFloat(M.sparkNormalSpan)} * pHash(s, 17.0 + n)));
      float drag = ${glFloat(M.drag)};
      float ad = (1.0 - exp(-drag * age)) / drag;
      p = er * Rb + vec3(0.0, 0.0, sgn * ${glFloat(M.sparkZBase)}) + vel * ad + vec3(0.0, -1.0, 0.0) * ${glFloat(M.gravity)} * age * age;
      float gy = gnd + ${glFloat(M.groundOffset)};
      if (p.y < gy) p.y = gy + ${glFloat(M.bounceRestitution)} * (gy - p.y);
      float uu = age / life;
      float tail = 1.0 - float(j) / float(${TRAIL});
      rgb = pEmber(uu * ${glFloat(C.sparkEmberAge)} + ${glFloat(C.sparkEmberTail)} * (1.0 - tail));
      a = (1.0 - uu) * tail * (${glFloat(C.sparkAlphaRadiusBase)} + ${glFloat(C.sparkAlphaRadiusSpan)} * Rb / RM);
      sc = ${glFloat(C.sparkScaleMax)} * (1.0 - ${glFloat(C.sparkScaleAgeFade)} * uu) * (${glFloat(C.sparkScaleTailBase)} + ${glFloat(C.sparkScaleTailSpan)} * tail);
    }
  } else {
    int g = i - ${N_RING + N_SPARK * TRAIL};
    float a0 = float(g) / float(${N_HAZE}) * ${glFloat(M.twoPi)};
    float ang = a0 + ${glFloat(M.hazeSpin)} * t;
    p = vec3(cos(ang) * R, sin(ang) * R, sgn * ${glFloat(M.hazeZ)});
    rgb = ${glVec3(L.hazeRgb)} / gain * ${glFloat(C.hazeRgbScale)};
    a = ${glFloat(C.hazeAlpha)} * lit * pArc(a0 ${glSigned(C.hazeArcSpin)} * t, t) * smoothstep(${glFloat(C.hazeRadiusMin)}, ${glFloat(C.hazeRadiusMax)}, R / RM);
    sc = ${glFloat(C.hazeScaleBase)} + ${glFloat(C.hazeScaleAmp)} * sin(t * ${glFloat(C.hazeScaleFreq)} + float(g));
  }
  outCenter = p;
  outScales = vec3(sc);
  outRgba = vec4(rgb * (i < ${N_RING + N_SPARK * TRAIL} ? gain : 1.0), a);
}
void portalRingSplatWorld(
  int i,
  float t,
  vec4 clk,
  float RM,
  float sgn,
  float gain,
  float gnd,
  vec3 C,
  vec3 EX,
  vec3 EY,
  vec3 N,
  out vec3 outCenter,
  out vec3 outScales,
  out vec4 outRgba
) {
  vec3 localPos;
  portalRingSplat(i, t, clk, RM, sgn, gain, gnd, localPos, outScales, outRgba);
  outCenter = portalLocalToWorld(localPos, C, EX, EY, N);
}
`.trim();
};

/**
 * GLSL per-splat functions for captured places: surface light from the ring and the opening peel (displacement,
 * particle fates, scale and colour change). Requires `portalCommonGlsl(L)` ahead of it in the shader.
 */
export const portalPlaceGlsl = (L: Pick<PortalLook, "spin" | "lightTint">): string => {
  const T = PORTAL_TIMING;
  const F = PORTAL_FATES;
  const M = PORTAL_MOTION;
  const C = PORTAL_COLORS;
  return /* glsl */ `
void portalSurfaceLight(vec3 pos, float t, float R, float RM, vec3 C, float light, inout vec3 rgb) {
  // the ring's light on real surfaces: tinted, flickering, falling off with distance; never above white, so
  // lit surfaces do not trip the glow
  if (light > 0.0 && R > ${glFloat(T.minRadius)}) {
    float dC = length(pos - C);
    float flick = ${glFloat(C.surfaceFlickBase)} + ${glFloat(C.surfaceFlickAmp)} * sin(t * ${glFloat(C.surfaceFlickFreq1)}) * sin(t * ${glFloat(C.surfaceFlickFreq2)} + ${glFloat(C.surfaceFlickPhase2)});
    float fall = (R / RM) * flick * light / (1.0 + ${glFloat(C.surfaceFalloff)} * dC * dC);
    vec3 warm = min(rgb * ${glVec3(L.lightTint[0])} + ${glVec3(L.lightTint[1])}, vec3(${glFloat(C.surfaceWarmMax)}));
    rgb = mix(rgb, warm, clamp(fall * ${glFloat(C.surfaceMixGain)}, 0.0, ${glFloat(C.surfaceMixMax)}));
  }
}
float portalPeelFade(float start, float end, float t) {
  return 1.0 - smoothstep(start, end, t);
}
void portalPeelSplat(
  int i,
  float t,
  vec4 clk,
  float RM,
  float R,
  float gain,
  vec3 cam,
  vec3 C,
  vec3 N,
  vec3 EX,
  vec3 EY,
  inout vec3 pos,
  inout vec3 scl,
  inout vec4 rgba
) {
  const float SPIN = ${L.spin.toFixed(4)};
  vec3 rel = pos - cam;
  float dn = dot(rel, N);
  float pd = dot(C - cam, N);
  if (dn < -${glFloat(M.peelRayEps)}) {
    float s = pd / dn;
    if (s > 0.0 && s < 1.0 && length(rel) * (1.0 - s) < ${glFloat(M.peelMaxBehind)}) {
      vec3 q = cam + rel * s - C;
      float rho = length(q);
      if (rho < RM) {
        float tau = 1.0 - pow(max(0.0, 1.0 - rho / RM), 1.0 / 3.0);
        float age = t - (clk.x + clk.y * tau);
        if (age > 0.0) {
          float d1 = ${glFloat(T.peelRushBase)} + ${glFloat(T.peelRushSpan)} * pHash(i, 21.0);
          float k = smoothstep(0.0, d1, age);
          float ar = min(age, d1);
          float phi = atan(dot(q, EY), dot(q, EX)) + (${glFloat(M.peelSwirlBase)} + ${glFloat(M.peelSwirlSpan)} * pHash(i, 22.0)) * ar * SPIN;
          float rim = max(R, ${glFloat(M.peelMinRim)}) * (1.0 + ${glFloat(M.peelRimJitter)} * (pHash(i, 23.0) - 0.5));
          float r = mix(rho, rim, k * k);
          vec3 er = EX * cos(phi) + EY * sin(phi);
          vec3 et = -EX * sin(phi) + EY * cos(phi);
          // three fates: most burn away at the rim still in their own colour; some fly off as sparks; a few
          // turn with the ring for a moment, so the ring is briefly made of the place itself
          float fate = pHash(i, 29.0);
          bool orbit = fate < ${glFloat(F.orbit)};
          bool flier = !orbit && fate < ${glFloat(F.flier)};
          float a2 = max(0.0, age - d1);
          vec3 flat_ = scl * s;
          float small = max(${glFloat(C.peelSmallMin)}, min(${glFloat(C.peelSmallMax)}, length(flat_) * ${glFloat(C.peelSmallFactor)}));
          vec3 own = rgba.rgb * ${glFloat(C.peelOwnLift)};
          if (orbit) {
            float w = SPIN * (${glFloat(M.peelOrbitSpinBase)} + ${glFloat(M.peelOrbitSpinSpan)} * pHash(i, 25.0));
            float ph2 = phi + w * a2;
            float wob = 1.0 + ${glFloat(M.peelOrbitWobJitter)} * (pHash(i, 32.0) - 0.5) + ${glFloat(M.peelOrbitWobAmp)} * sin(a2 * (${glFloat(M.peelOrbitWobFreqBase)} + ${glFloat(M.peelOrbitWobFreqSpan)} * pHash(i, 26.0)) + ${glFloat(M.phaseTwoPi)} * pHash(i, 27.0));
            vec3 er2 = EX * cos(ph2) + EY * sin(ph2);
            pos = C + er2 * (r * wob) + N * (${glFloat(M.peelNormalBase)} + ${glFloat(M.peelNormalSpan)} * pHash(i, 28.0));
            float fl = 0.5 + 0.5 * sin(t * (${glFloat(C.peelOrbitFlickFreqBase)} + ${glFloat(C.peelOrbitFlickFreqSpan)} * pHash(i, 30.0)) + ${glFloat(M.phaseTwoPi)} * pHash(i, 31.0));
            float fade = portalPeelFade(clk.x + clk.y + ${glFloat(T.peelOrbitFadeStart)}, clk.x + clk.y + ${glFloat(T.peelOrbitFadeEnd)}, t);
            rgba.rgb = mix(own, pEmber(${glFloat(C.peelOrbitEmberBase)} + ${glFloat(C.peelOrbitEmberFlick)} * fl) * gain, k * k);
            rgba.a = mix(rgba.a, ${glFloat(C.peelOrbitAlphaBase)} + ${glFloat(C.peelOrbitAlphaFlick)} * fl, k) * fade;
            scl = mix(flat_, vec3(small * (${glFloat(C.peelOrbitScaleBase)} + ${glFloat(C.peelOrbitScaleFlick)} * fl)), k);
          } else {
            float life = ${glFloat(T.peelFlightLifeBase)} + ${glFloat(T.peelFlightLifeSpan)} * pHash(i, 24.0);
            float v = ${glFloat(M.peelFlightTangentBase)} + ${glFloat(M.peelFlightTangentSpan)} * pHash(i, 25.0);
            vec3 vel = et * v + er * (${glFloat(M.peelFlightRadialBase)} + ${glFloat(M.peelFlightRadialSpan)} * pHash(i, 26.0)) + N * (${glFloat(M.peelFlightNormalBase)} + ${glFloat(M.peelFlightNormalSpan)} * pHash(i, 27.0));
            float drag = ${glFloat(M.drag)};
            float ad = (1.0 - exp(-drag * a2)) / drag;
            pos = C + er * r + N * (${glFloat(M.peelNormalBase)} + ${glFloat(M.peelNormalSpan)} * pHash(i, 28.0)) + vel * ad + vec3(0.0, -1.0, 0.0) * ${glFloat(M.gravity)} * a2 * a2;
            float uu = a2 / life;
            float heat = flier ? smoothstep(${glFloat(C.peelFlierHeatStart)}, 1.0, k) : ${glFloat(C.peelBurnHeatScale)} * smoothstep(${glFloat(C.peelBurnHeatStart)}, 1.0, k);
            vec3 ember = pEmber(clamp(${glFloat(C.peelFlightEmberBase)} + ${glFloat(C.peelFlightEmberAge)} * uu, 0.0, 1.0)) * (flier ? gain : 1.0);
            rgba.rgb = mix(own, ember, heat);
            rgba.a *= flier ? ${glFloat(C.peelFlierAlphaScale)} * portalPeelFade(${glFloat(C.peelFlierFadeStart)}, 1.0, uu) : portalPeelFade(${glFloat(C.peelBurnFadeStart)} * d1, ${glFloat(C.peelBurnFadeEnd)} * d1, age);
            scl = mix(flat_, vec3(small * (flier ? 1.0 : ${glFloat(C.peelBurnScaleFactor)})), k * k) * (1.0 - ${glFloat(C.peelFlightScaleFade)} * clamp(uu, 0.0, 1.0));
          }
        }
      }
    }
  }
}
void portalPlaceSplat(
  int i,
  float t,
  vec4 clk,
  float RM,
  float gain,
  vec3 cam,
  vec3 C,
  vec3 N,
  vec3 EX,
  vec3 EY,
  float tear,
  float light,
  inout vec3 pos,
  inout vec3 scl,
  inout vec4 rgba
) {
  float R = pRadius(t, clk, RM);
  portalSurfaceLight(pos, t, R, RM, C, light, rgba.rgb);
  if (tear > 0.0) {
    portalPeelSplat(i, t, clk, RM, R, gain, cam, C, N, EX, EY, pos, scl, rgba);
  }
}
`.trim();
};

/** Complete GLSL library of portal per-splat functions (common + ring + place). */
export const portalMathGlsl = (L: PortalLook): string =>
  `${portalCommonGlsl(L)}\n${portalRingGlsl(L)}\n${portalPlaceGlsl(L)}`;

/** Fragment shaders for the keyed half-float bloom pass (shared by Spark and PlayCanvas). */
export const portalBloomBrightFrag = (key: number = PORTAL_GLOW.defaultKey): string =>
  `uniform sampler2D tex; uniform vec2 px; varying vec2 vUv;\n` +
  `vec3 pick(vec2 o){ vec3 c = texture2D(tex, vUv + o * px).rgb; return min(max(c - vec3(${key.toFixed(4)}), vec3(0.0)), vec3(${glFloat(PORTAL_GLOW.brightCap)})); }\n` +
  `void main(){ gl_FragColor = vec4((pick(vec2(-1.,-1.)) + pick(vec2(1.,-1.)) + pick(vec2(-1.,1.)) + pick(vec2(1.,1.))) * 0.25, 1.0); }`;

export const PORTAL_BLOOM_BLUR_FRAG =
  `uniform sampler2D tex; uniform vec2 dir; varying vec2 vUv;\n` +
  `void main(){ vec3 c = texture2D(tex, vUv).rgb * ${glFloat(PORTAL_GLOW.blurCenterWeight)};\n` +
  `  c += (texture2D(tex, vUv + dir * ${glFloat(PORTAL_GLOW.blurTap1Offset)}).rgb + texture2D(tex, vUv - dir * ${glFloat(PORTAL_GLOW.blurTap1Offset)}).rgb) * ${glFloat(PORTAL_GLOW.blurTap1Weight)};\n` +
  `  c += (texture2D(tex, vUv + dir * ${glFloat(PORTAL_GLOW.blurTap2Offset)}).rgb + texture2D(tex, vUv - dir * ${glFloat(PORTAL_GLOW.blurTap2Offset)}).rgb) * ${glFloat(PORTAL_GLOW.blurTap2Weight)};\n` +
  `  gl_FragColor = vec4(c, 1.0); }`;

export const PORTAL_BLOOM_ADD_FRAG =
  `uniform sampler2D glow; uniform float k; varying vec2 vUv;\n` +
  `void main(){ gl_FragColor = vec4(texture2D(glow, vUv).rgb * k, 1.0); }`;

// ---- TypeScript float32-matching evaluator for CPU splat sorting ----

const f32 = Math.fround;
const HASH_NORM_F32 = f32(PORTAL_HASH.norm);
const TWO_PI_32 = f32(PORTAL_MOTION.twoPi);
const PHASE_TWO_PI_32 = f32(PORTAL_MOTION.phaseTwoPi);
const DRAG_32 = f32(PORTAL_MOTION.drag);
const GRAVITY_32 = f32(PORTAL_MOTION.gravity);
const GROUND_OFFSET_32 = f32(PORTAL_MOTION.groundOffset);
const BOUNCE_32 = f32(PORTAL_MOTION.bounceRestitution);
const ORBIT_FATE_32 = f32(PORTAL_FATES.orbit);
const PEEL_RAY_EPS_32 = f32(PORTAL_MOTION.peelRayEps);
const PEEL_MAX_BEHIND_32 = f32(PORTAL_MOTION.peelMaxBehind);
const PEEL_MIN_RIM_32 = f32(PORTAL_MOTION.peelMinRim);
const ONE_THIRD_32 = f32(1 / 3);

const clamp01_32 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : f32(x));
const mix32 = (a: number, b: number, u: number): number => f32(a + f32(f32(b - a) * u));

/** 32-bit unsigned index hash matching GLSL `pHash` bit-for-bit. */
export const portalHash = (index: number, salt: number): number => {
  const s = Math.trunc(f32(f32(salt) * PORTAL_HASH.saltMul)) >>> 0;
  let x = (Math.imul(index >>> 0, PORTAL_HASH.mul1) + PORTAL_HASH.add + s) >>> 0;
  x = Math.imul((x >>> ((x >>> PORTAL_HASH.shift1) + PORTAL_HASH.shiftAdd)) ^ x, PORTAL_HASH.mul2) >>> 0;
  x = ((x >>> PORTAL_HASH.shift2) ^ x) >>> 0;
  return f32(f32(x) / HASH_NORM_F32);
};

export const portalEase = (x: number): number => {
  const c = clamp01_32(x);
  const m = f32(1 - c);
  return f32(1 - f32(f32(m * m) * m));
};

export const portalSmooth = (x: number): number => {
  const c = clamp01_32(x);
  return f32(f32(c * c) * f32(3 - f32(2 * c)));
};

export const portalSmoothstep = (edge0: number, edge1: number, x: number): number =>
  portalSmooth(f32(f32(x - edge0) / f32(edge1 - edge0)));

/** Portal ring radius at time t, matching GLSL `pRadius`. */
export const portalRadius = (t: number, clock: PortalClock, rm: number): number => {
  const t32 = f32(t);
  const cx = f32(clock.ignite);
  const cy = f32(clock.openS);
  const cz = f32(clock.close);
  const cw = f32(clock.closeS);
  const rm32 = f32(rm);
  return f32(f32(rm32 * portalEase(f32(f32(t32 - cx) / cy))) * f32(1 - portalSmooth(f32(f32(t32 - cz) / cw))));
};

/** Hot-arc weight at angle a and time t, matching GLSL `pArc`. */
export const portalArc = (a: number, t: number): number => {
  const a32 = f32(a);
  const t32 = f32(t);
  const inner = f32(Math.sin(f32(f32(f32(PORTAL_COLORS.arcFreq2) * a32) + f32(f32(PORTAL_COLORS.arcSpeed2) * t32))));
  const outer = f32(
    Math.sin(
      f32(
        f32(f32(f32(PORTAL_COLORS.arcFreq1) * a32) + f32(f32(PORTAL_COLORS.arcModAmp) * inner)) +
          f32(f32(PORTAL_COLORS.arcSpeed1) * t32),
      ),
    ),
  );
  return f32(f32(PORTAL_COLORS.arcBase) + f32(f32(PORTAL_COLORS.arcAmp) * portalSmooth(f32(0.5 + f32(0.5 * outer)))));
};

export type PortalRingLook = Pick<PortalLook, "ring" | "sparks" | "trail" | "haze" | "spin">;
export type PortalPeelLook = Pick<PortalLook, "spin">;

/**
 * Frame-precomputed evaluator for zero-allocation CPU loops over millions of splats.
 * Holds float32-rounded portal pose, clock, radius, lens position and spin for one frame.
 */
export type PortalFrameEval = {
  readonly t: number;
  readonly R: number;
  readonly rm: number;
  readonly gnd: number;
  readonly side: number;
  readonly spin: number;
  readonly clkX: number;
  readonly clkY: number;
  readonly clkZ: number;
  readonly clkW: number;
  readonly tOpen: number;
  readonly tEnd: number;
  readonly pd: number;
  readonly camX: number;
  readonly camY: number;
  readonly camZ: number;
  readonly cX: number;
  readonly cY: number;
  readonly cZ: number;
  readonly exX: number;
  readonly exY: number;
  readonly exZ: number;
  readonly eyX: number;
  readonly eyY: number;
  readonly eyZ: number;
  readonly nX: number;
  readonly nY: number;
  readonly nZ: number;
  readonly nRing: number;
  readonly nSpark: number;
  readonly trail: number;
  readonly nHaze: number;
  /** Write local-frame centre of ring particle `index` into `out` and return it. */
  ringCenterLocal: (index: number, out: Vec3Mut) => Vec3Mut;
  /** Write world-space centre of ring particle `index` into `out` and return it. */
  ringCenter: (index: number, out: Vec3Mut) => Vec3Mut;
  /**
   * Evaluate one capture splat's peeled world centre into `out`.
   * With visibleOnly, a fully faded splat keeps its captured centre and returns false.
   * Returns `true` if the splat peeled (moved); returns `false` and writes `(px, py, pz)` into `out` otherwise.
   */
  peelCenter: (index: number, px: number, py: number, pz: number, out: Vec3Mut, visibleOnly?: boolean) => boolean;
};

/** Precompute per-frame float32 portal state for fast per-splat centre evaluation. */
export const createPortalFrameEval = (
  pose: PortalPose,
  look: PortalRingLook,
  t: number,
  lens: Vec3Tuple,
  side = 1,
): PortalFrameEval => {
  const t32 = f32(t);
  const clkX = f32(pose.clock.ignite);
  const clkY = f32(pose.clock.openS);
  const clkZ = f32(pose.clock.close);
  const clkW = f32(pose.clock.closeS);
  const rm = f32(pose.radius);
  const gnd = f32(pose.ground);
  const sgn = f32(side);
  const spin = f32(Number(look.spin.toFixed(4)));
  const R = portalRadius(t32, pose.clock, rm);
  const tOpen = f32(clkX + clkY);
  const tEnd = f32(clkZ + clkW);

  const camX = f32(lens[0]);
  const camY = f32(lens[1]);
  const camZ = f32(lens[2]);
  const cX = f32(pose.C[0]);
  const cY = f32(pose.C[1]);
  const cZ = f32(pose.C[2]);
  const exX = f32(pose.EX[0]);
  const exY = f32(pose.EX[1]);
  const exZ = f32(pose.EX[2]);
  const eyX = f32(pose.EY[0]);
  const eyY = f32(pose.EY[1]);
  const eyZ = f32(pose.EY[2]);
  const nX = f32(pose.N[0]);
  const nY = f32(pose.N[1]);
  const nZ = f32(pose.N[2]);

  const pd = f32(f32(f32(cX - camX) * nX) + f32(f32(cY - camY) * nY) + f32(f32(cZ - camZ) * nZ));

  const nRing = look.ring;
  const nSpark = look.sparks;
  const trail = look.trail;
  const nHaze = Math.max(1, look.haze);
  const nRingSparks = nRing + nSpark * trail;

  const busyOpenEnd = f32(tOpen + f32(PORTAL_TIMING.sparkBusyOpenTail));
  const busyCloseA = f32(clkZ - f32(PORTAL_TIMING.sparkBusyCloseHalf));
  const busyCloseB = f32(clkZ + f32(PORTAL_TIMING.sparkBusyCloseHalf));
  const birthMin = f32(clkX - f32(PORTAL_TIMING.sparkBirthLead));
  const gy = f32(gnd + GROUND_OFFSET_32);
  const rimBase = Math.max(R, PEEL_MIN_RIM_32);

  const ringCenterLocal = (index: number, out: Vec3Mut): Vec3Mut => {
    const i = index | 0;
    if (i < nRing) {
      const life = f32(f32(PORTAL_TIMING.ringLifeBase) + f32(f32(PORTAL_TIMING.ringLifeSpan) * portalHash(i, 1)));
      const cyc = f32(f32(t32 / life) + portalHash(i, 2));
      const n = Math.floor(cyc);
      const a0 = f32(portalHash(i, f32(3 + n)) * TWO_PI_32);
      const w = portalArc(a0, t32);
      const ang = f32(a0 + f32(spin * t32));
      const h4 = portalHash(i, f32(4 + n));
      const h5 = portalHash(i, 5);
      const spread = f32(f32(PORTAL_MOTION.ringRadiusBase) + f32(f32(PORTAL_MOTION.ringRadiusArc) * w));
      const rr = f32(
        f32(R * f32(1 + f32(spread * f32(h4 - 0.5)))) +
          f32(f32(PORTAL_MOTION.ringRadiusJitter) * f32(h5 - 0.5)),
      );
      out[0] = f32(f32(Math.cos(ang)) * rr);
      out[1] = f32(f32(Math.sin(ang)) * rr);
      out[2] = f32(sgn * f32(f32(PORTAL_MOTION.ringZBase) + f32(f32(PORTAL_MOTION.ringZSpan) * portalHash(i, 6))));
      return out;
    }
    if (i < nRingSparks) {
      const k = i - nRing;
      const s = (k / trail) | 0;
      const j = k - s * trail;
      const life = f32(f32(PORTAL_TIMING.sparkLifeBase) + f32(f32(PORTAL_TIMING.sparkLifeSpan) * portalHash(s, 11)));
      const cyc = f32(f32(t32 / life) + portalHash(s, 12));
      const n = Math.floor(cyc);
      const ageHead = f32(f32(cyc - n) * life);
      const tb = f32(t32 - ageHead);
      const age = f32(ageHead - f32(f32(j) * f32(PORTAL_TIMING.sparkTrailStep)));
      const a0 = f32(portalHash(s, f32(14 + n)) * TWO_PI_32);
      const busy = Math.max(
        f32(1 - portalSmoothstep(tOpen, busyOpenEnd, tb)),
        f32(f32(PORTAL_TIMING.sparkBusyClosePeak) * portalSmoothstep(busyCloseA, busyCloseB, tb)),
      );
      const rate = f32(
        mix32(f32(PORTAL_TIMING.sparkRateMin), f32(PORTAL_TIMING.sparkRateMax), busy) *
          f32(f32(PORTAL_COLORS.sparkRateArcBase) + f32(f32(PORTAL_COLORS.sparkRateArcSpan) * portalArc(a0, tb))),
      );
      if (age > 0 && tb > birthMin && tb < tEnd && portalHash(s, f32(13 + n)) < rate) {
        const Rb = portalRadius(tb, pose.clock, rm);
        const ang = f32(a0 + f32(spin * tb));
        const erX = f32(Math.cos(ang));
        const erY = f32(Math.sin(ang));
        const etX = f32(-erY);
        const etY = erX;
        const h15 = portalHash(s, f32(15 + n));
        const h18 = portalHash(s, f32(18 + n));
        const v = f32(
          f32(PORTAL_MOTION.sparkTangentBase) +
            f32(f32(f32(f32(PORTAL_MOTION.sparkTangentSpan) * h15) * h18) * f32(PORTAL_MOTION.sparkTangentScale)),
        );
        const vr = f32(f32(PORTAL_MOTION.sparkRadialBase) + f32(f32(PORTAL_MOTION.sparkRadialSpan) * portalHash(s, f32(16 + n))));
        const vn = f32(sgn * f32(f32(PORTAL_MOTION.sparkNormalBase) + f32(f32(PORTAL_MOTION.sparkNormalSpan) * portalHash(s, f32(17 + n)))));
        const velX = f32(f32(etX * v) + f32(erX * vr));
        const velY = f32(f32(etY * v) + f32(erY * vr));
        const ad = f32(f32(1 - f32(Math.exp(f32(-DRAG_32 * age)))) / DRAG_32);
        const px = f32(f32(erX * Rb) + f32(velX * ad));
        let py = f32(f32(f32(erY * Rb) + f32(velY * ad)) + f32(f32(-GRAVITY_32 * age) * age));
        const pz = f32(f32(sgn * f32(PORTAL_MOTION.sparkZBase)) + f32(vn * ad));
        if (py < gy) py = f32(gy + f32(BOUNCE_32 * f32(gy - py)));
        out[0] = px;
        out[1] = py;
        out[2] = pz;
        return out;
      }
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      return out;
    }
    const g = i - nRingSparks;
    const a0 = f32(f32(f32(g) / f32(nHaze)) * TWO_PI_32);
    const ang = f32(a0 + f32(f32(PORTAL_MOTION.hazeSpin) * t32));
    out[0] = f32(f32(Math.cos(ang)) * R);
    out[1] = f32(f32(Math.sin(ang)) * R);
    out[2] = f32(sgn * f32(PORTAL_MOTION.hazeZ));
    return out;
  };

  const ringCenter = (index: number, out: Vec3Mut): Vec3Mut => {
    ringCenterLocal(index, out);
    const lx = out[0];
    const ly = out[1];
    const lz = out[2];
    out[0] = f32(f32(f32(cX + f32(exX * lx)) + f32(eyX * ly)) + f32(nX * lz));
    out[1] = f32(f32(f32(cY + f32(exY * lx)) + f32(eyY * ly)) + f32(nY * lz));
    out[2] = f32(f32(f32(cZ + f32(exZ * lx)) + f32(eyZ * ly)) + f32(nZ * lz));
    return out;
  };

  // Same three opacity envelopes as portalPeelSplat. The default evaluator still
  // returns trajectories after fade-out for direct CPU/shader position comparisons.
  const fade = (start: number, end: number, value: number) => f32(1 - portalSmoothstep(start, end, value));
  const orbitFade = fade(f32(tOpen + f32(PORTAL_TIMING.peelOrbitFadeStart)),
    f32(tOpen + f32(PORTAL_TIMING.peelOrbitFadeEnd)), t32);
  const peelFade = (index: number, fate: number, rush: number, age: number, flightAge: number) => {
    if (fate < ORBIT_FATE_32) return orbitFade;
    if (fate < f32(PORTAL_FATES.flier)) {
      const life = f32(f32(PORTAL_TIMING.peelFlightLifeBase) + f32(f32(PORTAL_TIMING.peelFlightLifeSpan) * portalHash(index, 24)));
      return fade(f32(PORTAL_COLORS.peelFlierFadeStart), 1, f32(flightAge / life));
    }
    return fade(f32(f32(PORTAL_COLORS.peelBurnFadeStart) * rush), f32(f32(PORTAL_COLORS.peelBurnFadeEnd) * rush), age);
  };
  const peelCenter = (index: number, px: number, py: number, pz: number, out: Vec3Mut, visibleOnly = false): boolean => {
    const posX = f32(px);
    const posY = f32(py);
    const posZ = f32(pz);
    const relX = f32(posX - camX);
    const relY = f32(posY - camY);
    const relZ = f32(posZ - camZ);
    const dn = f32(f32(relX * nX) + f32(relY * nY) + f32(relZ * nZ));
    if (dn < -PEEL_RAY_EPS_32) {
      const s = f32(pd / dn);
      const relLen = f32(Math.sqrt(f32(f32(relX * relX) + f32(relY * relY) + f32(relZ * relZ))));
      if (s > 0 && s < 1 && f32(relLen * f32(1 - s)) < PEEL_MAX_BEHIND_32) {
        const qX = f32(f32(camX + f32(relX * s)) - cX);
        const qY = f32(f32(camY + f32(relY * s)) - cY);
        const qZ = f32(f32(camZ + f32(relZ * s)) - cZ);
        const rho = f32(Math.sqrt(f32(f32(qX * qX) + f32(qY * qY) + f32(qZ * qZ))));
        if (rho < rm) {
          const base = Math.max(0, f32(1 - f32(rho / rm)));
          const tau = f32(1 - f32(Math.pow(base, ONE_THIRD_32)));
          const age = f32(t32 - f32(clkX + f32(clkY * tau)));
          if (age > 0) {
            const i = index | 0;
            const d1 = f32(f32(PORTAL_TIMING.peelRushBase) + f32(f32(PORTAL_TIMING.peelRushSpan) * portalHash(i, 21)));
            const fate = portalHash(i, 29);
            const a2 = Math.max(0, f32(age - d1));
            if (visibleOnly && peelFade(i, fate, d1, age, a2) === 0) {
              out[0] = posX;
              out[1] = posY;
              out[2] = posZ;
              return false;
            }
            const k = portalSmoothstep(0, d1, age);
            const ar = Math.min(age, d1);
            const qDotY = f32(f32(qX * eyX) + f32(qY * eyY) + f32(qZ * eyZ));
            const qDotX = f32(f32(qX * exX) + f32(qY * exY) + f32(qZ * exZ));
            const swirl = f32(f32(PORTAL_MOTION.peelSwirlBase) + f32(f32(PORTAL_MOTION.peelSwirlSpan) * portalHash(i, 22)));
            const phi = f32(f32(Math.atan2(qDotY, qDotX)) + f32(f32(swirl * ar) * spin));
            const rim = f32(rimBase * f32(1 + f32(f32(PORTAL_MOTION.peelRimJitter) * f32(portalHash(i, 23) - 0.5))));
            const r = mix32(rho, rim, f32(k * k));
            const cPhi = f32(Math.cos(phi));
            const sPhi = f32(Math.sin(phi));
            const erX = f32(f32(exX * cPhi) + f32(eyX * sPhi));
            const erY = f32(f32(exY * cPhi) + f32(eyY * sPhi));
            const erZ = f32(f32(exZ * cPhi) + f32(eyZ * sPhi));
            const etX = f32(f32(-exX * sPhi) + f32(eyX * cPhi));
            const etY = f32(f32(-exY * sPhi) + f32(eyY * cPhi));
            const etZ = f32(f32(-exZ * sPhi) + f32(eyZ * cPhi));
            const nOff = f32(f32(PORTAL_MOTION.peelNormalBase) + f32(f32(PORTAL_MOTION.peelNormalSpan) * portalHash(i, 28)));
            if (fate < ORBIT_FATE_32) {
              const w = f32(spin * f32(f32(PORTAL_MOTION.peelOrbitSpinBase) + f32(f32(PORTAL_MOTION.peelOrbitSpinSpan) * portalHash(i, 25))));
              const ph2 = f32(phi + f32(w * a2));
              const wobArg = f32(
                f32(a2 * f32(f32(PORTAL_MOTION.peelOrbitWobFreqBase) + f32(f32(PORTAL_MOTION.peelOrbitWobFreqSpan) * portalHash(i, 26)))) +
                  f32(PHASE_TWO_PI_32 * portalHash(i, 27)),
              );
              const wob = f32(
                f32(1 + f32(f32(PORTAL_MOTION.peelOrbitWobJitter) * f32(portalHash(i, 32) - 0.5))) +
                  f32(f32(PORTAL_MOTION.peelOrbitWobAmp) * f32(Math.sin(wobArg))),
              );
              const cPh2 = f32(Math.cos(ph2));
              const sPh2 = f32(Math.sin(ph2));
              const er2X = f32(f32(exX * cPh2) + f32(eyX * sPh2));
              const er2Y = f32(f32(exY * cPh2) + f32(eyY * sPh2));
              const er2Z = f32(f32(exZ * cPh2) + f32(eyZ * sPh2));
              const rw = f32(r * wob);
              out[0] = f32(f32(cX + f32(er2X * rw)) + f32(nX * nOff));
              out[1] = f32(f32(cY + f32(er2Y * rw)) + f32(nY * nOff));
              out[2] = f32(f32(cZ + f32(er2Z * rw)) + f32(nZ * nOff));
            } else {
              const v = f32(f32(PORTAL_MOTION.peelFlightTangentBase) + f32(f32(PORTAL_MOTION.peelFlightTangentSpan) * portalHash(i, 25)));
              const vr = f32(f32(PORTAL_MOTION.peelFlightRadialBase) + f32(f32(PORTAL_MOTION.peelFlightRadialSpan) * portalHash(i, 26)));
              const vn = f32(f32(PORTAL_MOTION.peelFlightNormalBase) + f32(f32(PORTAL_MOTION.peelFlightNormalSpan) * portalHash(i, 27)));
              const velX = f32(f32(f32(etX * v) + f32(erX * vr)) + f32(nX * vn));
              const velY = f32(f32(f32(etY * v) + f32(erY * vr)) + f32(nY * vn));
              const velZ = f32(f32(f32(etZ * v) + f32(erZ * vr)) + f32(nZ * vn));
              const ad = f32(f32(1 - f32(Math.exp(f32(-DRAG_32 * a2)))) / DRAG_32);
              const grav = f32(f32(-GRAVITY_32 * a2) * a2);
              out[0] = f32(f32(f32(cX + f32(erX * r)) + f32(nX * nOff)) + f32(velX * ad));
              out[1] = f32(f32(f32(f32(cY + f32(erY * r)) + f32(nY * nOff)) + f32(velY * ad)) + grav);
              out[2] = f32(f32(f32(cZ + f32(erZ * r)) + f32(nZ * nOff)) + f32(velZ * ad));
            }
            return true;
          }
        }
      }
    }
    out[0] = posX;
    out[1] = posY;
    out[2] = posZ;
    return false;
  };

  return {
    t: t32,
    R,
    rm,
    gnd,
    side: sgn,
    spin,
    clkX,
    clkY,
    clkZ,
    clkW,
    tOpen,
    tEnd,
    pd,
    camX,
    camY,
    camZ,
    cX,
    cY,
    cZ,
    exX,
    exY,
    exZ,
    eyX,
    eyY,
    eyZ,
    nX,
    nY,
    nZ,
    nRing,
    nSpark,
    trail,
    nHaze,
    ringCenterLocal,
    ringCenter,
    peelCenter,
  };
};

/** Evaluate one ring / spark / haze splat's local centre at time `t`. */
export const evalRingCenterLocal = (
  index: number,
  t: number,
  side: number,
  pose: PortalPose,
  look: PortalRingLook,
  out: Vec3Mut = [0, 0, 0],
): Vec3Mut => createPortalFrameEval(pose, look, t, [0, 0, 0], side).ringCenterLocal(index, out);

/** Evaluate one ring / spark / haze splat's world centre at time `t`. */
export const evalRingCenter = (
  index: number,
  t: number,
  side: number,
  pose: PortalPose,
  look: PortalRingLook,
  out: Vec3Mut = [0, 0, 0],
): Vec3Mut => createPortalFrameEval(pose, look, t, [0, 0, 0], side).ringCenter(index, out);

/**
 * Evaluate one capture splat's moved world centre at time `t` and lens position `lens`.
 * Returns `true` if the splat peeled; otherwise writes `pos` into `out` and returns `false`.
 */
export const evalPeelCenter = (
  index: number,
  pos: Vec3Tuple,
  t: number,
  lens: Vec3Tuple,
  pose: PortalPose,
  look: PortalPeelLook,
  out: Vec3Mut = [0, 0, 0],
): boolean =>
  createPortalFrameEval(pose, { ring: 0, sparks: 0, trail: 1, haze: 1, spin: look.spin }, t, lens, 1).peelCenter(
    index,
    pos[0],
    pos[1],
    pos[2],
    out,
  );

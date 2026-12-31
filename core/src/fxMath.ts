/**
 * Shared effect per-splat equations: constants, GLSL functions and float32 CPU center evaluators.
 *
 * One copy read by both the Spark engines (src/fxlib.ts) and the PlayCanvas adapter (shader + CPU sorter).
 * No three.js, no Spark, no PlayCanvas and no DOM, so Node scripts and every engine's bundler can import it directly.
 *
 * Every splat's state is a closed-form function of its index, the film's clock and the lens pose ([pure-time]).
 * The GLSL functions take all inputs and outputs explicitly (no hardcoded uniform names), and the TypeScript
 * evaluators mirror their float32 arithmetic for every effect kind that moves splats (dissolve, unroll, ripple on
 * capture splats; snow flakes and night stars on procedural splats; scan and night/snow capture passes do not move
 * splat centers). Reuses the single 32-bit unsigned index hash defined in src/portalMath.ts.
 */
import {
  PORTAL_HASH,
  portalHash,
  portalHashGlsl,
  portalSmooth,
  portalSmoothstep,
  type Vec3Mut,
  type Vec3Tuple,
} from "./portalMath.ts";
import { fxWindow, MAX_NIGHT_PICKS, type FxDef, type FxItem } from "./track.ts";

export { PORTAL_HASH as FX_HASH, portalHash as fxHash, portalSmooth as fxSmooth, portalSmoothstep as fxSmoothstep };
export type { Vec3Mut, Vec3Tuple };

export type FxItemOf<K extends FxItem["kind"]> = Extract<FxItem, { kind: K }>;

/** What a single scan can retain at a chosen time. Pattern layout and a night's pick and extras refine the kind. */
export const FX_SAVE = {
  dissolve: { save: "yes", sentence: "Dust freezes at the chosen moment." },
  scan: { save: "yes", sentence: "The scan wave freezes at the chosen moment." },
  unroll: { save: "yes", sentence: "The unroll freezes at the chosen moment." },
  ripple: { save: "yes", sentence: "The ripple freezes at the chosen moment." },
  night: {
    save: "partly", sentence: "The night color stays. Stars and the sky cannot be saved.",
    pick: { save: "partly", sentence: "The night color stays, and so does the lit pick. Stars and the sky cannot be saved." },
  },
  fog: { save: "no", sentence: "Fog and mist are in the air, not on the scan. They cannot be saved." },
  builtSnow: { save: "no", sentence: "Built snow lives in an added file. Saving the scan leaves it out." },
  snow: { save: "partly", sentence: "Settled snow uses this lens position. Haze and falling flakes cannot be saved." },
  grade: { save: "yes", sentence: "The grade is saved into the splats' colors." },
  pattern: {
    save: "yes", sentence: "The pattern freezes at the chosen moment.",
    volumetric: { save: "partly", sentence: "Each copy adds splats. Added copies lose their view-dependent shine." },
    passthrough: { save: "no", sentence: "This pattern leaves the scan unchanged." },
  },
  morph: { save: "no", sentence: "A morph shows two scans. Save each place separately." },
  formation: { save: "no", sentence: "Splats gathered into a graphic belong to the film, not to a look." },
} as const satisfies Record<FxItem["kind"], {
  save: "yes" | "partly" | "no"; sentence: string;
  volumetric?: { save: "partly"; sentence: string }; passthrough?: { save: "no"; sentence: string }; pick?: { save: "partly"; sentence: string };
}>;

// ---- constants shared by the GLSL functions and the TypeScript evaluators ----

/** Kinds that also change a sky file drawn with the place (its light and weather; nothing of it is moved). */
export const FX_ON_SKY: readonly FxItem["kind"][] = ["night", "snow", "grade"];

/** Smooth turning sine flow field used by dissolve drift. */
export const FX_FLOW = {
  xFreqY: 0.9,
  xSpeedY: 0.7,
  xFreqZ: 0.6,
  xSpeedZ: -0.4,
  yFreqZ: 0.8,
  ySpeedZ: 0.5,
  yFreqX: 0.7,
  ySpeedX: 0.3,
  zFreqX: 0.9,
  zSpeedX: -0.6,
  zFreqY: 0.5,
  zSpeedY: 0.45,
  scale: 0.5,
} as const;

/** Rec. 601 luma weights used by scan, night, snow and grade. */
export const FX_LUMA: readonly [number, number, number] = [0.299, 0.587, 0.114];

/** Dissolve-to-dust constants. */
export const FX_DISSOLVE = {
  backSpeedScale: 1.25,
  softBase: 1.0,
  softSpan: 1.6,
  softSalt: 4.0,
  minYBand: 1.2,
  shrinkRate: 3.0,
  looseStart: 0.2,
  looseSpan: 0.8,
  flowPosScale: 0.6,
  flowBase: 0.25,
  flowSpan: 0.5,
  liftBase: 0.35,
  liftSpan: 0.5,
  driftAgeBase: 0.4,
  driftAgeRate: 0.9,
  driftAgeMax: 2.5,
  scaleBase: 0.006,
  scaleSpan: 0.012,
  keepCut: 0.45,
  alphaBase: 0.35,
  alphaSpan: 0.45,
  rimDecay: 1.6,
  rimFrontMin: 0.02,
  moteLiftScale: 1.25,
  moteLiftAdd: [0.1, 0.08, 0.05] as readonly [number, number, number],
  rimTint: [1.0, 0.9, 0.7] as readonly [number, number, number],
  rimGain: 2.4,
} as const;

/** Scan-wave constants (capture colors and scales only; centers do not move). */
export const FX_SCAN = {
  fadeDepthMin: 1.0,
  originBand: 0.5,
  runBand: 1.0,
  behindMin: -0.6,
  leadBand: 0.5,
  tailBand: 3.0,
  bandFreqY: 2.6,
  bandSpeed: -1.5,
  lumBase: 0.55,
  lumSpan: 0.45,
  scaleBase: 0.008,
  scaleSpan: 0.006,
  alpha: 0.9,
  lineDecay: 9.0,
  lineWhiteMix: 0.45,
  lineGain: 2.2,
} as const;

/** Night capture darkening, color pick, procedural star dome and sky backdrop constants. */
export const FX_NIGHT = {
  darkLumTint: [0.1, 0.14, 0.3] as readonly [number, number, number],
  darkBaseTint: [0.05, 0.06, 0.1] as readonly [number, number, number],
  pickTolInner: 0.6,
  pickMinMax: 0.22,
  pickSpillStrength: 0.42,
  pickSpillLumBase: 0.25,
  pickFlickBase: 0.93,
  pickFlickAmp: 0.07,
  pickFlickFreq1: 31.0,
  pickFlickPosX: 0.7,
  pickFlickFreq2: 13.0,
  starsTwoPi: 6.2831853,
  starsMinSinEl: 0.04,
  starsFallDelay: 0.25,
  starsRiseScale: 0.6,
  starsTwinkleBase: 0.75,
  starsTwinkleAmp: 0.25,
  starsTwinkleFreqBase: 2.0,
  starsTwinkleFreqSpan: 5.0,
  starsTwinklePhase: 40.0,
  starsBigCut: 0.93,
  starsScaleBase: 0.0005,
  starsScaleSpan: 0.0005,
  starsScaleBig: 0.0007,
  starsCoolRgb: [0.8, 0.88, 1.0] as readonly [number, number, number],
  starsWarmRgb: [1.0, 0.92, 0.8] as readonly [number, number, number],
  starsBigGain: 1.9,
  skyZenithPow: 0.45,
  skyGroundScale: 0.8,
  skyGroundSlope: 5.0,
} as const;

/** Snow settling (capture colors only) and procedural falling flakes constants. */
export const FX_SNOW = {
  patchBase: 0.55,
  patchAmp: 0.45,
  patchFreqX: 1.7,
  patchWarpZ: 1.3,
  patchFreqZ: 1.9,
  upEdge0: 0.55,
  upEdge1: 0.85,
  patchEdge0: 0.15,
  patchEdge1: 0.6,
  patchGrowBias: 0.9,
  coldLumTint: [0.86, 0.92, 1.05] as readonly [number, number, number],
  coldMix: 0.55,
  snowRgb: [0.93, 0.95, 0.99] as readonly [number, number, number],
  hazeRgb: [0.8, 0.84, 0.9] as readonly [number, number, number],
  settleRamp: 4.0,
  flakeSaltAppear: 5.0,
  flakeSaltSpeed: 6.0,
  flakeSaltSize: 7.0,
  flakeFallBase: 0.9,
  flakeFallSpan: 0.9,
  flakeSwayAmp: 0.35,
  flakeSwayXFreqBase: 0.6,
  flakeSwayZFreqBase: 0.5,
  flakeSwayPhase: 30.0,
  flakeWindX: 0.5,
  flakeGroundPad: 0.2,
  flakeGrowScale: 0.5,
  flakeNearEdge0: 0.35,
  flakeNearEdge1: 1.2,
  flakeScaleBase: 0.006,
  flakeScaleSpan: 0.01,
  flakeRgb: [0.96, 0.97, 1.0] as readonly [number, number, number],
  flakeAlpha: 0.85,
  flakeGroundFadeTop: 0.5,
} as const;

/** Grade constants. `knee` keeps the color of what is nearly black from being multiplied up. */
export const FX_GRADE = { knee: 0.02, chromaMax: 2, settle: 8 } as const;

/** Unroll-twist constants. */
export const FX_UNROLL = {
  twistJitter: 0.3,
  radialBase: 0.35,
  radialSpan: 0.9,
  axisBase: 1.5,
  axisSpan: 5.0,
  scaleMin: 0.4,
  alphaStart: 0.4,
  alphaSpan: 0.6,
  bigCut: 0.6,
  bigFadeRate: 4.0,
  edgeDecay: 1.6,
  edgeRamp: 6.0,
  edgeTint: [1.0, 0.9, 0.7] as readonly [number, number, number],
  edgeGain: 2.6,
  edgeMix: 0.35,
} as const;

/** Ripple wave constants. */
export const FX_RIPPLE = {
  twoPi: 6.2831853,
  frontBand: 1.5,
  decayFrac: 0.45,
  endBand: 1.2,
  distFalloff: 0.06,
  radialEps: 1e-3,
  radialScale: 0.55,
  crestBright: 0.22,
  crestTint: [0.05, 0.09, 0.14] as readonly [number, number, number],
} as const;

// ---- pure helpers ----

/** True if this effect item writes colors above the glow key. */
export const fxItemGlows = (it: FxItem): boolean =>
  it.kind === "dissolve" ||
  it.kind === "scan" ||
  it.kind === "unroll" ||
  (it.kind === "night" && (!!it.pick || !!it.stars));

/** True if any effect item in the film writes above the glow key. */
export const fxDefGlows = (def: Pick<FxDef, "items">): boolean => def.items.some(fxItemGlows);

/** True if this effect kind displaces capture splat centers. */
export const fxMovesCapture = (kind: FxItem["kind"]): boolean =>
  kind === "dissolve" || kind === "unroll" || kind === "ripple" || kind === "pattern";

/** True if this effect item has its own procedural splat cloud (stars or snowflakes). */
export const fxHasProceduralSplats = (it: FxItem): boolean =>
  (it.kind === "night" && !!it.stars) || (it.kind === "snow" && it.flakes > 0);

/** True when time `t` lies strictly inside the effect's active window. */
export const fxItemActive = (it: FxItem, t: number): boolean => {
  const [a, b] = fxWindow(it);
  return t > a && t < b;
};

/** Normalize an RGB triplet so its strongest channel is 1.0 (matches `fxLit` and night color matching). */
export const fxUnitColor = (c: readonly number[]): [number, number, number] => {
  const m = Math.max(c[0], c[1], c[2], 1e-3);
  return [c[0] / m, c[1] / m, c[2] / m];
};

/** Shader comparisons read the original color. Higher gains win exact ties, then authored order. */
export function nightLights(it: FxItemOf<"night">) {
  if (!it.morePicks?.length) return it.pick ? [it.pick] : [];
  if (!it.pick || it.morePicks.length >= MAX_NIGHT_PICKS) throw new Error("Invalid night light list in the track");
  return [it.pick, ...it.morePicks].sort((a, b) => b.gain - a.gain);
}

const smooth64 = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

export type Grade = Pick<FxItemOf<"grade">, "tone" | "saturation" | "shadows" | "mids" | "highlights" | "amount">;

/** A color shift without its brightness: the tone curve alone sets how light the result is. */
export const gradeShift = (c: readonly number[]): [number, number, number] => {
  const y = c[0] * FX_LUMA[0] + c[1] * FX_LUMA[1] + c[2] * FX_LUMA[2];
  return [c[0] - y, c[1] - y, c[2] - y];
};

/** The arithmetic `gradeFormula` needs, for numbers or for shader nodes. `keep` stores a value that is read again. */
export type GradeMath<T> = {
  num(x: number): T; add(a: T, b: T): T; sub(a: T, b: T): T; mul(a: T, b: T): T; div(a: T, b: T): T;
  min(a: T, b: T): T; max(a: T, b: T): T; keep(a: T): T;
};

/**
 * The grade of one color `c` (as stored, sRGB-encoded) at weight `w`. The numbers below and the shader (src/fx.tsl.ts)
 * both run this text, and tools/lookgrade.py is held to it by a test. The tone curve gives the new brightness `u`
 * for the old one `y`; color strength follows it; then each tone range is shifted. It works on differences from the
 * color, so a grade that changes nothing returns it exactly. A channel over white or under black shows as white or
 * black, so what lies outside goes as soon as the grade moves that channel: else a night leaves bright splats lit.
 */
export function gradeFormula<T>(m: GradeMath<T>, c: readonly [T, T, T], grade: Grade, w: T): [T, T, T] {
  const { num, add, sub, mul, div, min, max, keep } = m;
  const zero = num(0), one = num(1);
  const clamp = (x: T) => min(max(x, zero), one);
  const b = c.map(v => keep(clamp(v)));
  const y = keep(add(add(mul(b[0], num(FX_LUMA[0])), mul(b[1], num(FX_LUMA[1]))), mul(b[2], num(FX_LUMA[2]))));
  const lift = grade.tone.map((v, k) => v - k / 8);
  let d = num(lift[0]);
  for (let k = 0; k < 8; k++) d = add(d, mul(num(lift[k + 1] - lift[k]), clamp(sub(mul(y, num(8)), num(k)))));
  d = keep(d);
  const u = keep(add(y, d));
  const v = keep(sub(one, u));
  const knee = num(FX_GRADE.knee);
  const chroma = keep(sub(mul(num(grade.saturation), min(num(FX_GRADE.chromaMax), div(add(u, knee), add(y, knee)))), one));
  // Pure black and pure white stay neutral.
  const edge = min(one, mul(num(8), min(u, v)));
  const low = keep(mul(edge, mul(v, v))), mid = keep(mul(edge, mul(num(2), mul(u, v)))), high = keep(mul(edge, mul(u, u)));
  const amount = keep(mul(num(grade.amount), w));
  const channel = (i: number) => {
    const shift = add(add(mul(low, num(grade.shadows[i])), mul(mid, num(grade.mids[i]))), mul(high, num(grade.highlights[i])));
    const g = add(b[i], add(add(d, mul(sub(b[i], y), chroma)), shift));
    const change = keep(mul(sub(clamp(g), b[i]), amount));
    const moved = min(one, mul(num(FX_GRADE.settle), max(change, sub(zero, change))));
    return add(c[i], sub(change, mul(sub(c[i], b[i]), moved)));
  };
  return [channel(0), channel(1), channel(2)];
}

const NUMBERS: GradeMath<number> = {
  num: x => x, add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b,
  min: Math.min, max: Math.max, keep: a => a,
};
export const gradeColor = (c: readonly [number, number, number], grade: Grade, w: number) => gradeFormula(NUMBERS, c, grade, w);

/** Film seconds and ordered capture cues for one place. The immutable grade supplies
 * the same shader constants as the scan. Only the envelope changes each frame. */
export type SceneLight = { time: number; cues: (
  | { kind: "night"; weight: number }
  | { kind: "snow"; weight: number; fog: number }
  | { kind: "grade"; weight: number; grade: Grade }
)[] };

/** Same expression for scalar film time and shader nodes; each backend supplies its own arithmetic. */
export function weatherEnvelope<T>(start: T, grow: T, end: T, melt: T,
  ramp: (start: T, span: T) => T, fade: (up: T, down: T) => T): T {
  return fade(ramp(start, grow), ramp(end, melt));
}

/** Each snow row stores its full height above its own support, including pressed prints and caps. */
export function builtSnowAt(it: FxItemOf<"builtSnow">, t: number, depth: number) {
  const time = Math.fround(t);
  const weight = weatherEnvelope(it.t0, it.grow, it.tMelt, it.melt,
    (start, span) => portalSmooth(Math.fround(Math.fround(time - Math.fround(start)) / Math.fround(span))),
    (up, down) => Math.fround(up * Math.fround(1 - down)));
  return { weight, rise: Math.fround(weight * depth) };
}

export function sceneLightAt(def: FxDef, t: number, place = 0): SceneLight {
  const cues: SceneLight["cues"] = [];
  const time = Math.fround(t);
  const ramp = (start: number, span: number) =>
    portalSmooth(Math.fround(Math.fround(time - Math.fround(start)) / Math.fround(span)));
  const fade = (up: number, down: number) => Math.fround(up * Math.fround(1 - down));
  for (const it of def.items) {
    if (it.place !== place || (it.kind !== "night" && it.kind !== "snow" && it.kind !== "grade")) continue;
    const [a, b] = fxWindow(it);
    const active = time > Math.fround(a) && time < Math.fround(b);
    if (it.kind === "grade") {
      cues.push({ kind: it.kind, grade: it, weight: active ? weatherEnvelope(it.t0, it.grow, it.tClear, it.clearS, ramp, fade) : 0 });
    } else if (it.kind === "night") {
      cues.push({ kind: it.kind, weight: active ? weatherEnvelope(it.t0, it.fall, it.tDawn, it.rise, ramp, fade) : 0 });
    } else {
      cues.push({ kind: it.kind, weight: active ? weatherEnvelope(it.t0, it.grow, it.tMelt, it.melt, ramp, fade) : 0, fog: it.fog });
    }
  }
  return { time: t, cues };
}

/** Zenith and horizon RGB colors for a night sky backdrop at time `t`, or `null` if none is configured. */
export const fxNightSky = (
  it: Pick<FxItemOf<"night">, "t0" | "fall" | "tDawn" | "rise" | "sky">,
  t: number,
): { top: [number, number, number]; low: [number, number, number]; ground?: number } | null => {
  if (!it.sky) return null;
  const n = smooth64((t - it.t0) / it.fall) * (1 - smooth64((t - it.tDawn) / it.rise));
  const { day, night: dark } = it.sky;
  return {
    top: [
      day[0][0] + (dark[0][0] - day[0][0]) * n,
      day[0][1] + (dark[0][1] - day[0][1]) * n,
      day[0][2] + (dark[0][2] - day[0][2]) * n,
    ],
    low: [
      day[1][0] + (dark[1][0] - day[1][0]) * n,
      day[1][1] + (dark[1][1] - day[1][1]) * n,
      day[1][2] + (dark[1][2] - day[1][2]) * n,
    ],
    // only while a flat day still shows: a settled night, and every other sky, keeps the ordinary ground
    ...(it.sky.dayFlat && n < 1 && { ground: 1 + (FX_NIGHT.skyGroundScale - 1) * n }),
  };
};

/** Sky backdrop colors for the first night item with a sky gradient in `def`, or `null`. */
export const fxSkyAt = (
  def: Pick<FxDef, "items">,
  t: number,
): { top: [number, number, number]; low: [number, number, number]; ground?: number } | null => {
  for (let k = 0; k < def.items.length; k++) {
    const it = def.items[k];
    if (it.kind === "night" && it.sky) return fxNightSky(it, t);
  }
  return null;
};

// ---- GLSL generation and paired float32 CPU opacity envelopes ----

const f32 = Math.fround;
const mix32 = (a: number, b: number, u: number): number => f32(a + f32(f32(b - a) * u));
/** GLSL `mod(x, y) = x - y * floor(x / y)` in float32 (always non-negative for y > 0, unlike JS `%`). */
const glMod32 = (x: number, y: number): number => f32(x - f32(y * Math.floor(f32(x / y))));

const glFloat = (x: number): string => (Number.isInteger(x) ? `${x}.0` : String(x));
const glSigned = (x: number): string => (x < 0 ? `- ${glFloat(-x)}` : `+ ${glFloat(x)}`);
const glVec3 = (c: readonly number[]): string => `vec3(${c.map(glFloat).join(", ")})`;

/** Fragment shader for the procedural zenith-to-horizon sky backdrop (shared by Spark and PlayCanvas). */
export const FX_SKY_QUAD_FRAG =
  `uniform vec3 top; uniform vec3 low; uniform vec3 fw; uniform vec3 rt; uniform vec3 up; uniform vec2 tanv; varying vec2 vUv;\n` +
  `void main(){ vec2 p = (vUv * 2.0 - 1.0) * tanv; vec3 r = normalize(fw + rt * p.x + up * p.y);\n` +
  `  vec3 c = mix(low, top, pow(clamp(r.y, 0.0, 1.0), ${glFloat(FX_NIGHT.skyZenithPow)}));\n` +
  `  c = mix(c, low * ${glFloat(FX_NIGHT.skyGroundScale)}, clamp(-r.y * ${glFloat(FX_NIGHT.skyGroundSlope)}, 0.0, 1.0));\n` +
  `  gl_FragColor = vec4(c, 1.0); }`;

/**
 * The same backdrop with the ground's brightness as a uniform. Written as a + (b - a) * x, so that with both colors equal
 * and `ground` 1 every pixel is exactly that color.
 */
export const FX_SKY_QUAD_FLAT_FRAG =
  `uniform vec3 top; uniform vec3 low; uniform float ground; uniform vec3 fw; uniform vec3 rt; uniform vec3 up; uniform vec2 tanv; varying vec2 vUv;\n` +
  `void main(){ vec2 p = (vUv * 2.0 - 1.0) * tanv; vec3 r = normalize(fw + rt * p.x + up * p.y);\n` +
  `  vec3 c = low + (top - low) * pow(clamp(r.y, 0.0, 1.0), ${glFloat(FX_NIGHT.skyZenithPow)});\n` +
  `  c += (low * ground - c) * clamp(-r.y * ${glFloat(FX_NIGHT.skyGroundSlope)}, 0.0, 1.0);\n` +
  `  gl_FragColor = vec4(c, 1.0); }`;

/**
 * Common GLSL helpers for all effects: shared 32-bit unsigned index hash (from portalMath.ts), smoothstep,
 * flow field, quaternion math, splat normal, luma and keyed glow color. Valid GLSL ES 3.00, no uniforms.
 */
export const fxCommonGlsl = (): string => {
  const F = FX_FLOW;
  return /* glsl */ `
${portalHashGlsl("fxHashI")}
vec3 fxHash3(int n) { return vec3(fxHashI(n, 1.0), fxHashI(n, 2.0), fxHashI(n, 3.0)); }
float fxSmooth(float x) { x = clamp(x, 0.0, 1.0); return x * x * (3.0 - 2.0 * x); }
vec3 fxFlow(vec3 p, float t) {
  return vec3(
    sin(p.y * ${glFloat(F.xFreqY)} ${glSigned(F.xSpeedY)} * t) + sin(p.z * ${glFloat(F.xFreqZ)} ${glSigned(F.xSpeedZ)} * t),
    sin(p.z * ${glFloat(F.yFreqZ)} ${glSigned(F.ySpeedZ)} * t) + sin(p.x * ${glFloat(F.yFreqX)} ${glSigned(F.ySpeedX)} * t),
    sin(p.x * ${glFloat(F.zFreqX)} ${glSigned(F.zSpeedX)} * t) + sin(p.y * ${glFloat(F.zFreqY)} ${glSigned(F.zSpeedY)} * t)) * ${glFloat(F.scale)};
}
vec3 fxQuatRot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec4 fxQuatMul(vec4 a, vec4 b) { return vec4(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz)); }
vec4 fxAxisAngle(vec3 ax, float ang) { return vec4(ax * sin(0.5 * ang), cos(0.5 * ang)); }
vec3 fxNormal(vec4 q, vec3 s) {
  vec3 a = (s.x < s.y && s.x < s.z) ? vec3(1.0, 0.0, 0.0) : ((s.y < s.z) ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0));
  return fxQuatRot(q, a);
}
float fxLum(vec3 c) { return dot(c, ${glVec3(FX_LUMA)}); }
vec3 fxLit(vec3 tint, float gain, float glowKey) {
  vec3 n = tint / max(max(tint.r, max(tint.g, tint.b)), 0.001);
  vec3 w = n * n * n;
  return n * (1.0 + w * w * (glowKey * gain - 1.0));
}
`.trim();
};

/** GLSL function for dissolve-to-dust (moves `pos`, shrinks `scl`, fades/lights `rgba`). Requires `fxCommonGlsl()`. */
export const fxDissolveGlsl = (): string => {
  const D = FX_DISSOLVE;
  return /* glsl */ `
void fxDissolveSplat(
  int i,
  float t,
  float t0,
  float tBack,
  vec3 anchor,
  float speed,
  float reach,
  float minY,
  float edge,
  float glowKey,
  inout vec3 pos,
  inout vec3 scl,
  inout vec4 rgba
) {
  float d = length(pos - anchor);
  float out_ = min(reach, speed * max(0.0, t - t0));
  float back = speed * ${glFloat(D.backSpeedScale)} * max(0.0, t - tBack);
  float front = max(0.0, out_ - back);
  float soft = ${glFloat(D.softBase)} + ${glFloat(D.softSpan)} * fxHashI(i, ${glFloat(D.softSalt)});
  float k = fxSmooth((front - d) / soft) * fxSmooth((pos.y - minY) / ${glFloat(D.minYBand)});
  if (k > 0.0) {
    vec3 h = fxHash3(i);
    float shrink = fxSmooth(k * ${glFloat(D.shrinkRate)});
    float loose = fxSmooth((k - ${glFloat(D.looseStart)}) / ${glFloat(D.looseSpan)});
    float age = max(0.0, (front - d) / speed);
    vec3 drift = fxFlow(pos * ${glFloat(D.flowPosScale)}, t) * (${glFloat(D.flowBase)} + ${glFloat(D.flowSpan)} * h.x) + vec3(0.0, ${glFloat(D.liftBase)} + ${glFloat(D.liftSpan)} * h.y, 0.0);
    pos += drift * loose * (${glFloat(D.driftAgeBase)} + ${glFloat(D.driftAgeRate)} * min(age, ${glFloat(D.driftAgeMax)}));
    scl = mix(scl, vec3(${glFloat(D.scaleBase)} + ${glFloat(D.scaleSpan)} * h.z), shrink);
    rgba.a *= mix(1.0, step(h.x, ${glFloat(D.keepCut)}) * (${glFloat(D.alphaBase)} + ${glFloat(D.alphaSpan)} * h.y), loose);
    float rim = exp(-${glFloat(D.rimDecay)} * abs(front - d)) * step(${glFloat(D.rimFrontMin)}, front) * shrink;
    rgba.rgb = mix(rgba.rgb, min(rgba.rgb * ${glFloat(D.moteLiftScale)} + ${glVec3(D.moteLiftAdd)}, vec3(1.0)), loose);
    rgba.rgb = mix(rgba.rgb, fxLit(${glVec3(D.rimTint)}, ${glFloat(D.rimGain)}, glowKey), rim * min(1.0, edge));
  }
}
`.trim();
};

const DIS_KEEP_CUT = f32(FX_DISSOLVE.keepCut);
const DIS_ALPHA_BASE = f32(FX_DISSOLVE.alphaBase);
const DIS_ALPHA_SPAN = f32(FX_DISSOLVE.alphaSpan);

/** CPU mirror of the dissolve opacity multiplier in `fxDissolveSplat` (built from `FX_DISSOLVE`). */
export const fxDissolveFade = (hx: number, hy: number, loose: number): number => {
  const keep = hx <= DIS_KEEP_CUT ? 1 : 0;
  return mix32(1, f32(keep * f32(DIS_ALPHA_BASE + f32(DIS_ALPHA_SPAN * hy))), loose);
};

/** GLSL function for the scan wave (changes `scl` and `rgba`; does not move `pos`). Requires `fxCommonGlsl()`. */
export const fxScanGlsl = (): string => {
  const S = FX_SCAN;
  return /* glsl */ `
void fxScanSplat(
  int i,
  float t,
  float t0,
  vec3 fromPos,
  vec3 dir,
  float speed,
  float reach,
  float depth,
  vec3 lowRgb,
  vec3 highRgb,
  float glowKey,
  vec3 pos,
  inout vec3 scl,
  inout vec4 rgba
) {
  float s = dot(pos - fromPos, dir);
  float run = speed * (t - t0);
  float fade = 1.0 - fxSmooth((run - reach) / max(depth, ${glFloat(S.fadeDepthMin)}));
  float behind = run - s;
  fade *= fxSmooth(s / ${glFloat(S.originBand)}) * fxSmooth(run / ${glFloat(S.runBand)});
  if (behind > ${glFloat(S.behindMin)} && fade > 0.0) {
    float k = fxSmooth(behind / ${glFloat(S.leadBand)}) * (1.0 - fxSmooth((behind - depth) / ${glFloat(S.tailBand)})) * fade;
    vec3 h = fxHash3(i);
    float band = 0.5 + 0.5 * sin(pos.y * ${glFloat(S.bandFreqY)} ${glSigned(S.bandSpeed)} * t);
    vec3 pt = mix(lowRgb, highRgb, band) * (${glFloat(S.lumBase)} + ${glFloat(S.lumSpan)} * min(fxLum(rgba.rgb), 1.0));
    scl = mix(scl, vec3(${glFloat(S.scaleBase)} + ${glFloat(S.scaleSpan)} * h.x), k);
    rgba.rgb = mix(rgba.rgb, min(pt, vec3(1.0)), k);
    rgba.a = mix(rgba.a, ${glFloat(S.alpha)}, k);
    float line = exp(-${glFloat(S.lineDecay)} * abs(behind)) * fade;
    rgba.rgb = mix(rgba.rgb, fxLit(mix(lowRgb, vec3(1.0), ${glFloat(S.lineWhiteMix)}), ${glFloat(S.lineGain)}, glowKey), line);
  }
}
`.trim();
};

/** Preserve the original call and literal precision for films with at most one light. */
export function fxNightCall(it: FxItemOf<"night">, key: number, time = "t") {
  if (!it.morePicks?.length) {
    const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : x.toPrecision(9));
    const v3 = (p: readonly number[]) => `vec3(${f(p[0])}, ${f(p[1])}, ${f(p[2])})`;
    const p = it.pick;
    const unitRgb = p ? fxUnitColor(p.rgb) : [0, 0, 0];
    const unitLit = p ? fxUnitColor(p.lit) : [0, 0, 0];
    const hasNorm = !!(p && p.normal);
    return `fxNightSplat(${time}, ${f(it.t0)}, ${f(it.fall)}, ${f(it.tDawn)}, ${f(it.rise)}, ${p ? "true" : "false"}, ${v3(unitRgb)}, ${f(p?.tol ?? 0)}, ${f(p?.minY ?? 0)}, ${v3(p?.at ?? [0, 0, 0])}, ${hasNorm ? "true" : "false"}, ${v3(p?.normal ?? [0, 0, 0])}, ${f(p?.half ?? 0)}, ${f(p?.radius ?? 0)}, ${v3(unitLit)}, ${f(p?.gain ?? 0)}, ${f(p?.reach ?? 1)}, ${f(key)}, pos, rgba);`;
  }
  // A separate scope keeps consecutive lists independent.
  const f = glFloat, v = glVec3;
  const calls = nightLights(it).map(p =>
    `fxNightPick(${time}, pos, rgba.rgb, ${v(fxUnitColor(p.rgb))}, ${f(p.tol)}, ${f(p.minY)}, ${v(p.at)}, ` +
    `${!!p.normal}, ${v(p.normal ?? [0, 0, 0])}, ${f(p.half)}, ${f(p.radius ?? 0)}, ${v(fxUnitColor(p.lit))}, ` +
    `${f(p.gain)}, ${f(p.reach)}, ${f(key)}, nightWeight, nightSpill, nightMatch, nightLit);`);
  return `{
    float nightWeight = fxSmooth((${time} - (${f(it.t0)})) / ${f(it.fall)}) * (1.0 - fxSmooth((${time} - (${f(it.tDawn)})) / ${f(it.rise)}));
    if (nightWeight > 0.0) {
      vec3 nightSpill = vec3(0.0);
      float nightMatch = 0.0;
      vec3 nightLit = vec3(0.0);
      ${calls.join("\n      ")}
      fxNightSplat(nightWeight, nightSpill, nightMatch, nightLit, rgba);
    }
  }`;
}

/** Emit only the overloads used by the film. The standalone math library includes both. */
export const fxNightGlsl = (items?: readonly FxItem[]): string => {
  const N = FX_NIGHT;
  const nights = items?.filter(it => it.kind === "night");
  const single = /* glsl */ `
void fxNightSplat(
  float t,
  float t0,
  float fall,
  float tDawn,
  float rise,
  bool hasPick,
  vec3 pickUnitRgb,
  float pickTol,
  float pickMinY,
  vec3 pickAt,
  bool hasPickNormal,
  vec3 pickNormal,
  float pickHalf,
  float pickRadius,
  vec3 pickUnitLit,
  float pickGain,
  float pickReach,
  float glowKey,
  vec3 pos,
  inout vec4 rgba
) {
  float n = fxSmooth((t - t0) / fall) * (1.0 - fxSmooth((t - tDawn) / rise));
  if (n > 0.0) {
    vec3 base = rgba.rgb;
    float lum = min(fxLum(base), 1.0);
    vec3 dark = vec3(lum) * ${glVec3(N.darkLumTint)} + min(base, vec3(1.0)) * ${glVec3(N.darkBaseTint)};
    float match = 0.0;
    vec3 lit = vec3(0.0);
    if (hasPick) {
      float mx = max(base.r, max(base.g, base.b));
      match = (1.0 - smoothstep(${glFloat(N.pickTolInner)} * pickTol, pickTol, length(base / max(mx, 0.001) - pickUnitRgb)))
        * step(${glFloat(N.pickMinMax)}, mx) * step(pickMinY, pos.y);
      if (hasPickNormal) {
        match *= step(abs(dot(pos - pickAt, pickNormal)), pickHalf);
      }
      float dS = length(pos - pickAt);
      if (pickRadius > 0.0) match *= step(dS, pickRadius);
      dark += n * ${glFloat(N.pickSpillStrength)} / (1.0 + pow(dS / pickReach, 2.0)) * pickUnitLit * (${glFloat(N.pickSpillLumBase)} + lum);
      float flick = ${glFloat(N.pickFlickBase)} + ${glFloat(N.pickFlickAmp)} * sin(t * ${glFloat(N.pickFlickFreq1)} + pos.x * ${glFloat(N.pickFlickPosX)}) * sin(t * ${glFloat(N.pickFlickFreq2)});
      lit = fxLit(pickUnitLit, pickGain * flick, glowKey);
    }
    rgba.rgb = mix(mix(base, min(dark, vec3(1.0)), n), mix(base, lit, n), match);
  }
}
`.trim();
  const multiple = /* glsl */ `
void fxNightPick(
  float t, vec3 pos, vec3 base, vec3 pickUnitRgb, float pickTol, float pickMinY, vec3 pickAt,
  bool hasPickNormal, vec3 pickNormal, float pickHalf, float pickRadius,
  vec3 pickUnitLit, float pickGain, float pickReach, float glowKey, float n,
  inout vec3 spill, inout float best, inout vec3 lit
) {
  float mx = max(base.r, max(base.g, base.b));
  float match = (1.0 - smoothstep(${glFloat(N.pickTolInner)} * pickTol, pickTol, length(base / max(mx, 0.001) - pickUnitRgb)))
    * step(${glFloat(N.pickMinMax)}, mx) * step(pickMinY, pos.y);
  if (hasPickNormal) match *= step(abs(dot(pos - pickAt, pickNormal)), pickHalf);
  float dS = length(pos - pickAt);
  if (pickRadius > 0.0) match *= step(dS, pickRadius);
  spill = max(spill, n * ${glFloat(N.pickSpillStrength)} / (1.0 + pow(dS / pickReach, 2.0)) * pickUnitLit);
  if (match > best) {
    float flick = ${glFloat(N.pickFlickBase)} + ${glFloat(N.pickFlickAmp)} * sin(t * ${glFloat(N.pickFlickFreq1)} + pos.x * ${glFloat(N.pickFlickPosX)}) * sin(t * ${glFloat(N.pickFlickFreq2)});
    lit = fxLit(pickUnitLit, pickGain * flick, glowKey);
    best = match;
  }
}
void fxNightSplat(float n, vec3 spill, float match, vec3 lit, inout vec4 rgba) {
  vec3 base = rgba.rgb;
  float lum = min(fxLum(base), 1.0);
  vec3 dark = vec3(lum) * ${glVec3(N.darkLumTint)} + min(base, vec3(1.0)) * ${glVec3(N.darkBaseTint)};
  dark += spill * (${glFloat(N.pickSpillLumBase)} + lum);
  rgba.rgb = mix(mix(base, min(dark, vec3(1.0)), n), mix(base, lit, n), match);
}
`.trim();
  const stars = /* glsl */ `
void fxNightStarSplat(
  int i,
  float t,
  vec3 cam,
  float t0,
  float fall,
  float tDawn,
  float rise,
  float radius,
  float glowKey,
  out vec3 outCenter,
  out vec3 outScales,
  out vec4 outRgba
) {
  vec3 h = fxHash3(i);
  float az = h.x * ${glFloat(N.starsTwoPi)};
  float el = asin(mix(${glFloat(N.starsMinSinEl)}, 1.0, h.y));
  outCenter = cam + radius * vec3(cos(az) * cos(el), sin(el), sin(az) * cos(el));
  float n = fxSmooth((t - (t0 + ${glFloat(N.starsFallDelay)} * fall)) / fall) * (1.0 - fxSmooth((t - tDawn) / (${glFloat(N.starsRiseScale)} * rise)));
  float tw = ${glFloat(N.starsTwinkleBase)} + ${glFloat(N.starsTwinkleAmp)} * sin(t * (${glFloat(N.starsTwinkleFreqBase)} + ${glFloat(N.starsTwinkleFreqSpan)} * h.z) + h.x * ${glFloat(N.starsTwinklePhase)});
  float big = step(${glFloat(N.starsBigCut)}, h.z);
  outScales = vec3(radius * (${glFloat(N.starsScaleBase)} + ${glFloat(N.starsScaleSpan)} * h.z + ${glFloat(N.starsScaleBig)} * big));
  vec3 col = mix(${glVec3(N.starsCoolRgb)}, ${glVec3(N.starsWarmRgb)}, h.y);
  outRgba = vec4(mix(col, fxLit(col, ${glFloat(N.starsBigGain)}, glowKey), big) * tw, n);
}
`.trim();
  return [
    (!nights || nights.some(it => !it.morePicks?.length)) && single,
    (!nights || nights.some(it => it.morePicks?.length)) && multiple,
    stars,
  ].filter(Boolean).join("\n");
};

const STAR_FALL_DELAY = f32(FX_NIGHT.starsFallDelay);
const STAR_RISE_SCALE = f32(FX_NIGHT.starsRiseScale);

/** CPU mirror of the star opacity envelope `n` in `fxNightStarSplat` (built from `FX_NIGHT`). */
export const fxNightStarFade = (t: number, t0: number, fall: number, tDawn: number, rise: number): number => {
  const t32 = f32(t);
  const t032 = f32(t0);
  const fall32 = f32(fall);
  const tDawn32 = f32(tDawn);
  const rise32 = f32(rise);
  const riseIn = portalSmooth(f32(f32(t32 - f32(t032 + f32(STAR_FALL_DELAY * fall32))) / fall32));
  const fadeOut = f32(1 - portalSmooth(f32(f32(t32 - tDawn32) / f32(STAR_RISE_SCALE * rise32))));
  return f32(riseIn * fadeOut);
};

/**
 * GLSL functions for snow: capture settling (`fxSnowSettleSplat`, does not move `pos`) and procedural falling flakes
 * (`fxSnowFlakeSplat`, wraps flakes in a box around `cam`). Requires `fxCommonGlsl()`.
 */
export const fxSnowGlsl = (): string => {
  const S = FX_SNOW;
  return /* glsl */ `
void fxSnowSettleSplat(
  float t,
  vec3 cam,
  float t0,
  float grow,
  float tMelt,
  float melt,
  float fog,
  vec3 pos,
  vec3 scl,
  vec4 quat,
  inout vec4 rgba
) {
  float w = fxSmooth((t - t0) / grow) * (1.0 - fxSmooth((t - tMelt) / melt));
  if (w > 0.0) {
    vec3 nrm = fxNormal(quat, scl);
    if (dot(nrm, cam - pos) < 0.0) nrm = -nrm;
    float patch_ = ${glFloat(S.patchBase)} + ${glFloat(S.patchAmp)} * sin(pos.x * ${glFloat(S.patchFreqX)} + sin(pos.z * ${glFloat(S.patchWarpZ)})) * sin(pos.z * ${glFloat(S.patchFreqZ)});
    float snow = w * smoothstep(${glFloat(S.upEdge0)}, ${glFloat(S.upEdge1)}, nrm.y) * smoothstep(${glFloat(S.patchEdge0)}, ${glFloat(S.patchEdge1)}, patch_ + ${glFloat(S.patchGrowBias)} * w);
    vec3 base = min(rgba.rgb, vec3(1.0));
    vec3 cold = mix(base, min(vec3(fxLum(base)) * ${glVec3(S.coldLumTint)}, vec3(1.0)), ${glFloat(S.coldMix)} * w);
    vec3 c = mix(cold, ${glVec3(S.snowRgb)}, snow);
    float haze = w * (1.0 - exp(-length(pos - cam) * fog));
    rgba.rgb = mix(rgba.rgb, mix(c, ${glVec3(S.hazeRgb)}, haze), min(1.0, w * ${glFloat(S.settleRamp)}));
  }
}
void fxSnowFlakeSplat(
  int i,
  float t,
  vec3 cam,
  float t0,
  float grow,
  float tMelt,
  float melt,
  vec3 box,
  float ground,
  out vec3 outCenter,
  out vec3 outScales,
  out vec4 outRgba
) {
  vec3 h = fxHash3(i);
  vec3 g = vec3(fxHashI(i, ${glFloat(S.flakeSaltAppear)}), fxHashI(i, ${glFloat(S.flakeSaltSpeed)}), fxHashI(i, ${glFloat(S.flakeSaltSize)}));
  vec3 p = h * box;
  p.y -= (${glFloat(S.flakeFallBase)} + ${glFloat(S.flakeFallSpan)} * g.y) * t;
  p.x += ${glFloat(S.flakeSwayAmp)} * sin(t * (${glFloat(S.flakeSwayXFreqBase)} + g.x) + g.z * ${glFloat(S.flakeSwayPhase)}) + ${glFloat(S.flakeWindX)} * t;
  p.z += ${glFloat(S.flakeSwayAmp)} * cos(t * (${glFloat(S.flakeSwayZFreqBase)} + g.z) + g.x * ${glFloat(S.flakeSwayPhase)});
  vec3 lo = cam - 0.5 * box;
  lo.y = ground - ${glFloat(S.flakeGroundPad)};
  p = lo + mod(p - lo, box);
  outCenter = p;
  float w = fxSmooth((t - t0) / (grow * ${glFloat(S.flakeGrowScale)})) * (1.0 - fxSmooth((t - tMelt) / melt));
  float nearFade = smoothstep(${glFloat(S.flakeNearEdge0)}, ${glFloat(S.flakeNearEdge1)}, length(p - cam));
  outScales = vec3(${glFloat(S.flakeScaleBase)} + ${glFloat(S.flakeScaleSpan)} * g.z);
  outRgba = vec4(${glVec3(S.flakeRgb)}, ${glFloat(S.flakeAlpha)} * step(g.x, w) * nearFade * smoothstep(0.0, ${glFloat(S.flakeGroundFadeTop)}, p.y - ground));
}
`.trim();
};

const SNOW_GROW_SCALE = f32(FX_SNOW.flakeGrowScale);
const SNOW_NEAR_EDGE0 = f32(FX_SNOW.flakeNearEdge0);
const SNOW_NEAR_EDGE1 = f32(FX_SNOW.flakeNearEdge1);
const SNOW_FLAKE_ALPHA = f32(FX_SNOW.flakeAlpha);
const SNOW_GROUND_FADE_TOP = f32(FX_SNOW.flakeGroundFadeTop);

/** CPU mirror of the per-frame flake visibility factor `w` in `fxSnowFlakeSplat` (built from `FX_SNOW`). */
export const fxSnowFlakeWindow = (t: number, t0: number, grow: number, tMelt: number, melt: number): number => {
  const t32 = f32(t);
  const t032 = f32(t0);
  const grow32 = f32(grow);
  const tMelt32 = f32(tMelt);
  const melt32 = f32(melt);
  const growIn = portalSmooth(f32(f32(t32 - t032) / f32(grow32 * SNOW_GROW_SCALE)));
  const meltOut = f32(1 - portalSmooth(f32(f32(t32 - tMelt32) / melt32)));
  return f32(growIn * meltOut);
};

/** CPU mirror of the flake opacity envelope in `fxSnowFlakeSplat` (built from `FX_SNOW`). */
export const fxSnowFlakeFade = (
  w: number,
  gx: number,
  px: number,
  py: number,
  pz: number,
  camX: number,
  camY: number,
  camZ: number,
  ground: number,
): number => {
  if (w < gx) return 0;
  const dx = f32(px - camX);
  const dy = f32(py - camY);
  const dz = f32(pz - camZ);
  const dist = f32(Math.sqrt(f32(f32(f32(dx * dx) + f32(dy * dy)) + f32(dz * dz))));
  const nearFade = portalSmoothstep(SNOW_NEAR_EDGE0, SNOW_NEAR_EDGE1, dist);
  const groundFade = portalSmoothstep(0, SNOW_GROUND_FADE_TOP, f32(py - ground));
  return f32(f32(SNOW_FLAKE_ALPHA * nearFade) * groundFade);
};

/** GLSL function for unroll (twists and displaces `pos` and `quat`, shrinks `scl`, fades/lights `rgba`). Requires `fxCommonGlsl()`. */
export const fxUnrollGlsl = (): string => {
  const U = FX_UNROLL;
  return /* glsl */ `
void fxUnrollSplat(
  int i,
  float t,
  float t0,
  vec3 fromPos,
  vec3 axis,
  float speed,
  float lead,
  float zone,
  float twist,
  float reach,
  float glowKey,
  inout vec3 pos,
  inout vec3 scl,
  inout vec4 rgba,
  inout vec4 quat
) {
  vec3 rel = pos - fromPos;
  float s = dot(rel, axis);
  float front = lead + speed * max(0.0, t - t0);
  float k = fxSmooth((s - front) / zone) * (1.0 - fxSmooth((front - reach) / speed));
  if (k > 0.0) {
    vec3 h = fxHash3(i);
    vec3 radial = rel - s * axis;
    float ang = k * k * twist * (1.0 + ${glFloat(U.twistJitter)} * (h.x - 0.5));
    vec3 turned = radial * cos(ang) + cross(axis, radial) * sin(ang);
    pos = fromPos + s * axis + turned * (1.0 + (${glFloat(U.radialBase)} + ${glFloat(U.radialSpan)} * h.z) * k * k) + axis * (k * k * (${glFloat(U.axisBase)} + ${glFloat(U.axisSpan)} * h.y));
    quat = fxQuatMul(fxAxisAngle(axis, ang), quat);
    float big = max(scl.x, max(scl.y, scl.z));
    scl *= mix(1.0, ${glFloat(U.scaleMin)}, k);
    rgba.a *= (1.0 - fxSmooth((k - ${glFloat(U.alphaStart)}) / ${glFloat(U.alphaSpan)})) * (1.0 - step(${glFloat(U.bigCut)}, big) * fxSmooth(k * ${glFloat(U.bigFadeRate)}));
    float edge = exp(-${glFloat(U.edgeDecay)} * abs(s - front)) * fxSmooth(k * ${glFloat(U.edgeRamp)});
    rgba.rgb = mix(rgba.rgb, fxLit(${glVec3(U.edgeTint)}, ${glFloat(U.edgeGain)}, glowKey), ${glFloat(U.edgeMix)} * edge);
  }
}
`.trim();
};

const UNR_ALPHA_START = f32(FX_UNROLL.alphaStart);
const UNR_ALPHA_SPAN = f32(FX_UNROLL.alphaSpan);
const UNR_BIG_CUT = f32(FX_UNROLL.bigCut);
const UNR_BIG_FADE_RATE = f32(FX_UNROLL.bigFadeRate);

/**
 * CPU mirror of the unroll opacity multiplier in `fxUnrollSplat` (built from `FX_UNROLL`).
 * `maxScale` (optional world-space max axis scale) mirrors the big-splat cull (`FX_UNROLL.bigCut`).
 */
export const fxUnrollFade = (k: number, maxScale = 0): number => {
  const base = f32(1 - portalSmooth(f32(f32(k - UNR_ALPHA_START) / UNR_ALPHA_SPAN)));
  const big = f32(maxScale) >= UNR_BIG_CUT ? 1 : 0;
  const bigFade = f32(1 - f32(big * portalSmooth(f32(k * UNR_BIG_FADE_RATE))));
  return f32(base * bigFade);
};

/** GLSL function for ripple (displaces `pos`, brightens wave crests in `rgba.rgb`). Requires `fxCommonGlsl()`. */
export const fxRippleGlsl = (): string => {
  const R = FX_RIPPLE;
  return /* glsl */ `
void fxRippleSplat(
  float t,
  float t0,
  vec3 anchor,
  float speed,
  float amp,
  float wave,
  float life,
  inout vec3 pos,
  inout vec4 rgba
) {
  vec3 rel = pos - anchor;
  float r = length(rel.xz);
  float age = t - t0;
  float reached = speed * age - r;
  float env = fxSmooth(reached / ${glFloat(R.frontBand)}) * exp(-max(reached, 0.0) / (speed * life * ${glFloat(R.decayFrac)}))
    * (1.0 - fxSmooth((age - life) / ${glFloat(R.endBand)})) / (1.0 + ${glFloat(R.distFalloff)} * r);
  if (env > 0.0) {
    float ph = ${glFloat(R.twoPi)} * reached / wave;
    float a = amp * env;
    vec2 outw = r > ${glFloat(R.radialEps)} ? rel.xz / r : vec2(0.0);
    pos.y += a * sin(ph);
    pos.xz += outw * a * ${glFloat(R.radialScale)} * cos(ph);
    float crest = env * sin(ph);
    rgba.rgb = min(rgba.rgb * (1.0 + ${glFloat(R.crestBright)} * crest) + max(crest, 0.0) * env * ${glVec3(R.crestTint)}, max(rgba.rgb, vec3(1.0)));
  }
}
`.trim();
};

/** Complete GLSL library of effect per-splat functions (common + all six kinds). */
export const fxMathGlsl = (): string =>
  [fxCommonGlsl(), fxDissolveGlsl(), fxScanGlsl(), fxNightGlsl(), fxSnowGlsl(), fxUnrollGlsl(), fxRippleGlsl()].join("\n");

// ---- TypeScript float32-matching evaluators for CPU splat sorting ----

const FLOW_X_FY = f32(FX_FLOW.xFreqY);
const FLOW_X_SY = f32(FX_FLOW.xSpeedY);
const FLOW_X_FZ = f32(FX_FLOW.xFreqZ);
const FLOW_X_SZ = f32(FX_FLOW.xSpeedZ);
const FLOW_Y_FZ = f32(FX_FLOW.yFreqZ);
const FLOW_Y_SZ = f32(FX_FLOW.ySpeedZ);
const FLOW_Y_FX = f32(FX_FLOW.yFreqX);
const FLOW_Y_SX = f32(FX_FLOW.ySpeedX);
const FLOW_Z_FX = f32(FX_FLOW.zFreqX);
const FLOW_Z_SX = f32(FX_FLOW.zSpeedX);
const FLOW_Z_FY = f32(FX_FLOW.zFreqY);
const FLOW_Z_SY = f32(FX_FLOW.zSpeedY);
const FLOW_SCALE = f32(FX_FLOW.scale);

const DIS_BACK_SCALE = f32(FX_DISSOLVE.backSpeedScale);
const DIS_SOFT_BASE = f32(FX_DISSOLVE.softBase);
const DIS_SOFT_SPAN = f32(FX_DISSOLVE.softSpan);
const DIS_MINY_BAND = f32(FX_DISSOLVE.minYBand);
const DIS_LOOSE_START = f32(FX_DISSOLVE.looseStart);
const DIS_LOOSE_SPAN = f32(FX_DISSOLVE.looseSpan);
const DIS_FLOW_POS = f32(FX_DISSOLVE.flowPosScale);
const DIS_FLOW_BASE = f32(FX_DISSOLVE.flowBase);
const DIS_FLOW_SPAN = f32(FX_DISSOLVE.flowSpan);
const DIS_LIFT_BASE = f32(FX_DISSOLVE.liftBase);
const DIS_LIFT_SPAN = f32(FX_DISSOLVE.liftSpan);
const DIS_AGE_BASE = f32(FX_DISSOLVE.driftAgeBase);
const DIS_AGE_RATE = f32(FX_DISSOLVE.driftAgeRate);
const DIS_AGE_MAX = f32(FX_DISSOLVE.driftAgeMax);

const UNR_TWIST_JITTER = f32(FX_UNROLL.twistJitter);
const UNR_RAD_BASE = f32(FX_UNROLL.radialBase);
const UNR_RAD_SPAN = f32(FX_UNROLL.radialSpan);
const UNR_AX_BASE = f32(FX_UNROLL.axisBase);
const UNR_AX_SPAN = f32(FX_UNROLL.axisSpan);

const RIP_TWO_PI = f32(FX_RIPPLE.twoPi);
const RIP_FRONT_BAND = f32(FX_RIPPLE.frontBand);
const RIP_DECAY_FRAC = f32(FX_RIPPLE.decayFrac);
const RIP_END_BAND = f32(FX_RIPPLE.endBand);
const RIP_DIST_FALL = f32(FX_RIPPLE.distFalloff);
const RIP_RAD_EPS = f32(FX_RIPPLE.radialEps);
const RIP_RAD_SCALE = f32(FX_RIPPLE.radialScale);

const SNOW_FALL_BASE = f32(FX_SNOW.flakeFallBase);
const SNOW_FALL_SPAN = f32(FX_SNOW.flakeFallSpan);
const SNOW_SWAY_AMP = f32(FX_SNOW.flakeSwayAmp);
const SNOW_SWAY_X_BASE = f32(FX_SNOW.flakeSwayXFreqBase);
const SNOW_SWAY_Z_BASE = f32(FX_SNOW.flakeSwayZFreqBase);
const SNOW_SWAY_PHASE = f32(FX_SNOW.flakeSwayPhase);
const SNOW_WIND_X = f32(FX_SNOW.flakeWindX);
const SNOW_GROUND_PAD = f32(FX_SNOW.flakeGroundPad);

const STAR_TWO_PI = f32(FX_NIGHT.starsTwoPi);
const STAR_MIN_SIN_EL = f32(FX_NIGHT.starsMinSinEl);

export type FxCaptureEval = {
  readonly active: boolean;
  /**
   * Write the moved world center into `out`.
   * With `visibleOnly`, an invisible splat (opacity envelope zero) keeps its captured center and returns `false`.
   * `maxScale` (optional world-space max axis scale) enables unroll's big-splat cull (`FX_UNROLL.bigCut`).
   * Returns `true` if the splat moved, `false` otherwise.
   */
  center: (
    index: number,
    px: number,
    py: number,
    pz: number,
    out: Vec3Mut,
    visibleOnly?: boolean,
    maxScale?: number,
  ) => boolean;
};

export type FxProceduralEval = {
  readonly active: boolean;
  /**
   * Write the procedural splat's world center into `out`.
   * With `visibleOnly`, an invisible splat (opacity envelope zero) keeps its captured center in `out` and returns `false`.
   * Without `visibleOnly`, writes the drawn world center and returns `true`.
   */
  center: (index: number, out: Vec3Mut, visibleOnly?: boolean) => boolean;
};

// Internal capture step return codes: 0 = unchanged, 1 = moved, -1 = faded to zero under visibleOnly.
type CaptureStep = (
  index: number,
  px: number,
  py: number,
  pz: number,
  out: Vec3Mut,
  visibleOnly: boolean,
  maxScale: number,
) => number;

const makeDissolveStep = (it: FxItemOf<"dissolve">, t: number): { active: boolean; step: CaptureStep } => {
  const t32 = f32(t);
  const t0 = f32(it.t0);
  const tBack = f32(it.tBack);
  const ax = f32(it.anchor[0]);
  const ay = f32(it.anchor[1]);
  const az = f32(it.anchor[2]);
  const speed = f32(it.speed);
  const reach = f32(it.reach);
  const minY = f32(it.minY);
  const outDist = Math.min(reach, f32(speed * Math.max(0, f32(t32 - t0))));
  const backDist = f32(f32(speed * DIS_BACK_SCALE) * Math.max(0, f32(t32 - tBack)));
  const front = Math.max(0, f32(outDist - backDist));
  const frontSq = front * front;
  const active = fxItemActive(it, t32) && front > 0;
  const txY = f32(FLOW_X_SY * t32);
  const txZ = f32(FLOW_X_SZ * t32);
  const tyZ = f32(FLOW_Y_SZ * t32);
  const tyX = f32(FLOW_Y_SX * t32);
  const tzX = f32(FLOW_Z_SX * t32);
  const tzY = f32(FLOW_Z_SY * t32);

  const step: CaptureStep = (index, px, py, pz, out, visibleOnly) => {
    const posX = f32(px);
    const posY = f32(py);
    const posZ = f32(pz);
    if (!active || posY <= minY) {
      out[0] = posX;
      out[1] = posY;
      out[2] = posZ;
      return 0;
    }
    const dx = f32(posX - ax);
    const dy = f32(posY - ay);
    const dz = f32(posZ - az);
    const dist2 = f32(f32(f32(dx * dx) + f32(dy * dy)) + f32(dz * dz));
    if (dist2 > frontSq) {
      out[0] = posX;
      out[1] = posY;
      out[2] = posZ;
      return 0;
    }
    const d = f32(Math.sqrt(dist2));
    const i = index | 0;
    const soft = f32(DIS_SOFT_BASE + f32(DIS_SOFT_SPAN * portalHash(i, FX_DISSOLVE.softSalt)));
    const k = f32(
      portalSmooth(f32(f32(front - d) / soft)) * portalSmooth(f32(f32(posY - minY) / DIS_MINY_BAND)),
    );
    if (k > 0) {
      const loose = portalSmooth(f32(f32(k - DIS_LOOSE_START) / DIS_LOOSE_SPAN));
      if (loose <= 0) {
        out[0] = posX;
        out[1] = posY;
        out[2] = posZ;
        return 0;
      }
      const hx = portalHash(i, 1);
      const hy = portalHash(i, 2);
      if (visibleOnly && fxDissolveFade(hx, hy, loose) <= 0) {
        out[0] = posX;
        out[1] = posY;
        out[2] = posZ;
        return -1;
      }
      const age = Math.max(0, f32(f32(front - d) / speed));
      const fpx = f32(posX * DIS_FLOW_POS);
      const fpy = f32(posY * DIS_FLOW_POS);
      const fpz = f32(posZ * DIS_FLOW_POS);
      const flowX = f32(
        f32(f32(Math.sin(f32(f32(fpy * FLOW_X_FY) + txY))) + f32(Math.sin(f32(f32(fpz * FLOW_X_FZ) + txZ)))) *
          FLOW_SCALE,
      );
      const flowY = f32(
        f32(f32(Math.sin(f32(f32(fpz * FLOW_Y_FZ) + tyZ))) + f32(Math.sin(f32(f32(fpx * FLOW_Y_FX) + tyX)))) *
          FLOW_SCALE,
      );
      const flowZ = f32(
        f32(f32(Math.sin(f32(f32(fpx * FLOW_Z_FX) + tzX))) + f32(Math.sin(f32(f32(fpy * FLOW_Z_FY) + tzY)))) *
          FLOW_SCALE,
      );
      const fs = f32(DIS_FLOW_BASE + f32(DIS_FLOW_SPAN * hx));
      const driftX = f32(flowX * fs);
      const driftY = f32(f32(flowY * fs) + f32(DIS_LIFT_BASE + f32(DIS_LIFT_SPAN * hy)));
      const driftZ = f32(flowZ * fs);
      const ageScale = f32(DIS_AGE_BASE + f32(DIS_AGE_RATE * Math.min(age, DIS_AGE_MAX)));
      out[0] = f32(posX + f32(f32(driftX * loose) * ageScale));
      out[1] = f32(posY + f32(f32(driftY * loose) * ageScale));
      out[2] = f32(posZ + f32(f32(driftZ * loose) * ageScale));
      return 1;
    }
    out[0] = posX;
    out[1] = posY;
    out[2] = posZ;
    return 0;
  };

  return { active, step };
};

/** Precompute per-frame float32 state for dissolve capture splat displacement. */
export const createDissolveEval = (it: FxItemOf<"dissolve">, t: number): FxCaptureEval => {
  const { active, step } = makeDissolveStep(it, t);
  const center: FxCaptureEval["center"] = (index, px, py, pz, out, visibleOnly = false, maxScale = 0) =>
    step(index, px, py, pz, out, visibleOnly, maxScale) > 0;
  return { active, center };
};

const makeUnrollStep = (it: FxItemOf<"unroll">, t: number): { active: boolean; step: CaptureStep } => {
  const t32 = f32(t);
  const t0 = f32(it.t0);
  const fromX = f32(it.from[0]);
  const fromY = f32(it.from[1]);
  const fromZ = f32(it.from[2]);
  const dirX = f32(it.dir[0]);
  const dirY = f32(it.dir[1]);
  const dirZ = f32(it.dir[2]);
  const speed = f32(it.speed);
  const lead = f32(it.lead);
  const zone = f32(it.zone);
  const twist = f32(it.twist);
  const reach = f32(it.reach);
  const front = f32(lead + f32(speed * Math.max(0, f32(t32 - t0))));
  const tailFade = f32(1 - portalSmooth(f32(f32(front - reach) / speed)));
  const active = fxItemActive(it, t32) && tailFade > 0;

  const step: CaptureStep = (index, px, py, pz, out, visibleOnly, maxScale) => {
    const posX = f32(px);
    const posY = f32(py);
    const posZ = f32(pz);
    if (!active) {
      out[0] = posX;
      out[1] = posY;
      out[2] = posZ;
      return 0;
    }
    const relX = f32(posX - fromX);
    const relY = f32(posY - fromY);
    const relZ = f32(posZ - fromZ);
    const s = f32(f32(f32(relX * dirX) + f32(relY * dirY)) + f32(relZ * dirZ));
    if (s <= front) {
      out[0] = posX;
      out[1] = posY;
      out[2] = posZ;
      return 0;
    }
    const k = f32(portalSmooth(f32(f32(s - front) / zone)) * tailFade);
    if (k > 0) {
      if (visibleOnly && fxUnrollFade(k, maxScale) <= 0) {
        out[0] = posX;
        out[1] = posY;
        out[2] = posZ;
        return -1;
      }
      const i = index | 0;
      const hx = portalHash(i, 1);
      const hy = portalHash(i, 2);
      const hz = portalHash(i, 3);
      const sDirX = f32(s * dirX);
      const sDirY = f32(s * dirY);
      const sDirZ = f32(s * dirZ);
      const radX = f32(relX - sDirX);
      const radY = f32(relY - sDirY);
      const radZ = f32(relZ - sDirZ);
      const kk = f32(k * k);
      const ang = f32(f32(kk * twist) * f32(1 + f32(UNR_TWIST_JITTER * f32(hx - 0.5))));
      const ca = f32(Math.cos(ang));
      const sa = f32(Math.sin(ang));
      const crX = f32(f32(dirY * radZ) - f32(dirZ * radY));
      const crY = f32(f32(dirZ * radX) - f32(dirX * radZ));
      const crZ = f32(f32(dirX * radY) - f32(dirY * radX));
      const turnedX = f32(f32(radX * ca) + f32(crX * sa));
      const turnedY = f32(f32(radY * ca) + f32(crY * sa));
      const turnedZ = f32(f32(radZ * ca) + f32(crZ * sa));
      const radScale = f32(1 + f32(f32(f32(UNR_RAD_BASE + f32(UNR_RAD_SPAN * hz)) * k) * k));
      const axPush = f32(kk * f32(UNR_AX_BASE + f32(UNR_AX_SPAN * hy)));
      out[0] = f32(f32(f32(fromX + sDirX) + f32(turnedX * radScale)) + f32(dirX * axPush));
      out[1] = f32(f32(f32(fromY + sDirY) + f32(turnedY * radScale)) + f32(dirY * axPush));
      out[2] = f32(f32(f32(fromZ + sDirZ) + f32(turnedZ * radScale)) + f32(dirZ * axPush));
      return 1;
    }
    out[0] = posX;
    out[1] = posY;
    out[2] = posZ;
    return 0;
  };

  return { active, step };
};

/** Precompute per-frame float32 state for unroll capture splat displacement. */
export const createUnrollEval = (it: FxItemOf<"unroll">, t: number): FxCaptureEval => {
  const { active, step } = makeUnrollStep(it, t);
  const center: FxCaptureEval["center"] = (index, px, py, pz, out, visibleOnly = false, maxScale = 0) =>
    step(index, px, py, pz, out, visibleOnly, maxScale) > 0;
  return { active, center };
};

const makeRippleStep = (it: FxItemOf<"ripple">, t: number): { active: boolean; step: CaptureStep } => {
  const t32 = f32(t);
  const t0 = f32(it.t0);
  const ax = f32(it.anchor[0]);
  const az = f32(it.anchor[2]);
  const speed = f32(it.speed);
  const amp = f32(it.amp);
  const wave = f32(it.wave);
  const life = f32(it.life);
  const age = f32(t32 - t0);
  const speedAge = f32(speed * age);
  const speedAgeSq = speedAge * speedAge;
  const decayDist = f32(f32(speed * life) * RIP_DECAY_FRAC);
  const endFade = f32(1 - portalSmooth(f32(f32(age - life) / RIP_END_BAND)));
  const active = fxItemActive(it, t32) && endFade > 0 && speedAge > 0;

  const step: CaptureStep = (_index, px, py, pz, out) => {
    const posX = f32(px);
    const posY = f32(py);
    const posZ = f32(pz);
    if (!active) {
      out[0] = posX;
      out[1] = posY;
      out[2] = posZ;
      return 0;
    }
    const relX = f32(posX - ax);
    const relZ = f32(posZ - az);
    const r2 = f32(f32(relX * relX) + f32(relZ * relZ));
    if (r2 > speedAgeSq) {
      out[0] = posX;
      out[1] = posY;
      out[2] = posZ;
      return 0;
    }
    const r = f32(Math.sqrt(r2));
    const reached = f32(speedAge - r);
    const env = f32(
      f32(
        f32(portalSmooth(f32(reached / RIP_FRONT_BAND)) * f32(Math.exp(f32(-Math.max(reached, 0) / decayDist)))) *
          endFade,
      ) / f32(1 + f32(RIP_DIST_FALL * r)),
    );
    if (env > 0) {
      const ph = f32(f32(RIP_TWO_PI * reached) / wave);
      const a = f32(amp * env);
      const outwX = r > RIP_RAD_EPS ? f32(relX / r) : 0;
      const outwZ = r > RIP_RAD_EPS ? f32(relZ / r) : 0;
      const sPh = f32(Math.sin(ph));
      const cPh = f32(Math.cos(ph));
      out[0] = f32(posX + f32(f32(f32(outwX * a) * RIP_RAD_SCALE) * cPh));
      out[1] = f32(posY + f32(a * sPh));
      out[2] = f32(posZ + f32(f32(f32(outwZ * a) * RIP_RAD_SCALE) * cPh));
      return 1;
    }
    out[0] = posX;
    out[1] = posY;
    out[2] = posZ;
    return 0;
  };

  return { active, step };
};

/** Precompute per-frame float32 state for ripple capture splat displacement. */
export const createRippleEval = (it: FxItemOf<"ripple">, t: number): FxCaptureEval => {
  const { active, step } = makeRippleStep(it, t);
  const center: FxCaptureEval["center"] = (index, px, py, pz, out, visibleOnly = false, maxScale = 0) =>
    step(index, px, py, pz, out, visibleOnly, maxScale) > 0;
  return { active, center };
};

/** Precompute per-frame float32 state for procedural snow flake centers (`fxSnowFlakeSplat`). */
export const createSnowFlakeEval = (
  it: FxItemOf<"snow">,
  t: number,
  lens: Vec3Tuple,
): FxProceduralEval => {
  const t32 = f32(t);
  const camX = f32(lens[0]);
  const camY = f32(lens[1]);
  const camZ = f32(lens[2]);
  const boxX = f32(it.box[0]);
  const boxY = f32(it.box[1]);
  const boxZ = f32(it.box[2]);
  const ground = f32(it.ground);
  const loX = f32(camX - f32(0.5 * boxX));
  const loY = f32(ground - SNOW_GROUND_PAD);
  const loZ = f32(camZ - f32(0.5 * boxZ));
  const windX = f32(SNOW_WIND_X * t32);
  const w = fxSnowFlakeWindow(t32, it.t0, it.grow, it.tMelt, it.melt);
  const active = it.flakes > 0 && fxItemActive(it, t32);

  const center = (index: number, out: Vec3Mut, visibleOnly = false): boolean => {
    const i = index | 0;
    const gx = portalHash(i, FX_SNOW.flakeSaltAppear);
    if (visibleOnly && (!active || w < gx)) return false;
    const hx = portalHash(i, 1);
    const hy = portalHash(i, 2);
    const hz = portalHash(i, 3);
    const gy = portalHash(i, FX_SNOW.flakeSaltSpeed);
    const gz = portalHash(i, FX_SNOW.flakeSaltSize);
    let px = f32(hx * boxX);
    let py = f32(hy * boxY);
    let pz = f32(hz * boxZ);
    py = f32(py - f32(f32(SNOW_FALL_BASE + f32(SNOW_FALL_SPAN * gy)) * t32));
    px = f32(
      px +
        f32(
          f32(SNOW_SWAY_AMP * f32(Math.sin(f32(f32(t32 * f32(SNOW_SWAY_X_BASE + gx)) + f32(gz * SNOW_SWAY_PHASE))))) +
            windX,
        ),
    );
    pz = f32(
      pz +
        f32(SNOW_SWAY_AMP * f32(Math.cos(f32(f32(t32 * f32(SNOW_SWAY_Z_BASE + gz)) + f32(gx * SNOW_SWAY_PHASE))))),
    );
    const cx = f32(loX + glMod32(f32(px - loX), boxX));
    const cy = f32(loY + glMod32(f32(py - loY), boxY));
    const cz = f32(loZ + glMod32(f32(pz - loZ), boxZ));
    if (visibleOnly && fxSnowFlakeFade(w, gx, cx, cy, cz, camX, camY, camZ, ground) <= 0) return false;
    out[0] = cx;
    out[1] = cy;
    out[2] = cz;
    return true;
  };

  return { active, center };
};

/** Precompute per-frame float32 state for procedural night star centers (`fxNightStarSplat`). */
export const createNightStarEval = (
  it: FxItemOf<"night">,
  t: number,
  lens: Vec3Tuple,
): FxProceduralEval => {
  const t32 = f32(t);
  const camX = f32(lens[0]);
  const camY = f32(lens[1]);
  const camZ = f32(lens[2]);
  const radius = f32(it.stars?.radius ?? 0);
  const starFade = fxNightStarFade(t32, it.t0, it.fall, it.tDawn, it.rise);
  const active = !!it.stars && it.stars.count > 0 && fxItemActive(it, t32);

  const center = (index: number, out: Vec3Mut, visibleOnly = false): boolean => {
    if (visibleOnly && (!active || starFade <= 0)) return false;
    const i = index | 0;
    const hx = portalHash(i, 1);
    const hy = portalHash(i, 2);
    const az = f32(hx * STAR_TWO_PI);
    const el = f32(Math.asin(mix32(STAR_MIN_SIN_EL, 1, hy)));
    const cAz = f32(Math.cos(az));
    const sAz = f32(Math.sin(az));
    const cEl = f32(Math.cos(el));
    const sEl = f32(Math.sin(el));
    out[0] = f32(camX + f32(radius * f32(cAz * cEl)));
    out[1] = f32(camY + f32(radius * sEl));
    out[2] = f32(camZ + f32(radius * f32(sAz * cEl)));
    return true;
  };

  return { active, center };
};

/**
 * Composed per-place capture evaluator: chains every active moving capture effect for `place` in item order
 * (matching the shader stack in `fxlib.ts`). Non-moving kinds (`scan`, `night`, `snow` settle) are skipped.
 */
export type FxPlaceEval = {
  /** True if at least one capture-moving effect is active on this place at time `t`. */
  readonly anyMoving: boolean;
  /**
   * Write the moved capture splat center into `out`.
   * With `visibleOnly`, a splat whose opacity envelope reaches zero (and is not restored by a later active `scan`)
   * keeps its captured center and returns `false`.
   * Returns `true` if any active effect moved it.
   */
  captureCenter: (
    index: number,
    px: number,
    py: number,
    pz: number,
    out: Vec3Mut,
    visibleOnly?: boolean,
    maxScale?: number,
  ) => boolean;
};

export const createFxPlaceEval = (items: readonly FxItem[], place: number, t: number): FxPlaceEval => {
  const t32 = f32(t);
  let lastActiveScan = -1;
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it.place === place && it.kind === "scan" && fxItemActive(it, t32)) lastActiveScan = k;
  }
  const chain: { run: CaptureStep; scanAfter: boolean; scaleClean: boolean }[] = [];
  let scaleModified = false;
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it.place !== place) continue;
    if (it.kind === "scan") {
      if (fxItemActive(it, t32)) scaleModified = true;
      continue;
    }
    let built: { active: boolean; step: CaptureStep } | null = null;
    if (it.kind === "dissolve") built = makeDissolveStep(it, t);
    else if (it.kind === "unroll") built = makeUnrollStep(it, t);
    else if (it.kind === "ripple") built = makeRippleStep(it, t);
    if (built && built.active) {
      chain.push({ run: built.step, scanAfter: lastActiveScan > k, scaleClean: !scaleModified });
      if (it.kind === "dissolve" || it.kind === "unroll") scaleModified = true;
    }
  }
  if (chain.length === 0) {
    const captureCenter: FxPlaceEval["captureCenter"] = (_index, px, py, pz, out) => {
      out[0] = f32(px);
      out[1] = f32(py);
      out[2] = f32(pz);
      return false;
    };
    return { anyMoving: false, captureCenter };
  }
  if (chain.length === 1) {
    const only = chain[0];
    const allowSkip = !only.scanAfter;
    const cleanScale = only.scaleClean;
    const run = only.run;
    const captureCenter: FxPlaceEval["captureCenter"] = (
      index,
      px,
      py,
      pz,
      out,
      visibleOnly = false,
      maxScale = 0,
    ) => run(index, px, py, pz, out, visibleOnly && allowSkip, cleanScale ? maxScale : 0) > 0;
    return { anyMoving: true, captureCenter };
  }
  const anyMoving = true;
  const captureCenter: FxPlaceEval["captureCenter"] = (
    index,
    px,
    py,
    pz,
    out,
    visibleOnly = false,
    maxScale = 0,
  ) => {
    const origX = f32(px);
    const origY = f32(py);
    const origZ = f32(pz);
    let x = origX;
    let y = origY;
    let z = origZ;
    let moved = false;
    for (let k = 0; k < chain.length; k++) {
      const entry = chain[k];
      const status = entry.run(
        index,
        x,
        y,
        z,
        out,
        visibleOnly && !entry.scanAfter,
        entry.scaleClean ? maxScale : 0,
      );
      if (status < 0) {
        out[0] = origX;
        out[1] = origY;
        out[2] = origZ;
        return false;
      }
      if (status > 0) moved = true;
      x = out[0];
      y = out[1];
      z = out[2];
    }
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return moved;
  };
  return { anyMoving, captureCenter };
};

// ---- single-splat convenience helpers ----

export const evalDissolveCenter = (
  index: number,
  pos: Vec3Tuple,
  t: number,
  it: FxItemOf<"dissolve">,
  out: Vec3Mut = [0, 0, 0],
  visibleOnly = false,
): boolean => createDissolveEval(it, t).center(index, pos[0], pos[1], pos[2], out, visibleOnly);

export const evalUnrollCenter = (
  index: number,
  pos: Vec3Tuple,
  t: number,
  it: FxItemOf<"unroll">,
  out: Vec3Mut = [0, 0, 0],
  visibleOnly = false,
  maxScale = 0,
): boolean => createUnrollEval(it, t).center(index, pos[0], pos[1], pos[2], out, visibleOnly, maxScale);

export const evalRippleCenter = (
  index: number,
  pos: Vec3Tuple,
  t: number,
  it: FxItemOf<"ripple">,
  out: Vec3Mut = [0, 0, 0],
  visibleOnly = false,
): boolean => createRippleEval(it, t).center(index, pos[0], pos[1], pos[2], out, visibleOnly);

export const evalSnowFlakeCenter = (
  index: number,
  t: number,
  lens: Vec3Tuple,
  it: FxItemOf<"snow">,
  out: Vec3Mut = [0, 0, 0],
  visibleOnly = false,
): boolean => createSnowFlakeEval(it, t, lens).center(index, out, visibleOnly);

export const evalNightStarCenter = (
  index: number,
  t: number,
  lens: Vec3Tuple,
  it: FxItemOf<"night">,
  out: Vec3Mut = [0, 0, 0],
  visibleOnly = false,
): boolean => createNightStarEval(it, t, lens).center(index, out, visibleOnly);

export const evalFxCaptureCenter = (
  index: number,
  pos: Vec3Tuple,
  t: number,
  items: readonly FxItem[],
  place: number,
  out: Vec3Mut = [0, 0, 0],
  visibleOnly = false,
  maxScale = 0,
): boolean => createFxPlaceEval(items, place, t).captureCenter(index, pos[0], pos[1], pos[2], out, visibleOnly, maxScale);

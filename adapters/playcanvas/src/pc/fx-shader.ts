import {
  FX_ON_SKY,
  fxCommonGlsl,
  fxDissolveGlsl,
  fxHasProceduralSplats,
  fxNightGlsl,
  fxRippleGlsl,
  fxScanGlsl,
  fxSnowGlsl,
  fxUnitColor,
  fxUnrollGlsl,
  type FxItemOf,
} from "../fxMath.ts";
import { fxWindow, type FxDef, type FxItem } from "../track.ts";

const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : x.toPrecision(9));
const v3 = (p: readonly number[]) => `vec3(${f(p[0])}, ${f(p[1])}, ${f(p[2])})`;

const radixOnly = (kind: string) => (): never => {
  throw new Error(`${kind} effects need the Radix engine`);
};

const KIND_GLSL: Record<FxItem["kind"], () => string> = {
  dissolve: fxDissolveGlsl,
  scan: fxScanGlsl,
  night: fxNightGlsl,
  fog: radixOnly("fog"),
  builtSnow: radixOnly("builtSnow"),
  snow: fxSnowGlsl,
  unroll: fxUnrollGlsl,
  ripple: fxRippleGlsl,
  grade: radixOnly("grade"),
  pattern: radixOnly("pattern"),
  morph: radixOnly("morph"),
  formation: radixOnly("formation"),
};

const callFor = (it: FxItem, key: number): string => {
  switch (it.kind) {
    case "dissolve":
      return `fxDissolveSplat(i, t, ${f(it.t0)}, ${f(it.tBack)}, ${v3(it.anchor)}, ${f(it.speed)}, ${f(it.reach)}, ${f(it.minY)}, ${f(it.edge)}, ${f(key)}, pos, scl, rgba);`;
    case "scan":
      return `fxScanSplat(i, t, ${f(it.t0)}, ${v3(it.from)}, ${v3(it.dir)}, ${f(it.speed)}, ${f(it.reach)}, ${f(it.depth)}, ${v3(it.low)}, ${v3(it.high)}, ${f(key)}, pos, scl, rgba);`;
    case "night": {
      const p = it.pick;
      const unitRgb = p ? fxUnitColor(p.rgb) : [0, 0, 0];
      const unitLit = p ? fxUnitColor(p.lit) : [0, 0, 0];
      const hasNorm = !!(p && p.normal);
      return `fxNightSplat(t, ${f(it.t0)}, ${f(it.fall)}, ${f(it.tDawn)}, ${f(it.rise)}, ${p ? "true" : "false"}, ${v3(unitRgb)}, ${f(p?.tol ?? 0)}, ${f(p?.minY ?? 0)}, ${v3(p?.at ?? [0, 0, 0])}, ${hasNorm ? "true" : "false"}, ${v3(p?.normal ?? [0, 0, 0])}, ${f(p?.half ?? 0)}, ${f(p?.radius ?? 0)}, ${v3(unitLit)}, ${f(p?.gain ?? 0)}, ${f(p?.reach ?? 1)}, ${f(key)}, pos, rgba);`;
    }
    case "snow":
      return `fxSnowSettleSplat(t, cam, ${f(it.t0)}, ${f(it.grow)}, ${f(it.tMelt)}, ${f(it.melt)}, ${f(it.fog)}, pos, scl, quat, rgba);`;
    case "unroll":
      return `fxUnrollSplat(i, t, ${f(it.t0)}, ${v3(it.from)}, ${v3(it.dir)}, ${f(it.speed)}, ${f(it.lead)}, ${f(it.zone)}, ${f(it.twist)}, ${f(it.reach)}, ${f(key)}, pos, scl, rgba, quat);`;
    case "ripple":
      return `fxRippleSplat(t, ${f(it.t0)}, ${v3(it.anchor)}, ${f(it.speed)}, ${f(it.amp)}, ${f(it.wave)}, ${f(it.life)}, pos, rgba);`;
    case "fog":
    case "builtSnow":
    case "grade":
    case "pattern":
    case "morph":
    case "formation":
      return radixOnly(it.kind)();
  }
};

const procCallFor = (it: FxItemOf<"snow"> | FxItemOf<"night">, key: number): string =>
  it.kind === "night"
    ? `fxNightStarSplat(i, fxTime, fxLens, ${f(it.t0)}, ${f(it.fall)}, ${f(it.tDawn)}, ${f(it.rise)}, ${f(it.stars!.radius)}, ${f(key)}, modelCenter, fxScale, fxColor);`
    : `fxSnowFlakeSplat(i, fxTime, fxLens, ${f(it.t0)}, ${f(it.grow)}, ${f(it.tMelt)}, ${f(it.melt)}, ${v3(it.box)}, ${f(it.ground)}, modelCenter, fxScale, fxColor);`;

/** Stable uniform name for the m-th procedural splat entity (snow flakes or night stars). */
export const fxProcUniformName = (slot: number): string => `fxProcId${slot}`;

export type FxShaderPatch = {
  decls: string;
  body: string;
};

/**
 * Build the vertex-shader declarations and per-splat dispatch body from shared `src/fxMath.ts` GLSL.
 * Capture splats run all items in order; sky PLY splats run only `FX_ON_SKY` items; procedural entities
 * unpack their per-resource index from the work buffer color and evaluate stars or snowflakes.
 */
export function refuseWeather(fx: FxDef) {
  const index = fx.items.findIndex(it => it.kind === "fog");
  if (index >= 0) throw new Error(`EFFECTS[${index}] fog needs Radix on WebGPU. PlayCanvas cannot draw fog.`);
}

export function buildFxShader(fx: FxDef): FxShaderPatch {
  refuseWeather(fx);
  const key = fx.glowKey;
  const windows = fx.items.map(fxWindow);
  const kinds = Array.from(new Set(fx.items.map((it) => it.kind)));
  const procSlots: { slot: number; it: FxItemOf<"snow"> | FxItemOf<"night">; win: [number, number] }[] = [];
  fx.items.forEach((it, k) => {
    if (fxHasProceduralSplats(it)) {
      procSlots.push({
        slot: procSlots.length,
        it: it as FxItemOf<"snow"> | FxItemOf<"night">,
        win: windows[k],
      });
    }
  });

  const procUniformDecls = procSlots.map((p) => `uniform float ${fxProcUniformName(p.slot)};`).join("\n");
  const decls = [
    "uniform float fxTime;",
    "uniform vec3 fxLens;",
    "uniform float fxCapId;",
    "uniform float fxSkyId;",
    "uniform int fxCapOffset;",
    ...(procUniformDecls ? [procUniformDecls] : []),
    fxCommonGlsl(),
    ...kinds.map((k) => KIND_GLSL[k]()),
  ].join("\n");

  const captureCalls = fx.items
    .map((it, k) => `if (t > ${f(windows[k][0])} && t < ${f(windows[k][1])}) { ${callFor(it, key)} }`)
    .join("\n      ");

  const skyCalls = fx.items
    .map((it, k) => ({ it, win: windows[k] }))
    .filter(({ it }) => FX_ON_SKY.includes(it.kind))
    .map(({ it, win }) => `if (t > ${f(win[0])} && t < ${f(win[1])}) { ${callFor(it, key)} }`)
    .join("\n      ");

  const procBranches = procSlots
    .map(
      ({ slot, it, win }) => `else if (fxComp == ${fxProcUniformName(slot)}) {
      if (fxTime > ${f(win[0])} && fxTime < ${f(win[1])}) {
        int i = int(round(fxColor.r)) + 256 * int(round(fxColor.g)) + 65536 * int(round(fxColor.b));
        fxQuat = vec4(0.0, 0.0, 0.0, 1.0);
        ${procCallFor(it, key)}
      } else {
        fxColor.a = 0.0;
      }
    }`,
    )
    .join(" ");

  const skyBranch = skyCalls
    ? `else if (fxSkyId >= 0.0 && fxComp == fxSkyId) {
      int i = int(splat.index);
      float t = fxTime;
      vec3 cam = fxLens;
      vec3 pos = modelCenter;
      vec3 scl = fxScale;
      vec4 rgba = fxColor;
      vec4 quat = fxQuat;
      ${skyCalls}
      fxColor = rgba;
    }`
    : "";

  const body = `
    float fxComp = float(loadPcId().r);
    vec3 modelCenter = getCenter();
    fxScale = getScale();
    fxQuat = getRotation().yzwx;
    // The packed work buffer caches RGBA in getOpacity(). Read it before getColor().
    float fxOpacityBefore = getOpacity();
    vec4 fxColor = vec4(getColor(), fxOpacityBefore);
    if (fxComp == fxCapId) {
      int i = int(splat.index) - fxCapOffset;
      float t = fxTime;
      vec3 cam = fxLens;
      vec3 pos = modelCenter;
      vec3 scl = fxScale;
      vec4 rgba = fxColor;
      vec4 quat = fxQuat;
      ${captureCalls}
      modelCenter = pos;
      fxScale = scl;
      fxColor = rgba;
      fxQuat = quat;
    } ${skyBranch} ${procBranches}
    if (fxColor.a <= 0.0) {
      gl_Position = discardVec;
      return;
    }
  `;

  return { decls, body };
}

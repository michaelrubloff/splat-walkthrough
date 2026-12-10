// From Morph Lab by VibrantNebula (MIT), src/splatEffects/splatEffectDefaults.ts, src/morphEffects/morphEffectDefaults.ts and src/demo/demoPresets.ts at bed7393
//
// MIT License
//
// Copyright (c) 2026 Morph Lab contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES, OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

// Slider bounds from src/config/effectScale.ts, src/fractal/referenceMath.ts and the desktop effects panels.
// The cue supplies both 3D centers through "from". The film clock supplies progress and elapsed time.
import { PATTERN_MODES, type MaskMode, type MorphStyle, type PatternMode, type RevealPattern } from "./modes.ts";

// Shared leaf names in the ribbon, Geary tile and reveal controls use the displacement shader's uniform names.
export const PATTERN_RANGES = {
  strengthStart: [-0.12, 0.12],
  strengthEnd: [-0.12, 0.12],
  effectScale: [0.05, 4],
  emitterCount: [1, 6], // integer
  emitterRadius: [0, 60],
  influenceRadius: [0.1, 60],
  falloff: [0.25, 8],
  instanceCount: [1, 6], // volumetric kaleidoscope sectors, integer
  phaseDegrees: [-180, 180],

  radiusMeters: [0.1, 1000],
  displacementMeters: [0, 4.5],
  frequency: [-1, 16], // signed spatial frequency, zero excluded by resolve
  colorIntensity: [0, 1],

  ribbonCellDensity: [0.8, 8],
  ribbonColorPhase: [-2, 2],
  ribbonTwist: [-1.5, 1.5],
  ribbonWidth: [0.015, 0.2],
  foldStrength: [0, 1.5],
  symmetry: [3, 12], // integer

  gearyTilesCellDensity: [0.8, 8],
  gearyTilesColorPhase: [-2, 2],
  gearyTilesTwist: [-1.5, 1.5],
  lineWidth: [0.015, 0.2],
  revealSharpness: [0.05, 1],

  displacementRevealAmount: [0, 4.5],
  fieldScale: [0.5, 8],
  frontWidth: [0.03, 0.3],
} as const;

export type PatternSettings = Record<keyof typeof PATTERN_RANGES, number> & {
  axis: "x" | "y" | "z" | "xyz";
  debugTint: boolean;
  debugField: boolean;
  mirrorAlternateInstances: boolean;
  pattern: RevealPattern;
};

export const PATTERN_DEFAULTS: PatternSettings = {
  axis: "y",
  strengthStart: -0.035,
  strengthEnd: 0.035,
  effectScale: 1,
  emitterCount: 1,
  emitterRadius: 40,
  influenceRadius: 40,
  falloff: 2,
  debugTint: false,
  instanceCount: 3,
  phaseDegrees: 0,
  mirrorAlternateInstances: true,

  radiusMeters: 50,
  displacementMeters: 0.18,
  frequency: 1.8,
  colorIntensity: 0,
  debugField: false,

  ribbonCellDensity: 2.7,
  ribbonColorPhase: 0.32,
  ribbonTwist: 0.42,
  ribbonWidth: 0.08,
  foldStrength: 0.72,
  symmetry: 6,

  gearyTilesCellDensity: 3.4,
  gearyTilesColorPhase: 0.18,
  gearyTilesTwist: 0.35,
  lineWidth: 0.08,
  revealSharpness: 0.68,

  pattern: "girihTiles",
  displacementRevealAmount: 0.85,
  fieldScale: 2.4,
  frontWidth: 0.12,
};

// A pattern's ramp uses the displacement timeline duration in seconds.
export const PATTERN_RAMP = 4;
export const TIMELINE_RANGE = [0.25, 60] as const;
export const MORPH_RANGES = { radius: [0.1, 1000], softness: [0.01, 4], dur: TIMELINE_RANGE } as const;
export const MORPH_DEFAULTS = {
  mask: "domainWarp" satisfies MaskMode,
  style: "clean" satisfies MorphStyle,
  dur: 4,
  radius: 1000,
  softness: 0.5,
} as const;

// The fields sample (position - center) / radius. Use a room-sized radius so a phone frame
// contains several cells. Girih and the reveal start with the upstream demo's displacement.
const fieldShowcase = { radiusMeters: 12, frequency: 4, displacementMeters: 0.6, colorIntensity: 0.65 };
const showcaseExceptions: Partial<Record<PatternMode, Partial<PatternSettings>>> = {
  off: {},
  screenKaleidoscope: {},
  volumetricKaleidoscope: { instanceCount: 3, phaseDegrees: 25, mirrorAlternateInstances: true },
  twist: { axis: "y", strengthStart: 0, strengthEnd: 0.12, effectScale: 3, influenceRadius: 20, falloff: 1 },
  fractalBreathing: { ...fieldShowcase, radiusMeters: 10 },
  hexKaleidoscopicIfs: { ...fieldShowcase, frequency: 6 },
  girihDecagon: { ...fieldShowcase, displacementMeters: 0.4, frequency: 1.8, colorIntensity: 1 },
  mandelbulbBloom: { ...fieldShowcase, radiusMeters: 8, colorIntensity: 0.3 },
  displacementReveal: { radiusMeters: 12, displacementRevealAmount: 0.85, pattern: "girihTiles", fieldScale: 2.4, frontWidth: 0.12 },
};
export const PATTERN_SHOWCASE = Object.fromEntries((Object.keys(PATTERN_MODES) as PatternMode[])
  .map(id => [id, showcaseExceptions[id] ?? fieldShowcase])) as Record<PatternMode, Readonly<Partial<PatternSettings>>>;

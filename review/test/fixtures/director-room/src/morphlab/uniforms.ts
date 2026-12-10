// From Morph Lab by VibrantNebula (MIT), src/splatEffects/twistSplatModifier.ts at bed7393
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

import { TSL, type TslNode } from "@sparkjsdev/radix";
import { Vector3 } from "three/webgpu";
import { FX_NEVER, type FxItem } from "../track.ts";
import { PATTERN_DEFAULTS, PATTERN_RANGES } from "./defaults.ts";
import { REVEAL_FIELDS } from "./modes.ts";
import type { MorphUniforms } from "./masks.tsl.ts";

export type PatternItem = Extract<FxItem, { kind: "pattern" }>;
const numericKeys = Object.keys(PATTERN_RANGES) as (keyof typeof PATTERN_RANGES)[];
const axes = { x: 0, y: 1, z: 2, xyz: 3 } as const;

export function createPatternUniforms() {
  const numbers = Object.fromEntries(numericKeys.map(key => [key, TSL.uniform(PATTERN_DEFAULTS[key])])) as
    Record<keyof typeof PATTERN_RANGES, TslNode>;
  return {
    ...numbers, axis: TSL.uniform(1, "int"), pattern: TSL.uniform(REVEAL_FIELDS.girihTiles, "int"),
    mirrorAlternateInstances: TSL.uniform(true, "bool"), mode: TSL.uniform(0, "int"),
    debugField: TSL.uniform(false, "bool"), debugTint: TSL.uniform(false, "bool"),
    center: TSL.uniform(new Vector3()), time: TSL.uniform(0), progress: TSL.uniform(0),
    active: TSL.uniform(false, "bool"), volumetric: TSL.uniform(false, "bool"),
  };
}
export type PatternUniforms = ReturnType<typeof createPatternUniforms>;

export function setPatternUniforms(u: PatternUniforms, it: PatternItem, t: number): void {
  const elapsed = t - it.t0;
  const up = Math.min(1, Math.max(0, (Math.min(t, it.tBack) - it.t0) / it.ramp));
  const down = it.tBack >= FX_NEVER ? 1 : 1 - Math.min(1, Math.max(0, (t - it.tBack) / it.ramp));
  u.time.value = elapsed;
  u.progress.value = up * down;
  u.active.value = elapsed > 0 && t < (it.tBack >= FX_NEVER ? FX_NEVER : it.tBack + it.ramp);
  u.mode.value = it.mode;
  u.volumetric.value = it.layout === "volumetricKaleidoscope";
  u.center.value.fromArray(it.center);
  // Tracks exported before the volumetric layout had no instance controls.
  for (const key of numericKeys) u[key].value = it.settings[key] ?? PATTERN_DEFAULTS[key];
  u.axis.value = axes[it.settings.axis];
  u.pattern.value = REVEAL_FIELDS[it.settings.pattern];
  u.mirrorAlternateInstances.value = it.settings.mirrorAlternateInstances ?? PATTERN_DEFAULTS.mirrorAlternateInstances;
  u.debugField.value = it.settings.debugField;
  u.debugTint.value = it.settings.debugTint;
}

// Morph Lab's "once" playback uses readAnimatedTimelineProgress in src/animation/timeline.ts at bed7393.
export function setMorphUniforms(u: MorphUniforms, it: Extract<FxItem, { kind: "morph" }>, t: number) {
  const x = Math.min(1, Math.max(0, (t - it.t0) / it.dur));
  u.progress.value = x * x * (3 - 2 * x);
  u.time.value = t - it.t0;
  u.mode.value = it.mask;
  u.center.value.fromArray(it.center);
  u.radius.value = it.radius;
  u.softness.value = it.softness;
  u.style.value = it.style;
}

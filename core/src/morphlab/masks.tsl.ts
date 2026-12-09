// From Morph Lab by VibrantNebula (MIT), src/morphEffects/morphMaskModifier.ts at bed7393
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
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import { Vector3 } from "three/webgpu";
import { TSL, type TslNode } from "@sparkjsdev/radix";
import { MASK_MODES, type MaskMode } from "./modes.ts";
export { MASK_MODES, type MaskMode };

const {
  Fn, If, Loop, abs, atan, clamp, cos, distance, dot, float, floor, fract, int, length,
  log, max, min, mix, mod, normalize, pow, sin, smoothstep, step, uniform, vec2, vec3,
} = TSL;

export type MorphUniforms = {
  mode: TslNode;
  center: TslNode;
  progress: TslNode;
  radius: TslNode;
  softness: TslNode;
  time: TslNode;
  style: TslNode;
  invert: TslNode;
};

export function createMorphUniforms(): MorphUniforms {
  return {
    mode: uniform(0, "int"),
    center: uniform(new Vector3()),
    progress: uniform(0),
    radius: uniform(50),
    softness: uniform(0.35),
    time: uniform(0),
    style: uniform(0, "int"),
    invert: uniform(0),
  };
}

function modeSetHash(values: readonly number[]): string {
  let h = 2166136261;
  for (const v of values) {
    h ^= v & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${values.length}_${h.toString(16)}`;
}

// Balanced integer dispatch keeps WGSL/GLSL nesting depth O(log N) and emits only active modes.
function dispatchSorted(selector: TslNode, entries: ReadonlyArray<readonly [number, () => void]>): void {
  if (entries.length === 0) return;
  if (entries.length === 1) {
    If(selector.equal(int(entries[0][0])), entries[0][1]);
    return;
  }
  const mid = entries.length >> 1;
  const pivot = entries[mid][0];
  If(selector.lessThan(int(pivot)), () => {
    dispatchSorted(selector, entries.slice(0, mid));
  }).Else(() => {
    dispatchSorted(selector, entries.slice(mid));
  });
}

// float morphLabSphereMask(vec3 center, vec3 pivot, float radius, float softness, float progress)
const sphereMask = Fn(([center, pivot, radius, softness, progress]: [TslNode, TslNode, TslNode, TslNode, TslNode]) => {
  const revealRadius = mix(softness.negate(), radius, progress);
  const distanceToPivot = distance(center, pivot);
  return smoothstep(revealRadius.sub(softness), revealRadius.add(softness), distanceToPivot);
}).setLayout({
  name: "mlSphereMask",
  type: "float",
  inputs: [
    { name: "center", type: "vec3" },
    { name: "pivot", type: "vec3" },
    { name: "radius", type: "float" },
    { name: "softness", type: "float" },
    { name: "progress", type: "float" },
  ],
});

// vec2 morphLabFoldSquare(vec2 p)
const foldSquare = Fn(([p]: [TslNode]) => {
  return abs(fract(p.add(0.5)).sub(0.5));
}).setLayout({
  name: "mlFoldSquareMask",
  type: "vec2",
  inputs: [{ name: "p", type: "vec2" }],
});

// vec2 morphLabFoldHex(vec2 p)
const foldHex = Fn(([p]: [TslNode]) => {
  const k = vec2(-0.8660254, 0.5);
  const q = abs(p).toVar();
  q.subAssign(k.mul(min(dot(k, q), 0).mul(2)));
  return abs(fract(q.add(0.5)).sub(0.5));
}).setLayout({
  name: "mlFoldHexMask",
  type: "vec2",
  inputs: [{ name: "p", type: "vec2" }],
});

// float morphLabRand(vec2 n)
const rand = Fn(([n]: [TslNode]) => {
  return fract(sin(cos(dot(n, vec2(12.9898, 12.1414)))).mul(83758.5453));
}).setLayout({
  name: "mlRand",
  type: "float",
  inputs: [{ name: "n", type: "vec2" }],
});

// float morphLabNoise(vec2 n)
const noise = Fn(([n]: [TslNode]) => {
  const b = floor(n);
  const f = smoothstep(vec2(0), vec2(1), fract(n));
  return mix(
    mix(rand(b), rand(b.add(vec2(1, 0))), f.x),
    mix(rand(b.add(vec2(0, 1))), rand(b.add(vec2(1, 1))), f.x),
    f.y,
  );
}).setLayout({
  name: "mlNoise",
  type: "float",
  inputs: [{ name: "n", type: "vec2" }],
});

// float morphLabFbm(vec2 n)
const fbm = Fn(([n]: [TslNode]) => {
  const q = n.toVar();
  const total = float(0).toVar();
  const amplitude = float(1).toVar();
  Loop(5, () => {
    total.addAssign(noise(q).mul(amplitude));
    q.addAssign(q.mul(1.7));
    amplitude.mulAssign(0.47);
  });
  return total;
}).setLayout({
  name: "mlFbm",
  type: "float",
  inputs: [{ name: "n", type: "vec2" }],
});

// float morphLabLine(float value, float width)
const line = Fn(([value, width]: [TslNode, TslNode]) => {
  return smoothstep(width, width.mul(2.2), abs(value)).oneMinus();
}).setLayout({
  name: "mlLine",
  type: "float",
  inputs: [
    { name: "value", type: "float" },
    { name: "width", type: "float" },
  ],
});

// float morphLabCircleStroke(vec2 p, float radius, float width)
const circleStroke = Fn(([p, radius, width]: [TslNode, TslNode, TslNode]) => {
  return smoothstep(width, width.mul(2.2), abs(length(p).sub(radius))).oneMinus();
}).setLayout({
  name: "mlCircleStrokeMask",
  type: "float",
  inputs: [
    { name: "p", type: "vec2" },
    { name: "radius", type: "float" },
    { name: "width", type: "float" },
  ],
});

const deepFieldCache = new Map<string, TslNode>();

// float morphLabDeepFractalField(float variant, vec3 p, float time)
function deepFractalField(variants: readonly number[]): TslNode {
  const key = variants.join(",");
  const cached = deepFieldCache.get(key);
  if (cached) return cached;

  const fn = Fn(([variant, p, time]: [TslNode, TslNode, TslNode]) => {
    const q3 = p.mul(2.15).toVar();
    const q = q3.xz.toVar();
    const radius = max(length(q3), 0.001);
    const planarRadius = max(length(q), 0.001);
    const angle = atan(q.y, q.x);
    const field = float(0).toVar();

    const branches: Record<number, () => void> = {
      0: () => {
        const z = q3.toVar();
        const orbit = float(10).toVar();
        Loop(4, () => {
          orbit.assign(min(orbit, length(z)));
          z.assign(abs(z).div(max(dot(z, z), 0.08)).sub(vec3(0.62, 0.48, 0.7)));
        });
        field.assign(smoothstep(0.12, 1.35, orbit).oneMinus());
      },
      1: () => {
        const z = abs(fract(q3.mul(0.75).add(0.5)).sub(0.5)).toVar();
        Loop(4, () => {
          z.assign(abs(z).mul(2.4).sub(vec3(0.62)));
        });
        field.assign(smoothstep(0.04, 0.42, min(min(abs(z.x), abs(z.y)), abs(z.z))).oneMinus());
      },
      2: () => {
        const z = q.mul(0.72).toVar();
        const trap = float(8).toVar();
        Loop(6, () => {
          z.assign(vec2(z.x.mul(z.x).sub(z.y.mul(z.y)), z.x.mul(z.y).mul(2))
            .add(vec2(sin(time).mul(0.12).add(-0.72), 0.29)));
          trap.assign(min(trap, abs(length(z).sub(0.78))));
        });
        field.assign(smoothstep(0.01, 0.2, trap).oneMinus());
      },
      3: () => {
        field.assign(sin(q.x.div(planarRadius).add(q.y.div(abs(q3.y).add(0.35))).mul(8).add(time).add(radius.mul(4)))
          .mul(0.5).add(0.5));
      },
      4: () => {
        field.assign(max(
          max(line(sin(q3.x.mul(5).add(time)), float(0.11)), line(sin(q3.y.mul(5).sub(time)), float(0.11))),
          line(sin(q3.z.mul(5).add(time.mul(0.7))), float(0.11)),
        ));
      },
      5: () => {
        const z = vec2(0.1, 0).toVar();
        Loop(5, () => {
          z.assign(vec2(sin(z.y.mul(2.2).add(q.x)), cos(z.x.mul(1.9).sub(q.y))).add(q.mul(0.18)));
        });
        field.assign(sin(length(z).mul(7).add(time)).mul(0.5).add(0.5));
      },
      6: () => {
        const a = sin(q.x.add(time)).mul(0.3).add(3.72);
        const b = cos(q.y.sub(time)).mul(0.4).add(2.91);
        const x = fract(sin(q.x.mul(a)).mul(437.3));
        field.assign(sin(x.mul(b).add(q3.y).mul(12)).mul(0.5).add(0.5));
      },
      7: () => {
        const cell = floor(q.mul(3)).toVar();
        const local = fract(q.mul(3)).sub(0.5).toVar();
        const nearest = float(8).toVar();
        Loop(3, 3, ({ i, j }: { i: TslNode; j: TslNode }) => {
          const offset = vec2(float(i).sub(1), float(j).sub(1));
          const cellOffset = cell.add(offset);
          const point = offset.add(vec2(rand(cellOffset), rand(cellOffset.add(11.3)))).sub(local);
          nearest.assign(min(nearest, length(point)));
        });
        field.assign(smoothstep(0.08, 0.48, nearest).oneMinus());
      },
      8: () => {
        const ridges = abs(fbm(q.mul(1.8).add(time.mul(0.08))).mul(2).sub(1)).oneMinus();
        // Guard negative base so pow(..., 2.4) stays finite in WGSL while matching WebGL2's clamped 0.
        field.assign(pow(max(ridges, 0), 2.4));
      },
      9: () => {
        const warp = vec2(fbm(q.add(time.mul(0.15))), fbm(q.yx.sub(time.mul(0.12))));
        field.assign(sin(q.x.add(warp.x.mul(2)).mul(5).add(q.y.add(warp.y.mul(2)).mul(4))).mul(0.5).add(0.5));
      },
      10: () => {
        field.assign(cos(radius.mul(8).add(sin(angle.mul(4).add(time)).mul(3)).add(q3.y.mul(2))).mul(0.5).add(0.5));
      },
      11: () => {
        const torus = abs(length(q).sub(sin(q3.y.mul(3).add(time)).mul(0.12).add(0.55)));
        field.assign(smoothstep(0.03, 0.18, abs(sin(torus.mul(24).add(angle.mul(5))))).oneMinus());
      },
      12: () => {
        field.assign(sin(q.x.mul(7).add(fbm(q.mul(2).add(time.mul(0.1))).mul(5)).add(q3.y.mul(2))).mul(0.5).add(0.5));
      },
      13: () => {
        const c = abs(fract(q.mul(4).add(time.mul(0.03))).sub(0.5));
        field.assign(smoothstep(0.03, 0.25, max(c.x, c.y)).oneMinus());
      },
      14: () => {
        field.assign(sin(q.x.mul(9).add(time)).mul(cos(q.y.mul(11).sub(time.mul(1.2)))).mul(0.5).add(0.5));
      },
      15: () => {
        const n = float(int(mod(floor(planarRadius.mul(18).add(time.mul(2))), 89)));
        const golden = n.mul(2.399963);
        field.assign(smoothstep(0.015, 0.14, abs(sin(angle.sub(golden)).mul(planarRadius))).oneMinus());
      },
      16: () => {
        const c = fract(q.mul(3));
        field.assign(step(0.66, max(c.x, c.y)).mul(smoothstep(0, 1.8, radius).oneMinus()));
      },
      17: () => {
        const z = q.mul(0.72).toVar();
        Loop(5, () => {
          z.assign(abs(z).div(max(dot(z, z), 0.36)).sub(vec2(0.58, 0.42)));
        });
        const curve = sin(length(z).mul(3).add(time.mul(0.7))).mul(0.5).add(0.5);
        const veil = smoothstep(0.18, 0.88, fbm(q.mul(1.25).add(time.mul(0.04))));
        field.assign(mix(curve, veil, 0.35));
      },
      18: () => {
        field.assign(sin(sin(q.x.mul(3).add(time)).mul(5).add(cos(q.y.mul(4).sub(time)).mul(4)).add(q3.y))
          .mul(0.5).add(0.5));
      },
      19: () => {
        const a = vec2(fbm(q.add(time.mul(0.07))), fbm(q.yx.sub(time.mul(0.09))));
        const b = vec2(fbm(q.mul(1.7).sub(a)), fbm(q.yx.mul(1.7).add(a)));
        field.assign(smoothstep(0.25, 0.85, length(a.sub(b))));
      },
      20: () => {
        const c = fract(q.mul(5)).sub(0.5);
        field.assign(line(min(abs(c.x), abs(c.y)).sub(fbm(q.mul(2)).mul(0.12)), float(0.08)));
      },
      21: () => {
        field.assign(smoothstep(0.18, 0.95, fbm(q.mul(2.5).add(vec2(time.mul(0.08), time.mul(-0.05))))));
      },
      22: () => {
        field.assign(sin(log(radius.add(0.04)).mul(11).add(angle.mul(9)).add(time.mul(1.6))).mul(0.5).add(0.5));
      },
      23: () => {
        const folded = abs(fract(q.mul(2).add(0.5)).sub(0.5));
        field.assign(max(
          circleStroke(folded, float(0.28), float(0.035)),
          sin(fbm(folded.mul(8)).mul(9).add(time)).mul(0.5).add(0.5),
        ));
      },
      24: () => {
        const z = q.mul(0.6).toVar();
        const trap = float(9).toVar();
        Loop(5, () => {
          z.assign(abs(z).div(max(dot(z, z), 0.18)).sub(vec2(sin(time).mul(0.1).add(0.54), 0.48)));
          trap.assign(min(trap, abs(length(z).sub(0.42))));
        });
        field.assign(smoothstep(0.02, 0.22, trap).oneMinus());
      },
    };

    const active: Array<readonly [number, () => void]> = [];
    for (const v of variants) {
      if (branches[v]) active.push([v, branches[v]]);
    }
    dispatchSorted(variant, active);
    return clamp(field, 0, 1);
  }).setLayout({
    name: `mlDeepFractalField_${modeSetHash(variants)}`,
    type: "float",
    inputs: [
      { name: "variant", type: "int" },
      { name: "p", type: "vec3" },
      { name: "time", type: "float" },
    ],
  });

  deepFieldCache.set(key, fn);
  return fn;
}

const favoriteFieldCache = new Map<string, TslNode>();

// float morphLabFavoriteField(float variant, vec3 p, float time)
function favoriteField(variants: readonly number[]): TslNode {
  const key = variants.join(",");
  const cached = favoriteFieldCache.get(key);
  if (cached) return cached;

  const fn = Fn(([variant, p, time]: [TslNode, TslNode, TslNode]) => {
    const q = p.xz.toVar();
    const radius = max(length(q), 0.001);
    const angle = atan(q.y, q.x);
    const y = p.y;
    const breathe = sin(time.mul(0.8).add(radius.mul(1.7))).mul(0.5).add(0.5);
    const field = float(0).toVar();

    const branches: Record<number, () => void> = {
      0: () => {
        const braidA = line(sin(angle.mul(5).add(radius.mul(6)).sub(time.mul(1.4))), float(0.13));
        const braidB = line(sin(angle.mul(-4).add(radius.mul(5.2)).add(time.mul(1.1))), float(0.11));
        field.assign(max(braidA, braidB).mul(fbm(q.mul(1.4).add(time.mul(0.08))).mul(0.55).add(0.45)));
      },
      1: () => {
        const spiral = line(sin(log(radius.add(0.04)).mul(8).add(angle.mul(7)).sub(time.mul(1.8))), float(0.17));
        field.assign(max(spiral, circleStroke(q, sin(time.add(y)).mul(0.18).add(0.35), float(0.045))));
      },
      2: () => {
        const ring = circleStroke(q, fract(radius.mul(1.7).sub(time.mul(0.25))).mul(0.9).add(0.1), float(0.05));
        field.assign(max(ring, line(sin(angle.mul(9).add(time)), float(0.12))));
      },
      3: () => {
        const warp = vec2(fbm(q.mul(1.6).add(time.mul(0.1))), fbm(q.yx.mul(1.8).sub(time.mul(0.09))));
        field.assign(line(sin(q.x.add(warp.x).mul(5.5).add(q.y.add(warp.y).mul(3.5)).add(time)), float(0.16)));
      },
      4: () => {
        const folded = foldHex(q.mul(2.2).add(time.mul(0.04)));
        field.assign(max(
          circleStroke(folded, breathe.mul(0.06).add(0.23), float(0.035)),
          line(sin(angle.mul(8).add(radius.mul(4))), float(0.12)),
        ));
      },
      5: () => {
        const folded = foldSquare(q.mul(2.6).add(vec2(time.mul(0.04), time.mul(-0.03))));
        field.assign(max(line(folded.x.sub(folded.y), float(0.055)), line(folded.x.add(folded.y).sub(0.42), float(0.05))));
      },
      6: () => {
        const folded = foldHex(q.mul(2.1));
        const girih = max(
          line(sin(folded.x.add(folded.y).mul(22).add(time)), float(0.18)),
          circleStroke(folded, breathe.mul(0.05).add(0.26), float(0.035)),
        );
        field.assign(girih.mul(sin(y.mul(3).add(time)).mul(0.35).add(0.65)));
      },
      7: () => {
        const folded = foldHex(q.mul(1.9).add(time.mul(0.03)));
        field.assign(max(
          circleStroke(folded, sin(radius.mul(4).sub(time)).mul(0.12).add(0.2), float(0.04)),
          line(sin(angle.mul(10).add(radius.mul(5))), float(0.1)),
        ));
      },
      8: () => {
        const folded = foldHex(q.mul(2.4));
        field.assign(max(
          line(sin(folded.x.mul(26).add(time)), float(0.16)),
          line(sin(folded.y.mul(26).sub(time.mul(0.8))), float(0.16)),
        ));
      },
      9: () => {
        const spiral = line(sin(radius.mul(7).add(angle.mul(12)).sub(time.mul(1.2))), float(0.14));
        const folded = foldHex(q.mul(1.5));
        field.assign(max(spiral, circleStroke(folded, float(0.28), float(0.035))));
      },
      10: () => {
        const warp = q.add(vec2(sin(q.y.mul(2.4).add(time)), cos(q.x.mul(2.1).sub(time))).mul(0.32));
        field.assign(line(sin(log(length(warp).add(0.05)).mul(9).add(atan(warp.y, warp.x).mul(6))), float(0.14)));
      },
      11: () => {
        const rings = line(sin(radius.mul(10).sub(time.mul(1.5))), float(0.13));
        const petals = line(sin(angle.mul(12).add(sin(radius.mul(3).add(time)).mul(2))), float(0.12));
        field.assign(max(rings, petals));
      },
      12: () => {
        const folded = foldSquare(q.mul(1.8).add(fbm(q.add(time.mul(0.07))).mul(0.18)));
        field.assign(max(line(folded.x, float(0.06)), line(folded.y, float(0.06))).mul(breathe.mul(0.3).add(0.7)));
      },
      13: () => {
        const helixA = line(sin(y.mul(4).add(angle.mul(3)).add(time.mul(1.2))), float(0.13));
        const helixB = line(sin(y.mul(4).sub(angle.mul(3)).sub(time.mul(1.1))), float(0.13));
        field.assign(max(helixA, helixB).mul(smoothstep(0.4, 5.5, radius).oneMinus()));
      },
      14: () => {
        const foldedAngle = abs(fract(angle.add(3.14159).div(6.28318).mul(6).add(0.5)).sub(0.5));
        field.assign(line(sin(radius.add(foldedAngle).mul(9).add(y.mul(2)).sub(time)), float(0.14)));
      },
      15: () => {
        const k = vec3(sin(p.z.add(time)), cos(p.x.sub(time.mul(0.8))), sin(p.y.add(radius)));
        const klein = sin(p.x.mul(k.x).add(p.y.mul(k.y)).add(p.z.mul(k.z)).mul(3.4).add(time));
        field.assign(line(klein, float(0.16)));
      },
      16: () => {
        const aurora = q.add(vec2(fbm(q.add(time.mul(0.08))), fbm(q.yx.sub(time.mul(0.06)))));
        field.assign(smoothstep(0.35, 0.95, fbm(aurora.mul(2).add(vec2(0, y.mul(0.4))))));
      },
      17: () => {
        const cell = abs(fract(q.mul(3.2).add(time.mul(0.04))).sub(0.5));
        const cellular = smoothstep(0.1, 0.38, length(cell)).oneMinus();
        field.assign(max(cellular, line(sin(cell.x.sub(cell.y).mul(30).add(time)), float(0.18))));
      },
      18: () => {
        const klein = sin(p.x.mul(3).add(sin(p.z.mul(2.2).add(time))).add(cos(p.y.mul(2).sub(time))));
        const ribbon = line(sin(angle.mul(5).add(radius.mul(7)).add(time)), float(0.13));
        field.assign(max(line(klein, float(0.16)), ribbon));
      },
      19: () => {
        const harmonic = sin(p.x.mul(2.1).add(time))
          .add(sin(p.y.mul(2.7).sub(time.mul(0.7))))
          .add(sin(p.z.mul(2.4).add(radius)));
        const tunnel = line(sin(log(radius.add(0.05)).mul(10).add(harmonic)), float(0.17));
        field.assign(max(tunnel, circleStroke(q, sin(harmonic).mul(0.08).add(0.45), float(0.04))));
      },
    };

    const active: Array<readonly [number, () => void]> = [];
    for (const v of variants) {
      if (branches[v]) active.push([v, branches[v]]);
    }
    dispatchSorted(variant, active);
    return clamp(field, 0, 1);
  }).setLayout({
    name: `mlFavoriteField_${modeSetHash(variants)}`,
    type: "float",
    inputs: [
      { name: "variant", type: "int" },
      { name: "p", type: "vec3" },
      { name: "time", type: "float" },
    ],
  });

  favoriteFieldCache.set(key, fn);
  return fn;
}

const experimentalFieldCache = new Map<string, TslNode>();

function starPointsForMode(mode: number): number {
  if (mode > 22) return 16;
  if (mode > 21) return 12;
  if (mode > 20) return 10;
  return 8;
}

// float morphLabExperimentalField(float mode, vec3 center, vec3 pivot, float time)
function experimentalField(fractalModes: readonly number[]): TslNode {
  const key = fractalModes.join(",");
  const cached = experimentalFieldCache.get(key);
  if (cached) return cached;

  const directModes = fractalModes.filter(m => m >= 1 && m <= 19);
  const starModes = fractalModes.filter(m => m >= 20 && m <= 24);
  const deepModes = fractalModes.filter(m => m >= 25 && m <= 49);
  const favModes = fractalModes.filter(m => m >= 50 && m <= 69);

  const deepFn = deepModes.length > 0 ? deepFractalField(deepModes.map(m => m - 25)) : null;
  const favFn = favModes.length > 0 ? favoriteField(favModes.map(m => m - 50)) : null;

  const fn = Fn(([mode, center, pivot, time]: [TslNode, TslNode, TslNode, TslNode]) => {
    const p = center.sub(pivot).toVar();
    const idlePhase = time.mul(0.2);
    p.xz.addAssign(vec2(sin(idlePhase.mul(1.3)), cos(idlePhase.mul(1.1))).mul(0.2));
    p.y.addAssign(sin(idlePhase.mul(1.7).add(length(p.xz))).mul(0.08));
    const frequency = float(2.5);
    const out = float(0).toVar();

    const directBranches: Record<number, () => void> = {
      1: () => {
        const q = foldSquare(p.xz.mul(frequency).add(time.mul(0.05)));
        out.assign(clamp(length(q).mul(2.2).oneMinus().add(sin(p.y.mul(3).add(time)).mul(0.2)), 0, 1));
      },
      2: () => {
        const q = foldHex(p.xz.mul(frequency).add(time.mul(0.04)));
        out.assign(clamp(length(q).mul(2.6).oneMinus().add(cos(p.y.mul(3).sub(time)).mul(0.2)), 0, 1));
      },
      3: () => {
        const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
        const maze = max(
          line(length(q.sub(0.24)).sub(0.24), float(0.045)),
          line(length(q.add(0.24)).sub(0.24), float(0.045)),
        );
        out.assign(clamp(maze.add(sin(p.y.mul(2).add(time)).mul(0.2)), 0, 1));
      },
      4: () => {
        const q = p.xz.mul(frequency).toVar();
        q.addAssign(vec2(fbm(q.add(time.mul(0.12))), fbm(q.yx.sub(time.mul(0.1)))).mul(0.75));
        out.assign(clamp(sin(q.x.mul(2).add(cos(q.y.mul(1.7).add(time)))).mul(0.5).add(0.5), 0, 1));
      },
      5: () => {
        const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5).toVar();
        const field = float(0).toVar();
        Loop(6, ({ i }: { i: TslNode }) => {
          const a = float(i).mul(6.28318 / 6);
          field.assign(max(field, circleStroke(q.sub(vec2(cos(a), sin(a)).mul(0.24)), float(0.24), float(0.035))));
        });
        out.assign(clamp(field.add(sin(p.y.mul(2.5).add(time)).mul(0.18)), 0, 1));
      },
      6: () => {
        const radius = max(length(p.xz), 0.001);
        const angle = atan(p.z, p.x);
        out.assign(clamp(sin(log(radius.add(0.05)).mul(6).add(angle.mul(12)).sub(time.mul(1.5))).mul(0.5).add(0.5), 0, 1));
      },
      7: () => {
        const q = foldHex(p.xz.mul(frequency));
        out.assign(clamp(sin(q.x.add(q.y).mul(18).add(sin(p.y.mul(2).add(time)))).mul(0.5).add(0.5), 0, 1));
      },
      8: () => {
        const q = p.xz.mul(frequency);
        out.assign(clamp(sin(q.x.mul(3).add(sin(q.y.mul(2).add(time))).add(fbm(q).mul(4))).mul(0.5).add(0.5), 0, 1));
      },
      9: () => {
        const q = p.xz.mul(frequency);
        const a = atan(q.y, q.x);
        const r = length(q);
        out.assign(clamp(sin(r.mul(9).sub(time.mul(1.3)).add(sin(a.mul(9).add(time)).mul(2))).mul(0.5).add(0.5), 0, 1));
      },
      10: () => {
        const q = foldHex(p.xz.mul(frequency).add(time.mul(0.03)));
        const veins = line(sin(q.x.sub(q.y).mul(24).add(time)), float(0.18));
        out.assign(clamp(max(veins, circleStroke(q, sin(time).mul(0.04).add(0.22), float(0.035))), 0, 1));
      },
      11: () => {
        const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
        const eye = circleStroke(vec2(q.x.mul(1.8), q.y), float(0.26), float(0.035));
        const iris = circleStroke(q, sin(time.add(length(p.xz))).mul(0.03).add(0.08), float(0.025));
        out.assign(clamp(max(eye, iris).add(fbm(q.mul(3).add(time.mul(0.1))).mul(0.2)), 0, 1));
      },
      12: () => {
        const q = foldSquare(p.xz.mul(frequency).add(fbm(p.xz.add(time)).mul(0.08)));
        const circuit = max(line(q.x, float(0.045)), line(q.y, float(0.045)));
        out.assign(clamp(circuit.add(circleStroke(q, float(0.28), float(0.025))), 0, 1));
      },
      13: () => {
        const q = p.xz.mul(frequency);
        const bolt = line(sin(q.x.mul(4).add(fbm(q.add(time.mul(0.2))).mul(8))).sub(q.y.mul(0.35)), float(0.08));
        out.assign(clamp(bolt.add(sin(p.y.mul(4).add(time)).mul(0.25)), 0, 1));
      },
      14: () => {
        const q = foldHex(p.xz.mul(frequency)).toVar();
        const flower = float(0).toVar();
        Loop(8, ({ i }: { i: TslNode }) => {
          const a = float(i).mul(6.28318 / 8).add(time.mul(0.08));
          flower.assign(max(flower, circleStroke(q.sub(vec2(cos(a), sin(a)).mul(0.16)), float(0.16), float(0.025))));
        });
        out.assign(clamp(flower, 0, 1));
      },
      15: () => {
        const q = p.xz.mul(frequency).toVar();
        q.addAssign(vec2(sin(q.y.mul(2).add(time)), cos(q.x.mul(2).sub(time))).mul(0.22));
        out.assign(clamp(sin(q.x.mul(5)).mul(cos(q.y.mul(5).add(time))).mul(0.5).add(0.5), 0, 1));
      },
      16: () => {
        const q = p.xz.mul(frequency);
        const r = max(length(q), 0.001);
        const a = atan(q.y, q.x);
        out.assign(clamp(sin(log(r.add(0.08)).mul(10).add(a.mul(7)).add(time.mul(1.8))).mul(0.5).add(0.5), 0, 1));
      },
      17: () => {
        const q = foldSquare(p.xz.mul(frequency));
        const glass = max(line(q.x.sub(q.y), float(0.055)), line(q.x.add(q.y), float(0.055)));
        out.assign(clamp(max(glass, circleStroke(q, float(0.34), float(0.022))), 0, 1));
      },
      18: () => {
        const q = foldHex(p.xz.mul(frequency).add(time.mul(0.02)));
        const dendrite = max(line(sin(q.x.mul(18).add(time)), float(0.2)), line(sin(q.y.mul(18).sub(time)), float(0.2)));
        out.assign(clamp(dendrite.mul(length(q).oneMinus()), 0, 1));
      },
      19: () => {
        const q = p.xz.mul(frequency);
        const branches = fbm(q.mul(2).add(time.mul(0.08)));
        const bloom = circleStroke(fract(q.add(branches)).sub(0.5), sin(time).mul(0.08).add(0.2), float(0.04));
        out.assign(clamp(bloom.add(branches.mul(0.25)), 0, 1));
      },
    };

    const emitDirect = () => {
      const entries: Array<readonly [number, () => void]> = [];
      for (const m of directModes) {
        if (directBranches[m]) entries.push([m, directBranches[m]]);
      }
      dispatchSorted(mode, entries);
    };

    const emitStars = () => {
      const emitBody = () => {
        const basePoints = starPointsForMode(starModes[0]);
        const points = float(basePoints).toVar();
        for (const m of starModes.slice(1)) {
          const pts = starPointsForMode(m);
          if (pts !== basePoints) {
            If(mode.equal(int(m)), () => {
              points.assign(float(pts));
            });
          }
        }
        const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
        const radius = max(length(q), 0.001);
        const angle = atan(q.y, q.x);
        const starRadius = abs(cos(angle.mul(points).mul(0.5).add(time.mul(0.15)))).mul(0.1).add(0.25);
        out.assign(clamp(
          max(circleStroke(q, starRadius, float(0.04)), line(sin(angle.mul(points)).mul(radius), float(0.035))),
          0,
          1,
        ));
      };

      if (starModes.length === 5) {
        If(mode.greaterThanEqual(int(20)).and(mode.lessThanEqual(int(24))), emitBody);
      } else {
        const cond = starModes.map(m => mode.equal(int(m))).reduce((a, b) => a.or(b));
        If(cond, emitBody);
      }
    };

    const emitDeep = () => {
      if (!deepFn) return;
      const cond = deepModes.length === 1
        ? mode.equal(int(deepModes[0]))
        : mode.greaterThanEqual(int(25)).and(mode.lessThanEqual(int(49)));
      If(cond, () => {
        out.assign(deepFn(mode.sub(int(25)), p, time));
      });
    };

    const emitFav = () => {
      if (!favFn) return;
      const cond = favModes.length === 1
        ? mode.equal(int(favModes[0]))
        : mode.greaterThanEqual(int(50)).and(mode.lessThanEqual(int(69)));
      If(cond, () => {
        out.assign(favFn(mode.sub(int(50)), p, time));
      });
    };

    const groups: Array<{ min: number; emit: () => void }> = [];
    if (directModes.length > 0) groups.push({ min: directModes[0], emit: emitDirect });
    if (starModes.length > 0) groups.push({ min: starModes[0], emit: emitStars });
    if (deepModes.length > 0) groups.push({ min: deepModes[0], emit: emitDeep });
    if (favModes.length > 0) groups.push({ min: favModes[0], emit: emitFav });

    const dispatchGroups = (list: ReadonlyArray<{ min: number; emit: () => void }>): void => {
      if (list.length === 0) return;
      if (list.length === 1) {
        list[0].emit();
        return;
      }
      const mid = list.length >> 1;
      If(mode.lessThan(int(list[mid].min)), () => {
        dispatchGroups(list.slice(0, mid));
      }).Else(() => {
        dispatchGroups(list.slice(mid));
      });
    };

    dispatchGroups(groups);
    return out;
  }).setLayout({
    name: `mlExperimentalField_${modeSetHash(fractalModes)}`,
    type: "float",
    inputs: [
      { name: "mode", type: "int" },
      { name: "center", type: "vec3" },
      { name: "pivot", type: "vec3" },
      { name: "time", type: "float" },
    ],
  });

  experimentalFieldCache.set(key, fn);
  return fn;
}

// float morphLabRevealCoverage(float progress)
const revealCoverage = Fn(([progress]: [TslNode]) => {
  const p = clamp(progress, 0, 1);
  const opening = smoothstep(0, 0.25, p).mul(0.28);
  const middle = smoothstep(0.25, 0.72, p).mul(0.42);
  const late = smoothstep(0.72, 1, p).mul(0.3);
  return clamp(opening.add(middle).add(late), 0, 1);
}).setLayout({
  name: "mlRevealCoverage",
  type: "float",
  inputs: [{ name: "progress", type: "float" }],
});

// float morphLabRevealFillStage(float progress)
const revealFillStage = Fn(([progress]: [TslNode]) => {
  return smoothstep(0.34, 0.94, clamp(progress, 0, 1));
}).setLayout({
  name: "mlRevealFillStage",
  type: "float",
  inputs: [{ name: "progress", type: "float" }],
});

// float morphLabRevealPatternThreshold(float progress)
const revealPatternThreshold = Fn(([progress]: [TslNode]) => {
  return mix(0.98, -0.05, revealCoverage(progress));
}).setLayout({
  name: "mlRevealPatternThreshold",
  type: "float",
  inputs: [{ name: "progress", type: "float" }],
});

const revealMaskCache = new Map<string, TslNode>();

// float morphLabFractalRevealMask(float mode, vec3 center, vec3 pivot, float time, float progress, float softness)
function fractalRevealMask(fractalModes: readonly number[]): TslNode {
  const key = fractalModes.join(",");
  const cached = revealMaskCache.get(key);
  if (cached) return cached;

  const fieldFn = experimentalField(fractalModes);
  const fn = Fn(([mode, center, pivot, time, progress, softness]: [TslNode, TslNode, TslNode, TslNode, TslNode, TslNode]) => {
    const p = center.sub(pivot);
    const safeSoftness = max(softness, 0.0001);
    const baseField = fieldFn(mode, center, pivot, time);
    const patternThreshold = revealPatternThreshold(progress);
    const baseMask = smoothstep(
      patternThreshold.sub(safeSoftness.mul(0.72)),
      patternThreshold.add(safeSoftness.mul(0.72)),
      baseField,
    );

    const detailStage = smoothstep(0.25, 0.86, progress);
    const detailCenter = pivot.add(p.mul(detailStage.mul(0.86).add(1))).toVar();
    detailCenter.xz.addAssign(
      normalize(p.xz.add(vec2(0.0001, 0.0002)))
        .mul(sin(length(p.xz).mul(1.7).add(time.mul(0.6))))
        .mul(detailStage)
        .mul(0.18),
    );
    const detailField = fieldFn(mode, detailCenter, pivot, time.add(detailStage.mul(3.4)));
    const detailThreshold = mix(0.92, 0.08, smoothstep(0.25, 0.95, progress));
    const detailMask = smoothstep(
      detailThreshold.sub(safeSoftness.mul(0.52)),
      detailThreshold.add(safeSoftness.mul(0.52)),
      detailField,
    );
    const filament = line(
      detailField.sub(baseField).add(sin(length(p).mul(1.4).add(time).add(progress.mul(5.2))).mul(0.08)),
      float(0.12),
    );

    const fillStage = revealFillStage(progress);
    const fillCenter = pivot.add(p.mul(fillStage.mul(0.5).add(0.58)));
    const fillWarp = vec2(
      fbm(fillCenter.xz.mul(0.38).add(time.mul(0.035))),
      fbm(fillCenter.zx.mul(0.42).sub(time.mul(0.03))),
    );
    const fillField = mix(
      fbm(fillCenter.xz.mul(0.32).add(fillWarp.mul(0.72))),
      smoothstep(0, max(length(p), 0.001), length(fillCenter.sub(pivot))).oneMinus(),
      0.22,
    );
    const fillMask = smoothstep(
      fillStage.oneMinus(),
      fillStage.oneMinus().add(safeSoftness.mul(1.45)),
      fillField,
    );

    const stagedMask = max(
      max(baseMask, detailMask.mul(filament.mul(0.52).add(0.48))),
      fillMask.mul(fillStage).mul(0.92),
    );
    return clamp(mix(baseMask, stagedMask, detailStage), 0, 1);
  }).setLayout({
    name: `mlFractalRevealMask_${modeSetHash(fractalModes)}`,
    type: "float",
    inputs: [
      { name: "mode", type: "int" },
      { name: "center", type: "vec3" },
      { name: "pivot", type: "vec3" },
      { name: "time", type: "float" },
      { name: "progress", type: "float" },
      { name: "softness", type: "float" },
    ],
  });

  revealMaskCache.set(key, fn);
  return fn;
}

// vec3 morphLabFireColor(vec3 center, vec3 pivot, float time, float edge)
const fireColor = Fn(([center, pivot, time, edge]: [TslNode, TslNode, TslNode, TslNode]) => {
  const p3 = center.sub(pivot);
  const p = vec2(length(p3.xz), p3.y).mul(1.85).toVar();
  p.x.subAssign(time.mul(0.55));
  p.addAssign(sin(p.yx.mul(4).add(vec2(0.2, -0.3).mul(time))).mul(0.04));
  const q = fbm(p.sub(time.mul(0.3)));
  const r = fbm(p.add(q).sub(time.mul(0.9)));
  const ember = mix(vec3(0.55, 0.02, 0), vec3(1, 0.85, 0.08), clamp(r.add(edge), 0, 1));
  return ember.mul(edge.mul(1.4).add(0.45));
}).setLayout({
  name: "mlFireColor",
  type: "vec3",
  inputs: [
    { name: "center", type: "vec3" },
    { name: "pivot", type: "vec3" },
    { name: "time", type: "float" },
    { name: "edge", type: "float" },
  ],
});

// vec3 morphLabPlasmaColor(vec3 center, vec3 pivot, float time, float edge)
const plasmaColor = Fn(([center, pivot, time, edge]: [TslNode, TslNode, TslNode, TslNode]) => {
  const p = center.sub(pivot);
  const wave = sin(p.x.mul(4).add(time.mul(2.1)))
    .add(sin(p.y.mul(5).sub(time.mul(1.7))))
    .add(sin(p.z.mul(3.5).add(time)));
  const glow = clamp(wave.mul(0.18).add(0.5).add(edge.mul(0.8)), 0, 1);
  return mix(vec3(0.12, 0.35, 1), vec3(1, 0.2, 0.95), glow).mul(edge.add(0.35));
}).setLayout({
  name: "mlPlasmaColor",
  type: "vec3",
  inputs: [
    { name: "center", type: "vec3" },
    { name: "pivot", type: "vec3" },
    { name: "time", type: "float" },
    { name: "edge", type: "float" },
  ],
});

export function morphMask(modes: number[], u: MorphUniforms, p: TslNode): { visible: TslNode; edge: TslNode } {
  const uniqueModes = [...new Set(modes.map(m => Math.trunc(m)))].sort((a, b) => a - b);
  const fractalModes = uniqueModes.filter(m => m >= 1 && m <= 69);
  const hasFractal = fractalModes.length > 0;
  const mode = int(u.mode);
  const safeSoftness = max(u.softness, 0.0001).toVar();

  const outsideMask = sphereMask(p, u.center, u.radius, safeSoftness, u.progress);
  const targetMask = outsideMask.oneMinus().toVar();

  const fieldFn = hasFractal ? experimentalField(fractalModes) : null;
  const revealFn = hasFractal ? fractalRevealMask(fractalModes) : null;

  if (hasFractal && revealFn) {
    If(mode.greaterThan(int(0)), () => {
      const fractalMask = revealFn(mode, p, u.center, u.time, u.progress, u.softness);
      const radiusInfluence = smoothstep(
        u.radius.sub(safeSoftness),
        u.radius.add(safeSoftness),
        distance(p, u.center),
      ).oneMinus();
      targetMask.assign(fractalMask.mul(radiusInfluence));
    });
  }

  If(u.invert.greaterThan(0.5), () => {
    targetMask.assign(targetMask.oneMinus());
  });

  const startBlend = smoothstep(0, 0.04, u.progress);
  const completionBlend = smoothstep(0.9, 1, u.progress).toVar();
  if (hasFractal) {
    If(mode.greaterThan(int(0)), () => {
      completionBlend.assign(smoothstep(0.96, 1, u.progress));
    });
  }
  targetMask.assign(mix(0, targetMask, startBlend));
  targetMask.assign(mix(targetMask, 1, completionBlend));

  const distanceToPivot = distance(p, u.center);
  const revealRadius = mix(safeSoftness.negate(), u.radius, u.progress);
  const edgeBand = smoothstep(0, safeSoftness.mul(2.5), abs(distanceToPivot.sub(revealRadius))).oneMinus()
    .mul(smoothstep(0.001, 0.04, u.progress))
    .toVar();

  if (hasFractal && fieldFn) {
    If(mode.greaterThan(int(0)), () => {
      const detailStage = smoothstep(0.25, 0.86, u.progress);
      const detailPos = p.add(normalize(p.sub(u.center).add(vec3(0.0001))).mul(detailStage).mul(0.12));
      const detailEdge = line(
        fieldFn(mode, detailPos, u.center, u.time.add(detailStage.mul(3.4)))
          .sub(revealPatternThreshold(u.progress)),
        safeSoftness.mul(0.72),
      );
      edgeBand.assign(max(edgeBand, detailEdge.mul(detailStage)));
    });
  }

  // Upstream cuts the edge in one frame. Fade the combined band before the film switches places.
  return { visible: targetMask, edge: edgeBand.mul(smoothstep(0.8, 1, u.progress).oneMinus()) };
}

export function morphStyleColor(u: MorphUniforms, rgb: TslNode, p: TslNode, edge: TslNode): TslNode {
  const style = int(u.style);
  const shaderColor = vec3(rgb).toVar();
  If(style.greaterThan(int(1)), () => {
    shaderColor.assign(plasmaColor(p, u.center, u.time, edge));
  }).ElseIf(style.greaterThan(int(0)), () => {
    shaderColor.assign(fireColor(p, u.center, u.time, edge));
  });
  return mix(rgb, shaderColor, edge.mul(step(0.5, float(style))));
}

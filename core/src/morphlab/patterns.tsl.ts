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

import { TSL, type TslNode as N } from "@sparkjsdev/radix";
import { fxQuatMul, type FxFields } from "../fx.tsl.ts";
import { PATTERN_MODES } from "./modes.ts";
import type { PatternUniforms } from "./uniforms.ts";

const { Fn, If, Loop, Break, abs, add, atan, clamp, cos, distance, div, dot, exp, float, floor, fract,
  int, length, log, mat2, max, min, mix, mod, mul, normalize, pow, select, sin, smoothstep, step, sub, vec2, vec3, vec4 } = TSL;

// Keep shared fields as shader functions so loops and nested field calls are emitted once per program.
function shaderFn(name: string, type: string, params: Record<string, string>, body: (args: N[]) => N) {
  return Fn(body).setLayout({ name, type, inputs: Object.entries(params).map(([id, type]) => ({ name: id, type })) });
}

// vec2 morphLabTwistPlane(vec2 plane, float longitudinal, float strength)
const twistPlane = shaderFn("mlTwistPlane", "vec2", { plane: "vec2", longitudinal: "float", strength: "float" },
  ([plane, longitudinal, strength]) => {
    const radius = length(plane);
    const theta = atan(plane.y, plane.x).add(longitudinal.mul(strength).mul(6.28318530718));
    return select(radius.lessThanEqual(0.00001), plane, vec2(cos(theta), sin(theta)).mul(radius));
  });

// float morphLabTwistFalloff(vec3 center, vec3 pivot, float influenceRadius, float falloffPower)
const twistFalloff = shaderFn("mlTwistFalloff", "float", { center: "vec3", pivot: "vec3", influenceRadius: "float", falloffPower: "float" },
  ([center, pivot, influenceRadius, falloffPower]) => {
    const safeRadius = max(influenceRadius, 0.0001);
    const distanceToPivot = distance(center, pivot);
    const normalizedDistance = distanceToPivot.div(safeRadius);
    const softFalloff = div(1, add(1, pow(normalizedDistance, max(falloffPower, 0.0001))));
    return clamp(softFalloff, 0, 1);
  });

// vec3 morphLabApplySingleAxisTwist(vec3 center, vec3 pivot, int axis, float strength, float influenceRadius, float falloffPower)
const applySingleAxisTwist = shaderFn("mlApplySingleAxisTwist", "vec3", { center: "vec3", pivot: "vec3", axis: "int", strength: "float", influenceRadius: "float", falloffPower: "float" },
  ([center, pivot, axis, strength, influenceRadius, falloffPower]) => {
    const p = center.sub(pivot).toVar();
    const weighted = strength.mul(twistFalloff(center, pivot, influenceRadius, falloffPower));
    const result = vec3(center).toVar();
    If(abs(strength).greaterThan(0.00001), () => {
      If(axis.equal(0), () => { p.yz.assign(twistPlane(p.yz, p.x, weighted)); })
        .ElseIf(axis.equal(1), () => { p.xz.assign(twistPlane(p.xz, p.y, weighted)); })
        .Else(() => { p.xy.assign(twistPlane(p.xy, p.z, weighted)); });
      result.assign(p.add(pivot));
    });
    return result;
  });

// vec3 morphLabApplyAxisTwist(vec3 center, vec3 pivot, int axis, float strength, float influenceRadius, float falloffPower)
const applyAxisTwist = shaderFn("mlApplyAxisTwist", "vec3", { center: "vec3", pivot: "vec3", axis: "int", strength: "float", influenceRadius: "float", falloffPower: "float" },
  ([center, pivot, axis, strength, influenceRadius, falloffPower]) => {
    const result = vec3(center).toVar();
    If(axis.equal(3), () => {
      const s = strength.mul(0.32);
      for (let k = 0; k < 3; k++) result.assign(applySingleAxisTwist(result, pivot, k, s, influenceRadius, falloffPower));
    }).Else(() => { result.assign(applySingleAxisTwist(center, pivot, axis, strength, influenceRadius, falloffPower)); });
    return result;
  });

// vec3 morphLabEmitterOffset(int axis, float index, float count, float radius)
const emitterOffset = shaderFn("mlEmitterOffset", "vec3", { axis: "int", index: "float", count: "float", radius: "float" },
  ([axis, index, count, radius]) => {
    const angle = float(6.28318530718).mul(index).div(count);
    const offset = vec2(cos(angle), sin(angle)).mul(radius);
    const oriented = select(axis.equal(0), vec3(0, offset), select(axis.equal(1), vec3(offset.x, 0, offset.y), vec3(offset, 0)));
    return select(count.lessThanEqual(1).or(radius.lessThanEqual(0.00001)), vec3(0), oriented);
  });

// vec3 morphLabNearestEmitterPivot(vec3 center, vec3 pivot, int axis, float count, float radius)
const nearestEmitterPivot = shaderFn("mlNearestEmitterPivot", "vec3", { center: "vec3", pivot: "vec3", axis: "int", count: "float", radius: "float" },
  ([center, pivot, axis, count, radius]) => {
    const nearestPivot = pivot.toVar();
    const nearestDistance = float(3.402823466e38).toVar();
    Loop({ start: 0, end: 6, name: "index" }, ({ index }: Record<string, N>) => {
      If(float(index).greaterThanEqual(count), () => {
        Break();
      });
      const candidate = pivot.add(emitterOffset(axis, float(index), count, radius));
      const distanceToCandidate = distance(center, candidate);
      If(distanceToCandidate.lessThan(nearestDistance), () => {
        nearestDistance.assign(distanceToCandidate);
        nearestPivot.assign(candidate);
      });
    });
    return nearestPivot;
  });

// vec3 morphLabPalette(float t)
const palette = shaderFn("mlPalette", "vec3", { t: "float" },
  ([t]) => {
    const a = vec3(0.5);
    const b = vec3(0.5);
    const c = vec3(1);
    const d = vec3(0.263, 0.416, 0.557);
    return a.add(b.mul(cos(mul(6.28318530718, c.mul(t).add(d)))));
  });

// float morphLabFractalBreathField(vec3 p, float time, float frequency)
const fractalBreathField = shaderFn("mlFractalBreathField", "float", { p: "vec3", time: "float", frequency: "float" },
  ([p, time, frequency]) => {
    const q = p.mul(frequency).toVar();
    const total = float(0).toVar();
    const amplitude = float(0.58).toVar();
    Loop({ start: 0, end: 4, name: "index" }, () => {
      q.assign(fract(q.mul(1.55)).sub(0.5));
      const d = length(q).mul(exp(length(p).negate().mul(0.18))).toVar();
      d.assign(abs(sin(d.mul(8).add(time))));
      total.addAssign(pow(div(0.018, max(d, 0.025)), 1.08).mul(amplitude));
      amplitude.mulAssign(0.48);
    });
    return clamp(total, 0, 1);
  });

// float morphLabHash21(vec2 p)
const hash21 = shaderFn("mlHash21", "float", { p: "vec2" },
  ([p]) => {
    return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
  });

// float morphLabValueNoise(vec2 p)
const valueNoise = shaderFn("mlValueNoise", "float", { p: "vec2" },
  ([p]) => {
    const i = floor(p);
    const f = smoothstep(vec2(0), vec2(1), fract(p));
    const a = hash21(i);
    const b = hash21(i.add(vec2(1, 0)));
    const c = hash21(i.add(vec2(0, 1)));
    const d = hash21(i.add(vec2(1, 1)));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  });

// float morphLabFbm2(vec2 p)
const fbm2 = shaderFn("mlFbm2", "float", { p: "vec2" },
  ([inputPoint]) => {
    const p = inputPoint.toVar();
    const total = float(0).toVar();
    const amplitude = float(0.55).toVar();
    Loop({ start: 0, end: 4, name: "index" }, () => {
      total.addAssign(valueNoise(p).mul(amplitude));
      p.assign(p.mul(1.92).add(vec2(2.73, -1.87)));
      amplitude.mulAssign(0.48);
    });
    return total;
  });

// vec3 morphLabFractalBreathOffset(vec3 p, float field, float phase, float displacement, float frequency)
const fractalBreathOffset = shaderFn("mlFractalBreathOffset", "vec3", { p: "vec3", field: "float", phase: "float", displacement: "float", frequency: "float" },
  ([p, field, phase, displacement, frequency]) => {
    const radialDirection = normalize(p.add(vec3(0.0001, 0.0002, 0.0003)));
    const breath = sin(phase);
    const ripple = vec3(sin(p.y.mul(frequency).mul(2.7).add(phase)), sin(p.z.mul(frequency).mul(2.1).add(phase.mul(1.17))), sin(p.x.mul(frequency).mul(2.4).sub(phase.mul(0.91))));
    return radialDirection.mul(breath).add(ripple.mul(0.38)).mul(displacement).mul(field);
  });

// vec2 morphLabFoldSquare(vec2 p)
const foldSquare = shaderFn("mlFoldSquare", "vec2", { p: "vec2" },
  ([inputPoint]) => {
    const p = inputPoint.toVar();
    Loop({ start: 0, end: 3, name: "index" }, () => {
      p.assign(abs(fract(p.mul(1.42)).sub(0.5)));
      p.assign(p.yx.mul(vec2(1, -1)).add(vec2(0.08)));
    });
    return p;
  });

// vec2 morphLabFoldHex(vec2 p)
const foldHex = shaderFn("mlFoldHex", "vec2", { p: "vec2" },
  ([inputPoint]) => {
    const p = inputPoint.toVar();
    const k = vec2(-0.8660254, 0.5);
    Loop({ start: 0, end: 3, name: "index" }, () => {
      p.assign(abs(fract(p.mul(1.36)).sub(0.5)));
      p.subAssign(mul(2, min(dot(k, p), 0)).mul(k));
      p.subAssign(mul(2, min(p.x, 0)).mul(vec2(1, 0)));
    });
    return p;
  });

// vec2 morphLabTwist2(vec2 p, float twist, float phase)
const twist2 = shaderFn("mlTwist2", "vec2", { p: "vec2", twist: "float", phase: "float" },
  ([p, twist, phase]) => {
    const angle = twist.mul(length(p)).add(phase);
    const s = sin(angle);
    const c = cos(angle);
    return mat2(c, s.negate(), s, c).mul(p);
  });

// vec2 morphLabKaleidoFold(vec2 p, float symmetry, float strength)
const kaleidoFold = shaderFn("mlKaleidoFold", "vec2", { p: "vec2", symmetry: "float", strength: "float" },
  ([p, symmetry, strength]) => {
    const safeSymmetry = max(symmetry, 3);
    const angle = atan(p.y, p.x).toVar();
    const radius = length(p);
    const sector = div(6.28318530718, safeSymmetry);
    angle.assign(abs(mod(angle.add(sector.mul(0.5)), sector).sub(sector.mul(0.5))));
    return vec2(cos(angle), sin(angle)).mul(radius).mul(mix(1, 1.35, clamp(strength, 0, 1.5).div(1.5)));
  });

// float morphLabTruchetField(vec3 p, float phase, float frequency)
const truchetField = shaderFn("mlTruchetField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const cell = floor(p.xz.mul(frequency));
    const uv = fract(p.xz.mul(frequency)).sub(0.5).toVar();
    const flip = step(0.5, fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453)));
    uv.x.mulAssign(mix(1, -1, flip));
    const arcA = abs(length(uv.add(vec2(0.5, 0.5))).sub(0.5));
    const arcB = abs(length(uv.sub(vec2(0.5, 0.5))).sub(0.5));
    const maze = sub(1, smoothstep(0.025, 0.12, min(arcA, arcB)));
    return clamp(maze.add(mul(0.25, sin(p.y.mul(frequency).mul(2).add(phase)))), 0, 1);
  });

// float morphLabGearyTilesField(vec3 p, float phase, float density, float lineWidth, float twist, float revealSharpness)
const gearyTilesField = shaderFn("mlGearyTilesField", "float", { p: "vec3", phase: "float", density: "float", lineWidth: "float", twist: "float", revealSharpness: "float" },
  ([p, phase, density, lineWidth, twist, revealSharpness]) => {
    const warped = twist2(p.xz, twist, phase.mul(0.07));
    const cell = floor(warped.mul(density));
    const uv = fract(warped.mul(density)).sub(0.5).toVar();
    const flip = step(0.5, hash21(cell));
    uv.x.mulAssign(mix(1, -1, flip));
    const arcA = abs(length(uv.add(vec2(0.5, 0.5))).sub(0.5));
    const arcB = abs(length(uv.sub(vec2(0.5, 0.5))).sub(0.5));
    const tileLine = sub(1, smoothstep(lineWidth, lineWidth.mul(2.4), min(arcA, arcB)));
    const diamond = sub(1, smoothstep(lineWidth.mul(0.8), lineWidth.mul(2.8), abs(abs(uv.x).add(abs(uv.y)).sub(0.42))));
    const reveal = smoothstep(sub(1, revealSharpness), 1, add(0.5, mul(0.5, sin(phase.add(hash21(cell).mul(6.28318530718))))));
    return clamp(max(tileLine, diamond.mul(0.72)).mul(reveal).add(mul(0.16, sin(p.y.mul(density).add(phase)))), 0, 1);
  });

// float morphLabDomainWarpField(vec3 p, float phase, float frequency)
const domainWarpField = shaderFn("mlDomainWarpField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = p.mul(frequency).toVar();
    Loop({ start: 0, end: 3, name: "index" }, ({ index }: Record<string, N>) => {
      q.addAssign(mul(0.45, sin(q.yzx.mul(1.7).add(phase).add(float(index)))));
    });
    return add(0.5, mul(0.5, sin(q.x.add(sin(q.y)).add(cos(q.z)).add(phase))));
  });

// float morphLabTunnelField(vec3 p, float phase, float frequency)
const tunnelField = shaderFn("mlTunnelField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const radius = max(length(p.xz), 0.0001);
    const angle = atan(p.z, p.x);
    const tunnel = vec2(log(radius).mul(frequency).sub(phase.mul(0.22)), angle.mul(3).add(p.y.mul(0.35)));
    const cell = abs(fract(tunnel).sub(0.5));
    const rings = sub(1, smoothstep(0.08, 0.24, min(cell.x, cell.y)));
    return clamp(rings, 0, 1);
  });

// float morphLabCircleStroke(vec2 p, vec2 center, float radius, float width)
const circleStroke = shaderFn("mlCircleStroke", "float", { p: "vec2", center: "vec2", radius: "float", width: "float" },
  ([p, center, radius, width]) => {
    return sub(1, smoothstep(width, width.mul(2.2), abs(length(p.sub(center)).sub(radius))));
  });

// float morphLabBoxStroke(vec2 p, vec2 halfSize, float width)
const boxStroke = shaderFn("mlBoxStroke", "float", { p: "vec2", halfSize: "vec2", width: "float" },
  ([p, halfSize, width]) => {
    const d = abs(p).sub(halfSize);
    const outsideDistance = length(max(d, 0));
    const insideDistance = min(max(d.x, d.y), 0);
    return sub(1, smoothstep(width, width.mul(2.2), abs(outsideDistance.add(insideDistance))));
  });

// float morphLabFlowerOfLifeField(vec3 p, float phase, float frequency)
const flowerOfLifeField = shaderFn("mlFlowerOfLifeField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
    const field = circleStroke(q, vec2(0), 0.31, 0.025).toVar();
    Loop({ start: 0, end: 6, name: "index" }, ({ index }: Record<string, N>) => {
      const angle = mul(6.28318530718, float(index)).div(6).add(phase.mul(0.04));
      const center = vec2(cos(angle), sin(angle)).mul(0.31);
      field.assign(max(field, circleStroke(q, center, 0.31, 0.02)));
      field.assign(max(field, mul(0.62, circleStroke(q, center.mul(0.5), 0.155, 0.016))));
    });
    return clamp(field.add(mul(0.18, sin(p.y.mul(frequency).mul(1.7).add(phase)))), 0, 1);
  });

// float morphLabSierpinskiField(vec3 p, float phase, float frequency)
const sierpinskiField = shaderFn("mlSierpinskiField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = p.xz.mul(frequency).toVar();
    q.x.addAssign(mul(0.35, p.y));
    Loop({ start: 0, end: 5, name: "index" }, () => {
      q.assign(abs(fract(q).sub(0.5)).mul(2));
      If(q.x.add(q.y).greaterThan(1), () => {
        q.assign(sub(1, q.yx));
      });
      q.mulAssign(1.55);
    });
    const mirror = abs(sin(atan(p.z, p.x).mul(6).add(phase.mul(0.35))));
    return clamp(sub(1, length(q.sub(0.5)).mul(1.7)).mul(mirror), 0, 1);
  });

// float morphLabApollonianField(vec3 p, float phase, float frequency)
const apollonianField = shaderFn("mlApollonianField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
    const field = circleStroke(q, vec2(0), 0.38, 0.018).toVar();
    const scale = float(0.5).toVar();
    Loop({ start: 0, end: 4, name: "index" }, ({ index }: Record<string, N>) => {
      const offset = vec2(cos(float(index).mul(1.57079632679)), sin(float(index).mul(1.57079632679))).mul(0.19);
      field.assign(max(field, circleStroke(q, offset, mul(0.19, scale).add(0.06), 0.014)));
      scale.mulAssign(0.62);
    });
    field.assign(max(field, circleStroke(q, vec2(0), add(0.12, mul(0.02, sin(phase))), 0.012)));
    return clamp(field, 0, 1);
  });

// float morphLabKochHexField(vec3 p, float phase, float frequency)
const kochHexField = shaderFn("mlKochHexField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = foldHex(p.xz.mul(frequency).add(phase.mul(0.03)));
    const edgeA = abs(q.y.sub(0.29));
    const edgeB = abs(q.x.mul(0.8660254).add(q.y.mul(0.5)).sub(0.29));
    const edgeC = abs(q.x.mul(0.8660254).sub(q.y.mul(0.5)).sub(0.12));
    const snow = sub(1, smoothstep(0.015, 0.07, min(edgeA, min(edgeB, edgeC))));
    return clamp(snow.add(mul(0.35, fractalBreathField(vec3(q, p.y.mul(0.1)), phase, 2))), 0, 1);
  });

// float morphLabSquareTempleField(vec3 p, float phase, float frequency)
const squareTempleField = shaderFn("mlSquareTempleField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5).toVar();
    const field = float(0).toVar();
    const scale = float(0.42).toVar();
    Loop({ start: 0, end: 5, name: "index" }, ({ index }: Record<string, N>) => {
      const rotated = vec2(q.x.add(q.y), q.x.sub(q.y)).mul(0.70710678);
      field.assign(max(field, boxStroke(mix(q, rotated, mod(float(index), 2)), vec2(scale), 0.012)));
      q.assign(abs(q).mul(1.45).sub(0.23));
      scale.mulAssign(0.68);
    });
    return clamp(field.add(mul(0.18, sin(p.x.add(p.y).add(p.z).mul(frequency).add(phase)))), 0, 1);
  });

// float morphLabApollonianFlowerField(vec3 p, float phase, float frequency)
const apollonianFlowerField = shaderFn("mlApollonianFlowerField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const flower = flowerOfLifeField(p, phase, frequency);
    const apollonian = apollonianField(p.mul(1.18), phase, frequency.mul(1.35));
    return clamp(max(flower, apollonian.mul(0.9)), 0, 1);
  });

// float morphLabOvalNetField(vec3 p, float phase, float frequency)
const ovalNetField = shaderFn("mlOvalNetField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
    const breath = mul(0.08, sin(phase.add(length(p).mul(3))));
    const eye = sub(1, smoothstep(0.035, 0.09, abs(length(q.div(vec2(1, add(0.48, breath)))).sub(0.28))));
    const pupil = sub(1, smoothstep(0.035, 0.1, length(q)));
    const veins = sub(1, smoothstep(0.015, 0.055, abs(sin(q.x.add(q.y).mul(28).add(phase)))));
    const nodes = sub(1, smoothstep(0.02, 0.075, length(abs(q).sub(vec2(0.28, 0.12)))));
    return clamp(max(max(eye, pupil.mul(0.8)), max(veins.mul(0.35), nodes)), 0, 1);
  });

// float morphLabRadialBloomField(vec3 p, float phase, float frequency)
const radialBloomField = shaderFn("mlRadialBloomField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const radius = max(length(p.xz), 0.0001);
    const angle = atan(p.z, p.x);
    const zoom = log(radius.add(0.02)).mul(frequency).sub(phase.mul(0.22));
    const petals = abs(sin(angle.mul(18).add(sin(zoom.mul(2))).add(phase)));
    const rings = abs(sin(zoom.mul(8).add(phase)));
    return clamp(pow(sub(1, petals.mul(rings)), 2.2), 0, 1);
  });

// float morphLabRibbonLatticeField(vec3 p, float phase, float density, float symmetry, float ribbonWidth, float foldStrength, float twist)
const ribbonLatticeField = shaderFn("mlRibbonLatticeField", "float", { p: "vec3", phase: "float", density: "float", symmetry: "float", ribbonWidth: "float", foldStrength: "float", twist: "float" },
  ([p, phase, density, symmetry, ribbonWidth, foldStrength, twist]) => {
    const warped = twist2(p.xz.mul(density).add(phase.mul(0.04)), twist, phase.mul(0.06));
    const q = kaleidoFold(warped, symmetry, foldStrength).toVar();
    q.assign(mix(q, foldHex(warped), clamp(foldStrength, 0, 1).mul(0.35)));
    const safeWidth = max(ribbonWidth, 0.001);
    const petal = abs(q.y.sub(mul(0.16, sin(q.x.mul(symmetry.mul(2.8)).add(phase)))));
    const diamond = abs(abs(q.x).add(abs(q.y)).sub(0.42));
    const ribbon = sub(1, smoothstep(safeWidth, safeWidth.mul(2.7), min(petal, diamond)));
    const scales = sub(1, smoothstep(safeWidth.mul(0.75), safeWidth.mul(2.2), abs(sin(q.x.add(q.y).mul(symmetry).mul(3.4).sub(phase)))));
    const vines = sub(1, smoothstep(safeWidth, safeWidth.mul(3.1), abs(q.x.add(mul(0.22, sin(q.y.mul(symmetry).mul(2).add(phase)))))));
    return clamp(max(ribbon, max(scales.mul(0.45), vines.mul(0.55))), 0, 1);
  });

// float morphLabPersianCarpetField(vec3 p, float phase, float frequency)
const persianCarpetField = shaderFn("mlPersianCarpetField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = p.xz.mul(frequency).toVar();
    q.addAssign(mul(0.16, sin(q.yx.mul(2.7).add(phase))));
    const tile = abs(fract(q.add(0.5)).sub(0.5));
    const border = sub(1, smoothstep(0.015, 0.075, min(tile.x, tile.y)));
    const medallion = circleStroke(tile, vec2(0.25), add(0.19, mul(0.03, sin(phase))), 0.018);
    const arabesque = sub(1, smoothstep(0.025, 0.08, abs(sin(tile.x.mul(tile.y).mul(95).add(phase)))));
    return clamp(max(border, max(medallion, arabesque.mul(0.55))), 0, 1);
  });

// float morphLabGeometricGlyphField(vec3 p, float phase, float frequency)
const geometricGlyphField = shaderFn("mlGeometricGlyphField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const q = abs(fract(p.xz.mul(frequency).add(0.5)).sub(0.5));
    const mask = boxStroke(q.sub(vec2(0.18, 0.05)), vec2(0.18, 0.28), 0.02);
    const eyes = circleStroke(q, vec2(0.16, 0.12), 0.07, 0.018);
    const halo = circleStroke(q, vec2(0, 0), 0.42, 0.018);
    const glyph = sub(1, smoothstep(0.02, 0.08, abs(q.x.sub(mul(0.28, sin(q.y.mul(9).add(phase)))))));
    return clamp(max(max(mask, eyes), max(halo.mul(0.7), glyph.mul(0.55))), 0, 1);
  });

// float morphLabRadialRibbonCarpetField(vec3 p, float phase, float frequency)
const radialRibbonCarpetField = shaderFn("mlRadialRibbonCarpetField", "float", { p: "vec3", phase: "float", frequency: "float" },
  ([p, phase, frequency]) => {
    const radialBloom = radialBloomField(p, phase, frequency);
    const ribbon = ribbonLatticeField(p.mul(1.18), phase, frequency.mul(1.15), 6, 0.08, 0.72, 0.42);
    const carpet = persianCarpetField(p.mul(0.9), phase, frequency.mul(0.85));
    return clamp(max(radialBloom.mul(0.85), max(ribbon.mul(0.75), carpet.mul(0.7))), 0, 1);
  });

// float morphLabRegularPolygonStroke(vec2 p, int sides, float radius, float width, float rotation)
const regularPolygonStroke = shaderFn("mlRegularPolygonStroke", "float", { p: "vec2", sides: "int", radius: "float", width: "float", rotation: "float" },
  ([p, sides, radius, width, rotation]) => {
    const angle = atan(p.y, p.x).add(rotation);
    const sector = div(6.28318530718, float(sides));
    const distanceToEdge = cos(floor(add(0.5, angle.div(sector))).mul(sector).sub(angle)).mul(length(p));
    return sub(1, smoothstep(width, width.mul(2.2), abs(distanceToEdge.sub(radius))));
  });

// float morphLabRhombusStroke(vec2 p, float width)
const rhombusStroke = shaderFn("mlRhombusStroke", "float", { p: "vec2", width: "float" },
  ([inputPoint, width]) => {
    const p = inputPoint.toVar();
    p.assign(abs(p));
    const edgeA = abs(p.x.mul(0.80901699).add(p.y.mul(0.58778525)).sub(0.34));
    const edgeB = abs(p.x.mul(0.80901699).sub(p.y.mul(0.58778525)).sub(0.1));
    return sub(1, smoothstep(width, width.mul(2.2), min(edgeA, edgeB)));
  });

// float morphLabBowTieStroke(vec2 p, float width)
const bowTieStroke = shaderFn("mlBowTieStroke", "float", { p: "vec2", width: "float" },
  ([p, width]) => {
    const q = abs(p);
    const crossingA = abs(q.y.sub(q.x.mul(0.72)));
    const crossingB = abs(q.y.add(q.x.mul(0.72)).sub(0.38));
    const waist = circleStroke(q, vec2(0), 0.14, width);
    return clamp(max(sub(1, smoothstep(width, width.mul(2.2), min(crossingA, crossingB))), waist), 0, 1);
  });

// float morphLabElongatedHexStroke(vec2 p, float width)
const elongatedHexStroke = shaderFn("mlElongatedHexStroke", "float", { p: "vec2", width: "float" },
  ([point, width]) => {
    const p = vec2(point).toVar();
    p.x.mulAssign(0.72);
    const hex = regularPolygonStroke(p, 6, 0.34, width, 0.52359878);
    const spine = sub(1, smoothstep(width, width.mul(2.2), abs(p.y)));
    return clamp(max(hex, spine.mul(0.42)), 0, 1);
  });

// float morphLabGirihField(int mode, vec3 p, float phase, float frequency)
function girihField(mode: number, p: N, phase: N, frequency: N) {
  const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5).toVar();
  q.addAssign(mul(0.08, sin(q.yx.mul(5).add(phase))));
  const line = float(0.018);
  if (mode === PATTERN_MODES.girihDecagon) return regularPolygonStroke(q, 10, 0.38, line, phase.mul(0.03));
  if (mode === PATTERN_MODES.girihPentagon) return regularPolygonStroke(q, 5, 0.34, line, phase.mul(0.05));
  if (mode === PATTERN_MODES.girihRhombus) return rhombusStroke(q, line);
  if (mode === PATTERN_MODES.girihBowTie) return bowTieStroke(q, line);
  if (mode === PATTERN_MODES.girihElongatedHexagon) return elongatedHexStroke(q, line);
  const selector = mod(floor(p.x.add(p.z).mul(frequency)), 5);
  const decagon = regularPolygonStroke(q, 10, 0.38, line, phase.mul(0.03));
  const pentagon = regularPolygonStroke(q, 5, 0.34, line, phase.mul(0.05));
  const rhombus = rhombusStroke(q, line);
  const bowTie = bowTieStroke(q, line);
  const elongatedHex = elongatedHexStroke(q, line);
  return select(selector.lessThan(1), decagon, select(selector.lessThan(2), pentagon, select(selector.lessThan(3), rhombus, select(selector.lessThan(4), bowTie, elongatedHex))));
}

// float morphLabWallpaperField(int mode, vec3 p, float phase, float frequency)
function wallpaperField(mode: number, p: N, phase: N, frequency: N) {
  const q = p.xz.mul(frequency);
  const cell = fract(q.add(0.5)).sub(0.5);
  const mirrorCell = abs(cell);
  const line = float(0.018);
  const p4m = max(boxStroke(mirrorCell, vec2(0.34), line), sub(1, smoothstep(line, line.mul(2.2), min(abs(mirrorCell.x.sub(mirrorCell.y)), abs(mirrorCell.x.add(mirrorCell.y).sub(0.5))))));
  const p6m = max(regularPolygonStroke(foldHex(q.mul(0.58).add(phase.mul(0.02))), 6, 0.32, line, 0.52359878), flowerOfLifeField(p.mul(0.78), phase, frequency));
  const pmm = max(sub(1, smoothstep(line, line.mul(2.2), min(abs(cell.x), abs(cell.y)))), boxStroke(cell, vec2(0.42, 0.24), line));
  const cmm = max(rhombusStroke(vec2(cell.x.add(cell.y), cell.x.sub(cell.y)).mul(0.70710678), line), circleStroke(mirrorCell, vec2(0.25), 0.18, line));
  const p4g = max(boxStroke(cell.add(mul(0.12, sin(cell.yx.mul(8).add(phase)))), vec2(0.36), line), sub(1, smoothstep(line, line.mul(2.2), abs(cell.x.add(cell.y).add(mul(0.22, sin(phase)))))));
  const p3m1 = max(sierpinskiField(p.mul(0.95), phase, frequency), regularPolygonStroke(foldHex(q.mul(0.5)), 3, 0.31, line, phase.mul(0.03)));
  if (mode === PATTERN_MODES.wallpaperP4m) return clamp(p4m, 0, 1);
  if (mode === PATTERN_MODES.wallpaperP6m) return clamp(p6m, 0, 1);
  if (mode === PATTERN_MODES.wallpaperPmm) return clamp(pmm, 0, 1);
  if (mode === PATTERN_MODES.wallpaperCmm) return clamp(cmm, 0, 1);
  if (mode === PATTERN_MODES.wallpaperP4g) return clamp(p4g, 0, 1);
  if (mode === PATTERN_MODES.wallpaperP3m1) return clamp(p3m1, 0, 1);
  return clamp(max(p6m.mul(0.85), max(p4m.mul(0.75), max(cmm.mul(0.65), p3m1.mul(0.55)))), 0, 1);
}

// float morphLabArabicStarField(int mode, vec3 p, float phase, float frequency)
function arabicStarField(mode: number, p: N, phase: N, frequency: N) {
  const q = fract(p.xz.mul(frequency).add(0.5)).sub(0.5);
  const radius = max(length(q), 0.0001);
  const angle = atan(q.y, q.x);
  const points = float(mode === PATTERN_MODES.arabicStarTen ? 10 : mode === PATTERN_MODES.arabicStarTwelve ? 12 :
    mode === PATTERN_MODES.arabicStarSixteen ? 16 : 8);
  const starRadius = add(0.27, mul(0.11, abs(cos(angle.mul(points).mul(0.5).add(phase.mul(0.06))))));
  const star = sub(1, smoothstep(0.018, 0.06, abs(radius.sub(starRadius))));
  const rosette = circleStroke(q, vec2(0), 0.36, 0.018);
  const spokes = sub(1, smoothstep(0.018, 0.07, abs(sin(angle.mul(points).add(phase.mul(0.08)))).mul(radius)));
  const polygon = regularPolygonStroke(q, int(points), 0.33, 0.016, phase.mul(0.02));
  const recursive = regularPolygonStroke(q.mul(1.75), int(points.mul(0.5)), 0.33, 0.014, phase.negate().mul(0.025));
  if (mode === PATTERN_MODES.arabicRosetteCeiling) {
    const qTwelve = fract(p.xz.mul(frequency).mul(0.92).add(0.5)).sub(0.5);
    const radiusTwelve = max(length(qTwelve), 0.0001);
    const angleTwelve = atan(qTwelve.y, qTwelve.x);
    const starTwelve = abs(cos(angleTwelve.mul(6).add(phase.mul(0.06)))).mul(0.11).add(0.27);
    const twelve = max(smoothstep(0.018, 0.06, abs(radiusTwelve.sub(starTwelve))).oneMinus(),
      regularPolygonStroke(qTwelve, 12, 0.33, 0.016, phase.mul(0.02)));
    const qSixteen = fract(p.xz.mul(frequency).mul(1.18).add(0.5)).sub(0.5);
    const radiusSixteen = max(length(qSixteen), 0.0001);
    const angleSixteen = atan(qSixteen.y, qSixteen.x);
    const starSixteen = abs(cos(angleSixteen.mul(8).add(phase.mul(0.06)))).mul(0.11).add(0.27);
    const sixteen = max(smoothstep(0.018, 0.06, abs(radiusSixteen.sub(starSixteen))).oneMinus(),
      regularPolygonStroke(qSixteen, 16, 0.33, 0.016, phase.mul(0.02)));
    const eight = max(max(star, rosette.mul(0.7)), max(spokes.mul(0.5), polygon));
    return clamp(max(eight.mul(0.72), max(twelve.mul(0.85), sixteen.mul(0.62))), 0, 1);
  }
  return clamp(max(max(star, rosette.mul(0.7)), max(spokes.mul(0.5), max(polygon, recursive.mul(0.5)))), 0, 1);
}

// float morphLabDeepFractalSplatField(int mode, vec3 p, float phase, float frequency)
function deepFractalSplatField(mode: number, p: N, phase: N, frequency: N) {
  const f = max(abs(frequency), 0.15);
  const q3 = p.mul(add(1.35, f.mul(0.18)));
  const q = q3.xz;
  const radius = max(length(q3), 0.0001);
  const planarRadius = max(length(q), 0.0001);
  const angle = atan(q.y, q.x);
  const field = float(0).toVar();
  if (mode === PATTERN_MODES.mandelbulbBloom) {
    const z = q3.toVar();
    const orbit = float(8).toVar();
    Loop({ start: 0, end: 4, name: "index" }, () => {
      orbit.assign(min(orbit, length(z)));
      z.assign(abs(z).div(max(dot(z, z), 0.08)).sub(vec3(0.6, 0.48, 0.72)));
    });
    field.assign(sub(1, smoothstep(0.1, 1.2, orbit)));
  } else if (mode === PATTERN_MODES.mengerTunnel) {
    const z = abs(fract(q3.mul(0.72).add(0.5)).sub(0.5)).toVar();
    Loop({ start: 0, end: 4, name: "index" }, () => {
      z.assign(abs(z).mul(2.35).sub(vec3(0.62)));
    });
    field.assign(sub(1, smoothstep(0.035, 0.38, min(min(abs(z.x), abs(z.y)), abs(z.z)))));
  } else if (mode === PATTERN_MODES.juliaOrbitWeb) {
    const z = q.mul(0.74).toVar();
    const trap = float(6).toVar();
    Loop({ start: 0, end: 6, name: "index" }, () => {
      z.assign(vec2(z.x.mul(z.x).sub(z.y.mul(z.y)), mul(2, z.x).mul(z.y)).add(vec2(float(-0.72).add(mul(0.1, sin(phase))), 0.29)));
      trap.assign(min(trap, abs(length(z).sub(0.74))));
    });
    field.assign(sub(1, smoothstep(0.01, 0.18, trap)));
  } else if (mode === PATTERN_MODES.kleinBottleFlow) {
    field.assign(add(0.5, mul(0.5, sin(q.x.div(planarRadius).add(q.y.div(abs(q3.y).add(0.35))).mul(8).add(phase).add(radius.mul(4))))));
  } else if (mode === PATTERN_MODES.hypercubeLattice) {
    const line = (angle: N) => smoothstep(0.08, 0.22, abs(sin(angle))).oneMinus();
    field.assign(max(max(line(q3.x.mul(5).add(phase)), line(q3.y.mul(5).sub(phase))), line(q3.z.mul(5).add(phase.mul(0.7)))));
  } else if (mode === PATTERN_MODES.strangeAttractorFog) {
    const z = vec2(0.1, 0).toVar();
    Loop({ start: 0, end: 5, name: "index" }, () => {
      z.assign(vec2(sin(z.y.mul(2.2).add(q.x)), cos(z.x.mul(1.9).sub(q.y))).add(q.mul(0.18)));
    });
    field.assign(add(0.5, mul(0.5, sin(length(z).mul(7).add(phase)))));
  } else if (mode === PATTERN_MODES.lyapunovGarden) {
    const a = add(3.72, sin(q.x.add(phase)).mul(0.3));
    const b = add(2.91, cos(q.y.sub(phase)).mul(0.4));
    const x = fract(sin(q.x.mul(a)).mul(437.3));
    field.assign(add(0.5, mul(0.5, sin(x.mul(b).add(q3.y).mul(12)))));
  } else if (mode === PATTERN_MODES.voronoiNebula) {
    const cell = floor(q.mul(3));
    const local = fract(q.mul(3)).sub(0.5);
    const nearest = float(8).toVar();
    Loop({ start: int(-1), end: 1, name: "x", condition: '<=' }, ({ x }: Record<string, N>) => {
      Loop({ start: int(-1), end: 1, name: "y", condition: '<=' }, ({ y }: Record<string, N>) => {
        const offset = vec2(float(x), float(y));
        const point = offset.add(vec2(hash21(cell.add(offset)), hash21(cell.add(offset).add(11.3)))).sub(local);
        nearest.assign(min(nearest, length(point)));
      });
    });
    field.assign(sub(1, smoothstep(0.08, 0.48, nearest)));
  } else if (mode === PATTERN_MODES.ridgedNoiseTemple) {
    const ridges = sub(1, abs(mul(2, fbm2(q.mul(1.8).add(phase.mul(0.08)))).sub(1)));
    field.assign(pow(ridges, 2.25));
  } else if (mode === PATTERN_MODES.curlStorm) {
    const warp = vec2(fbm2(q.add(phase.mul(0.15))), fbm2(q.yx.sub(phase.mul(0.12))));
    field.assign(add(0.5, mul(0.5, sin(q.x.add(warp.x.mul(2)).mul(5).add(q.y.add(warp.y.mul(2)).mul(4))))));
  } else if (mode === PATTERN_MODES.quaternionRose) {
    field.assign(add(0.5, mul(0.5, cos(radius.mul(8).add(sin(angle.mul(4).add(phase)).mul(3)).add(q3.y.mul(2))))));
  } else if (mode === PATTERN_MODES.recursiveTorusKnots) {
    const torus = abs(length(q).sub(add(0.55, mul(0.12, sin(q3.y.mul(3).add(phase))))));
    field.assign(sub(1, smoothstep(0.03, 0.18, abs(sin(torus.mul(24).add(angle.mul(5)))))));
  } else if (mode === PATTERN_MODES.perlinMarbleVeins) {
    field.assign(add(0.5, mul(0.5, sin(q.x.mul(7).add(fbm2(q.mul(2).add(phase.mul(0.1))).mul(5)).add(q3.y.mul(2))))));
  } else if (mode === PATTERN_MODES.cellularPulseField) {
    const c = abs(fract(q.mul(4).add(phase.mul(0.03))).sub(0.5));
    field.assign(sub(1, smoothstep(0.03, 0.25, max(c.x, c.y))));
  } else if (mode === PATTERN_MODES.interferenceMoire) {
    field.assign(add(0.5, mul(0.5, sin(q.x.mul(9).add(phase))).mul(cos(q.y.mul(11).sub(phase.mul(1.2))))));
  } else if (mode === PATTERN_MODES.phyllotaxisVortex) {
    const n = floor(planarRadius.mul(18).add(phase.mul(2)));
    const golden = n.mul(2.399963);
    field.assign(sub(1, smoothstep(0.015, 0.14, abs(sin(angle.sub(golden)).mul(planarRadius)))));
  } else if (mode === PATTERN_MODES.cantorDustVeil) {
    const c = fract(q.mul(3));
    field.assign(step(0.66, max(c.x, c.y)).mul(sub(1, smoothstep(0, 1.8, radius))));
  } else if (mode === PATTERN_MODES.dragonCurveLattice) {
    const z = q.mul(0.72).toVar();
    Loop({ start: 0, end: 5, name: "index" }, () => {
      z.assign(abs(z).div(max(dot(z, z), 0.36)).sub(vec2(0.58, 0.42)));
    });
    const curve = add(0.5, mul(0.5, sin(length(z).mul(3).add(phase.mul(0.7)))));
    const veil = smoothstep(0.18, 0.88, fbm2(q.mul(1.25).add(phase.mul(0.04))));
    field.assign(mix(curve, veil, 0.35));
  } else if (mode === PATTERN_MODES.lissajousKnotField) {
    field.assign(add(0.5, mul(0.5, sin(sin(q.x.mul(3).add(phase)).mul(5).add(cos(q.y.mul(4).sub(phase)).mul(4)).add(q3.y)))));
  } else if (mode === PATTERN_MODES.reactionDiffusionSkin) {
    const a = vec2(fbm2(q.add(phase.mul(0.07))), fbm2(q.yx.sub(phase.mul(0.09))));
    const b = vec2(fbm2(q.mul(1.7).sub(a)), fbm2(q.yx.mul(1.7).add(a)));
    field.assign(smoothstep(0.25, 0.85, length(a.sub(b))));
  } else if (mode === PATTERN_MODES.worleyCrackleShells) {
    const c = fract(q.mul(5)).sub(0.5);
    field.assign(sub(1, smoothstep(0.08, 0.18, abs(min(abs(c.x), abs(c.y)).sub(mul(0.12, fbm2(q.mul(2))))))));
  } else if (mode === PATTERN_MODES.simplexAurora) {
    field.assign(smoothstep(0.18, 0.95, fbm2(q.mul(2.5).add(vec2(phase.mul(0.08), phase.negate().mul(0.05))))));
  } else if (mode === PATTERN_MODES.logarithmicShellCascade) {
    field.assign(add(0.5, mul(0.5, sin(log(radius.add(0.04)).mul(11).add(angle.mul(9)).add(phase.mul(1.6))))));
  } else if (mode === PATTERN_MODES.kaleidoNoiseCathedral) {
    const folded = abs(fract(q.mul(2).add(0.5)).sub(0.5));
    field.assign(max(circleStroke(folded, vec2(0), 0.28, 0.035), add(0.5, mul(0.5, sin(fbm2(folded.mul(8)).mul(9).add(phase))))));
  } else if (mode === PATTERN_MODES.orbitTrapMandala) {
    const z = q.mul(0.6).toVar();
    const trap = float(7).toVar();
    Loop({ start: 0, end: 5, name: "index" }, () => {
      z.assign(abs(z).div(max(dot(z, z), 0.18)).sub(vec2(add(0.54, mul(0.1, sin(phase))), 0.48)));
      trap.assign(min(trap, abs(length(z).sub(0.42))));
    });
    field.assign(sub(1, smoothstep(0.02, 0.22, trap)));
  }
  return clamp(field, 0, 1);
}

// float morphLabTessellationField(int mode, vec3 p, float phase, float frequency)
function tessellationField(mode: number, p: N, phase: N, frequency: N) {
  if (mode === PATTERN_MODES.squareKaleidoscopicIfs) {
    const folded = foldSquare(p.xz.mul(frequency).add(phase.mul(0.08)));
    return clamp(sub(1, length(folded).mul(2.1)).add(mul(0.25, sin(p.y.mul(frequency).add(phase)))), 0, 1);
  }
  if (mode === PATTERN_MODES.hexKaleidoscopicIfs) {
    const folded = foldHex(p.xz.mul(frequency).add(phase.mul(0.07)));
    return clamp(sub(1, length(folded).mul(2.4)).add(mul(0.22, cos(p.y.mul(frequency).sub(phase)))), 0, 1);
  }
  if (mode === PATTERN_MODES.fractalTruchetMaze) return truchetField(p, phase, frequency);
  if (mode === PATTERN_MODES.periodicDomainWarpedTessellation) return domainWarpField(p, phase, frequency);
  if (mode === PATTERN_MODES.polarLogRadialTunnel) return tunnelField(p, phase, frequency);
  if (mode === PATTERN_MODES.flowerOfLifeLattice) return flowerOfLifeField(p, phase, frequency);
  if (mode === PATTERN_MODES.sierpinskiMirrorMandala) return sierpinskiField(p, phase, frequency);
  if (mode === PATTERN_MODES.apollonianCirclePackingTessellation) return apollonianField(p, phase, frequency);
  if (mode === PATTERN_MODES.kochSnowflakeHexTiling) return kochHexField(p, phase, frequency);
  if (mode === PATTERN_MODES.recursiveSquareTempleTessellation) return squareTempleField(p, phase, frequency);
  if (mode === PATTERN_MODES.apollonianFlowerOfLife) return apollonianFlowerField(p, phase, frequency);
  if (mode === PATTERN_MODES.breathingOvalNet) return ovalNetField(p, phase, frequency);
  if (mode === PATTERN_MODES.radialBloomTunnel) return radialBloomField(p, phase, frequency);
  if (mode === PATTERN_MODES.flowingRibbonLattice) return ribbonLatticeField(p, phase, frequency, 6, 0.08, 0.72, 0.42);
  if (mode === PATTERN_MODES.ornamentalCarpetWarp) return persianCarpetField(p, phase, frequency);
  if (mode === PATTERN_MODES.geometricGlyphCathedral) return geometricGlyphField(p, phase, frequency);
  if (mode === PATTERN_MODES.radialRibbonCarpetHybrid) return radialRibbonCarpetField(p, phase, frequency);
  if (mode >= 22 && mode <= 27) {
    return girihField(mode, p, phase, frequency);
  }
  if (mode >= 28 && mode <= 34) {
    return wallpaperField(mode, p, phase, frequency);
  }
  if (mode >= 35 && mode <= 39) {
    return arabicStarField(mode, p, phase, frequency);
  }
  if (mode >= 43 && mode <= 67) {
    return deepFractalSplatField(mode, p, phase, frequency);
  }
  return tunnelField(p, phase, frequency);
}

// vec3 morphLabTessellationOffset(vec3 p, float field, float phase, float displacement, float frequency)
const tessellationOffset = shaderFn("mlTessellationOffset", "vec3", { p: "vec3", field: "float", phase: "float", displacement: "float", frequency: "float" },
  ([p, field, phase, displacement, frequency]) => {
    const wave = vec3(sin(p.y.mul(frequency).add(phase)), cos(p.z.mul(frequency).mul(1.3).sub(phase)),
      sin(p.x.mul(frequency).mul(1.1).add(phase.mul(0.7))));
    const direction = normalize(wave.add(normalize(p.add(vec3(0.0001))).mul(0.7)));
    return direction.mul(displacement).mul(field);
  });

// Specialize the mode tests in the four field families on the CPU. The reveal can choose a
// different field from the live pattern; both call the same compiled field for a given ID.
const fieldPrograms = new Map<number, N>();
function fieldProgram(mode: number) {
  let fn = fieldPrograms.get(mode);
  if (!fn) {
    fn = shaderFn("mlField" + mode, "float", { p: "vec3", phase: "float", frequency: "float" },
      ([p, phase, frequency]) => tessellationField(mode, p, phase, frequency));
    fieldPrograms.set(mode, fn);
  }
  return fn;
}

function fieldAt(modes: number[], id: N, p: N, phase: N, frequency: N, settings?: PatternUniforms) {
  const field = float(0).toVar();
  for (const mode of modes) {
    const sample = () => {
      if (mode === PATTERN_MODES.fractalTruchetMaze && settings) return gearyTilesField(p, phase, settings.gearyTilesCellDensity,
        settings.lineWidth, settings.gearyTilesTwist, settings.revealSharpness);
      if (mode === PATTERN_MODES.flowingRibbonLattice && settings) return ribbonLatticeField(p, phase, settings.ribbonCellDensity,
        settings.symmetry, settings.ribbonWidth, settings.foldStrength, settings.ribbonTwist);
      return fieldProgram(mode)(p, phase, frequency);
    };
    if (modes.length === 1) field.assign(sample());
    else If(id.equal(mode), () => { field.assign(sample()); });
  }
  return field;
}

// From src/splatEffects/volumetricKaleidoscopeLayout.ts at bed7393. Both rotations use Euler order YXZ.
function sectorRotation(axis: N, angle: N) {
  const xyz = axis.equal(3);
  const half = angle.mul(0.5);
  const x = select(xyz, half.mul(0.5), select(axis.equal(0), half, 0));
  const y = select(xyz.or(axis.equal(1)), half, 0);
  const z = select(xyz, half.mul(0.75), select(axis.equal(2), half, 0));
  return fxQuatMul(fxQuatMul(vec4(0, sin(y), 0, cos(y)), vec4(sin(x), 0, 0, cos(x))), vec4(0, 0, sin(z), cos(z)));
}

function rotatePoint(q: N, p: N) {
  return p.add(TSL.cross(q.xyz, TSL.cross(q.xyz, p).add(q.w.mul(p))).mul(2));
}

function sectorTransforms(sector: N, u: PatternUniforms) {
  const mirror = u.mirrorAlternateInstances.and(mod(float(sector), 2).equal(1));
  const sign = select(mirror, select(u.axis.equal(0), vec3(1, -1, 1), vec3(-1, 1, 1)), vec3(1));
  const phase = u.phaseDegrees.mul(Math.PI / 180).mul(u.progress);
  const subject = sectorRotation(u.axis, select(mirror, phase, phase.negate()));
  const root = sectorRotation(u.axis, float(sector).mul(Math.PI * 2).div(u.instanceCount));
  return { root, subject, sign, mirror };
}

// Transform the subject about its origin, translate it by -center, then apply the instance root.
function applyVolumetricKaleidoscopeLayout(sector: N, u: PatternUniforms, f: FxFields) {
  const { root, subject, sign, mirror } = sectorTransforms(sector, u);
  const local = rotatePoint(subject, f.pos.mul(sign)).sub(u.center);
  f.pos.assign(rotatePoint(root, local).add(u.center));
  // Reflection on each side of the orientation preserves the covariance with positive principal scales.
  const reflected = vec4(f.quat.xyz.mul(select(mirror, sign.negate(), sign)), f.quat.w);
  f.quat.assign(fxQuatMul(root, fxQuatMul(subject, reflected)));
  If(int(sector).notEqual(0), () => { f.rgba.a.mulAssign(u.progress); });
}

// Stored spherical harmonics depend on the eye in the instance's original coordinate frame.
export function volumetricEye(eye: N, sector: N, u: PatternUniforms) {
  const { root, subject, sign } = sectorTransforms(sector, u);
  const undo = (q: N, p: N) => rotatePoint(vec4(q.xyz.negate(), q.w), p);
  return undo(subject, undo(root, eye.sub(u.center)).add(u.center)).mul(sign);
}

// The selector and the two centers in the original statements block use the cue's world frame.
// The caller supplies writable world-space fields in EFFECTS order.
export function patternSplat(modes: number[], u: PatternUniforms, fields: FxFields, sector: N = 0): FxFields {
  const { pos, rgba } = fields;
  if (modes.includes(0)) If(u.mode.equal(0).and(u.volumetric), () => { applyVolumetricKaleidoscopeLayout(sector, u, fields); });
  if (modes.includes(PATTERN_MODES.twist)) If(u.mode.equal(PATTERN_MODES.twist), () => {
    const pivot = nearestEmitterPivot(pos, u.center, u.axis, u.emitterCount, u.emitterRadius);
    const strength = mix(u.strengthStart, u.strengthEnd, u.progress).mul(u.effectScale);
    pos.assign(applyAxisTwist(pos, pivot, u.axis, strength, u.influenceRadius, u.falloff));
  });
  const fieldModes = [...new Set(modes.filter(id => id >= 5 && id <= 67))];
  if (modes.includes(PATTERN_MODES.displacementReveal)) If(u.mode.equal(PATTERN_MODES.displacementReveal), () => {
    const p = pos.sub(u.center).toVar();
    const revealP = p.div(max(u.radiusMeters, 0.0001));
    const revealModes = [...new Set([...fieldModes, u.pattern.value as number])];
    const field = fieldAt(revealModes, u.pattern, revealP, float(0.35), u.fieldScale);
    const spatialOrder = sin(revealP.y.mul(4.1).add(revealP.x.mul(2.3)).sub(revealP.z.mul(3.2))).mul(0.5).add(0.5);
    const threshold = clamp(mix(field, spatialOrder, 0.28).mul(0.84).add(0.08), 0.04, 0.96);
    const width = max(u.frontWidth, 0.001);
    const coverage = smoothstep(threshold.sub(width), threshold.add(width), u.progress).mul(smoothstep(0, 0.02, u.progress));
    const front = smoothstep(width, width.mul(2), abs(u.progress.sub(threshold))).oneMinus();
    const settle = smoothstep(0.78, 1, u.progress).oneMinus();
    pos.addAssign(tessellationOffset(p, front, u.progress.mul(4.5), u.displacementRevealAmount.mul(settle), u.fieldScale));
    rgba.a.mulAssign(select(u.progress.greaterThanEqual(0.999), 1, coverage));
  });
  if (modes.includes(PATTERN_MODES.fractalBreathing)) If(u.mode.equal(PATTERN_MODES.fractalBreathing), () => {
    const p = pos.sub(u.center).toVar();
    const r = max(u.radiusMeters, 0.0001);
    const falloff = smoothstep(r.mul(0.35), r, length(p)).oneMinus();
    const phase = u.progress.mul(6.28318530718).add(u.time.mul(0.45));
    const field = fractalBreathField(p.div(r), phase, u.frequency);
    const weight = field.mul(falloff);
    pos.addAssign(fractalBreathOffset(p, weight, phase, u.displacementMeters.mul(u.progress), u.frequency));
    rgba.rgb.assign(mix(rgba.rgb, palette(field.add(length(p).mul(0.13)).add(u.progress.mul(0.75))), u.colorIntensity.mul(weight)));
  });
  if (!fieldModes.length) return fields;
  const active = fieldModes.length === 1 ? u.mode.equal(fieldModes[0]) : u.mode.greaterThanEqual(5).and(u.mode.lessThanEqual(67));
  If(active, () => {
    const p = pos.sub(u.center).toVar();
    const r = max(u.radiusMeters, 0.0001);
    const falloff = smoothstep(r.mul(0.45), r, length(p)).oneMinus();
    const phase = u.progress.mul(6.28318530718).add(u.time.mul(0.35));
    const field = fieldAt(fieldModes, u.mode, p.div(r), phase, u.frequency, u);
    const weight = field.mul(falloff);
    pos.addAssign(tessellationOffset(p, weight, phase, u.displacementMeters.mul(u.progress), u.frequency));
    let hue = field.add(u.progress).add(float(u.mode).mul(0.11));
    if (fieldModes.includes(7)) hue = hue.add(select(u.mode.equal(7), u.gearyTilesColorPhase, 0));
    if (fieldModes.includes(18)) hue = hue.add(select(u.mode.equal(18), u.ribbonColorPhase, 0));
    rgba.rgb.assign(mix(rgba.rgb, palette(hue), u.colorIntensity.mul(weight)));
  });
  return fields;
}

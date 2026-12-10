// From Morph Lab by VibrantNebula (MIT), src/splatEffects/twistSplatModifier.ts and src/morphEffects/morphMaskModifier.ts at bed7393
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

import { createRenderer, TSL } from "@sparkjsdev/radix";
import { FloatType, NearestFilter, NodeMaterial, NoBlending, NoColorSpace, Object3D, QuadMesh, RenderTarget } from "three/webgpu";
import { screenCoordinate } from "three/tsl";
import { gpuInfo, webGlRendererInfo } from "../../src/track.ts";
import { MASK_MODES, PATTERN_MODES, REVEAL_FIELDS } from "../../src/morphlab/modes.ts";
import { PATTERN_DEFAULTS } from "../../src/morphlab/defaults.ts";
import { createPatternUniforms, setPatternUniforms } from "../../src/morphlab/uniforms.ts";
import { patternSplat } from "../../src/morphlab/patterns.tsl.ts";
import { createMorphUniforms, morphMask, morphStyleColor } from "../../src/morphlab/masks.tsl.ts";

type Kind = "pattern" | "mask";
type Backend = "webgpu" | "webgl2";
type Reference = { globals: string; statements: string; uniforms: Record<string, string> };
type Inputs = { requested: Backend; selfTest: boolean; pattern: Reference; mask: Reference };
const width = 128, height = 512, points = width * height / 2;
const center = [0.375, -0.25, 0.625];
const settings = { ...PATTERN_DEFAULTS, axis: "xyz" as const, emitterCount: 3, emitterRadius: 1.5,
  colorIntensity: 0.8, radiusMeters: 3, phaseDegrees: 47 };
const softness = 0.35;
const times = [0.125, 2.375], progresses = [0.25, 0.5, 0.75];
const channels = { pattern: ["x", "y", "z", "r", "g", "b", "opacity"], mask: ["visible", "edge"] };

function referencePass(gl: WebGL2RenderingContext, kind: Kind, ref: Reference, fixedMode?: number) {
  const program = gl.createProgram()!;
  const attach = (stage: number, source: string) => {
    const s = gl.createShader(stage)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      gl.deleteProgram(program);
      throw Error(String(log));
    }
    gl.attachShader(program, s);
    gl.deleteShader(s); // released when its program is deleted
  };
  attach(gl.VERTEX_SHADER, `#version 300 es
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
    }`);
  const selector = kind === "pattern" ? "mode" : "maskMode";
  const uniforms = Object.entries(ref.uniforms).map(([name, type]) =>
    name === selector && fixedMode !== undefined ? `const ${type} u_${name} = ${type}(${fixedMode});` :
      `uniform ${type} u_${name};`).join("\n");
  attach(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    precision highp int;
    ${uniforms}
    uniform mat4 layoutMatrix[3];
    struct Gsplat { vec3 center; vec4 rgba; };
    out vec4 value;
    ${ref.globals}
    void main() {
      ivec2 xy = ivec2(gl_FragCoord.xy);
      int id = xy.x / 2 + 64 * xy.y;
      vec3 p = vec3(id % 64, (id / 64) % 64, id / 4096) * vec3(0.125, 0.125, 1.0) - vec3(3.9375, 3.9375, 3.5);
      Gsplat src = Gsplat(p, vec4(0.2, 0.45, 0.7, 0.85)), dst;
      ${ref.statements}
      ${kind === "pattern" ? "value = xy.x % 2 == 0 ? vec4((layoutMatrix[id % 3] * vec4(dst.center, 1)).xyz, float(id+1)) : dst.rgba;" :
        "value = vec4(visibility, edgeBand, 0, float(id+1));"}
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw Error(String(log));
  }
  const loc = (name: string) => gl.getUniformLocation(program, "u_" + name);
  const matrices = gl.getUniformLocation(program, "layoutMatrix[0]");
  // Disabled debug, webcam, audio, inversion and experimental displacement inputs retain GL's zero defaults.
  function draw(mode: number, progress: number, time: number, roots: Object3D[]) {
    gl.useProgram(program);
    if (kind === "pattern") {
      gl.uniform1i(loc("mode"), mode);
      gl.uniform1i(loc("twistAxis"), 3);
      gl.uniform1i(loc("displacementRevealFieldMode"), REVEAL_FIELDS[settings.pattern]);
      gl.uniform3fv(loc("twistCenter"), center);
      gl.uniform3fv(loc("fractalCenter"), center);
      gl.uniformMatrix4fv(matrices, false, roots.flatMap(r => Array.from(r.children[0].matrixWorld.elements)));
      const values = { twistEmitterCount: settings.emitterCount, twistEmitterRadius: settings.emitterRadius,
        twistFalloff: settings.falloff, twistInfluenceRadius: settings.influenceRadius,
        twistStrength: (settings.strengthStart + (settings.strengthEnd - settings.strengthStart) * progress) * settings.effectScale,
        displacementRevealAmount: settings.displacementRevealAmount, displacementRevealFieldScale: settings.fieldScale,
        displacementRevealFrontWidth: settings.frontWidth, fractalColorIntensity: settings.colorIntensity,
        fractalDisplacement: settings.displacementMeters * progress, fractalFrequency: settings.frequency,
        fractalProgress: progress, fractalRadius: settings.radiusMeters, fractalTime: time,
        gearyTilesCellDensity: settings.gearyTilesCellDensity, gearyTilesColorPhase: settings.gearyTilesColorPhase,
        gearyTilesLineWidth: settings.lineWidth, gearyTilesRevealSharpness: settings.revealSharpness,
        gearyTilesTwist: settings.gearyTilesTwist, ribbonCellDensity: settings.ribbonCellDensity,
        ribbonColorPhase: settings.ribbonColorPhase, ribbonFoldStrength: settings.foldStrength,
        ribbonSymmetry: settings.symmetry, ribbonTwist: settings.ribbonTwist, ribbonWidth: settings.ribbonWidth };
      for (const [key, v] of Object.entries(values)) gl.uniform1f(loc(key), v);
    } else {
      gl.uniform3fv(loc("center"), center);
      for (const [key, v] of Object.entries({ maskMode: mode, role: 1, progress, time, radius: settings.radiusMeters, softness })) {
        gl.uniform1f(loc(key), v);
      }
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const pixels = new Float32Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw Error("WebGL2 reference readback error " + error);
    return pixels;
  }
  return { draw, dispose: () => gl.deleteProgram(program) };
}

function referenceContext() {
  const gl = document.createElement("canvas").getContext("webgl2", { antialias: false })!;
  if (!gl?.getExtension("EXT_color_buffer_float")) throw Error("reference requires WebGL2 EXT_color_buffer_float");
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("incomplete RGBA32F framebuffer");
  gl.viewport(0, 0, width, height);
  gl.disable(gl.DITHER);
  return gl;
}

// Each even pixel carries its sample ID + 1. Validate every ID to detect failed draws,
// align bottom-up and top-down readbacks, and keep the adjacent RGBA sample paired with its position.
function unpack(pixels: Float32Array, kind: Kind) {
  const n = channels[kind].length;
  const values = new Float32Array(points * n);
  const seen = new Uint8Array(points);
  for (let i = 0; i < pixels.length; i += 8) {
    const id = pixels[i + 3] - 1;
    if (!Number.isInteger(id) || id < 0 || id >= points || seen[id]) throw Error("invalid float readback ID " + id);
    seen[id] = 1;
    values.set(pixels.subarray(i, i + (kind === "pattern" ? 3 : 2)), id * n);
    if (kind === "pattern") values.set(pixels.subarray(i + 4, i + 8), id * n + 3);
  }
  if (seen.includes(0)) throw Error("incomplete float readback");
  return values;
}

function parityPass(patterns: number[], masks: number[], u: ReturnType<typeof createPatternUniforms>,
  m: ReturnType<typeof createMorphUniforms>, family: ReturnType<typeof TSL.uniform>) {
  const { Fn, If, vec3, vec4, int, float, select } = TSL;
  const material = new NodeMaterial();
  material.toneMapped = material.depthTest = material.depthWrite = false;
  material.blending = NoBlending;
  material.fragmentNode = Fn(() => {
    const x = int(screenCoordinate.x), row = int(screenCoordinate.y);
    const id = x.div(2).add(row.mul(64)).toVar();
    const p = vec3(float(id.mod(64)), float(id.div(64).mod(64)), float(id.div(4096)))
      .mul(vec3(0.125, 0.125, 1)).sub(vec3(3.9375, 3.9375, 3.5)).toVar();
    const value = vec4(0).toVar();
    const pattern = () => {
      const f = patternSplat(patterns, u, { pos: vec3(p).toVar(), scl: vec3(1).toVar(),
        quat: vec4(0, 0, 0, 1).toVar(), rgba: vec4(0.2, 0.45, 0.7, 0.85).toVar() }, id.mod(3));
      value.assign(select(x.mod(2).equal(0), vec4(f.pos, float(id.add(1))), f.rgba));
    };
    const mask = () => {
      const { visible, edge } = morphMask(masks, m, p);
      // In the combined build exercise the phone's style code in the unused third channel.
      const style = patterns.length ? morphStyleColor(m, vec3(0.2, 0.45, 0.7), p, edge).r : 0;
      value.assign(vec4(visible, edge, style, float(id.add(1))));
    };
    if (patterns.length && masks.length) If(family.equal(0), pattern).Else(mask);
    else if (patterns.length) pattern();
    else mask();
    return value;
  })();
  return new QuadMesh(material) as QuadMesh & { material: NodeMaterial };
}

export function allModesPass(u = createPatternUniforms(), m = createMorphUniforms(), family = TSL.uniform(0, "int")) {
  return parityPass(Object.values(PATTERN_MODES), Object.values(MASK_MODES), u, m, family);
}

export async function run(input: Inputs) {
  const renderer = await createRenderer({ backend: input.requested === "webgl2" ? "webgpu-gl" : "webgpu",
    directCanvas: true, antialias: false });
  const gpu = gpuInfo(renderer);
  if (gpu.backend !== input.requested || gpu.software) throw Error("expected hardware " + input.requested + ", got " + JSON.stringify(gpu));
  const gl = input.selfTest ? null : referenceContext();
  const referenceGpu = gl && webGlRendererInfo(gl);
  if (referenceGpu?.software) throw Error("reference uses " + referenceGpu.renderer);
  const layoutUrl = "/layout.ts";
  const layout = input.selfTest ? null : (await import(layoutUrl)).applyVolumetricKaleidoscopeLayout;
  const roots = Array.from({ length: settings.instanceCount }, () => new Object3D().add(new Object3D()));
  const target = new RenderTarget(width, height, { type: FloatType, colorSpace: NoColorSpace, depthBuffer: false,
    minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false });
  renderer.setRenderTarget(target);
  const u = createPatternUniforms(), m = createMorphUniforms();
  const family = TSL.uniform(0, "int");
  async function draw(quad: QuadMesh) {
    quad.render(renderer);
    const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
    if (!(data instanceof Float32Array)) throw Error("expected an RGBA32F readback");
    return data;
  }
  const report = { gpu, referenceGpu, grid: [64, 64, 8], times, progresses, tolerance: input.selfTest ? 0 : 1e-3,
    passed: true, allModesBuild: false, buildError: "", referenceBuildErrors: {} as Partial<Record<Kind, string>>,
    modes: { pattern: {}, mask: {} } as Record<Kind, Record<string, unknown>> };
  try {
    const all = allModesPass(u, m, family);
    try {
      for (const kind of ["pattern", "mask"] as const) {
        family.value = kind === "pattern" ? 0 : 1;
        unpack(await draw(all), kind);
      }
      report.allModesBuild = true;
    } catch (e) { report.buildError = String(e); report.passed = false; }
    finally { all.material.dispose(); }

    for (const kind of ["pattern", "mask"] as const) {
      const modes = kind === "mask" ? MASK_MODES : PATTERN_MODES;
      let shared: ReturnType<typeof referencePass> | undefined;
      if (gl) {
        try { shared = referencePass(gl, kind, input[kind]); }
        catch (e) { report.referenceBuildErrors[kind] = String(e); }
      }
      for (const [name, mode] of Object.entries(modes)) {
        if (input.selfTest && (kind !== "pattern" || name !== "twist")) continue;
        const single = () => parityPass(kind === "pattern" ? [mode] : [], kind === "mask" ? [mode] : [], u, m, family);
        const test = single(), twin = input.selfTest ? single() : null;
        let reference = shared;
        try {
          // Drivers with a smaller instruction budget can fold a constant selector in the original GLSL.
          if (!reference && gl) reference = referencePass(gl, kind, input[kind], mode);
          const stats = channels[kind].map(() => ({ max: 0, mean: 0 }));
          for (const time of times) for (const progress of progresses) {
            const volume = name === "volumetricKaleidoscope";
            setPatternUniforms(u, { kind: "pattern", place: 0, t0: 0, ramp: time / progress,
              tBack: 1e9, center, mode, settings, ...(volume ? { layout: "volumetricKaleidoscope" } as const : {}) }, time);
            m.center.value.fromArray(center);
            m.radius.value = settings.radiusMeters;
            m.softness.value = softness;
            m.mode.value = mode;
            m.time.value = time;
            m.progress.value = progress;
            if (volume) {
              layout(roots, { ...settings, phaseDegrees: settings.phaseDegrees * progress, centerX: center[0], centerY: center[1], centerZ: center[2] });
              for (const root of roots) root.updateMatrixWorld(true);
            }
            const expected = unpack(twin ? await draw(twin) : reference!.draw(mode, progress, time, roots), kind);
            if (volume && !twin) {
              // Film ramps fade extra sectors. Upstream rotates them at their original opacity.
              const stride = channels.pattern.length, alpha = channels.pattern.indexOf("opacity");
              for (let id = 0; id < points; id++) {
                if (id % 3 !== 0) expected[id * stride + alpha] *= progress;
              }
            }
            const actual = unpack(await draw(test), kind);
            for (let i = 0; i < actual.length; i++) {
              const d = Math.abs(actual[i] - expected[i]);
              if (!Number.isFinite(d)) throw Error("non-finite sample at " + i + ", time " + time + ", progress " + progress);
              const s = stats[i % stats.length];
              s.max = Math.max(s.max, d);
              s.mean += d;
            }
          }
          for (const s of stats) s.mean /= times.length * progresses.length * points;
          report.modes[kind][name] = Object.fromEntries(channels[kind].map((ch, i) => [ch, stats[i]]));
          if (stats.some(s => s.max > report.tolerance)) report.passed = false;
        } catch (e) { report.modes[kind][name] = { error: String(e) }; report.passed = false; }
        finally {
          if (reference !== shared) reference?.dispose();
          test.material.dispose();
          twin?.material.dispose();
          // Reset the reference matrices for the next pattern after the instanced layout.
          for (const root of roots) root.children[0].matrixWorld.identity();
        }
      }
      shared?.dispose();
    }
    return report;
  } finally { target.dispose(); await renderer.dispose(); }
}

// From Morph Lab by VibrantNebula (MIT), src/fractal/effectRegistry.ts at bed7393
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

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import type { GpuArrays, TslNode } from "@sparkjsdev/radix";
import type { PlaceObject } from "../src/phone.ts";
import { MASK_FAMILY, MASK_LABEL, MASK_MODES, PATTERN_FAMILY, PATTERN_LABEL, PATTERN_MODES } from "../src/morphlab/modes.ts";
import { PATTERN_DEFAULTS, PATTERN_SHOWCASE } from "../src/morphlab/defaults.ts";
import type { FxCue } from "../src/room.ts";
import { FX_NEVER, fxWindow, PHONE, type FrameInputs } from "../src/track.ts";
import { parseSettings, previewItem, selectStill, stillJobs, stillPlace } from "../tools/morphlab-stills/session.ts";

const timeout = { timeout: 10_000 };
const room = { scale: 1, rot: [0, 0, 0], floor: 0, room: { C: [2, 3], A: [1, 0], N: [0, 1] } };
const scene = { ...room, places: [{ ...room, file: "target.ply" }, { ...room, file: "third.ply" }],
  portals: [{ from: 0, to: 1, radius: 2, center: 1, entry: { at: [0, 0], face: [1, 0] }, exit: { at: [0, 0], see: [1, 0] } }] };
const fixture = new URL("../../review/test/fixtures/radix-room/src/", import.meta.url);
const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) return next(name, { ...context, parentURL: review });
  if (name === "./scene.json") return { url: "data:application/json," + encodeURIComponent(JSON.stringify(scene)), shortCircuit: true };
  if (name === "../package.json") return { url: "data:application/json," + encodeURIComponent(JSON.stringify({ name: "morphlab-test" })), shortCircuit: true };
  if (name.startsWith("./generated/")) return next(new URL(name, fixture).href, context);
  return next(name, context);
} });
const blocking = await import("../src/blocking.ts");
blocking.EFFECTS.push({ kind: "morph", mask: "radial", place: 0, to: 1, via: 0, at: 2, dur: 4, from: [0, 0, 0] });
const { resolve } = await import("../src/fxState.ts");
const { FILM, filmStateAt, UNKEYED } = await import("../src/portalState.ts");
const { bodyPlaceAt } = await import("../src/motion.ts");
const { TSL, GpuSplats, ArrayData, Splats, SplatCollection, SplatGenerator } = await import("@sparkjsdev/radix");
const THREE = await import("three/webgpu");
const { shaderBuilder } = await import("./shaderBuilder.mts");
const { createFx, createWorldModifier } = await import("../src/fxlib.ts");
const { createPatternUniforms, setPatternUniforms, setMorphUniforms } = await import("../src/morphlab/uniforms.ts");
const { createMorphUniforms } = await import("../src/morphlab/masks.tsl.ts");
const { patternSplat } = await import("../src/morphlab/patterns.tsl.ts");
hook.deregister();

const pattern = { kind: "pattern", mode: "girihDecagon", at: 2, from: [4, 5, 6] } as const satisfies FxCue;
const morph = { kind: "morph", mask: "girihTiles", at: 2, from: [4, 5, 6], to: 1, via: 0, dur: 4 } as const satisfies FxCue;

test("morph seeks before, into and past the transition and back across its end", timeout, () => {
  assert.equal(FILM!.portals[0].morphOnly, true);
  assert.deepEqual(UNKEYED, []);
  for (const [t, place, effect] of [[1, 0, undefined], [2, 0, 0], [5, 0, 0], [6, 1, undefined], [7, 1, undefined], [1, 0, undefined]] as const) {
    const state = filmStateAt(t);
    assert.deepEqual([state.place, state.morph, state.radius], [place, effect, 0]);
    assert.equal(bodyPlaceAt(t), place);
  }
});

test("morph uniforms use the once curve and elapsed film time on an isolated frame or a seek", timeout, () => {
  const item = resolve({ ...morph, style: "plasma" }, 0);
  if (item.kind !== "morph") assert.fail();
  const u = createMorphUniforms();
  for (const [t, progress] of [[3, 0.15625], [7, 1], [1, 0], [5, 0.84375], [3, 0.15625]]) {
    setMorphUniforms(u, item, t);
    assert.deepEqual([u.progress.value, u.time.value, u.mode.value, u.style.value], [progress, t - 2, item.mask, 2]);
    assert.deepEqual(u.center.value.toArray(), item.center);
  }
});

test("pattern uniforms follow film seconds through ramps, holds and backwards seeks", timeout, () => {
  const it = resolve({ ...pattern, at: 2, back: 8, ramp: 2 }, 0);
  if (it.kind !== "pattern") assert.fail();
  const u = createPatternUniforms();
  for (const key of Object.keys(PATTERN_DEFAULTS)) assert.ok(Object.hasOwn(u, key), key);
  for (const [t, p] of [[1.99, 0], [3, 0.5], [5, 1], [9, 0.5], [10, 0], [2, 0], [5, 1]]) {
    setPatternUniforms(u, it, t);
    assert.equal(u.progress.value, p);
    assert.equal(u.time.value, t - it.t0);
    assert.deepEqual(u.center.value.toArray(), it.center);
  }
  const frequency = u.frequency;
  it.settings.frequency = 3.5;
  setPatternUniforms(u, it, 5);
  assert.equal(u.frequency, frequency);
  assert.equal(frequency.value, 3.5);
});

test("two active twists read the preceding world position in EFFECTS order", timeout, () => {
  const input = [2, 2, 2];
  const settings = { influenceRadius: Math.hypot(...input), strengthEnd: 0.0625, effectScale: 4 };
  const first = resolve({ ...pattern, mode: "twist", from: [-2, -3, 0], settings: { ...settings, axis: "x" } }, 0);
  const second = resolve({ ...pattern, mode: "twist", from: [-2, -3, 0], settings: { ...settings, axis: "y" } }, 1);
  if (first.kind !== "pattern" || second.kind !== "pattern") assert.fail();
  const items = [first, second];
  const names = ["firstAxis", "secondAxis"];
  const uniforms = items.map((it, k) => {
    const u = createPatternUniforms();
    setPatternUniforms(u, it, 6);
    u.axis.setName(names[k]);
    return u;
  });
  const compile = shaderBuilder("GLSL");
  const { Fn, float, vec3, vec4, uint, uniform } = TSL;
  // A single emitter at the origin gives half strength at this radius. Each axis makes a quarter turn.
  function twist(p: number[], k: number) {
    const [a, b] = k === 0 ? [1, 2] : [0, 2];
    const u = uniforms[k];
    const strength = (u.strengthStart.value + (u.strengthEnd.value - u.strengthStart.value) * u.progress.value) * u.effectScale.value;
    const angle = Math.atan2(p[b], p[a]) + p[k] * Math.PI * 2 * strength /
      (1 + (Math.hypot(...p) / u.influenceRadius.value) ** u.falloff.value);
    const r = Math.hypot(p[a], p[b]);
    const out = [...p];
    out[a] = Math.cos(angle) * r;
    out[b] = Math.sin(angle) * r;
    return out;
  }
  for (const order of [[0, 1], [1, 0]]) {
    const modifier = createWorldModifier(order.map(k => items[k]), 1, uniform(6), uniform(new THREE.Vector3()),
      new THREE.Matrix4(), new Map(items.map((it, k) => [it, uniforms[k]])));
    const code = compile(Fn(() => {
      const s = modifier(GpuSplats.Splat(vec3(...input), vec3(1), vec4(0, 0, 0, 1), vec3(1), float(1), uint(0)));
      return vec4(s.get("center"), s.get("opacity"));
    })());
    // Follow the emitted assignments: each call must write and read the same running center (including pivot lookup).
    const calls = [...code.slice(code.indexOf("void main")).matchAll(/(nodeVar\d+) = mlApplyAxisTwist\( \1, mlNearestEmitterPivot\( \1, [^,]+, (firstAxis|secondAxis),/g)];
    assert.deepEqual(calls.map(m => m[2]), order.map(k => names[k]));
    assert.equal(calls[0][1], calls[1][1]);
    const position = calls.reduce((p, m) => twist(p, names.indexOf(m[2])), input);
    const expected = order[0] === 0 ? [2, -2, -2] : [-2, 2, -2];
    assert.ok(position.every((v, i) => Math.abs(v - expected[i]) < 1e-6));
  }
});

test("stills --set validates the selected kind, ranges, integers, booleans and reveal fields", timeout, () => {
  assert.deepEqual(parseSettings("pattern"), {});
  assert.deepEqual(parseSettings("pattern", "frequency=-1, axis=xyz, instanceCount=6,mirrorAlternateInstances=false,pattern=girihTiles"),
    { pattern: { frequency: -1, axis: "xyz", instanceCount: 6, mirrorAlternateInstances: false, pattern: "girihTiles" } });
  assert.deepEqual(parseSettings("morph", "radius=.1,softness=4"), { morph: { radius: 0.1, softness: 4 } });
  for (const bad of ["colorIntensity=1.01", "radius=1", "frequency=0", "symmetry=3.2", "debugTint=yes", "pattern=off",
    "axis=3", "falloff=NaN", "strengthEnd=Infinity", "emitterCount=", "colorIntensity", "axis=x,axis=y", "frequency==1",
    "__proto__=2", "constructor=2", "frequency=2,", ""]) assert.throws(() => parseSettings("pattern", bad), /--set/);
  for (const bad of ["radius=0", "radius=1001", "softness=0.009", "dur=2", "frequency=2"]) {
    assert.throws(() => parseSettings("morph", bad), /--set/);
  }
});

test("stills hold the frame and progress across mode and style changes", timeout, () => {
  const frame: FrameInputs = { frame: 120, pos: [1, 2, 3], quat: [0, 0, 0, 1], focus: 5,
    pupilMm: 2, ev: 0, wb: [1, 1, 1], qTab: [] };
  const input = { frame, fps: 30, camera: { ...PHONE, hFov: 80 }, via: 0, place: 0, overrides: {} };
  const pattern = previewItem({ ...input, kind: "pattern" }, [1, 2, -2]);
  if (pattern.kind !== "pattern") assert.fail();
  const pu = createPatternUniforms();
  const patternJobs = stillJobs("pattern");
  assert.equal(patternJobs.length, 66);
  for (const job of patternJobs) {
    selectStill(pattern, job);
    const settings = PATTERN_SHOWCASE[job.id as keyof typeof PATTERN_SHOWCASE];
    assert.deepEqual(pattern.settings, { ...PATTERN_DEFAULTS, ...settings });
    const resolved = resolve({ kind: "pattern", mode: job.id as keyof typeof PATTERN_SHOWCASE, settings, at: 0, from: [0, 0, 0] }, 0);
    assert.ok(resolved.kind === "pattern" && resolved.settings.displacementMeters === pattern.settings.displacementMeters);
    setPatternUniforms(pu, pattern, frame.t!);
    assert.equal(pu.mode.value, job.number);
    assert.equal(pu.volumetric.value, job.id === "volumetricKaleidoscope");
    assert.ok(Math.abs(pu.progress.value - 0.6) < 1e-10);
  }
  const [girih] = stillJobs("pattern", "girihDecagon");
  selectStill(pattern, girih, parseSettings("pattern", "displacementMeters=1.1"));
  assert.equal(pattern.settings.displacementMeters, 1.1);
  assert.equal(pattern.settings.colorIntensity, PATTERN_SHOWCASE.girihDecagon.colorIntensity);
  assert.throws(() => stillJobs("pattern", "radial"), /Unknown pattern/);
  assert.throws(() => previewItem({ ...input, kind: "morph" }, []), /portal pair/);
  const maskJobs = stillJobs("morph");
  assert.equal(maskJobs.length, 72);
  assert.equal(new Set(maskJobs.map(j => j.file)).size, 72);
  const morph = previewItem({ ...input, kind: "morph", film: structuredClone(FILM), overrides: parseSettings("morph", "radius=7,softness=0.4") }, []);
  if (morph.kind !== "morph") assert.fail();
  assert.equal(frame.film?.morph, 0);
  assert.equal(frame.film?.place, morph.place);
  const mu = createMorphUniforms();
  const subset = stillJobs("morph", "girihTiles,radial,girihTiles");
  assert.deepEqual(subset.map(j => j.file), ["morph-girihTiles.jpg", "morph-radial.jpg", "morph-girihTiles-fire.jpg", "morph-girihTiles-plasma.jpg"]);
  for (const job of subset) {
    selectStill(morph, job);
    setMorphUniforms(mu, morph, frame.t!);
    assert.equal(mu.mode.value, job.number);
    assert.equal(mu.style.value, ["clean", "fire", "plasma"].indexOf(job.style!));
    assert.equal(mu.progress.value, 0.5);
    assert.equal(mu.radius.value, 7);
    assert.equal(mu.softness.value, 0.4);
  }
});

test("pattern stills draw the review frame's place at a crossing and preserve its open portal", timeout, () => {
  const film = structuredClone(FILM!);
  const frame: FrameInputs = { frame: 237, pos: [1, 2, 3], quat: [0, 0, 0, 1], focus: 5, pupilMm: 2, ev: 0,
    wb: [1, 1, 1], qTab: [], film: { t: 7.906, place: 0, portal: 0, radius: 2, planeDist: -0.01 } };
  film.portals[0].morphOnly = false;
  const place = stillPlace("pattern", 1, frame, film, 0);
  const item = previewItem({ frame, film, kind: "pattern", place, fps: 30, camera: { ...PHONE, hFov: 80 }, via: 0, overrides: {} }, []);
  assert.equal(item.place, 1);
  assert.equal(frame.film!.place, 1);
  assert.equal(frame.film!.radius, 2);
  assert.equal(film.portals[0].morphOnly, false);
  assert.equal(stillPlace("pattern", undefined, frame, film, 0), 1);
  const withoutState: FrameInputs = { ...frame, film: undefined };
  previewItem({ frame: withoutState, film, kind: "pattern", place, fps: 30, camera: { ...PHONE, hFov: 80 }, via: 0, overrides: {} }, []);
  assert.equal(withoutState.film?.place, 1);
});

test("volumetric sectors share the capture reader through count edits, overlap and seeks", timeout, () => {
  const first = resolve({ ...pattern, mode: "volumetricKaleidoscope", at: 1, back: 9, ramp: 1 }, 0);
  const second = resolve({ ...pattern, mode: "volumetricKaleidoscope", at: 4, back: 6, ramp: 1 }, 1);
  if (first.kind !== "pattern" || second.kind !== "pattern") assert.fail();
  const data = new ArrayData({ count: 2 }).addBundle("capture", Splats.COV);
  const arrays = data as unknown as GpuArrays;
  const matrix = new THREE.Matrix4();
  // Read the view-dependent color and index without binding any textures in the shader-builder test.
  const stored = { ...SplatCollection.arrays(arrays, { matrixWorld: matrix }), generator: {
    generateSplat(index: TslNode, context = SplatGenerator.context) {
      return GpuSplats.Splat(TSL.vec3(TSL.float(index), 1, 2), TSL.vec3(1), TSL.vec4(0, 0, 0, 1), context.viewOrigin, TSL.float(1), index);
    },
  } };
  const entry: PlaceObject = { kind: "capture", place: 0, file: 0, data, arrays, matrix, object: stored, visible: true };
  const fx = createFx({ items: [first, second], glow: 0, glowKey: 1 }, 1);
  fx.install([[entry]]);
  const at = (t: number) => { fx.update(t, new THREE.Vector3()); return entry.object; };
  assert.equal(at(0), stored);
  const three = at(2);
  assert.equal(three.count, 6);
  assert.equal(at(5).count, 18);
  first.settings.instanceCount = 4;
  const four = at(2);
  assert.equal(four.count, 8);
  assert.equal(four.data, stored.data);
  assert.equal(four.generator, three.generator);
  for (const language of ["WGSL", "GLSL"] as const) {
    const code = shaderBuilder(language)(TSL.Fn(() => {
      const s = GpuSplats.splatOf(four.generator, TSL.uniform(4, "uint"));
      return TSL.vec4(s.get("center").add(s.get("rgb")).add(s.get("quaternion").xyz), s.get("opacity"));
    })());
    assert.match(code, /%\s*2u/); // original capture index
    assert.match(code, /\/\s*2u/); // first copy index
    assert.doesNotMatch(code, /NaN|undefined|Infinity/);
  }
  first.settings.instanceCount = 3;
  assert.equal(at(7), three);
  assert.equal(at(11), stored);
  assert.equal(at(2), three);

  // A stills session can start on off, select a repeated layout, then return to a single copy.
  const preview = resolve({ ...pattern, mode: "off", at: 1 }, 0);
  if (preview.kind !== "pattern") assert.fail();
  entry.object = stored;
  const live = createFx({ items: [preview], glow: 0, glowKey: 1 }, 1, { pattern: Object.values(PATTERN_MODES) });
  live.install([[entry]]);
  const generators = new Set();
  for (const job of stillJobs("pattern", "off,volumetricKaleidoscope,twist")) {
    selectStill(preview, job);
    live.update(2, new THREE.Vector3());
    assert.equal(entry.object.count, stored.count * (preview.layout ? preview.settings.instanceCount : 1));
    generators.add(entry.object.generator);
    assert.equal(entry.object.data, stored.data);
  }
  assert.equal(generators.size, 1);
  for (const language of ["WGSL", "GLSL"] as const) {
    const source = shaderBuilder(language)(TSL.Fn(() => {
      const s = GpuSplats.splatOf(entry.object.generator, TSL.uniform(1, "uint"));
      return TSL.vec4(s.get("center").add(s.get("rgb")), s.get("opacity"));
    })());
    assert.match(source, /mlTwistPlane/);
    assert.match(source, /mlField67/);
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`a film without patterns keeps its original ${language} shader`, timeout, () => {
    const ripple = { kind: "ripple" as const, place: 0, t0: 1, anchor: [2, 3, 4], speed: 3, amp: 0.2, wave: 1, life: 2 };
    const modifier = createWorldModifier([ripple], 1, TSL.uniform(0), TSL.uniform(new THREE.Vector3()), new THREE.Matrix4());
    const code = shaderBuilder(language)(TSL.Fn(() => {
      const s = modifier(GpuSplats.Splat(TSL.vec3(1), TSL.vec3(1), TSL.vec4(0, 0, 0, 1), TSL.vec3(1), TSL.float(1), TSL.uint(0)));
      return TSL.vec4(s.get("center").add(s.get("rgb")), s.get("opacity"));
    })());
    // Captured from the same ripple fixture before the pattern modifier was added.
    const baseline = language === "WGSL" ? "8e35c71f0c3515b238f25a831baf7c2ac8bfd65bb878396a78305061322e7fc4"
      : "b0dbb1d34827b3151c10b5868820837e0e72b54f7e4e4ac61ec6b4f763d525c3";
    assert.equal(createHash("sha256").update(code).digest("hex"), baseline);
  });
  test(`volumetric kaleidoscope fades only the extra sectors in ${language}`, timeout, () => {
    const { Fn, uniform, vec3, vec4 } = TSL;
    const u = createPatternUniforms();
    u.progress.setName("sectorProgress");
    const code = shaderBuilder(language)(Fn(() => {
      const f = patternSplat([PATTERN_MODES.volumetricKaleidoscope], u, {
        pos: vec3(1).toVar(), scl: vec3(1).toVar(), rgba: vec4(0.5).toVar("sectorColor"), quat: vec4(0, 0, 0, 1).toVar(),
      }, uniform(1, "int").setName("sectorIndex"));
      return f.rgba;
    })());
    assert.match(code, /sectorIndex\s*!=\s*0\s*\)[^{]*\{\s*sectorColor\.w\s*=\s*\(\s*sectorColor\.w\s*\*\s*[\w.]*sectorProgress\s*\)/);
  });
  test(`all pattern IDs and a single twist build to ${language}`, timeout, t => {
    const compile = shaderBuilder(language);
    const { Fn, vec3, vec4 } = TSL;
    for (const modes of [Object.values(PATTERN_MODES), [PATTERN_MODES.twist]]) {
      const u = createPatternUniforms();
      const code = compile(Fn(() => {
        const f = patternSplat(modes, u, { pos: vec3(1).toVar(), scl: vec3(1).toVar(),
          rgba: vec4(1).toVar(), quat: vec4(0, 0, 0, 1).toVar() }, TSL.uniform(1, "uint"));
        return vec4(f.pos.add(f.scl).add(f.rgba.rgb).add(f.quat.xyz), f.rgba.a.add(f.quat.w));
      })());
      assert.doesNotMatch(code, /undefined|NaN|Infinity/);
      assert.match(code, /mlTwistPlane/);
      assert.equal(code.includes("mlFlowerOfLifeField"), modes.length > 1);
      if (modes.length > 1) {
        for (const id of new Set(Object.values(PATTERN_MODES).filter(id => id >= 5 && id <= 67))) {
          assert.match(code, new RegExp("\\bmlField" + id + "\\b"), `missing field ${id}`);
        }
      }
      t.diagnostic(`${modes.length} IDs: ${Buffer.byteLength(code)} bytes`);
    }
  });
}

test("mode IDs and shader numbers match the bed7393 registry", timeout, () => {
  // Set MORPHLAB_ROOT to compare against the checkout as well as the pinned key/value digests.
  const registry = process.env.MORPHLAB_ROOT && readFileSync(join(process.env.MORPHLAB_ROOT, "src/fractal/effectRegistry.ts"), "utf8");
  for (const [symbol, modes, hash] of [
    ["SPLAT_EFFECT_SHADER_MODES", PATTERN_MODES, "2e2b9325003867cf5014c01ba0dbd87c5810d68dd7e4bca853d3a2d7c95ce034"],
    ["MORPH_MASK_SHADER_MODES", MASK_MODES, "f5c239af7faed891aa4675081df14c838be5a18424ffd93e629b9692c5b91c9b"],
  ] as const) {
    if (registry) {
      const body = registry.split(symbol + " = {")[1].split("} as const")[0];
      const rows = Array.from(body.matchAll(/^\s*(\w+):\s*(\d+),/gm), m => [m[1], Number(m[2])]);
      assert.deepEqual(modes, Object.fromEntries(rows));
    }
    const pairs = Object.entries(modes).map(([id, n]) => id + "=" + n).sort();
    assert.equal(createHash("sha256").update(pairs.join("\n")).digest("hex"), hash);
  }
});

test("every Library mode has a family and a public label", timeout, () => {
  for (const [modes, families, labels] of [[PATTERN_MODES, PATTERN_FAMILY, PATTERN_LABEL], [MASK_MODES, MASK_FAMILY, MASK_LABEL]]) {
    assert.deepEqual(Object.keys(families).sort(), Object.keys(modes).sort());
    assert.deepEqual(Object.keys(labels).sort(), Object.keys(modes).sort());
    assert.ok(Object.values(labels).every(label => label.trim().length));
  }
  assert.equal(PATTERN_FAMILY.girihDecagon, "girih");
  assert.equal(MASK_LABEL.recursiveEye, "Recursive Oval Reveal");
});

test("unknown mode IDs report the effect index and available names", timeout, () => {
  for (const mode of ["missing", "constructor"]) {
    assert.throws(() => resolve({ ...pattern, mode } as FxCue, 3), /EFFECTS\[3\].*mode.*twist.*girihDecagon.*mandelbulbBloom/);
    assert.throws(() => resolve({ ...morph, mask: mode } as FxCue, 4), /EFFECTS\[4\].*mask.*radial.*squareIfs.*hexIfs/);
  }
});

test("pattern defaults, overrides and both ends of the window resolve in world units", timeout, () => {
  const it = resolve(pattern, 0);
  if (it.kind !== "pattern") assert.fail();
  assert.equal(it.ramp, 4);
  assert.deepEqual(it.settings, PATTERN_DEFAULTS);
  assert.deepEqual(it.center, [6, 6, 8]);
  assert.equal(it.mode, PATTERN_MODES.girihDecagon);
  assert.deepEqual(fxWindow(it), [2, FX_NEVER]);
  const back = resolve({ ...pattern, back: 7, ramp: 2, settings: { frequency: -1 } }, 1);
  if (back.kind !== "pattern") assert.fail();
  assert.equal(back.settings.frequency, -1);
  assert.deepEqual(fxWindow(back), [2, 9]);
});

test("resolve rejects out-of-range settings with their field and effect index", timeout, () => {
  for (const settings of [{ frequency: 0 }, { radiusMeters: -1 }, { colorIntensity: 1.01 }, { emitterCount: 1.5 }, { frequency: NaN }]) {
    assert.throws(() => resolve({ ...pattern, settings }, 6), new RegExp("EFFECTS\\[6\\].*settings\\." + Object.keys(settings)[0]));
  }
  assert.throws(() => resolve({ ...morph, radius: -1 }, 7), /EFFECTS\[7\].*radius/);
  assert.throws(() => resolve({ ...morph, softness: 4.01 }, 7), /EFFECTS\[7\].*softness/);
});

test("displacement reveal accepts its field aliases and rejects non-field mode IDs", timeout, () => {
  for (const field of ["girihTiles", "girihDecagon", "ribbonLattice", "domainWarp", "radialBloom"] as const) {
    const it = resolve({ ...pattern, mode: "displacementReveal", settings: { pattern: field } }, 3);
    if (it.kind !== "pattern") assert.fail();
    assert.equal(it.settings.pattern, field);
  }
  assert.throws(() => resolve({ ...pattern, settings: { pattern: "off" } } as unknown as FxCue, 3), /EFFECTS\[3\].*settings\.pattern.*girihTiles/);
});

test("morph resolves both directions of a portal and encodes its style and window", timeout, () => {
  for (const [style, index] of [[undefined, 0], ["fire", 1], ["plasma", 2]] as const) {
    const it = resolve({ ...morph, style }, 0);
    assert.deepEqual(it, { kind: "morph", place: 0, to: 1, via: 0, mask: MASK_MODES.girihTiles, style: index,
      t0: 2, dur: 4, center: [6, 6, 8], radius: 1000, softness: 0.5 });
    assert.deepEqual(fxWindow(it), [2, 6]);
  }
  assert.equal(resolve({ ...morph, place: 1, to: 0 }, 0).place, 1);
});

test("morph needs two distinct existing places and a portal joining them", timeout, () => {
  for (const [overrides, field] of [[{ to: 0 }, "to"], [{ place: 3 }, "place"], [{ to: 4 }, "to"],
    [{ to: 0.5 }, "to"], [{ via: 1 }, "via"], [{ via: 0.5 }, "via"], [{ to: 2 }, "via"]] as const) {
    assert.throws(() => resolve({ ...morph, ...overrides }, 5), new RegExp("EFFECTS\\[5\\].*" + field));
  }
});

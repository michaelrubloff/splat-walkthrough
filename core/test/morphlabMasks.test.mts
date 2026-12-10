import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({
  resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  },
});
const THREE = await import("three/webgpu");
const { TSL } = await import("@sparkjsdev/radix");
const morphMasks = await import("../src/morphlab/masks.tsl.ts");
const { MASK_MODES, createMorphUniforms, morphMask, morphStyleColor } = morphMasks;
const { shaderBuilder } = await import("./shaderBuilder.mts");
hook.deregister();

// Set MORPHLAB_ROOT to a Morph Lab checkout (bed7393) to compare against its registry, as morphlab.test.mts does.
const SOURCE_REGISTRY = process.env.MORPHLAB_ROOT ? `${process.env.MORPHLAB_ROOT}/src/fractal/effectRegistry.ts` : "";
const ALL_MODES = Object.values(MASK_MODES);

function parseSourceMaskModes(source: string): Record<string, number> {
  const match = source.match(/export const MORPH_MASK_SHADER_MODES\s*=\s*\{([\s\S]*?)\}\s*as const/);
  assert.ok(match, "Could not locate MORPH_MASK_SHADER_MODES object literal in source effectRegistry.ts");
  const parsed: Record<string, number> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const entry = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(\d+)\s*,?\s*$/);
    if (entry) parsed[entry[1]] = Number(entry[2]);
  }
  return parsed;
}

function buildMaskShader(language: "WGSL" | "GLSL", modes: number[], includeStyle: boolean): string {
  const compile = shaderBuilder(language);
  const { Fn, uniform, vec4 } = TSL;
  const u = createMorphUniforms();
  u.progress.setName("maskProgress");
  const pos = uniform(new THREE.Vector3(1, 2, 3));
  const rgb = uniform(new THREE.Vector3(0.4, 0.5, 0.6));
  return compile(Fn(() => {
    const { visible, edge } = morphMask(modes, u, pos);
    const outRgb = includeStyle ? morphStyleColor(u, rgb, pos, edge) : rgb.mul(edge.add(1));
    return vec4(outRgb, visible);
  })());
}

test("module exports and createMorphUniforms match the Task 3 contract", { timeout: 20000 }, () => {
  assert.deepEqual(
    Object.keys(morphMasks).sort(),
    ["MASK_MODES", "createMorphUniforms", "morphMask", "morphStyleColor"],
  );
  const u = createMorphUniforms();
  assert.deepEqual(
    Object.keys(u).sort(),
    ["center", "invert", "mode", "progress", "radius", "softness", "style", "time"],
  );
  assert.equal(u.mode.nodeType, "int");
  assert.equal(u.mode.value, 0);
  assert.ok(u.center.value instanceof THREE.Vector3);
  assert.equal(u.progress.value, 0);
  assert.equal(u.radius.value, 50);
  assert.equal(u.softness.value, 0.35);
  assert.equal(u.time.value, 0);
  assert.equal(u.style.nodeType, "int");
  assert.equal(u.style.value, 0);
  assert.equal(u.invert.value, 0);
});

test("MASK_MODES keys and numbers match Morph Lab's MORPH_MASK_SHADER_MODES", { timeout: 20000 }, (t) => {
  if (!SOURCE_REGISTRY || !existsSync(SOURCE_REGISTRY)) {
    t.skip("set MORPHLAB_ROOT to a Morph Lab checkout to compare against its registry");
    return;
  }
  const source = readFileSync(SOURCE_REGISTRY, "utf8");
  const expected = parseSourceMaskModes(source);
  assert.equal(Object.keys(expected).length, 70);
  assert.deepEqual(Object.keys(MASK_MODES), Object.keys(expected));
  assert.deepEqual({ ...MASK_MODES }, expected);
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`radial and fractal morph edges fade over the final fifth of progress in ${language}`, () => {
    for (const mode of [MASK_MODES.radial, MASK_MODES.domainTunnelWeave]) {
      const shader = buildMaskShader(language, [mode], false);
      assert.match(shader, /\w+\s*\*\s*\(\s*1\.0\s*-\s*smoothstep\(\s*0\.8,\s*1\.0,\s*[\w.]*maskProgress\s*\)/);
    }
  });

  test(`morphMask with ALL 70 modes and morphStyleColor builds cleanly to ${language}`, { timeout: 20000 }, () => {
    const shader = buildMaskShader(language, ALL_MODES, true);
    assert.match(shader, language === "GLSL" ? /void main/ : /@fragment/);
    assert.doesNotMatch(shader, /undefined|NaN/);
    assert.match(shader, /mlSphereMask/);
    assert.match(shader, /mlExperimentalField_/);
    assert.match(shader, /mlDeepFractalField_/);
    assert.match(shader, /mlFavoriteField_/);
    assert.match(shader, /mlFractalRevealMask_/);
    assert.match(shader, /mlFireColor/);
    assert.match(shader, /mlPlasmaColor/);
    // Each mode dispatcher is defined once rather than inlined at every call site.
    assert.equal(shader.match(/mlDeepFractalField_\w+\s*\(/g)?.length, 2);
    assert.equal(shader.match(/mlFavoriteField_\w+\s*\(/g)?.length, 2);
    assert.equal(shader.match(/mlExperimentalField_\w+\s*\(/g)?.length, 4);
    assert.equal(shader.match(/mlFractalRevealMask_\w+\s*\(/g)?.length, 2);
  });

  test(`single-mode morphMask prunes unused mode branches in ${language}`, { timeout: 20000 }, () => {
    const allShader = buildMaskShader(language, ALL_MODES, false);

    // Mode 0 (radial): no fractal reveal or experimental fields at all.
    const radialShader = buildMaskShader(language, [MASK_MODES.radial], false);
    assert.match(radialShader, /mlSphereMask/);
    assert.doesNotMatch(radialShader, /mlExperimentalField_|mlDeepFractalField_|mlFavoriteField_|mlFractalRevealMask_|mlFbm/);
    assert.ok(radialShader.length < allShader.length / 4);

    // Mode 1 (squareIfs): only mode 1 in experimentalField, no hex fold, deep or favorite fields.
    const squareShader = buildMaskShader(language, [MASK_MODES.squareIfs], false);
    assert.match(squareShader, /mlFoldSquare/);
    assert.match(squareShader, /mode == 1\b/);
    assert.doesNotMatch(squareShader, /mlFoldHex|mlDeepFractalField_|mlFavoriteField_/);
    assert.doesNotMatch(squareShader, /mode == 2\b|mode == 19\b/);
    assert.ok(squareShader.length < allShader.length / 3);

    // Mode 22 (arabicStarTwelve): only mode 22 star branch, no deep or favorite fields.
    const starShader = buildMaskShader(language, [MASK_MODES.arabicStarTwelve], false);
    assert.match(starShader, /mode == 22\b/);
    assert.doesNotMatch(starShader, /mlDeepFractalField_|mlFavoriteField_|mode == 21\b|mode == 23\b/);
    assert.ok(starShader.length < allShader.length / 3);

    // Mode 25 (mandelbulbBloom): only deep variant 0, no favorite field or other deep variants.
    const deepShader = buildMaskShader(language, [MASK_MODES.mandelbulbBloom], false);
    assert.match(deepShader, /mlDeepFractalField_/);
    assert.match(deepShader, /variant == 0\b/);
    assert.doesNotMatch(deepShader, /mlFavoriteField_|variant == 1\b|variant == 24\b/);
    assert.ok(deepShader.length < allShader.length / 3);

    // Mode 50 (braidedRibbonTunnel): only favorite variant 0, no deep field or other favorite variants.
    const favShader = buildMaskShader(language, [MASK_MODES.braidedRibbonTunnel], false);
    assert.match(favShader, /mlFavoriteField_/);
    assert.match(favShader, /variant == 0\b/);
    assert.doesNotMatch(favShader, /mlDeepFractalField_|variant == 1\b|variant == 19\b/);
    assert.ok(favShader.length < allShader.length / 3);
  });

  test(`building two morphMask instances with distinct mode subsets in one ${language} shader avoids name collisions`, { timeout: 20000 }, () => {
    const compile = shaderBuilder(language);
    const { Fn, uniform, vec4 } = TSL;
    const uA = createMorphUniforms();
    const uB = createMorphUniforms();
    const pos = uniform(new THREE.Vector3(1, 2, 3));
    const shader = compile(Fn(() => {
      const a = morphMask([MASK_MODES.squareIfs], uA, pos);
      const b = morphMask([MASK_MODES.mandelbulbBloom], uB, pos);
      return vec4(a.visible, a.edge, b.visible, b.edge);
    })());
    assert.match(shader, language === "GLSL" ? /void main/ : /@fragment/);
    assert.doesNotMatch(shader, /undefined|NaN/);
    assert.match(shader, /mlFoldSquare/);
    assert.match(shader, /mlDeepFractalField_/);
    assert.doesNotMatch(shader, /mlFavoriteField_/);
  });
}

// A fractal mode folds its detail edge into the edge band with max(). The fade has to act on what max() returns,
// or the detail edge stays at full strength until the film switches places.
for (const language of ["WGSL", "GLSL"] as const) {
  test(`the fractal morph edge fades after max() folds in its detail edge in ${language}`, { timeout: 20000 }, () => {
    const shader = buildMaskShader(language, [MASK_MODES.domainTunnelWeave], false);
    const fold = /\b(\w+)\s*=\s*max\(\s*\1\s*,[^;]*mlExperimentalField_[^;]*;/.exec(shader);
    assert.ok(fold, "no max() folds the fractal detail edge into the edge band");
    const fade = String.raw`\s*\*\s*\(\s*1\.0\s*-\s*smoothstep\(\s*0\.8,\s*1\.0,\s*[\w.]*maskProgress\s*\)`;
    assert.match(shader.slice(fold.index + fold[0].length), new RegExp(String.raw`\b${fold[1]}` + fade));
  });
}

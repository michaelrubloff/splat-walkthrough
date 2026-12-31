import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Treatment } from "../src/themes.ts";
const review = new URL("../../review/package.json", import.meta.url).href;
registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const THREE = await import("three/webgpu");
const limit = { timeout: 10000 };
const treatments: Treatment[] = ["snowCap", "frost", "grime", "rust", "flicker", "deadBulbs", "drained", "festive", "neglected", "pristine"];

test("dead bulbs have a repeatable 12% mask", limit, async () => {
  const { deadMask } = await import("../src/gfxTreat.ts");
  const mask = deadMask(7, 100);
  assert.equal(mask.length, 100);
  assert.equal(mask.filter(Boolean).length, 12);
  assert.deepEqual(mask, deadMask(7, 100));
  assert.notDeepEqual(mask, deadMask(8, 100));
});

test("empty treatments leave the node graph unchanged", limit, async () => {
  const { applyTreatments } = await import("../src/gfxTreat.ts");
  const mat = new THREE.MeshBasicNodeMaterial();
  const key = mat.customProgramCacheKey();
  applyTreatments(mat, [], 7);
  assert.equal(mat.customProgramCacheKey(), key);
});

for (const language of ["WGSL", "GLSL"] as const) test(`fitted material and every treatment build to ${language}`, limit, async () => {
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const { applyTreatments } = await import("../src/gfxTreat.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { build } = shaderHarness(language);
  const { material, setLight } = fittedMaterial({ map: new THREE.Texture(), color: [0.5, 0.4, 0.3],
    roughness: 0.65, metalness: 0.2, emissive: [0.1, 0.2, 0.3], seeThrough: true }, new THREE.CubeTexture());
  applyTreatments(material, treatments, 7);
  const light = { time: 3, cues: [{ kind: "night" as const, weight: 0.5 }, { kind: "snow" as const, weight: 1, fog: 0.1 }] };
  setLight(light);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
  const { fragmentShader } = build(mesh, new THREE.PerspectiveCamera());
  assert.match(fragmentShader, language === "WGSL" ? /texture_cube/ : /samplerCube/);
  assert.match(fragmentShader, /0\.299/);
  assert.match(fragmentShader, /exp\(/);
  assert.doesNotMatch(fragmentShader, /NaN|undefined/);
  const key = material.customProgramCacheKey(), version = material.version;
  setLight({ ...light, time: 4 });
  assert.equal(material.customProgramCacheKey(), key);
  assert.equal(material.version, version);
});

for (const lang of ["WGSL", "GLSL"] as const) test(`dark plate deposits compile and require explicit opt-in in ${lang}`, limit, async () => {
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const { applyTreatments } = await import("../src/gfxTreat.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const compile = (enabled?: boolean) => {
    const { material, setLight } = fittedMaterial({ color: [.006,.007,.008], roughness: .5, metalness: .1 }, new THREE.CubeTexture());
    applyTreatments(material, ["grime", "rust"], 7, true, enabled);
    setLight({ time: 0, cues: [] });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material);
    return shaderHarness(lang).build(mesh, new THREE.PerspectiveCamera()).fragmentShader;
  };
  const original = compile(), candidate = compile(true);
  assert.equal(compile(false), original);
  // The graph uses dust + rust * (oxide - dust). Only the dust term is a literal.
  assert.doesNotMatch(original, /0\.077/);
  assert.match(candidate, /0\.077/);
  assert.doesNotMatch(candidate, /NaN|undefined/);
});

test("rust leaves a rustproof surface (a screen's glass) alone and still rusts the rest", limit, async () => {
  const { fittedMaterial, fitSurfaces } = await import("../src/fitLight.ts");
  const { applyTreatments } = await import("../src/gfxTreat.ts");
  const albedo = (rustproof: boolean, list: Treatment[]) => {
    const { material } = fittedMaterial({ color: [0.02, 0.02, 0.02], roughness: 0.3, metalness: 0, rustproof }, new THREE.CubeTexture());
    const before = fitSurfaces.get(material)!.albedo;
    applyTreatments(material, list, 7);
    return fitSurfaces.get(material)!.albedo === before;
  };
  assert.equal(albedo(true, ["rust"]), true, "glass keeps its albedo");
  assert.equal(albedo(false, ["rust"]), false, "steel rusts");
  assert.equal(albedo(true, ["grime"]), false, "glass still gets dirty");
});

test("flicker hands its gain to a surface that flickers its own way, and picks a live tube for it", limit, async () => {
  // round 4: under horror a lightbox's whole face dimmed with the flicker, a dead grey slab; it now flickers one tube
  const { applyTreatments, failingTube } = await import("../src/gfxTreat.ts");
  const { fitSurfaces } = await import("../src/fitLight.ts");
  const own = new THREE.MeshBasicNodeMaterial(), plain = new THREE.MeshBasicNodeMaterial();
  const handed: unknown[] = [];
  const surface = (flicker?: (emission: unknown, gain: unknown) => unknown) => ({
    albedo: THREE.TSL.vec3(1), emission: THREE.TSL.vec3(1), roughness: THREE.TSL.float(1), metalness: THREE.TSL.float(0),
    clock: THREE.TSL.uniform(0), elementMask: true, ...(flicker && { flicker }) });
  fitSurfaces.set(own, surface((emission, gain) => { handed.push(emission, gain); return "own"; }) as never);
  fitSurfaces.set(plain, surface() as never);
  applyTreatments(own, ["flicker"], 5);
  assert.equal(fitSurfaces.get(own)!.emission, "own");
  assert.equal(handed.length, 2);
  applyTreatments(plain, ["flicker"], 5);
  assert.notEqual(fitSurfaces.get(plain)!.emission, "own");
  // the failing tube is a live one, seeded; none live, none fails
  const dead = [false, true, false, false, false];
  const picks = new Set<number>();
  for (let seed = 1; seed < 40; seed++) {
    const k = failingTube(dead, seed)!;
    assert.equal(dead[k], false, `${seed}`);
    assert.equal(failingTube(dead, seed), k);
    picks.add(k);
  }
  assert.ok(picks.size >= 3, "seeded, so boxes differ");
  assert.equal(failingTube([true, true], 3), undefined);
});

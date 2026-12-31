import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { FxItem, FxDef } from "../src/track.ts";
import type { Engine, PlaceObject } from "../src/phone.ts";
import type { AnySplatGenerator, GpuArrays } from "@sparkjsdev/radix";

const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const THREE = await import("three/webgpu");
const { ArrayData, GpuSplats, SplatCollection, SplatGenerator, SplatProjector, Splats, TSL } = await import("@sparkjsdev/radix");
const { fxHashCpu, fxHashWordCpu } = await import("../src/fx.tsl.ts");
const { builtSnowAt } = await import("../src/fxMath.ts");
const { snowDepths, modifiersFor, createFx, createWorldModifier, spillOnCapture } = await import("../src/fxlib.ts");
const phone = await import("../src/phone.ts");
const { shaderBuilder } = await import("./shaderBuilder.mts");
const { setPieceLights } = await import("../src/fitShade.ts");
const { spillIrradiance, spillTint } = await import("../src/lightBudget.ts");
hook.deregister();

const origin = [0, 0, 0];
const base = { place: 0, t0: 1 };
const items: FxItem[] = [
  { ...base, kind: "night", fall: 1, tDawn: 6, rise: 2, stars: { count: 17, radius: 30 }, sky: null,
    pick: { rgb: [0, 1, 1], tol: 0.2, minY: 0, at: origin, normal: [1, 0, 0], half: 1, lit: [0, 1, 0], gain: 2, reach: 4 } },
  { ...base, kind: "dissolve", tBack: 9, anchor: origin, speed: 2, reach: 4, minY: 0, edge: 1 },
  { ...base, kind: "scan", from: origin, dir: [1, 0, 0], speed: 2, reach: 3, depth: 1, low: origin, high: [1, 0, 1] },
  { ...base, kind: "snow", grow: 2, tMelt: 5, melt: 2, fog: 0.1, flakes: 23, box: [2, 4, 2], ground: -1 },
  { ...base, kind: "unroll", from: origin, dir: [1, 0, 0], speed: 2, lead: 1, zone: 4, twist: 2, reach: 9 },
  { ...base, kind: "ripple", anchor: origin, speed: 1, amp: 0.2, wave: 2, life: 4 },
];
const def: FxDef = { items, glowKey: 2, glow: 0.5 };
const grade: FxItem = { ...base, kind: "grade", grow: 2, tClear: 6, clearS: 1, amount: 0.7, saturation: 1.5,
  tone: [0, 0.067, 0.085, 0.134, 0.154, 0.169, 0.177, 0.186, 0.201], shadows: [-0.02, -0.01, 0.12], mids: [-0.07, 0.02, 0.1], highlights: [0, 0, 0] };

test("piece spill faces the light and ends at its radius", { timeout: 5000 }, () => {
  const light = { at: [1, 0, 0] as [number, number, number], radius: 2 };
  const toward = spillIrradiance(light, [0, 0, 0], [1, 0, 0]);
  assert.ok(toward > spillIrradiance(light, [0, 0, 0], [-1, 0, 0]));
  assert.equal(spillIrradiance(light, [-1.1, 0, 0], [1, 0, 0]), 0);
});

test("piece lights seek on the film clock and wrap both daytime covariance and night readers", { timeout: 10000 }, () => {
  const e = {} as Engine;
  const lights = [{ at: [1, 0, 0] as [number, number, number], color: [1, 0.5, 0], radius: 2, power: (t: number) => t }];
  for (const t of [3, 0, 2, 3]) {
    setPieceLights(e, lights, t);
    assert.ok(e.pieceLights);
    const expected = spillTint([1, 0.5, 0]).map(v => v * t);
    e.pieceLights.slots[0].radiance.value.toArray().forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-6));
  }
  const { Fn, vec3, vec4, float, uint, uniform } = TSL;
  const night = createWorldModifier([items[0]], 2, uniform(3), uniform(new THREE.Vector3()), new THREE.Matrix4());
  const splat = () => GpuSplats.Splat(vec3(1), vec3(0.2, 0.01, 0.2), vec4(0, 0, 0, 1), vec3(1), float(1), uint(0));
  for (const generator of [{ generateSplat: () => night(splat()) }, { generateCovSplat: () => GpuSplats.toCov(splat()) }]) {
    const source = { generator, count: 1 };
    const lit = spillOnCapture(source, e.pieceLights!);
    assert.equal(spillOnCapture(source, e.pieceLights!), lit);
    for (const language of ["WGSL", "GLSL"] as const) {
      const shader = shaderBuilder(language)(Fn(() => {
        const s = lit.generator.generateCovSplat!(uint(0));
        return vec4(s.get("rgb"), s.get("opacity"));
      })());
      assert.match(shader, /dot\(/);
      assert.match(shader, /pow\(/); // the spill works in linear light
      assert.doesNotMatch(shader, /undefined|NaN/);
    }
  }
  setPieceLights(e, [], 6);
  assert.equal(e.pieceLights, undefined);
});

test("fxcheck refuses a dissolve over a shown arrow and exempts its companion ripple", { timeout: 20000 }, () => {
  // Supply the generated survey and the film's authoring inputs to the real CLI in its own process.
  const arrow = { name: "drop-pin", kind: "arrow", t0: 1, until: 2, at: { u: 0, v: 0, y: 1 }, ground: 0, target: "nextTurn",
    drop: 0.25, fx: [{ kind: "ripple", at: "land" }] };
  const delayed = { ...arrow, name: "after-wake", t0: 0, until: undefined, fx: [], at: { u: 2, v: 0, y: 1 }, wake: { within: 0.5 } };
  const script = `
    import { registerHooks } from "node:module";
    const inputs = {
      "./scene.json": { scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: { C: [0,0], A: [1,0], N: [0,1] } },
      "./generated/floor.json": { h: [] }, "./generated/floors.json": [], "./generated/afdepth.json": { depth: [] },
    };
    registerHooks({ resolve(name, context, next) {
      if (name === "../src/scene.json") name = "./scene.json";
      if (name in inputs) return { url: "data:application/json," + encodeURIComponent(JSON.stringify(inputs[name])), shortCircuit: true };
      if (name === "./gfxItems.ts") return { url: "data:text/javascript," + encodeURIComponent('export const GFX = ${JSON.stringify({items: [arrow, delayed]})}'), shortCircuit: true };
      return next(name, name === "three" ? { ...context, parentURL: ${JSON.stringify(review)} } : context);
    } });
    const { EFFECTS } = await import("./src/blocking.ts");
    EFFECTS.push({ kind: "dissolve", at: 0.5, back: 2, from: [0, 0, 0], reach: 2, speed: 2 });
    const pattern = { kind: "pattern", mode: "girihDecagon", at: 1, back: 1.5, ramp: 0.5, from: [3, 0, 0] };
    EFFECTS.push({ ...pattern, settings: { radiusMeters: 1 } }, pattern);
    EFFECTS.push({ kind: "ripple", at: 1, life: 1, speed: 1, wave: 1, amp: 0.1, from: [0, 0, 0] });
    EFFECTS.push({ ...pattern, at: 2, back: 2.5 });
    await import("./scripts/fxcheck.mts");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 15000,
  });
  assert.ifError(run.error);
  assert.equal(run.stderr.trim(), "");
  assert.match(run.stdout, /INFO\s+graphic "drop-pin" fx\[0\] ripple/);
  assert.deepEqual(run.stdout.split(/\r?\n/).filter(s => s.startsWith("FAIL")), [
    'FAIL  EFFECTS[0] dissolve reaches graphic "drop-pin" while it is shown (1.00-2.00 s): move one or change their times',
    'FAIL  EFFECTS[2] pattern reaches graphic "drop-pin" while it is shown (1.00-2.00 s): move one or change their times',
    'FAIL  EFFECTS[3] ripple reaches graphic "drop-pin" while it is shown (1.00-2.00 s): move one or change their times',
    "FAIL  3 problem(s)",
  ]);
  assert.equal(run.status, 1);
});

test("capture and sky effects retain film order within their place", () => {
  const pair = { ...def, items: items.slice(0, 2) };
  assert.deepEqual(modifiersFor(pair, 0, "capture"), pair.items);
  assert.deepEqual(modifiersFor(pair, 0, "sky"), [items[0]]);
  assert.deepEqual(modifiersFor(def, 0, "sky"), [items[0], items[3]]);
  assert.deepEqual(modifiersFor(pair, 1, "capture"), []);
  assert.deepEqual(modifiersFor({ ...def, items: [items[1], grade] }, 0, "sky"), [grade]);
});

test("index hash matches the GLSL unsigned words and normalized floats", () => {
  const vectors = [
    [0, 0, 0x07bb2fe2], [0, 1, 0x1ef3ce4c], [0, 2, 0xaa5f5ce7], [0, 3, 0x9ac31e92],
    [0, 4, 0xbd106264], [1, 1, 0x98500246], [1, 2, 0x7476a639], [1, 3, 0x6407bee1],
    [-1, 1, 0x4d522b16], [-1, 7, 0x58ea6009], [-2147483648, 4, 0x2c85e692], [2147483647, 3, 0xb85293e2],
    [16777217, 2, 0xa1fe46d7], [999, 7, 0x0b7a4716], [99, 5, 0x6b239ba3], [101010, 6, 0x9fb30158],
    [1234567890, 0.5, 0xdb0be51e], [27, 0.1, 0x8d814ffe], [65536, 3.25, 0xd87ae6e8], [4294967295, 0, 0xe62a4902],
  ];
  for (const [i, salt, word] of vectors) {
    let x = (Math.imul(i >>> 0, 747796405) + 2891336453 + (Math.fround(Math.fround(salt) * 977) >>> 0)) >>> 0;
    x = Math.imul((x >>> ((x >>> 28) + 4)) ^ x, 277803737) >>> 0;
    assert.equal(((x >>> 22) ^ x) >>> 0, word);
    assert.equal(fxHashWordCpu(i, salt), word);
    assert.equal(fxHashCpu(i, salt), Math.fround(word) / 2 ** 32);
  }
});

test("procedural draws follow strict windows when seeking in either direction", () => {
  const fx = createFx(def, def.glowKey);
  const layers: PlaceObject[][] = [[]];
  fx.install(layers);
  assert.deepEqual(layers[0].map(x => [x.kind, x.object.count]), [["effect", 17], ["effect", 23]]);
  for (const [time, counts] of [[2, [17, 23]], [7, [17]], [8, []], [1, []], [4, [17, 23]], [-1, []]] as const) {
    fx.update(time, new THREE.Vector3(time, 3, 4));
    assert.deepEqual(layers[0].filter(x => x.visible).map(x => x.object.count), counts);
  }
});

function swapFixture() {
  const data = Splats.make(2);
  const arrays = data as unknown as GpuArrays;
  const matrix = new THREE.Matrix4();
  const stored = SplatCollection.arrays(arrays, { matrixWorld: matrix });
  const capture: PlaceObject = { kind: "capture", place: 0, file: 0, visible: true, object: stored, captured: stored, data, arrays, matrix };
  const sky: PlaceObject = { ...capture, kind: "sky", file: 1 };
  const layers: PlaceObject[][] = [[capture, sky]];
  return { capture, sky, stored, layers, lens: new THREE.Vector3() };
}

test("built snow seeks through growth and thaw on its added file alone", t => {
  const { capture, sky, layers, lens, stored } = swapFixture();
  const cue = { ...base, kind: "builtSnow", grow: 2, tMelt: 5, melt: 2 } as const;
  const snow: PlaceObject = { ...capture, kind: "added", file: 2, source: { name: "snow.ply", stamp: "", url: "" } };
  const extra: PlaceObject = { ...snow, file: 3, source: { name: "extra.ply", stamp: "", url: "" } };
  snow.data.meta.comments = ["snow_mm 0 1 1"];
  layers[0].push(snow, extra);
  const fx = createFx({ ...def, items: [cue] }, def.glowKey);
  t.after(() => fx.dispose());
  fx.install(layers);
  assert.deepEqual(modifiersFor({ ...def, items: [cue, ...items] }, 0, "added"), items);
  const unchanged: PlaceObject[] = [capture, sky, extra];
  for (const [time, depth] of [[1, 0], [2, .05], [3, .1], [7, 0], [6, .05], [0, 0], [4, .1], [2, .05]]) {
    fx.update(time, lens);
    assert.equal(builtSnowAt(cue, time, .1).rise, Math.fround(depth));
    assert.equal(builtSnowAt(cue, time, .02).rise, Math.fround(depth / 5));
    assert.equal(snow.visible, depth > 0);
    assert.equal(snow.object === stored, depth !== .05);
    for (const entry of unchanged) {
      assert.equal(entry.object, stored);
      assert.equal(entry.visible, true);
    }
  }
  fx.update(0, lens);
  fx.uninstall(layers);
  assert.equal(snow.visible, true);
  assert.equal(snow.object, stored);
});

// Exact fragment text for the existing capture effect and for growth with haze on the added surface.
// A three.js update can change these fingerprints. Run node --test core/test/fx.test.mts,
// compare generated text against main with the same three.js, then copy the reviewed
// "actual" SHA-256 values from the failed assertions into the matching entries and rerun.
const snowShaders = {
  WGSL: { flakes: "78a1c0ffde4402b24a284b69c1fcc6810f2dec680a49742fb021aa1098374d4a",
    capture: "09399dcdcedf5889ace83af968dbfbe75a6f238b073d4918c20878dc44a168a8",
    built: "fad01086fbaa1f5d6ab74e4fd7542ef1485b744f5c658b61e25b21629960968c" },
  GLSL: { flakes: "b50b606f62a3889b309e594ee283dd4924ddc8f5e5cca57029f9c26e61251868",
    capture: "c097bf97b6a5a2c85a597f44eed28b0001f86a8ed3353fbdd479dce7791a1f5b",
    built: "8b27c9efcddd3231abe91d478ed05a390399a099e91bc1ba7258857268d0ce84" },
};

test("snow still recolors the capture, while built snow rises and fades with haze alone", t => {
  assert.throws(() => snowDepths([], 1), /snowbuild/);
  assert.throws(() => snowDepths(["snow_mm 0 1"], 2), /snowbuild/);
  const depths = snowDepths(["snow_mm 0 2 1"], 3);
  t.after(() => depths.dispose());
  assert.ok(depths.image.data);
  assert.deepEqual(Array.from(depths.image.data.slice(0, 3)), [.001, .001, .002].map(Math.fround));
  const { vec3, vec4, uint, float, Fn, uniform } = TSL;
  const flakes = createFx({ ...def, items: [items[3]] }, def.glowKey);
  t.after(() => flakes.dispose());
  for (const language of ["WGSL", "GLSL"] as const) {
    const shader = shaderBuilder(language)(Fn(() => {
      const s = flakes.extras[0].object.generator.generateSplat!(uint(2));
      return vec4(s.get("center").add(s.get("scales")).add(s.get("rgb")), s.get("opacity"));
    })());
    assert.equal(createHash("sha256").update(shader).digest("hex"), snowShaders[language].flakes, language + " flakes");
  }
  for (const language of ["WGSL", "GLSL"] as const) for (const added of [true, false]) {
    const modify = createWorldModifier([items[3]], 2, uniform(2), uniform(new THREE.Vector3()), new THREE.Matrix4(),
      undefined, undefined, undefined, added ? { depths, weight: uniform(.5) } : undefined);
    const shader = shaderBuilder(language)(Fn(() => {
      const s = modify(GpuSplats.Splat(vec3(1), vec3(.01), vec4(0, 0, 0, 1), vec3(1), float(1), uint(2)));
      return vec4(s.get("center").add(s.get("rgb")), s.get("opacity"));
    })());
    assert.equal(/textureLoad|texelFetch/.test(shader), added);
    if (added) {
      assert.match(shader, /\.index % 2048u .*\.index \/ 2048u/);
      assert.match(shader, /\.y = \( nodeVar\d+\.y - \( nodeVar\d+ \* \( 1\.0 - (?:object\.)?nodeUniform/);
      assert.match(shader, /\.w = \( nodeVar\d+\.w \* (?:object\.)?nodeUniform/);
    }
    const layer = added ? "built" : "capture";
    assert.equal(createHash("sha256").update(shader).digest("hex"), snowShaders[language][layer], language + " " + layer);
    assert.doesNotMatch(shader, /undefined|NaN/);
  }
});

for (const timed of [false, true]) {
  test(`install gives snow.ply haze and ${timed ? "growth" : "its baked color without a cue"}`, t => {
    const { capture, layers, lens, stored } = swapFixture();
    const snow: PlaceObject = { ...capture, kind: "added", file: 2, source: { name: "snow.ply", stamp: "", url: "" } };
    snow.data.meta.comments = ["snow_mm 0 1 1"];
    layers[0].push(snow);
    const cue = { ...base, kind: "builtSnow", grow: 2, tMelt: 5, melt: 2 } as const;
    const fx = createFx({ ...def, items: timed ? [items[3], cue] : [items[3]] }, def.glowKey);
    t.after(() => fx.dispose());
    fx.install(layers);
    fx.update(2, lens);
    assert.notEqual(snow.object, stored);
    const { Fn, vec4, uint, uniform, float } = TSL;
    // Compile the reader chosen for this draw against the separately tested modifier.
    const depths = timed ? snowDepths(snow.data.meta.comments, snow.data.count) : undefined;
    t.after(() => depths?.dispose());
    const expected = SplatGenerator.forArrays(snow.arrays, {
      modifiers: [createWorldModifier([items[3]], def.glowKey, uniform(2), uniform(lens), snow.matrix,
        undefined, undefined, undefined, { depths, weight: timed ? uniform(.5) : float(1) })],
    });
    for (const lang of ["WGSL", "GLSL"] as const) {
      const compile = (generator: AnySplatGenerator) => shaderBuilder(lang)(Fn(() => {
        const s = GpuSplats.splatOf(generator, uint(1));
        return vec4(s.get("center").add(s.get("rgb")), s.get("opacity"));
      })());
      const shader = compile(snow.object.generator);
      assert.equal(/\.index % 2048u .*\.index \/ 2048u/.test(shader), timed);
      assert.equal(shader, compile(expected));
      assert.notEqual(shader, compile(capture.object.generator));
    }
  });
}

test("uninstall restores the captured objects and removes effect entries", { timeout: 30_000 }, t => {
  const { layers, capture, sky, stored, lens } = swapFixture();
  const fx = createFx(def, def.glowKey);
  t.after(() => fx.dispose());
  fx.install(layers);
  fx.update(4, lens);
  assert.notEqual(capture.object, stored);
  assert.notEqual(sky.object, stored);
  assert.ok(layers[0].some(o => o.kind === "effect"));
  fx.uninstall(layers);
  assert.deepEqual(layers[0], [capture, sky]);
  assert.equal(capture.object, stored);
  assert.equal(sky.object, stored);
});

test("uninstall then install of a new def equals a fresh install", { timeout: 30_000 }, t => {
  const swapped = swapFixture(), fresh = swapFixture();
  const a = createFx(def, def.glowKey);
  t.after(() => a.dispose());
  a.install(swapped.layers);
  a.update(4, swapped.lens);
  a.uninstall(swapped.layers);
  const b = { ...def, items: [items[3]] };
  const draws = [swapped, fresh].map(({ layers, lens }) => {
    const fx = createFx(b, b.glowKey);
    t.after(() => fx.dispose());
    fx.install(layers);
    return (time: number) => {
      fx.update(time, lens);
      return layers[0].map(o => [o.kind, o.object.count, o.visible, o.kind !== "effect" && o.object === o.captured]);
    };
  });
  for (const time of [2, 4, 7]) assert.deepEqual(draws[0](time), draws[1](time));
});

test("a removed effect stops updating", { timeout: 30_000 }, t => {
  const { layers, capture, stored, lens } = swapFixture();
  const fx = createFx(def, def.glowKey);
  t.after(() => fx.dispose());
  const light = t.mock.fn();
  fx.install(layers);
  fx.bindLight(light);
  fx.uninstall(layers);
  fx.update(4, lens);
  assert.equal(capture.object, stored);
  assert.equal(light.mock.callCount(), 1);
});

test("an empty effect list after a swap leaves the capture as loaded", { timeout: 30_000 }, t => {
  const { layers, capture, sky, stored, lens } = swapFixture();
  const e = { layers, rtRef: new THREE.RenderTarget(32, 32) } as Engine;
  t.after(() => { e.effects?.dispose(); e.glow?.dispose(); e.rtRef.dispose(); });
  const pick = () => phone.pickCapture(e, new THREE.Vector3(0, 0, 2), new THREE.Vector3(0, 0, -1));
  const hit = pick();
  assert.ok(hit);
  for (const empty of [undefined, { ...def, items: [] }]) {
    phone.replaceEffects(e, def);
    e.effects!.update(4, lens);
    assert.notEqual(capture.object, stored);
    assert.equal(e.effectsGlow, def.glow);
    phone.replaceEffects(e, empty);
    assert.equal(e.effects, undefined);
    assert.equal(e.effectsGlow, 0);
    assert.equal(e.glow, undefined);
    assert.deepEqual(layers[0], [capture, sky]);
    assert.equal(capture.object, stored);
    assert.equal(sky.object, stored);
    assert.deepEqual(pick(), hit);
  }
});

test("swap retires fallback sort orders before freeing private generators", { timeout: 30_000 }, t => {
  const { layers, capture, stored, lens } = swapFixture();
  const dropOrders = t.mock.fn();
  const e = { layers, debugNoGlow: true, splats: { view: { dropOrders } } } as unknown as Engine;
  t.after(() => e.effects?.dispose());
  phone.replaceEffects(e, def);
  e.effects!.update(4, lens);
  const active = capture.object.generator;
  e.splats.collection = new SplatCollection(layers[0].map(o => o.object));
  const freed = new Set<object>();
  t.mock.method(SplatProjector, "dispose", (generator: object) => {
    assert.equal(dropOrders.mock.callCount(), 1);
    assert.ok(e.splats.collection === SplatCollection.EMPTY);
    freed.add(generator);
  });
  phone.replaceEffects(e, undefined);
  assert.ok(freed.has(active));
  assert.ok(!freed.has(stored.generator));
});

test("seeking reuses the modified capture and restores the original covariance reader while idle", () => {
  const data = new ArrayData({ count: 2 }).addBundle("capture", Splats.COV);
  // Reader selection only inspects bundle metadata. No texture is bound in this test.
  const arrays = data as unknown as GpuArrays;
  const matrix = new THREE.Matrix4().makeTranslation(3, 2, -1);
  const stored = SplatCollection.arrays(arrays, { matrixWorld: matrix });
  const capture: PlaceObject = { kind: "capture", place: 0, file: 0, visible: true, object: stored, data, arrays, matrix };
  const fx = createFx({ ...def, items: items.slice(0, 2) }, def.glowKey);
  fx.install([[capture]]);
  const lens = new THREE.Vector3();
  fx.update(4, lens);
  const active = capture.object;
  assert.notEqual(active.generator, stored.generator);
  assert.equal(active.data, stored.data);
  assert.equal(active.matrixWorld, stored.matrixWorld);
  fx.update(1, lens);
  assert.equal(capture.object, stored);
  fx.update(5, lens);
  assert.equal(capture.object, active);
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`all capture modifiers and procedural generators build to ${language}`, () => {
    const compile = shaderBuilder(language);
    const { vec3, vec4, uint, float, Fn, uniform } = TSL;
    const clock = uniform(0);
    const lens = uniform(new THREE.Vector3());
    const index = uniform(0, "uint");
    const matrix = new THREE.Matrix4().makeRotationX(0.4).scale(new THREE.Vector3(2, 2, 2));
    const splat = () => GpuSplats.Splat(vec3(1), vec3(0.01), vec4(0, 0, 0, 1), vec3(1), float(1), index);
    const fx = createFx(def, def.glowKey);
    const builds = [
      ...[...items.map(it => [it]), items].map(group => ({
        hashed: group.some(it => ["dissolve", "scan", "unroll"].includes(it.kind)),
        build: () => createWorldModifier(group, def.glowKey, clock, lens, matrix)(splat()),
      })),
      ...fx.extras.map(extra => ({ hashed: true, build: () => extra.object.generator.generateSplat!(uint(index)) })),
    ];
    for (const { hashed, build } of builds) {
      const shader = compile(Fn(() => {
        const s = build();
        return vec4(s.get("center").add(s.get("scales")).add(s.get("rgb")).add(s.get("quaternion").xyz), s.get("opacity"));
      })());
      assert.match(shader, language === "GLSL" ? /void main/ : /@fragment/);
      assert.doesNotMatch(shader, /undefined|NaN/);
      if (hashed) {
        assert.match(shader, /747796405u/);
        assert.match(shader, /2891336453u/);
        assert.match(shader, /277803737u/);
        assert.match(shader, />> 28u/);
        assert.match(shader, />> 22u/);
      }
    }
  });
}

test("PlayCanvas keeps the original night shader for zero or one light", { timeout: 5000 }, async t => {
  // Resolve the adapter's shared imports as they would be laid out in a generated project.
  const adapter = new URL("../../adapters/playcanvas/src/pc/fx-shader.ts", import.meta.url);
  const hook = registerHooks({ resolve(name, context, next) {
    if (context.parentURL === adapter.href && name.startsWith("../")) {
      return next(new URL("../src/" + name.slice(3), import.meta.url).href, context);
    }
    return next(name, context);
  } });
  t.after(() => hook.deregister());
  const { buildFxShader } = await import(adapter.href);
  const night: FxItem = { kind: "night", place: 0, t0: 1.2, fall: 1.6, tDawn: 6.5, rise: 1.4, stars: null, sky: null, pick: null };
  const pick = { rgb: [0.85, 0.35, 0.25], tol: 0.45, minY: 1.2, at: [-1.2, 2.5, 3.1], normal: null,
    half: 8, lit: [1, 0.5, 0.15], gain: 3, reach: 16 };
  const bounded = { ...pick, normal: [0.6, 0, -0.8], radius: 1.5 };
  const pair = { ...night, pick, morePicks: [{ ...bounded, gain: 4 }] };
  const shader = (...items: FxItem[]) => buildFxShader({ items, glowKey: 1.05, glow: 0.5 });
  const hash = (item: FxItem) => {
    const { decls, body } = shader(item);
    return createHash("sha256").update(decls + "\n" + body).digest("hex");
  };
  // Exact buildFxShader output at bf70ff4, including both capture and sky calls.
  assert.equal(hash(night), "a8b61510673febe758073049c0809625e5fd00f97282a25783b10007b882589f");
  assert.equal(hash({ ...night, pick }), "d7ee652f2481d2dba2542072cc5c2a062ddee08ea29fe0b98d1aaaa5cd1e89d1");
  assert.equal(hash({ ...night, pick: bounded }), "f2e7c526c2093c94331aa7754538fe1f565e389a88a7bfea66d0f4b123aaeec6");
  // The list shader stays as generated at 958d331. Both signatures can occur in one film.
  assert.equal(hash(pair), "2b24c6f457b95cb2c68ab85f9722dbc3e79e8a4041f59415129c0a334d1d9448");
  const { decls, body } = shader(night, pair);
  assert.equal(decls.match(/void fxNightSplat\(/g)?.length, 2);
  assert.equal(decls.match(/void fxNightStarSplat\(/g)?.length, 1);
  assert.match(body, /fxNightSplat\(t,/);
  assert.match(body, /fxNightSplat\(nightWeight,/);
});

test("fog validates every field, never wraps a reader, seeks and rejects unsupported films by line", { timeout: 30000 }, async t => {
  const { directorFixture, removeTempProject } = await import("../../review/test/helpers.mts");
  const { pathToFileURL } = await import("node:url");
  const { join } = await import("node:path");
  const { copyFileSync, mkdirSync } = await import("node:fs");
  const root = await directorFixture();
  t.after(() => removeTempProject(root));
  const load = (file: string) => import(pathToFileURL(join(root, file)).href);
  const { resolve, fxFor } = await load("src/fxState.ts");
  const cue = { kind: "fog", at: 1, clear: 7 };
  for (const [key, v] of Object.entries({ amount: -1, reach: 2001, low: 1.1, top: 0.29, drift: 3, halo: -1,
    grow: 0, clearS: -1, color: [0, -1, 0], clear: 0, density: 4, place: 22, at: null })) {
    assert.throws(() => resolve({ ...cue, [key]: v }, 4), new RegExp("EFFECTS\\[4\\].*" + key));
  }
  assert.throws(() => resolve({ ...cue, amount: 0, low: 0 }, 5), /EFFECTS\[5\].*amount.*low/);
  const item = resolve(cue, 0);
  assert.deepEqual([item.amount, item.reach, item.low, item.top, item.drift, item.halo, item.grow, item.clearS],
    [1, 60, 0.5, 1.8, 0.25, 0.3, 4, 4]);
  const description = { ...def, items: [item] };
  assert.deepEqual(modifiersFor(description, 0, 0), []);
  const fx = createFx(description, 2);
  t.after(() => fx.dispose());
  const sample = fx.weather!(3);
  assert.equal(sample?.weight, 0.5);
  assert.equal(fx.weather!(0), undefined);
  assert.equal(fx.weather!(11), undefined);
  assert.deepEqual(fx.weather!(3), sample);
  const { checkFx } = await load("scripts/fxRules.mts");
  const { PLACES } = await load("src/places.ts");
  const { RESOLVED_GFX } = await load("src/fxState.ts");
  const messages: string[] = [];
  const fitted = { id: "air", cues: [cue, { ...cue, at: 6 }], report: [] };
  const film = fxFor(fitted);
  PLACES.push(PLACES[0]);
  RESOLVED_GFX.fit = true;
  checkFx(film, (status: string, message: string) => { if (status === "FAIL") messages.push(message); });
  for (const word of ["overlap", "places", "fitted"]) assert.ok(messages.some(m => m.includes("effects[1]") && m.includes(word)), messages.join("\n"));
  mkdirSync(join(root, "src/pc"), { recursive: true });
  copyFileSync(new URL("../../adapters/playcanvas/src/pc/fx-shader.ts", import.meta.url), join(root, "src/pc/fx-shader.ts"));
  const pc = await load("src/pc/fx-shader.ts");
  assert.throws(() => pc.buildFxShader(description), /EFFECTS\[0\].*fog.*PlayCanvas/);
});

test("classic signs and ribbon routes block fog by line but leave other effects alone", { timeout: 20000 }, async t => {
  const { directorFixture, removeTempProject } = await import("../../review/test/helpers.mts");
  const { pathToFileURL } = await import("node:url");
  const { join } = await import("node:path");
  const root = await directorFixture();
  t.after(() => removeTempProject(root));
  const load = (file: string) => import(pathToFileURL(join(root, file)).href);
  const { checkFx } = await load("scripts/fxRules.mts");
  const { fxFor, RESOLVED_GFX } = await load("src/fxState.ts");
  const { needsFit } = await load("src/gfxDesign.ts");
  const report = (cues: unknown[]) => {
    const errors: string[] = [];
    checkFx(fxFor({ id: "check", cues, report: [] }), (level: string, message: string) => {
      if (level === "FAIL") errors.push(message);
    });
    return errors.join("\n");
  };
  for (const [kind, design] of [["sign", "classic"], ["route", "ribbon"]]) {
    RESOLVED_GFX.items = [{ kind, design, name: kind }];
    RESOLVED_GFX.fit = false;
    assert.equal(needsFit(RESOLVED_GFX), false);
    assert.doesNotMatch(report([]), /graphics.*Remove the fog/);
    assert.match(report([{ kind: "fog", at: 0 }]), /effects\[0\].*graphics.*Remove the fog or the graphics/i);
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`a grade builds to ${language}, writes only the color, and leaves no trace in a stack without one`, { timeout: 20000 }, () => {
    const compile = shaderBuilder(language);
    const { vec3, vec4, uint, float, Fn, uniform } = TSL;
    const clock = uniform(0), lens = uniform(new THREE.Vector3());
    const fields = ["center", "scales", "quaternion"] as const;
    const shaderOf = (stack: FxItem[], field: "rgb" | typeof fields[number]) => compile(Fn(() => {
      const s = createWorldModifier(stack, 2, clock, lens, new THREE.Matrix4())(
        GpuSplats.Splat(vec3(1), vec3(0.01), vec4(0, 0, 0, 1), vec3(0.4), float(1), uint(0)));
      return field === "rgb" ? vec4(s.get("rgb"), s.get("opacity")) : vec4(s.get(field), 1);
    })());
    // The first step of the grade's tone curve (0.067 - 1/8) appears in no other effect here.
    for (const stack of [[grade], [items[0], grade], [grade, items[3]]]) {
      const shader = shaderOf(stack, "rgb");
      assert.match(shader, /-0\.05(8|79999)/);
      assert.doesNotMatch(shader, /undefined|NaN/);
    }
    assert.doesNotMatch(shaderOf(items, "rgb"), /-0\.05(8|79999)/);
    // Position, size and turn stay as stored; the unroll shows that the pattern finds a write.
    const writes = (it: FxItem) => fields.filter(f => new RegExp(`\\.${f}\\s*=[^=]`).test(shaderOf([it], f)));
    assert.deepEqual(writes(items[4]), ["center", "scales", "quaternion"]);
    assert.deepEqual(writes(grade), []);
  });
}

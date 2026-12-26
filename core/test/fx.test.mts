import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { FxItem, FxDef } from "../src/track.ts";
import type { Engine, PlaceObject } from "../src/phone.ts";
import type { GpuArrays } from "@sparkjsdev/radix";

const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const THREE = await import("three/webgpu");
const { ArrayData, GpuSplats, SplatCollection, SplatProjector, Splats, TSL } = await import("@sparkjsdev/radix");
const { fxHashCpu, fxHashWordCpu } = await import("../src/fx.tsl.ts");
const { modifiersFor, createFx, createWorldModifier, spillOnCapture } = await import("../src/fxlib.ts");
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
  assert.deepEqual(modifiersFor(pair, 0, 0), pair.items);
  assert.deepEqual(modifiersFor(pair, 0, 1), [items[0]]);
  assert.deepEqual(modifiersFor(def, 0, 2), [items[0], items[3]]);
  assert.deepEqual(modifiersFor(pair, 1, 0), []);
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
  RESOLVED_GFX.items = [{ kind: "gather", name: "word", at: { u: 0, v: 0, y: 1 }, t0: 0 }];
  assert.doesNotMatch(report([{ kind: "fog", at: 0 }]), /graphics/);
  for (const [kind, design] of [["sign", "classic"], ["route", "ribbon"]]) {
    RESOLVED_GFX.items = [{ kind, design, name: kind }];
    RESOLVED_GFX.fit = false;
    assert.equal(needsFit(RESOLVED_GFX), false);
    assert.doesNotMatch(report([]), /graphics.*Remove the fog/);
    assert.match(report([{ kind: "fog", at: 0 }]), /effects\[0\].*graphics.*Remove the fog or the graphics/i);
  }
});

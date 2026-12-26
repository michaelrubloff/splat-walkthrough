import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { GpuArrays } from "@sparkjsdev/radix";
import type { GatherItem, GfxConfig, GfxItem, SignItem } from "../src/gfxPlan.ts";
import type { Engine, PlaceObject } from "../src/phone.ts";
import type { FrameInputs, FxDef } from "../src/track.ts";
import { evaluate, type Node as TestNode } from "./evaluateNode.ts";

const review = new URL("../../review/package.json", import.meta.url).href;
const stubs: Record<string, string> = {
  "./scene.json": JSON.stringify({ scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: { C: [1, 2], A: [0, 1], N: [-1, 0] } }),
  "./generated/floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "../package.json": '{"name":"test-film"}', "./generated/floors.json": "[]", "./generated/afdepth.json": '{"depth":[]}',
};
registerHooks({
  resolve(name, context, next) {
    if (name in stubs) return { url: "stub:" + name, shortCircuit: true };
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  },
  load: (url, context, next) => url.startsWith("stub:") ? { format: "json", source: stubs[url.slice(5)], shortCircuit: true } : next(url, context),
});
const THREE = await import("three/webgpu");
const { SplatCollection, SplatGenerator, Splats, TSL } = await import("@sparkjsdev/radix");
const { GFX } = await import("../src/gfxItems.ts");
const { formationItems } = await import("../src/fxState.ts");
const { createFx, modifiersFor } = await import("../src/fxlib.ts");
const { createFormations, progressNode, splatTable, withoutSplats } = await import("../src/formationDraw.ts");
const { FORMATION_BACK, formState, progress } = await import("../src/formation.ts");
const { needsFit, withoutFormations } = await import("../src/gfxDesign.ts");
const { buildGfx } = await import("../src/gfx.ts");
const { world } = await import("../src/gfxPlan.ts");
const { fxWindow, FX_NEVER } = await import("../src/track.ts");
const { replaceEffects } = await import("../src/phone.ts");
const { shaderBuilder } = await import("./shaderBuilder.mts");
const limit = { timeout: 30_000 };

const gather: GatherItem = { kind: "gather", name: "uptown", t0: 1, until: 6, at: { u: 2, v: 0, y: 1.8 }, faceToward: { u: 2, v: 5 },
  figure: { lines: ["UPTOWN"] }, w: 2.7, h: 0.5, source: { at: { u: 2, v: -1, y: 1 }, radius: 1.5 }, count: 40, seed: 7 };
const sign: SignItem = { kind: "sign", name: "gate", t0: 2, at: { u: 0, v: 0, y: 3 }, faceToward: { u: 0, v: 4 }, w: 2, h: 0.6, text: "Gate", hangTo: 3.4,
  fx: [{ kind: "ripple", at: 3 }] };
const look = { light: { exposure: 1, wb: [1, 1, 1] as const }, textured: false,
  fonts: { head: "Archivo", headWeight: 800, body: "Source Sans 3", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#ff7a29", ink: "#f2f2f2", inkDim: "#b8bec6" } };
const config = (...items: (GfxItem | GatherItem)[]) => ({ ...look, items }) as unknown as GfxConfig;
const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} is not ${b}`));

let load = 0;
const filmWith = async (...items: (GfxItem | GatherItem)[]) => {
  (GFX.items as unknown[]).push(...items);
  try {
    return await import(new URL(`../src/fxState.ts?film-${load++}`, import.meta.url).href) as typeof import("../src/fxState.ts");
  } finally { GFX.items.length = 0; }
};

test("a film without formations resolves to exactly the effects, windows and labels it had", limit, async () => {
  assert.deepEqual(formationItems(config()), []);
  assert.deepEqual(formationItems(config(sign)), []);
  const none = await filmWith(), signage = await filmWith(sign);
  assert.equal(none.FX, undefined);
  assert.equal(none.FX_CLOCK, false);
  assert.deepEqual([none.FX_WINDOWS, none.FX_LABELS], [[], []]);
  assert.deepEqual(signage.FX!.items.map(it => it.kind), ["ripple"]);
  assert.deepEqual(signage.FX_LABELS, ['graphic "gate" fx[0]']);
  assert.equal(signage.FX_WINDOWS.length, 1);
});

test("a formation follows the authored effects and companions, in the world and on the film's clock", limit, async () => {
  const film = await filmWith(gather, sign);
  assert.deepEqual(film.FX!.items.map(it => it.kind), ["ripple", "formation"], "indexes before it do not move");
  assert.deepEqual(film.FX_LABELS, ['graphic "gate" fx[0]', 'graphic "uptown"']);
  assert.equal(film.FX_CLOCK, true);
  assert.deepEqual([film.FX_WINDOWS[1].kind, film.FX_WINDOWS[1].from, film.FX_WINDOWS[1].to], ["formation", 1, 6 + FORMATION_BACK]);
  const [it] = formationItems(config(gather));
  near(it.center, world(2, 0, 1.8));
  near(it.source.center, world(2, -1, 1));
  assert.deepEqual([it.place, it.name, it.count, it.design, it.seed, it.source.radius], [0, "uptown", 40, "calmLift", 7, 1.5]);
  // the reader's right: across the way it faces, level
  const facing = world(2, 5, 0).map((v, i) => v - world(2, 0, 0)[i]);
  assert.ok(Math.abs(it.right[0] * facing[0] + it.right[2] * facing[2]) < 1e-9 && it.right[1] === 0);
  assert.ok(it.right[2] * facing[0] - it.right[0] * facing[2] < 0, "the reader's right, not their left");
  const stays = formationItems(config({ ...gather, until: undefined }))[0];
  assert.equal(stays.until, FX_NEVER);
  assert.deepEqual(fxWindow(stays), [1, FX_NEVER]);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(stays)));
  assert.equal(formationItems(config({ ...gather, count: undefined }))[0].count, 24_000);
  const seeds = ["a", "b"].map(name => formationItems(config({ ...gather, name, seed: undefined }))[0].seed);
  assert.notEqual(seeds[0], seeds[1]);
});

test("a formation the film cannot draw stops it, naming the piece", limit, () => {
  for (const [bad, why] of [
    [{ figure: { shape: "blob" } }, /arrow, heart, star, ring/], [{ design: "wobble" }, /calmLift/], [{ count: 120_001 }, /count/], [{ count: 1.5 }, /count/],
    [{ w: 0 }, /w must/], [{ h: Number.NaN }, /h must/], [{ source: undefined }, /source/], [{ source: { at: gather.at, radius: 0 } }, /source/],
    [{ until: 1 }, /until/], [{ faceToward: gather.at }, /faceToward/], [{ t0: undefined }, /t0/],
  ] as const) {
    assert.throws(() => formationItems(config({ ...gather, ...bad } as GatherItem)), (e: Error) => {
      assert.match(e.message, /graphic "uptown"/);
      assert.match(e.message, why);
      return true;
    });
  }
});

/** A scan of 400 splats: the first 200 within the gather's source, 20 of them too faint to use, the rest far away. */
function scan(leaves?: Uint32Array) {
  const data = Splats.make(400);
  const encode = Splats.encoder(data.bundles.extSplats), row = Splats.makeExtSplat();
  const [x, y, z] = world(2, -1, 1);
  const matrix = new THREE.Matrix4().compose(new THREE.Vector3(3, 1, -2), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1, 0)), new THREE.Vector3(2, 2, 2));
  const inverse = matrix.clone().invert();
  for (let i = 0; i < 400; i++) {
    const p = new THREE.Vector3(i < 200 ? x + (i % 20) / 20 - 0.5 : x + 9, y + 0.01 * (i % 7), z).applyMatrix4(inverse);
    Object.assign(row.center, { x: p.x, y: p.y, z: p.z });
    row.opacity = i < 20 ? 0.1 : 0.9;
    encode(i, row);
  }
  const arrays = data as unknown as GpuArrays;
  const object = SplatCollection.arrays(arrays, { matrixWorld: matrix });
  const capture: PlaceObject = { kind: "capture", place: 0, file: 0, visible: true, object, captured: object, data, arrays, matrix, leaves };
  return { capture, object, layers: [[capture]] as PlaceObject[][] };
}
/** Keep the lists a formation uploads, without a GPU. */
function stubUploads(t: import("node:test").TestContext) {
  const lists: Uint32Array[] = [];
  let freed = 0;
  t.mock.method(SplatGenerator, "indices", (_renderer: unknown, list: ArrayLike<number>) => {
    lists.push(Uint32Array.from(list));
    return { count: list.length, dispose: () => { freed++; } };
  });
  return { lists, freed: () => freed };
}
const renderer = {} as Engine["renderer"];
const def = (...items: FxDef["items"]): FxDef => ({ items, glow: 0, glowKey: 1.5 });
const box = (w: number, h: number) => ({ mask: new Uint8Array(w * h).fill(1), w, h });

test("a formation draws copies of its source's own splats, only in its window and only once its points are in", limit, t => {
  const { lists, freed } = stubUploads(t);
  const [it] = formationItems(config(gather));
  const { capture, object, layers } = scan();
  const formations = createFormations(renderer);
  const fx = createFx(def(it), 1.5, undefined, formations);
  t.after(() => fx.dispose());
  fx.install(layers);
  assert.equal(lists.length, 1);
  assert.equal(lists[0].length, 40);
  assert.ok(lists[0].every(i => i >= 20 && i < 200), "in the source and dense enough");
  const extra = layers[0].find(o => o.kind === "effect")!;
  assert.equal(extra.object.count, 40);
  assert.equal(extra.object.matrixWorld, capture.matrix);
  const lens = new THREE.Vector3(), shown = (t: number) => { fx.update(t, lens); return extra.visible; };
  assert.equal(shown(3), false, "no points yet");
  formations.fill(() => box(27, 5));
  assert.deepEqual([0, 1, 1.1, 5, 7, 6 + FORMATION_BACK, 20, 3].map(shown), [false, false, true, true, true, false, false, true]);
  shown(0.5);
  assert.equal(capture.object, object, "outside its window the scan is its own reader, untouched");
  formations.visible = false;
  assert.equal(shown(3), false);
  assert.deepEqual(modifiersFor(def(it), 0, 0), []);
  formations.dispose();
  assert.equal(freed(), 1);
});

test("the scan gives up the splats that fly while they are away, and only those", limit, t => {
  const { lists } = stubUploads(t);
  const [it] = formationItems(config(gather)), [whole] = formationItems(config({ ...gather, name: "copy", keep: true }));
  assert.deepEqual([Object.hasOwn(it, "keep"), whole.keep], [false, true]);
  const lens = new THREE.Vector3(), ripple = { kind: "ripple", place: 0, t0: 0, anchor: [0, 0, 0], speed: 1, amp: 0.1, wave: 1, life: 9 } satisfies FxDef["items"][number];
  for (const [items, wrapped] of [[[it], true], [[whole], false], [[ripple, it], true], [[it, { ...it, name: "two", t0: 3 }], true]] as const) {
    const { capture, object, layers } = scan(), formations = createFormations(renderer);
    const fx = createFx(def(...items), 1.5, undefined, formations);
    t.after(() => { fx.dispose(); formations.dispose(); });
    fx.install(layers);
    const at = (s: number) => { fx.update(s, lens); return capture.object; };
    const rippling = items[0].kind === "ripple";
    assert.equal(at(4) !== object, rippling, "nothing leaves before the points are in");
    const under = at(4);
    formations.fill(() => box(27, 5));
    assert.equal(at(4) !== under, wrapped);
    assert.equal(at(4), at(4), "one reader for a state, built once");
    assert.equal(at(5.5).count, object.count);
    if (items.length === 2 && !rippling) assert.notEqual(at(2), at(4), "each figure takes its own");
    assert.equal(at(20) === object, true, "home, the scan is its own reader again");
    formations.visible = false;
    assert.equal(at(4) !== object, rippling, "without the graphics the scan is whole");
    fx.uninstall(layers);
    assert.equal(capture.object, object);
  }
  const { data, width } = splatTable(9000, Uint32Array.from([0, 4095, 4096, 8999])).image as { data: Uint8Array; width: number };
  assert.deepEqual([[...data].flatMap((v, i) => v ? [i] : []), width], [[0, 4095, 4096, 8999], 4096]);
  assert.equal(new Set(lists[0]).size, lists[0].length);
});

test("a scan with levels of detail gives only its finest splats, and a thin source stops the film by name", limit, t => {
  const { lists } = stubUploads(t);
  const finest = Uint32Array.from({ length: 100 }, (_, k) => 2 * k);
  const [it] = formationItems(config(gather));
  const install = (item: typeof it, leaves?: Uint32Array) => {
    const { layers } = scan(leaves);
    const formations = createFormations(renderer);
    createFx(def(item), 1.5, undefined, formations).install(layers);
  };
  install(it, finest);
  assert.ok(lists[0].every(i => i % 2 === 0));
  assert.throws(() => install({ ...it, count: 181 }), /graphic "uptown": its source holds 180 splats and it needs 181/);
  assert.throws(() => createFx(def(it), 1.5).install(scan().layers), /formation/);
});

test("the shader's movement is the one Node computes, before, during, held and home", limit, () => {
  const { uniform, float } = TSL;
  for (const s of [-1, 0, 0.4, 1.3, 2.5, 5, 5.6, 7, 5 + FORMATION_BACK]) {
    const state = formState("calmLift", s, 5);
    for (const turn of [0, 0.31, 0.77, 1]) {
      const node = progressNode(uniform(state.out), uniform(state.back), float(turn)) as TestNode;
      assert.ok(Math.abs(evaluate(node, 0) - progress(state, turn)) < 1e-9, `s ${s}, turn ${turn}`);
    }
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`a formation builds to ${language}, alone and under the film's other effects`, limit, t => {
    stubUploads(t);
    const [it] = formationItems(config(gather));
    const night = { kind: "night", place: 0, t0: 0, fall: 1, tDawn: 9, rise: 1, pick: null, stars: null, sky: null } satisfies FxDef["items"][number];
    const { Fn, uint, uniform, vec4 } = TSL;
    const shaders = [def(it), def(night, it)].map(film => {
      const { layers } = scan();
      const fx = createFx(film, 1.5, undefined, createFormations(renderer));
      t.after(() => fx.dispose());
      fx.install(layers);
      const { generator } = layers[0].find(o => o.kind === "effect")!.object;
      return shaderBuilder(language)(Fn(() => {
        const s = generator.generateSplat!(uint(uniform(3, "uint")));
        return vec4(s.get("center").add(s.get("scales")).add(s.get("rgb")), s.get("opacity"));
      })());
    });
    for (const own of ["generateSplat", "generateCovSplat"] as const) { // the scan without them, in whichever form it is read
      const { object } = scan(), read = object.generator;
      const { generator } = withoutSplats({ ...object, generator: { bind: read.bind, [own]: read[own] } } as typeof object, [splatTable(400, Uint32Array.from([3])), splatTable(400, Uint32Array.from([5]))]);
      assert.deepEqual(Object.keys(generator).sort(), ["bind", own].sort());
      shaders.push(shaderBuilder(language)(Fn(() => {
        const s = generator[own]!(uint(uniform(3, "uint")));
        return vec4(s.get("center").add(s.get("rgb")), s.get("opacity"));
      })()));
    }
    for (const shader of shaders) {
      assert.match(shader, language === "WGSL" ? /@fragment/ : /void main/);
      assert.doesNotMatch(shader, /undefined|NaN/);
    }
    assert.ok(shaders[1].length > shaders[0].length, "night falls on the copies as on the scan");
  });
}

test("a live swap of the film's other effects keeps the points and the splats a formation has", limit, t => {
  const { lists } = stubUploads(t);
  const [it] = formationItems(config(gather));
  const { layers } = scan();
  const e = { layers, renderer, rtRef: new THREE.RenderTarget(8, 8) } as unknown as Engine;
  t.after(() => { e.effects?.dispose(); e.formations?.dispose(); e.rtRef.dispose(); });
  const ripple = { kind: "ripple", place: 0, t0: 0, anchor: [0, 0, 0], speed: 1, amp: 0.1, wave: 1, life: 1 } satisfies FxDef["items"][number];
  replaceEffects(e, def(it));
  let drawn = 0;
  e.formations!.fill(() => { drawn++; return box(27, 5); });
  const store = e.formations;
  replaceEffects(e, def(ripple, { ...it, t0: 2 }));
  assert.equal(e.formations, store);
  e.effects!.update(4, new THREE.Vector3());
  assert.deepEqual(layers[0].filter(o => o.kind === "effect").map(o => o.visible), [true]);
  assert.deepEqual([drawn, lists.length], [1, 1]);
  replaceEffects(e, undefined);
  assert.ok(layers[0].every(o => o.kind !== "effect"));
});

/** A page whose 2D canvas fills the pixels its text covers (`ink` false: a font that draws nothing). */
function fakePage(t: import("node:test").TestContext, ink = true) {
  const words: string[] = [];
  const createElement = () => {
    const canvas = { width: 0, height: 0, getContext: () => ctx };
    let inked = false;
    const ctx = {
      canvas, font: "", textAlign: "", textBaseline: "", fillStyle: "",
      measureText: (s: string) => ({ width: 60 * s.length, actualBoundingBoxAscent: 72, actualBoundingBoxDescent: 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 60 * s.length }),
      fillText: (s: string) => { words.push(s); inked = ink; },
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h).fill(inked ? 255 : 0) }),
    };
    return canvas;
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement,
    fonts: { forEach: (f: (face: object) => void) => ["Gfx Head", "Gfx Body"].forEach(family => f({ family, status: "loaded" })) } } });
  t.after(() => before ? Object.defineProperty(globalThis, "document", before) : Reflect.deleteProperty(globalThis, "document"));
  return words;
}

test("buildGfx draws a formation's words from the film's font into its points, and adds nothing to the scene for it", limit, async t => {
  stubUploads(t);
  const words = fakePage(t);
  const { layers } = scan();
  const e = { layers, renderer, scene: new THREE.Scene(), gpu: { backend: "webgpu" }, rtRef: new THREE.RenderTarget(8, 8) } as unknown as Engine;
  t.after(() => { e.effects?.dispose(); e.formations?.dispose(); e.rtRef.dispose(); });
  const cfg = config(gather);
  assert.equal(needsFit(cfg), false, "splats need no fitting layer");
  assert.equal(needsFit(config(gather, { ...sign, design: "enamel" })), true);
  replaceEffects(e, def(...formationItems(cfg)));
  const gfx = await buildGfx(e, cfg);
  assert.deepEqual(words, ["UPTOWN"]);
  assert.deepEqual([gfx.objects.length, e.scene.children.length], [0, 0]);
  gfx.update(3);
  const shown = () => { e.effects!.update(3, new THREE.Vector3()); return layers[0].find(o => o.kind === "effect")!.visible; };
  assert.equal(shown(), true);
  gfx.setVisible(false);
  assert.equal(shown(), false, "the graphics-off still leaves it out too");
  await assert.rejects(buildGfx({ ...e, gpu: { backend: "webgl2" } } as Engine, cfg), /graphic "uptown" \(gather\) needs WebGPU/);
});

test("the fog depth pass sees the gathered word and the scan giving up its splats", limit, async t => {
  stubUploads(t);
  fakePage(t);
  const { renderFrameTo } = await import("../src/phone.ts");
  const { WEATHER_METHOD } = await import("../src/weather.tsl.ts");
  const { layers, object } = scan(), cfg = config(gather);
  const scene = new THREE.Scene(), calls: string[] = [];
  const e = {
    layers, scene, gpu: { backend: "webgpu" }, hasGraphics: withoutFormations(cfg).items.length > 0,
    renderer: { setRenderTarget() {}, setClearColor() {}, getMRT() {}, setMRT() {},
      render(mesh: unknown) {
        if (mesh === e.weather?.quads[0]) calls.push("volume");
        if (mesh === e.weather?.quads[1]) calls.push("composite");
        if (mesh !== scene) return;
        calls.push(e.splats.method);
        const drawn = e.splats.collection.objects.map(o => o.object);
        assert.equal(drawn.length, 2);
        assert.notEqual(drawn[0], object);
        assert.equal(drawn[1], e.effects!.extras[0].object);
      } },
    splats: { method: "phone", collection: SplatCollection.EMPTY }, refCam: new THREE.PerspectiveCamera(),
    rtRef: new THREE.RenderTarget(32, 16), rtA: { width: 32, height: 16 }, clear: 0, cam: {},
    dof: { focus: {}, apertureTan: {} }, passA: { table: [], uniforms: { seed: {} }, quad: { render() { calls.push("sensor"); } } },
    passB: { uniforms: { wb: { value: new THREE.Vector3() }, gain: {}, noiseAmt: {}, sharpen: {}, seed: {} },
      quad: { render() { calls.push("ISP"); } } },
  } as unknown as Engine;
  t.after(() => { e.effects?.dispose(); e.formations?.dispose(); e.weather?.dispose(); e.rtRef.dispose(); });
  const film = def({ kind: "fog", place: 0, t0: 0, grow: 1, tClear: 6, clearS: 1, amount: 1, reach: 60,
    low: 0.5, top: 1.8, drift: 0, halo: 0.3, ground: 0, u: [1, 0] }, ...formationItems(cfg));
  assert.deepEqual(modifiersFor(film, 0, 0), []);
  replaceEffects(e, film);
  assert.equal(e.weatherProblem, undefined);
  const gfx = await buildGfx(e, cfg);
  gfx.update(3);
  await renderFrameTo(e, { frame: 90, t: 3, focus: 2, pupilMm: 2, pos: [0, 1, 0], quat: [0, 0, 0, 1] } as FrameInputs, "meter", null);
  assert.deepEqual(calls, [WEATHER_METHOD, "volume", "composite", "sensor", "ISP"]);
  assert.equal(e.splats.method, "phone");
});

test("a font that draws nothing stops the film, naming the piece", limit, async t => {
  stubUploads(t);
  fakePage(t, false);
  const { layers } = scan();
  const e = { layers, renderer, scene: new THREE.Scene(), gpu: { backend: "webgpu" }, rtRef: new THREE.RenderTarget(8, 8) } as unknown as Engine;
  t.after(() => { e.effects?.dispose(); e.formations?.dispose(); e.rtRef.dispose(); });
  replaceEffects(e, def(...formationItems(config(gather))));
  await assert.rejects(buildGfx(e, config(gather)), /graphic "uptown": nothing was drawn for its figure/);
});

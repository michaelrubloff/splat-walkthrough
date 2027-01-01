/// <reference path="../../review/src/page/project.d.ts" />
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { VersionDef } from "../src/compare.ts";
import type { FrameInputs, FxDef } from "../src/track.ts";

const a: VersionDef = { id: "film", label: "Film", background: { color: [1, 0.5, 0] } };
const b: VersionDef = { id: "night", label: "Night", background: { sky: { top: [1, 1, 1], low: [0, 0, 0] } },
  fx: { glowKey: 2, glow: 0.5, items: [
    { kind: "night", place: 0, t0: 3, fall: 1, tDawn: 8, rise: 1, pick: null, sky: null, stars: { count: 5, radius: 20 } },
  ] } };
const input = { frame: 0, t: 5, focus: 1, pos: [0, 0, 0], quat: [0, 0, 0, 1], pupilMm: 2, wb: [1, 1, 1] } as FrameInputs;
const cut = (at: number) => ({ kind: "swipe" as const, at });

async function setup(t: TestContext) {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  t.after(() => hook.deregister());
  const { createComparison } = await import("../src/compareDraw.ts");
  const { GpuArrays, SplatCollection } = await import("@sparkjsdev/radix");
  const THREE = await import("three/webgpu");
  const upload = t.mock.method(GpuArrays, "fromData", () => { throw Error("scan uploaded again"); });
  const arrays = { dispose: t.mock.fn() };
  const captured = { count: 1, generator: {} };
  const entry = Object.freeze({ kind: "capture", place: 1, file: 0, visible: true, arrays, data: {}, matrix: {}, leaves: {},
    captured, object: {} });
  const layers = [Object.freeze([{ kind: "effect" }]), Object.freeze([entry])];
  const calls: string[] = [];
  let target: unknown = null;
  const renderer = {
    autoClear: true, getRenderTarget: () => target, setRenderTarget(next: unknown) { target = next; }, clear() {}, setClearColor() {},
    render: () => { if (target === null) calls.push("cut"); }, getContext: () => ({ finish: () => calls.push("finish") }),
  };
  const views = new Map();
  const splats = { collection: SplatCollection.EMPTY, view: {}, viewFor(key: string, options: object) {
    assert.deepEqual(options, { collection: SplatCollection.EMPTY });
    const view = { ...options, key, dropOrders: t.mock.fn(), dispose: () => views.delete(key) };
    views.set(key, view);
    return view;
  } };
  const draws: Partial<Engine>[] = [];
  let fail = false;
  const e = { renderer, splats, layers, clear: 42, skyDay: {}, bgSky: {}, effects: {}, effectsGlow: 4, glow: {}, glowKey: 3,
    gpu: { backend: "webgpu" }, rtRef: new THREE.RenderTarget(32, 32), rtA: { width: 32, height: 32 }, cam: {},
    refCam: new THREE.PerspectiveCamera(), dof: { focus: {}, apertureTan: {} },
    passA: { table: [], uniforms: { seed: {} }, quad: { render() {} } },
    passB: { uniforms: { seed: {}, noiseAmt: {}, sharpen: {}, gain: {}, wb: { value: new THREE.Vector3() } },
      quad: { render() {
        draws.push({ ...e });
        calls.push((splats.view as { key: string }).key);
        if (fail && e.effects) throw Error("bad ISP");
      } } },
  } as unknown as Engine;
  t.after(() => e.rtRef.dispose());
  const before = { ...e }, original = splats.view;
  function restored() {
    for (const key of Object.keys(before) as (keyof Engine)[]) assert.equal(e[key], before[key], key);
    assert.equal(e.skyQuad, undefined);
    assert.equal(splats.view, original);
    assert.equal(splats.collection, SplatCollection.EMPTY);
    assert.equal(upload.mock.callCount() + arrays.dispose.mock.callCount(), 0);
    assert.deepEqual(layers, [[{ kind: "effect" }], [entry]]);
  }
  const make = (defs = [a, b]) => {
    const comparison = createComparison(e, defs);
    t.after(() => comparison.dispose());
    return comparison;
  };
  return { make, e, restored, calls, views, draws, entry, fail: (value: boolean) => { fail = value; } };
}

test("two versions share stored data and restore the engine after success and a failed second pass", { timeout: 30000 }, async t => {
  const { make, restored, calls, draws, entry, fail } = await setup(t);
  const original = structuredClone(b);
  const c = make();
  await c.draw(input, "final", cut(0.5));
  restored();
  assert.deepEqual(calls, ["compare-film", "compare-night", "cut", "finish"]);
  for (const draw of draws) {
    const copy = draw.layers![1][0];
    assert.notEqual(copy, entry);
    assert.equal(copy.object, entry.captured);
    for (const key of ["arrays", "data", "matrix", "leaves", "captured"] as const) {
      assert.equal((copy as unknown as typeof entry)[key], entry[key]);
    }
  }
  assert.deepEqual(draws.map(d => d.layers![0].length), [0, 1]);
  assert.deepEqual(draws.map(d => d.clear), [0xff8000, 0]);
  assert.ok(!draws[0].glow && !draws[0].bgSky && draws[1].glow && draws[1].bgSky);
  fail(true);
  await assert.rejects(c.draw(input, "final", cut(0.5)), /bad ISP/);
  restored();
  fail(false);
  await c.draw(input, "final", cut(0.5));
  assert.deepEqual(b, original);
  c.dispose();
  restored();
});

test("queued recuts draw only missing or stale sides, with one wait per picture", { timeout: 30000 }, async t => {
  const { make, calls } = await setup(t);
  const c = make();
  await Promise.all([c.draw(input, "final", cut(1)), c.recut(cut(0.5)), c.recut(cut(0.25))]);
  assert.deepEqual(calls.splice(0), ["compare-film", "cut", "finish", "compare-night", "cut", "finish", "cut", "finish"]);
  await c.draw({ ...input, frame: 1 }, "final", cut(0));
  await c.recut(cut(0.5));
  assert.deepEqual(calls, ["compare-night", "cut", "finish", "compare-film", "cut", "finish"]);
});

test("a film with a figure made of splats is compared without it, as without its other graphics", { timeout: 30000 }, async t => {
  const { make, draws } = await setup(t);
  const word = { kind: "formation", name: "Uptown word", place: 1, t0: 3, until: 9 } as unknown as FxDef["items"][number];
  const c = make([{ ...a, fx: { ...b.fx!, items: [word] } }, { ...b, fx: { ...b.fx!, items: [word, ...b.fx!.items] } }]);
  await c.draw(input, "final", cut(0.5));
  assert.equal(draws[0].effects, undefined);
  assert.equal(draws[1].effects!.extras.length, 1, "the night and its stars stay");
});

test("replace drops orders before private effects and keeps the other side", { timeout: 30000 }, async t => {
  const { make, calls, draws, views, restored } = await setup(t);
  const c = make([{ ...b, id: "a" }, b]);
  await c.draw(input, "final", cut(0.5));
  const left = t.mock.method(draws[0].effects!, "dispose");
  const view = views.get("compare-night");
  const dispose = draws[1].effects!.dispose;
  const right = t.mock.method(draws[1].effects!, "dispose", () => {
    assert.ok(view.dropOrders.mock.callCount());
    assert.equal(view.collection.objects.length, 0);
    dispose();
  });
  await c.replace(1, a);
  assert.equal(left.mock.callCount(), 0);
  assert.equal(right.mock.callCount(), 1);
  calls.length = 0;
  await c.recut(cut(0.5));
  assert.deepEqual(calls, ["compare-film", "cut", "finish"]);
  c.dispose();
  assert.equal(views.size, 0);
  assert.equal(left.mock.callCount(), 1);
  restored();
});

test("reject unsupported films and invalid pairs before mounting", { timeout: 30000 }, async t => {
  const { make, e, views } = await setup(t);
  assert.throws(() => make([a, b, a]), /two/i);
  assert.throws(() => make([a, a]), /different/i);
  assert.throws(() => make([{ ...b, fx: { ...b.fx!, items: [{ kind: "morph" } as never] } }]), /morph/i);
  e.portals = {} as never;
  assert.throws(() => make(), /portal/i);
  assert.equal(views.size, 0);
});

test("a failed version leaves absent fields absent and can be replaced while paused", { timeout: 30000 }, async t => {
  const { e, make, fail, calls } = await setup(t);
  delete e.skyDay;
  delete e.glowKey;
  delete e.splats.view;
  const c = make();
  fail(true);
  await assert.rejects(c.draw(input, "final", cut(0.5)), /bad ISP/);
  for (const key of ["skyDay", "glowKey", "skyQuad"]) assert.equal(Object.hasOwn(e, key), false, key);
  assert.equal(Object.hasOwn(e.splats, "view"), false);
  calls.length = 0;
  await c.replace(1, { ...a, id: b.id });
  await c.recut(cut(0.5));
  assert.deepEqual(calls, ["compare-night", "cut", "finish"]);
});

test("comparison draws the fog over the whole scan without the word", { timeout: 30000 }, async t => {
  const { e, make, draws, entry } = await setup(t);
  e.layers = [[{ ...e.layers[1][0], place: 0 }]];
  Object.assign(e.renderer, { getMRT() {}, setMRT() {} });
  const word = { kind: "formation", name: "Uptown", place: 0 } as FxDef["items"][number];
  const c = make([{ ...a, fx: { glow: 0, glowKey: 2, items: [
    { kind: "fog", place: 0, t0: 0, grow: 1, tClear: 9, clearS: 1, amount: 1, reach: 60, low: 0.5, top: 1.8,
      drift: 0, halo: 0.3, ground: 0, u: [1, 0] }, word,
  ] } }]);
  await c.draw(input, "final", cut(1));
  assert.ok(draws[0].weather);
  assert.equal(draws[0].layers![0][0].object, entry.captured);
  assert.equal(draws[0].effects!.extras.length, 0);
  assert.equal(draws[0].weatherProblem, undefined);
});

test("snow shelter requires and reads the mounted air map", {timeout:30000}, async t => {
  const { e, make } = await setup(t);
  const snow: VersionDef = { ...a, fx:{glowKey:1, glow:0, items:[{
    kind:"snow", place:0, t0:0, grow:1, tMelt:9, melt:1, fog:0, flakes:10, shelter:1, box:[1,1,1], ground:0
  }]} };
  assert.throws(()=>make([snow]), /shelter.*air map/);
  const { flatAir } = await import("../src/air.ts");
  const map = flatAir(0);
  const read = t.mock.fn(()=>[1]);
  Object.defineProperty(map,"open",{get:read});
  e.air = map;
  const c = make([snow]);
  assert.ok(read.mock.callCount()>0);
  await c.replace(0,a);
  await c.replace(0,snow);
  assert.equal(e.air,map);
});

test("a version with fog carries its own problem, and the shared fog targets go with the last foggy version", { timeout: 30000 }, async t => {
  const { e, make, draws, restored } = await setup(t);
  const fog: VersionDef = { id: "fog", label: "Fog", background: null, fx: { glowKey: 2, glow: 0, items: [
    { kind: "fog", place: 0, t0: 0, grow: 1, tClear: 1e9, clearS: 1, amount: 1, reach: 60, low: 0.5, top: 1.8,
      drift: 0, halo: 0.3, ground: 0, u: [1, 0] } ] } };
  const c = make([a, fog]);
  await c.draw(input, "final", cut(0.5));
  assert.equal(draws[0].weatherProblem, undefined);
  assert.match(draws[1].weatherProblem!, /EFFECTS\[0\].*places/, "refused fog leaves the plain picture");
  assert.equal(Object.hasOwn(e, "weatherProblem"), false);
  restored();
  const dispose = t.mock.fn();
  e.weather = { dispose } as unknown as Engine["weather"];
  e.air = {} as unknown as Engine["air"];
  await c.replace(0, { ...a, id: "other" });
  assert.equal(dispose.mock.callCount(), 0);
  assert.ok(e.air);
  await c.replace(1, b);
  assert.equal(dispose.mock.callCount(), 1);
  assert.equal(e.weather, undefined);
  assert.equal(e.air, undefined, "the next foggy version reads the map again");
  // Closing with a foggy version still showing frees them too.
  await c.replace(1, fog);
  e.weather = { dispose } as unknown as Engine["weather"];
  e.air = {} as unknown as Engine["air"];
  c.dispose();
  assert.equal(dispose.mock.callCount(), 2);
  assert.equal(e.weather, undefined);
  assert.equal(e.air, undefined);
});

/// <reference path="../../review/src/page/project.d.ts" />
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { dofRadius } from "../src/dof.ts";
import { PHONE, backendPlan, refTargetSize } from "../src/track.ts";
import { frameHFov } from "../src/shape.ts";
import type { Engine, EngineOptions } from "../src/phone.ts";
import type { FxDef } from "../src/track.ts";

const night: FxDef = { glowKey: 2, glow: 0.5, items: [
  { kind: "night", place: 0, t0: 3, fall: 1, tDawn: 8, rise: 1, pick: null, stars: { count: 5, radius: 20 },
    sky: { day: [[1, 1, 1], [1, 1, 1]], night: [[0, 0, 0], [0, 0, 0]] } },
] };

async function phoneModules() {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  try {
    return { phone: await import("../src/phone.ts"), THREE: await import("three/webgpu") };
  } finally {
    hook.deregister();
  }
}

test("replaceEffects refuses a morph item", { timeout: 30_000 }, async () => {
  const { phone } = await phoneModules();
  assert.throws(() => phone.replaceEffects({ layers: [[]] } as unknown as Engine, { ...night, items: [
    { kind: "morph", place: 0, to: 1, via: 0, t0: 1, dur: 1, mask: 1, style: 0, center: [0, 0, 0], radius: 2, softness: 1 },
  ] }), /replaceEffects cannot take a morph; remount/);
});

test("replaceEffects rebinds piece lights and respects debug flags and sky ownership", { timeout: 30_000 }, async t => {
  const { phone } = await phoneModules();
  const bindLights = t.mock.fn();
  const e = { layers: [[]], bindLights, debugNoGlow: true } as unknown as Engine;
  t.after(() => { e.effects?.dispose(); e.skyQuad?.dispose(); });
  phone.replaceEffects(e, night);
  assert.ok(e.effects);
  assert.equal(bindLights.mock.callCount(), 1);
  assert.equal(bindLights.mock.calls[0].arguments[0], e.effects);
  assert.equal(e.effectsGlow, 0);
  assert.equal(e.glow, undefined);
  const sky = e.skyQuad;
  assert.ok(sky);
  e.debugNoFx = true;
  phone.replaceEffects(e, night);
  assert.equal(e.effects, undefined);
  assert.equal(e.skyQuad, sky);
  assert.ok(e.skyDay);
  assert.equal(bindLights.mock.callCount(), 1);
});

test("a swap replaces bloom only for a new key and preserves a portal's bloom", { timeout: 30_000 }, async t => {
  const { phone, THREE } = await phoneModules();
  const e = { layers: [[]], rtRef: new THREE.RenderTarget(32, 32) } as unknown as Engine;
  t.after(() => { e.effects?.dispose(); e.skyQuad?.dispose(); e.glow?.dispose(); e.rtRef.dispose(); });
  phone.replaceEffects(e, night);
  const first = e.glow!;
  const dispose = t.mock.method(first, "dispose");
  phone.replaceEffects(e, { ...night, glow: 0.2 });
  assert.equal(e.glow, first);
  assert.equal(e.effectsGlow, 0.2);
  phone.replaceEffects(e, { ...night, glowKey: 3 });
  assert.notEqual(e.glow, first);
  assert.equal(dispose.mock.callCount(), 1);
  const ring = e.glow;
  e.film = { portals: [{}], look: { glow: 1, glowKey: 3 } } as Engine["film"];
  phone.replaceEffects(e, night);
  assert.equal(e.effectsGlow, 0);
  assert.equal(e.glow, ring);
  phone.replaceEffects(e, undefined);
  assert.equal(e.glow, ring);
});

test("resize rolls bloom back on failure and transfers ownership just once on success", { timeout: 30_000 }, async t => {
  const { phone, THREE } = await phoneModules();
  const { createRadixResize } = await import("../../review/src/page/radixResize.ts");
  const pass = () => ({ quad: { material: { dispose() {} } } });
  const e = { layers: [[]], rtRef: new THREE.RenderTarget(32, 32), rtA: new THREE.RenderTarget(32, 32),
    refCam: new THREE.PerspectiveCamera(), passA: pass(), passB: pass(), dof: {}, splats: { objectParams: {} },
    renderer: { setSize() {}, dispose() {}, getContext: () => ({
      getError: () => 0, NO_ERROR: 0, drawingBufferWidth: 64, drawingBufferHeight: 64,
    }) },
  } as unknown as Engine;
  const { rtRef, rtA } = e;
  e.release = () => { rtRef.dispose(); rtA.dispose(); };
  t.after(() => phone.disposeEngine(e));
  phone.replaceEffects(e, night);
  const original = e.glow!;
  const oldDispose = t.mock.method(original, "dispose");
  const optics = { refTargetSize, maxSplatRadius: () => 1, makeDof: () => ({}), createSensorPass: pass, createIspPass: pass };
  const resize = createRadixResize(e, optics as never, async () => {}, phone.syncEffectsGlow);
  t.after(() => resize.dispose());
  const film = { track: { camera: { ...PHONE, hFov: 64 }, fx: night } } as Parameters<typeof resize.resize>[1];
  const trialDispose = t.mock.fn();
  await assert.rejects(resize.resize([64, 64], film, film, false, async () => {
    const dispose = e.glow!.dispose;
    e.glow!.dispose = () => { trialDispose(); dispose(); };
    throw Error("bad draw");
  }), /bad draw/);
  assert.equal(e.glow, original);
  assert.equal(oldDispose.mock.callCount(), 0);
  assert.equal(trialDispose.mock.callCount(), 1);
  await resize.resize([64, 64], film, film, false);
  assert.equal(oldDispose.mock.callCount(), 1);
  const nextDispose = t.mock.method(e.glow!, "dispose");
  phone.replaceEffects(e, undefined);
  assert.equal(nextDispose.mock.callCount(), 1);
  resize.dispose();
  phone.disposeEngine(e);
  assert.equal(nextDispose.mock.callCount(), 1);
});

test("warmEffects waits for the draw and restores the target and MRT even on failure", { timeout: 30_000 }, async () => {
  const { phone, THREE } = await phoneModules();
  const saved = {}, ref = {}, split = {}, priorMrt = {};
  let target = saved, mrt = priorMrt;
  const times: number[] = [];
  const renderer = {
    autoClear: false, getRenderTarget: () => target, getActiveCubeFace: () => 2, getActiveMipmapLevel: () => 1,
    getMRT: () => mrt, setMRT: (next: object) => { mrt = next; },
    getClearColor: () => new THREE.Color(), getClearAlpha: () => 1, setClearColor() {},
    setRenderTarget(next: object, face: number, mip: number) {
      assert.ok(next);
      if (next === saved) assert.deepEqual([face, mip], [2, 1]);
      target = next;
    },
    render() {
      assert.equal(target, ref);
      assert.equal(mrt, split);
      assert.equal(renderer.autoClear, true);
      if (times.length === 2) throw Error("draw failed");
    },
    getContext: () => ({ finish() {} }),
  };
  let finishDraw!: () => void;
  const pending = new Promise<void>(resolve => { finishDraw = resolve; });
  const e = { pending, renderer, rtRef: ref, refCam: new THREE.PerspectiveCamera(), layers: [[]],
    effects: { update: (t: number) => times.push(t), sky: () => null },
    fit: { prepare: () => { mrt = split; } }, gpu: { backend: "webgpu" }, splats: { collection: { objects: [] } },
  } as unknown as Engine;
  const warm = phone.warmEffects(e, [2, 4]);
  finishDraw();
  assert.deepEqual(times, []);
  await assert.rejects(warm, /draw failed/);
  assert.deepEqual(times, [2, 4]);
  assert.equal(target, saved);
  assert.equal(mrt, priorMrt);
  assert.equal(renderer.autoClear, false);
});

test("createEngine takes preloaded tables without fetching", { timeout: 30_000 }, async t => {
  const review = new URL("../../review/package.json", import.meta.url).href;
  // Replace the GPU boundary only. The actual loader loop, readers and cleanup run.
  const hook = registerHooks({ resolve(name, context, next) {
    const mockGpu = name === "@sparkjsdev/radix" && context.parentURL?.endsWith("?preload");
    const resolved = next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
    if (!mockGpu) return resolved;
    const stub = `
      export * from "${resolved.url}";
      import { Object3D } from "three/webgpu";
      export const createRenderer = ({ canvas }) => canvas;
      export const GpuArrays = { fromData: (r, data) => { r.upload(data); return { ...data, dispose() {} }; } };
      export class SplatRenderer extends Object3D { viewFor() { return {}; } dispose() {} }
    `;
    return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
  } });
  t.after(() => hook.deregister());
  const phone: typeof import("../src/phone.ts") = await import(new URL("../src/phone.ts?preload", import.meta.url).href);
  const { Splats } = await import("@sparkjsdev/radix");
  const { Matrix4 } = await import("three/webgpu");
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected fetch"); });
  const upload = t.mock.fn();
  const renderer = { getContext: () => ({ getExtension: () => null, getParameter: () => "test" }),
    domElement: { style: {}, remove() {} }, setPixelRatio() {}, setSize() {}, dispose() {}, upload };
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { baseURI: "https://test.invalid/", createElement: () => renderer } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const urls = ["custom.ply", "assets/sky.ply", "assets/next.ply"];
  const names = ["scene.ply", "sky.ply", "next.ply"];
  const preloaded = new Map(urls.map((url, i) => [url, { name: names[i], stamp: String(i), data: Splats.make(1) }]));
  const e = await phone.createEngine({
    debug: { backend: "webgl2" }, host: { appendChild() {} }, cam: { ...PHONE, hFov: 64 }, width: 32, height: 32,
    plyUrl: urls[0], fileUrl: (file: string) => "assets/" + file, preloaded,
    stamps: Object.fromEntries(names.map((name, i) => [name, String(i)])),
    film: { portals: [], places: [names.slice(0, 2), names.slice(2)].map(files => ({ files, matrix: new Matrix4().elements })) },
  } as unknown as EngineOptions);
  t.after(() => phone.disposeEngine(e));
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(upload.mock.callCount(), 3);
  const tables = phone.takeTables(e);
  phone.disposeEngine(e);
  assert.equal(e.layers.length, 0);
  assert.deepEqual(tables, preloaded);
  for (const [url, table] of tables) assert.equal(table.data, preloaded.get(url)!.data);
});

// createEngine with a stand-in renderer and saved copies served from memory. The reader, the stage, Radix's own
// GpuArrays (for a staged scan) and the disposal are the real ones. A scan that goes the old way reaches `wholes`.
async function stagedRig(t: TestContext) {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const tag = "?staged" + Math.random();
  const hook = registerHooks({ resolve(name, context, next) {
    const ours = context.parentURL?.endsWith(tag);
    const resolved = next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
    if (ours && name === "@sparkjsdev/radix") {
      const stub = `
        export * from "${resolved.url}";
        import { Object3D } from "three/webgpu";
        export const createRenderer = ({ canvas }) => canvas ?? document.createElement();
        export const GpuArrays = { fromData: (r, data) => { r.whole(data); return { ...data, dispose() {} }; } };
        export class SplatRenderer extends Object3D {
          constructor({ objectParams, collection }) { super(); this.collection = collection; this.objectParams = { maxShDegree: 4, ...objectParams }; }
          viewFor() { return {}; } dispose() {}
        }
      `;
      return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
    }
    if (ours && name === "./plyStream.ts") {
      const stub = `
        export * from "${resolved.url}";
        import { openScanCache as open } from "${resolved.url}";
        export const openScanCache = (url, o) => open(url, { ...o, restMin: 300_000 });
      `;
      return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
    }
    return resolved;
  } });
  t.after(() => hook.deregister());
  const phone: typeof import("../src/phone.ts") = await import(new URL("../src/phone.ts" + tag, import.meta.url).href);
  const { Sh, Splats } = await import("@sparkjsdev/radix");
  const { encodeScanCache } = await import("../src/plyStream.ts");
  const { Matrix4 } = await import("three/webgpu");
  const wholes: number[] = [], writes: string[] = [];
  const submitted = t.mock.fn(async () => {});
  const device = { adapterInfo: { description: "stand-in" }, queue: {
    onSubmittedWorkDone: submitted, writeTexture: ({ texture }: { texture: { name: string } }) => { writes.push(texture.name); },
  } };
  const shared = { domElement: { style: {}, remove() {} }, setPixelRatio() {}, setSize() {}, dispose() {}, initTexture() {},
    whole: (data: { count: number }) => { wholes.push(data.count); },
    backend: { isWebGPUBackend: true, device, get: (texture: { name: string }) => ({ texture }) } };
  const renderers = {
    webgpu: { ...shared, getContext: () => ({ getConfiguration: () => ({ device }) }) },
    webgl2: { ...shared, getContext: () => ({ getExtension: () => null, getParameter: () => "test" }) },
  };
  let backend: keyof typeof renderers = "webgpu";
  const browser = Object.assign(Object.create(navigator), { gpu: {} });
  t.mock.getter(globalThis, "navigator", () => browser);
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { baseURI: "https://test.invalid/", createElement: () => renderers[backend] } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));

  const files = new Map<string, Uint8Array>(), restAt = new Map<string, number>();
  const table = (count: number, degree?: 1 | 2 | 3 | 4) => {
    const data = Splats.make(count);
    if (degree) Sh.add(data as never, "ext", degree);
    for (const bundle of Object.values(data.toTransferable().bundles)) for (const values of Object.values(bundle.channels)) values.fill(count);
    return data;
  };
  const save = (name: string, count: number, degree?: 1 | 2 | 3 | 4) => {
    const { manifest, parts } = encodeScanCache(table(count, degree), { stamp: "1", formatKey: "key" });
    const file = new Uint8Array(manifest.bytes);
    for (const part of parts) file.set(part.bytes, part.offset);
    files.set(name, file);
    restAt.set(name, manifest.bundles.extSh?.channels.extShA.offset ?? Infinity);
  };
  const requests: string[] = [], saved: string[] = [], signals: AbortSignal[] = [];
  const fault: { base?: boolean; hold?: Promise<void> } = {};
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("Range") ?? "");
    requests.push(url + " " + (range?.[0] ?? "whole"));
    if (!url.startsWith("cache/")) {
      const comments = url.endsWith("snow.ply") ? "comment snow_mm 0 1\n" : "";
      const header = "ply\nformat binary_little_endian 1.0\n" + comments + "element vertex 1\nproperty float x\nproperty float y\n" +
        "property float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n";
      return new Response(new Blob([header, new Uint8Array(15)]).stream());
    }
    const file = files.get(url.slice(6))!, [first, last] = [Number(range![1]), Number(range![2])];
    if (first >= restAt.get(url.slice(6))!) {
      signals.push(init.signal!);
      await fault.hold;
    } else if (fault.base && first > 12) return new Response(null, { status: 404 });
    init.signal?.throwIfAborted();
    return new Response(file.slice(first, last + 1), {
      status: 206, headers: { "Content-Range": `bytes ${first}-${last}/${file.length}` } });
  });
  const unhandled = t.mock.fn();
  process.on("unhandledRejection", unhandled);
  t.after(() => process.off("unhandledRejection", unhandled));
  const open = async (o: Partial<EngineOptions> = {}, places = [["scene.ply"]], on: keyof typeof renderers = "webgpu") => {
    backend = on;
    wholes.length = writes.length = requests.length = saved.length = signals.length = 0;
    const e = await phone.createEngine({
      host: { appendChild() {} }, cam: { ...PHONE, hFov: 64 }, width: 32, height: 32, plyUrl: "scene.ply",
      stamps: Object.fromEntries(places.flat().map(name => [name, "1"])),
      scanCache: { formatKey: "key", url: (name: string) => files.has(name) ? "cache/" + name : undefined,
        save: (name: string) => { saved.push(name); } },
      film: { portals: [], places: places.map(list => ({ files: list, matrix: new Matrix4().elements })) },
      ...o, ...(on === "webgl2" && { debug: { ...o.debug, backend: "webgl2" } }),
    } as unknown as EngineOptions);
    t.after(() => phone.disposeEngine(e));
    return e;
  };
  return { phone, open, save, table, fault, wholes, writes, requests, saved, signals, submitted, unhandled };
}
const finishStage = async (e: Engine) => {
  await e.stage!.loaded;
  while (!e.stage!.step());
};
const later = () => new Promise(resolve => setTimeout(resolve, 20));
function firstMatrix(engine: Engine) {
  const matrix = engine.layers[0][0].object.matrixWorld;
  assert.ok(matrix && typeof matrix !== "function");
  return matrix.toArray();
}

test("an added file follows the sky, shares the matrix and makes exactly one more request", { timeout: 30000 }, async t => {
  const rig = await stagedRig(t);
  const old = await rig.open({}, [["scene.ply", "sky.ply"]]);
  assert.deepEqual(old.layers[0].map(o => o.kind), ["capture", "sky"]);
  assert.deepEqual(rig.requests, ["scene.ply whole", "sky.ply whole"]);
  assert.equal(old.effects, undefined);
  const matrix = firstMatrix(old);
  for (const sky of [[], ["sky.ply"]]) {
    const files = ["scene.ply", ...sky, "snow.ply"];
    const e = await rig.open({ film: { places: [{ name: "first", files, matrix, added: ["snow.ply"] }],
      far: 200, extSplats: false, portals: [], look: null } });
    assert.deepEqual(e.layers[0].map(o => o.kind), ["capture", ...sky.map(() => "sky"), "added"]);
    assert.equal(e.layers[0].at(-1)!.object.matrixWorld, e.layers[0][0].object.matrixWorld);
    assert.deepEqual(rig.requests, files.map(f => f + " whole"));
    assert.equal(e.layers[0].at(-1)!.visible, true);
    const off = await rig.open({ film: e.film, debug: { noFx: true } });
    assert.equal(off.effects, undefined);
    assert.equal(off.layers[0].at(-1)!.visible, true);
    const counts = e.splats.collection.objects.map(o => o.object.count);
    assert.ok(counts.every(n => n > 0));
    assert.deepEqual(off.splats.collection.objects.map(o => o.object.count), counts);
    assert.equal(off.splats.collection.objects.length, files.length);
  }
});

test("meter follows only installed snow through a mid-film arrival and thaw", { timeout: 30000 }, async t => {
  const rig = await stagedRig(t);
  const fx = { glow: 0, glowKey: 1, items: [
    { kind: "snow" as const, place: 0, t0: 0, grow: 1, tMelt: 20, melt: 1, fog: .1, flakes: 5, box: [2, 4, 2], ground: 0 },
  ] };
  const debug = { noFx: true };
  const old = await rig.open({ debug, fx });
  assert.equal(old.effects, undefined);
  const matrix = firstMatrix(old);
  const e = await rig.open({ debug, film: { places: [{ name: "street", files: ["scene.ply", "sky.ply", "snow.ply"],
    matrix, added: ["snow.ply"] }], far: 200, extSplats: false, portals: [], look: null },
    fx: { ...fx, items: [...fx.items, { kind: "builtSnow", place: 0, t0: 200 / 30, grow: 2, tMelt: 12, melt: 2 }] } });
  const [capture, sky, snow] = e.layers[0];
  assert.equal(capture.kind, "capture");
  assert.equal(sky.kind, "sky");
  assert.equal(snow.kind, "added");
  assert.equal(e.layers[0].length, 3); // no flakes
  Object.assign(e.renderer, { setRenderTarget() {}, setClearColor() {}, clear() {}, render() {} });
  for (const pass of [e.passA, e.passB]) t.mock.method(pass.quad, "render", () => {});
  for (const [frame, phase] of [[0, "bare"], [200, "bare"], [230, "partial"], [300, "full"],
    [390, "partial"], [421, "bare"], [230, "partial"]] as const) {
    const input = { frame, t: frame / 30, pos: [0, 0, 0], quat: [0, 0, 0, 1], pupilMm: 2, focus: 1,
      qTab: new Array(4 * e.passA.table.length).fill(0) } as Parameters<typeof rig.phone.renderFrameTo>[1];
    await rig.phone.renderFrameTo(e, input, "meter", null);
    const drawn = e.splats.collection.objects;
    assert.equal(drawn.length, phase === "bare" ? 2 : 3);
    assert.equal(drawn[0].object, capture.captured);
    assert.equal(drawn[1].object, sky.captured);
    if (phase !== "bare") assert.equal(drawn[2].object === snow.captured, phase === "full");
  }
});

test("only a WebGPU open of a saved scan with SH and no fitted graphics is staged", { timeout: 30_000 }, async t => {
  const rig = await stagedRig(t);
  rig.save("scene.ply", 5000, 3);
  const plain = await rig.open();
  assert.ok(!("stage" in plain));
  assert.equal(plain.splats.objectParams.maxShDegree, 4);
  assert.deepEqual(rig.wholes, [5000]);
  const requests = [...rig.requests];
  const same = async (o: Partial<EngineOptions>, on?: "webgl2") => {
    const e = await rig.open(o, undefined, on);
    assert.ok(!("stage" in e));
    assert.deepEqual(rig.wholes, [5000]);
    assert.deepEqual(rig.writes, []);
    assert.equal(e.splats.objectParams.maxShDegree, 4);
  };
  await same({ baseFirst: true }, "webgl2");
  assert.deepEqual(rig.requests, requests);
  await same({ baseFirst: true, fit: true });
  assert.deepEqual(rig.requests, requests);
  await same({ baseFirst: true, preloaded: new Map([["scene.ply", { stamp: "1", data: rig.table(5000, 3) }]]) });
  assert.equal(rig.requests.length, 0);
  rig.save("scene.ply", 5000);
  await same({ baseFirst: true });
  assert.ok(rig.requests.length > 0 && rig.requests.every(r => r.startsWith("cache/")));
  const miss = await rig.open({ baseFirst: true }, [["next.ply"]]);
  assert.ok(!("stage" in miss));
  assert.deepEqual(rig.saved, ["next.ply"]);
});

for (const maxSh of [undefined, 1]) {
  test(`a staged scan draws without SH until its last slice, then at ${maxSh ?? "the default"} degree`, { timeout: 30_000 }, async t => {
    const rig = await stagedRig(t);
    rig.save("scene.ply", 5000, 3);
    let release!: () => void;
    rig.fault.hold = new Promise(resolve => { release = resolve; });
    const marks: string[] = [];
    const e = await rig.open({ baseFirst: true, onMark: name => marks.push(name), ...(maxSh && { debug: { maxSh } }) });
    assert.deepEqual(rig.wholes, []);
    assert.ok(rig.writes.length && !rig.writes.some(name => /Sh_/.test(name)));
    assert.equal(e.splats.objectParams.maxShDegree, 0);
    assert.equal(rig.submitted.mock.callCount(), 1);
    await later();
    assert.deepEqual(marks, ["base-read", "base-uploaded"]);
    assert.throws(() => e.stage!.step());
    release();
    await finishStage(e);
    assert.equal(e.splats.objectParams.maxShDegree, maxSh ?? 4);
    assert.ok(rig.writes.some(name => /Sh_/.test(name)));
    assert.deepEqual(marks, ["base-read", "base-uploaded", "rest-read"]);
  });
}

test("two places and a small sky share one stage and one switch", { timeout: 30_000 }, async t => {
  const rig = await stagedRig(t);
  rig.save("scene.ply", 5000, 3);
  rig.save("sky.ply", 10, 3);
  rig.save("next.ply", 9000, 2);
  const e = await rig.open({ baseFirst: true }, [["scene.ply", "sky.ply"], ["next.ply"]]);
  assert.deepEqual(rig.wholes, [10]);
  const [[scene, sky], [next]] = e.layers.map(layer => layer.map(o => "data" in o ? o.data : assert.fail()));
  assert.deepEqual([scene, sky, next].map(data => e.stage!.incomplete(data)), [true, false, true]);
  assert.deepEqual([...rig.phone.takeTables(e).keys()], ["sky.ply"]);
  await e.stage!.loaded;
  assert.equal(e.stage!.step(), false);
  assert.equal(e.splats.objectParams.maxShDegree, 0);
  assert.equal(rig.phone.takeTables(e).size, 1);
  while (!e.stage!.step());
  assert.equal(e.splats.objectParams.maxShDegree, 4);
  const tables = rig.phone.takeTables(e);
  assert.deepEqual([...tables.keys()], ["scene.ply", "sky.ply", "next.ply"]);
  assert.deepEqual(tables.get("scene.ply")!.data.toTransferable(), rig.table(5000, 3).toTransferable());
});

test("disposal while SH is being read stops the read quietly", { timeout: 30_000 }, async t => {
  const rig = await stagedRig(t);
  rig.save("scene.ply", 5000, 3);
  let release!: () => void;
  rig.fault.hold = new Promise(resolve => { release = resolve; });
  const e = await rig.open({ baseFirst: true, onMark() {} });
  assert.ok(rig.signals.length && rig.signals.every(s => !s.aborted));
  rig.phone.disposeEngine(e);
  assert.ok(rig.signals.every(s => s.aborted));
  release();
  await later();
  assert.equal(rig.unhandled.mock.callCount(), 0);
  await assert.rejects(e.stage!.loaded, { name: "AbortError" });
});

test("a broken base part decodes the scan and saves it again", { timeout: 30_000 }, async t => {
  const rig = await stagedRig(t);
  rig.save("scene.ply", 5000, 3);
  rig.fault.base = true;
  const e = await rig.open({ baseFirst: true });
  assert.ok(!("stage" in e));
  assert.deepEqual(rig.wholes, [1]);
  assert.deepEqual(rig.saved, ["scene.ply"]);
  assert.equal(rig.requests.at(-1), "scene.ply whole");
});

test("the engine opts into the second projection and reference attachment together", { timeout: 10000 }, async (t) => {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  t.after(() => hook.deregister());
  const { enginePlan } = await import("../src/phone.ts");
  for (const backend of ["webgl2", "webgpu"] as const) for (const fit of [undefined, false, true]) {
    assert.deepEqual(enginePlan({ fit } as Parameters<typeof enginePlan>[0], backend), fit && backend === "webgpu"
      ? { projection: "splat-walkthrough-phone-fit", colorTargets: 3 }
      : { projection: "splat-walkthrough-phone", colorTargets: 1 });
  }
});

test("depth of field keeps the focus band sharp", () => {
  assert.equal(dofRadius(2, 2, 0.02, 0.1), 0);
  assert.equal(dofRadius(4, 3, 0.02, 0.25), 0);
  assert.ok(Math.abs(dofRadius(4, 2, 0.02, 0.1) - 4 * Math.tan(0.01) * 0.4) < 1e-12);
  assert.equal(dofRadius(0, 2, 0.02, 0.1), 0);
  assert.equal(dofRadius(4, 2, 0, 0.1), 0);
});

test("each backend uses its own sort plan", () => {
  assert.equal(backendPlan({ backend: "webgpu", adapter: "", software: false }), "in-frame");
  assert.equal(backendPlan({ backend: "webgl2", adapter: "", software: false }), "exact-wait");
});

test("debug.backend requests the preserved WebGL2 canvas even when WebGPU is available", async (t) => {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  t.after(() => hook.deregister());
  const { createEngine } = await import("../src/phone.ts");
  const browser = Object.assign(Object.create(navigator), { gpu: {} });
  t.mock.getter(globalThis, "navigator", () => browser);
  const getContext = t.mock.fn(() => null);
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ getContext }) } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  await assert.rejects(createEngine({ debug: { backend: "webgl2" } } as Parameters<typeof createEngine>[0]),
    /WebGL2 context creation failed/);
  assert.deepEqual(getContext.mock.calls[0].arguments, ["webgl2", { preserveDrawingBuffer: true, antialias: false, alpha: true }]);
});

for (const [width, height] of [[1920, 1080], [1080, 1920], [3840, 2160]]) {
  test(`reference size matches the starter camera at ${width} x ${height}`, () => {
    const cam = { ...PHONE, hFov: frameHFov(64, width, height) };
    const x = Math.tan((cam.hFov / 2) * (Math.PI / 180));
    const y = x * height / width;
    const rx = Math.tan(Math.atan(x * (1 + 0.035 + 0.0011)) + 7 * Math.PI / 180);
    const ry = Math.tan(Math.atan(y * (1 + 0.035 * 0.4)) + 7 * Math.PI / 180);
    const pixels = width / (2 * x) * 1.3;
    assert.deepEqual(refTargetSize(cam, width, height), {
      refW: Math.round(2 * rx * pixels), refH: Math.round(2 * ry * pixels),
      refTan: [rx, ry], outTan: [x, y],
    });
  });
}

for (const kind of ["plain", "effects", "portal", "fit"]) {
  test(`renderFrame keeps the ${kind} pass order and renderFrameTo stops at its target`, { timeout: 30_000 }, async t => {
    const { phone, THREE } = await phoneModules();
    const calls: string[] = [];
    const mark = (name: string) => () => { calls.push(name); };
    const view = () => ({ collection: { objects: [] } });
    const near = view(), far = view();
    const renderer = {
      setRenderTarget: (target: { name: string } | null) => calls.push(target?.name ?? "canvas"),
      getContext: () => ({ finish: mark("finish") }), setClearColor() {}, clear: mark("clear"),
      getMRT: () => null, setMRT: mark("restore"), render: () => calls.push(Object.is(e.splats.view, far) ? "far" : "draw"),
    };
    const e = {
      renderer, rtRef: { name: "ref" }, rtA: { name: "sensor", width: 32, height: 32 }, cam: PHONE,
      refCam: new THREE.PerspectiveCamera(), dof: { focus: {}, apertureTan: {} },
      passA: { table: [], uniforms: { seed: {} }, quad: { render: mark("A") } },
      passB: { uniforms: { seed: {}, noiseAmt: {}, sharpen: {}, gain: {}, wb: { value: new THREE.Vector3() } },
        quad: { render: mark("B") } },
      layers: [[], []], gpu: { backend: "webgpu" }, splats: { collection: { objects: [] } },
      effects: kind === "effects" && { update: mark("fx"), sky: () => undefined },
      glow: kind === "effects" && mark("glow"),
      film: { portals: [{ from: 0, to: 1 }], places: [{}, {}] },
      portals: kind === "portal" ? { near, far, fx: { update: mark("portal") } } : undefined,
      fit: kind === "fit" ? { prepare: mark("prepare"), composite: mark("composite") } : undefined,
    } as unknown as Engine;
    const input = { focus: 1, frame: 1, pos: [0, 0, 0], quat: [0, 0, 0, 1], wb: [1, 1, 1],
      pupilMm: 2, t: 1, film: { place: 0, portal: 0, planeDist: 1, radius: 2 } } as Parameters<typeof phone.renderFrame>[1];
    const passes = kind === "fit" ? ["prepare", "draw", "restore", "composite"] :
      kind === "portal" ? ["portal", "clear", "far", "draw"] :
      kind === "effects" ? ["fx", "clear", "draw", "glow"] : ["clear", "draw"];
    const start = ["ref", ...passes, "sensor", "A"];
    await phone.renderFrame(e, input, "final");
    assert.deepEqual(calls.splice(0), [...start, "canvas", "B", "finish"]);
    const failed = phone.renderFrame(e, { ...input, focus: 0 }, "final");
    const next = phone.renderFrame(e, input, "final");
    await assert.rejects(failed, /focus/);
    await next;
    assert.deepEqual(calls.splice(0), [...start, "canvas", "B", "finish"]);
    if (kind !== "portal") {
      e.splats.view = near as never;
      Object.defineProperty(e.splats, "collection", { get() { throw Error("used the shared collection"); } });
    }
    await phone.renderFrameTo(e, input, "final", { name: "picture" } as never, 0);
    assert.deepEqual(calls, [...start, "picture", "B"]);
    assert.equal(e.dof.apertureTan.value, 0);
    assert.equal(e.pending, undefined);
    if (kind === "fit") {
      const capture = { count: 1, generator: {} }, snow = { count: 2, generator: {} };
      const seat = t.mock.fn((_place, source) => source);
      Object.assign(e, {
        layers: [[{ kind: "capture", visible: true, object: capture }, { kind: "added", visible: true, object: snow }]],
        paintSeat: { enabled: true, objectFor: seat },
      });
      await phone.renderFrameTo(e, input, "final", null);
      assert.deepEqual(seat.mock.calls.map(call => call.arguments[1]), [capture]);
    }
    await phone.finishFrame(e);
    assert.equal(calls.at(-1), "finish");
  });
}

test("a WebGL2 view without a collection keeps the shared collection and waits for its sort", { timeout: 30_000 }, async () => {
  const { phone, THREE } = await phoneModules();
  const log: string[] = [];
  const view = {
    async sort() { log.push("sort"); return "order"; },
    apply(order: string) { log.push(order); },
  };
  const splats = { collection: { objects: [{ object: {} }] }, view };
  const renderer = {
    getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget() {}, setClearColor() {}, clear() {}, render() { log.push("render"); },
    getContext: () => ({ finish() { log.push("finish"); } }),
  };
  const added = { kind: "added", visible: true, object: { count: 2, generator: {} } };
  const e = { renderer, clear: 0, dof: { apertureTan: { value: 1 } }, layers: [[added]],
    gpu: { backend: "webgl2" }, splats } as unknown as Engine;
  const camera = new THREE.PerspectiveCamera();
  await phone.drawPlace(e, camera);
  const shared = splats.collection;
  assert.equal(shared.objects.length, 0);
  assert.equal("collection" in view, false);
  await phone.drawPlace(e, camera);
  assert.equal(splats.collection, shared);
  assert.deepEqual(log, ["sort", "order", "render", "finish", "sort", "order", "render", "finish"]);
});

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import type { GfxConfig } from "../src/gfxPlan.ts";
import type { Engine, PlaceObject } from "../src/phone.ts";
import type { FilmState, FxDef } from "../src/track.ts";
import type { GpuArrays } from "@sparkjsdev/radix";

const review = new URL("../../review/package.json", import.meta.url).href;
registerHooks({ resolve(name, context, next) {
  if (name === "../gfxDesign.ts" && context.parentURL?.endsWith("/pc/fx-scope.ts")) {
    return next(new URL("../src/gfxDesign.ts", import.meta.url).href, context);
  }
  if (name === "./scene.json" || /^\.\/generated\/floors?\.json$/.test(name)) {
    return next(name, { ...context, parentURL: new URL("./test/fixtures/spark-minimal/src/room.ts", review).href });
  }
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const THREE = await import("three/webgpu");
const { float, mix, uniform, vec3 } = await import("three/tsl");
const { ArrayData, Splats, SplatCollection, SplatRenderer } = await import("@sparkjsdev/radix");
const limit = { timeout: 10000 };

test("buildGfx names the graphic that needs WebGPU after a WebGL2 fallback", limit, async () => {
  const { buildGfx } = await import("../src/gfx.ts");
  // debug.backend forces the same reported GPU backend as an automatic fallback.
  const debug = { backend: "webgl2" } as const;
  const engine = { gpu: { backend: debug.backend } } as Engine;
  for (const item of [{ kind: "arrow" }, { kind: "paint" }, { kind: "route", design: "lightPath" }, { kind: "label" }]) {
    const cfg = { fit: item.kind === "label", items: [{ ...item, name: "marker" }] } as GfxConfig;
    await assert.rejects(buildGfx(engine, cfg), {
      message: `graphic "marker" (${item.kind}) needs WebGPU; this browser fell back to WebGL2`,
    });
  }
});

test("PlayCanvas checks graphic scope even in a film without effects", limit, async () => {
  const { fxScope } = await import("../../adapters/playcanvas/src/pc/fx-scope.ts");
  const options = { dof: "off", width: 640, height: 360 };
  for (const kind of ["arrow", "paint", "route", "label"]) {
    const cfg = { fit: kind === "label", items: [{ kind, design: kind === "route" ? "lightPath" : undefined }] } as GfxConfig;
    assert.throws(() => fxScope(undefined, undefined, cfg, options), {
      message: `graphics kind ${kind} (and the fitting layer) needs the Radix engine in Remotion or HyperFrames`,
    });
  }
  const classic = { items: [{ kind: "route", design: "ribbon" }] } as GfxConfig;
  assert.doesNotThrow(() => fxScope(undefined, undefined, classic, options));
});

test("the film's ninth piece light names its piece, even when all lights are off", limit, async () => {
  const { setPieceLights } = await import("../src/fitShade.ts");
  const lights = Array.from({ length: 9 }, (_, i) => ({
    name: `marker-${i + 1}`, at: [0, 0, 0] as [number, number, number], color: [1, 0, 0], radius: 2, power: () => 0,
  }));
  const e = {} as Engine;
  assert.doesNotThrow(() => setPieceLights(e, lights.slice(0, 8), 3));
  assert.throws(() => setPieceLights(e, lights, 3), /marker-9/);
});

// Evaluate the small arithmetic subset in the actual TSL color expressions. This
// lets the CPU reference check their results without a browser or GPU readback.
type Expr = { value?: number | { toArray(): number[] }; node?: Expr; op?: string; method?: string; isCubeTextureNode?: boolean;
  aNode?: Expr; bNode?: Expr; cNode?: Expr };
function channel(e: Expr, i: number, distance = 0): number {
  const read = (n: Expr, j = i) => channel(n, j, distance);
  if (e.isCubeTextureNode) return 0; // black probe in the pre-lit surface fixture
  if (e.method === "length") return distance; // camera-to-surface distance in meters
  if (e.value !== undefined) return typeof e.value === "number" ? e.value : e.value.toArray()[i];
  if (e.node) return read(e.node); // scalar-to-vector conversion
  const a = read(e.aNode!);
  const b = e.bNode && read(e.bNode);
  switch (e.op ?? e.method) {
    case "*": return a * b!;
    case "+": return a + b!;
    case "/": return a / b!;
    case "min": return Math.min(a, b!);
    case "max": return Math.max(a, b!);
    case "oneMinus": return 1 - a;
    case "negate": return -a;
    case "exp": return Math.exp(a);
    case "mix": return a + (b! - a) * read(e.cNode!);
    case "dot": return [0, 1, 2].reduce((n, k) => n + read(e.aNode!, k) * read(e.bNode!, k), 0);
    default: throw new Error(`unexpected color expression ${e.op ?? e.method}`);
  }
}
const checkColor = (expr: Expr, expected: number[], distance = 0) => expected.forEach((v, i) =>
  assert.ok(Math.abs(channel(expr, i, distance) - v) < 1e-7, `channel ${i}: ${channel(expr, i, distance)} vs ${v}`));

// CPU twin of the capture's dark mix, with the Rec. 601 weights and raw tints.
const night = (rgb: number[], n: number) => {
  const lum = Math.min(1, 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]);
  return rgb.map((v, i) => v + n * (Math.min(1, lum * [0.1, 0.14, 0.3][i]
    + Math.min(v, 1) * [0.05, 0.06, 0.1][i]) - v));
};

test("probe samples follow capture nightfall and dawn, including mixing red into blue", limit, async () => {
  const { sceneLightAt } = await import("../src/fxMath.ts");
  const { nightColor } = await import("../src/fx.tsl.ts");
  const def: FxDef = { glow: 0, glowKey: 1, items: [
    { kind: "night", place: 0, t0: 2, fall: 2, tDawn: 8, rise: 2, sky: null, pick: null, stars: null },
  ] };
  const idle = sceneLightAt({ ...def, items: [] }, 3);
  assert.deepEqual(idle.cues, []);
  for (const [t, expected] of [[1.9, 0], [2.5, 0.15625], [3, 0.5], [5, 1], [9, 0.5], [11, 0], [3, 0.5]]) {
    const { cues } = sceneLightAt(def, t);
    assert.equal(cues[0].kind, "night");
    for (const rgb of [[1, 0, 0], [0.5, 0.5, 0.5], [0.2, 0.4, 0.9]]) {
      checkColor(nightColor(vec3(...rgb as [number, number, number]), float(cues[0].weight)), night(rgb, expected));
    }
  }
});

for (const language of ["WGSL", "GLSL"] as const) test(`pre-lit diffuse uses only measured light and follows capture cues in ${language}`, limit, async t => {
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { build } = shaderHarness(language);
  const color = [0.84, 0.67, 0.45], trim = [0.95, 0.9, 0.83], emissive = [0.12, 0.04, 0.01];
  const probe = new THREE.CubeTexture(), geometry = new THREE.PlaneGeometry();
  t.after(() => { probe.dispose(); geometry.dispose(); });
  for (const prelit of [false, true]) {
    const { material, setLight } = fittedMaterial({ color, prelit, trim, emissive, roughness: 1, metalness: 0 }, probe);
    t.after(() => material.dispose());
    const lightAt = (weight: number, snow: number) => setLight({ time: 0, cues: [
      { kind: "snow", weight: snow, fog: 0.12 }, { kind: "night", weight },
    ] });
    lightAt(0, 0);
    const builder = build(new THREE.Mesh(geometry, material), new THREE.PerspectiveCamera());
    // Three expands colorNode's Fn into a stack whose output is vec4(shaded RGB, opacity).
    const graph = (builder as unknown as { getNodeProperties(n: unknown): {
      outputNode: { outputNode: { nodes: Expr[]; traverse(fn: (n: InstanceType<typeof THREE.Node>) => void): void } };
    } }).getNodeProperties(material.colorNode).outputNode.outputNode;
    const directions = new Set<string>();
    graph.traverse(n => {
      if (n instanceof THREE.CubeTextureNode) {
        const uv = n.uvNode as { name?: string; method?: string };
        directions.add(uv.method ?? uv.name!);
      }
    });
    assert.deepEqual([...directions].sort(), prelit ? ["reflect"] : ["normalWorld", "reflect"]);
    assert.doesNotMatch(builder.fragmentShader, /NaN|undefined/);
    if (!prelit) continue;
    const distance = 6, lum = color[0] * 0.299 + color[1] * 0.587 + color[2] * 0.114;
    for (const [n, w] of [[0, 0], [0.5, 0], [1, 0], [0, 0.15], [0.75, 0.85], [0, 0]]) {
      lightAt(n, w);
      const haze = w * (1 - Math.exp(-distance * 0.12)), blend = Math.min(1, w * 4);
      const snowy = color.map((v, i) => {
        const cold = v + (lum * [0.86, 0.92, 1.05][i] - v) * w * 0.55;
        return v + blend * (cold + haze * ([0.8, 0.84, 0.9][i] - cold) - v);
      });
      const expected = night(snowy, n).map((v, i) => (v + emissive[i] * (1 - blend * haze)) * trim[i]);
      checkColor(graph.nodes[0], expected, distance);
    }
  }
});

test("snow haze follows capture fog at 2 and 10 meters during growth and melt", limit, async () => {
  const { sceneLightAt } = await import("../src/fxMath.ts");
  const { snowCold, snowHaze, snowHazeColor, snowSurfaceWeights } = await import("../src/fx.tsl.ts");
  const def: FxDef = { glow: 0, glowKey: 1, items: [
    { kind: "snow", place: 0, t0: 2, grow: 2, tMelt: 8, melt: 2, box: [2, 4, 2], ground: 0, flakes: 0, fog: 0.125 },
  ] };
  for (const [t, w] of [[0, 0], [2.5, 0.15625], [3, 0.5], [6, 1], [9, 0.5], [10, 0]]) {
    const [snow] = sceneLightAt(def, t).cues;
    assert.equal(snow.kind, "snow");
    for (const d of [2, 10]) {
      const weight = float(snow.weight), distance = float(d), fog = float(snow.fog);
      const h = w * (1 - Math.exp(-d * 0.125)), r = Math.min(1, w * 4);
      assert.ok(Math.abs(channel(snowHaze(weight, distance, fog), 0) - h) < 1e-7);
      const split = snowSurfaceWeights(weight, distance, fog);
      const base = vec3(1, 0, 0);
      const rgb = snowHazeColor(mix(base, snowCold(base, weight), split.cold), split.haze);
      checkColor(rgb, [1, 0, 0].map((v, i) => {
        const cold = v + (0.299 * [0.86, 0.92, 1.05][i] - v) * w * 0.55;
        return v + r * (cold + h * ([0.8, 0.84, 0.9][i] - cold) - v);
      }));
    }
  }
});

test("probe bakes six raw faces at the settled position and restores the caller on failure", limit, async () => {
  const { bakeProbe } = await import("../src/fitLight.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { renderer } = shaderHarness("WGSL");
  const scene = new THREE.Scene(), piece = new THREE.Mesh();
  const original = { generator: {}, count: 0 };
  const splats = Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY, method: "splat-walkthrough-phone-fit" });
  scene.add(splats, piece);
  const e = { renderer, scene, splats, gpu: { backend: "webgpu" }, refCam: new THREE.PerspectiveCamera(),
    layers: [[], [{ kind: "capture", captured: original, object: {}, visible: true }, { kind: "effect", visible: true }]],
    fit: {}, clear: 0, dof: { apertureTan: uniform(0.02) } } as unknown as Engine;
  const before = new THREE.CubeRenderTarget(16);
  renderer.setRenderTarget(before, 2, 1);
  renderer.clear = () => {};
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  const directions: number[][] = [], pos: [number, number, number] = [3, 2, -4];
  renderer.render = (_s, camera) => {
    const target = renderer.getRenderTarget()!;
    assert.equal(target.width, 64);
    assert.equal(renderer.getActiveCubeFace(), directions.length);
    assert.equal(renderer.getActiveMipmapLevel(), 0);
    assert.equal(target.texture.mipmapsAutoUpdate, directions.length === 5);
    assert.deepEqual(camera.getWorldPosition(new THREE.Vector3()).toArray(), pos);
    directions.push(camera.getWorldDirection(new THREE.Vector3()).toArray().map(v => Math.round(v) || 0));
    assert.equal(camera.layers.test(piece.layers), false);
    assert.equal(camera.layers.test(splats.layers), true);
    assert.equal(splats.collection.objects.length, 1);
    assert.equal(e.dof.apertureTan.value, 0);
    assert.equal(splats.collection.objects[0].object, original);
    assert.equal(splats.method, "splat-walkthrough-phone");
  };
  const probe = await bakeProbe(e, pos, 1);
  assert.deepEqual(directions, [[-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]);
  assert.equal(e.probeTargets?.size, 1);
  assert.equal([...e.probeTargets!][0].texture, probe);
  renderer.render = () => { throw new Error("face failed"); };
  await assert.rejects(bakeProbe(e, pos, 1, 8), /face failed/);
  assert.equal(e.probeTargets?.size, 1);
  assert.equal(renderer.getRenderTarget(), before);
  assert.equal(renderer.getActiveCubeFace(), 2);
  assert.equal(renderer.getActiveMipmapLevel(), 1);
  assert.equal(e.dof.apertureTan.value, 0.02);
  assert.equal(piece.visible, true);
  assert.equal(splats.method, "splat-walkthrough-phone-fit");
  for (const target of e.probeTargets!) target.dispose();
  before.dispose();
});

test("default graphics stay idle and fit follows the flag, kind or design", limit, async () => {
  const { needsFit } = await import("../src/gfxDesign.ts");
  const cfg = (items: unknown[], fit?: boolean) => ({ items, fit }) as GfxConfig;
  assert.equal(needsFit(cfg([])), false);
  assert.equal(needsFit(cfg([], true)), false);
  assert.equal(needsFit(cfg([{ kind: "label" }], true)), true);
  for (const kind of ["sign", "label", "dimension", "title", "route", "ticker"]) {
    assert.equal(needsFit(cfg([{ kind }])), false);
    assert.equal(needsFit(cfg([{ kind, design: kind === "route" ? "ribbon" : "classic" }])), false);
  }
  for (const kind of ["paint", "arrow"]) assert.equal(needsFit(cfg([{ kind }], false)), true);
  assert.equal(needsFit(cfg([{ kind: "route", design: "paintedLane" }], false)), true);
});

test("buildGfx lists valid designs before fitting or loading fonts", limit, async () => {
  const { buildGfx } = await import("../src/gfx.ts");
  for (const kind of ["sign", "label", "dimension", "title", "ticker", "route"]) {
    const config = { items: [{ kind, name: "marker", design: "typo" }] } as GfxConfig;
    const valid = kind === "route" ? "ribbon, chevronLane, lightPath, paintedLane" : "classic";
    await assert.rejects(buildGfx({ gpu: { backend: "webgl2" } } as Engine, config), {
      message: `graphic "marker": no design "typo" for ${kind}; try: ${valid}`,
    });
  }
});

test("piece and splat circle of confusion agree in reference pixels", limit, async () => {
  const { cocPx } = await import("../src/fitLayer.ts");
  const { dofBlurCpu } = await import("../src/phone.ts");
  for (const [depth, expected] of [[1, 19], [3, 0], [10, 6]]) {
    const args = [depth, 3, 0.01, 1000, 0.1] as const;
    assert.ok(Math.abs(dofBlurCpu(...args) - expected) < 1e-6);
    assert.ok(Math.abs(cocPx(...args) - dofBlurCpu(...args)) < 1e-6);
  }
});

test("both sides of a soft edge mix with wall splats, and a nearer splat covers the piece", limit, async () => {
  const { fitPixelCpu } = await import("../src/fitLayer.ts");
  // One channel of a white piece against a gray wall and a black background.
  for (const coverage of [0.16, 0.84]) {
    assert.equal(fitPixelCpu(coverage, 4, 1, 6, 0.25, 1, 0), coverage + (1 - coverage) * 0.25);
    assert.equal(fitPixelCpu(coverage, 4, 1, 2, 0.25, 1, 0), 0.25);
  }
  assert.equal(fitPixelCpu(0.5, 4, 1, 6, 0.25, 0.5, 0.125), 0.59375);
  assert.equal(fitPixelCpu(0, 0, 1, 6, 0.25, 0.5, 0.125), 0.1875);
});

test("the depth lookup stops at the blur footprint of visible solids", limit, async () => {
  const { pieceSearchLod, GFX_SOLID_LAYER } = await import("../src/fitLayer.ts");
  const scene = new THREE.Scene();
  const refCam = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
  const e = { scene, refCam, rtRef: new THREE.RenderTarget(2048, 1024),
    dof: { focalPx: 1000, radiusCapPx: 512, band: 0, focus: uniform(3), apertureTan: uniform(0.02) } } as Engine;
  const plate = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.1));
  plate.layers.set(GFX_SOLID_LAYER);
  plate.position.z = -6;
  const offscreen = plate.clone();
  offscreen.position.set(10, 0, -0.6);
  scene.add(plate, offscreen);
  scene.updateMatrixWorld();
  assert.equal(pieceSearchLod(e), 6); // about 10 px sigma, at most 64 px across the lookup
  plate.visible = false;
  assert.equal(pieceSearchLod(e), 0);
  plate.visible = true;
  e.dof.apertureTan.value = 0;
  assert.equal(pieceSearchLod(e), 0);
  e.rtRef.dispose();
});

async function frameHarness(t: TestContext, enabled: boolean) {
  const { createFitLayer } = await import("../src/fitLayer.ts");
  const { renderFrame } = await import("../src/phone.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { renderer } = shaderHarness("WGSL");
  const e = {
    renderer, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(),
    rtRef: new THREE.RenderTarget(64, 32, { count: enabled ? 3 : 1 }), rtA: new THREE.RenderTarget(32, 16),
    gpu: { backend: "webgpu" }, layers: [[]], splats: { collection: SplatCollection.EMPTY },
    dof: { focus: uniform(1), apertureTan: uniform(0), focalPx: 50, radiusCapPx: 64, band: 0.1 },
    cam: {}, clear: 0, bgSky: {},
    passA: { table: [], uniforms: { seed: uniform(0) }, quad: { render() {} } },
    passB: { uniforms: { gain: uniform(0), wb: uniform(new THREE.Vector3()), noiseAmt: uniform(0),
      sharpen: uniform(0), seed: uniform(0) }, quad: { render() {} } },
  } as unknown as Engine;
  const fit = e.fit = enabled ? createFitLayer(e) : undefined;
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  renderer.clear = renderer.render = () => {};
  t.after(() => {
    fit?.dispose();
    e.rtRef.dispose();
    e.rtA.dispose();
  });
  const draw = (frame: number, film?: FilmState) => renderFrame(e, { frame, film, focus: 3, pupilMm: 4,
    pos: [0, 0, 0], quat: [0, 0, 0, 1], qTab: [], ev: 0, wb: [1, 1, 1] }, "meter");
  return { e, fit, renderer, draw };
}

function frameCapture(place: number): Extract<PlaceObject, { kind: "capture" }> {
  const data = new ArrayData({ count: 2 }).addBundle("capture", Splats.COV);
  const arrays = data as unknown as GpuArrays;
  const matrix = new THREE.Matrix4();
  return { kind: "capture", visible: true, place, file: 0, data, arrays, matrix,
    object: SplatCollection.arrays(arrays, { matrixWorld: matrix }) };
}
const frameLight = { at: [0, 0, 0] as [number, number, number], color: [1, 0, 0], radius: 2, power: (t: number) => t };

test("a film containing only an unfitted ribbon keeps the original capture reader across seeks", limit, async t => {
  const { buildGfx } = await import("../src/gfx.ts");
  const { e, draw } = await frameHarness(t, true);
  const capture = frameCapture(0);
  e.layers = [[capture]];
  const previous = globalThis.document;
  Object.assign(globalThis, { document: { fonts: [
    { family: "Gfx Head", status: "loaded" }, { family: "Gfx Body", status: "loaded" },
  ] } });
  t.after(() => { globalThis.document = previous; });
  const gfx = await buildGfx(e, { items: [{ kind: "route", name: "ribbon", t0: 0, from: { u: 0, v: 0 },
    to: { u: 3, v: 0 }, h: [0], step: 1 }], fit: false, light: { exposure: 1, wb: [1, 1, 1] }, textured: false,
    fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
    colors: { plate: "#111111", accent: "#999999", ink: "#ffffff", inkDim: "#cccccc" } });
  assert.equal(e.paintSeat, undefined);
  for (const time of [3, 0, 3]) {
    gfx.update(time);
    await draw(time);
    assert.equal(e.splats.collection.objects[0].object, capture.object);
  }
});

test("nonemissive paint selects its capture seat on every seek and bypasses it when graphics are hidden", limit, async t => {
  const { e, draw } = await frameHarness(t, true);
  const capture = frameCapture(0), sky = { ...frameCapture(0), kind: "sky" as const, file: 1 };
  e.layers = [[capture, sky]];
  const seated = { ...capture.object };
  e.paintSeat = { enabled: true, objectFor(place, source) {
    assert.equal(place, 0);
    assert.equal(source, capture.object);
    return seated;
  }, dispose() {} };
  await draw(400);
  const collection = e.splats.collection;
  assert.equal(collection.objects[0].object, seated);
  assert.equal(collection.objects[1].object, sky.object);
  await draw(0);
  assert.equal(e.splats.collection, collection);
  e.paintSeat.enabled = false;
  await draw(400);
  assert.equal(e.splats.collection.objects[0].object, capture.object);
});

test("fitted frames keep the same readers at zero and full piece-light power", limit, async t => {
  const { setPieceLights } = await import("../src/fitShade.ts");
  const { e, draw } = await frameHarness(t, true);
  const capture = frameCapture(0);
  const sky = { ...frameCapture(0), kind: "sky" as const, file: 1 };
  e.layers = [[capture, sky]];
  await draw(0);
  const idle = e.splats.collection;
  assert.equal(idle.objects.length, 2);
  assert.equal(idle.objects[0].object, capture.object);
  assert.equal(idle.objects[1].object, sky.object);
  await draw(2);
  assert.equal(e.splats.collection, idle, "film with no paint or emitters keeps the original reader list");
  setPieceLights(e, [frameLight], 0);
  await draw(0);
  const collection = e.splats.collection;
  for (const time of [1, 0]) {
    setPieceLights(e, [frameLight], time);
    await draw(time);
    assert.equal(e.splats.collection, collection, "changing power rebuilt the reader list");
  }
  assert.notEqual(collection.objects[0].object.generator, capture.object.generator);
  assert.equal(collection.objects[1].object, sky.object);
});

test("fitted portal passes wrap the capture selected by objectFor", limit, async t => {
  const { setPieceLights } = await import("../src/fitShade.ts");
  const { e, draw } = await frameHarness(t, true);
  const captures = [frameCapture(0), frameCapture(1)];
  e.layers = captures.map(c => [c]);
  const matrix = new THREE.Matrix4().toArray();
  e.film = { places: ["near", "far"].map(name => ({ name, files: [], matrix })), portals: [
    { from: 0, to: 1, radius: 1, ground: 0, matrix, clock: { ignite: 0, openS: 1, close: 3, closeS: 1 } },
  ], look: null, far: 200, extSplats: true };
  const near = { collection: SplatCollection.EMPTY }, far = { collection: SplatCollection.EMPTY };
  const selected = captures.map(c => ({ ...c.object, data: { place: c.place } }));
  const seated = selected.map(source => ({ ...source }));
  const seat = t.mock.fn((place: number, source: typeof captures[number]["object"]) => {
    assert.equal(source, selected[place]);
    return seated[place];
  });
  e.paintSeat = { enabled: true, objectFor: seat, dispose() {} };
  const objectFor = t.mock.fn((entry: PlaceObject) => selected[entry.place]);
  e.portals = { near, far, fx: { update() {}, objectFor } } as unknown as Engine["portals"];
  setPieceLights(e, [frameLight], 1);
  await draw(1, { place: 0, portal: 0, planeDist: 2, radius: 1, t: 1 });
  assert.deepEqual(objectFor.mock.calls.map(call => call.arguments[0].place), [1, 0]);
  assert.deepEqual(seat.mock.calls.map(call => call.arguments[0]), [1, 0]);
  for (const [place, view] of [near, far].entries()) {
    const drawn = view.collection.objects[0].object;
    assert.equal(drawn.data, selected[place].data);
    assert.equal(drawn, e.pieceLights!.objects.get(seated[place]), "spill wraps the seated portal reader");
    assert.notEqual(drawn.generator, selected[place].generator);
  }
});

for (const enabled of [true, false]) test(`frame order and layer state with fit ${enabled ? "on" : "off"} on every seek`, limit, async t => {
  const { e, fit, renderer, draw } = await frameHarness(t, enabled);
  const events: string[] = [];
  const targets = new Map([[e.rtRef, "splats"]]);
  if (fit) {
    targets.set(fit.pieces, "pieces");
    targets.set(fit.reference, "reference");
  }
  const target = () => targets.get(renderer.getRenderTarget()!);
  renderer.clear = () => { events.push(`clear ${target()} ${renderer.getClearAlpha()}`); };
  e.skyQuad = Object.assign(() => { events.push(`sky ${target()}`); }, { dispose() {} });
  renderer.render = (obj, camera) => {
    if (enabled && target() === "splats") {
      assert.equal(renderer.autoClear, true);
      for (const name of ["output", "behind", "splatDepth"]) assert.equal(renderer.getMRT()?.getClearColor(name)?.a, 0);
      events.push("clear splats 0");
    } else assert.equal(renderer.autoClear, false);
    events.push(`${target() ?? renderer.getRenderTarget()!.texture.name} ${obj === e.scene ? camera.layers.mask : "quad"}`);
  };
  for (const frame of [0, 7, 0]) {
    events.length = 0;
    await draw(frame);
    assert.deepEqual(events, enabled ? ["clear pieces 0", "pieces 4", "pieceMoments quad", "blurredPiece quad",
      "clear splats 0", "splats 1", "clear reference 1", "sky reference", "reference quad", "reference 8"]
      : ["clear splats 1", "sky splats", "splats 1"]);
    assert.equal(renderer.getMRT(), null);
    assert.equal(e.refCam.layers.mask, 1);
    assert.equal(renderer.autoClear, true);
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`fit projection splits splats into three blended outputs; piece blur and composite build to ${language}`, limit, async () => {
    const { createFitLayer, setFitLayers } = await import("../src/fitLayer.ts");
    const { fitProjection } = await import("../src/phone.ts");
    const { shaderHarness } = await import("./shaderBuilder.mts");
    const { renderer, build } = shaderHarness(language);
    renderer.initTexture = () => {};
    const rtRef = new THREE.RenderTarget(64, 32, { type: THREE.HalfFloatType, count: 3 });
    const refCam = new THREE.PerspectiveCamera(60, 2, 0.1, 200);
    const scene = new THREE.Scene();
    const splats = new SplatRenderer({ renderer, method: fitProjection().name });
    const e = { renderer, rtRef, refCam, scene, splats, clear: 0, dof: { focus: uniform(3),
      apertureTan: uniform(0.01), band: 0.1, focalPx: 1000, radiusCapPx: 100 } } as Engine;
    const fit = createFitLayer(e);
    e.fit = fit;
    assert.equal(fit.depth, rtRef.textures[1]);
    assert.equal(fit.depth.name, "splatDepth");
    const draws: string[] = [];
    renderer.clear = () => {};
    renderer.render = (object, camera) => {
      if (object === scene) return;
      draws.push(build(object, camera).fragmentShader);
    };
    try {
      fit.prepare(e);
      assert.ok(renderer.getMRT()?.getBlendMode("splatDepth").blending === THREE.MaterialBlending);
      assert.equal(rtRef.textures[2].name, "behind");
      assert.equal(renderer.getMRT()?.getBlendMode("behind").blending, THREE.MaterialBlending);
      const { vertexShader, fragmentShader } = build(splats, refCam);
      assert.match(vertexShader, /vSplat_viewDepth/);
      assert.match(fragmentShader, /vSplat_viewDepth/);
      assert.match(fragmentShader, /vSplat_viewDepth\s*>=/);
      assert.match(fragmentShader, language === "WGSL" ? /@location\(\s*2\s*\)/ : /layout\s*\(\s*location\s*=\s*2/);
      renderer.setMRT(null);
      fit.composite(e);
      assert.equal(draws.length, 3);
      assert.match(draws[2], language === "WGSL" ? /frag_depth/ : /gl_FragDepth/);
      for (const shader of draws) {
        assert.match(shader, language === "WGSL" ? /textureLoad|textureSample/ : /texture(Lod|Grad|Fetch)?\(/);
        assert.doesNotMatch(shader, /undefined|NaN/);
      }
      const solid = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicNodeMaterial());
      const glass = new THREE.Mesh(solid.geometry, new THREE.MeshBasicNodeMaterial({ transparent: true }));
      setFitLayers({ ...e, fit: undefined }, [solid, glass]);
      assert.deepEqual([solid.layers.mask, glass.layers.mask, glass.material.opacityNode], [1, 1, null]);
      setFitLayers(e, [solid, glass]);
      assert.deepEqual([solid.layers.mask, glass.layers.mask, glass.material.depthWrite], [4, 8, false]);
      assert.match(build(glass, refCam).fragmentShader, /smoothstep\(\s*0\.0,\s*0\.05/);
    } finally {
      splats.dispose();
      rtRef.dispose();
      fit.dispose();
    }
  });
}

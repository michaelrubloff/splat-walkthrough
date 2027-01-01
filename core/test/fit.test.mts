import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import type { GfxConfig } from "../src/gfxPlan.ts";
import type { Grade, SceneLight } from "../src/fxMath.ts";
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
const { cubeTexture, float, mix, uniform, vec3, vec4 } = await import("three/tsl");
const { ArrayData, Splats, SplatCollection, SplatRenderer } = await import("@sparkjsdev/radix");
const limit = { timeout: 10000 };

test("buildGfx names the graphic that needs WebGPU after a WebGL2 fallback", limit, async () => {
  const { buildGfx } = await import("../src/gfx.ts");
  // debug.backend forces the same reported GPU backend as an automatic fallback.
  const debug = { backend: "webgl2" } as const;
  const engine = { gpu: { backend: debug.backend } } as Engine;
  for (const item of [{ kind: "arrow" }, { kind: "paint" }, { kind: "route", design: "lightPath" }, { kind: "label" },
    { kind: "neon" }, { kind: "neon", design: "ledFlex" }, { kind: "neon", design: "bareTube" },
    { kind: "board" }, { kind: "board", design: "splitFlap" }, { kind: "board", design: "discWall" },
    { kind: "blade" }, { kind: "blade", design: "lightbox" }, { kind: "blade", design: "wroughtIron" }, { kind: "blade", design: "edgeLit" },
    { kind: "pylon" }, { kind: "pylon", design: "parkTimber" }, { kind: "pylon", design: "glassSteel" }, { kind: "pylon", design: "digital" },
    { kind: "marquee" }, { kind: "marquee", design: "carnival" }, { kind: "marquee", design: "cagedIndustrial" },
    { kind: "screen" }, { kind: "screen", design: "bezel" }, { kind: "screen", design: "crtStack" },
    { kind: "festoon" }, { kind: "festoon", design: "opal" }, { kind: "lantern" }, { kind: "lantern", design: "paper" }]) {
    const cfg = { fit: item.kind === "label", items: [{ ...item, name: "marker" }] } as GfxConfig;
    await assert.rejects(buildGfx(engine, cfg), {
      message: `graphic "marker" (${item.kind}) needs WebGPU; this browser fell back to WebGL2`,
    });
  }
});

test("PlayCanvas checks graphic scope even in a film without effects", limit, async () => {
  const { fxScope } = await import("../../adapters/playcanvas/src/pc/fx-scope.ts");
  const options = { dof: "off", width: 640, height: 360 };
  for (const kind of ["arrow", "paint", "route", "label", "sign", "neon", "blade", "pylon", "ticker", "board", "marquee", "screen", "gather", "festoon", "lantern"]) {
    const design = kind === "route" ? "lightPath" : kind === "sign" ? "lightbox" : kind === "ticker" ? "fullColor" : undefined;
    const cfg = { fit: kind === "label", items: [{ kind, design }] } as GfxConfig;
    assert.throws(() => fxScope(undefined, undefined, cfg, options), {
      message: `graphics kind ${kind} (and the fitting layer) needs the Radix engine in Remotion or HyperFrames`,
    });
  }
  // a label of a fitted design needs the Radix engine too; the classic label does not
  const callout = { items: [{ kind: "label", design: "callout" }] } as GfxConfig;
  assert.throws(() => fxScope(undefined, undefined, callout, options), {
    message: "graphics kind label (and the fitting layer) needs the Radix engine in Remotion or HyperFrames",
  });
  const newsCrawl = { items: [{ kind: "ticker", design: "newsCrawl" }] } as GfxConfig;
  assert.throws(() => fxScope(undefined, undefined, newsCrawl, options), {
    message: "graphics kind ticker (and the fitting layer) needs the Radix engine in Remotion or HyperFrames",
  });
  const classic = { items: [{ kind: "route", design: "ribbon" }, { kind: "sign", design: "classic" }, { kind: "sign" },
    { kind: "label" }, { kind: "label", design: "classic" }, { kind: "ticker" }, { kind: "ticker", design: "classic" }] } as GfxConfig;
  assert.doesNotThrow(() => fxScope(undefined, undefined, classic, options));
  const snow = {items: [{kind:"snow", place:0, shelter:1}], glow:0, glowKey:1} as FxDef;
  assert.throws(() => fxScope(snow, undefined, classic, options), /shelter/);
  const added = { far: 200, extSplats: false, portals: [], look: null, places: [{
    name: "street", matrix: new THREE.Matrix4().toArray(), files: ["scene.ply", "snow.ply"], added: ["snow.ply"],
  }] };
  assert.throws(() => fxScope(undefined, added, classic, options), /added files.*snow\.ply.*builtSnow/);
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
type Expr = { value?: number | { toArray(): number[] }; node?: Expr; nodes?: Expr[]; op?: string; method?: string; isCubeTextureNode?: boolean;
  aNode?: Expr; bNode?: Expr; cNode?: Expr; components?: string; condNode?: Expr; ifNode?: Expr; elseNode?: Expr };
function channel(e: Expr, i: number, distance = 0, probe = 0): number {
  const read = (n: Expr, j = i) => channel(n, j, distance, probe);
  if (e.isCubeTextureNode) return probe;
  if (e.method === "length") return distance; // camera-to-surface distance in meters
  if (e.value !== undefined) return typeof e.value === "number" ? e.value : e.value.toArray()[i];
  if (e.condNode) return read(e.condNode, 0) ? read(e.ifNode!) : read(e.elseNode!); // select
  if (e.components) { // a swizzle: one component broadcast, or the i-th of several
    const c = e.components.length === 1 ? e.components : e.components[i];
    return read(e.node!, Math.max("xyzw".indexOf(c), "rgba".indexOf(c)));
  }
  if (e.nodes) return read(e.nodes[i], 0);
  if (e.node) return read(e.node); // scalar-to-vector conversion
  const a = read(e.aNode!);
  const b = e.bNode && read(e.bNode);
  switch (e.op ?? e.method) {
    case "*": return a * b!;
    case "+": return a + b!;
    case "-": return a - b!;
    case "<": return a < b! ? 1 : 0;
    case ">": return a > b! ? 1 : 0;
    case "&&": return a && b! ? 1 : 0;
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

const photo: Grade = { tone: [0.03, 0.21, 0.3, 0.42, 0.59, 0.66, 0.81, 0.88, 1], saturation: 0.75,
  shadows: [0.05, -0.01, -0.02], mids: [-0.01, 0.02, -0.07], highlights: [0, 0, 0], amount: 0.7 };

// The frozen project uses its own versions of the engine modules. Exercise
// its public material contract at runtime without merging the two projects.
const frozenFit = new URL("../../review/test/fixtures/director-room/src/fitLight.ts", import.meta.url);
for (const engine of ["core", "director-room"] as const)
for (const language of ["WGSL", "GLSL"] as const) test(`${engine} fitted surfaces use the scan's grade once, keeping emission separate in ${language}`, limit, async t => {
  const { fittedMaterial }: Pick<typeof import("../src/fitLight.ts"), "fittedMaterial"> =
    engine === "core" ? await import("../src/fitLight.ts") : await import(frozenFit.href);
  assert.equal(typeof fittedMaterial, "function");
  const { gradeColor } = await import("../src/fxMath.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { build } = shaderHarness(language);
  const probe = new THREE.CubeTexture(), geometry = new THREE.PlaneGeometry();
  t.after(() => { probe.dispose(); geometry.dispose(); });
  const color: [number, number, number] = [0.71, 0.39, 0.24], emissive = [0.18, 0.09, 0.03];
  const readSurface = (material: InstanceType<typeof THREE.MeshBasicNodeMaterial>) => {
    const shader = build(new THREE.Mesh(geometry, material), new THREE.PerspectiveCamera());
    assert.doesNotMatch(shader.fragmentShader, /NaN|undefined/);
    return (shader as unknown as { getNodeProperties(n: unknown): { outputNode: { outputNode: { nodes: Expr[] } } } })
      .getNodeProperties(material.colorNode).outputNode.outputNode.nodes[0];
  };
  {
    const paint: typeof color = [0.8, 0.05, 0.05];
    const { material, setLight } = fittedMaterial({ color: paint, roughness: 1, metalness: 0, prelit: false }, probe);
    t.after(() => material.dispose());
    const half: Grade = { tone: [0,.0625,.125,.1875,.25,.3125,.375,.4375,.5], saturation: 1,
      shadows: [0,0,0], mids: [0,0,0], highlights: [0,0,0], amount: 1 };
    setLight({ time: 2, cues: [{kind:"grade", grade:half, weight:1}, {kind:"night", weight:1}] });
    const graph = readSurface(material);
    const white = night([1,1,1], 1), graded = night(gradeColor(paint, half, 1), 1);
    const expected = paint.map((v,i) => white[i]*v + graded[i] - night(paint,1)[i]);
    assert.ok(expected[0] > 0 && expected[1] < 0 && expected[2] < 0);
    expected.forEach((v,i) => assert.ok(Math.abs(channel(graph,i,0,1) - Math.max(0,v)) < 1e-7));
  }
  for (const haloOnly of [true, false]) {
    const lamp = [1.45, 1, 0.4];
    const { material, setLight } = fittedMaterial({ color, roughness: 1, metalness: 0, emissive: lamp, haloOnly }, probe);
    t.after(() => material.dispose());
    setLight({ time: 0, cues: [{ kind: "grade", grade: photo, weight: 1 }] });
    const reflected = gradeColor([0, 0, 0], photo, 1);
    checkColor(readSurface(material), haloOnly ? lamp : [1.45, 1, 0.4 + reflected[2]]);
  }
  for (const prelit of [true, false]) {
    const { material, setLight } = fittedMaterial({ color, prelit, roughness: 1, metalness: 0, emissive }, probe);
    t.after(() => material.dispose());
    const render = () => readSurface(material);
    const base: typeof color = prelit ? color : [0, 0, 0]; // the test probe is black
    const apply = (weight: number, grade = photo) => setLight({ time: 0, cues: [{ kind: "grade", grade, weight }] });
    const lit = (rgb: number[]) => rgb.map((v, i) => v + emissive[i]);
    apply(0);
    const node = material.colorNode, graph = render();
    for (const weight of [0, 0.5, 1, 0.5, 0]) {
      apply(weight);
      assert.equal(material.colorNode, node);
      checkColor(graph, lit(gradeColor(base, photo, weight)));
    }
    const edited = { ...photo, amount: 0.35 };
    apply(1, edited);
    assert.notEqual(material.colorNode, node);
    checkColor(render(), lit(gradeColor(base, edited, 1)));
    setLight({ time: 2, cues: [] });
    checkColor(render(), lit(base));
    const evening: SceneLight["cues"][number] = { kind: "night", weight: 0.7 };
    const match: SceneLight["cues"][number] = { kind: "grade", grade: photo, weight: 1 };
    setLight({ time: 2, cues: [evening, match] });
    checkColor(render(), lit(gradeColor(night(base, evening.weight) as typeof color, photo, 1)));
    setLight({ time: 2, cues: [match, evening] });
    checkColor(render(), lit(night(gradeColor(base, photo, 1), evening.weight)));
    const snow = { kind: "snow" as const, weight: 1, fog: 0.05 };
    setLight({ time: 3, cues: [snow, match] });
    const distance = 4, transmission = Math.exp(-distance * snow.fog);
    const lum = base[0] * 0.299 + base[1] * 0.587 + base[2] * 0.114;
    const snowy = base.map((v, i) => transmission * (v + (lum * [0.86, 0.92, 1.05][i] - v) * 0.55)
      + (1 - transmission) * [0.8, 0.84, 0.9][i]) as typeof color;
    checkColor(render(), gradeColor(snowy, photo, 1).map((v, i) => v + transmission * emissive[i]), distance);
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
    const valid = kind === "route" ? "ribbon, chevronLane, lightPath, paintedLane" : kind === "sign" ? "classic, lightbox, enamel" : kind === "label" ? "classic, callout, placard" : kind === "ticker" ? "classic, fullColor, newsCrawl" : "classic";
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

test("the composite spares the piece lights the frame's passes lit the scan with, and only those", limit, async t => {
  const { setPieceLights } = await import("../src/fitShade.ts");
  const { e, fit, draw } = await frameHarness(t, true);
  const composite = t.mock.method(fit!, "composite");
  const capture = frameCapture(0), sky = { ...frameCapture(0), kind: "sky" as const, file: 1 };
  const lit = () => composite.mock.calls.at(-1)!.arguments[2];
  e.layers = [[capture, sky]];
  await draw(1);
  assert.equal(lit(), undefined, "no piece lights");
  setPieceLights(e, [frameLight], 1);
  await draw(1);
  assert.equal(lit(), e.pieceLights);
  e.debugNoSpill = true;
  await draw(1);
  assert.equal(lit(), undefined, "the debug option noSpill draws neither");
  e.debugNoSpill = false;
  e.layers = [[sky]];
  await draw(1);
  assert.equal(lit(), undefined, "no capture took the light");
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
      // With piece lights the composite's shade spares their light: its own shader, built once for the film's lights;
      // without them (or with none lit), the plain composite.
      const { setPieceLights } = await import("../src/fitShade.ts");
      setPieceLights(e, [{ name: "lit", at: [0, 1, -2], span: [0.5, 0, 0], color: [1, 0.8, 0.6], radius: 2, power: () => 1 }], 0);
      fit.composite(e, undefined, e.pieceLights);
      fit.composite(e, undefined, e.pieceLights);
      fit.composite(e);
      fit.composite(e, undefined, { slots: [], objects: new WeakMap() });
      assert.equal(draws.length, 7);
      assert.notEqual(draws[3], draws[2]);
      assert.deepEqual([draws[4], draws[5], draws[6]], [draws[3], draws[2], draws[2]]);
      assert.match(draws[3], language === "WGSL" ? /frag_depth/ : /gl_FragDepth/);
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

// ---- calibrated light: the probe's irradiance and the scan's whites ----
type V3 = [number, number, number];
const lum709 = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const SIX: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** Six RGBA faces in readback order: rows from the first in memory, four floats a texel. */
function cubeFaces(size: number, texel: (face: number, row: number, col: number) => number[]) {
  return Array.from({ length: 6 }, (_, face) => {
    const data = new Float32Array(size * size * 4);
    for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) data.set(texel(face, row, col), (row * size + col) * 4);
    return data;
  });
}
// On the four side faces, the first half of the rows looks above the horizon. Face 2 looks up and face 3 down.
const above = (face: number, row: number, size: number) => face === 2 || (face !== 3 && row < size / 2);

test("irradiance of a uniform cube of value 1 is 1 in six directions", limit, async () => {
  const { evalIrradiance, irradianceSH } = await import("../src/fitLight.ts");
  for (const size of [4, 16]) {
    const sh = irradianceSH(cubeFaces(size, () => [1, 1, 1, 1]), size, [0, 0, 0]);
    assert.equal(sh.length, 27);
    for (const n of SIX) for (const v of evalIrradiance(sh, n)) assert.ok(Math.abs(v - 1) < 1e-3, `${n}: ${v}`);
  }
});

test("a cube lit only from above lights up-facing surfaces and leaves down-facing ones dark", limit, async () => {
  const { evalIrradiance, irradianceSH } = await import("../src/fitLight.ts");
  const size = 16;
  const sh = irradianceSH(cubeFaces(size, (f, row) => above(f, row, size) ? [1, 1, 1, 1] : [0, 0, 0, 1]), size, [0, 0, 0]);
  for (const v of evalIrradiance(sh, [0, 1, 0])) assert.ok(v > 0.9, `up ${v}`);
  for (const v of evalIrradiance(sh, [0, -1, 0])) assert.ok(v < 0.05, `down ${v}`);
  for (const v of evalIrradiance(sh, [1, 0, 0])) assert.ok(Math.abs(v - 0.5) < 0.02, `side ${v}`);
});

test("empty texels above the horizon take the sky; empty ones below stay black", limit, async () => {
  const { evalIrradiance, irradianceSH } = await import("../src/fitLight.ts");
  const size = 16, sky = [0.6, 0.5, 0.4];
  const empty = irradianceSH(cubeFaces(size, () => [0, 0, 0, 0]), size, sky);
  evalIrradiance(empty, [0, 1, 0]).forEach((v, i) => assert.ok(Math.abs(v - sky[i]) < 0.01, `up ${v}`));
  for (const v of evalIrradiance(empty, [0, -1, 0])) assert.ok(Math.abs(v) < 0.01, `down ${v}`);
  // Coverage of 0.05 or more is the scan's own color, above the horizon too.
  for (const [alpha, up] of [[0.04, sky], [0.06, [0.1, 0.1, 0.1]]] as const) {
    const sh = irradianceSH(cubeFaces(size, () => [0.1, 0.1, 0.1, alpha]), size, sky);
    evalIrradiance(sh, [0, 1, 0]).forEach((v, i) => assert.ok(Math.abs(v - up[i]) < 0.01, `alpha ${alpha}: ${v}`));
    for (const v of evalIrradiance(sh, [0, -1, 0])) assert.ok(Math.abs(v - 0.1) < 0.01, `alpha ${alpha} down: ${v}`);
  }
});

test("each probe texel is the direction three's WebGPU cube camera renders into it", limit, async () => {
  const { cubeTexelDirection } = await import("../src/fitLight.ts");
  const size = 4, target = new THREE.CubeRenderTarget(size);
  const cube = new THREE.CubeCamera(0.01, 10, target);
  cube.coordinateSystem = THREE.WebGPUCoordinateSystem;
  cube.updateCoordinateSystem();
  cube.position.set(3, 2, -4);
  cube.updateMatrixWorld(true);
  for (const [face, camera] of cube.children.entries()) {
    for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
      const d = cubeTexelDirection(face, col, row, size);
      assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-12);
      // WebGPU writes NDC y = +1 to the first row in memory, which the readback returns first.
      const ndc = new THREE.Vector3(...d).add(cube.position).project(camera as InstanceType<typeof THREE.PerspectiveCamera>);
      assert.ok(Math.abs(ndc.x - (2 * (col + 0.5) / size - 1)) < 1e-9, `face ${face} col ${col}: ${ndc.x}`);
      assert.ok(Math.abs(ndc.y - (1 - 2 * (row + 0.5) / size)) < 1e-9, `face ${face} row ${row}: ${ndc.y}`);
    }
  }
  target.dispose();
});

test("the gain brings a 0.85 white under its own light to the measured level", limit, async () => {
  const { evalIrradiance, irradianceSH, lightGain } = await import("../src/fitLight.ts");
  const size = 8;
  const sh = irradianceSH(cubeFaces(size, (f, row, col) => [0.1 + 0.1 * f, 0.05 * row, 0.04 * col, f === 2 ? 0 : 1]), size, [0.9, 0.9, 0.9]);
  for (const [normal, level] of [[[0, 1, 0], 0.83], [[1, 0, 0], 0.6], [[0, 0.6, 0.8], 1.1]] as [V3, number][]) {
    const gain = lightGain(sh, normal, level);
    assert.ok(Math.abs(0.85 * lum709(evalIrradiance(sh, normal)) * gain - level) < 1e-6, `${normal}: gain ${gain}`);
  }
});

test("a piece calibrates at the nearest white within 20 m that faces its way; unclipped wins within a meter", limit, async () => {
  const { nearestWhite } = await import("../src/fitLight.ts");
  const patch = (x: number, normal: V3, clipped = false) =>
    ({ level: clipped ? 1 : 0.6, rgb: [0.6, 0.6, 0.6] as V3, at: [x, 0, 0] as V3, normal, area: 1, clipped });
  const up: V3 = [0, 1, 0], east: V3 = [1, 0, 0];
  const a = patch(0, up), b = patch(10, east), clippedNear = patch(0.5, up, true), far = patch(30, up);
  const whites = [a, b, clippedNear, far];
  // The clipped patch is nearer by half a meter: the unclipped one wins.
  assert.equal(nearestWhite(whites, [1, 0, 0], up), a);
  assert.equal(nearestWhite([a, patch(3, up, true)], [3, 0, 0], up)!.at[0], 3); // nearer by 3 m: the clipped one
  // A piece facing east takes the wall facing east; facing up, the nearest patch facing up (60 degrees at most).
  assert.equal(nearestWhite(whites, [9, 0, 0], east), b);
  assert.equal(nearestWhite(whites, [9, 0, 0], up), a);
  assert.equal(nearestWhite(whites, [9, 0, 0], [Math.cos(1), Math.sin(1), 0]), b); // 57 degrees from east
  // Without one facing (an arrow), the nearest whatever its normal.
  assert.equal(nearestWhite(whites, [9, 0, 0], undefined), b);
  // Beyond 20 m: none.
  assert.equal(nearestWhite(whites, [55, 0, 0], up), undefined);
  assert.equal(nearestWhite([], [0, 0, 0], up), undefined);
});

test("a probe tinted blue with a neutral white gives a neutral 0.85 plate: the gain is per channel", limit, async () => {
  const { evalIrradiance, irradianceSH, lightGain, whiteGain } = await import("../src/fitLight.ts");
  const size = 8;
  // Blue open sky above, gray ground below.
  const sh = irradianceSH(cubeFaces(size, (f, row) => above(f, row, size) ? [0.55, 0.7, 1.0, 1] : [0.3, 0.3, 0.3, 1]), size, [0, 0, 0]);
  const normal: V3 = [0, 1, 0];
  const white = { level: 0.7, rgb: [0.7, 0.7, 0.7] as V3, at: [0, 0, 0] as V3, normal };
  const plate = evalIrradiance(sh, normal).map((e, c) => 0.85 * e * whiteGain(sh, white)[c]);
  for (const v of plate) assert.ok(Math.abs(v / plate[1] - 1) < 0.01, `plate ${plate}`);
  plate.forEach((v, c) => assert.ok(Math.abs(v - white.rgb[c]) < 1e-6, `channel ${c}: ${v}`));
  // A warm reference: the plate takes the reference's own color.
  const warm = { ...white, rgb: [0.75, 0.7, 0.62] as V3 };
  evalIrradiance(sh, normal).forEach((e, c) => assert.ok(Math.abs(0.85 * e * whiteGain(sh, warm)[c] - warm.rgb[c]) < 1e-6));
  // An older sheet without rgb keeps the scalar gain on every channel.
  const { rgb: _, ...older } = white;
  assert.deepEqual(whiteGain(sh, older), [0, 1, 2].map(() => lightGain(sh, normal, 0.7)));
});

function probeEngine() {
  return (async () => {
    const { shaderHarness } = await import("./shaderBuilder.mts");
    const { renderer } = shaderHarness("WGSL");
    const scene = new THREE.Scene();
    const splats = Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY, method: "splat-walkthrough-phone-fit" });
    scene.add(splats);
    const skies: number[] = [];
    const e = { renderer, scene, splats, gpu: { backend: "webgpu" }, refCam: new THREE.PerspectiveCamera(),
      layers: [[{ kind: "capture", captured: { generator: {}, count: 0 }, object: {}, visible: true }]],
      fit: {}, clear: 0, dof: { apertureTan: uniform(0) },
      skyQuad: () => { skies.push(renderer.getActiveCubeFace()); } } as unknown as Engine;
    renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
    const alphas: number[] = [], seen = new Map<unknown, V3>(), renders: V3[] = [], reads: unknown[][] = [];
    // Draws of anything but the engine's scene: the fill of a calibrated probe's empty sky.
    const fills: { scene: unknown; target: unknown; face: number; mipmaps: boolean }[] = [];
    renderer.clear = () => { alphas.push(renderer.getClearAlpha()); };
    renderer.render = (drawn, camera) => {
      const target = renderer.getRenderTarget()!;
      if (drawn !== scene) {
        fills.push({ scene: drawn, target, face: renderer.getActiveCubeFace(), mipmaps: target.texture.mipmapsAutoUpdate });
        return;
      }
      const p = camera.getWorldPosition(new THREE.Vector3()).toArray();
      renders.push(p);
      seen.set(target, p);
    };
    return { e, renderer, alphas, skies, seen, renders, reads, fills };
  })();
}

test("red-heavy light holds a drawn neutral white's channels within 25 % of its luminance gain", limit, async () => {
  const { evalIrradiance, irradianceSH, placeGain } = await import("../src/fitLight.ts");
  const { e, renderer } = await probeEngine();
  const white = { level: 0.9, at: [0, 0, 0] as V3, normal: [0, 1, 0] as V3, rgb: [0.9, 0.9, 0.9] as V3 };
  const faces = cubeFaces(64, (f, row) => above(f, row, 64) ? [0.8, 0.2, 0.16, 1] : [0.5, 0.5, 0.5, 1]);
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (...args: number[]) => faces[args[6]] });
  const { gain, drawn } = await placeGain(e, 0, white, white.level);
  const light = evalIrradiance(irradianceSH(faces, 64, [0, 0, 0]), white.normal);
  const center = lum709(drawn!) / (0.85 * lum709(light));
  for (const g of gain) assert.ok(g >= 0.75 * center && g <= 1.25 * center, `${g} around ${center}`);
  assert.equal(gain[0], 0.75 * center);
  assert.equal(gain[2], 1.25 * center);
});

test("the three recorded gains pass through exactly and a zero channel still fails", limit, async () => {
  const { evalIrradiance, irradianceSH, placeGain, whiteGain, WhiteGainError } = await import("../src/fitLight.ts");
  const { e, renderer } = await probeEngine();
  const normal: V3 = [0, 1, 0], at: V3 = [0, 0, 0];
  // Under half coverage: choose the sheet color that gives each recorded gain in this light.
  const faces = cubeFaces(64, () => [0.25, 0.25, 0.25, 0.4]);
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (...args: number[]) => faces[args[6]] });
  const sh = irradianceSH(faces, 64, [0, 0, 0]), light = evalIrradiance(sh, normal);
  for (const logged of [[2.495, 2.190, 2.069], [1.937, 1.972, 1.893], [1.60, 1.66, 1.75]]) {
    const rgb = logged.map((g, c) => g * (0.85 * light[c])) as V3;
    const white = { at, normal, rgb, level: lum709(rgb) };
    const { gain } = await placeGain(e, 0, white, white.level);
    assert.deepEqual(gain, whiteGain(sh, white));
    gain.forEach((g, c) => assert.ok(Math.abs(g - logged[c]) < 1e-12));
  }
  await assert.rejects(placeGain(e, 0, { at, normal, level: 0.5, rgb: [0, 0.5, 0.5] }, 0.5), WhiteGainError);
  for (const face of faces) for (let i = 0; i < face.length; i += 4) face[i] = 0;
  await assert.rejects(placeGain(e, 0, { at, normal, level: 0.5, rgb: [0.5, 0.5, 0.5] }, 0.5), WhiteGainError);
});

test("an unseen local white uses the place's drawn-to-sheet ratio per channel and caches each scale separately", limit, async t => {
  const { buildGfx } = await import("../src/gfx.ts");
  const { e, renderer, seen } = await probeEngine();
  const log = t.mock.method(console, "log", () => {});
  e.debugWhitePlate = { at: { u: 0, v: 0, y: 1 } };
  t.after(() => {
    e.disposeGfxPieces?.();
    for (const target of e.probeTargets ?? []) target.dispose();
  });
  const patch = (x: number) => ({ at: [x, 0, 0] as V3, normal: [0, 1, 0] as V3, level: 0.5,
    rgb: [0.5, 0.5, 0.5] as V3, area: 1, clipped: false });
  const drawn = cubeFaces(64, () => [0.39, 0.39, 0.39, 1]);
  const tinted = cubeFaces(64, () => [0.4, 0.39, 0.38, 1]);
  const unseen = cubeFaces(64, () => [0.25, 0.25, 0.25, 0.4]);
  const red = cubeFaces(64, () => [0.36, 0.14, 0.12, 0.4]);
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (target: unknown, ...args: number[]) => {
    const x = seen.get(target)![0];
    return (x === 30 ? drawn : x === 31 ? tinted : x === 2 ? red : unseen)[args[5]];
  } });
  const check = async (white: import("../src/fitLight.ts").WhitePatch | undefined, local = patch(1)) => {
    log.mock.resetCalls();
    await buildGfx(e, { items: [], light: { exposure: 1, wb: [1, 1, 1] }, textured: false,
      fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
      colors: { plate: "#111111", accent: "#999999", ink: "#ffffff", inkDim: "#cccccc" },
      place: { name: "", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null, white, whites: [local] } } });
    return log.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("gfx-light ")).join("\n");
  };
  const place = patch(30);
  // 0.78 of the local 0.5, divided by 0.85 times the local irradiance of 0.25.
  assert.match(await check(place), /sheet color scaled by \[0.780, 0.780, 0.780\].*gain \[1.835, 1.835, 1.835\]/);
  assert.match(await check(patch(31)), /sheet color scaled by \[0.800, 0.780, 0.760\].*gain \[1.882, 1.835, 1.788\]/);
  assert.match(await check(patch(32)), /sheet color, unscaled.*gain \[2.353, 2.353, 2.353\]/);
  assert.match(await check({ ...place, rgb: undefined }), /sheet color, unscaled.*gain \[2.353, 2.353, 2.353\]/);
  assert.match(await check(place, patch(2)), /sheet color scaled by .*channels held to 25 %/);
  const before = seen.size;
  assert.equal(await check(undefined), "");
  assert.equal(seen.size, before + 1); // just the original reflection probe
});

test("bakeLight reads each probe back once, lights empty sky with the white's level and calibrates once per place", limit, async () => {
  const { bakeLight, bakeProbe, evalIrradiance, fittedMaterial, irradianceSH, whiteProbeAt } = await import("../src/fitLight.ts");
  const { e, renderer, alphas, skies, seen, renders, reads, fills } = await probeEngine();
  const white = { level: 0.8, at: [1, 0, 2] as V3, normal: [0, 1, 0] as V3 };
  const probeAt = whiteProbeAt(white); // [1, 0.1, 2]: the white's probe stands 0.1 m out along its normal
  const size = 64;
  // At the white: the ground below lit and an empty sky. Elsewhere: everything lit except straight up.
  const whiteFaces = cubeFaces(size, (f, row) => above(f, row, size) ? [0, 0, 0, 0] : [0.25, 0.25, 0.25, 1]);
  const pieceFaces = cubeFaces(size, f => f === 2 ? [0, 0, 0, 0] : [0.5, 0.25, 0.75, 1]);
  const half = (faces: Float32Array[]) => faces.map(face => Uint16Array.from(face, THREE.DataUtils.toHalfFloat));
  const stored = { white: half(whiteFaces), piece: half(pieceFaces) };
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (target: unknown, ...args: number[]) => {
    reads.push([seen.get(target), ...args]);
    return (seen.get(target)!.every((v, i) => v === probeAt[i]) ? stored.white : stored.piece)[args[5]];
  } });
  const pos: V3 = [3, 1, -4];
  const light = await bakeLight(e, pos, 0, white);
  assert.deepEqual(reads, [...[0, 1, 2, 3, 4, 5].map(f => [probeAt, 0, 0, size, size, 0, f]),
    ...[0, 1, 2, 3, 4, 5].map(f => [pos, 0, 0, size, size, 0, f])]);
  assert.deepEqual(renders, [...Array(6).fill(probeAt), ...Array(6).fill(pos)]);
  // The probes record the scan's coverage: a transparent clear and no film sky.
  assert.deepEqual([alphas, skies], [Array(12).fill(0), []]);
  const sky = [white.level, white.level, white.level];
  const atWhite = irradianceSH(whiteFaces, size, sky);
  // The white's probe sees the white below it drawn at 0.25: each channel brings a 0.85 white there to that.
  light.drawn!.forEach(v => assert.ok(Math.abs(v - 0.25) < 1e-9));
  evalIrradiance(atWhite, white.normal).forEach((v, c) =>
    assert.ok(Math.abs(0.85 * v * light.gain[c] - 0.25) < 1e-6, `channel ${c}`));
  const expected = irradianceSH(pieceFaces, size, sky);
  light.sh.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-6, `coefficient ${i}`));
  // Reflections come from a second cube, filled face by face from the coverage probe; mipmaps after the last face.
  assert.deepEqual(fills.map(f => [f.face, f.mipmaps]), [0, 1, 2, 3, 4, 5].map(f => [f, f === 5]));
  for (const fill of fills) assert.equal((fill.target as { texture: unknown }).texture, light.probe);
  assert.equal(e.probeTargets?.size, 1);
  assert.equal([...e.probeTargets!][0].texture, light.probe);
  const cubes = new Set<unknown>();
  (fills[0].scene as InstanceType<typeof THREE.Scene>).traverse(o => {
    if (o instanceof THREE.Mesh) (o.material.colorNode as InstanceType<typeof THREE.Node>).traverse(n => {
      if (n instanceof THREE.CubeTextureNode) cubes.add(n.value);
    });
  });
  assert.equal(cubes.size, 1);
  assert.notEqual([...cubes][0], light.probe); // the fill reads the coverage probe, not itself
  // A calibrated material looks its reflections up in the filled cube.
  const { material } = fittedMaterial({ color: [0.85, 0.85, 0.85], roughness: 0.3, metalness: 0.5 }, light);
  const { build } = (await import("./shaderBuilder.mts")).shaderHarness("WGSL");
  const builder = build(new THREE.Mesh(new THREE.PlaneGeometry(), material), new THREE.PerspectiveCamera());
  const looked = new Set<unknown>();
  (builder as unknown as { getNodeProperties(n: unknown): { outputNode: { outputNode: {
    traverse(fn: (n: InstanceType<typeof THREE.Node>) => void): void } } } }).getNodeProperties(material.colorNode)
    .outputNode.outputNode.traverse(n => { if (n instanceof THREE.CubeTextureNode) looked.add(n.value); });
  assert.deepEqual([...looked], [light.probe]);
  material.dispose();
  // A second piece in the same place reuses the place's gain.
  const second = await bakeLight(e, [0, 2, 0], 0, white);
  assert.deepEqual(second.gain, light.gain);
  assert.deepEqual([reads.length, renders.length, fills.length, e.probeTargets?.size], [18, 18, 12, 2]);
  // A sheet with the white's color is a new calibration, but the white as drawn stays the target.
  const tinted = { ...white, rgb: [0.82, 0.8, 0.76] as V3 };
  const third = await bakeLight(e, pos, 0, tinted);
  assert.equal(reads.length, 30);
  evalIrradiance(atWhite, white.normal).forEach((v, c) =>
    assert.ok(Math.abs(0.85 * v * third.gain[c] - 0.25) < 1e-6, `channel ${c}`));
  // bakeProbe is unchanged: an opaque clear, the film's sky, no readback.
  alphas.length = 0;
  e.bgSky = { top: new THREE.Color(), low: new THREE.Color() };
  await bakeProbe(e, pos, 0);
  assert.deepEqual([alphas, skies, reads.length], [Array(6).fill(1), [0, 1, 2, 3, 4, 5], 30]);
  for (const target of e.probeTargets!) target.dispose();
});

test("the white's probe stands 0.1 m out along its normal, clear of the surface's own splats", limit, async () => {
  const { bakeLight, cubeTexelDirection, evalIrradiance, whiteProbeAt } = await import("../src/fitLight.ts");
  const { e, renderer, seen, renders } = await probeEngine();
  // A white tiled wall in the plane x = 0, facing +x, in a dimmer, warmer room.
  const white = { level: 0.88, rgb: [0.9, 0.88, 0.8] as V3, at: [0, 1, 0] as V3, normal: [2, 0, 0] as V3 };
  const wall = [0.9, 0.88, 0.8, 1], room = [0.5, 0.45, 0.37, 1], size = 64;
  // A probe on the surface is inside the wall's own splats: they fill every direction but the open half's middle.
  // Out of them it sees the wall behind and the room in front. (Chambers' tiled wall, as read back on the GPU.)
  const faces = (onSurface: boolean) => cubeFaces(size, (face, row, col) => {
    const out = cubeTexelDirection(face, col, row, size)[0];
    return (onSurface ? out < 0.5 : out < 0) ? wall : room;
  });
  const stored = { surface: faces(true), out: faces(false) };
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (target: unknown, ...args: number[]) => {
    const half = (data: Float32Array) => Uint16Array.from(data, THREE.DataUtils.toHalfFloat);
    return half((seen.get(target)![0] < 0.03 ? stored.surface : stored.out)[args[5]]);
  } });
  assert.deepEqual(whiteProbeAt(white), [0.1, 1, 0]);
  assert.deepEqual(whiteProbeAt({ at: [1, 0, 2], normal: [0, 0.5, 0] }), [1, 0.1, 2]);
  // A plate 0.1 m in front of the white, facing out: the plate reproduces the white's own color.
  const light = await bakeLight(e, [0.1, 1, 0], 0, white);
  assert.deepEqual(renders.slice(0, 6), Array(6).fill([0.1, 1, 0])); // the white's probe
  const plate = evalIrradiance(light.sh, white.normal).map((v, c) => 0.85 * v * light.gain[c]);
  plate.forEach((v, c) => assert.ok(Math.abs(v - white.rgb[c]) < 1e-3, `channel ${c}: ${v} for ${white.rgb[c]}`));
  for (const target of e.probeTargets!) target.dispose();
});

test("the gain's target is the white as the renderer draws it, averaged in linear light", limit, async () => {
  const { bakeLight, cubeTexelDirection, drawnWhite, evalIrradiance, irradianceSH, whiteGain } =
    await import("../src/fitLight.ts");
  const size = 64, up: V3 = [0, 1, 0];
  const decode = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const encode = (l: number) => l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
  // A worn stop line under its probe: bright paint where x > 0, a dark crack where x < 0 (equal halves of the view
  // down), in the probe's sRGB values; above, a dimmer, bluer street.
  const paint = [0.9, 0.9, 0.95], crack = [0.3, 0.3, 0.35], street = [0.45, 0.5, 0.6, 1];
  const worn = cubeFaces(size, (face, row, col) => {
    const d = cubeTexelDirection(face, col, row, size);
    return d[1] < 0 ? [...(d[0] > 0 ? paint : crack), 1] : street;
  });
  // Averaged as the film's sensor blends them (linear light), not as stored: about 0.69, not 0.6.
  const expected = paint.map((p, c) => encode((decode(p) + decode(crack[c])) / 2));
  drawnWhite(worn, size, up)!.forEach((v, c) => assert.ok(Math.abs(v - expected[c]) < 1e-6, `channel ${c}: ${v}`));
  // Half covered (premultiplied, as the probe reads back), the surface keeps its color; under half, none.
  const covered = (alpha: number) => cubeFaces(size, () => [0.5 * alpha, 0.5 * alpha, 0.5 * alpha, alpha]);
  drawnWhite(covered(0.5), size, up)!.forEach(v => assert.ok(Math.abs(v - 0.5) < 1e-6));
  assert.equal(drawnWhite(covered(0.4), size, up), undefined);
  // The sheet's color (the median of its brightest low-saturation splats) is brighter than the line is drawn: a plate
  // at the white takes the drawn color, which the light carries for the log.
  const { e, renderer, seen } = await probeEngine();
  const white = { level: 0.91, rgb: [0.907, 0.912, 0.961] as V3, at: [0, 0, 0] as V3, normal: up };
  const empty = cubeFaces(size, () => [0, 0, 0, 0]);
  const half = (data: Float32Array) => Uint16Array.from(data, THREE.DataUtils.toHalfFloat);
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (target: unknown, ...args: number[]) =>
    half((seen.get(target)![1] < 2 ? worn : empty)[args[5]]) });
  const light = await bakeLight(e, [0, 0.1, 0], 0, white);
  const plate = evalIrradiance(light.sh, up).map((v, c) => 0.85 * v * light.gain[c]);
  plate.forEach((v, c) => assert.ok(Math.abs(v - expected[c]) < 1e-3, `plate ${c}: ${v} for ${expected[c]}`));
  light.drawn!.forEach((v, c) => assert.ok(Math.abs(v - expected[c]) < 1e-3));
  // Where the probe sees too little of the white, the sheet's color stays the target.
  const away = { ...white, at: [0, 5, 0] as V3 };
  const fallback = await bakeLight(e, [0, 0.1, 0], 0, away);
  assert.equal(fallback.drawn, undefined);
  const atAway = irradianceSH(empty, size, [0.91, 0.91, 0.91]);
  whiteGain(atAway, away).forEach((g, c) => assert.ok(Math.abs(fallback.gain[c] - g) < 1e-9, `fallback ${c}`));
  for (const target of e.probeTargets!) target.dispose();
});

test("a calibrated probe's empty texels above the horizon reflect the sky fill, not black", limit, async () => {
  const { probeFill } = await import("../src/fitLight.ts");
  const sky = vec3(0.8, 0.8, 0.8), up = vec3(0, 1, 0), down = vec3(0, -1, 0);
  const coverage = new THREE.CubeTexture(); // the evaluator reads a cube lookup as an empty texel: 0 in RGBA
  const fill = (texel: unknown, dir: unknown) => probeFill(texel as never, dir as never, sky) as unknown as Expr;
  checkColor(fill(cubeTexture(coverage, up, float(0)), up), [0.8, 0.8, 0.8]);
  checkColor(fill(cubeTexture(coverage, down, float(0)), down), [0, 0, 0]);
  // The irradiance's rule: below 0.05 coverage is sky above the horizon; otherwise the scan's own color.
  checkColor(fill(vec4(0.1, 0.2, 0.3, 0.04), up), [0.8, 0.8, 0.8]);
  checkColor(fill(vec4(0.1, 0.2, 0.3, 0.06), up), [0.1, 0.2, 0.3]);
  checkColor(fill(vec4(0.1, 0.2, 0.3, 0.04), down), [0.1, 0.2, 0.3]);
  coverage.dispose();
});

test("with a film background, a calibrated probe reflects what the film draws behind the scan", limit, async () => {
  const { bakeLight } = await import("../src/fitLight.ts");
  for (const background of [{ bgSky: { top: new THREE.Color(), low: new THREE.Color() } }, { clear: 0x336699 }]) {
    const { e, renderer, alphas, skies, renders, fills } = await probeEngine();
    Object.assign(e, background);
    Object.assign(renderer, { readRenderTargetPixelsAsync: async (_t: unknown, _x: number, _y: number, w: number, h: number) =>
      new Uint16Array(w * h * 4) });
    const pos: V3 = [3, 1, -4];
    const light = await bakeLight(e, pos, 0, { level: 0.8, at: [1, 0, 2], normal: [0, 1, 0] });
    // White probe and coverage probe (transparent, no sky), then a bake as bakeProbe draws it: the film's background.
    assert.deepEqual(renders, [...Array(6).fill([1, 0.1, 2]), ...Array(12).fill(pos)]);
    assert.deepEqual(alphas, [...Array(12).fill(0), ...Array(6).fill(1)]);
    assert.deepEqual(skies, "bgSky" in background ? [0, 1, 2, 3, 4, 5] : []);
    assert.deepEqual(fills, []);
    assert.deepEqual([...e.probeTargets!].map(t => t.texture), [light.probe]);
    for (const target of e.probeTargets!) target.dispose();
  }
});

test("the shader's harmonics evaluate as evalIrradiance does", limit, async () => {
  const { evalIrradiance, irradianceNode, irradianceSH } = await import("../src/fitLight.ts");
  const size = 8;
  const sh = irradianceSH(cubeFaces(size, (f, row, col) => [f / 6, row / size, col / size, 1]), size, [0, 0, 0]);
  const coefficients = Array.from({ length: 9 }, (_, k) => vec3(sh[3 * k], sh[3 * k + 1], sh[3 * k + 2]));
  for (const n of [[0, 1, 0], [0.6, 0.8, 0], [-0.48, 0.6, -0.64], [0, 0, -1]] as V3[]) {
    checkColor(irradianceNode(coefficients, vec3(...n)) as unknown as Expr, [...evalIrradiance(sh, n)]);
  }
});

for (const language of ["WGSL", "GLSL"] as const) test(`fittedMaterial builds a calibrated light in ${language}`, limit, async t => {
  const { fittedMaterial, irradianceSH } = await import("../src/fitLight.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { build } = shaderHarness(language);
  const probe = new THREE.CubeTexture(), geometry = new THREE.PlaneGeometry();
  t.after(() => { probe.dispose(); geometry.dispose(); });
  const sh = irradianceSH(cubeFaces(4, f => [0.1 * f, 0.2, 0.3, 1]), 4, [1, 1, 1]);
  for (const prelit of [false, true]) {
    const { material, setLight } = fittedMaterial({ color: [0.85, 0.85, 0.85], prelit, roughness: 0.9, metalness: 0,
      trim: [1, 1, 1] }, { probe, sh, gain: [1.4, 1.3, 1.2] });
    t.after(() => material.dispose());
    setLight({ time: 0, cues: [{ kind: "night", weight: 0.3 }] });
    const builder = build(new THREE.Mesh(geometry, material), new THREE.PerspectiveCamera());
    const lookups = new Set<string>();
    (builder as unknown as { getNodeProperties(n: unknown): { outputNode: { outputNode: {
      traverse(fn: (n: InstanceType<typeof THREE.Node>) => void): void } } } }).getNodeProperties(material.colorNode)
      .outputNode.outputNode.traverse(n => {
        if (n instanceof THREE.CubeTextureNode) lookups.add((n.uvNode as { method?: string; name?: string }).method ?? (n.uvNode as { name?: string }).name!);
      });
    // Diffuse comes from the harmonics; the probe only gives reflections.
    assert.deepEqual([...lookups], ["reflect"]);
    assert.doesNotMatch(builder.fragmentShader, /NaN|undefined/);
  }
});

// Shaders of slim-guide's fittedMaterial (bf73c02) for these options. A NodeMaterial's customProgramCacheKey
// includes node ids, so two identical materials never share it: the generated program is what must not change.
const SLIM_GUIDE_PROGRAMS = { WGSL: "7a601361e3c6ab599b6a4490e3dd9da2", GLSL: "c622b45e157d8523f8dc0811a9bb0df8" };
for (const language of ["WGSL", "GLSL"] as const) test(`a probe without a calibration keeps slim-guide's fitted program in ${language}`, limit, async () => {
  const { createHash } = await import("node:crypto");
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const { shaderHarness } = await import("./shaderBuilder.mts");
  const { build } = shaderHarness(language);
  const color = [0.85, 0.85, 0.85], trim = [0.9, 0.86, 0.83];
  const variants = [
    { color, roughness: 0.9, metalness: 0, trim },
    { color, roughness: 0.9, metalness: 0, trim, map: new THREE.Texture() },
    { color, roughness: 0.5, metalness: 0.2, trim, prelit: true, emissive: [0.1, 0.05, 0] },
    { color, roughness: 0.3, metalness: 0.7, trim, seeThrough: true, elementMask: true },
  ];
  const probe = new THREE.CubeTexture();
  const hash = createHash("sha256");
  for (const [k, o] of variants.entries()) {
    const { material, setLight } = fittedMaterial(o, probe);
    setLight({ time: 0, cues: k === 3 ? [{ kind: "snow", weight: 0.4, fog: 0.12 }, { kind: "night", weight: 0.3 }] : [] });
    hash.update(build(new THREE.Mesh(new THREE.PlaneGeometry(), material), new THREE.PerspectiveCamera()).fragmentShader);
    material.dispose();
  }
  assert.equal(hash.digest("hex").slice(0, 32), SLIM_GUIDE_PROGRAMS[language]);
});

test("a place sheet reads measured.white, and a sheet without it stays as before", limit, async () => {
  const { readPlace } = await import("../src/place.ts");
  const measured = { palette: ["#ffffff"], brightness: 0.5, kelvin: 5600, keyLight: null };
  assert.deepEqual(readPlace({ name: "", measured }).measured, measured);
  assert.equal(Object.hasOwn(readPlace({ name: "", measured }).measured!, "white"), false);
  assert.equal(readPlace({ name: "", measured: { ...measured, white: null } }).measured!.white, null);
  const white = { level: 0.83, at: [1.5, 0, -2], normal: [0, 1, 0] };
  assert.deepEqual(readPlace({ name: "", measured: { ...measured, white } }).measured!.white, white);
  const colored = { ...white, rgb: [0.85, 0.83, 0.8] };
  assert.deepEqual(readPlace({ name: "", measured: { ...measured, white: colored } }).measured!.white, colored);
  for (const bad of [{ ...white, level: "high" }, { ...white, at: [1, 2] }, { ...white, normal: null }, 0.8,
    { ...white, rgb: [0.8, 0.8] }, { ...white, rgb: "white" }]) {
    assert.throws(() => readPlace({ name: "", measured: { ...measured, white: bad } }), { message: "src/place.json: invalid measured.white" });
  }
  // Local whites: a list of patches with their area and clipping.
  const local = { rgb: [0.9, 0.9, 0.92], level: 0.9, at: [3, 0, 1], normal: [0, 1, 0], area: 0.6, clipped: true };
  assert.deepEqual(readPlace({ name: "", measured: { ...measured, white, whites: [local] } }).measured!.whites, [local]);
  assert.equal(Object.hasOwn(readPlace({ name: "", measured: { ...measured, white } }).measured!, "whites"), false);
  for (const bad of [{ ...local, clipped: "no" }, { ...local, area: null }, { ...local, rgb: undefined }]) {
    assert.throws(() => readPlace({ name: "", measured: { ...measured, white, whites: [bad] } }),
      { message: "src/place.json: invalid measured.whites" });
  }
});

const lightAt = (name: string, at: V3, power = 1, color = [1, 0, 0]) => ({ name, at, color, radius: 1, power: () => power });

test("ten piece lights merge the two closest pairs into eight, keeping the order of the rest", limit, async () => {
  const { budgetLights, lightsLine } = await import("../src/fitShade.ts");
  // Ten meters apart along x, except b-c (0.5 m) and f-g (0.8 m).
  const xs = { a: 0, b: 20, c: 20.5, d: 30, e: 40, f: 50, g: 50.8, h: 70, i: 80, j: 90 };
  const ten = Object.entries(xs).map(([name, x]) => lightAt(name, [x, 1, 0], name === "c" ? 3 : 1, name === "c" ? [0, 0, 1] : [1, 0, 0]));
  const result = budgetLights(ten);
  assert.deepEqual(result.lights.map(l => l.name), ["a", "b+c", "d", "e", "f+g", "h", "i", "j"]);
  assert.deepEqual(result.merged, [["b", "c"], ["f", "g"]]);
  assert.equal(lightsLine(result), "lights: 8 (merged: b+c, f+g)");
  const bc = result.lights[1];
  // a line light from the one to the other, each of the two at an end; their radius (measured from the line)
  assert.deepEqual(bc.at, [20.25, 1, 0]);
  assert.deepEqual(bc.span, [0.25, 0, 0]);
  assert.equal(bc.radius, 1);
  assert.equal(bc.power(0), 4);
  assert.deepEqual(bc.colorAt!(0), [0.25, 0, 0.75]); // weighted by power
  assert.ok(Math.abs(result.lights[4].span![0] - 0.4) < 1e-12);
  for (const [out, input] of [[0, 0], [2, 3], [3, 4], [5, 7], [6, 8], [7, 9]]) assert.equal(result.lights[out], ten[input]);
  // Deterministic, and the same pair wins in any input order.
  assert.deepEqual(budgetLights(ten).lights.map(l => l.name), result.lights.map(l => l.name));
  assert.deepEqual(budgetLights([...ten].reverse()).merged.map(g => [...g].sort()), [["f", "g"], ["b", "c"]]);
  // Equal distances: the pair whose names come first merges.
  const ties = [lightAt("q", [0, 0, 0]), lightAt("r", [1, 0, 0]), lightAt("m", [10, 0, 0]), lightAt("n", [11, 0, 0])];
  assert.deepEqual(budgetLights(ties, 3).merged, [["m", "n"]]);
  assert.deepEqual(budgetLights([...ties].reverse(), 3).merged, [["n", "m"]]);
  // A merged light can merge again; the report names every piece in it.
  const chain = budgetLights([lightAt("x", [0, 0, 0]), lightAt("y", [0.2, 0, 0]), lightAt("z", [0.5, 0, 0])], 1);
  assert.deepEqual([chain.lights.length, chain.merged], [1, [["x", "y", "z"]]]);
  assert.equal(chain.lights[0].power(0), 3);
  // Eight or fewer are returned unchanged.
  const eight = ten.slice(0, 8);
  const kept = budgetLights(eight);
  assert.deepEqual([kept.lights.length, kept.merged, lightsLine(kept)], [8, [], undefined]);
  kept.lights.forEach((l, i) => assert.equal(l, eight[i]));
});

test("a merged light follows its moving parts and the power of each at the frame's time", limit, async () => {
  const { budgetLights } = await import("../src/fitShade.ts");
  const moving = { ...lightAt("arrow", [0, 1, 0]), power: (t: number) => t, colorAt: (t: number) => [t, 1, 0] };
  const still = lightAt("strip", [1, 1, 0], 2, [0, 0, 1]);
  const [merged] = budgetLights([moving, still], 1).lights;
  moving.at[1] = 3; // a builder's step moves its light
  assert.deepEqual(merged.at, [0.5, 2, 0]);
  assert.deepEqual(merged.span, [0.5, -1, 0]); // still a line from the one to the other
  assert.equal(merged.radius, 1);
  assert.equal(merged.power(2), 4);
  assert.deepEqual(merged.colorAt!(2), [1, 0.5, 0.5]);
  assert.deepEqual(merged.colorAt!(0), [0, 0, 1]);
});

test("setPieceLights uses a light's colorAt for the frame's time", limit, async () => {
  const { setPieceLights } = await import("../src/fitShade.ts");
  const { spillTint } = await import("../src/lightBudget.ts");
  const e = {} as Engine;
  const screen = { name: "screen", at: [0, 0, 0] as V3, color: [1, 1, 1], radius: 2, power: () => 2,
    colorAt: (t: number) => [t, 0.5, 1 - t], span: [0.4, 0, 0] as V3 };
  const close = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  for (const t of [0.25, 0.75]) {
    setPieceLights(e, [screen], t);
    // the color in linear light at a luminance of 1 (spillTint), times the power
    assert.ok(close(e.pieceLights!.slots[0].radiance.value.toArray(), spillTint([t, 0.5, 1 - t]).map(v => 2 * v)));
    assert.deepEqual(e.pieceLights!.slots[0].span.value.toArray(), [0.4, 0, 0]);
  }
  setPieceLights(e, [{ ...screen, colorAt: undefined, span: undefined }], 0.25);
  assert.ok(close(e.pieceLights!.slots[0].radiance.value.toArray(), [2, 2, 2]));
  assert.deepEqual(e.pieceLights!.slots[0].span.value.toArray(), [0, 0, 0]);
});

test("export-gfx finds the lights of lit designs where they will stand", limit, async () => {
  const { lightSpots, world } = await import("../src/gfxPlan.ts");
  const arrow = { kind: "arrow", name: "exit", t0: 0, at: { u: 1, v: 2, y: 1.4 }, ground: 0, target: { u: 3, v: 2 } } as const;
  assert.deepEqual(lightSpots(arrow, "lightTube"), [{ name: "exit", at: world(1, 2, 1.4) }]);
  assert.deepEqual(lightSpots(arrow, "foldedMetal"), []);
});

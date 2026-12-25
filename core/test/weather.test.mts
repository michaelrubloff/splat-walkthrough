import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { FrameInputs } from "../src/track.ts";

const limits = { timeout: 30000 };
async function modules() {
  const review = new URL("../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
  } });
  try {
    return { phone: await import("../src/phone.ts"), THREE: await import("three/webgpu"),
      tsl: await import("three/tsl"), radix: await import("@sparkjsdev/radix"), weather: await import("../src/weather.tsl.ts"),
      ...await import("./shaderBuilder.mts") };
  } finally { hook.deregister(); }
}

test("inactive films draw exactly once, warm and final share lazy depth, resize and release", limits, async t => {
  const { phone, THREE, radix, weather, shaderHarness } = await modules();
  const calls: string[] = [];
  const method = "splat-walkthrough-phone";
  const ref = new THREE.RenderTarget(32, 16);
  const scene = new THREE.Scene();
  const render = () => calls.push("lens");
  let fail = false;
  const renderer = {
    setRenderTarget(target: unknown) { calls.push(target === ref ? "ref" : target ? "other" : "canvas"); },
    getRenderTarget() {}, getActiveCubeFace() {}, getActiveMipmapLevel() {}, getMRT() {}, setMRT() {},
    getClearColor: () => new THREE.Color(), getClearAlpha: () => 1, setClearColor() {}, clear() { calls.push("clear"); },
    render(object: unknown) {
      calls.push(object === scene ? e.splats.method : "quad");
      if (fail) throw Error("draw failed");
    },
    getContext: () => ({ finish() {} }), dispose() {},
  };
  const e = { renderer, scene, rtRef: ref, rtA: {}, refCam: new THREE.PerspectiveCamera(), layers: [[]],
    splats: { collection: { objects: [] }, method }, gpu: { backend: "webgpu" }, cam: {}, clear: 0,
    dof: { focus: {}, apertureTan: {} }, passA: { table: [], uniforms: { seed: {} }, quad: { render } },
    passB: { uniforms: { wb: { value: new THREE.Vector3() }, gain: {}, noiseAmt: {}, sharpen: {}, seed: {} }, quad: { render } },
    fileUrl: (name: string) => "assets/" + name, release() { ref.dispose(); },
  } as unknown as Engine;
  t.after(() => phone.disposeEngine(e));
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const frame = (time: number) => phone.renderFrame(e, { pos: [0, 1, 0], quat: [0, 0, 0, 1], focus: 2,
    frame: 0, t: time, pupilMm: 0, wb: [1, 1, 1] } as FrameInputs, "final");
  for (const time of [0, 1, 5]) {
    await frame(time);
    assert.deepEqual(calls.splice(0), ["ref", "clear", method, "other", "lens", "canvas", "lens"]);
    assert.equal(e.weather, undefined);
    assert.ok(!radix.SplatProjection.names().includes(weather.WEATHER_METHOD));
    assert.equal(fetch.mock.callCount(), 0);
    e.effects = { update() {}, sky: () => null, dispose() {}, uninstall() {},
      weather: (t: number) => t === 3 ? { ...defaults, t } : undefined,
    } as unknown as Engine["effects"];
  }
  await phone.warmEffects(e, [3]);
  assert.ok(calls.includes(weather.WEATHER_METHOD));
  assert.equal(e.splats.method, method);
  const first = weather.ensureWeather(e);
  assert.equal(first.scan.textures.length, 2);
  assert.equal(first.scan.textures[1].generateMipmaps, false);
  const old = t.mock.method(first.scan, "dispose");
  fail = true;
  await assert.rejects(frame(3), /draw failed/);
  assert.equal(e.splats.method, method);
  fail = false;
  e.rtRef = new THREE.RenderTarget(63, 31);
  t.after(() => e.rtRef.dispose());
  await frame(3);
  assert.equal(fetch.mock.callCount(), 1);
  const next = weather.ensureWeather(e);
  assert.equal(old.mock.callCount(), 1);
  assert.equal(next.scan.width, 63);
  assert.equal(weather.ensureWeather(e), next);
  const builder = shaderHarness("WGSL");
  t.after(() => { void builder.renderer.dispose(); });
  assert.deepEqual([next.half.width, next.half.height, next.half.textures.length], [32, 16, 2]);
  const releaseHalf = t.mock.method(next.half, "dispose");
  for (const [i, quad] of next.quads.entries()) {
    builder.renderer.setRenderTarget(i === 0 ? next.half : e.rtRef);
    const output = builder.build(quad, e.refCam).fragmentShader;
    assert.match(output, /@fragment/);
    assert.match(output, /texture_3d/);
    assert.match(output, /textureSampleLevel/);
    assert.doesNotMatch(output, /undefined|NaN/);
  }
  const end = t.mock.method(next.scan, "dispose");
  phone.replaceEffects(e, undefined);
  phone.disposeEngine(e);
  assert.equal(end.mock.callCount(), 1);
  assert.equal(releaseHalf.mock.callCount(), 1);
});

test("sky distance comes from the first percentile and mixed coverage keeps pole distance", limits, async () => {
  const { weather } = await modules();
  const pole = weather.splitDepth(89, 0.09 + 0.1 / 800, 0.1, 1);
  assert.ok(Math.abs(pole.distance - 10) < 0.001);
  assert.equal(pole.sky, 0.1);
  assert.equal(weather.splitDepth(0, 0, 0, 0).sky, 1);
  assert.equal(weather.skyLimit(new Float32Array([1, ...Array(199).fill(800)])), 480);
  assert.ok(weather.skyLimit(new Float32Array()) > 1e8);
});

test("depth projection writes two blended WGSL outputs and names unsupported paths", limits, async t => {
  const { THREE, radix, weather, shaderHarness } = await modules();
  const { renderer, build } = shaderHarness("WGSL");
  renderer.initTexture = () => {};
  const rtRef = new THREE.RenderTarget(64, 32);
  const refCam = new THREE.PerspectiveCamera();
  const splats = new radix.SplatRenderer({ renderer });
  const e = { renderer, refCam, rtRef, splats, layers: [[]], gpu: { backend: "webgpu" } } as unknown as Engine;
  t.after(() => { e.weather?.dispose(); splats.dispose(); rtRef.dispose(); void renderer.dispose(); });
  assert.match(weather.weatherProblem({ ...e, fit: {} } as Engine)!, /fitted/);
  assert.match(weather.weatherProblem({ ...e, layers: [[], []] })!, /places/);
  assert.match(weather.weatherProblem({ ...e, gpu: { ...e.gpu, backend: "webgl2" } })!, /WebGL2/);
  // The builder skips Radix's pre-render hook, so construct the material
  // with the registered method already selected.
  weather.ensureWeather(e);
  const projection = new radix.SplatRenderer({ renderer, method: weather.WEATHER_METHOD });
  const draw = { ...e, splats: projection, weather: undefined };
  t.after(() => { w.dispose(); projection.dispose(); });
  const w = weather.ensureWeather(draw);
  w.prepare();
  assert.equal(renderer.getMRT()?.getBlendMode("splatDepth").blending, THREE.MaterialBlending);
  const shader = build(projection, refCam).fragmentShader;
  assert.match(shader, /@location\(\s*1\s*\)/);
  assert.match(shader, /vSplat_axial/);
  assert.match(shader, /cameraProjectionMatrixInverse/);
  assert.doesNotMatch(shader, /output.m1 = vec4<f32>\( 0.0,/);
});

import type { Ray, Weather } from "../src/weatherMath.ts";

const defaults: Weather = { kind: "fog", place: 0, ground: 0, u: [1, 0], t0: -8, grow: 4, tClear: 1e9, clearS: 4,
  amount: 1, reach: 60, low: 0.5, top: 1.8, halo: 0.3, drift: 0.25, weight: 1, t: 0 };

function column(eye: number, wall: number, heading: number, degrees: number): Ray {
  const pitch = degrees * Math.PI / 180, angle = heading * Math.PI / 12;
  const y = Math.sin(pitch), r = Math.cos(pitch);
  return { origin: [0, eye, 0], dir: [r * Math.cos(angle), y, r * Math.sin(angle)],
    distance: Math.min(wall / r, y < 0 ? -eye / y : Infinity) };
}

// Trial, Queensboro settings with mean bank and body noise (0.5). Keep its
// finite bank height, near/far fades, 64 intervals and 1.1/m extinction.
function trial({ origin, dir, distance }: Ray) {
  function smooth(a: number, b: number, x: number) {
    const f = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return f * f * (3 - 2 * f);
  }
  const lie = smooth(0.31, 0.61, 0.5);
  const height = 0.9 * (0.18 + 1.32 * lie);
  let tau = 0, last = 0;
  for (let j = 1; j <= 64; j++) {
    const next = Math.min(distance, 80) * (j / 64) ** 1.4;
    const d = (last + next) / 2, y = origin[1] + dir[1] * d;
    const density = smooth(0.9, 0, y / height) * smooth(0.34, 0.68, 0.5) * (1.5 * lie + 0.12);
    tau += 1.1 * density * smooth(0.4, 6, d) * smooth(80, 36, d) * (next - last);
    last = next;
  }
  return 1 - Math.exp(-tau);
}

function edge(opacity: (ray: Ray) => number, eye: number, wall: number, heading: number) {
  const step = 0.025;
  const a = Array.from({ length: 180 / step + 1 }, (_, i) => opacity(column(eye, wall, heading, i * step - 90)));
  const peak = Math.max(...a), start = a.indexOf(peak);
  const crossing = (part: number) => {
    const k = a.findIndex((v, i) => i > start && v <= peak * part);
    assert.ok(k > start, "missing " + part + " crossing");
    return (k - 1 + (a[k - 1] - peak * part) / (a[k - 1] - a[k])) * step;
  };
  let steep = 0;
  for (let i = 1; i < a.length; i++) steep = Math.max(steep, Math.abs(a[i] - a[i - 1]) / step);
  return { width: crossing(0.1) - crossing(0.9), steep };
}

function edgeGate(opacity: (ray: Ray) => number, label: string) {
  let ok = true;
  for (const eye of [0.6, 1.6]) for (const wall of [15, 60, 200]) {
    const rows = Array.from({ length: 24 }, (_, h) => edge(opacity, eye, wall, h)).sort((a, b) => a.width - b.width);
    const median = (rows[11].width + rows[12].width) / 2, min = rows[0].width;
    const steep = Math.max(...rows.map(row => row.steep));
    console.log(label, eye, wall, ...[median, min, steep].map(n => n.toFixed(4)));
    ok &&= median >= 10 && min >= 6 && steep <= 0.5;
  }
  return ok;
}

test("mist edge over 24 headings rejects the trial and clears every lens and wall gate", limits, async () => {
  assert.equal(edgeGate(trial, "trial"), false);
  const { mistOpacity } = await import("../src/weatherMath.ts");
  assert.ok(edgeGate(ray => mistOpacity(ray, defaults), "mist"));
});

test("16 versus 400 intervals, continuous mean at 40 m, stairs, holes, vertical and still air", limits, async () => {
  const { mistOpacity, opacity } = await import("../src/weatherMath.ts");
  let error = 0, join = 0;
  for (const eye of [0.6, 1.6]) for (let h = 0; h < 24; h++) {
    for (const wall of [15, 60, 200]) for (const pitch of [-90, -30, -10, -6, -3, -2, -1, 0, 1, 2, 3, 5, 10, 30, 90]) {
      const ray = column(eye, wall, h, pitch);
      const a = mistOpacity(ray, defaults);
      error = Math.max(error, Math.abs(a - mistOpacity(ray, defaults, 400)));
      const at = (distance: number) => mistOpacity({ ...ray, distance }, defaults);
      join = Math.max(join, Math.abs(at(40.001) - at(39.999)));
      assert.ok(Number.isFinite(mistOpacity({ ...ray, floor: x => x < 0 ? -4 : Math.floor(x) * 0.2 }, defaults)));
    }
  }
  console.log("max error and join", error, join);
  assert.ok(error < 0.04 && join < 0.01);
  const ray = column(1.6, 60, 1, 0);
  const still = { ...defaults, drift: 0 };
  assert.equal(opacity(ray, still), opacity(ray, { ...still, t: 17 }));
  assert.equal(opacity(ray, { ...still, amount: 0 }), mistOpacity(ray, still));
  assert.equal(opacity(ray, { ...still, low: 0 }), 1 - Math.exp(-Math.pow(0.96, 1.15)));
  assert.equal(opacity(ray, { ...still, weight: 0 }), 0);
});

test("20 rays through the TSL density, fog and closed-form tail agree with the CPU twin", limits, async () => {
  const { weather, tsl: { float } } = await modules();
  const { evaluate } = await import("./evaluateNode.ts");
  const { AIR, opacity, mistSample, scaleHeight } = await import("../src/weatherMath.ts");
  for (let i = 0; i < 20; i++) {
    const w = { ...defaults, weight: (i + 1) / 20, t: i, amount: i % 3 ? 1 : 0, low: i % 4 ? 0.5 : 0 };
    const ray = column(i % 2 ? 1.6 : 0.6, [15, 60, 200][i % 3], i, (i - 7) * 0.5);
    const near = Math.min(AIR.march, ray.distance), H = scaleHeight(w);
    const read = (v: import("three/webgpu").Node<"float">) => evaluate(v as never, 0);
    let tau = read(weather.fogNode(float(ray.distance), float(w.reach), float(w.amount * w.weight)));
    let last = 0;
    for (let j = 1; j <= AIR.steps; j++) {
      const end = near * (j / AIR.steps) ** AIR.stepPower;
      const mid = (last + end) / 2;
      const { height, bank, body } = mistSample(ray, w, mid);
      tau += (end - last) * read(weather.densityNode(float(height), float(mid), float(bank), float(body),
        float(H), float(w.low * w.weight)));
      last = end;
    }
    const y = mistSample(ray, w, near).height;
    tau += read(weather.tailNode(float(y), float(ray.dir[1]), float(ray.distance - near), float(H), float(w.low * w.weight)));
    assert.ok(Math.abs(1 - Math.exp(-tau) - opacity(ray, w)) < 1e-6, "ray " + i);
  }
});

test("weather problems are visible on swaps and silent for noFx", limits, async t => {
  const { phone } = await modules();
  const e = { layers: [[]], gpu: { backend: "webgl2" }, splats: {}, debugNoGlow: true } as unknown as Engine;
  t.after(() => e.effects?.dispose());
  const fog = { items: [defaults], glow: 0, glowKey: 2 };
  phone.replaceEffects(e, fog);
  assert.match(e.weatherProblem!, /EFFECTS\[0\].*WebGL2/);
  assert.equal(e.weather, undefined);
  phone.replaceEffects(e, undefined);
  assert.equal(e.weatherProblem, undefined);
  e.debugNoFx = true;
  phone.replaceEffects(e, fog);
  assert.equal(e.effects, undefined);
  assert.equal(e.weatherProblem, undefined);
});

test("zero weather returns encoded scan over background, and held mist fills road gaps", limits, async () => {
  const { weather, tsl: { vec3, float } } = await modules();
  const { evaluate } = await import("./evaluateNode.ts");
  const { AIR } = await import("../src/weatherMath.ts");
  const { flatAir } = await import("../src/air.ts");
  assert.equal(flatAir(0).airOpen[0], AIR.fallback);
  const bg = [0.01, 0.4, 0.99] as const, rgb = [0.72, 0.03, 0.12] as const;
  for (const a of [0, 0.1, 0.5, 0.9, 1]) {
    const output = weather.composeNode(vec3(...rgb).mul(a), float(a), vec3(...bg), vec3(0.25),
      float(1), float(0), float(1), vec3(0), float(1));
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(evaluate(output as never, i) - (a * rgb[i] + (1 - a) * bg[i])) < 1 / 255);
    }
  }
  const road = weather.composeNode(vec3(0), float(0), vec3(...bg), vec3(0.25),
    float(1), float(1), float(1), vec3(0), float(0));
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(evaluate(road as never, i) - 0.5371) < 1 / 255);
});

test("graphics block fog swaps only and WebGL2 explains the missing depth output", limits, async t => {
  const { phone, weather } = await modules();
  const e = { layers: [[]], gpu: { backend: "webgpu" }, hasGraphics: true, splats: {}, debugNoGlow: true } as unknown as Engine;
  t.after(() => e.effects?.dispose());
  phone.replaceEffects(e, undefined);
  assert.equal(e.weatherProblem, undefined);
  assert.equal(e.weather, undefined);
  phone.replaceEffects(e, { items: [defaults], glow: 0, glowKey: 2 });
  assert.match(e.weatherProblem!, /EFFECTS\[0\].*graphics.*Remove the fog or the graphics/);
  assert.equal(e.weather, undefined);
  phone.replaceEffects(e, undefined);
  assert.equal(e.weatherProblem, undefined);
  assert.match(weather.weatherProblem({ ...e, hasGraphics: false, gpu: { ...e.gpu, backend: "webgl2" } })!, /WebGL2.*depth output/);
});

test("weather widths track the short side at 720p, 1080p and 4K in both orientations", limits, async () => {
  const { weatherLods } = await import("../src/weatherMath.ts");
  for (const short of [720, 1080, 2160]) {
    const long = short * 16 / 9;
    const levels = weatherLods(long, short);
    assert.deepEqual(levels, weatherLods(short, long));
    for (const [lod, width] of [[levels.local, 64], [levels.wide, 256], [levels.blur, 4]]) {
      assert.ok(Math.abs(2 ** lod / short - width / 1080) < 1e-9);
    }
  }
});

test("empty sky fades to air through sparse mips and sky optical depth matches the twin", limits, async () => {
  const { weather, tsl: { vec3, float } } = await modules();
  const { evaluate } = await import("./evaluateNode.ts");
  const { skyOpacity, AIR, scaleHeight, mistOpacity } = await import("../src/weatherMath.ts");
  const read = (node: unknown) => evaluate(node as never, 0);
  for (const a of [0, 1e-6, 0.0001, 0.001, 0.1, 0.5, 1]) {
    const sample = weather.surroundingNode(vec3(0.5 * a), float(a), vec3(0.8));
    const gray = ((0.5 + 0.055) / 1.055) ** 2.4;
    assert.ok(Math.abs(read(sample) - (0.8 * (1 - a) + gray * a)) < 1e-6);
  }
  for (const y of [0, 0.01, 0.3, 1]) {
    const ray: Ray = { origin: [0, 1.6, 0], dir: [Math.sqrt(1 - y * y), y, 0], distance: AIR.march };
    for (const w of [defaults, { ...defaults, low: 0 }, { ...defaults, amount: 0 }]) {
      const through = 1 - mistOpacity(ray, w);
      const sky = read(weather.skyFogNode(float(y), float(w.amount)));
      const tail = read(weather.skyTailNode(float(1.6 + y * AIR.march), float(y), float(scaleHeight(w)), float(w.low)));
      assert.ok(Math.abs(skyOpacity(ray, w) - (1 - through * Math.exp(-sky - tail))) < 1e-6);
    }
  }
});

test("cover thinning is off by default and can reduce only distance fog under a roof", limits, async () => {
  const { AIR, opacity, fogDepth, mistOpacity } = await import("../src/weatherMath.ts");
  const { weather, tsl: { float } } = await modules();
  const { evaluate } = await import("./evaluateNode.ts");
  const ray = { ...column(1.6, 60, 0, 0), open: () => 0 };
  assert.equal(AIR.coverThinning, 0);
  const fog = { ...defaults, low: 0 };
  assert.equal(opacity(ray, fog), 1 - Math.exp(-fogDepth(60, fog)));
  for (const open of [0, 0.5, 1]) {
    const fraction = 1 - 0.6 * (1 - open);
    const actual = opacity({ ...ray, open: () => open }, defaults, 0.6);
    assert.ok(Math.abs(actual - (1 - (1 - mistOpacity(ray, defaults)) * Math.exp(-fogDepth(60, defaults) * fraction))) < 1e-7);
    assert.equal(evaluate(weather.coverNode(float(open), 0.6) as never, 0), fraction);
  }
});

test("partial distance blur keeps its footprint and zero fog leaves the scan sharp", limits, async () => {
  const { weather, tsl: { float } } = await modules();
  const { evaluate } = await import("./evaluateNode.ts");
  const { weatherLods } = await import("../src/weatherMath.ts");
  for (const short of [720, 1080, 2160]) {
    const { blur } = weatherLods(short, short * 16 / 9);
    const lod = (amount: number) => evaluate(weather.blurLodNode(float(amount), blur) as never, 0);
    assert.equal(lod(0), 0);
    for (const amount of [0.5, 0.75, 1]) {
      assert.ok(Math.abs(2 ** lod(amount) / short - 2 ** (2 * amount) / 1080) < 1e-8);
    }
  }
});

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { FilmDef, FilmState, PortalLook } from "../src/track.ts";
import type { Engine, PlaceObject } from "../src/phone.ts";
import type { GpuArrays, SplatCollection as Collection } from "@sparkjsdev/radix";

const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const THREE = await import("three/webgpu");
const { ArrayData, GpuSplats, SplatCollection, SplatGenerator, TSL } = await import("@sparkjsdev/radix");
const { renderFrame } = await import("../src/phone.ts");
const { createFx } = await import("../src/fxlib.ts");
const { discSide, portalPasses, createPortalFx } = await import("../src/portalFx.ts");
const { shaderBuilder } = await import("./shaderBuilder.mts");
hook.deregister();

const look: PortalLook = { ring: 32, sparks: 16, trail: 4, haze: 3, hazeRgb: [1, 0.5, 0.1], spin: 2,
  ember: [[1, 1, 1], [1, 0.4, 0], [0.4, 0, 0]], emberGain: 3, glow: 0.6, glowKey: 1.1,
  light: 1, lightTint: [[1, 0.8, 0.4], [0.2, 0.1, 0]], peel: true };
const matrix = new THREE.Matrix4();
const film: FilmDef = { far: 200, extSplats: true, look, places: ["a", "b", "c"].map(name => ({name, files: [], matrix: matrix.toArray()})),
  portals: [{ from: 0, to: 1, radius: 1, ground: -1, matrix: matrix.toArray(), clock: { ignite: 1, openS: 1, close: 3, closeS: 1 } }] };
const state: FilmState = { portal: 0, place: 0, t: 2, radius: 0.5, planeDist: 2 };

test("disc segment classification from both sides, including the rim and the plane", () => {
  for (const sign of [-1, 1]) {
    const side = (x: number, z: number) => discSide([0, 0, 2 * sign], [x, 0, z * sign], [0, 0, 0], [0, 0, 1], 1);
    assert.equal(side(0, -3), "through");
    assert.equal(side(5, -3), "outside");
    assert.equal(side(0, 1), "front");
    assert.equal(side(2.5, -3), "through");
    assert.equal(side(0, 0), "front");
  }
  assert.equal(discSide([2, 1, 0], [-3, 1, 0], [0, 1, 0], [1, 0, 0], 1), "through");
});

test("open discs draw far then near only from the current place's face", () => {
  const plan = (overrides: Partial<FilmState>) => portalPasses(film, { ...state, ...overrides });
  assert.deepEqual(plan({ radius: 0.005 }), [{ place: 0, cut: "none" }]);
  assert.deepEqual(plan({}), [{ place: 1, cut: "keepThrough" }, { place: 0, cut: "dropThrough" }]);
  assert.deepEqual(plan({ place: 1, planeDist: -2, radius: 0.012 }), [{ place: 0, cut: "keepThrough" }, { place: 1, cut: "dropThrough" }]);
  assert.deepEqual(plan({ planeDist: -2 }), [{ place: 0, cut: "none" }]);
  assert.deepEqual(plan({ place: 2 }), [{ place: 2, cut: "none" }]);
});

test("a frame clears once, draws the sky, sorts each visible place, then blooms the reference", { timeout: 10000 }, async () => {
  const events: string[] = [];
  const cam = new THREE.PerspectiveCamera();
  const view = (name: string) => ({
    name, collection: SplatCollection.EMPTY as Collection,
    async sort(camera: typeof cam) {
      assert.equal(camera, cam);
      events.push(`sort ${name} ${this.collection.count}`);
      return this.collection;
    },
    apply(order: Collection) { assert.equal(order, this.collection); },
  });
  const near = view("near"), far = view("far");
  const splats = { collection: SplatCollection.EMPTY, view: near };
  const fx = createPortalFx(film);
  const scalar = () => ({ value: 0 });
  const strengths: number[] = [];
  const engine = {
    film, refCam: cam, gpu: { backend: "webgl2" }, splats, portals: { near, far, fx },
    layers: [3, 5].map((count, place) => [{ kind: "sky", place, visible: true, object: { count, generator: {} } }]),
    renderer: {
      autoClear: true, setRenderTarget() {}, setClearColor() {}, clear() { events.push("clear"); },
      render(_scene: unknown, camera: typeof cam) {
        assert.equal(camera, cam);
        assert.equal(this.autoClear, false);
        events.push(`draw ${splats.view.name}`);
      },
      getContext: () => ({ finish() {} }),
    },
    cam: {}, clear: 0, bgSky: {}, skyQuad: () => events.push("sky"),
    dof: { focus: scalar(), apertureTan: scalar() }, effectsGlow: 0,
    glow: (strength: number) => { events.push("bloom"); strengths.push(strength); },
    passA: { table: [], uniforms: { seed: scalar() }, quad: { render: () => events.push("sensor") } },
    passB: { uniforms: { gain: scalar(), wb: { value: new THREE.Vector3() }, sharpen: scalar(), noiseAmt: scalar(), seed: scalar() },
      quad: { render: () => events.push("isp") } },
  } as unknown as Engine;
  const draw = async (filmState: FilmState) => {
    events.length = 0;
    await renderFrame(engine, { frame: 10, pos: [0, 0, filmState.planeDist], quat: [0, 0, 0, 1], pupilMm: 4,
      focus: 2, film: filmState, ev: 0, wb: [1, 1, 1], qTab: [] }, "meter");
    assert.equal(engine.renderer.autoClear, true);
    return [...events];
  };
  const open = ["clear", "sky", "sort far 5", "draw far", "sort near 102", "draw near", "bloom", "sensor", "isp"];
  assert.deepEqual(await draw(state), open);
  assert.deepEqual(await draw({ ...state, t: 9, radius: 0, place: 1, planeDist: -0.1 }),
    ["clear", "sky", "sort near 5", "draw near", "bloom", "sensor", "isp"]);
  assert.ok(strengths[1] < strengths[0]);
  assert.deepEqual(await draw(state), open);
  assert.equal(strengths[2], strengths[0]);

  const morphFilm = { ...film, portals: [{ ...film.portals[0], morphOnly: true }] };
  engine.film = morphFilm;
  engine.portals!.fx = createPortalFx(morphFilm);
  engine.effects = createFx({ items: [{ kind: "morph", via: 0, place: 0, to: 1, mask: 0, center: [0, 0, 0],
    t0: 1, dur: 2, style: 1, radius: 2, softness: 0.3 }], glow: 0, glowKey: 1 }, 1);
  for (const [t, place, count] of [[0, 0, 3], [2, 0, 8], [3, 1, 5], [2, 0, 8], [0, 0, 3]]) {
    const events = await draw({ ...state, t, place, ...(t === 2 && { morph: 0 }) });
    assert.deepEqual(events.filter(e => e.startsWith("sort")), [`sort near ${count}`]);
    assert.equal(engine.portals!.fx.ring, undefined);
  }
});

test("morph readers preserve covariance and apply complementary masks in the unfolded world", { timeout: 10000 }, () => {
  const it = { kind: "morph" as const, place: 0, to: 1, via: 0, mask: 0, center: [3, 2, 1],
    t0: 0, dur: 4, style: 1 as const, radius: 3, softness: 0.6 };
  const fx = createFx({ items: [it], glow: 0, glowKey: 1 }, 1);
  fx.update(2, new THREE.Vector3());
  const { Fn, vec3, vec4, uint, uniform } = TSL;
  for (const target of [false, true]) {
    const generator = { generateCovSplat: () => GpuSplats.CovSplat(vec3(1), vec3(1), vec3(0), vec3(0.4), 0.8, vec3(0, 1, 0), uint(0)) };
    const entry: PlaceObject = { kind: "effect", place: Number(target), visible: true, object: { generator, count: 1 } };
    const object = fx.morphObject(0, entry);
    assert.equal(fx.morphObject(0, entry), object);
    for (const language of ["GLSL", "WGSL"] as const) {
      const code = shaderBuilder(language)(Fn(() => {
        const world = uniform(new THREE.Matrix4().makeTranslation(5, 0, -6)).setName("placeToWorld");
        const context = { ...SplatGenerator.context, objectToWorld: world };
        const s = object.generator.generateCovSplat!(uint(0), context);
        return vec4(s.get("rgb"), s.get("opacity"));
      })());
      assert.match(code, /placeToWorld/);
      assert.match(code, /mlSphereMask/);
      assert.equal(code.includes("mlFireColor"), target);
      assert.match(code, target ? /\.opacity \* nodeVar\d+ \)/ : /\.opacity \* \( 1\.0 - nodeVar\d+ \)/);
    }
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`ring, capture peel and both portal cuts build to ${language}`, () => {
    const compile = shaderBuilder(language);
    const { Fn, vec3, vec4, float, uniform } = TSL;
    const index = uniform(0, "uint");
    const base = { generateSplat: () => GpuSplats.Splat(vec3(1), vec3(0.02), vec4(0,0,0,1), vec3(1), float(1), index) };
    const data = new ArrayData({ count: 1 });
    // The fixture's generator supplies the splat directly, so it needs no GPU texture.
    const capture: PlaceObject = { kind: "capture", visible: true, file: 0, place: 0, matrix,
      data, arrays: data as unknown as GpuArrays, object: { generator: base, count: 1 } };
    const portals = createPortalFx(film);
    const cam = new THREE.PerspectiveCamera();
    cam.position.z = 2;
    cam.updateMatrixWorld();
    portals.update(state, cam);
    const ring = portals.ring!;
    assert.equal(ring.count, 99);
    const modified = portals.objectFor(capture);
    const added = { ...capture, kind: "added" as const, file: 1, object: { ...capture.object } };
    const snow = portals.objectFor(added);
    assert.notEqual(snow.generator, added.object.generator);
    for (const obj of [ring, modified, snow]) {
      const shader = compile(Fn(() => {
        const s = obj.generator.generateSplat!(index);
        return vec4(s.get("center").add(s.get("scales")).add(s.get("rgb")), s.get("opacity"));
      })());
      assert.match(shader, /747796405u/);
      assert.doesNotMatch(shader, /undefined|NaN/);
    }
    for (const cut of ["keepThrough", "dropThrough"] as const) {
      const shader = compile(Fn(() => {
        const out = portals.clip(cut)(GpuSplats.toCov(base.generateSplat()));
        return vec4(out.get("center"), out.get("opacity"));
      })());
      assert.match(shader, /dot\(/);
    }
    portals.update({ ...state, t: 9, radius: 0, place: 1, planeDist: -2 }, cam);
    assert.equal(portals.ring, undefined);
    portals.update(state, cam);
    assert.equal(portals.ring, ring);
    assert.equal(portals.objectFor(capture), modified);
  });
}

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { GfxConfig } from "../src/gfxPlan.ts";
import type { Engine } from "../src/phone.ts";

const review = new URL("../../review/package.json", import.meta.url).href;
registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
const THREE = await import("three/webgpu");
const { uniform } = await import("three/tsl");
const { SplatCollection, SplatRenderer } = await import("@sparkjsdev/radix");
const limit = { timeout: 10000 };

test("default graphics stay idle and fit follows the flag, kind or design", limit, async () => {
  const { needsFit } = await import("../src/gfxDesign.ts");
  const cfg = (items: unknown[], fit?: boolean) => ({ items, fit }) as GfxConfig;
  assert.equal(needsFit(cfg([])), false);
  assert.equal(needsFit(cfg([], true)), false);
  assert.equal(needsFit(cfg([{ kind: "label" }], true)), true);
  for (const kind of ["sign", "label", "dimension", "title", "route", "ticker"]) {
    assert.equal(needsFit(cfg([{ kind }])), false);
    assert.equal(needsFit(cfg([{ kind, design: kind === "route" ? "ribbon" : "classic" }])), false);
    assert.equal(needsFit(cfg([{ kind, design: "alternate" }], false)), true);
  }
  assert.equal(needsFit(cfg([{ kind: "future" }], false)), true);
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

for (const enabled of [true, false]) test(`frame order and layer state with fit ${enabled ? "on" : "off"} on every seek`, limit, async () => {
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
  const events: string[] = [];
  const targets = new Map([[e.rtRef, "splats"]]);
  if (fit) {
    targets.set(fit.pieces, "pieces");
    targets.set(fit.reference, "reference");
  }
  const target = () => targets.get(renderer.getRenderTarget()!);
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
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
    await renderFrame(e, { frame, focus: 3, pupilMm: 4, pos: [0, 0, 0], quat: [0, 0, 0, 1],
      qTab: [], ev: 0, wb: [1, 1, 1] }, "meter");
    assert.deepEqual(events, enabled ? ["clear pieces 0", "pieces 4", "pieceMoments quad", "blurredPiece quad",
      "clear splats 0", "splats 1", "clear reference 1", "sky reference", "reference quad", "reference 8"]
      : ["clear splats 1", "sky splats", "splats 1"]);
    assert.equal(renderer.getMRT(), null);
    assert.equal(e.refCam.layers.mask, 1);
    assert.equal(renderer.autoClear, true);
  }
  fit?.dispose();
  e.rtRef.dispose();
  e.rtA.dispose();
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

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { TickerItem } from "../src/gfxPlan.ts";

const review = new URL("../../review/package.json", import.meta.url).href;
const coreSrcUrl = new URL("../src/", import.meta.url).href;
const stubJson: Record<string, string> = {
  "stub:scene.json": JSON.stringify({
    scale: 1,
    flipX: false,
    rot: [0, 0, 0],
    floor: 0,
    room: { C: [0, 0], A: [1, 0], N: [0, 1] },
  }),
  "stub:floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "stub:floors.json": "[]",
};

const hook = registerHooks({
  resolve(name, context, next) {
    if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) {
      return next(name, { ...context, parentURL: review });
    }
    if (context.parentURL?.startsWith(coreSrcUrl)) {
      if (name === "./scene.json") return { url: "stub:scene.json", shortCircuit: true };
      if (name === "./generated/floor.json") return { url: "stub:floor.json", shortCircuit: true };
      if (name === "./generated/floors.json") return { url: "stub:floors.json", shortCircuit: true };
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url in stubJson) {
      return { format: "json", source: stubJson[url], shortCircuit: true };
    }
    return next(url, context);
  },
});

const THREE = await import("three/webgpu");
const { SplatCollection, SplatRenderer } = await import("@sparkjsdev/radix");
const { shaderHarness } = await import("./shaderBuilder.mts");
const { fitSurfaces } = await import("../src/fitLight.ts");
const { createFx } = await import("../src/fxlib.ts");
await import("../src/phone.ts"); // Register the phone's projection.
const { buildGfx, createBasicMaterial, createCutoutMaterial, createRouteMaterial, createTexMaterial, rawColor } =
  await import("../src/gfx.ts");
const { createTickerMaterial, createTickerTextures, makeTicker } = await import("../src/gfxTicker.ts");
const { messageCells } = await import("../src/gfxPlan.ts");
hook.deregister();

const makeRtRef = () =>
  new THREE.RenderTarget(64, 32, {
    type: THREE.HalfFloatType,
    colorSpace: THREE.NoColorSpace,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });

const buildShaders = (language: "WGSL" | "GLSL", mesh: InstanceType<typeof THREE.Mesh>) => {
  const renderer = new THREE.WebGPURenderer({
    canvas: { width: 64, height: 32, style: {} } as HTMLCanvasElement,
    forceWebGL: language === "GLSL",
  });
  Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false });
  Object.assign(renderer.backend, { capabilities: { getUniformBufferLimit: () => 65536 } });
  const backend = renderer.backend as unknown as { utils?: { getTextureSampleData?: () => object } };
  (backend.utils ??= {}).getTextureSampleData = () => ({ primarySamples: 1 });
  const rtRef = makeRtRef();
  renderer.setRenderTarget(rtRef);
  const Builder = THREE[language === "GLSL" ? "GLSLNodeBuilder" : "WGSLNodeBuilder"];
  const builder = new Builder(mesh, renderer) as InstanceType<typeof Builder> & {
    build(): void;
    vertexShader: string;
    fragmentShader: string;
  };
  Object.assign(builder, { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() });
  builder.build();
  rtRef.dispose();
  return { vertexShader: builder.vertexShader, fragmentShader: builder.fragmentShader };
};

const makeRouteGeometry = () => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0], 3));
  g.setAttribute("offs", new THREE.Float32BufferAttribute([0, 0, -0.5, 0, 0, 0.5, 0, 0, -0.5, 0, 0, 0.5], 3));
  g.setAttribute("arrowF", new THREE.Float32BufferAttribute([0, 0, 1, 1], 1));
  g.setAttribute("sAlong", new THREE.Float32BufferAttribute([0, 0, 1, 1], 1));
  g.setAttribute("across", new THREE.Float32BufferAttribute([-1, 1, -1, 1], 1));
  g.setIndex([0, 2, 1, 1, 2, 3]);
  return g;
};

const sampleTickerItem: TickerItem = {
  kind: "ticker",
  name: "test-ticker",
  t0: 1,
  faceToward: { u: 0, v: 5 },
  from: { u: -4, v: 0 },
  to: { u: 4, v: 0 },
  y: 3,
  message: "TEST {2} ",
  bullets: { "2": { bg: "#2f7dd1", fg: "#ffffff" } },
  rods: { toY: 4.5, every: 3 },
};

test("rawColor keeps raw channel values without sRGB-to-linear conversion", { timeout: 30_000 }, () => {
  const c = rawColor([0.5, 0.25, 0.125]);
  assert.equal(c.r, 0.5);
  assert.equal(c.g, 0.25);
  assert.equal(c.b, 0.125);
  const gray = rawColor(0.2);
  assert.equal(gray.r, 0.2);
  assert.equal(gray.g, 0.2);
  assert.equal(gray.b, 0.2);
});

test("ticker textures store raw RGBA data with bottom row first and expected filters", { timeout: 30_000 }, () => {
  const { data, W, rows } = messageCells(sampleTickerItem);
  const { tMsg, tMsgAvg } = createTickerTextures(data, W, rows);
  for (const tex of [tMsg, tMsgAvg]) {
    assert.equal(tex.colorSpace, THREE.NoColorSpace);
    assert.equal(tex.flipY, false);
    assert.equal(tex.premultiplyAlpha, false);
    assert.equal(tex.wrapS, THREE.RepeatWrapping);
  }
  assert.equal(tMsg.magFilter, THREE.NearestFilter);
  assert.equal(tMsg.minFilter, THREE.NearestFilter);
  assert.equal(tMsg.generateMipmaps, false);
  assert.equal(tMsgAvg.magFilter, THREE.LinearFilter);
  assert.equal(tMsgAvg.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(tMsgAvg.generateMipmaps, true);
  tMsg.dispose();
  tMsgAvg.dispose();
});

test("route and ticker materials expose expected uniform names and opaque depth settings", { timeout: 30_000 }, () => {
  const route = createRouteMaterial({
    every: 1.6,
    base: [0.9, 0.4, 0.1],
    light: [0.96, 0.77, 0.66],
    edge: [0.95, 0.95, 0.95],
  });
  assert.deepEqual(Object.keys(route.uniforms).sort(), ["cBase", "cEdge", "cLight", "uArrow", "uEvery", "uFlow"]);
  assert.equal(route.material.transparent, false);
  assert.equal(route.material.depthTest, true);
  assert.equal(route.material.depthWrite, true);
  assert.equal(route.material.toneMapped, false);
  assert.equal(route.material.fog, false);
  assert.equal(route.material.side, THREE.DoubleSide);
  route.material.dispose();

  const { data, W, rows } = messageCells(sampleTickerItem);
  const { tMsg, tMsgAvg } = createTickerTextures(data, W, rows);
  const ticker = createTickerMaterial({
    tMsg,
    tMsgAvg,
    cols: 120,
    rows,
    msgCols: W,
    module: 32,
    nModules: 4,
  });
  assert.deepEqual(Object.keys(ticker.uniforms).sort(), [
    "cols",
    "module",
    "msgCols",
    "nModules",
    "rows",
    "scrollCols",
    "tMsg",
    "tMsgAvg",
    "uPower",
    "uTime",
  ]);
  assert.equal(ticker.material.transparent, false);
  assert.equal(ticker.material.depthTest, true);
  assert.equal(ticker.material.depthWrite, true);
  assert.equal(ticker.material.toneMapped, false);
  assert.equal(ticker.material.fog, false);
  ticker.material.dispose();
  tMsg.dispose();
  tMsgAvg.dispose();
});

test("makeTicker builds opaque depth-writing meshes and steps clock and scroll cleanly", { timeout: 30_000 }, () => {
  const scene = new THREE.Scene();
  const built = makeTicker({ scene } as unknown as Engine, sampleTickerItem, [1, 1, 1]);
  assert.equal(built.objects.length, 1);
  assert.equal(scene.children.length, 1);

  const materials: InstanceType<typeof THREE.Material>[] = [];
  built.objects[0].traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      materials.push(...list);
    }
  });
  assert.ok(materials.length >= 4);
  for (const mat of materials) {
    assert.ok(mat instanceof THREE.NodeMaterial);
    assert.equal(mat.transparent, false);
    assert.equal(mat.depthTest, true);
    assert.equal(mat.depthWrite, true);
    assert.equal(mat.toneMapped, false);
    assert.equal(mat.fog, false);
  }
  assert.doesNotThrow(() => {
    built.step(0);
    built.step(2.5);
  });
});

test("buildGfx builds label, route, and ticker items on a WebGPURenderer-shaped engine", { timeout: 30_000 }, async () => {
  const prevDoc = globalThis.document;
  const fakeCtx = {
    canvas: { width: 100, height: 40 },
    font: "",
    fillStyle: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform() {},
    drawImage() {},
    fillRect() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillText() {},
    measureText: (s: string) => ({ width: s.length * 10, actualBoundingBoxAscent: 20 }),
  };
  const fakeDoc = {
    createElement: () => {
      const c = { width: 2, height: 2, getContext: () => ({ ...fakeCtx, canvas: c }) };
      return c;
    },
    fonts: {
      forEach: (cb: (f: { family: string; status: string }) => void) => {
        cb({ family: "Gfx Head", status: "loaded" });
        cb({ family: "Gfx Body", status: "loaded" });
      },
    },
  };
  (globalThis as unknown as { document: unknown }).document = fakeDoc;
  try {
    let anisotropyCalls = 0;
    const scene = new THREE.Scene();
    const fakeEngine = {
      scene,
      renderer: {
        getMaxAnisotropy: () => {
          anisotropyCalls += 1;
          return 8;
        },
      },
    } as unknown as Engine;
    const gfx = await buildGfx(fakeEngine, {
      items: [
        {
          kind: "label",
          name: "beam",
          t0: 0.5,
          faceToward: { u: 0, v: 5 },
          at: { u: 0, v: 0, y: 2 },
          w: 1.6,
          h: 0.6,
          text: "Steel beam",
          anchor: { u: 0.4, v: 0, y: 2.2 },
        },
        {
          kind: "route",
          name: "walkway",
          t0: 0,
          from: { u: 0, v: 0 },
          to: { u: 6, v: 0 },
          step: 1,
          h: [0, 0, 0, 0, 0, 0, 0],
        },
        sampleTickerItem,
      ],
      light: { exposure: 1, wb: [1, 1, 1] },
      textured: false,
      fonts: { head: "Archivo", headWeight: 800, body: "Source Sans 3", bodyWeight: 500 },
      colors: { plate: "#20242a", accent: "#ff7a29", ink: "#f2f2f2", inkDim: "#b8bec6" },
    });
    assert.ok(anisotropyCalls >= 1);
    assert.ok(gfx.objects.length >= 4);
    const canvasTextures: InstanceType<typeof THREE.Texture>[] = [];
    for (const root of gfx.objects) {
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          assert.ok(mat instanceof THREE.NodeMaterial);
          assert.equal(mat.transparent, false);
          assert.equal(mat.depthTest, true);
          assert.equal(mat.depthWrite, true);
          assert.equal(mat.toneMapped, false);
          assert.equal(mat.fog, false);
          if ("map" in mat && mat.map instanceof THREE.Texture) {
            canvasTextures.push(mat.map);
          }
        }
      });
    }
    assert.ok(canvasTextures.length >= 1);
    for (const tex of canvasTextures) {
      assert.equal(tex.colorSpace, THREE.NoColorSpace);
      assert.equal(tex.premultiplyAlpha, false);
      assert.equal(tex.anisotropy, 8);
      assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
      assert.equal(tex.generateMipmaps, true);
    }
    assert.doesNotThrow(() => {
      gfx.update(0);
      gfx.update(2.0);
    });
  } finally {
    (globalThis as unknown as { document: unknown }).document = prevDoc;
  }
});

test("graphics bake once per fitted item and keep the ribbon and LED shaders when seeking", { timeout: 10000 }, async t => {
  const previous = globalThis.document;
  Object.assign(globalThis, { document: { fonts: [
    { family: "Gfx Head", status: "loaded" }, { family: "Gfx Body", status: "loaded" },
  ] } });
  t.after(() => { globalThis.document = previous; });
  for (const fit of [false, true]) {
    const { renderer } = shaderHarness("WGSL");
    const splats = Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY });
    const scene = new THREE.Scene();
    scene.add(splats);
    const e = { renderer, scene, splats, refCam: new THREE.PerspectiveCamera(), layers: [[]], gpu: { backend: "webgpu" },
      fit: { depth: new THREE.Texture() }, dof: { apertureTan: { value: 0 } }, clear: 0 } as unknown as Engine;
    if (fit) e.effects = createFx({ glowKey: 1, glow: 0, items: [
      { kind: "night", place: 0, t0: 1, fall: 2, tDawn: 8, rise: 2, sky: null, pick: null, stars: null },
    ] }, 1);
    const faces: number[][] = [];
    renderer.render = (_, camera) => { faces.push(camera.getWorldPosition(new THREE.Vector3()).toArray()); };
    renderer.clear = () => {};
    renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
    const gfx = await buildGfx(e, { fit, items: [
      { kind: "route", design: "alternate", name: "path", from: { u: 0, v: 0 }, to: { u: 6, v: 0 },
        step: 1, h: [1], t0: 0 }, sampleTickerItem,
    ], theme: "horror", light: { exposure: 0.8, wb: [1, 0.9, 0.9] }, textured: false,
    fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
    colors: { plate: "#888888", accent: "#bb4422", ink: "#ffffff", inkDim: "#eeeeee" } });
    assert.deepEqual(faces.slice(0, 6), Array(6).fill([3, 1.025, 0]));
    if (fit) assert.deepEqual(faces.slice(6), Array(6).fill([0, 3, 0]));
    const [ribbon, ticker] = gfx.objects;
    const face = ticker.children[1] as InstanceType<typeof THREE.Mesh>;
    const mesh = ribbon as InstanceType<typeof THREE.Mesh>;
    assert.ok(!Array.isArray(mesh.material));
    assert.ok(!Array.isArray(face.material));
    assert.ok(fitSurfaces.has(mesh.material));
    assert.equal(fitSurfaces.has(face.material), fit);
    const surf = fitSurfaces.get(mesh.material)!;
    for (const time of [3, 1, 3]) {
      gfx.update(time);
      const midReadout = time + 0.006;
      e.effects?.update(midReadout, e.refCam.position);
      assert.equal(surf.clock.value, fit ? midReadout : time);
      assert.equal(faces.length, fit ? 12 : 6);
    }
    for (const language of ["WGSL", "GLSL"] as const) {
      assert.match(buildShaders(language, mesh).fragmentShader, /vArrow/);
      const shader = buildShaders(language, face).fragmentShader;
      assert.match(shader, /43758\.5/); // ticker's LED variation
      assert.equal(/texture_cube<|uniform\s+samplerCube\s/.test(shader), fit);
    }
    for (const target of e.probeTargets!) target.dispose();
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`phone splats premultiply encoded RGB into the half-float reference in ${language}`, { timeout: 5000 }, t => {
    // Only build shaders. The projected arrays need empty textures for their layout.
    const renderer = { backend: {}, initTexture() {} } as unknown as InstanceType<typeof THREE.WebGPURenderer>;
    const splats = new SplatRenderer({ renderer, method: "splat-walkthrough-phone" });
    t.after(() => splats.dispose());
    const { fragmentShader } = buildShaders(language, splats);
    assert.match(fragmentShader, /dot\( vSplat_uv, vSplat_uv \)/);
    assert.equal(fragmentShader.match(/\bdiscard;/g)?.length, 2); // radius cutoff and minAlpha
    assert.match(fragmentShader, /vSplatRgb \* /);
    assert.doesNotMatch(fragmentShader, /0\.04045/); // sRGBTransferEOTF breakpoint
  });

  test(`route ribbon node material builds cleanly to ${language} with no color-space conversion`, { timeout: 30_000 }, () => {
    const { material } = createRouteMaterial({
      every: 1.6,
      base: [0.9, 0.4, 0.1],
      light: [0.96, 0.77, 0.66],
      edge: [0.95, 0.95, 0.95],
    });
    const geom = makeRouteGeometry();
    const mesh = new THREE.Mesh(geom, material);
    const { vertexShader, fragmentShader } = buildShaders(language, mesh);
    assert.match(vertexShader, language === "GLSL" ? /void main/ : /@vertex/);
    assert.match(fragmentShader, language === "GLSL" ? /void main/ : /@fragment/);
    assert.doesNotMatch(vertexShader, /undefined|NaN/);
    assert.doesNotMatch(fragmentShader, /undefined|NaN/);
    // Vertex shader displaces along offs and passes varyings; fragment uses fwidth and fract for chevrons.
    assert.match(vertexShader, /\boffs\b/);
    assert.match(vertexShader, /\barrowF\b/);
    assert.match(vertexShader, /\bsAlong\b/);
    assert.match(vertexShader, /\bacross\b/);
    assert.match(fragmentShader, /fwidth/);
    assert.match(fragmentShader, /fract/);
    assert.match(fragmentShader, /smoothstep/);
    // Raw colors: no sRGB transfer functions.
    assert.doesNotMatch(fragmentShader, /sRGBTransfer|ColorSpace/);
    geom.dispose();
    material.dispose();
  });

  test(`LED ticker node material builds cleanly to ${language} with valid smoothstep and no reserved names`, { timeout: 30_000 }, () => {
    const { data, W, rows } = messageCells(sampleTickerItem);
    const { tMsg, tMsgAvg } = createTickerTextures(data, W, rows);
    const { material } = createTickerMaterial({
      tMsg,
      tMsgAvg,
      cols: 120,
      rows,
      msgCols: W,
      module: 32,
      nModules: 4,
    });
    const geom = new THREE.PlaneGeometry(4, 0.6);
    const mesh = new THREE.Mesh(geom, material);
    const { vertexShader, fragmentShader } = buildShaders(language, mesh);
    assert.match(vertexShader, language === "GLSL" ? /void main/ : /@vertex/);
    assert.match(fragmentShader, language === "GLSL" ? /void main/ : /@fragment/);
    assert.doesNotMatch(vertexShader, /undefined|NaN/);
    assert.doesNotMatch(fragmentShader, /undefined|NaN/);
    assert.match(fragmentShader, /fwidth/);
    assert.match(fragmentShader, /exp\(/);
    assert.match(fragmentShader, /smoothstep/);
    // Avoid WGSL reserved keyword "module" as a struct field and avoid inverted smoothstep(0.43, 0.27, d).
    if (language === "WGSL") {
      assert.doesNotMatch(fragmentShader, /\bmodule\s*:/);
      assert.doesNotMatch(vertexShader, /\bmodule\s*:/);
      assert.doesNotMatch(fragmentShader, /smoothstep\(\s*0\.43/);
    }
    // Raw colors: no sRGB transfer functions.
    assert.doesNotMatch(fragmentShader, /sRGBTransfer|ColorSpace/);
    geom.dispose();
    material.dispose();
    tMsg.dispose();
    tMsgAvg.dispose();
  });

  test(`standard and alphaTest cutout node materials build cleanly to ${language} with raw colors`, { timeout: 30_000 }, () => {
    const tex = new THREE.CanvasTexture({ width: 8, height: 8 } as HTMLCanvasElement);
    tex.colorSpace = THREE.NoColorSpace;
    tex.premultiplyAlpha = false;
    const geom = new THREE.PlaneGeometry(1, 1);

    const flat = createBasicMaterial([0.3, 0.4, 0.5]);
    const textured = createTexMaterial(tex, [0.9, 0.9, 0.9]);
    const cut = createCutoutMaterial(tex, [0.8, 0.8, 0.8]);

    for (const mat of [flat, textured, cut]) {
      assert.equal(mat.transparent, false);
      assert.equal(mat.depthTest, true);
      assert.equal(mat.depthWrite, true);
      assert.equal(mat.toneMapped, false);
      assert.equal(mat.fog, false);
      const { vertexShader, fragmentShader } = buildShaders(language, new THREE.Mesh(geom, mat));
      assert.match(vertexShader, language === "GLSL" ? /void main/ : /@vertex/);
      assert.match(fragmentShader, language === "GLSL" ? /void main/ : /@fragment/);
      assert.doesNotMatch(vertexShader, /undefined|NaN/);
      assert.doesNotMatch(fragmentShader, /undefined|NaN/);
      assert.doesNotMatch(fragmentShader, /sRGBTransfer|ColorSpace/);
    }
    assert.equal(cut.alphaTest, 0.5);
    assert.equal(cut.side, THREE.DoubleSide);
    const { fragmentShader: cutFrag } = buildShaders(language, new THREE.Mesh(geom, cut));
    assert.match(cutFrag, /discard/);

    geom.dispose();
    flat.dispose();
    textured.dispose();
    cut.dispose();
    tex.dispose();
  });
}

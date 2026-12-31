import { evaluate, type Node as TestNode } from "./evaluateNode.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { ArrowItem, BladeItem, BoardItem, GfxConfig, GfxItem, MarqueeItem, NeonItem, LabelItem, PaintItem, PylonItem, RouteItem, SignItem, TickerItem, V3 } from "../src/gfxPlan.ts";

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
  "stub:afdepth.json": '{"depth":[]}',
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
      if (name === "./generated/afdepth.json") return { url: "stub:afdepth.json", shortCircuit: true };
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
const { GpuSplats, SplatCollection, SplatRenderer, Splats, TSL } = await import("@sparkjsdev/radix");
const { shaderBuilder, shaderHarness } = await import("./shaderBuilder.mts");
const { FACE_GLOW, UNCALIBRATED_BACKLIGHT, backlight, fitSurfaces } = await import("../src/fitLight.ts");
const { toLinear, shoulder } = await import("../src/camera-sim.tsl.ts");
const { createFx } = await import("../src/fxlib.ts");
await import("../src/phone.ts"); // Register the phone's projection.
const { buildGfx, createBasicMaterial, createCutoutMaterial, createRouteMaterial, createTexMaterial, rawColor } =
  await import("../src/gfx.ts");
const { createTickerMaterial, createTickerTextures, makeTicker } = await import("../src/gfxTicker.ts");
const { designOf, designsOf, rankDesigns } = await import("../src/gfxDesign.ts");
const { readPlace } = await import("../src/place.ts");
const { messageCells, routeDefaults, routeState, world } = await import("../src/gfxPlan.ts");
const walk = await import("../src/motion.ts");
hook.deregister();

const arrow: ArrowItem = {
  kind: "arrow", name: "exit", t0: 1, until: 10, at: { u: 0, v: 0, y: 1.4 }, ground: 0.2,
  target: { u: 2, v: 1 },
};
const bearing = (degrees: number, passedAt: number) => ({
  u: Math.cos(degrees * Math.PI / 180), v: Math.sin(degrees * Math.PI / 180), passedAt,
});
const angleBetween = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
for (const [start, end, duration] of [[165, -135, 1], [0, 180, 3]]) {
  test(`arrow turns the short way from ${start} to ${end} in ${duration} s at up to 90 deg/s`, { timeout: 10000 }, async () => {
    const { arrowHeading } = await import("../src/kinds/arrow.ts");
    const at = arrowHeading({ ...arrow, target: "nextTurn" }, [bearing(start, 4), bearing(end, 10)]);
    const delta = angleBetween(start * Math.PI / 180, end * Math.PI / 180);
    const initial = at(4);
    assert.ok(angleBetween(initial, start * Math.PI / 180) < 1e-10);
    assert.ok(angleBetween(at(4 + 1 / walk.FPS), initial) > 0);
    for (let f = 1; f <= duration * walk.FPS; f++) {
      const t = 4 + f / walk.FPS, u = (t - 4) / duration;
      assert.ok(angleBetween(at(t), at(t - 1 / walk.FPS)) * walk.FPS <= Math.PI / 2 + 1e-9);
      assert.ok(Math.abs(angleBetween(at(t), initial) - delta * u * u * (3 - 2 * u)) < 1e-9);
    }
    assert.ok(angleBetween(at(4 + duration), end * Math.PI / 180) < 1e-9);
  });
}

test("an interrupted arrow turn starts from its actual heading at the second switch", { timeout: 10000 }, async () => {
  const { arrowHeading } = await import("../src/kinds/arrow.ts");
  const at = arrowHeading({ ...arrow, target: "nextTurn" }, [bearing(0, 4), bearing(180, 5), bearing(-30, 9)]);
  const interrupted = Math.PI * 7 / 27;
  assert.ok(angleBetween(at(5), interrupted) < 1e-9);
  assert.ok(at(5.01) < at(5) && at(5.01) > interrupted - 0.001);
  assert.ok(angleBetween(at(9), -Math.PI / 6) < 1e-9);
});

test("nextTurn holds at the first stop until the starter walk departs", { timeout: 10000 }, async () => {
  const { arrowHeading } = await import("../src/kinds/arrow.ts");
  const at = arrowHeading({ ...arrow, at: { u: 1, v: Math.sqrt(3), y: 1 }, target: "nextTurn" }, walk.waypointPasses);
  const departure = walk.anchorTime(["dep", 0], 0);
  assert.equal(at(0), at(departure));
  assert.ok(angleBetween(at(departure), -2 * Math.PI / 3) < 1e-9);
  assert.ok(at(departure + 1 / walk.FPS) > at(departure));
  assert.ok(angleBetween(at(departure + 1), -Math.PI / 3) < 1e-9);
});

test("nextTurn eases onto the final leg at arrival and seeks identically", async () => {
  const { arrowHeading } = await import("../src/kinds/arrow.ts");
  // The starter's last leg is +X. From this arrow the last waypoint is due -Z.
  const item: ArrowItem = { ...arrow, at: { u: 2, v: 2, y: 1 }, target: "nextTurn" };
  const arrival = walk.anchorTime(["arr", 1], 0);
  const at = arrowHeading(item, walk.waypointPasses);
  const midTurn = at(arrival + 0.75);
  let previous = at(arrival);
  assert.ok(angleBetween(previous, -Math.PI / 2) < 1e-9);
  for (let frame = 1; frame <= 1.5 * walk.FPS; frame++) {
    const elapsed = frame / walk.FPS;
    const heading = at(arrival + elapsed);
    const u = elapsed / 1.5;
    assert.ok(angleBetween(heading, previous) * walk.FPS <= Math.PI / 2 + 1e-9);
    assert.ok(angleBetween(heading, (u * u * (3 - 2 * u) - 1) * Math.PI / 2) < 1e-9);
    previous = heading;
  }
  assert.ok(angleBetween(at(arrival + 2), 0) < 1e-9);
  assert.equal(at(arrival + 0.75), midTurn);
});

test("nextTurn first shown during the last dwell starts along the final leg", async () => {
  const { arrowHeading } = await import("../src/kinds/arrow.ts");
  const t0 = walk.anchorTime(["arr", 1], 0) + 1 / walk.FPS;
  const item: ArrowItem = { ...arrow, at: { u: 2, v: 2, y: 1 }, target: "nextTurn", t0, until: t0 + 1 };
  const path = walk.waypointPasses.map(point => ({ ...point, v: point.u }));
  const at = arrowHeading(item, path);
  for (const t of [t0, t0 + 1, t0 + 0.5]) assert.ok(angleBetween(at(t), Math.PI / 4) < 1e-9);
});

test("built arrows land, face the walker, keep their fixed heading and seek identically", { timeout: 10000 }, async t => {
  const { renderer } = shaderHarness("WGSL");
  renderer.render = () => {};
  renderer.clear = () => {};
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  const e = { renderer, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(),
    splats: Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY }),
    layers: [[]], gpu: { backend: "webgpu" }, fit: { depth: new THREE.Texture() },
    dof: { apertureTan: { value: 0 } }, clear: 0 } as unknown as Engine;
  const cfg = { items: [arrow, { ...arrow, design: "lightTube" }, { ...arrow, design: "chevronEdge", target: "nextTurn" as const }],
    light: { exposure: 1, wb: [1, 1, 1] as const }, textured: true,
    fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
    colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" } };
  await assert.rejects(buildGfx({ ...e, fit: undefined }, cfg), /(?=.*exit)(?=.*arrow)/);
  const gfx = await buildGfx(e, cfg);
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  const snapshot = () => gfx.objects.map(root => [root.visible, ...root.position.toArray(), ...root.quaternion.toArray()]);
  gfx.update(6);
  const fresh = snapshot();
  gfx.update(9); gfx.update(2); gfx.update(6);
  assert.deepEqual(snapshot(), fresh);
  const [metal, tube] = gfx.objects;
  for (const root of gfx.objects) {
    // In the model's own frame, include all hardware in its specified length.
    const bounds = new THREE.Box3().setFromObject(root.children[0].clone(), true);
    assert.ok(Math.abs(bounds.max.x - bounds.min.x - 1) < 1e-6);
    assert.equal(root.scale.x, 1.2);
  }
  for (const t of [2.1, 3, 6]) {
    gfx.update(t);
    const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(metal.quaternion);
    assert.ok(axis.distanceTo(new THREE.Vector3(2, 0, 1).normalize()) < 1e-9);
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(metal.quaternion);
    const eye = walk.camPositionAt(t).sub(metal.position);
    assert.ok(normal.dot(eye.addScaledVector(axis, -axis.dot(eye)).normalize()) > 0.999999);
    assert.ok(Math.abs(metal.position.y - arrow.at.y) <= 0.04);
    if (t === 2.1) assert.equal(metal.position.y, arrow.at.y);
  }
  assert.equal(e.probeTargets?.size, 3);
  assert.equal(e.pieceLights?.slots.length, 1);
  const slot = e.pieceLights!.slots[0];
  gfx.update(2.6);
  assert.ok(Math.abs(tube.position.y - (arrow.at.y + 0.04)) < 1e-10);
  gfx.update(1.5);
  assert.ok(tube.position.y > arrow.at.y && Math.abs(slot.sphere.value.y - tube.position.y) < 1e-8);
  assert.ok(slot.radiance.value.length() > 0);
  for (const t of [0, 10]) {
    gfx.update(t);
    assert.equal(slot.radiance.value.length(), 0);
    assert.ok(gfx.objects.every(root => !root.visible));
  }
  gfx.setVisible(false); gfx.update(6);
  assert.equal(slot.radiance.value.length(), 0);
  let glow = 0;
  const compiled = new Set();
  for (const root of gfx.objects) root.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    assert.ok(fitSurfaces.has(obj.material));
    if (obj.layers.isEnabled(3)) {
      assert.equal(root, tube);
      assert.ok(obj.material.transparent && !obj.material.depthWrite);
      glow++;
    }
    if (!compiled.has(obj.material)) {
      compiled.add(obj.material);
      assert.doesNotMatch(buildShaders("WGSL", obj).fragmentShader, /undefined|NaN/);
    }
  });
  assert.ok(glow > 0);
});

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
      { kind: "route", design: "paintedLane", name: "path", from: { u: 0, v: 0 }, to: { u: 6, v: 0 },
        step: 1, h: [1], t0: 0 }, sampleTickerItem,
    ], theme: "horror", light: { exposure: 0.8, wb: [1, 0.9, 0.9] }, textured: false,
    fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
    colors: { plate: "#888888", accent: "#bb4422", ink: "#ffffff", inkDim: "#eeeeee" } });
    assert.deepEqual(faces.slice(0, 6), Array(6).fill([3, 1.025, 0]));
    if (fit) assert.deepEqual(faces.slice(6), Array(6).fill([0, 3, 0]));
    const [routeMesh, ticker] = gfx.objects;
    const face = ticker.children[1] as InstanceType<typeof THREE.Mesh>;
    const mesh = routeMesh as InstanceType<typeof THREE.Mesh>;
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
      assert.match(buildShaders(language, mesh).fragmentShader, /vPaintS/);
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
    assert.match(fragmentShader, /vSplat_rgb \* /);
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

const sampleRoute = (over: Partial<RouteItem> = {}): RouteItem => ({
  kind: "route",
  name: "hall-route",
  t0: 1.5,
  from: { u: 0, v: 0 },
  to: { u: 9, v: 0 },
  step: 1,
  h: [0, 0.04, 0.08, 0.12, 0.16, 0.2, 0.2, 0.18, 0.14, 0.1],
  ...over,
});

test("route designs default to ribbon, register all four designs with tags, and expose dot and lane defaults", { timeout: 10_000 }, () => {
  assert.equal(designOf(sampleRoute()).id, "ribbon");
  assert.deepEqual(designsOf("route").map((d) => d.id), ["ribbon", "chevronLane", "lightPath", "paintedLane"]);
  for (const d of designsOf("route")) {
    assert.ok(d.tags.era?.length || d.tags.setting?.length || d.tags.materials?.length || d.tags.themes?.length, d.id);
  }
  const gallery = readPlace({ name: "Gallery", era: "1930s", setting: "indoor gallery", materials: ["marble", "brass"], measured: null });
  const alley = readPlace({ name: "Alley", era: "industrial", setting: "warehouse", materials: ["asphalt", "brick"], measured: null });
  const terminal = readPlace({ name: "Terminal", era: "modern", setting: "terminal", materials: ["steel", "aluminum"], measured: null });
  assert.equal(rankDesigns("route", gallery, ["festive"])[0].id, "lightPath");
  assert.equal(rankDesigns("route", alley, ["grime", "neglected"])[0].id, "paintedLane");
  assert.equal(rankDesigns("route", terminal, ["pristine"])[0].id, "chevronLane");

  const def = routeDefaults(sampleRoute());
  assert.equal(def.dot, 0.9);
  assert.equal(def.lane, def.width);
  const narrow = routeDefaults(sampleRoute({ width: 0.8 }));
  assert.equal(narrow.lane, 0.8);
  const custom = routeDefaults(sampleRoute({ dot: 1.25, lane: 1.8 }));
  assert.equal(custom.dot, 1.25);
  assert.equal(custom.lane, 1.8);
});

test("routeState is pure across seeks for every route design", { timeout: 10_000 }, () => {
  for (const design of [undefined, "ribbon", "chevronLane", "lightPath", "paintedLane"] as const) {
    const it = sampleRoute(design === undefined ? {} : { design });
    const fresh = routeState(3, it);
    routeState(5, it);
    routeState(1, it);
    const afterSeek = routeState(3, it);
    assert.deepEqual(afterSeek, fresh, design ?? "default");
    if (design === "chevronLane") {
      assert.ok(fresh.chevrons && fresh.chevrons.length >= 3);
    } else if (design === "lightPath") {
      assert.ok(fresh.dots && fresh.dots.length >= 5);
    } else if (design === "paintedLane") {
      assert.equal(typeof fresh.reveal, "number");
    }
  }
});

test("lightPath lights its k-th dot at t0 + k * dot / flow", { timeout: 10_000 }, () => {
  for (const cfg of [{ t0: 2.0 }, { t0: 1.25, dot: 0.75, flow: 1.5 }]) {
    const it = sampleRoute({ design: "lightPath", ...cfg });
    const R = routeDefaults(it);
    const atZero = routeState(0, it);
    assert.ok(atZero.dots && atZero.dots.length >= 5);
    for (let k = 0; k < atZero.dots.length; k++) {
      const turnOnFilmT = it.t0 + (k * R.dot) / R.flow;
      const sOn = turnOnFilmT - it.t0;
      assert.ok(Math.abs(it.t0 + atZero.dots[k].onAt - turnOnFilmT) < 1e-9, `dot ${k} onAt`);
      const before = routeState(sOn - 1e-4, it).dots![k];
      assert.equal(before.on, false, `dot ${k} before`);
      assert.equal(before.lit, 0, `dot ${k} lit before`);
      const at = routeState(sOn, it).dots![k];
      assert.equal(at.on, true, `dot ${k} at`);
      assert.ok(at.lit > 0, `dot ${k} lit at`);
      const after = routeState(sOn + 0.25, it).dots![k];
      assert.equal(after.on, true, `dot ${k} after`);
      assert.equal(after.lit, 1, `dot ${k} full after`);
    }
  }
});

test("buildGfx builds all four route designs, enforces fitting rules, and compiles every shader to WGSL and GLSL", { timeout: 10_000 }, async (t) => {
  const previous = globalThis.document;
  Object.assign(globalThis, {
    document: {
      fonts: [
        { family: "Gfx Head", status: "loaded" },
        { family: "Gfx Body", status: "loaded" },
      ],
    },
  });
  t.after(() => {
    globalThis.document = previous;
  });

  const makeFakeEngine = () => {
    const { renderer } = shaderHarness("WGSL");
    const splats = Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY });
    const scene = new THREE.Scene();
    scene.add(splats);
    const e = {
      renderer,
      scene,
      splats,
      refCam: new THREE.PerspectiveCamera(),
      layers: [[]],
      gpu: { backend: "webgpu" },
      fit: { depth: new THREE.Texture() },
      dof: { apertureTan: { value: 0 } },
      clear: 0,
    } as unknown as Engine;
    renderer.render = () => {};
    renderer.clear = () => {};
    renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
    return e;
  };

  const baseCfg = {
    theme: "horror",
    place: readPlace({ name: "Concourse", era: "1930s", setting: "station", materials: ["marble", "brass"], measured: null }),
    light: { exposure: 0.9, wb: [1, 0.96, 0.92] as const },
    textured: true,
    fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
    colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" },
  };

  const e = makeFakeEngine();
  const gfx = await buildGfx(e, {
    ...baseCfg,
    fit: false,
    items: [
      sampleRoute({ name: "r-ribbon" }),
      sampleRoute({ name: "r-chevrons", design: "chevronLane" }),
      sampleRoute({ name: "r-lights", design: "lightPath", dot: 1.0, flow: 2.0 }),
      sampleRoute({ name: "r-paint", design: "paintedLane", lane: 1.6 }),
    ],
  });
  assert.equal(e.probeTargets?.size, 3); // ribbon unfitted when fit: false; the 3 new designs are always fitted
  assert.ok(e.paintSeat?.enabled, "fitted routes install the capture seat");
  const [ribbonObj, chevronObj, lightObj, paintObj] = gfx.objects;

  const meshesOf = (root: InstanceType<typeof THREE.Object3D>) => {
    const out: InstanceType<typeof THREE.Mesh>[] = [];
    root.traverse((o) => {
      if (o instanceof THREE.Mesh) out.push(o);
    });
    return out;
  };

  // ribbon unfitted
  for (const m of meshesOf(ribbonObj)) {
    assert.ok(Math.abs(m.geometry.getAttribute("position").getY(0) - 0.025) < 1e-6);
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) assert.equal(fitSurfaces.has(mat), false);
  }
  // chevronLane, lightPath, paintedLane fitted + shaders compile to WGSL and GLSL
  for (const [label, root] of [["chevronLane", chevronObj], ["lightPath", lightObj], ["paintedLane", paintObj]] as const) {
    const meshes = meshesOf(root);
    assert.ok(meshes.length >= 1, label);
    for (const mesh of meshes) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) assert.ok(fitSurfaces.has(mat), `${label} fitted`);
      for (const language of ["WGSL", "GLSL"] as const) {
        const { vertexShader, fragmentShader } = buildShaders(language, mesh);
        assert.match(vertexShader, language === "GLSL" ? /void main/ : /@vertex/);
        assert.match(fragmentShader, language === "GLSL" ? /void main/ : /@fragment/);
        assert.doesNotMatch(vertexShader, /undefined|NaN/);
        assert.doesNotMatch(fragmentShader, /undefined|NaN/);
        assert.doesNotMatch(fragmentShader, /sRGBTransfer|ColorSpace/);
      }
    }
  }
  // lightPath uses elementMask so deadBulbs doesn't turn off the entire bank, and lens normals point upward
  const lightMeshes = meshesOf(lightObj);
  const lightSurfaces = lightMeshes
    .flatMap((m) => (Array.isArray(m.material) ? m.material : [m.material]))
    .map((mat) => fitSurfaces.get(mat)!)
    .filter(Boolean);
  assert.ok(lightSurfaces.some((s) => s.elementMask));
  const lensNorm = lightMeshes[1].geometry.getAttribute("normal");
  for (let i = 0; i < lensNorm.count; i++) assert.ok(lensNorm.getY(i) > 0.5, "lens normal points up");
  const paintNorm = (paintObj as InstanceType<typeof THREE.Mesh>).geometry.getAttribute("normal");
  for (let i = 0; i < paintNorm.count; i++) assert.ok(paintNorm.getY(i) > 0.5, "paintedLane normal points up");
  const paintPos = (paintObj as InstanceType<typeof THREE.Mesh>).geometry.getAttribute("position");
  assert.ok(Math.abs(paintPos.getY(0) - 0.002) < 1e-6, "paint sits 2 mm above the sampled floor");

  // Stepping across seeks does not throw
  for (const time of [0, 1.5, 5.0, 2.0, 3.5]) gfx.update(time);
  for (const target of e.probeTargets!) target.dispose();

  // ribbon becomes fitted when fit: true and preserves its vArrow ribbon shader
  const eFit = makeFakeEngine();
  const fitRibbonGfx = await buildGfx(eFit, {
    ...baseCfg,
    fit: true,
    items: [sampleRoute({ name: "r-ribbon-fit" })],
  });
  assert.equal(eFit.probeTargets?.size, 1);
  assert.ok(eFit.paintSeat?.enabled, "the fitted ribbon seats the floor");
  const fitRibbonMesh = fitRibbonGfx.objects[0] as InstanceType<typeof THREE.Mesh>;
  assert.ok(Math.abs(fitRibbonMesh.geometry.getAttribute("position").getY(0) - 0.002) < 1e-6);
  assert.ok(!Array.isArray(fitRibbonMesh.material) && fitSurfaces.has(fitRibbonMesh.material));
  for (const language of ["WGSL", "GLSL"] as const) {
    const shader = buildShaders(language, fitRibbonMesh).fragmentShader;
    assert.match(shader, /vArrow/);
    assert.match(shader, /texture_cube<|uniform\s+samplerCube\s/);
  }
  for (const target of eFit.probeTargets!) target.dispose();

  // Unknown route design throws a helpful error
  const e2 = makeFakeEngine();
  await assert.rejects(
    buildGfx(e2, { ...baseCfg, items: [sampleRoute({ name: "bad", design: "unknownDesign" })] }),
    /no design "unknownDesign" for route; try: ribbon, chevronLane, lightPath, paintedLane/,
  );
  for (const target of e2.probeTargets ?? []) target.dispose();

  const rebuild = makeFakeEngine();
  const surveyed = sampleRoute({ design: "chevronLane", ground: streetSurvey() });
  const previousPiece = await buildGfx(rebuild, { ...baseCfg, items: [surveyed] });
  const root = previousPiece.objects[0];
  const clones = meshesOf(root).map(m => m.geometry);
  assert.ok(clones.length > 1 && new Set(clones).size === clones.length);
  const disposed: typeof clones = [];
  for (const g of clones) g.addEventListener("dispose", () => disposed.push(g));
  await buildGfx(rebuild, { ...baseCfg, items: [] });
  assert.equal(disposed.length, clones.length);
  const released = new Set(disposed);
  assert.ok(clones.every(g => released.has(g)), "a rebuild releases each surveyed chevron geometry");
  assert.equal(root.parent, null);
  await buildGfx(rebuild, { ...baseCfg, items: [] });
  assert.equal(disposed.length, clones.length);
  for (const target of rebuild.probeTargets ?? []) target.dispose();
});

const paintHeight = (u: number, v: number) => 0.19 + 0.04 * u - 0.12 * v - 0.02 * u * v;
const streetTop = (u: number, v: number) => 0.3 + 0.01 * u + 0.025 * Math.abs(v) + (v >= 1 ? 0.03 : 0);
test("unsurveyed route vertex and index hashes match 696f8c4", { timeout: 9000 }, async () => {
  const { makeRoute } = await import("../src/kinds/route.ts");
  const hashes: Record<string, string> = {};
  for (const kind of ["unfitted ribbon", "ribbon", "paintedLane", "chevronLane", "lightPath"]) {
    const x = { e: { scene: new THREE.Scene() }, cfg: {}, seed: 3,
      c: { ink: [1,1,1], accent: [1,0.5,0], dark: [0.1,0.1,0.1], steel: [0.6,0.6,0.6] },
      fitted: kind === "unfitted ribbon" ? undefined : () => new THREE.MeshBasicNodeMaterial(),
    } as unknown as import("../src/gfx.ts").Ctx;
    const built = makeRoute(x, sampleRoute({ design: kind === "unfitted ribbon" ? undefined : kind }));
    built.step(5);
    const hash = createHash("sha256");
    const root = built.objects[0];
    root.updateMatrixWorld(true);
    root.traverse(mesh => {
      if (!(mesh instanceof THREE.Mesh)) return;
      hash.update(Buffer.from(new Float32Array(mesh.matrixWorld.elements).buffer));
      const g = mesh.geometry;
      for (const key of [...Object.keys(g.attributes).sort(), "index"]) {
        const attr = key === "index" ? g.index : g.getAttribute(key);
        if (!attr) continue;
        const a = attr.array;
        hash.update(`${key}/${attr.itemSize}/${a.constructor.name}/${a.length}:`);
        hash.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
      }
    });
    hashes[kind] = hash.digest("hex");
  }
  assert.deepEqual(hashes, {
    "unfitted ribbon": "743f5480d648d32a5b8117a172e57a1d07e1e8dd0774439cdcd557eec24e40da",
    ribbon: "d8673934c9fb3145a45dcaea68c7029864d7fde16acf7b819e33998e14ac860d",
    paintedLane: "1f6348edf51a62e62fe401e5f92d5e39330214c66d2a9cb35f94fc3e01d24aa8",
    chevronLane: "eff1c8dc4bd34b4712b8608f03aa9ac3f35cf149a41190d86ef38f104bdd3ed9",
    lightPath: "6695f5b1f68b7b4f8920a0e72d4f71577f803d68bbf1abead24d3476eae80c5a",
  });
});

const streetSurvey = (): PaintItem["ground"] => {
  const ns = 61, nd = 29, step = 0.1;
  const hTop = Array.from({ length: ns * nd }, (_, i) => streetTop(-1 + i % ns * step, (Math.floor(i / ns) - 14) * step));
  return { name: "road", place: "first", note: "2.5% camber with a 3 cm kerb", from: [0, 0], to: [4, 0],
    origin: [-1, -1.4], along: [1, 0], across: [0, 1], ns, nd, step, hTop, hMed: hTop.map(y => y - 0.04),
    light: hTop.flatMap(y => [1.2 - y, y + 0.4, 1]), sun: hTop.map(() => 0), holes: [] };
};

test("surveyed route seats use the local camber and leave kerbs and gaps between fixtures alone", { timeout: 9000 }, async () => {
  const { seatedHeightCpu } = await import("../src/kinds/paintSeat.ts");
  const base = sampleRoute({ to: { u: 4, v: 0 }, width: 1.2, h: [-1], ground: streetSurvey() });
  const check = (design: string, u: number, v: number, inside: boolean) => {
    const top = streetTop(u, v), y = top + 0.05;
    const actual = seatedHeightCpu([{ ...base, design, dot: 1 }], u, v, y);
    assert.ok(Math.abs(actual - (inside ? top - 0.04 - 0.032 : y)) < 1e-7, `${design} at ${u}, ${v}: ${actual}`);
  };
  check("paintedLane", 1.6, 0.53, true);
  check("paintedLane", 1.6, 1.1, false);
  check("lightPath", 2.05, 0.05, true);
  check("lightPath", 2.5, 0, false);
  check("lightPath", 2.3, 0.3, false); // outside a round housing and its 30 cm margin
  check("chevronLane", 1.26, 0, true); // inside the forward tip
  check("chevronLane", 0.57, 0, false); // behind the apex, beyond the soft margin
  check("chevronLane", 1.13, 0.1, true);
  check("chevronLane", 2, 0, false);
});

test("surveyed route geometry and diffuse light follow the grid on both shader backends", { timeout: 9000 }, async () => {
  const { makeRoute } = await import("../src/kinds/route.ts");
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const survey = streetSurvey();
  const scene = new THREE.Scene(), probe = new THREE.CubeTexture();
  const x = { e: { scene }, seed: 3, cfg: {}, c: { ink: [1,1,1], accent: [1,0.5,0], dark: [0.1,0.1,0.1], steel: [0.6,0.6,0.6] },
    fitted: (o: import("../src/fitLight.ts").FitMaterialOptions) => fittedMaterial(o, probe).material } as unknown as import("../src/gfx.ts").Ctx;
  for (const design of ["paintedLane", "chevronLane", "lightPath", "ribbon"]) {
    for (const ground of [undefined, survey]) {
      const it = sampleRoute({ design, ground, to: { u: 4, v: 0 }, width: 1.2, arrowW: 1.2, h: [-1] });
      const built = makeRoute(x, it);
      built.step(5);
      const root = built.objects[0];
      root.updateMatrixWorld(true);
      if (ground && design === "ribbon") {
        const p = (root as InstanceType<typeof THREE.Mesh>).geometry.getAttribute("position");
        const settled = Array.from(p.array);
        built.step(1.8); // arrowhead is opening at a different width on the cross-slope
        assert.notDeepEqual(Array.from(p.array), settled);
        for (let i = 0; i < p.count; ++i) {
          assert.ok(Math.abs(p.getY(i) - streetTop(p.getX(i), p.getZ(i)) - 0.002) < 1e-6);
        }
        built.step(5);
        assert.deepEqual(Array.from(p.array), settled);
      }
      const shaders = new Set();
      root.traverse(mesh => {
        if (!(mesh instanceof THREE.Mesh)) return;
        if (ground) {
          const p = mesh.geometry.getAttribute("position"), light = mesh.geometry.getAttribute("routeLight");
          assert.ok(light, `${design} needs measured RGB`);
          const point = new THREE.Vector3();
          let interior = false;
          for (let i = 0; i < p.count; ++i) {
            point.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
            const top = streetTop(point.x, point.z), lift = point.y - top;
            if (design === "paintedLane" || design === "ribbon") {
              assert.ok(lift > 0 && lift <= 0.01, `${design} vertex lift ${lift}`);
              interior ||= Math.abs(point.z) < 0.1;
            } else assert.ok(lift >= -0.005 && lift < 0.08, `${design} hardware offset ${lift}`);
            assert.ok(Math.abs(light.getX(i) - (1.2 - top)) < 1e-5);
          }
          if (design === "paintedLane") assert.ok(interior, "the strip follows the crown between the two edges");
        }
        if (shaders.has(mesh.material)) return;
        shaders.add(mesh.material);
        for (const language of ["WGSL", "GLSL"] as const) {
          const { fragmentShader } = buildShaders(language, mesh);
          const cube = fragmentShader.match(language === "WGSL" ? /var (\w+)\s*:\s*texture_cube</ : /uniform\s+samplerCube\s+(\w+)/);
          assert.ok(cube);
          const reads = new RegExp(`(?:textureSampleLevel|textureLod)\\(\\s*${cube[1]}\\s*,`, "g");
          assert.equal([...fragmentShader.matchAll(reads)].length, ground ? 1 : 2, `${design} probe samples`);
          assert.doesNotMatch(fragmentShader, /undefined|NaN/);
        }
      });
    }
  }
  const surveyedOnly: RouteItem = { kind: "route", name: "road", design: "paintedLane", t0: 0,
    from: { u: 0, v: 0 }, to: { u: 4, v: 0 }, ground: survey };
  assert.doesNotThrow(() => makeRoute(x, surveyedOnly));
  assert.throws(() => makeRoute(x, { ...surveyedOnly, ground: { ...survey, step: 0 } }), /positive spacing/);
  const ribbon = { ...surveyedOnly, design: "ribbon", ground: { ...survey, step: 0 } };
  assert.throws(() => makeRoute({ ...x, fitted: undefined }, ribbon), /positive spacing/);
  const { routeGround } = await import("../src/gfxPlan.ts");
  assert.throws(() => routeGround(ribbon, 1, { fitted: false }), /positive spacing/);
  const both = { ...ribbon, ground: survey, step: 1, h: [-1] };
  assert.equal(routeGround(both, 1, { fitted: false }), -1);
  assert.equal(routeGround(both, 1, { fitted: true }), streetTop(1, 0));
});

const samplePaint = (): PaintItem => {
  const ns = 31, nd = 41, step = 0.1;
  const hTop = Array.from({ length: ns * nd }, (_, k) =>
    paintHeight(2 - Math.floor(k / ns) * step, -1.5 + (k % ns) * step));
  return {
    kind: "paint", name: "crossing", t0: 0.5, at: { u: 0, v: 0 }, along: { u: 1, v: 0 },
    glyphs: ["right"], cap: 1.6,
    ground: {
      name: "crossing", place: "first", from: [0, -1], to: [0, 1], origin: [2, -1.5],
      along: [0, 1], across: [-1, 0], step, ns, nd, hTop, hMed: hTop.map(y => y - 0.08),
      sun: hTop.map(y => y + 0.3), light: hTop.flatMap(y => [1.1 - y, 0.7 + y, 0.8]),
      holes: [{ u: 0.018, v: 0.011, r: 0.094, source: "given" }], note: "synthetic camber",
    },
  };
};

test("paint and surveyed routes use the same calibrated diffuse response for a survey cell", { timeout: 9000 }, async () => {
  const { makeRoute } = await import("../src/kinds/route.ts");
  const { makePaint } = await import("../src/kinds/paint.ts");
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const rgb = [0.54, 0.78, 1.14];
  const ground = { ...streetSurvey(), origin: [-10, -10], ns: 2, nd: 2, step: 20, hTop: [0,0,0,0], hMed: [0,0,0,0],
    sun: [0,0,0,0], light: [...rgb, ...rgb, ...rgb, ...rgb] };
  const probe = new THREE.CubeTexture();
  const x = { e: { scene: new THREE.Scene() }, cfg: {}, c: { ink: [1,1,1], accent: [1,1,1] }, seed: 3,
    fitted: (o: import("../src/fitLight.ts").FitMaterialOptions) => fittedMaterial(o, probe).material } as unknown as import("../src/gfx.ts").Ctx;
  const paint = makePaint(x, { ...samplePaint(), ground });
  const route = makeRoute(x, sampleRoute({ design: "paintedLane", ground }));
  for (const [piece, attribute] of [[paint, "paintLight"], [route, "routeLight"]] as const) {
    const mesh = piece.objects[0] as InstanceType<typeof THREE.Mesh>;
    const sample = new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute(attribute), 0);
    assert.deepEqual(sample.toArray(), rgb.map(Math.fround));
    const { fragmentShader } = buildShaders("GLSL", mesh);
    assert.match(fragmentShader.replace(/\s/g, ""), /mix\(vec3\(0\.88,0\.9,0\.94\),vRoadLight,0\.56\)/);
  }
});

test("buried arrow triangles leave the solid pass and return on thaw or seek", { timeout: 10_000 }, async t => {
  const { makePaint } = await import("../src/kinds/paint.ts");
  const { fittedMaterial } = await import("../src/fitLight.ts");
  const sample = samplePaint();
  const it = { ...sample, ground: { ...sample.ground, hTop: sample.ground.hTop.map(() => .025),
    hMed: sample.ground.hMed.map(() => 0) } };
  const scene = new THREE.Scene(), probe = new THREE.CubeTexture();
  const x = { e: { scene, layers: [[]] }, cfg: {}, c: { ink: [1,1,1], accent: [1,1,1], steel: [1,1,1] }, seed: 3,
    fitted: (o: import("../src/fitLight.ts").FitMaterialOptions) => fittedMaterial(o, probe).material } as unknown as import("../src/gfx.ts").Ctx;
  const arrow = () => makePaint(x, it).objects[0] as InstanceType<typeof THREE.Mesh>;
  const plain = arrow(), original = plain.geometry.index!.array;
  assert.equal(plain.onBeforeRender, THREE.Mesh.prototype.onBeforeRender);
  const matrix = new THREE.Matrix4().makeScale(.5, .5, .5).setPosition(1, -2, 3);
  const inverse = matrix.clone().invert(), lens = new THREE.Vector3();
  function install(partial: boolean, edge = .95, drift = 0) {
    const bins = Array(101).fill(0);
    bins[40] = bins[100] = 800;
    const data = Splats.make(40 * 40, { meta: { comments: ["snow_mm " + bins.join(" ")] } });
    const encode = Splats.encoder(data.bundles.extSplats), row = Splats.makeExtSplat();
    for (let i = 0; i < data.count; i++) {
      const x = (i % 40 - 19.5) / 20, z = (Math.floor(i / 40) - 19.5) / 20;
      row.opacity = x < 0 ? edge : .95;
      // A dry strip, snow beneath the paint, and a cap on a raised object.
      const y = partial && x < 0 ? (x < -.5 ? .01 : .4) : (z < 0 ? .04 : .10) + drift;
      const p = new THREE.Vector3(partial && x < -.65 ? 10 : x, y, z).applyMatrix4(inverse);
      Object.assign(row.center, p);
      encode(i, row);
    }
    const arrays = data as unknown as import("@sparkjsdev/radix").GpuArrays;
    x.e.layers[0] = [{ kind: "added", place: 0, file: 1, visible: true, data, arrays, matrix,
      object: SplatCollection.arrays(arrays, { matrixWorld: matrix }), source: { name: "snow.ply", url: "", stamp: "" } }];
    return arrow();
  }
  const draw = (mesh: typeof plain) => {
    Reflect.apply(mesh.onBeforeRender, mesh, []);
    return mesh.geometry.index!.array.slice(0, mesh.geometry.drawRange.count);
  };
  const half = install(true), visible = draw(half), pos = half.geometry.getAttribute("position");
  assert.ok(visible.length > 0 && visible.length < original.length);
  const exposed = [];
  for (let i = 0; i < original.length; i += 3) {
    if (pos.getX(original[i]) + pos.getX(original[i + 1]) + pos.getX(original[i + 2]) < 0)
      exposed.push(original[i], original[i + 1], original[i + 2]);
  }
  assert.deepEqual([...visible], exposed);
  for (const opacity of [.12, .65, .89]) {
    assert.deepEqual([...draw(install(false, opacity))], exposed, "dry and range fades retain paint");
  }
  const full = install(false, .95, .02);
  const index = full.geometry.index!, initial = index.version;
  assert.equal(draw(full).length, 0, "settled without a cue");
  assert.ok(index.version > initial);
  const settled = index.version;
  const snow = x.e.layers[0][0];
  assert.ok(snow.kind === "added");
  const freshSnow = { ...snow };
  snow.visible = false;
  assert.deepEqual(draw(full), original, "hidden layer without a cue");
  assert.ok(index.version > settled);
  snow.visible = true;
  const fx = createFx({ glow: 0, glowKey: 1, items: [
    { kind: "builtSnow", place: 0, t0: 1, grow: 2, tMelt: 5, melt: 2 },
  ] }, 1);
  t.after(() => fx.dispose());
  fx.install(x.e.layers);
  assert.ok(snow.snowWeight);
  for (const weight of [.02, .05, .07, .08, .25, .5, .9]) {
    snow.snowWeight.current = weight;
    assert.deepEqual(draw(full), original);
  }
  snow.snowWeight.current = .97;
  const partial = draw(full), changed = index.version;
  assert.ok(partial.length > 0 && partial.length < original.length);
  assert.deepEqual(draw(full), partial);
  assert.equal(index.version, changed);
  for (const time of [0, 1.5, 2, 4, 6, 6.5, 7, 2, 0]) {
    fx.update(time, lens);
    if (time === 4) assert.equal(draw(full).length, 0);
    else assert.deepEqual(draw(full), original);
  }
  fx.uninstall(x.e.layers);
  assert.equal(draw(full).length, 0);

  await t.test("a light strip samples the cue before the frame draws, even on a fresh page", () => withSignDoc(async () => {
    const { replaceEffects } = await import("../src/phone.ts");
    const page = async () => {
      const e = sceneEngine();
      e.layers[0] = [{ ...freshSnow }];
      replaceEffects(e, { glow: 0, glowKey: 1, items: [
        { kind: "builtSnow", place: 0, t0: 2, grow: 2, tMelt: 5, melt: 2 },
      ] });
      const gfx = await buildGfx(e, signCfg([{ ...it, design: "lightStrip", pour: 0 }]));
      const mesh = gfx.objects[0] as typeof plain;
      t.after(() => {
        e.effects?.dispose();
        for (const target of e.probeTargets!) target.dispose();
      });
      const frame = (time: number, effectsTime = time) => {
        gfx.update(time);
        const light = e.pieceLights!.slots[0].radiance.value.length();
        e.effects?.update(effectsTime, lens);
        const fraction = draw(mesh).length / mesh.geometry.index!.count;
        return { light, fraction };
      };
      return { frame, removeCue: () => replaceEffects(e, undefined) };
    };
    const { frame, removeCue } = await page();
    const bare = frame(1);
    assert.ok(bare.light > 0 && bare.fraction === 1);
    assert.deepEqual(frame(4), { light: 0, fraction: 0 });
    assert.deepEqual(frame(1), bare);
    const growing = (await page()).frame(3.8);
    assert.ok(growing.fraction > 0 && growing.fraction < 1);
    assert.ok(Math.abs(growing.light / bare.light - growing.fraction) < 1e-6);
    for (let i = 31; i < 114; i++) frame(i / 30);
    assert.deepEqual(frame(3.8), growing);
    const melting = frame(5.2);
    assert.ok(melting.fraction > 0 && melting.fraction < 1);
    assert.ok(Math.abs(melting.light / bare.light - melting.fraction) < 1e-6);
    assert.deepEqual(frame(7), bare);
    assert.deepEqual(frame(3.8), growing);
    const offset = frame(3.8, 3.81);
    assert.equal(offset.light, growing.light);
    assert.ok(offset.fraction < growing.fraction);
    assert.deepEqual(frame(1), bare);
    removeCue();
    assert.deepEqual(frame(1), { light: 0, fraction: 0 });
  }));
});

test("paint state returns the same pour on a backward seek", { timeout: 10_000 }, async () => {
  const { paintState } = await import("../src/gfxPlan.ts");
  const it = samplePaint();
  const fresh = paintState(2, it);
  assert.ok(fresh > 0 && fresh < 1);
  assert.equal(paintState(4, it), 1);
  assert.equal(paintState(2, it), fresh);
  assert.equal(paintState(-1, it), 0);
});

test("capture seat lowers only road centers inside the measured slab and eases out at the panel edges", { timeout: 10_000 }, async () => {
  const { seatedHeightCpu } = await import("../src/kinds/paintSeat.ts");
  const it = { ...samplePaint(), lines: ["LOOK"], glyphs: [], along: { u: 0, v: 1 } };
  const yAt = (u: number, v: number, aboveTop: number) => seatedHeightCpu([it], u, v, paintHeight(u, v) + aboveTop);
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);
  const median = (u: number, v: number) => paintHeight(u, v) - 0.08;
  close(yAt(0.37, 0.51, 0.12), median(0.37, 0.51) - 0.032);
  for (const [u, v, dy] of [[1.2, 0, 0.1], [0.4, 0.2, 0.181], [0.4, 0.2, -0.17], [0.4, 0.2, -0.13],
    [0.018, 0.011, 0.1], [0.16, 0.011, 0.1]]) close(yAt(u, v, dy), paintHeight(u, v) + dy);
  // Across the rotated panel, the soft margin starts at u=0.8 and spans 30 cm.
  for (const k of [0, 0.1, 0.5, 0.9, 1]) {
    const u = 0.8 + 0.3 * k, y = paintHeight(u, 0.2) + 0.1, target = median(u, 0.2) - 0.032;
    close(yAt(u, 0.2, 0.1), target + (y - target) * k * k * (3 - 2 * k));
  }
  const other = { ...it, ground: { ...it.ground, holes: [{ u: 0.41, v: 0.22, r: 0.08, source: "detected" }] } };
  const y = paintHeight(0.41, 0.22) + 0.12;
  for (const panels of [[it, other], [other, it]]) close(seatedHeightCpu(panels, 0.41, 0.22, y), y);
});

test("route seats follow h and step along the rotated lane, fading beyond each design's width", async () => {
  const { seatedHeightCpu } = await import("../src/kinds/paintSeat.ts");
  // A 5 m route with a 3:4 heading. The visible lane starts at s0 but h starts at from.
  const base = sampleRoute({ from: { u: 2, v: -3 }, to: { u: 5, v: 1 }, s0: 0.5, width: 1, lane: 2,
    h: [0, 0.2, 0.4], step: 0.5 });
  const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} vs ${expected}`);
  for (const [design, halfWidth] of [["paintedLane", 1], ["chevronLane", 0.48], ["lightPath", 0.098]] as const) {
    const it = { ...base, design };
    const at = (s: number, d: number, y: number) => seatedHeightCpu([it], 2 + 0.6 * s - 0.8 * d, -3 + 0.8 * s + 0.6 * d, y);
    close(at(0.75, halfWidth, 0.4), 0.3 - 0.032);
    close(at(0.75, halfWidth + 0.15, 0.4), (0.4 + 0.3 - 0.032) / 2);
    close(at(0.75, halfWidth + 0.31, 0.4), 0.4);
    close(at(0.75, 0, 0.49), 0.49);
    close(at(0.75, 0, 0.21), 0.21);
    close(at(0, 0, 0.1), 0.1);
    close(at(4.9, 0, 0.5), 0.4 - 0.032);
    close(at(5.31, 0, 0.5), 0.5);
  }
  const ribbon = { ...base, h: [0.4], arrowLen: 2, arrowW: 3 };
  const at = (s: number, d: number) => seatedHeightCpu([ribbon], 2 + 0.6 * s - 0.8 * d, -3 + 0.8 * s + 0.6 * d, 0.5);
  close(at(2, 1.1), 0.5); // outside the shaft
  close(at(3.1, 1.1), 0.4 - 0.032); // inside the arrowhead
  close(at(4.9, 1.1), 0.5); // outside the tapered tip
});

test("every paint vertex sits within 1 cm above the rotated measured grid and carries its light", { timeout: 10_000 }, async () => {
  const { buildPaintGeometry } = await import("../src/kinds/paint.ts");
  for (const design of ["thermoplastic", "sprayStencil", "lightStrip", "chalk"]) {
    const geometry = buildPaintGeometry({ ...samplePaint(), design }, "");
    const p = geometry.getAttribute("position"), light = geometry.getAttribute("paintLight"), sun = geometry.getAttribute("paintSun");
    assert.ok(p.count > 20);
    for (let i = 0; i < p.count; ++i) {
      const h = paintHeight(p.getX(i), p.getZ(i)), lift = p.getY(i) - h;
      assert.ok(lift > 0 && lift <= 0.01, `${design} lift ${lift}`);
      assert.ok(Math.abs(light.getX(i) - (1.1 - h)) < 1e-6 && Math.abs(light.getY(i) - (0.7 + h)) < 1e-6);
      assert.ok(Math.abs(sun.getX(i) - (h + 0.3)) < 1e-6);
    }
  }
});

test("one paint and route seat compiles measured heights and center displacement in both Radix reader formats", { timeout: 10_000 }, async t => {
  const { createPaintSeat } = await import("../src/kinds/paintSeat.ts");
  assert.equal(createPaintSeat([]), undefined);
  const it = samplePaint();
  const seat = createPaintSeat([it, { ...it, at: { u: 1.2, v: -0.7 } }, sampleRoute({ design: "paintedLane" }),
    sampleRoute({ design: "ribbon" }), ...["lightPath", "chevronLane"].map(design =>
      sampleRoute({ design, ground: it.ground }))], [{ name: "first" }, { name: "elsewhere" }])!;
  t.after(() => seat.dispose());
  const { Fn, vec3, vec4, float, uint } = TSL;
  const splat = () => GpuSplats.Splat(vec3(1, 0, 2), vec3(0.1, 0.01, 0.2), vec4(0, 0, 0, 1), vec3(1), float(1), uint(0));
  for (const generator of [{ generateSplat: splat }, { generateCovSplat: () => GpuSplats.toCov(splat()) }]) {
    const source = { generator, count: 2 };
    assert.equal(seat.objectFor(1, source), source);
    const seated = seat.objectFor(0, source);
    assert.equal(seat.objectFor(0, source), seated);
    assert.equal(seat.objectFor(0, { ...source, count: 4 }).generator, seated.generator);
    for (const language of ["WGSL", "GLSL"] as const) {
      const code = shaderBuilder(language)(Fn(() => {
        const s = GpuSplats.covSplatOf(seated.generator, uint(0));
        return vec4(s.get("center"), s.get("opacity"));
      })());
      assert.match(code, language === "WGSL" ? /textureLoad\(/ : /texelFetch\(/);
      const textures = code.match(language === "WGSL" ? /:\s*texture_2d</g : /uniform\s+\w*\s*sampler2D\s/g);
      assert.equal(textures?.length, 1, "all footprints share one packed height texture");
      assert.match(code, /smoothstep\(/);
      assert.doesNotMatch(code, /undefined|NaN/);
    }
  }
});

test("paint triangles clear the entire measured hole, including edges and enclosed disks", { timeout: 10_000 }, async () => {
  const { buildPaintGeometry } = await import("../src/kinds/paint.ts");
  const it = samplePaint();
  it.ground.holes = [...it.ground.holes, { u: -0.16, v: 0.034, r: 0.003, source: "given" }];
  const geometry = buildPaintGeometry(it, "");
  const p = geometry.getAttribute("position"), index = geometry.index;
  for (const { u, v, r } of it.ground.holes) {
    let nearest = Infinity;
    for (let i = 0; i < (index?.count ?? p.count); i += 3) {
      const tri = [0, 1, 2].map(k => {
        const j = index?.getX(i + k) ?? i + k;
        return [p.getX(j) - u, p.getZ(j) - v];
      });
      const sides = tri.map(([x, z], k) => {
        const [x1, z1] = tri[(k + 1) % 3];
        const dx = x1 - x, dz = z1 - z;
        const t = Math.max(0, Math.min(1, -(x * dx + z * dz) / (dx * dx + dz * dz)));
        nearest = Math.min(nearest, Math.hypot(x + t * dx, z + t * dz));
        return dx * z - dz * x;
      });
      assert.ok(!sides.every(s => s > 0) && !sides.every(s => s < 0), "triangle contains the cover center");
    }
    assert.ok(nearest >= r - 1e-6 && nearest < r + 0.003, `rim clearance ${nearest - r}`);
  }
});

test("fitted paint builds four distinct shaders and its floor light follows visibility and seeks", { timeout: 15_000 }, async t => {
  const previous = globalThis.document;
  Object.assign(globalThis, { document: { fonts: [
    { family: "Gfx Head", status: "loaded" }, { family: "Gfx Body", status: "loaded" },
  ] } });
  t.after(() => { globalThis.document = previous; });
  const { renderer } = shaderHarness("WGSL");
  renderer.render = () => {};
  renderer.clear = () => {};
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  const e = { renderer, scene: new THREE.Scene(), splats: Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY }),
    refCam: new THREE.PerspectiveCamera(), layers: [[]], gpu: { backend: "webgpu" },
    fit: { depth: new THREE.Texture() }, dof: { apertureTan: { value: 0 } }, clear: 0 } as unknown as Engine;
  const designs = designsOf("paint");
  assert.equal(designOf(samplePaint()).id, "thermoplastic");
  assert.deepEqual(designs.map(d => d.id), ["thermoplastic", "sprayStencil", "lightStrip", "chalk"]);
  const cfg = {
    items: designs.map(({ id }): PaintItem => ({ ...samplePaint(), name: id, design: id, until: 5,
      glyphs: ["left", "right", "straight", "uturn"], treat: ["deadBulbs"], seed: 51 })),
    fit: false, light: { exposure: 1, wb: [1, 1, 1] as const }, textured: true,
    fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
    colors: { plate: "#20242a", accent: "#f0c149", ink: "#f2efe8", inkDim: "#b8bec6" },
  };
  await assert.rejects(buildGfx({ ...e, fit: undefined }, cfg), /thermoplastic.*paint.*fitting/);
  const gfx = await buildGfx(e, cfg);
  assert.ok(e.paintSeat?.enabled);
  assert.equal(e.probeTargets?.size, 4);
  assert.equal(e.pieceLights?.slots.length, 1);
  const shaders = new Set<string>();
  for (const obj of gfx.objects) {
    const mesh = obj as InstanceType<typeof THREE.Mesh>;
    assert.ok(!Array.isArray(mesh.material) && fitSurfaces.has(mesh.material));
    assert.equal(mesh.material.depthWrite, true);
    for (const language of ["WGSL", "GLSL"] as const) {
      const { fragmentShader } = buildShaders(language, mesh);
      assert.match(fragmentShader, /vRoadLight/);
      const cube = fragmentShader.match(language === "WGSL" ? /var (\w+)\s*:\s*texture_cube</ : /uniform\s+samplerCube\s+(\w+)/);
      assert.ok(cube, "paint retains its reflection probe");
      const lookup = new RegExp(`(?:textureSampleLevel|textureLod)\\(\\s*${cube[1]}\\s*,`, "g");
      assert.equal([...fragmentShader.matchAll(lookup)].length, 1, "paint samples the probe only for reflections");
      assert.match(fragmentShader, /discard/);
      assert.doesNotMatch(fragmentShader, /undefined|NaN/);
      shaders.add(fragmentShader);
    }
  }
  assert.equal(shaders.size, 8);
  const radiance = () => e.pieceLights!.slots[0].radiance.value.length();
  gfx.update(3);
  const lit = radiance();
  assert.ok(lit > 0);
  for (const t of [0, 5]) { gfx.update(t); assert.equal(radiance(), 0); }
  gfx.update(3);
  assert.equal(radiance(), lit);
  gfx.setVisible(false);
  assert.equal(e.paintSeat.enabled, false);
  gfx.update(3);
  assert.equal(radiance(), 0);
  gfx.setVisible(true);
  assert.equal(e.paintSeat.enabled, true);
  gfx.update(3);
  assert.equal(radiance(), lit);
  for (const target of e.probeTargets!) target.dispose();
});

test("paint meshes the film font's ink and leaves its counters open in the reading frame", { timeout: 10_000 }, async t => {
  const { buildPaintGeometry } = await import("../src/kinds/paint.ts");
  const { faceOf } = await import("../src/gfxPlan.ts");
  const it: PaintItem = { ...samplePaint(), lines: ["O"], glyphs: [], along: { u: 0, v: 3 } };
  it.ground = { ...it.ground, holes: [] };
  const previous = globalThis.document, draws: string[] = [];
  // Supply a deterministic O outline at the Canvas boundary; everything from its coverage to the final mesh is real.
  const ctx = {
    font: "", setTransform() {},
    measureText: () => ({ actualBoundingBoxAscent: 160, actualBoundingBoxDescent: 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 134 }),
    fillText(line: string) { draws.push(this.font + "/" + line); },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const data = new Uint8ClampedArray(4 * w * h);
      for (let j = 0; j < h; ++j) for (let i = 0; i < w; ++i) {
        const radius = Math.hypot((i + 0.5 - w / 2) / (w / 2 - 5), (j + 0.5 - h / 2) / (h / 2 - 5));
        data[(j * w + i) * 4 + 3] = radius >= 0.54 && radius <= 1 ? 255 : 0;
      }
      return { data };
    },
  };
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => ctx }) } });
  t.after(() => { globalThis.document = previous; });
  const geometry = buildPaintGeometry(it, '800 $px "Gfx Head"');
  assert.deepEqual(draws, ['800 160px "Gfx Head"/O']);
  const p = geometry.getAttribute("position"), uv = geometry.getAttribute("paintCoord"), n = geometry.getAttribute("normal");
  assert.ok(p.count > 100);
  const { center, corners, capM } = faceOf(it);
  assert.deepEqual(center, [0, paintHeight(0, 0), 0]);
  assert.equal(capM, it.cap);
  assert.ok(corners[1][2] > corners[0][2], "line reads along +v");
  for (let i = 0; i < uv.count; ++i) {
    assert.ok(Math.hypot(uv.getX(i), uv.getY(i)) > 0.33, "open counter");
    assert.ok(Math.abs(uv.getX(i) - p.getZ(i)) < 1e-6 && Math.abs(uv.getY(i) + p.getX(i)) < 1e-6);
    assert.ok(n.getY(i) > 0, "stroke faces up");
  }
});

/**
 * A fitted engine whose probes read back a uniform scene: 0.5, or what `value` gives for the probe's position, above or
 * below its horizon.
 */
function litEngine(value: (at: number[], below: boolean, channel: number) => number = () => 0.5) {
  const { renderer } = shaderHarness("WGSL");
  const e = { renderer, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(),
    splats: Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY }),
    layers: [[]], gpu: { backend: "webgpu" }, fit: { depth: new THREE.Texture() },
    dof: { apertureTan: { value: 0 } }, clear: 0 } as unknown as Engine;
  const seen = new Map<unknown, number[]>(), at: number[][] = [];
  renderer.render = (drawn, camera) => {
    if (drawn === e.scene) seen.set(renderer.getRenderTarget(), camera.getWorldPosition(new THREE.Vector3()).toArray());
  };
  renderer.clear = () => {};
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  const reads: number[] = [];
  const one = THREE.DataUtils.toHalfFloat(1);
  Object.assign(renderer, { readRenderTargetPixelsAsync: async (target: unknown, x: number, y: number, w: number, h: number,
    _index: number, face: number) => {
    reads.push(face);
    if (face === 0) at.push(seen.get(target)!);
    const texels = [false, true].map(below =>
      [0, 1, 2].map(c => THREE.DataUtils.toHalfFloat(value(seen.get(target)!, below, c))));
    // Face 2 looks up and face 3 down; on the side faces the second half of the rows looks below the horizon.
    const below = (i: number) => face === 3 || (face !== 2 && Math.floor(i / 4 / w) >= h / 2);
    return Uint16Array.from({ length: w * h * 4 }, (_, i) => i % 4 === 3 ? one : texels[Number(below(i))][i % 4]);
  } });
  return { e, reads, at };
}
const litCfg = (items: ArrowItem[], white?: unknown, whites?: unknown[]) => ({ items, light: { exposure: 1, wb: [1, 1, 1] as const },
  textured: true,
  place: readPlace({ name: "", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null,
    ...(white === undefined ? {} : { white }), ...(whites === undefined ? {} : { whites }) } }),
  fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" } });

test("nine lit pieces render: the two closest lights merge into the eighth and the log names them", { timeout: 20000 }, async t => {
  const { e } = litEngine();
  const log = t.mock.method(console, "log", () => {});
  const us = [0, 10, 10.4, 20, 30, 40, 50, 60, 70];
  const items = us.map((u, i): ArrowItem => ({ ...arrow, name: `lit-${i + 1}`, design: "lightTube", at: { u, v: 0, y: 1.4 } }));
  const gfx = await buildGfx(e, litCfg(items));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  assert.equal(e.pieceLights?.slots.length, 8);
  assert.ok(log.mock.calls.some(call => call.arguments[0] === "gfx-lights: 8 (merged: lit-2+lit-3)"));
  for (const time of [3, 0, 6]) gfx.update(time);
  const merged = e.pieceLights!.slots[1].sphere.value;
  gfx.update(6);
  assert.ok(Math.abs(merged.x - 10.2) < 0.05, `merged light at ${merged.x}`);
  assert.ok(e.pieceLights!.slots[1].radiance.value.length() > e.pieceLights!.slots[0].radiance.value.length());
});

test("a measured white calibrates every fitted piece; a sheet without it bakes as before", { timeout: 20000 }, async t => {
  const white = { level: 0.8, at: [1, 0, 2], normal: [0, 1, 0] };
  const calibrated = litEngine();
  const log = t.mock.method(console, "log", () => {});
  await buildGfx(calibrated.e, litCfg([arrow], white));
  t.after(() => { for (const probe of calibrated.e.probeTargets ?? []) probe.dispose(); });
  // The white's probe once for the place, then the piece's: each read back once, face by face.
  assert.deepEqual(calibrated.reads, [0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]);
  assert.equal(calibrated.e.probeTargets?.size, 1);
  assert.ok(log.mock.calls.some(call => String(call.arguments[0])
    === 'gfx-light "exit": the white at [1, 0, 2] (level 0.8, drawn [0.500, 0.500, 0.500]), gain [1.176, 1.176, 1.176]'));
  for (const sheet of [undefined, null]) {
    const plain = litEngine();
    await buildGfx(plain.e, litCfg([arrow], sheet, [{ ...white, rgb: [0.8, 0.8, 0.8], area: 1, clipped: false }]));
    assert.deepEqual([plain.reads, plain.e.probeTargets?.size], [[], 1]);
    for (const probe of plain.e.probeTargets ?? []) probe.dispose();
  }
});

test("each fitted piece takes the gain of the nearest white in range; beyond 20 m, the place's white", { timeout: 20000 }, async t => {
  const log = t.mock.method(console, "log", () => {});
  const white = { level: 0.8, at: [0.5, 0, 0], normal: [0, 1, 0] };
  const patch = (x: number) => ({ level: 0.6, rgb: [0.6, 0.6, 0.6], at: [x, 0, 0], normal: [0, 1, 0], area: 1, clipped: false });
  const whites = [patch(0.5), patch(12)];
  // The first white's probe sees 0.5 everywhere; the second's sees its white drawn at 0.25 below it, in the same light:
  // two gains. A white's probe stands 0.1 m out along its normal.
  const lit = (p: number[], below: boolean) => p[0] === 12 && p[1] === 0.1 && below ? 0.25 : 0.5;
  const pieces = [{ ...arrow, name: "near", at: { u: 0, v: 0, y: 1.4 } }, { ...arrow, name: "far", at: { u: 13, v: 0, y: 1.4 } },
    { ...arrow, name: "away", at: { u: 40, v: 0, y: 1.4 } }];
  const { e, at } = litEngine(lit);
  await buildGfx(e, litCfg(pieces, white, whites));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  // The place's reference first, then each local calibration once and one probe per piece.
  assert.deepEqual(at, [[0.5, 0.1, 0], [0.5, 0.1, 0], [0, 1.4, 0], [12, 0.1, 0], [13, 1.4, 0], [40, 1.4, 0]]);
  const lines = log.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("gfx-light"));
  assert.deepEqual(lines, [
    'gfx-light "near": the white at [0.5, 0, 0] (level 0.6, drawn [0.500, 0.500, 0.500]), gain [1.176, 1.176, 1.176]',
    'gfx-light "far": the white at [12, 0, 0] (level 0.6, drawn [0.250, 0.250, 0.250]), gain [0.588, 0.588, 0.588]',
    'gfx-light "away": the white at [0.5, 0, 0] (level 0.8, drawn [0.500, 0.500, 0.500]), gain [1.176, 1.176, 1.176]',
  ]);
});

test("a bad local white warns with its sheet index and falls back in distance order, then to the place", { timeout: 20000 }, async t => {
  const patch = (x: number) => ({ level: 0.5, rgb: [0.5, 0.5, 0.5], at: [x, 0, 0], normal: [0, 1, 0], area: 1, clipped: false });
  const white = patch(30), whites = [patch(5), patch(3), patch(1), patch(4), patch(2)];
  const { e, at } = litEngine(([x], below, c) => {
    if (x === 1 && c === 2) return 0; // one channel gets no light
    if (x === 2 && !below && c === 1) return 0.002; // a very high finite gain
    if (x === 3 && below && c === 0) return 0.0625; // red gain below 0.25x
    if (below && c === 2) return x === 4 ? 1 : 0.2; // x=4 has 5x the place's blue gain
    return 0.5;
  });
  const log = t.mock.method(console, "log", () => {});
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  await buildGfx(e, litCfg([arrow, { ...arrow, name: "neighbor" }, { ...arrow, name: "edge", at: { ...arrow.at, u: -18.5 } }], white, whites));
  const lines = log.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("gfx-light "));
  assert.deepEqual(lines.map(line => line.match(/measured\.whites\[\d+\]|the white at \[[^\]]+\]/)?.[0]), [
    "measured.whites[2]", "measured.whites[4]", "measured.whites[1]", "measured.whites[3]", "the white at [5, 0, 0]",
    "the white at [5, 0, 0]", "the white at [30, 0, 0]",
  ]);
  assert.match(lines[0], /warning:.*nonfinite gain/);
  for (const line of lines.slice(1, 4)) assert.match(line, /warning:.*outside 0\.25x to 4x/);
  assert.deepEqual(at.filter(p => p[1] === 1.4), [[0, 1.4, 0], [0, 1.4, 0], [-18.5, 1.4, 0]]);
});

test("a failed place white names measured.white even with a usable local white", { timeout: 20000 }, async () => {
  const white = { level: 0.5, at: [30, 0, 0], normal: [0, 1, 0] };
  const local = { ...white, at: [1, 0, 0], rgb: [0.5, 0.5, 0.5], area: 1, clipped: false };
  for (const [above, below, reason] of [[0, 0, "nonfinite gain"], [0.002, 0.5, "outside 0.25x to 12x"],
    [0.5, 0.01, "outside 0.25x to 12x"]] as const) {
    const { e, at } = litEngine(([x], down, c) => x === 30 && c === 1 ? (down ? below : above) : 0.5);
    await assert.rejects(buildGfx(e, litCfg([arrow], white, [local])), (error: Error) => {
      assert.match(error.message, /^src\/place\.json: measured\.white at \[30,0,0\]/);
      assert.ok(error.message.includes(reason), error.message);
      assert.match(error.message, /run python -I tools\/placesheet\.py again$/);
      return true;
    });
    assert.deepEqual(at, [[30, 0.1, 0]]);
    assert.equal(e.probeTargets?.size ?? 0, 0);
  }
});

test("renderer errors from place and local probes propagate unchanged", { timeout: 20000 }, async () => {
  const white = { level: 0.5, at: [30, 0, 0], normal: [0, 1, 0] };
  const local = { ...white, at: [1, 0, 0], rgb: [0.5, 0.5, 0.5], area: 1, clipped: false };
  for (const failedX of [30, 1]) {
    const failure = new Error("the phone renderer is disposed");
    const { e } = litEngine(([x]) => {
      if (x === failedX) throw failure;
      return 0.5;
    });
    await assert.rejects(buildGfx(e, litCfg([arrow], white, [local])), error => error === failure);
  }
});

test("the debug white plate is a matte 0.85 fitted plate, 0.4 m square, at its point and facing", { timeout: 20000 }, async t => {
  const white = { level: 0.8, at: [1, 0, 2], normal: [0, 1, 0] };
  for (const [normal, facing] of [[{ u: 0, v: -1 }, [0, 0, -1]], [undefined, [0, 1, 0]]] as const) {
    const { e, reads } = litEngine();
    e.debugWhitePlate = { at: { u: 1, v: 2, y: 0.5 }, normal };
    const gfx = await buildGfx(e, litCfg([arrow], white));
    t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
    assert.equal(reads.length, 18); // the plate shares the place's calibration
    const plate = gfx.objects.at(-1) as InstanceType<typeof THREE.Mesh>;
    assert.ok(plate.geometry instanceof THREE.PlaneGeometry);
    assert.deepEqual([plate.geometry.parameters.width, plate.geometry.parameters.height], [0.4, 0.4]);
    assert.deepEqual(plate.position.toArray(), [1, 0.5, 2]);
    const toward = new THREE.Vector3(0, 0, 1).applyQuaternion(plate.quaternion).toArray().map(v => Math.round(v * 1e9) / 1e9 || 0);
    assert.deepEqual(toward, facing);
    const surface = fitSurfaces.get(plate.material as InstanceType<typeof THREE.Material>)!;
    assert.deepEqual((surface.albedo as unknown as { value: { toArray(): number[] } }).value.toArray(), [0.85, 0.85, 0.85]);
    assert.deepEqual([(surface.roughness as unknown as { value: number }).value, (surface.metalness as unknown as { value: number }).value], [1, 0]);
    for (const time of [0, 5]) {
      gfx.update(time);
      assert.equal(plate.visible, true);
    }
    gfx.setVisible(false);
    gfx.update(5);
    assert.equal(plate.visible, false);
  }
  const unfitted = litEngine().e;
  unfitted.fit = undefined;
  unfitted.debugWhitePlate = { at: { u: 0, v: 0, y: 1 } };
  await assert.rejects(buildGfx(unfitted, litCfg([])), { message: "debug.whitePlate needs the fitting layer: a film with a fitted piece" });
});

// ---------------------------------------------------------------------------------------------------- sign designs
const signCanvasDoc = () => {
  const ctx = { font: "", fillStyle: "", textAlign: "left", textBaseline: "alphabetic", setTransform() {}, drawImage() {},
    fillRect(_x: number, _y: number, _w: number, _h: number) {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillText() {}, fill() {},
    moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, arc() {}, translate() {}, rotate() {}, scale() {},
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
    strokeRect() {}, roundRect() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    measureText: (s: string) => ({ width: s.length * 10, actualBoundingBoxAscent: 20 }) };
  return { createElement: () => {
    const c = { width: 2, height: 2, getContext: () => ({ ...ctx, canvas: c }) };
    return c;
  }, fonts: { forEach: (cb: (f: { family: string; status: string }) => void) => {
    cb({ family: "Gfx Head", status: "loaded" });
    cb({ family: "Gfx Body", status: "loaded" });
  } } };
};
const signCfg = (items: GfxItem[], more: Record<string, unknown> = {}) => ({ items, light: { exposure: 1, wb: [1, 1, 1] as const },
  textured: false, fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" }, ...more });
const baseSign: SignItem = { kind: "sign", name: "exit", t0: 1, faceToward: { u: 0, v: 5 }, at: { u: 1, v: 0, y: 2.6 },
  w: 2, h: 0.6, text: "Exit", hangTo: 3.2 };
const sceneEngine = () => {
  const { renderer } = shaderHarness("WGSL");
  renderer.render = () => {};
  renderer.clear = () => {};
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  Object.assign(renderer, { getMaxAnisotropy: () => 8 });
  return { renderer, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(),
    splats: Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY }),
    layers: [[]], gpu: { backend: "webgpu" }, fit: { depth: new THREE.Texture() },
    dof: { apertureTan: { value: 0 } }, clear: 0 } as unknown as Engine;
};
const withSignDoc = async <T,>(run: () => Promise<T>) => {
  const previous = globalThis.document;
  Object.assign(globalThis, { document: signCanvasDoc() });
  try { return await run(); } finally { Object.assign(globalThis, { document: previous }); }
};
const meshesOf = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  const meshes: InstanceType<typeof THREE.Mesh>[] = [];
  for (const root of gfx.objects) root.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o); });
  return meshes;
};
/**
 * Shader text with its decimals at 9 significant digits, all that an f32 holds. Math.pow's last bit differs between Node 22
 * and 24, so a constant that went through the sRGB curve prints differently (1.0757711759433242 or ...244).
 */
const f32Text = (code: string) => code.replace(/\b\d+\.\d+(?:e[+-]?\d+)?/g, n => String(+(+n).toPrecision(9)));
/**
 * The geometry, the transforms and the material programs of a built piece, as one hash. "f32" hashes the programs as
 * [f32Text]: use it for a piece whose shader holds constants from Math.pow.
 */
const fingerprint = (gfx: { objects: InstanceType<typeof THREE.Object3D>[]; update(t: number): void }, times: number[],
  shaders: boolean | "f32" = false) => {
  const hash = createHash("sha256");
  for (const time of times) {
    gfx.update(time);
    for (const root of gfx.objects) root.updateMatrixWorld(true);
    for (const mesh of meshesOf(gfx)) {
      hash.update(JSON.stringify([time, mesh.visible, mesh.geometry.type, mesh.matrixWorld.elements.map(v => +v.toFixed(6)),
        mesh.material instanceof THREE.Material ? mesh.material.type : (mesh.material as unknown[]).length]));
      const position = mesh.geometry.getAttribute("position");
      hash.update(Buffer.from(position.array.buffer, position.array.byteOffset, position.array.byteLength));
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      // A fitted material's program key counts nodes made so far in the process, so it moves with unrelated code;
      // its WGSL does not.
      for (const material of materials) {
        if (!shaders) hash.update(material.customProgramCacheKey());
        else {
          const built = buildShaders("WGSL", Array.isArray(mesh.material) ? new THREE.Mesh(mesh.geometry, material) : mesh);
          const code = built.vertexShader + built.fragmentShader;
          hash.update(shaders === "f32" ? f32Text(code) : code);
        }
      }
    }
  }
  return hash.digest("hex");
};

test("a sign with no design, or classic, builds as it did on slim-guide", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const [label, item, cfg, expected] of [
      ["plain", baseSign, {}, "e9f46d0713083fffe9b06a805697c2d49e13848e580bd4b49b2b5e1dd8e95670"],
      ["classic named", { ...baseSign, design: "classic" }, {}, "e9f46d0713083fffe9b06a805697c2d49e13848e580bd4b49b2b5e1dd8e95670"],
      ["fitted by the film", baseSign, { fit: true }, "2dc124fd55035eaa155dd557482314cdd06a3e1b6d5881df5d1493b320b23482"],
    ] as [string, SignItem, Record<string, unknown>, string][]) {
      const e = sceneEngine();
      const gfx = await buildGfx(e, signCfg([item], cfg));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      assert.equal(fingerprint(gfx, [0, 1.2, 2.5, 6], !!cfg.fit), expected, label);
    }
  });
});

const { lightSpots, signFacing, signLightAt } = await import("../src/gfxPlan.ts");
const { itemNeedsFit } = await import("../src/gfxDesign.ts");
const { makeSign, FACE_WHITE } = await import("../src/kinds/sign.ts");
const { kelvinColor } = await import("../src/gfxLook.ts");
const signDesigns = ["classic", "lightbox", "enamel"] as const;
const fittedSign = (design: string, more: Partial<SignItem> = {}): SignItem => ({ ...baseSign, design, ...more });
const buildSigns = async (items: SignItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
const snapshotOf = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  for (const root of gfx.objects) root.updateMatrixWorld(true);
  return meshesOf(gfx).map(m => [m.visible, ...m.matrixWorld.elements, m instanceof THREE.InstancedMesh ? m.count : -1]);
};

test("every sign design but classic draws with the scan's light", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.equal(itemNeedsFit(cfg, baseSign), false);
  assert.equal(itemNeedsFit(cfg, fittedSign("classic")), false);
  assert.equal(itemNeedsFit(cfg, fittedSign("lightbox")), true);
  assert.equal(itemNeedsFit(cfg, fittedSign("enamel")), true);
  assert.deepEqual(designsOf("sign").map(d => d.id), [...signDesigns]);
});

test("a lightbox makes one piece light, an enamel plate and a classic plate none", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const [design, lights] of [["lightbox", 1], ["enamel", 0], ["classic", 0]] as const) {
      const { e } = await buildSigns([fittedSign(design)], t);
      assert.equal(e.pieceLights?.slots.length ?? 0, lights, design);
    }
  });
});

test("the lightbox's planned light spot is where its builder puts the light", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const item of [fittedSign("lightbox"), fittedSign("lightbox", { at: { u: -2, v: 1.5, y: 3.1 }, h: 0.9,
      faceToward: { u: 4, v: -3 } })]) {
      const { e, gfx } = await buildSigns([item], t);
      gfx.update(item.t0 + 3);
      const slot = e.pieceLights!.slots[0].sphere.value;
      const [spot] = lightSpots(item, "lightbox");
      assert.equal(spot.name, item.name);
      assert.ok(Math.hypot(slot.x - spot.at[0], slot.y - spot.at[1], slot.z - spot.at[2]) < 0.001, `${slot.toArray()} vs ${spot.at}`);
      // 0.2 m in front of the middle of the face, on the walker's side
      const top = new THREE.Vector3(...world(item.at.u, item.at.v, item.at.y));
      const toward = new THREE.Vector3(...world(item.faceToward.u, item.faceToward.v, item.at.y)).sub(top).normalize();
      const expected = top.clone().add(new THREE.Vector3(0, -item.h / 2, 0)).addScaledVector(toward, 0.2);
      assert.ok(expected.distanceTo(new THREE.Vector3(...spot.at)) < 1e-9);
      assert.deepEqual(signLightAt(item), spot.at);
      assert.deepEqual(lightSpots(item, "enamel"), []);
      assert.deepEqual(lightSpots(item, "classic"), []);
    }
  });
});

test("the lightbox's light is warm white, or the place's kelvin, and fades in with the sign", { timeout: 30_000 }, async t => {
  const { readPlace } = await import("../src/place.ts");
  await withSignDoc(async () => {
    const place = (kelvin: number) => readPlace({ name: "", measured: { palette: [], brightness: 0.5, kelvin, keyLight: null } });
    const colors: number[][] = [];
    for (const more of [{}, { place: place(2200) }, { place: place(9000) }]) {
      const { e, gfx } = await buildSigns([fittedSign("lightbox")], t, more);
      gfx.update(0);
      assert.equal(e.pieceLights!.slots[0].radiance.value.length(), 0, "dark before it hangs");
      gfx.update(baseSign.t0 + 3);
      const radiance = e.pieceLights!.slots[0].radiance.value;
      assert.ok(radiance.length() > 0);
      colors.push(radiance.toArray().map(v => v / Math.max(...radiance.toArray())));
    }
    assert.ok(colors[0][0] > colors[0][2] * 1.4, "warm by default");
    assert.ok(colors[1][2] < colors[0][2], "2200 K is warmer still");
    assert.ok(colors[2][2] > colors[2][0] * 0.95, "9000 K is cool");
  });
  const [r, g, b] = kelvinColor(3500);
  assert.ok(r === 1 && g < 1 && b < g);
});

test("a sign's state is a pure function of film time for every design", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const items = [fittedSign("classic"), fittedSign("lightbox", { name: "box" }), fittedSign("enamel", { name: "plate" }),
      fittedSign("enamel", { name: "rigid", rods: "rods" }), fittedSign("lightbox", { name: "hung", rods: "chains" })];
    const { gfx } = await buildSigns(items, t);
    gfx.update(6);
    const fresh = snapshotOf(gfx);
    gfx.update(9); gfx.update(2); gfx.update(6);
    assert.deepEqual(snapshotOf(gfx), fresh);
    gfx.update(1.8); // while the rods come down
    const early = snapshotOf(gfx);
    gfx.update(6); gfx.update(1.8);
    assert.deepEqual(snapshotOf(gfx), early);
  });
});

test("chains pay out link by link, rods grow, and rods: chains or rods overrides each design's default", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { gfx } = await buildSigns([fittedSign("enamel", { name: "chained" }), fittedSign("enamel", { name: "stiff", rods: "rods" }),
      fittedSign("lightbox", { name: "stiffbox" }), fittedSign("lightbox", { name: "chainbox", rods: "chains" })], t);
    const kinds = gfx.objects.map(root => {
      const found: string[] = [];
      root.traverse(o => {
        if (o instanceof THREE.InstancedMesh) found.push("chain");
        else if (o instanceof THREE.Mesh && o.geometry instanceof THREE.CylinderGeometry && o.geometry.parameters.height === 1) found.push("rod");
      });
      return [...new Set(found)].join();
    });
    assert.deepEqual(kinds, ["chain", "rod", "rod", "chain"]);
    const chain = (root: InstanceType<typeof THREE.Object3D>) => {
      let found: InstanceType<typeof THREE.InstancedMesh> | undefined;
      root.traverse(o => { if (o instanceof THREE.InstancedMesh) found ??= o; });
      return found!;
    };
    const links = chain(gfx.objects[0]);
    gfx.update(baseSign.t0 + 0.2);
    const early = links.count;
    gfx.update(baseSign.t0 + 3);
    assert.ok(early > 0 && early < links.count, `${early} of ${links.count}`);
    assert.ok(links.count > 20);
    gfx.update(baseSign.t0 - 1);
    assert.ok(gfx.objects.every(root => !root.visible));
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every sign design builds to ${language}`, { timeout: 60_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildSigns(signDesigns.map(design => fittedSign(design, { name: design })), t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), `${root.name} fitted`);
          const probe = Array.isArray(o.material) ? new THREE.Mesh(o.geometry, material) : o;
          const { fragmentShader, vertexShader } = buildShaders(language, probe);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 8);
    });
  });
}

test("an unknown design, a bad rods value or an impossible size names the sign and fails", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ design: "neon" }, /graphic "exit": no design "neon" for sign; try: classic, lightbox, enamel/],
      [{ rods: "cables" }, /graphic "exit" \(sign\): rods must be "rods" or "chains"/],
      [{ design: "enamel", rods: "wire" }, /graphic "exit" \(sign\): rods must be/],
      [{ design: "lightbox", w: 0 }, /graphic "exit" \(sign\): w must be a positive/],
      [{ design: "enamel", h: -1 }, /graphic "exit" \(sign\): h must be a positive/],
      [{ design: "lightbox", w: 0.2 }, /graphic "exit" \(sign\): a lightbox needs w of at least 0\.3 m/],
      [{ design: "enamel", hangTo: 2.62 }, /graphic "exit" \(sign\): hangTo 2\.62 must be at least 0\.05 m above/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseSign, ...change } as SignItem])), message);
    }
    // Built by hand without the film's fitting, a fitted design says so.
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [0, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeSign>[0];
    assert.throws(() => makeSign(bare, fittedSign("lightbox")), /graphic "exit" \(sign\) requires scan fitting/);
  });
});

test("a sign design with a new treatment changes its material, and an empty list changes nothing", { timeout: 120_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "neglected", "pristine"] as const;
  const signature = async (item: SignItem, theme?: string) => {
    const { gfx } = await buildSigns([item], t, { theme }); // an explicit list overrides the theme
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (!shaders.has(material)) shaders.set(material,
          buildShaders("WGSL", Array.isArray(mesh.material) ? new THREE.Mesh(mesh.geometry, material) : mesh).fragmentShader);
      }
    }
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify(snapshotOf(gfx))).digest("hex");
  };
  await withSignDoc(async () => {
    for (const design of ["lightbox", "enamel"] as const) {
      const none = await signature(fittedSign(design, { treat: [] }));
      assert.equal(await signature(fittedSign(design, { treat: [] })), none, `${design}: repeatable`);
      assert.notEqual(await signature(fittedSign(design), "abandoned"), none, `${design}: the theme does act`);
      assert.equal(await signature(fittedSign(design, { treat: [] }), "abandoned"), none, `${design}: [] changes nothing`);
      for (const treatment of treatments) {
        if (design === "enamel" && (treatment === "flicker" || treatment === "deadBulbs")) continue; // nothing on it is lit
        assert.notEqual(await signature(fittedSign(design, { treat: [treatment] })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("dead tubes darken the lightbox and its light, flicker moves it, neglected hangs it off true by up to 2 degrees", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const radiance = async (treat: SignItem["treat"], at: number) => {
      const { e, gfx } = await buildSigns([fittedSign("lightbox", { treat })], t);
      gfx.update(at);
      return { length: e.pieceLights!.slots[0].radiance.value.length(), gfx };
    };
    const live = (await radiance([], 6)).length;
    assert.ok(live > 0);
    assert.ok((await radiance(["deadBulbs"], 6)).length < live * 0.95);
    assert.ok(log.mock.calls.some(call => /lightbox .*, 5 tubes, 1 dead$/.test(String(call.arguments[0]))));
    const lengths = [];
    for (const at of [6, 6.013, 6.041, 6.09]) lengths.push((await radiance(["flicker"], at)).length);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * live, lengths.join());
    assert.ok(lengths.every(v => v <= live * 1.001));
    const lean = (root: InstanceType<typeof THREE.Object3D>) => root.children[0].rotation.z;
    const straight = (await radiance([], 6)).gfx.objects[0];
    assert.equal(lean(straight), 0);
    const seen = new Set<number>();
    for (const seed of [11, 40021, 913345, 2845611, 71231111, 305419896]) {
      for (const design of ["lightbox", "enamel"]) {
        const { gfx } = await buildSigns([fittedSign(design, { treat: ["neglected"], seed })], t);
        const angle = Math.abs(lean(gfx.objects[0])) * 180 / Math.PI;
        assert.ok(angle >= 0.99 && angle <= 2.0001, `${design} ${seed}: ${angle}`);
        seen.add(+angle.toFixed(4));
      }
    }
    assert.ok(seen.size >= 5, "seeded, so each sign leans its own way");
  });
});

test("the enamel's chips are seeded and sit at its corners", { timeout: 30_000 }, async t => {
  const chips = async (seed: number) => {
    const spots: number[][] = [];
    const doc = signCanvasDoc();
    const make = doc.createElement;
    doc.createElement = () => {
      const c = make();
      const real = c.getContext;
      c.getContext = () => {
        const g = real() as Record<string, unknown>;
        g.moveTo = (px: number, py: number) => { spots.push([c.width, c.height, px, py]); };
        return g as ReturnType<typeof real>;
      };
      return c;
    };
    const previous = globalThis.document;
    Object.assign(globalThis, { document: doc });
    try { await buildSigns([fittedSign("enamel", { seed })], t); } finally { Object.assign(globalThis, { document: previous }); }
    return spots;
  };
  const a = await chips(5);
  assert.deepEqual(await chips(5), a);
  assert.notDeepEqual(await chips(6), a);
  assert.ok(a.length >= 8 && a.length <= 24, `${a.length} chips (2 blobs each, 1 to 3 per corner)`);
  for (const [w, h, px, py] of a) {
    assert.ok(Math.min(px, w - px) < h * 0.2 && Math.min(py, h - py) < h * 0.2, `${px},${py} on ${w}x${h}`);
  }
});

// --------------------------------------------------------------------------------------------------- label designs
const baseLabel: LabelItem = { kind: "label", name: "pillar", t0: 1, faceToward: { u: 0, v: 5 }, at: { u: 1, v: 0, y: 1.6 },
  w: 1.4, h: 0.5, text: "Column 7", sub: "Cast iron, 1904", anchor: { u: 1, v: -0.5, y: 1.35 } };
const basePost: LabelItem = { ...baseLabel, name: "post", post: { floor: 0.1 }, anchor: undefined, sub: undefined };

test("a label with no design, or classic, builds as it did before it moved", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const [name, item, cfg, expected] of [
      ["rod plain", baseLabel, {}, "227305a17994600fc4a1c83868c799bb8ea0af7f759a358c8290ac733431399e"],
      ["rod classic named", { ...baseLabel, design: "classic" }, {}, "227305a17994600fc4a1c83868c799bb8ea0af7f759a358c8290ac733431399e"],
      ["post plain", basePost, {}, "f1a540f0f68024f3c20a2ef6cda7cc6b0f56cf64d6ddbd8da2650054b7767c6b"],
      ["rod fitted by the film", baseLabel, { fit: true }, "80e3dc69b332f1fc4fe92c5c0ebcf12f635160a9f93f0cf8968aa385b0d32f0e"],
      ["post fitted by the film", basePost, { fit: true }, "afe49bf79fb43affc80446e8d269ee45358a4edc85fdd89f3fd280633cf91222"],
    ] as [string, LabelItem, Record<string, unknown>, string][]) {
      const e = sceneEngine();
      const gfx = await buildGfx(e, signCfg([item], cfg));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      assert.equal(fingerprint(gfx, [0, 0.8, 1.4, 3, 6], !!cfg.fit), expected, name);
    }
  });
});

const { calloutLightAt } = await import("../src/gfxPlan.ts");
const { CALLOUT_LIGHT, makeLabel } = await import("../src/kinds/label.ts");
const labelDesigns = ["classic", "callout", "placard"] as const;
const basePlacard: LabelItem = { ...basePost, name: "stand", at: { u: 1, v: 0, y: 1.2 }, sub: "Cast iron, 1904" };
const fittedLabel = (design: string, more: Partial<LabelItem> = {}): LabelItem =>
  ({ ...(design === "placard" ? basePlacard : baseLabel), design, ...more });
const buildLabels = async (items: LabelItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
const named = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }, name: string) => {
  let found: InstanceType<typeof THREE.Object3D> | undefined;
  for (const root of gfx.objects) root.traverse(o => { if (o.name === name) found ??= o; });
  return found;
};
const labelAnchor = (it: LabelItem) => new THREE.Vector3(...world(it.anchor!.u, it.anchor!.v, it.anchor!.y));

test("label designs: classic first, the others draw with the scan's light", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("label").map(d => d.id), [...labelDesigns]);
  assert.equal(itemNeedsFit(cfg, baseLabel), false);
  assert.equal(itemNeedsFit(cfg, fittedLabel("classic")), false);
  assert.equal(itemNeedsFit(cfg, fittedLabel("callout")), true);
  assert.equal(itemNeedsFit(cfg, fittedLabel("placard")), true);
  assert.equal(designOf(baseLabel).id, "classic");
});

test("a callout makes one piece light, a placard and a classic label none", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const [design, lights] of [["callout", 1], ["placard", 0], ["classic", 0]] as const) {
      const { e } = await buildLabels([fittedLabel(design)], t);
      assert.equal(e.pieceLights?.slots.length ?? 0, lights, design);
    }
  });
});

test("the callout's planned light spot is where its builder puts the light", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const item of [fittedLabel("callout"), fittedLabel("callout", { anchor: { u: -2, v: 1.5, y: 0.9 },
      at: { u: -1.6, v: 1.9, y: 1.15 }, faceToward: { u: 4, v: -3 } })]) {
      const { e, gfx } = await buildLabels([item], t);
      gfx.update(item.t0 + 3);
      const slot = e.pieceLights!.slots[0].sphere.value;
      const [spot] = lightSpots(item, "callout");
      assert.equal(spot.name, item.name);
      assert.ok(Math.hypot(slot.x - spot.at[0], slot.y - spot.at[1], slot.z - spot.at[2]) < 0.001, `${slot.toArray()} vs ${spot.at}`);
      assert.equal(slot.w, CALLOUT_LIGHT.radius, "its reach");
      // 0.1 m from the dot toward the walker, level with it
      const toward = new THREE.Vector3(...world(item.faceToward.u, item.faceToward.v, item.anchor!.y)).sub(labelAnchor(item)).normalize();
      assert.ok(labelAnchor(item).addScaledVector(toward, 0.1).distanceTo(new THREE.Vector3(...spot.at)) < 1e-9);
      assert.deepEqual(calloutLightAt(item), spot.at);
      for (const design of ["classic", "placard"]) assert.deepEqual(lightSpots(item, design), []);
    }
  });
});

test("the callout's leader starts at the anchor and its dot sits on it", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const item of [fittedLabel("callout"), fittedLabel("callout", { anchor: { u: 3, v: 2, y: 2.3 }, at: { u: 2.6, v: 2.4, y: 1.4 },
      faceToward: { u: -3, v: 6 }, w: 1.1, h: 0.4 })]) {
      const { gfx } = await buildLabels([item], t);
      gfx.update(item.t0 + 3);
      for (const root of gfx.objects) root.updateMatrixWorld(true);
      const anchor = labelAnchor(item);
      const leader = named(gfx, "leader")!;
      const dot = named(gfx, "dot")!;
      assert.ok(leader && dot);
      const start = new THREE.Vector3(0, 0, 0).applyMatrix4(leader.matrixWorld);
      const tip = new THREE.Vector3(0, 1, 0).applyMatrix4(leader.matrixWorld);
      assert.ok(start.distanceTo(anchor) < 0.001, `leader starts ${start.toArray()} not at ${anchor.toArray()}`);
      assert.ok(dot.getWorldPosition(new THREE.Vector3()).distanceTo(anchor) < 0.001);
      // its other end is on the panel's outline, near its middle
      const panel = new THREE.Vector3(...world(item.at.u, item.at.v, item.at.y));
      assert.ok(tip.distanceTo(panel) < Math.hypot(item.w, item.h) / 2 + 0.05 && tip.distanceTo(anchor) > 0.2, `tip ${tip.toArray()}`);
      gfx.update(item.t0 + 0.05); // the leader has not drawn yet
      for (const root of gfx.objects) root.updateMatrixWorld(true);
      const early = new THREE.Vector3(0, 1, 0).applyMatrix4(leader.matrixWorld);
      assert.ok(!leader.visible || early.distanceTo(start) < 0.05);
    }
  });
});

test("the callout's light is the accent color, fades in with the label, and follows flicker and dead bulbs", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const radiance = async (treat: LabelItem["treat"], at: number) => {
      const { e, gfx } = await buildLabels([fittedLabel("callout", { treat })], t);
      gfx.update(at);
      return e.pieceLights!.slots[0].radiance.value;
    };
    assert.equal((await radiance([], 0)).length(), 0, "dark before it appears");
    const live = await radiance([], 6);
    assert.ok(live.length() > 0);
    assert.ok(live.x > live.z, "the accent #d97b29 is orange");
    assert.equal((await radiance(["deadBulbs"], 6)).length(), 0, "a dead dot gives no light");
    const lengths: number[] = [];
    for (const at of [6, 6.013, 6.041, 6.09]) lengths.push((await radiance(["flicker"], at)).length());
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * live.length(), lengths.join());
    assert.ok(lengths.every(v => v <= live.length() * 1.001));
    assert.ok(log.mock.calls.some(call => /label "pillar" callout .*dot dead$/.test(String(call.arguments[0]))));
  });
});

test("a label's state is a pure function of film time for every design", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { gfx } = await buildLabels([fittedLabel("classic"), fittedLabel("callout", { name: "c" }),
      fittedLabel("placard", { name: "p" }), fittedLabel("classic", { name: "q", post: { floor: 0 }, anchor: undefined })], t);
    gfx.update(6);
    const fresh = snapshotOf(gfx);
    gfx.update(9); gfx.update(2); gfx.update(6);
    assert.deepEqual(snapshotOf(gfx), fresh);
    gfx.update(1.5); // while it draws itself
    const early = snapshotOf(gfx);
    gfx.update(6); gfx.update(1.5);
    assert.deepEqual(snapshotOf(gfx), early);
    gfx.update(0);
    assert.ok(gfx.objects.every(root => !root.visible));
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every label design builds to ${language}`, { timeout: 60_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildLabels(labelDesigns.map(design => fittedLabel(design, { name: design })), t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), `${root.name} fitted`);
          const probe = Array.isArray(o.material) ? new THREE.Mesh(o.geometry, material) : o;
          const { fragmentShader, vertexShader } = buildShaders(language, probe);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 6);
    });
  });
}

test("an unknown design, a placard with no post or an impossible size names the label and fails", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Partial<LabelItem> & Record<string, unknown>, RegExp][] = [
      [{ design: "neon" }, /graphic "pillar": no design "neon" for label; try: classic, callout, placard/],
      [{ design: "placard" }, /graphic "pillar" \(label\): a placard needs a post: \{ floor: <ground height> \}/],
      [{ design: "callout", anchor: undefined }, /graphic "pillar" \(label\): a callout needs an anchor/],
      [{ design: "callout", w: 0 }, /graphic "pillar" \(label\): w must be a positive/],
      [{ design: "placard", post: { floor: 0 }, h: -1 }, /graphic "pillar" \(label\): h must be a positive/],
      [{ design: "callout", w: 0.2 }, /graphic "pillar" \(label\): a callout needs w of at least 0\.3 m/],
      [{ design: "placard", post: { floor: 1.5 } }, /graphic "pillar" \(label\): the post's floor 1\.5 must be at least 0\.3 m below the plate/],
      [{ design: "classic", anchor: undefined }, /label "pillar" needs an anchor or a post/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseLabel, ...change } as LabelItem])), message);
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [0, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeLabel>[0];
    assert.throws(() => makeLabel(bare, fittedLabel("callout")), /graphic "pillar" \(label\) requires scan fitting/);
  });
});

test("a label design with a new treatment changes its material, and an empty list changes nothing", { timeout: 120_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "neglected", "pristine"] as const;
  const signature = async (item: LabelItem, theme?: string) => {
    const { gfx } = await buildLabels([item], t, { theme });
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!shaders.has(material)) shaders.set(material,
          buildShaders("WGSL", Array.isArray(mesh.material) ? new THREE.Mesh(mesh.geometry, material) : mesh).fragmentShader);
      }
    }
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify(snapshotOf(gfx))).digest("hex");
  };
  await withSignDoc(async () => {
    for (const design of ["callout", "placard"] as const) {
      const none = await signature(fittedLabel(design, { treat: [] }));
      assert.equal(await signature(fittedLabel(design, { treat: [] })), none, `${design}: repeatable`);
      assert.notEqual(await signature(fittedLabel(design), "abandoned"), none, `${design}: the theme does act`);
      assert.equal(await signature(fittedLabel(design, { treat: [] }), "abandoned"), none, `${design}: [] changes nothing`);
      for (const treatment of treatments) {
        if (design === "placard" && (treatment === "flicker" || treatment === "deadBulbs")) continue; // nothing on it is lit
        assert.notEqual(await signature(fittedLabel(design, { treat: [treatment] })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("a neglected placard's post leans up to 2 degrees, seeded; a pristine one stands true", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const lean = (root: InstanceType<typeof THREE.Object3D>) => root.children[0].rotation.z;
    const { gfx: straight } = await buildLabels([fittedLabel("placard", { treat: [] })], t);
    assert.equal(lean(straight.objects[0]), 0);
    const seen = new Set<number>();
    for (const seed of [11, 40021, 913345, 2845611, 71231111, 305419896]) {
      const { gfx } = await buildLabels([fittedLabel("placard", { treat: ["neglected"], seed })], t);
      const angle = Math.abs(lean(gfx.objects[0])) * 180 / Math.PI;
      assert.ok(angle >= 0.99 && angle <= 2.0001, `${seed}: ${angle}`);
      seen.add(+angle.toFixed(4));
      const again = await buildLabels([fittedLabel("placard", { treat: ["neglected"], seed })], t);
      assert.equal(lean(again.gfx.objects[0]), lean(gfx.objects[0]), "seeded");
    }
    assert.ok(seen.size >= 5);
  });
});

test("the placard stands on its post, with the plate slanted back toward the walker's eye", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const item = fittedLabel("placard");
    const { gfx } = await buildLabels([item], t);
    gfx.update(item.t0 + 3);
    for (const root of gfx.objects) root.updateMatrixWorld(true);
    const plate = named(gfx, "plate")!;
    const post = named(gfx, "post")!;
    assert.ok(plate && post);
    const foot = new THREE.Vector3(0, 0, 0).applyMatrix4(post.matrixWorld);
    assert.ok(Math.abs(foot.y - item.post!.floor) < 0.001, `post foot at ${foot.y}`);
    const center = new THREE.Vector3(...world(item.at.u, item.at.v, item.at.y));
    const mid = plate.getWorldPosition(new THREE.Vector3());
    assert.ok(mid.distanceTo(center) < 0.001, `plate centre ${mid.toArray()} vs ${center.toArray()}`);
    // the face's normal tips up: 15 to 40 degrees from the horizontal toward the walker
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(plate.matrixWorld);
    const tip = Math.asin(normal.y) * 180 / Math.PI;
    assert.ok(tip > 15 && tip < 40, `tipped ${tip} degrees`);
  });
});

test("a lightbox lights the scan as a face of its size at four times the local white: a pool near it, nothing past its reach", { timeout: 30_000 }, async t => {
  const { lightboxLight, LIGHTBOX_FACE_GLOW } = await import("../src/kinds/sign.ts");
  const { lightPower, spillIrradiance } = await import("../src/lightBudget.ts");
  await withSignDoc(async () => {
    const { e, gfx } = await buildSigns([fittedSign("lightbox"), fittedSign("enamel", { name: "plate" }), fittedSign("classic", { name: "old" })], t);
    const hazy = gfx.objects.map(root => {
      let n = 0;
      root.traverse(o => { if (o instanceof THREE.Mesh && o.layers.isEnabled(3)) n++; });
      return n;
    });
    assert.deepEqual(hazy, [1, 0, 0]);
    gfx.update(baseSign.t0 + 3);
    const slot = e.pieceLights!.slots[0];
    const { radius, power } = lightboxLight(baseSign, 1);
    // its face inside the 4 cm frame, four times the local white: the power, and a reach where it falls to 2 %
    assert.ok(Math.abs(power - lightPower((baseSign.w - 0.08) * (baseSign.h - 0.08), LIGHTBOX_FACE_GLOW)) < 1e-12);
    assert.equal(LIGHTBOX_FACE_GLOW, FACE_GLOW);
    // (its tubes are 92 to 100 % alive, so it reaches a little less than a box at full)
    assert.ok(slot.sphere.value.w <= radius && slot.sphere.value.w > 0.9 * radius, `${slot.sphere.value.w} vs ${radius}`);
    // a line light along the face, as wide as it
    const span = slot.span.value;
    assert.ok(Math.abs(span.length() - (baseSign.w / 2 - 0.04)) < 1e-9 && Math.abs(span.y) < 1e-12);
    const light = { at: slot.sphere.value.toArray().slice(0, 3) as V3, span: span.toArray() as V3, radius };
    const lit = slot.radiance.value.length() / Math.hypot(1, 1, 1); // about its power (a near-white tint)
    assert.ok(lit > 0.8 * power && lit < 1.2 * power, `${lit} vs ${power}`);
    // a surface half a meter in front of it, facing it, gains well over 15 %; one past its reach nothing
    const out = signFacing(baseSign);
    const at = (k: number): V3 => light.at.map((v, i) => v + out[i] * k) as V3;
    const back: V3 = out.map(v => -v) as V3;
    assert.ok(power * spillIrradiance(light, at(0.5), back) > 0.3, "half a meter in front");
    assert.equal(spillIrradiance(light, at(radius + 0.01), back), 0);
    // falling as a light does: under a fifth of the near value at 2 m
    assert.ok(spillIrradiance(light, at(2), back) < 0.2 * spillIrradiance(light, at(0.5), back));
  });
});

test("a powered lightbox emits above the local white and keeps its tubes lit under a bright probe", { timeout: 10_000 }, () => {
  const probe = {} as InstanceType<typeof THREE.CubeTexture>;
  const decode = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  for (const white of [0.18, 0.45, 0.8, 0.95]) {
    const light = { probe, sh: new Float32Array(27).fill(2), gain: [2, 2, 2] as V3, white: [white, white, white] as V3 };
    const lamp = decode(backlight(light));
    assert.ok(lamp >= 3.99 * decode(white));
    assert.ok(lamp >= decode(UNCALIBRATED_BACKLIGHT));
  }
  assert.equal(backlight(probe), UNCALIBRATED_BACKLIGHT);
});

// ---------------------------------------------------------------------------------------------------- neon designs
const { neonLightAt, neonFrame, bladeFrame, faceOf, settled: settledOf } = await import("../src/gfxPlan.ts");
const { neonLayout, neonLevels, neonFront, strikeAt: neonStrike, NEON_STRIKE, NEON_SETTLE } = await import("../src/kinds/neonPlan.ts");
const { makeNeon } = await import("../src/kinds/neon.ts");
const { GFX_SEE_THROUGH_LAYER } = await import("../src/fitLayer.ts");
const { engineRefusal } = await import("../src/gfxAdd.ts");
const neonDesigns = ["glassTube", "ledFlex", "bareTube"] as const;
const baseNeon: NeonItem = { kind: "neon", name: "open", t0: 1, at: { u: 1, v: 2, y: 1.8 }, normal: { u: 0, v: 1 }, text: "OPEN" };
const neonItem = (design: string, more: Partial<NeonItem> = {}): NeonItem => ({ ...baseNeon, design, ...more });
const arrowNeon = (design: string, more: Partial<NeonItem> = {}): NeonItem =>
  ({ ...baseNeon, design, text: undefined, shape: "arrowRight", name: "go", ...more });
const buildNeons = async (items: NeonItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
const litState = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  const lit: number[][] = [];
  for (const mesh of meshesOf(gfx)) {
    const attr = mesh.geometry.getAttribute("neonLit");
    if (attr) lit.push(Array.from(attr.array as Float32Array));
  }
  return lit;
};

test("every neon design draws with the scan's light, and the first is glass", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("neon").map(d => d.id), [...neonDesigns]);
  assert.equal(designOf(baseNeon).id, "glassTube");
  assert.equal(itemNeedsFit(cfg, baseNeon), true);
  for (const design of neonDesigns) assert.equal(itemNeedsFit(cfg, neonItem(design)), true, design);
  assert.equal(itemNeedsFit(cfg, arrowNeon("ledFlex")), true);
});

test("a neon piece makes one piece light, planned where its builder puts it (within 1 mm)", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const item of [neonItem("glassTube"), neonItem("ledFlex", { at: { u: -2, v: 1.5, y: 2.4 }, normal: { u: 0.6, v: -0.8 } }),
      arrowNeon("bareTube", { at: { u: 3, v: -1, y: 1.2 }, normal: { u: -1, v: 0 } })]) {
      const { e, gfx } = await buildNeons([item], t);
      assert.equal(e.pieceLights?.slots.length, 1, item.design);
      gfx.update(item.t0 + 3);
      const slot = e.pieceLights!.slots[0].sphere.value;
      const [spot] = lightSpots(item, item.design!);
      assert.equal(spot.name, item.name);
      assert.ok(Math.hypot(slot.x - spot.at[0], slot.y - spot.at[1], slot.z - spot.at[2]) < 0.001, `${slot.toArray()} vs ${spot.at}`);
      // 0.3 m in front of the piece's back center, along its normal
      const { o, n } = neonFrame(item);
      assert.ok(Math.hypot(spot.at[0] - o[0] - 0.3 * n[0], spot.at[1] - o[1], spot.at[2] - o[2] - 0.3 * n[2]) < 1e-9);
      assert.deepEqual(neonLightAt(item), spot.at);
      const toWorld = world(item.at.u + item.normal.u, item.at.v + item.normal.v, item.at.y);
      assert.ok(Math.hypot(toWorld[0] - o[0] - n[0] * Math.hypot(item.normal.u, item.normal.v), toWorld[2] - o[2] - n[2] * Math.hypot(item.normal.u, item.normal.v)) < 1e-9);
    }
  });
});

test("each neon design colors its tube, halos and spill, honors a chosen color, and switches off", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const defaults = { glassTube: [255, 8, 116], ledFlex: [0, 140, 255], bareTube: [255, 40, 8] };
    const { spillTint } = await import("../src/lightBudget.ts");
    const colors = { ...signCfg([]).colors, accent: "#ffffff" };
    for (const design of neonDesigns) for (const color of [undefined, "#38b266"]) {
      const expected = (color ? [56, 178, 102] : defaults[design]).map(v => v / 255);
      const { e, gfx } = await buildNeons([neonItem(design, { color })], t, { colors });
      gfx.update(6);
      const emitting = meshesOf(gfx).filter(mesh => mesh.geometry.getAttribute("neonLit")?.getX(0) === 1);
      assert.equal(emitting.length, 3, "tube and both halos");
      for (const mesh of emitting) {
        const attr = mesh.geometry.getAttribute("neonColor");
        assert.deepEqual([attr.getX(0), attr.getY(0), attr.getZ(0)], expected.map(Math.fround));
      }
      const radiance = e.pieceLights!.slots[0].radiance.value;
      const on = radiance.clone();
      assert.ok(on.length() > 0);
      assert.ok(on.clone().normalize().distanceTo(new THREE.Vector3(...spillTint(expected)).normalize()) < 1e-6);
      gfx.setVisible(false);
      gfx.update(6);
      assert.equal(radiance.length(), 0);
      assert.ok(gfx.objects.every(root => !root.visible));
      gfx.setVisible(true);
      gfx.update(6);
      assert.deepEqual(radiance.toArray(), on.toArray());
    }
  });
});

test("both neon halos can only brighten the surface behind them", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of neonDesigns) {
      const { e, gfx } = await buildNeons([neonItem(design)], t);
      const halos = meshesOf(gfx).filter(m => m.layers.isEnabled(GFX_SEE_THROUGH_LAYER) && m.geometry.hasAttribute("neonLit"));
      assert.equal(halos.length, 2);
      // Read the pipeline's blend state from each fitted material without drawing on a GPU.
      const { pipelineUtils } = e.renderer.backend as unknown as { pipelineUtils: {
        _getBlending(m: InstanceType<typeof THREE.Material>): { color: { operation: string; srcFactor: string; dstFactor: string } };
      } };
      for (const halo of halos) {
        assert.ok(halo.material instanceof THREE.Material && halo.material.transparent);
        const blend = pipelineUtils._getBlending(halo.material).color;
        assert.equal(blend.operation, "add");
        assert.equal(blend.srcFactor, "src-alpha");
        assert.ok(blend.dstFactor === "one" || blend.dstFactor === "one-minus-src-alpha");
        const c = halo.geometry.getAttribute("neonColor");
        for (const alpha of [0, 0.28, 0.55, 0.65, 1]) {
          const dst: number = blend.dstFactor === "one" ? 1 : 1 - alpha;
          for (const bg of [0.75, 0.05, 1]) for (const channel of [c.getX(0), c.getY(0), c.getZ(0)]) {
            const out: number = bg * dst + channel * 1.15 * alpha;
            assert.ok(out >= bg, `${design} alpha ${alpha}: ${bg} fell to ${out}`);
            if (alpha === 0) assert.equal(out, bg);
          }
        }
      }
    }
  });
});

test("a dark neon color reduces spill power and reach, and black casts no light", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const sample = async (color: string) => {
      const { e, gfx } = await buildNeons([neonItem("bareTube", { color })], t);
      gfx.update(6);
      const { radiance, sphere } = e.pieceLights!.slots[0];
      return { red: radiance.value.x, reach: sphere.value.w };
    };
    const full = await sample("#ff2808"), dark = await sample("#300018"), black = await sample("#000000");
    assert.ok(dark.red > 0 && dark.red < 0.05 * full.red);
    assert.ok(dark.reach < full.reach);
    assert.equal(black.red, 0);
  });
});

test("the neon light is the tube color, dark before the strike, and follows the chase", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { e, gfx } = await buildNeons([neonItem("glassTube", { color: "#3366ff" })], t);
    gfx.update(0);
    assert.equal(e.pieceLights!.slots[0].radiance.value.length(), 0, "dark before t0");
    gfx.update(baseNeon.t0 + 3);
    const rgb = e.pieceLights!.slots[0].radiance.value.toArray();
    assert.ok(rgb[2] > rgb[0] * 2 && rgb[2] > rgb[1], `blue: ${rgb}`);
    // an arrow's light follows its chase: it moves from step to step, and the same time gives the same light
    const arrow = await buildNeons([arrowNeon("glassTube")], t);
    const at = (s: number) => { arrow.gfx.update(baseNeon.t0 + s); return arrow.e.pieceLights!.slots[0].radiance.value.length(); };
    const readings = [2, 2.2, 2.4, 2.6, 2.8, 3].map(at);
    assert.ok(Math.max(...readings) - Math.min(...readings) > 0.01, readings.join());
    assert.equal(at(2.4), readings[2]);
  });
});

test("a neon piece's state is a pure function of film time for every design", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const items = [neonItem("glassTube"), neonItem("ledFlex", { name: "flex", text: "Bar" }), neonItem("bareTube", { name: "bare" }),
      arrowNeon("glassTube", { name: "g-arrow" }), arrowNeon("ledFlex", { name: "f-arrow", shape: "heart" }),
      arrowNeon("bareTube", { name: "b-star", shape: "star", chase: 2 })];
    const { e, gfx } = await buildNeons(items, t);
    const state = () => [snapshotOf(gfx), litState(gfx), e.pieceLights!.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()])];
    gfx.update(6);
    const fresh = state();
    gfx.update(9); gfx.update(2); gfx.update(6);
    assert.deepEqual(state(), fresh);
    gfx.update(1.3); // mid-stutter
    const early = state();
    gfx.update(6); gfx.update(1.3);
    assert.deepEqual(state(), early);
    gfx.update(0.5);
    assert.ok(gfx.objects.every(root => !root.visible));
  });
});

test("tubes strike on with a stutter from t0, then stay lit; arrows chase", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { gfx } = await buildNeons([neonItem("glassTube", { seed: 5 }), arrowNeon("glassTube", { seed: 5 })], t);
    const levels = (s: number) => { gfx.update(baseNeon.t0 + s); return litState(gfx).map(v => [Math.min(...v), Math.max(...v)]); };
    gfx.update(baseNeon.t0 - 0.01);
    assert.ok(gfx.objects.every(root => !root.visible), "hidden before t0");
    const seen = new Set<string>();
    for (let s = 0; s < NEON_STRIKE; s += 0.01) seen.add(String(levels(s)[0][1].toFixed(2)));
    assert.ok(seen.size >= 3, [...seen].join());
    assert.deepEqual(levels(NEON_STRIKE + 0.5)[0], [1, 1], "steady once struck");
    gfx.update(baseNeon.t0 + 0.3); // the stutter is the plan's, tube for tube
    const planned = neonLevels(baseNeon, 5, 0.3, Array(neonLayout(baseNeon).strokes.length).fill(true));
    assert.equal(Math.max(...litState(gfx)[0]), Math.fround(Math.max(...planned)));
    assert.equal(planned[0], neonStrike(5, 0.3));
    // the arrow's tubes are not all lit at once on the chase
    const arrow = levels(3)[3];
    assert.ok(arrow[0] < 0.2 && arrow[1] > 0.9, arrow.join());
  });
});

test("the front of every neon design stands 0.08 m off the wall on hardware that reaches it", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of neonDesigns) for (const item of [neonItem(design), arrowNeon(design), arrowNeon(design, { shape: "star", name: "star" })]) {
      const { gfx } = await buildNeons([item], t);
      gfx.update(item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      const { o, n } = neonFrame(item);
      const depth = (p: InstanceType<typeof THREE.Vector3>) => (p.x - o[0]) * n[0] + (p.z - o[2]) * n[2];
      // measure each mesh's box in the piece's frame: no hardware stands behind the wall plane, the front reaches 0.08 m
      let front = -Infinity, back = Infinity, hardware = 0;
      root.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return;
        const box = new THREE.Box3().setFromObject(obj);
        const near = [box.min.x, box.max.x].flatMap(px => [box.min.z, box.max.z].map(pz => depth(new THREE.Vector3(px, 0, pz))));
        back = Math.min(back, ...near);
        front = Math.max(front, ...near);
        if (obj.layers.isEnabled(GFX_SEE_THROUGH_LAYER)) return; // glow is not hardware
        if (Math.min(...near) < 0.02 && Math.max(...near) > 0.04) hardware = Math.max(hardware, Math.max(...near));
      });
      assert.ok(back > -0.005, `${design}: nothing behind the wall plane (${back})`);
      assert.ok(front >= 0.08, `${design}: front ${front}`);
      assert.ok(front >= neonFront(design).face - 0.003, `${design}: planned front ${neonFront(design).face}, built ${front}`);
      assert.ok(hardware >= 0.05, `${design}: hardware from the wall reaches ${hardware}`);
    }
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every neon design builds to ${language}`, { timeout: 120_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildNeons([...neonDesigns.map(design => neonItem(design, { name: design })),
        ...neonDesigns.map(design => arrowNeon(design, { name: `arrow-${design}`, shape: "heart" })),
        neonItem("glassTube", { name: "worn-tray", treat: ["grime", "rust"] })], t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), "fitted");
          const { fragmentShader, vertexShader } = buildShaders(language, o);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 20, `${seen.size} materials`);
    });
  });
}

test("an unknown design, a missing or doubled subject or a bad setting names the neon and fails", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ design: "gas" }, /graphic "open": no design "gas" for neon; try: glassTube, ledFlex, bareTube/],
      [{ text: undefined }, /graphic "open" \(neon\): needs text or a shape/],
      [{ text: undefined, shape: "triangle" }, /graphic "open" \(neon\): shape must be one of arrowLeft/],
      [{ shape: "heart" }, /graphic "open" \(neon\): give text or a shape, not both/],
      [{ text: "Café" }, /graphic "open" \(neon\): "é" is not in the font/],
      [{ cap: 3 }, /graphic "open" \(neon\): cap must be between 0\.12 and 2 m/],
      [{ chase: -1 }, /graphic "open" \(neon\): chase must be a positive number of seconds/],
      [{ color: "magenta" }, /graphic "open" \(neon\): color "magenta" is not #rrggbb/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseNeon, ...change } as NeonItem])), message);
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [1, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeNeon>[0];
    assert.throws(() => makeNeon(bare, neonItem("glassTube")), /graphic "open" \(neon\) requires scan fitting/);
    // on WebGL2 a neon piece is refused with plan 1's text
    const e = sceneEngine();
    Object.assign(e, { gpu: { backend: "webgl2" } });
    await assert.rejects(buildGfx(e, signCfg([baseNeon])), { message: 'graphic "open" (neon) needs WebGPU; this browser fell back to WebGL2' });
  });
});

test("a neon design with a new treatment changes its material or state, and an empty list changes nothing", { timeout: 240_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "neglected", "pristine"] as const;
  const signature = async (item: NeonItem, theme?: string) => {
    const { e, gfx } = await buildNeons([item], t, { theme });
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (!shaders.has(material)) shaders.set(material, buildShaders("WGSL", mesh).fragmentShader);
    }
    const lights = e.pieceLights!.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()]);
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify([snapshotOf(gfx), litState(gfx), lights])).digest("hex");
  };
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    for (const design of neonDesigns) {
      const none = await signature(neonItem(design, { treat: [], seed: 31 }));
      assert.equal(await signature(neonItem(design, { treat: [], seed: 31 })), none, `${design}: repeatable`);
      assert.notEqual(await signature(neonItem(design, { seed: 31 }), "horror"), none, `${design}: the theme does act`);
      assert.equal(await signature(neonItem(design, { treat: [], seed: 31 }), "horror"), none, `${design}: [] changes nothing`);
      for (const treatment of treatments) {
        assert.notEqual(await signature(neonItem(design, { treat: [treatment], seed: 31 })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("dead tubes go dark and dim the light, flicker moves it, festive warms and alternates the colors", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const measure = async (item: NeonItem, at: number) => {
      const { e, gfx } = await buildNeons([item], t);
      gfx.update(at);
      return { length: e.pieceLights!.slots[0].radiance.value.length(), rgb: e.pieceLights!.slots[0].radiance.value.toArray(), gfx };
    };
    const live = (await measure(neonItem("glassTube", { treat: [] }), 6)).length;
    assert.ok(live > 0);
    const dead = await measure(neonItem("glassTube", { treat: ["deadBulbs"] }), 6);
    assert.ok(dead.length < live * 0.97, `${dead.length} vs ${live}`);
    assert.ok(litState(dead.gfx)[0].includes(0), "a dead tube is dark");
    assert.ok(log.mock.calls.some(call => /neon "open" glassTube .*, \d+ tubes, [1-9]\d* dead$/.test(String(call.arguments[0]))));
    const lengths = [];
    for (const at of [6, 6.013, 6.041, 6.09]) lengths.push((await measure(neonItem("glassTube", { treat: ["flicker"] }), at)).length);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * live, lengths.join());
    assert.ok(lengths.every(v => v <= live * 1.001));
    const plain = await measure(neonItem("glassTube", { treat: [], color: "#ff4020" }), 6);
    const festive = await measure(neonItem("glassTube", { treat: ["festive"], color: "#ff4020" }), 6);
    assert.notDeepEqual(festive.rgb.map(v => +(v / festive.length).toFixed(3)), plain.rgb.map(v => +(v / plain.length).toFixed(3)));
    // the colors of the tubes alternate between two warm ones
    const colors = new Set<string>();
    const { gfx } = await buildNeons([neonItem("glassTube", { treat: ["festive"], color: "#2060ff" })], t);
    gfx.update(6);
    for (const mesh of meshesOf(gfx)) {
      const attr = mesh.geometry.getAttribute("neonColor");
      if (!attr || (attr.array as Float32Array).length < 30) continue;
      for (let k = 0; k < attr.count; k += 40) colors.add([0, 1, 2].map(c => attr.getX === undefined ? 0 : (attr.array as Float32Array)[3 * k + c].toFixed(2)).join());
    }
    assert.ok(colors.size >= 2, [...colors].join(" | "));
  });
});

test("neon plans its face and settles: sized by its tubes, finished once struck (or chasing)", { timeout: 10_000 }, () => {
  const face = faceOf(baseNeon);
  assert.equal(face.capM, 0.35);
  assert.equal(faceOf(arrowNeon("glassTube")).capM, 0);
  const { w, h } = neonLayout(baseNeon);
  const size = Math.hypot(face.corners[1][0] - face.corners[0][0], face.corners[1][2] - face.corners[0][2]);
  assert.ok(Math.abs(size - w) < 1e-9);
  assert.ok(Math.abs(face.corners[0][1] - face.corners[2][1] - h) < 1e-9);
  for (const design of neonDesigns) {
    assert.ok(Math.abs(faceOf(neonItem(design)).center[2] - (2 + neonFront(design).face)) < 1e-9, `${design}: its front-most tube, in front of the wall`);
  }
  assert.equal(settledOf(baseNeon), NEON_STRIKE);
  assert.equal(settledOf(arrowNeon("glassTube")), NEON_STRIKE + NEON_SETTLE);
  assert.equal(neonLevels(baseNeon, 1, 0.3, [true, true, true, true, true, true, true, true, true, true]).length, neonLayout(baseNeon).strokes.length);
});

test("PlayCanvas refuses every neon design before writing, Radix takes them", { timeout: 10_000 }, () => {
  for (const design of neonDesigns) {
    assert.match(engineRefusal("playcanvas", "neon", design, false)!, /PlayCanvas cannot draw neon \(.+\) with fitting\. Use Radix in Remotion or HyperFrames\./);
    assert.equal(engineRefusal("remotion", "neon", design, false), null);
    assert.equal(engineRefusal("hyperframes", "neon", design, false), null);
  }
  assert.match(engineRefusal("playcanvas", "neon", undefined, false)!, /PlayCanvas cannot draw neon/);
});

test("neon tubes are closed surfaces facing outward: every triangle's winding agrees with its normals", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of neonDesigns) for (const item of [neonItem(design, { text: "Bar&G5" }), arrowNeon(design, { shape: "heart" })]) {
      const { gfx } = await buildNeons([item], t);
      let triangles = 0, wrong = 0;
      for (const mesh of meshesOf(gfx)) {
        const g = mesh.geometry, position = g.getAttribute("position"), normal = g.getAttribute("normal"), index = g.getIndex();
        if (!g.getAttribute("neonLit") || !index || mesh.layers.isEnabled(GFX_SEE_THROUGH_LAYER)) continue;
        const p = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
        for (let k = 0; k < index.count; k += 3) {
          const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)];
          const face = p(b).sub(p(a)).cross(p(c).sub(p(a)));
          if (face.lengthSq() < 1e-14) continue; // a sliver where the tube's profile closes on itself
          const vertex = new THREE.Vector3().fromBufferAttribute(normal, a);
          triangles++;
          if (face.dot(vertex) < 0) wrong++;
        }
      }
      assert.ok(triangles > 200, `${design}: ${triangles} triangles`);
      // a tight bend folds the inside of its ring a little, hidden inside the tube; more than that is a wrong winding
      assert.ok(wrong <= triangles * 0.05, `${design}: ${wrong} of ${triangles} triangles face inward`);
    }
  });
});

// -------------------------------------------------------------------------------------------------- marquee designs
const { marqueeLightAt, marqueeFrame } = await import("../src/gfxPlan.ts");
const { MARQUEE_DESIGN_IDS, MARQUEE_EACH, MARQUEE_MAX_BULBS, bulbLevels, marqueeFront, marqueeLayout, marqueeLit } = await import("../src/kinds/marqueePlan.ts");
const { makeMarquee } = await import("../src/kinds/marquee.ts");
const { resolveGfx } = await import("../src/gfxResolve.ts");
const { deadMask } = await import("../src/gfxTreat.ts");
const marqueeDesigns = ["theater", "carnival", "cagedIndustrial"] as const;
const baseMarquee: MarqueeItem = { kind: "marquee", name: "show", t0: 1, at: { u: 1, v: 2, y: 2.2 }, normal: { u: 0, v: 1 }, text: "OPEN" };
const marqueeItem = (design: string, more: Partial<MarqueeItem> = {}): MarqueeItem => ({ ...baseMarquee, design, ...more });
const buildMarquees = async (items: MarqueeItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
/** The per-vertex lit levels of the theater's letter faces (the other designs have none that move). */
const marqueeLevels = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) =>
  ({ faces: meshesOf(gfx).filter(m => m.userData.marqueeFaces).map(m => Array.from(m.geometry.getAttribute("mqLit").array as Float32Array)) });
const instancedParts = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) =>
  meshesOf(gfx).filter((m): m is InstanceType<typeof THREE.InstancedMesh> => m instanceof THREE.InstancedMesh);
/** The lit level of each bulb, read from the one dynamic instance attribute the bulb parts share. */
const bulbLit = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  const parts = instancedParts(gfx);
  const lit = parts.map(m => m.userData.marqueeLit as Float32Array | undefined).find(Boolean);
  return Array.from(lit!);
};

test("every marquee design draws with the scan's light, and the first is the theater marquee", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("marquee").map(d => d.id), [...marqueeDesigns]);
  assert.deepEqual([...MARQUEE_DESIGN_IDS], [...marqueeDesigns]);
  assert.equal(designOf(baseMarquee).id, "theater");
  assert.equal(itemNeedsFit(cfg, baseMarquee), true);
  for (const design of marqueeDesigns) assert.equal(itemNeedsFit(cfg, marqueeItem(design)), true, design);
});

test("a marquee makes one warm piece light, planned where its builder puts it (within 1 mm)", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const item of [marqueeItem("theater"), marqueeItem("carnival", { at: { u: -2, v: 1.5, y: 2.4 }, normal: { u: 0.6, v: -0.8 } }),
      marqueeItem("cagedIndustrial", { at: { u: 3, v: -1, y: 1.8 }, normal: { u: -1, v: 0 } })]) {
      const { e, gfx } = await buildMarquees([item], t);
      assert.equal(e.pieceLights?.slots.length, 1, item.design);
      gfx.update(item.t0 + 3);
      const slot = e.pieceLights!.slots[0].sphere.value;
      const [spot] = lightSpots(item, item.design!);
      assert.equal(spot.name, item.name);
      assert.ok(Math.hypot(slot.x - spot.at[0], slot.y - spot.at[1], slot.z - spot.at[2]) < 0.001, `${slot.toArray()} vs ${spot.at}`);
      const { o, n } = marqueeFrame(item);
      assert.ok(Math.hypot(spot.at[0] - o[0] - 0.45 * n[0], spot.at[1] - o[1], spot.at[2] - o[2] - 0.45 * n[2]) < 1e-9);
      assert.deepEqual(marqueeLightAt(item), spot.at);
      const rgb = e.pieceLights!.slots[0].radiance.value.toArray();
      assert.ok(rgb[0] > 0 && rgb[0] >= rgb[2], `warm: ${rgb}`);
    }
  });
});

test("the marquee light's power follows the lit fraction: dark before t0, rising letter by letter, steady once all are on", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const item = marqueeItem("theater", { text: "OPEN", treat: [] });
    const { e, gfx } = await buildMarquees([item], t);
    const power = (at: number) => { gfx.update(at); return e.pieceLights!.slots[0].radiance.value.length(); };
    assert.equal(power(0), 0, "dark before t0");
    assert.equal(power(item.t0 - 0.001), 0);
    const first = power(item.t0 + 0.05), mid = power(item.t0 + 0.6), done = power(item.t0 + 4 * MARQUEE_EACH), later = power(item.t0 + 7);
    assert.ok(first > 0 && first < mid && mid < done, `${first} ${mid} ${done}`);
    assert.equal(done, later, "steady once the last letter is on");
    // the light's power is the lit fraction times a constant
    const ratio = (at: number) => power(item.t0 + at) / marqueeLit(item, at);
    assert.ok(Math.abs(ratio(0.3) - ratio(0.8)) < 1e-9 && Math.abs(ratio(0.3) - ratio(5)) < 1e-9);
    // the carnival's bulbs are many colors: its light is not the theater's
    const carnival = await buildMarquees([marqueeItem("carnival", { treat: [] })], t);
    carnival.gfx.update(item.t0 + 5);
    const theater = e.pieceLights!.slots[0].radiance.value.toArray(), many = carnival.e.pieceLights!.slots[0].radiance.value.toArray();
    const share = (c: number[]) => c.map(v => v / Math.max(...c));
    assert.notDeepEqual(share(theater).map(v => +v.toFixed(2)), share(many).map(v => +v.toFixed(2)));
  });
});

test("a marquee's state is a pure function of film time for every design", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const items = marqueeDesigns.map(design => marqueeItem(design, { name: design, text: "BAR 24" }));
    const { e, gfx } = await buildMarquees(items, t);
    const state = () => [snapshotOf(gfx), bulbLit(gfx), marqueeLevels(gfx).faces, e.pieceLights!.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()])];
    gfx.update(6);
    const fresh = state();
    gfx.update(9); gfx.update(2); gfx.update(6);
    assert.deepEqual(state(), fresh);
    gfx.update(1.3); // mid-letter
    const early = state();
    gfx.update(6); gfx.update(1.3);
    assert.deepEqual(state(), early);
    gfx.update(0.5);
    assert.ok(gfx.objects.every(root => !root.visible));
  });
});

test("letters come on one at a time, 0.25 s each, then the bulbs chase", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const item = marqueeItem("theater", { text: "OPEN", seed: 4, treat: [] });
    const { gfx } = await buildMarquees([item], t);
    const letters = marqueeLayout(item).nLetters;
    const levelsAt = (s: number) => { gfx.update(item.t0 + s); return bulbLit(gfx); };
    const bulbs = marqueeLayout(item).bulbs;
    // a bulb comes on with its letter: the ring's left end first
    const half = levelsAt(MARQUEE_EACH * 1.5);
    const first = bulbs.map((b, i) => [b, half[i]] as const).filter(([b]) => b.letter === 0).map(([, v]) => v);
    const last = bulbs.map((b, i) => [b, half[i]] as const).filter(([b]) => b.letter === letters - 1).map(([, v]) => v);
    assert.ok(first.every(v => v === 1) && last.every(v => v === 0), "the first letter's bulbs are on, the last's are not");
    // the letter faces follow
    gfx.update(item.t0 + MARQUEE_EACH * 1.5);
    const [lit] = marqueeLevels(gfx).faces;
    assert.ok(lit.includes(1) && lit.includes(0) && lit.some(v => v > 0 && v < 1), "letters in turn: one whole, one coming on, the rest dark");
    // all on: every bulb 1 (before the chase takes over), then the chase moves it
    const allOn = levelsAt(letters * MARQUEE_EACH);
    assert.ok(allOn.every(v => v === 1), "all lit once the last letter is whole");
    const chasing = levelsAt(letters * MARQUEE_EACH + 2);
    assert.ok(Math.min(...chasing) < 0.35 && Math.max(...chasing) > 0.99, `${Math.min(...chasing)}..${Math.max(...chasing)}`);
    const planned = bulbLevels(item, 2 + letters * MARQUEE_EACH, bulbs.map(() => true));
    assert.deepEqual(chasing, planned.map(v => Math.fround(v)));
    // and it moves: a sixth of a second later (6 bulbs a second) every bulb has the level its neighbor had
    const later = levelsAt(letters * MARQUEE_EACH + 2 + 1 / 6);
    const order = new Map(bulbs.map((b, i) => [b.order, i]));
    for (const [o, i] of order) { const j = order.get(o + 1); if (j !== undefined) assert.ok(Math.abs(later[j] - chasing[i]) < 1e-5, `bulb ${o}`); }
  });
});

test("bulbs are instanced: one InstancedMesh a part, all of them with one instance a bulb, and the glass and halo are see-through", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of marqueeDesigns) {
      const item = marqueeItem(design, { text: "NOW SHOWING" });
      const { gfx } = await buildMarquees([item], t);
      const n = marqueeLayout(item).bulbs.length;
      const parts = instancedParts(gfx);
      assert.equal(parts.length, design === "cagedIndustrial" ? 6 : 5, design);
      for (const part of parts) assert.equal(part.count, n, `${design}: an instance a bulb`);
      const seeThrough = parts.filter(p => p.layers.isEnabled(GFX_SEE_THROUGH_LAYER));
      assert.equal(seeThrough.length, 2, `${design}: the glass and the halo`);
      // every instance is placed on the piece's face, inside it
      const m = new THREE.Matrix4(), p = new THREE.Vector3();
      const { w, h } = marqueeLayout(item);
      for (let i = 0; i < n; i += 7) { parts[0].getMatrixAt(i, m); p.setFromMatrixPosition(m); assert.ok(Math.abs(p.x) <= w / 2 && Math.abs(p.y) <= h / 2 && p.z > 0.1, `${design} ${p.toArray()}`); }
    }
  });
});

test("a default piece of each design costs 10, 11 and 9 draw calls, and says so", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const cost: Record<string, number> = { theater: 10, carnival: 11, cagedIndustrial: 9 };
    for (const design of marqueeDesigns) {
      const { gfx } = await buildMarquees([marqueeItem(design, { name: design, text: "OPEN" })], t);
      const draws = meshesOf(gfx).filter(m => !(m instanceof THREE.InstancedMesh) || m.count > 0).length;
      assert.equal(draws, cost[design], design);
      assert.ok(log.mock.calls.some(call => new RegExp(`^gfx-metrics marquee "${design}" ${design} .*, ${cost[design]} draw calls$`).test(String(call.arguments[0]))), design);
    }
  });
});

test("the front of every marquee design stands at least 0.08 m off the wall on hardware that reaches it", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of marqueeDesigns) for (const item of [marqueeItem(design), marqueeItem(design, { text: "A.", cap: 0.3, name: "small" })]) {
      const { gfx } = await buildMarquees([item], t);
      gfx.update(item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      const { o, n } = marqueeFrame(item);
      const depth = (p: InstanceType<typeof THREE.Vector3>) => (p.x - o[0]) * n[0] + (p.z - o[2]) * n[2];
      let front = -Infinity, back = Infinity, hardware = 0;
      root.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return;
        const box = new THREE.Box3().setFromObject(obj);
        const near = [box.min.x, box.max.x].flatMap(px => [box.min.z, box.max.z].map(pz => depth(new THREE.Vector3(px, 0, pz))));
        back = Math.min(back, ...near);
        front = Math.max(front, ...near);
        if (obj.layers.isEnabled(GFX_SEE_THROUGH_LAYER)) return; // glass and glow are not hardware
        if (obj instanceof THREE.InstancedMesh) return;
        if (Math.min(...near) < 0.02 && Math.max(...near) > 0.04) hardware = Math.max(hardware, Math.max(...near));
      });
      assert.ok(back > -0.005, `${design}: nothing behind the wall plane (${back})`);
      assert.ok(front >= 0.08, `${design}: front ${front}`);
      assert.ok(front >= marqueeFront(design as typeof marqueeDesigns[number]).face - 0.003, `${design}: planned face ${marqueeFront(design as typeof marqueeDesigns[number]).face}, built ${front}`);
      assert.ok(hardware >= 0.08, `${design}: hardware from the wall reaches ${hardware}`);
    }
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every marquee design builds to ${language}`, { timeout: 180_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildMarquees(marqueeDesigns.map(design => marqueeItem(design, { name: design })), t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), "fitted");
          const { fragmentShader, vertexShader } = buildShaders(language, o);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 24, `${seen.size} materials`);
    });
  });
}

test("an unknown design, a bad setting or too many bulbs names the marquee and fails", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ design: "gas" }, /graphic "show": no design "gas" for marquee; try: theater, carnival, cagedIndustrial/],
      [{ text: "" }, /graphic "show" \(marquee\): needs text/],
      [{ text: "Café" }, /graphic "show" \(marquee\): "é" is not in the font/],
      [{ cap: 3 }, /graphic "show" \(marquee\): cap must be between 0\.15 and 2 m/],
      [{ chase: -1 }, /graphic "show" \(marquee\): chase must be a positive number of bulbs a second/],
      [{ bulbColor: "amber" }, /graphic "show" \(marquee\): bulbColor "amber" is not #rrggbb/],
      [{ design: "carnival", text: "W".repeat(140) }, /^Error: marquee "show": \d{4,} bulbs, the limit is 2000$/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseMarquee, name: "show", ...change } as MarqueeItem])), message);
      if ("text" in change && change.design === "carnival") assert.throws(() => resolveGfx(signCfg([{ ...baseMarquee, ...change } as MarqueeItem]) as unknown as GfxConfig,
        { fps: 30, frames: 1, frameSize: [1920, 1080], hFov: 70, pose: () => ({ pos: [0, 0, 0], quat: [0, 0, 0, 1] }) }), message, "also when the film is resolved");
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [1, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeMarquee>[0];
    assert.throws(() => makeMarquee(bare, marqueeItem("theater")), /graphic "show" \(marquee\) requires scan fitting/);
    const e = sceneEngine();
    Object.assign(e, { gpu: { backend: "webgl2" } });
    await assert.rejects(buildGfx(e, signCfg([baseMarquee])), { message: 'graphic "show" (marquee) needs WebGPU; this browser fell back to WebGL2' });
    assert.equal(MARQUEE_MAX_BULBS, 2000);
  });
});

test("deadBulbs turns off 12 % of the bulbs, seeded; the light dims, and the count is in the metrics", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    for (const design of marqueeDesigns) {
      const text = "NOW SHOWING";
      const n = marqueeLayout(marqueeItem(design, { text })).bulbs.length;
      const build = async (seed: number, treat: string[]) => {
        const item = marqueeItem(design, { text, seed, treat: treat as never });
        const { e, gfx } = await buildMarquees([item], t);
        gfx.update(item.t0 + 5);
        return { lit: bulbLit(gfx), power: e.pieceLights!.slots[0].radiance.value.length(), item };
      };
      const none = await build(11, []);
      const dead = await build(11, ["deadBulbs"]);
      const offCount = (v: number[]) => v.filter(x => x === 0).length;
      assert.equal(offCount(none.lit), 0, design);
      assert.equal(offCount(dead.lit), Math.round(n * 0.12), `${design}: 12 % of ${n}`);
      assert.deepEqual(dead.lit.map(v => v === 0), deadMask(11, n), "the plan's seeded mask");
      assert.deepEqual((await build(11, ["deadBulbs"])).lit, dead.lit, "repeatable");
      assert.notDeepEqual((await build(12, ["deadBulbs"])).lit.map(v => v === 0), dead.lit.map(v => v === 0), "another seed, another set");
      assert.ok(dead.power < none.power * 0.95 && dead.power > none.power * 0.8, `${design}: ${dead.power} vs ${none.power}`);
      assert.ok(log.mock.calls.some(call => new RegExp(`marquee "show" ${design} .*, ${n} bulbs, ${Math.round(n * 0.12)} dead, \\d+ draw calls$`).test(String(call.arguments[0]))), design);
    }
  });
});

test("flicker moves the marquee's light, festive alternates two warm colors on the bulbs", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    const light = async (item: MarqueeItem, at: number) => {
      const { e, gfx } = await buildMarquees([item], t);
      gfx.update(at);
      return { length: e.pieceLights!.slots[0].radiance.value.length(), rgb: e.pieceLights!.slots[0].radiance.value.toArray(), gfx };
    };
    const live = (await light(marqueeItem("theater", { treat: [] }), 6)).length;
    const lengths = [];
    for (const at of [6, 6.013, 6.041, 6.09]) lengths.push((await light(marqueeItem("theater", { treat: ["flicker"] }), at)).length);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * live, lengths.join());
    assert.ok(lengths.every(v => v <= live * 1.001));
    // the bulbs' tints, read from the instance attribute that colors the glass
    const tints = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
      const colors = new Set<string>();
      const array = instancedParts(gfx)[0].userData.marqueeTint as Float32Array;
      for (let k = 0; k < array.length; k += 3) colors.add([0, 1, 2].map(c => array[k + c].toFixed(2)).join());
      return colors;
    };
    const plain = await light(marqueeItem("theater", { treat: [], bulbColor: "#2060ff" }), 6);
    const festive = await light(marqueeItem("theater", { treat: ["festive"], bulbColor: "#2060ff" }), 6);
    assert.equal(tints(plain.gfx).size, 1);
    assert.ok(tints(festive.gfx).size === 2, [...tints(festive.gfx)].join(" | "));
    assert.notDeepEqual(festive.rgb.map(v => +(v / festive.length).toFixed(3)), plain.rgb.map(v => +(v / plain.length).toFixed(3)));
    // a carnival's bulbs are a palette of four, richer when festive
    assert.equal(tints((await light(marqueeItem("carnival", { treat: [] }), 6)).gfx).size, 4);
    const rich = tints((await light(marqueeItem("carnival", { treat: ["festive"] }), 6)).gfx);
    assert.equal(rich.size, 4);
    assert.notDeepEqual([...rich], [...tints((await light(marqueeItem("carnival", { treat: [] }), 6)).gfx)]);
  });
});

test("a marquee design with a new treatment changes its material or state, and an empty list changes nothing", { timeout: 480_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "neglected", "pristine"] as const;
  const signature = async (item: MarqueeItem, theme?: string) => {
    const { e, gfx } = await buildMarquees([item], t, { theme });
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (!shaders.has(material)) shaders.set(material, buildShaders("WGSL", mesh).fragmentShader);
    }
    const lights = e.pieceLights!.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()]);
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify([snapshotOf(gfx), bulbLit(gfx), marqueeLevels(gfx).faces, lights])).digest("hex");
  };
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    for (const design of marqueeDesigns) {
      const none = await signature(marqueeItem(design, { treat: [], seed: 31 }));
      assert.equal(await signature(marqueeItem(design, { treat: [], seed: 31 })), none, `${design}: repeatable`);
      assert.notEqual(await signature(marqueeItem(design, { seed: 31 }), "horror"), none, `${design}: the theme does act`);
      assert.equal(await signature(marqueeItem(design, { treat: [], seed: 31 }), "horror"), none, `${design}: [] changes nothing`);
      for (const treatment of treatments) {
        assert.notEqual(await signature(marqueeItem(design, { treat: [treatment], seed: 31 })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("marquee plans its face and settles: sized by its box or board, finished once the last letter is on and the chase takes over", { timeout: 10_000 }, () => {
  const face = faceOf(baseMarquee);
  assert.equal(face.capM, 0.6);
  assert.equal(faceOf(marqueeItem("theater", { cap: 0.9 })).capM, 0.9);
  for (const design of marqueeDesigns) {
    const item = marqueeItem(design);
    const { w, h } = marqueeLayout(item);
    const f = faceOf(item);
    const size = Math.hypot(f.corners[1][0] - f.corners[0][0], f.corners[1][2] - f.corners[0][2]);
    assert.ok(Math.abs(size - w) < 1e-9, design);
    assert.ok(Math.abs(f.corners[0][1] - f.corners[2][1] - h) < 1e-9);
    assert.ok(Math.abs(f.center[2] - (2 + marqueeFront(design).face)) < 1e-9, `${design}: its front, in front of the wall`);
    assert.equal(settledOf(item), marqueeLayout(item).nLetters * 0.25 + 0.3);
  }
});

test("PlayCanvas refuses every marquee design before writing, Radix takes them", { timeout: 10_000 }, () => {
  for (const design of marqueeDesigns) {
    assert.match(engineRefusal("playcanvas", "marquee", design, false)!, /PlayCanvas cannot draw marquee \(.+\) with fitting\. Use Radix in Remotion or HyperFrames\./);
    assert.equal(engineRefusal("remotion", "marquee", design, false), null);
    assert.equal(engineRefusal("hyperframes", "marquee", design, false), null);
  }
  assert.match(engineRefusal("playcanvas", "marquee", undefined, false)!, /PlayCanvas cannot draw marquee/);
});

test("marquee letters, boxes and standoffs are closed surfaces facing outward: every triangle's winding agrees with its normals", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of marqueeDesigns) {
      const { gfx } = await buildMarquees([marqueeItem(design, { text: "B&G5" })], t);
      let triangles = 0, wrong = 0;
      for (const mesh of meshesOf(gfx)) {
        const g = mesh.geometry, position = g.getAttribute("position"), normal = g.getAttribute("normal"), index = g.getIndex();
        if (!index) continue;
        const p = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
        for (let k = 0; k < index.count; k += 3) {
          const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)];
          const face = p(b).sub(p(a)).cross(p(c).sub(p(a)));
          if (face.lengthSq() < 1e-14) continue;
          const vertex = new THREE.Vector3().fromBufferAttribute(normal, a);
          triangles++;
          if (face.dot(vertex) < 0) wrong++;
        }
      }
      assert.ok(triangles > 2000, `${design}: ${triangles} triangles`);
      assert.ok(wrong <= triangles * 0.02, `${design}: ${wrong} of ${triangles} triangles face inward`);
    }
  });
});

// ---------------------------------------------------------------------------------------------------- blade designs
const { bladeCenter, bladeLightAt } = await import("../src/gfxPlan.ts");
const { signCapHeight } = await import("../src/kinds/signSize.ts");
const { bladeAngle, bladeDefaults, bladeLettering, bladeLit, bladePanel, bladeSize, bladeSway, BLADE_SETTLE } = await import("../src/kinds/bladePlan.ts");
const { bladeLight, makeBlade } = await import("../src/kinds/blade.ts");
const bladeDesigns = ["enamelShop", "lightbox", "wroughtIron", "edgeLit"] as const;
const baseBlade: BladeItem = { kind: "blade", name: "shop", t0: 1, seed: 5, at: { u: 1, v: 2, y: 2.4 }, normal: { u: 0, v: 1 },
  text: "Chemist", sub: "Since 1904" };
const bladeItem = (design: string, more: Partial<BladeItem> = {}): BladeItem => ({ ...baseBlade, design, ...more });
const buildBlades = async (items: BladeItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
const bladeState = (e: Engine, gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) =>
  [snapshotOf(gfx), gfx.objects.map(root => root.userData.lit?.value ?? null),
    e.pieceLights?.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()]) ?? []];
const part = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }, name: string) => gfx.objects[0].getObjectByName(name)!;
/** A canvas whose text measures in proportion to its font size, so the lettering fits as it would in a browser. */
const scaledDoc = () => {
  const doc = signCanvasDoc(), make = doc.createElement;
  doc.createElement = () => {
    const c = make(), real = c.getContext;
    c.getContext = () => {
      const g = real() as unknown as Record<string, unknown> & { font: string };
      g.measureText = (text: string) => {
        const px = Number(/(\d+)px/.exec(g.font)?.[1] ?? 10);
        return { width: text.length * 0.62 * px, actualBoundingBoxAscent: 0.72 * px };
      };
      return g as unknown as ReturnType<typeof real>;
    };
    return c;
  };
  return doc;
};

test("every blade design draws with the scan's light, the first is the enamel shop sign, and lit ones are named", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("blade").map(d => d.id), [...bladeDesigns]);
  assert.equal(designOf(baseBlade).id, "enamelShop");
  assert.equal(itemNeedsFit(cfg, baseBlade), true);
  for (const design of bladeDesigns) assert.equal(itemNeedsFit(cfg, bladeItem(design)), true, design);
  for (const d of designsOf("blade")) assert.ok(d.tags.themes?.length && d.tags.setting?.length && d.tags.era?.length, d.id);
});

test("the lightbox and the edge-lit panel make one piece light each, planned where the builder puts it (within 1 mm)", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const [design, lights] of [["enamelShop", 0], ["lightbox", 1], ["wroughtIron", 0], ["edgeLit", 1]] as const) {
      for (const item of [bladeItem(design), bladeItem(design, { at: { u: -2, v: 1.5, y: 3.1 }, normal: { u: 0.6, v: -0.8 }, out: 1.3, w: 1 })]) {
        const { e, gfx } = await buildBlades([item], t);
        assert.equal(e.pieceLights?.slots.length ?? 0, lights, design);
        const spots = lightSpots(item, design);
        assert.equal(spots.length, lights, design);
        if (!lights) continue;
        gfx.update(item.t0 + 3);
        const slot = e.pieceLights!.slots[0].sphere.value;
        assert.equal(spots[0].name, item.name);
        assert.ok(Math.hypot(slot.x - spots[0].at[0], slot.y - spots[0].at[1], slot.z - spots[0].at[2]) < 0.001, `${slot.toArray()} vs ${spots[0].at}`);
        assert.deepEqual(bladeLightAt(item), spots[0].at);
        // the middle of the sign: out - w / 2 from the wall along its normal, at the pinned height
        const { o, n } = bladeFrame(item), { out, w } = bladeDefaults(item);
        assert.ok(Math.hypot(spots[0].at[0] - o[0] - (out - w / 2) * n[0], spots[0].at[1] - o[1], spots[0].at[2] - o[2] - (out - w / 2) * n[2]) < 1e-9);
        assert.deepEqual(bladeCenter(item), spots[0].at);
      }
    }
  });
});

test("the bracket swings out from flat against the wall: 0 degrees at t0, 90 +- 0.5 after t0 + 1.5, never above 100", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of bladeDesigns) {
      const { gfx } = await buildBlades([bladeItem(design)], t);
      const swing = part(gfx, "blade-swing");
      const angle = () => 90 - swing.rotation.y * 180 / Math.PI; // out from the wall, in degrees
      gfx.update(baseBlade.t0);
      assert.ok(Math.abs(angle()) < 1e-9, `${design}: ${angle()} at t0`);
      let peak = 0;
      for (let s = 0; s <= 6; s += 0.01) {
        gfx.update(baseBlade.t0 + s);
        peak = Math.max(peak, angle());
        assert.ok(Math.abs(angle() - bladeAngle(s)) < 1e-9, `${design} at ${s}`);
        assert.ok(angle() <= 100 && angle() >= 0, `${design} at ${s}: ${angle()}`);
        if (s >= BLADE_SETTLE) assert.ok(Math.abs(angle() - 90) <= 0.5, `${design} at ${s}: ${angle()}`);
      }
      assert.ok(peak > 90.5, `${design} swings a little past`);
    }
  });
});

test("the face stands square to the wall: its normal is perpendicular to the wall's, and it reads from both sides", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const normal of [{ u: 0, v: 1 }, { u: 0.6, v: -0.8 }, { u: -1, v: 0 }]) for (const design of bladeDesigns) {
      const item = bladeItem(design, { normal });
      const { gfx } = await buildBlades([item], t);
      gfx.update(item.t0 + 3);
      gfx.objects[0].updateMatrixWorld(true);
      const { n, right } = bladeFrame(item);
      const faces: number[] = []; // each face plane's normal along the wall
      for (const mesh of meshesOf(gfx)) {
        if (!(mesh.geometry instanceof THREE.PlaneGeometry) || mesh.userData.haze) continue;
        const toward = new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld);
        assert.ok(Math.abs(toward.x * n[0] + toward.z * n[2]) < 1e-3, `${design}: a face is not square to the wall`); // the swing has settled to within 0.001 degrees
        assert.ok(Math.abs(toward.y) < 0.06, "upright, but for a frame swaying about its bar (3 degrees)");
        faces.push(Math.sign(Math.round((toward.x * right[0] + toward.z * right[2]) * 1e3) / 1e3));
      }
      assert.ok(faces.includes(1) && faces.includes(-1) && faces.every(f => f !== 0), `${design}: ${faces}`);
      // the plan's face agrees: it runs along the wall's normal, its normal along the wall
      const face = faceOf(item), run = [face.corners[1][0] - face.corners[0][0], face.corners[1][2] - face.corners[0][2]];
      assert.ok(Math.abs(run[0] * right[0] + run[1] * right[2]) < 1e-9, "the face's width runs out from the wall");
      assert.ok(Math.abs(Math.hypot(...run) - bladeDefaults(item).w) < 1e-9);
      assert.ok(Math.abs(face.corners[0][1] - face.corners[2][1] - bladeDefaults(item).h) < 1e-9);
    }
  });
});

test("a blade's state is a pure function of film time for every design, wrought-iron sway included", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const items = [bladeItem("enamelShop"), bladeItem("lightbox", { name: "box" }), bladeItem("wroughtIron", { name: "iron", swing: 7 }),
      bladeItem("edgeLit", { name: "edge" }), bladeItem("wroughtIron", { name: "old", treat: ["neglected"], seed: 9 })];
    const { e, gfx } = await buildBlades(items, t);
    for (const at of [6, 1.2, 2.8]) {
      gfx.update(at);
      const fresh = bladeState(e, gfx);
      gfx.update(9); gfx.update(2); gfx.update(0.2); gfx.update(at);
      assert.deepEqual(bladeState(e, gfx), fresh, `t = ${at}`);
    }
    gfx.update(6);
    const iron = gfx.objects[2].getObjectByName("blade-sway")!.rotation.z;
    assert.ok(Math.abs(iron) > 0, "the frame swings");
    assert.ok(Math.abs(iron * 180 / Math.PI - bladeSway(7, 5, 5, false)) < 1e-9, "closed form in film time");
    gfx.update(0.5);
    assert.ok(gfx.objects.every(root => !root.visible));
  });
});

test("the wrought-iron frame sways about its bar by `swing` degrees at most, 3 by default; a neglected one sways more", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const peak = async (item: BladeItem) => {
      const { gfx } = await buildBlades([item], t);
      const sway = gfx.objects[0].getObjectByName("blade-sway")!;
      let top = 0;
      for (let s = 0; s < 40; s += 0.05) { gfx.update(item.t0 + s); top = Math.max(top, Math.abs(sway.rotation.z) * 180 / Math.PI); }
      return top;
    };
    const calm = await peak(bladeItem("wroughtIron", { treat: [] }));
    assert.ok(calm <= 3 + 1e-6 && calm > 1.2, `${calm}`);
    assert.ok(await peak(bladeItem("wroughtIron", { treat: [], swing: 6 })) > 1.9 * calm * 0.9);
    const wild = await peak(bladeItem("wroughtIron", { treat: ["neglected"] }));
    assert.ok(wild > calm * 1.4 && wild <= 6 + 1e-6, `${wild} vs ${calm}`);
    for (const design of ["enamelShop", "lightbox", "edgeLit"] as const) {
      const { gfx } = await buildBlades([bladeItem(design)], t);
      assert.equal(gfx.objects[0].getObjectByName("blade-sway"), undefined, `${design} is rigid`);
    }
  });
});

test("a lit blade is dark through the swing, strikes on after 0.9 s and is steady from 1.5 s, following the tint", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const warmth: Record<string, number> = {};
    for (const design of ["lightbox", "edgeLit"] as const) {
      const { e, gfx } = await buildBlades([bladeItem(design)], t);
      const light = () => e.pieceLights!.slots[0].radiance.value.length();
      gfx.update(0.2);
      assert.equal(light(), 0, `${design}: dark before t0`);
      for (const s of [0, 0.5, 0.89]) { gfx.update(baseBlade.t0 + s); assert.equal(light(), 0, `${design}: dark at ${s}`); }
      const readings = [];
      for (let s = 0.9; s < 1.5; s += 0.01) { gfx.update(baseBlade.t0 + s); readings.push(light()); }
      assert.ok(new Set(readings.map(v => v.toFixed(3))).size >= 3, `${design}: stutters`);
      gfx.update(baseBlade.t0 + 1.5);
      const steady = light();
      // its face (or etched glass) as a light ([spill]); a tint of luminance 1 is at least 1 long
      const full = bladeLight(bladeDefaults(baseBlade), design, 1).power;
      assert.ok(steady > 0.8 * full && steady < 4 * full, `${design}: ${steady} vs ${full}`);
      gfx.update(baseBlade.t0 + 4);
      assert.equal(light(), steady);
      assert.equal(gfx.objects[0].userData.lit.value, bladeLit(5, 3));
      const rgb = e.pieceLights!.slots[0].radiance.value.toArray();
      warmth[design] = rgb[0] / rgb[2];
    }
    assert.ok(warmth.lightbox > warmth.edgeLit * 1.1, `the box is a warm white, the edge LEDs a cooler one: ${JSON.stringify(warmth)}`);
    const unlit = await buildBlades([bladeItem("enamelShop")], t);
    unlit.gfx.update(5);
    assert.equal(unlit.gfx.objects[0].userData.lit, undefined);
  });
});

test("the lit designs put a soft glow on the see-through layer; the others none", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of bladeDesigns) {
      const { gfx } = await buildBlades([bladeItem(design)], t);
      let hazy = 0;
      gfx.objects[0].traverse(o => {
        if (!(o instanceof THREE.Mesh && o.userData.haze)) return;
        hazy++;
        assert.ok(o.layers.isEnabled(GFX_SEE_THROUGH_LAYER) && o.material instanceof THREE.Material && o.material.transparent, "the glow is see-through");
      });
      assert.equal(hazy, design === "lightbox" || design === "edgeLit" ? 1 : 0, design);
    }
  });
});

test("the sign stands 0.08 m off the wall on hardware that reaches it: only the plate, its lugs and the arms are near", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const normal of [{ u: 0, v: 1 }, { u: 1, v: 0 }]) for (const design of bladeDesigns) for (const more of [{}, { w: 1.1, out: 1.4, h: 0.7 }]) {
      const item = bladeItem(design, { ...more, normal });
      const { gfx } = await buildBlades([item], t);
      gfx.update(item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      const { o, n } = bladeFrame(item);
      const depth = (p: InstanceType<typeof THREE.Vector3>) => (p.x - o[0]) * n[0] + (p.z - o[2]) * n[2];
      const near = (obj: InstanceType<typeof THREE.Mesh>) => {
        const box = new THREE.Box3().setFromObject(obj);
        return [box.min.x, box.max.x].flatMap(px => [box.min.z, box.max.z].map(pz => depth(new THREE.Vector3(px, 0, pz))));
      };
      const panel = bladePanel(item, design);
      let back = Infinity, bridge = 0, wallPart = false, signs = 0;
      root.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return;
        const depths = near(obj);
        if (obj.userData.haze) { // the glow plane is no part, but it keeps off the wall too
          assert.ok(Math.min(...depths) >= 0.08 - 0.003, `${design}: glow at ${Math.min(...depths)}`);
          return;
        }
        back = Math.min(back, ...depths);
        if (obj.userData.hardware) {
          if (Math.min(...depths) < 0.02) wallPart = true;
          bridge = Math.max(bridge, Math.max(...depths));
        } else {
          signs++;
          assert.ok(Math.min(...depths) >= 0.08 - 0.003, `${design}: a part of the sign is ${Math.min(...depths)} m off the wall`);
          assert.ok(Math.min(...depths) >= panel.zNear - 0.01, `${design}: the sign's near edge`);
        }
      });
      assert.ok(back > -0.005, `${design}: nothing behind the wall plane (${back})`);
      assert.ok(wallPart, `${design}: a plate on the wall`);
      assert.ok(bridge >= panel.zNear - 0.003, `${design}: the arms reach the sign (${bridge} vs ${panel.zNear})`);
      assert.ok(signs >= 3, `${design}: ${signs} sign parts`);
    }
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every blade design builds to ${language}`, { timeout: 120_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildBlades([...bladeDesigns.map(design => bladeItem(design, { name: design })),
        ...bladeDesigns.map(design => bladeItem(design, { name: `one-${design}`, sub: undefined, text: "Bar" }))], t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), "fitted");
          const { fragmentShader, vertexShader } = buildShaders(language, o);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 20, `${seen.size} materials`);
    });
  });
}

test("an unknown design, a missing text or an impossible size names the blade and fails", { timeout: 30_000 }, async () => {
  await withSignDoc(async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ design: "gas" }, /graphic "shop": no design "gas" for blade; try: enamelShop, lightbox, wroughtIron, edgeLit/],
      [{ text: "" }, /graphic "shop" \(blade\): needs text/],
      [{ w: 0.1 }, /graphic "shop" \(blade\): w must be between 0\.3 and 2\.4/],
      [{ h: 9 }, /graphic "shop" \(blade\): h must be between 0\.2 and 1\.6/],
      [{ swing: 20 }, /graphic "shop" \(blade\): swing must be between 0 and 15/],
      [{ out: 0.5 }, /graphic "shop" \(blade\): out 0\.5 must be at least w \+ 0\.12/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseBlade, ...change } as BladeItem])), message);
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [1, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeBlade>[0];
    assert.throws(() => makeBlade(bare, bladeItem("lightbox")), /graphic "shop" \(blade\) requires scan fitting/);
    const e = sceneEngine();
    Object.assign(e, { gpu: { backend: "webgl2" } });
    await assert.rejects(buildGfx(e, signCfg([baseBlade])), { message: 'graphic "shop" (blade) needs WebGPU; this browser fell back to WebGL2' });
  });
});

test("both edgeLit etching faces retain the dead band's scattered light", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const hasDeadBand of [false, true]) {
      const { gfx } = await buildBlades([bladeItem("edgeLit", { treat: hasDeadBand ? ["deadBulbs"] : [] })], t);
      const faces = meshesOf(gfx).filter(mesh => mesh.geometry instanceof THREE.PlaneGeometry && !mesh.userData.haze);
      assert.equal(faces.length, 2);
      for (const face of faces) {
        const shader = buildShaders("WGSL", face).fragmentShader;
        assert.equal(/exp\([^;\n]+?\) \* 0\.4\b/.test(shader), hasDeadBand);
      }
    }
  });
});

test("a blade design with a new treatment changes its material or state, and an empty list changes nothing", { timeout: 300_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "neglected", "pristine"] as const;
  const signature = async (item: BladeItem, theme?: string) => {
    const { e, gfx } = await buildBlades([item], t, { theme });
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (!shaders.has(material)) shaders.set(material, buildShaders("WGSL", new THREE.Mesh(mesh.geometry, material)).fragmentShader);
    }
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify(bladeState(e, gfx))).digest("hex");
  };
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    for (const design of bladeDesigns) {
      const lit = design === "lightbox" || design === "edgeLit";
      const none = await signature(bladeItem(design, { treat: [] }));
      assert.equal(await signature(bladeItem(design, { treat: [] })), none, `${design}: repeatable`);
      assert.notEqual(await signature(bladeItem(design), "horror"), none, `${design}: the theme does act`);
      assert.equal(await signature(bladeItem(design, { treat: [] }), "horror"), none, `${design}: [] changes nothing`);
      for (const treatment of treatments) {
        if (!lit && (treatment === "flicker" || treatment === "deadBulbs")) continue; // nothing on it is lit
        assert.notEqual(await signature(bladeItem(design, { treat: [treatment] })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("dead tubes darken the lit faces and their light, flicker moves it, neglected hangs every design off true by 1 to 2 degrees", { timeout: 120_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    for (const design of ["lightbox", "edgeLit"] as const) {
      const measure = async (treat: BladeItem["treat"], at: number) => {
        const { e, gfx } = await buildBlades([bladeItem(design, { treat })], t);
        gfx.update(at);
        return e.pieceLights!.slots[0].radiance.value.length();
      };
      const live = await measure([], 6);
      assert.ok(live > 0);
      assert.ok(await measure(["deadBulbs"], 6) < live * 0.97, `${design}: dead`);
      const lengths = [];
      for (const at of [6, 6.013, 6.041, 6.09]) lengths.push(await measure(["flicker"], at));
      assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * live, `${design}: ${lengths}`);
      assert.ok(lengths.every(v => v <= live * 1.001));
    }
    assert.ok(log.mock.calls.some(call => /blade "shop" lightbox .*, \d+ tubes, [1-9]\d* dead$/.test(String(call.arguments[0]))));
    assert.ok(log.mock.calls.some(call => /blade "shop" edgeLit .*, \d+ LEDs, [1-9]\d* dead$/.test(String(call.arguments[0]))));
    const seen = new Set<number>();
    for (const seed of [11, 40021, 913345, 2845611, 71231111, 305419896]) for (const design of bladeDesigns) {
      const hung = async (treat: BladeItem["treat"]) => {
        const { gfx } = await buildBlades([bladeItem(design, { treat, seed })], t);
        return part(gfx, "blade-lean").rotation.z * 180 / Math.PI;
      };
      assert.equal(await hung([]), 0, `${design}: hangs true`);
      const angle = Math.abs(await hung(["neglected"]));
      assert.ok(angle >= 0.99 && angle <= 2.0001, `${design} ${seed}: ${angle}`);
      seen.add(+angle.toFixed(4));
    }
    assert.ok(seen.size >= 5, "seeded, so each sign leans its own way");
  });
});

test("the lettering reads: capitals as tall as the recipe sized the blade for, on both faces", { timeout: 60_000 }, async t => {
  const doc = scaledDoc();
  const previous = globalThis.document;
  Object.assign(globalThis, { document: doc });
  try {
    const log = t.mock.method(console, "log", () => {});
    for (const [text, sub, distance] of [["Bar", undefined, 25], ["Chemist", "Since 1904", 8], ["Baker", undefined, 4]] as const) for (const design of bladeDesigns) {
      const cap = signCapHeight(distance, 70), size = bladeSize(text, sub, cap, design);
      const item = bladeItem(design, { text, sub, name: `${text}-${design}`, ...(size.w > 0.7 && { w: size.w }), ...(size.h > 0.5 && { h: size.h }), out: size.out });
      await buildBlades([item], t);
      const line = String(log.mock.calls.map(call => String(call.arguments[0])).findLast(l => l.includes(`blade "${item.name}"`)));
      const built = Number(/capitals ([\d.]+) m/.exec(line)![1]);
      assert.ok(size.fits && built >= cap - 0.004, `${design} ${text} at ${distance} m: capitals ${built} m for ${cap}; ${line}`);
      assert.ok(Math.abs(built - bladeLettering(item, design).cap) < 0.004, `${line} vs ${bladeLettering(item, design).cap}`);
    }
  } finally { Object.assign(globalThis, { document: previous }); }
});

test("blade plans its face and settles: the face is the sign's, finished when swung out and struck", { timeout: 10_000 }, () => {
  assert.equal(settledOf(baseBlade), BLADE_SETTLE);
  for (const design of bladeDesigns) {
    const item = bladeItem(design, { w: 1, out: 1.3, h: 0.6 });
    const face = faceOf(item);
    assert.deepEqual(face.center, bladeCenter(item));
    assert.ok(Math.abs(face.capM - bladeLettering(item, design).cap) < 1e-12);
    assert.ok(face.capM > 0.1, `${face.capM}`);
  }
  assert.ok(faceOf(bladeItem("wroughtIron", { text: "Bar", sub: undefined })).capM < faceOf(bladeItem("lightbox", { text: "Bar", sub: undefined })).capM, "a hung frame's panel is shorter than a box's");
});

test("a blade takes the white that faces along the wall, the way its face looks, not the one that faces out of the wall", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const white = { level: 0.8, at: [0, 0, 0], normal: [0, 1, 0] };
    const patch = (at: number[], normal: number[]) => ({ level: 0.6, rgb: [0.6, 0.6, 0.6], at, normal, area: 1, clipped: false });
    // the blade's face looks along x (the wall faces +z): the nearer white faces out of the wall, the farther one along x
    const whites = [patch([0.3, 1.4, 0.5], [0, 0, 1]), patch([4, 1.4, 0.5], [1, 0, 0]), patch([-4, 1.4, 0.5], [-1, 0, 0])];
    const { e } = litEngine();
    Object.assign(e.renderer, { getMaxAnisotropy: () => 8 });
    const item = bladeItem("enamelShop", { at: { u: 0, v: 0, y: 1.4 }, normal: { u: 0, v: 1 } });
    await buildGfx(e, { ...litCfg([item as never], white, whites), textured: false });
    t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
    const lines = log.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("gfx-light"));
    assert.match(lines[0], /^gfx-light "shop": the white at \[(4|-4), 1\.4, 0\.5\] /);
  });
});

test("PlayCanvas refuses every blade design before writing, Radix takes them", { timeout: 10_000 }, () => {
  for (const design of bladeDesigns) {
    assert.match(engineRefusal("playcanvas", "blade", design, false)!, /PlayCanvas cannot draw blade \(.+\) with fitting\. Use Radix in Remotion or HyperFrames\./);
    assert.equal(engineRefusal("remotion", "blade", design, false), null);
    assert.equal(engineRefusal("hyperframes", "blade", design, false), null);
  }
  assert.match(engineRefusal("playcanvas", "blade", undefined, false)!, /PlayCanvas cannot draw blade/);
});

// ---------------------------------------------------------------------------------------------------- ticker designs
const baseTicker: TickerItem = { ...sampleTickerItem, name: "board", y: 2.4, message: "MAIN HALL * ",
  from: { u: -3, v: 0 }, to: { u: 3, v: 0 }, rods: { toY: 3.1, every: 2 } };

test("a ticker with no design, or classic, builds as it did on slim-guide", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const [label, item, cfg, expected] of [
      ["plain", baseTicker, {}, "8a92200c534b4dd7dc6b986e877c128a9e6703a1e4aeaa7f0e6ff649f15063f2"],
      ["classic named", { ...baseTicker, design: "classic" }, {}, "8a92200c534b4dd7dc6b986e877c128a9e6703a1e4aeaa7f0e6ff649f15063f2"],
      ["fitted by the film", baseTicker, { fit: true }, "8d85c13d0ca99c0228537b990a9b60042927eb333311102d3bb44d837fc73975"],
      ["dead bulbs", { ...baseTicker, treat: ["deadBulbs"] }, { fit: true }, "f3f7ad5d6f5d1770c5f24aef360c69512c8ed1beb19630f917f04429839e2b8d"],
      ["bullets, no rods", { ...sampleTickerItem, rods: undefined }, {}, "8baa04add4544cdb66c9eeea926efaa41772c315ee1502a42bac9ad8ef25197c"],
    ] as [string, TickerItem, Record<string, unknown>, string][]) {
      const e = sceneEngine();
      const gfx = await buildGfx(e, signCfg([item], cfg));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      // the unfitted material's program key counts nodes made so far in the process, so every case is pinned by its WGSL
      const got = fingerprint(gfx, [0, 0.3, 1.2, 2.5, 6], true);
      assert.equal(got, expected, label);
    }
  });
});

const { tickerLabelCols, tickerLightAt, tickerFrame } = await import("../src/gfxPlan.ts");
const { makeTicker: makeBoardTicker } = await import("../src/kinds/ticker.ts");
const tickerDesigns = ["classic", "fullColor", "newsCrawl"] as const;
const fittedTicker = (design: string, more: Partial<TickerItem> = {}): TickerItem => ({ ...baseTicker, design, ...more });
const buildTickers = async (items: TickerItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
/** The RGBA of an LED cell: `row` counts from the top, as the message is drawn. */
const ledAt = (cells: { data: Uint8Array; W: number; rows: number }, col: number, row: number) =>
  Array.from(cells.data.slice(4 * ((cells.rows - 1 - row) * cells.W + col), 4 * ((cells.rows - 1 - row) * cells.W + col) + 4));

test("ticker designs: classic first, the others draw with the scan's light", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("ticker").map(d => d.id), [...tickerDesigns]);
  assert.equal(itemNeedsFit(cfg, baseTicker), false);
  assert.equal(itemNeedsFit(cfg, fittedTicker("classic")), false);
  assert.equal(itemNeedsFit(cfg, fittedTicker("fullColor")), true);
  assert.equal(itemNeedsFit(cfg, fittedTicker("newsCrawl")), true);
});

test("a {#rrggbb} mark colors every LED after it, until the next mark", { timeout: 10_000 }, () => {
  const item = fittedTicker("fullColor", { message: "A{#00ff00}B{#ff0000}C", color: "#ffffff" });
  const cells = messageCells(item);
  // a letter is 5 glyph columns, each LED twice, and 2 blank columns: 12 columns
  assert.equal(cells.W, 36);
  const lit = (group: number) => {
    const colors = new Set<string>();
    for (let col = group * 12; col < group * 12 + 12; col++) for (let row = 0; row < cells.rows; row++) {
      const [r, g, b, a] = ledAt(cells, col, row);
      if (a > 0) colors.add([r, g, b].join());
    }
    return [...colors];
  };
  assert.deepEqual(lit(0), ["255,255,255"], "before any mark: the item's color");
  assert.deepEqual(lit(1), ["0,255,0"], "after {#00ff00}");
  assert.deepEqual(lit(2), ["255,0,0"], "after {#ff0000}");
  // separators and bullets take the color in force too
  const marked = messageCells(fittedTicker("fullColor", { message: "{#0000ff}*" }));
  assert.deepEqual([...new Set(Array.from({ length: marked.rows }, (_, row) => ledAt(marked, 0, row)).filter(c => c[3]).map(c => c.join()))], ["0,0,255,255"]);
  assert.throws(() => messageCells(fittedTicker("fullColor", { message: "A{#12}B" })), /ticker "board" has a color mark that is not \{#rrggbb\}/);
  assert.throws(() => messageCells(fittedTicker("fullColor", { message: "A{#00ff0g}" })), /color mark/);
});

test("every ticker design builds; a newsCrawl builds without a label and with one, which takes a block of the band", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const { gfx } = await buildTickers([fittedTicker("classic"), fittedTicker("fullColor", { name: "board" }),
      fittedTicker("newsCrawl", { name: "plain" }), fittedTicker("newsCrawl", { name: "news", label: "Breaking" })], t);
    const metrics = log.mock.calls.map(c => String(c.arguments[0])).filter(l => l.startsWith("gfx-metrics"));
    assert.equal(metrics.length, 4);
    assert.match(metrics[1], /fullColor .*109x11 LEDs at 55 mm/);
    assert.doesNotMatch(metrics[2], /label block/);
    const F = tickerFrame(fittedTicker("newsCrawl", { label: "Breaking" }));
    const labelCols = tickerLabelCols(fittedTicker("newsCrawl", { label: "Breaking" }), F.cols);
    assert.ok(labelCols >= 14 && labelCols <= F.cols * 0.3, `${labelCols}`);
    assert.match(metrics[3], new RegExp(`label block ${labelCols} LEDs`));
    assert.equal(tickerLabelCols(fittedTicker("newsCrawl"), F.cols), 0);
    assert.ok(meshesOf({ objects: [gfx.objects[3]] }).length > meshesOf({ objects: [gfx.objects[2]] }).length, "the label block is a part of its own");
    for (const root of gfx.objects) assert.equal(root.children.length > 3, true);
  });
});

test("a full color board and a news crawl each make one piece light, a classic ticker none", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const [design, lights] of [["fullColor", 1], ["newsCrawl", 1], ["classic", 0]] as const) {
      const { e } = await buildTickers([fittedTicker(design)], t);
      assert.equal(e.pieceLights?.slots.length ?? 0, lights, design);
    }
  });
});

test("a ticker's planned light spot is where its builder puts the light", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of ["fullColor", "newsCrawl"] as const) {
      for (const item of [fittedTicker(design), fittedTicker(design, { from: { u: -2, v: 1.5 }, to: { u: 3, v: -2 }, y: 3.1, faceToward: { u: 4, v: 6 }, rods: { toY: 4.2, every: 2 } })]) {
        const { e, gfx } = await buildTickers([item], t);
        gfx.update(item.t0 + 3);
        const slot = e.pieceLights!.slots[0].sphere.value;
        const [spot] = lightSpots(item, design);
        assert.equal(spot.name, item.name);
        assert.ok(Math.hypot(slot.x - spot.at[0], slot.y - spot.at[1], slot.z - spot.at[2]) < 0.001, `${design}: ${slot.toArray()} vs ${spot.at}`);
        // 0.25 m in front of the middle of the face, on the walker's side
        const F = tickerFrame(item);
        const expected = new THREE.Vector3(...F.center).addScaledVector(new THREE.Vector3(...F.normal), 0.25);
        assert.ok(expected.distanceTo(new THREE.Vector3(...spot.at)) < 1e-9);
        assert.deepEqual(tickerLightAt(item), spot.at);
        const toward = new THREE.Vector3(...world(item.faceToward.u, item.faceToward.v, item.y)).sub(new THREE.Vector3(...F.center));
        assert.ok(toward.dot(new THREE.Vector3(...F.normal)) > 0, "on the walker's side");
      }
    }
    assert.deepEqual(lightSpots(baseTicker, "classic"), []);
    assert.deepEqual(lightSpots(fittedTicker("classic"), "classic"), []);
  });
});

test("the board's light follows the colors on show; the panel's is a cool white; both fade in with the ticker", { timeout: 30_000 }, async t => {
  const { readPlace } = await import("../src/place.ts");
  await withSignDoc(async () => {
    const green = "{#00ff00}" + "A".repeat(70), red = "{#ff0000}" + "A".repeat(70);
    const item = fittedTicker("fullColor", { message: `${green} ${red} ` });
    const { e, gfx } = await buildTickers([item], t);
    gfx.update(0);
    assert.equal(e.pieceLights!.slots[0].radiance.value.length(), 0, "dark before it powers on");
    const hue = (at: number) => {
      gfx.update(item.t0 + at);
      const [r, g, b] = e.pieceLights!.slots[0].radiance.value.toArray();
      assert.ok(r + g + b > 0, `lit at ${at}`);
      return { r, g, b };
    };
    const early = hue(3), late = hue(3 + 840 / 20);
    assert.ok(early.g > 4 * early.r && early.g > 4 * early.b, `green first: ${JSON.stringify(early)}`);
    assert.ok(late.r > 4 * late.g && late.r > 4 * late.b, `red later: ${JSON.stringify(late)}`);
    const again = hue(3);
    assert.deepEqual(again, early, "seeking back gives the same color");
    // the news panel: kelvin white, cooler for a cooler place
    const place = (kelvin: number) => readPlace({ name: "", measured: { palette: [], brightness: 0.5, kelvin, keyLight: null } });
    const tints: number[][] = [];
    for (const more of [{}, { place: place(3000) }, { place: place(9000) }]) {
      const built = await buildTickers([fittedTicker("newsCrawl")], t, more);
      built.gfx.update(baseTicker.t0 + 3);
      tints.push(built.e.pieceLights!.slots[0].radiance.value.toArray());
    }
    assert.ok(tints[1][2] / tints[1][0] < tints[0][2] / tints[0][0], "3000 K is warmer than the default");
    assert.ok(tints[2][2] / tints[2][0] > tints[0][2] / tints[0][0], "9000 K is cooler");
  });
});

test("a ticker's state is a pure function of film time for every design", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const items = [fittedTicker("classic"), fittedTicker("fullColor", { name: "a" }), fittedTicker("newsCrawl", { name: "b", label: "Live" })];
    const { e, gfx } = await buildTickers(items, t);
    const lights = () => e.pieceLights!.slots.map(slot => [...slot.sphere.value.toArray(), ...slot.radiance.value.toArray()]);
    gfx.update(6);
    const fresh = [snapshotOf(gfx), lights()];
    gfx.update(9); gfx.update(2); gfx.update(6);
    assert.deepEqual([snapshotOf(gfx), lights()], fresh);
    gfx.update(baseTicker.t0 - 1);
    assert.ok(gfx.objects.every(root => !root.visible));
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every ticker design builds to ${language}`, { timeout: 60_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildTickers(tickerDesigns.map(design => fittedTicker(design, { name: design,
        ...(design === "newsCrawl" ? { label: "Live" } : {}) })), t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), `${root.name} fitted`);
          const probe = Array.isArray(o.material) ? new THREE.Mesh(o.geometry, material) : o;
          const { fragmentShader, vertexShader } = buildShaders(language, probe);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 10);
    });
  });
}

test("an unknown design or a setting out of range names the ticker and fails", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Partial<TickerItem>, RegExp][] = [
      [{ design: "neon" }, /graphic "board": no design "neon" for ticker; try: classic, fullColor, newsCrawl/],
      [{ design: "fullColor", pitch: 0.25 }, /graphic "board" \(ticker\): pitch must be a number from 0\.01 to 0\.2, not 0\.25/],
      [{ design: "newsCrawl", rows: 5 }, /graphic "board" \(ticker\): rows must be a whole number from 7 to 40, not 5/],
      [{ design: "fullColor", rows: 9.5 }, /graphic "board" \(ticker\): rows must be a whole number/],
      [{ design: "fullColor", scroll: 0 }, /graphic "board" \(ticker\): scroll must be a number from 1 to 200/],
      [{ design: "newsCrawl", module: 2 }, /graphic "board" \(ticker\): module must be a whole number from 4 to 128/],
      [{ design: "fullColor", rods: { toY: 3.1, every: 0 } }, /graphic "board" \(ticker\): rods\.every must be a positive/],
      [{ design: "newsCrawl", label: "" }, /graphic "board" \(ticker\): label must be one to 24 characters/],
      [{ design: "newsCrawl", label: "A".repeat(25) }, /graphic "board" \(ticker\): label must be one to 24 characters/],
      [{ design: "fullColor", label: "Live" }, /graphic "board" \(ticker\): a label belongs to the newsCrawl design, not fullColor/],
      [{ label: "Live" }, /graphic "board" \(ticker\): a label belongs to the newsCrawl design, not classic/],
      [{ design: "newsCrawl", label: "Live", from: { u: 0, v: 0 }, to: { u: 1.8, v: 0 } }, /a 32 LED band is too short for a label/],
      [{ design: "fullColor", rods: { toY: 2.5, every: 2 } }, /graphic "board" \(ticker\): rods\.toY 2\.5 is not above its housing/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseTicker, ...change } as TickerItem])), message);
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [0, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeBoardTicker>[0];
    assert.throws(() => makeBoardTicker(bare, fittedTicker("fullColor")), /graphic "board" \(ticker\) requires scan fitting/);
  });
});

test("a ticker design with a new treatment changes its material, and an empty list changes nothing", { timeout: 180_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "neglected", "pristine"] as const;
  const signature = async (item: TickerItem, theme?: string) => {
    const { gfx } = await buildTickers([item], t, { theme }); // an explicit list overrides the theme
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (!shaders.has(material)) shaders.set(material,
          buildShaders("WGSL", Array.isArray(mesh.material) ? new THREE.Mesh(mesh.geometry, material) : mesh).fragmentShader);
      }
    }
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify(snapshotOf(gfx))).digest("hex");
  };
  await withSignDoc(async () => {
    for (const design of ["fullColor", "newsCrawl"] as const) {
      const more = design === "newsCrawl" ? { label: "Live" } : {};
      const none = await signature(fittedTicker(design, { ...more, treat: [] }));
      assert.equal(await signature(fittedTicker(design, { ...more, treat: [] })), none, `${design}: repeatable`);
      assert.notEqual(await signature(fittedTicker(design, more), "abandoned"), none, `${design}: the theme does act`);
      assert.equal(await signature(fittedTicker(design, { ...more, treat: [] }), "abandoned"), none, `${design}: [] changes nothing`);
      for (const treatment of treatments) {
        if (design === "newsCrawl" && treatment === "festive") continue; // the crawl is white: only the board's palette warms
        assert.notEqual(await signature(fittedTicker(design, { ...more, treat: [treatment] })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("dead LEDs are 12 % of the crawl, seeded, and dim the light; flicker moves it", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const radiance = async (item: TickerItem, at: number) => {
      const { e } = await buildTickers([item], t).then(async built => { built.gfx.update(at); return built; });
      return e.pieceLights!.slots[0].radiance.value.length();
    };
    const dead = () => Number(/, (\d+) dead/.exec(String(log.mock.calls.map(c => c.arguments[0]).filter(l => String(l).startsWith("gfx-metrics")).at(-1)))?.[1]);
    const live = await radiance(fittedTicker("fullColor", { treat: [] }), 6);
    assert.equal(dead(), 0);
    const dim = await radiance(fittedTicker("fullColor", { treat: ["deadBulbs"] }), 6);
    assert.equal(dead(), Math.round(0.12 * 109 * 11));
    assert.ok(dim < live * 0.95 && dim > live * 0.8, `${dim} of ${live}`);
    const news = fittedTicker("newsCrawl", { treat: ["deadBulbs"], label: "Live" });
    await radiance(news, 6);
    const crawl = 109 - tickerLabelCols(news, 109);
    assert.equal(dead(), Math.round(0.12 * crawl * 11), "the label block is not LEDs");
    const lengths = [];
    for (const at of [6, 6.013, 6.041, 6.09]) lengths.push(await radiance(fittedTicker("newsCrawl", { treat: ["flicker"] }), at));
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * lengths[0], lengths.join());
  });
});

test("a ticker hangs from rods, or cables for the panel, up to the measured height, and from nothing without rods", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { gfx } = await buildTickers([fittedTicker("fullColor"), fittedTicker("newsCrawl", { name: "b" }),
      fittedTicker("fullColor", { name: "c", rods: undefined }), fittedTicker("newsCrawl", { name: "d", rods: undefined })], t);
    const hangers = (root: InstanceType<typeof THREE.Object3D>) => {
      let cables = 0, bars = 0;
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        if (o.geometry instanceof THREE.CylinderGeometry) cables++;
        else if (o.geometry instanceof THREE.BoxGeometry && o.geometry.parameters.width === 0.035) bars++;
      });
      return [cables, bars];
    };
    assert.deepEqual(hangers(gfx.objects[0]), [0, 3]);
    assert.deepEqual(hangers(gfx.objects[1]), [3, 0]);
    assert.deepEqual(hangers(gfx.objects[2]), [0, 0]);
    assert.deepEqual(hangers(gfx.objects[3]), [0, 0]);
    // the rods reach the measured height
    for (const root of [gfx.objects[0], gfx.objects[1]]) {
      root.updateMatrixWorld(true);
      let top = -Infinity;
      root.traverse(o => {
        if (o instanceof THREE.Mesh && (o.geometry instanceof THREE.CylinderGeometry || (o.geometry instanceof THREE.BoxGeometry && o.geometry.parameters.width === 0.035))) {
          o.geometry.computeBoundingBox();
          top = Math.max(top, o.geometry.boundingBox!.max.clone().applyMatrix4(o.matrixWorld).y);
        }
      });
      assert.ok(Math.abs(top - baseTicker.rods!.toY) < 0.001, `${top}`);
    }
  });
});

// --------------------------------------------------------------------------------------------------- board designs
const { boardFrame } = await import("../src/gfxPlan.ts");
const boardPlan = await import("../src/kinds/boardPlan.ts");
const { makeBoard } = await import("../src/kinds/board.ts");
const boardDesigns = ["flipDot", "splitFlap", "discWall"] as const;
const baseBoard: BoardItem = { kind: "board", name: "gate", t0: 1, at: { u: 1, v: 2, y: 1.6 }, mount: "wall", normal: { u: 0, v: 1 }, message: ["Open"] };
const boardItem = (design: string, more: Record<string, unknown> = {}) => ({ ...baseBoard, design, ...more }) as BoardItem;
const hungBoard = (design: string, more: Record<string, unknown> = {}) =>
  boardItem(design, { mount: "hang", normal: undefined, hangTo: 3.4, faceToward: { u: 1, v: 6 }, at: { u: 1, v: 2, y: 2.6 }, ...more });
const buildBoards = async (items: BoardItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
/** Everything that moves in a board: each instanced mesh's matrices and the characters its flaps read. */
const boardState = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  for (const root of gfx.objects) root.updateMatrixWorld(true);
  return meshesOf(gfx).map(m => [m.visible, ...m.matrixWorld.elements,
    ...(m instanceof THREE.InstancedMesh ? [m.count, Array.from(m.instanceMatrix.array as Float32Array)] : []),
    ...((m.userData.index as InstanceType<typeof THREE.InstancedBufferAttribute>[] | undefined) ?? []).map(a => Array.from(a.array as Float32Array))]);
};
const discsOf = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  const instanced = meshesOf(gfx).filter((m): m is InstanceType<typeof THREE.InstancedMesh> => m instanceof THREE.InstancedMesh);
  return instanced.find(m => m.name === "discs") ?? instanced.reduce((best, m) => m.count > best.count ? m : best);
};

test("every board design draws with the scan's light, makes no light of its own, and the first is flipDot", { timeout: 30_000 }, async t => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("board").map(d => d.id), [...boardDesigns]);
  assert.equal(designOf(baseBoard).id, "flipDot");
  assert.equal(itemNeedsFit(cfg, baseBoard), true);
  for (const design of boardDesigns) assert.equal(itemNeedsFit(cfg, boardItem(design)), true, design);
  await withSignDoc(async () => {
    for (const design of boardDesigns) {
      const { e } = await buildBoards([boardItem(design)], t);
      assert.equal(e.pieceLights?.slots.length ?? 0, 0, `${design} is not lit from within`);
      assert.deepEqual(lightSpots(boardItem(design), design), []);
    }
  });
});

test("a board's state is a pure function of film time for every design and both mounts", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const items = [boardItem("flipDot", { name: "dots", message: ["HI", "THERE"] }), boardItem("splitFlap", { name: "flaps", message: ["GATE 7", "NYC"] }),
      boardItem("discWall", { name: "wall", message: ["shape: heart"] }), hungBoard("flipDot", { name: "hung" })];
    for (const item of items) {
      const { gfx } = await buildBoards([item], t);
      const settled = item.t0 + boardPlan.boardSettle(item);
      for (const at of [item.t0 + 0.5, settled + 1, item.t0 + 1.3]) {
        gfx.update(at);
        const fresh = boardState(gfx);
        gfx.update(at + 3); gfx.update(0.2); gfx.update(item.t0 + 0.9); gfx.update(at);
        assert.deepEqual(boardState(gfx), fresh, `${item.name} at ${at}`);
      }
      gfx.update(0.5);
      assert.ok(gfx.objects.every(root => !root.visible), "hidden before t0");
    }
  });
});

test("dots turn over in a wave from left to right, then stay on the lit side", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const item = boardItem("flipDot", { seed: 4, message: ["IT"] });
    const { gfx } = await buildBoards([item], t);
    const { cols, rows, bits } = boardPlan.boardLayout(item);
    const turned = (at: number) => {
      gfx.update(at);
      const discs = discsOf(gfx), a = discs.instanceMatrix.array as Float32Array;
      return Array.from({ length: cols * rows }, (_, i) => {
        const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(a, i * 16));
        return 2 * Math.atan2(Math.abs(q.y), q.w) / Math.PI; // 0 dark side to the walker, 1 turned over
      });
    };
    assert.ok(turned(item.t0 - 0.2).every(v => v === 0), "all dark before t0");
    const mid = turned(item.t0 + 0.7);
    const litCols = bits!.flatMap((b, i) => b ? [i % cols] : []);
    const middle = (litCols.length ? litCols.sort((a, b) => a - b)[Math.floor(litCols.length / 2)] : 0);
    const flipped = mid.map((v, i) => v > 0.99 ? i % cols : -1).filter(c => c >= 0), turning = mid.filter(v => v > 0.01 && v < 0.99);
    assert.ok(flipped.length > 0 && flipped.every(c => c < middle + 5), "the wave has passed the left part only");
    assert.ok(flipped.length < bits!.filter(Boolean).length, "and not all of it");
    const done = turned(item.t0 + boardPlan.boardSettle(item) + 0.5);
    done.forEach((v, i) => assert.ok(Math.abs(v - (bits![i] ? 1 : 0)) < 1e-4, `dot ${i}: ${v}`));
    assert.ok(turning.length >= 0);
  });
});

test("flaps step through the alphabet from blank to their message, a falling flap in between", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const item = boardItem("splitFlap", { seed: 8, message: ["GO"] });
    const { gfx } = await buildBoards([item], t);
    const read = (at: number) => {
      gfx.update(at);
      const lowers = meshesOf(gfx).find(m => (m.userData.index as unknown[] | undefined)?.length === 1 && m.geometry.type === "PlaneGeometry" && (m.geometry.getAttribute("position").getY(0) < 0))!;
      return Array.from((lowers.userData.index[0] as { array: Float32Array }).array).slice(0, 2).map(i => boardPlan.FLAP_ALPHABET[i]).join("");
    };
    assert.equal(read(item.t0 - 0.1), "  ");
    const done = read(item.t0 + boardPlan.boardSettle(item) + 0.1);
    assert.equal(done, "GO");
    const falling = meshesOf(gfx).find(m => (m.userData.index as unknown[] | undefined)?.length === 2) as InstanceType<typeof THREE.InstancedMesh>;
    // mid-wave some flap is falling (not scaled to nothing), at rest none is
    gfx.update(item.t0 + 0.9);
    const moving = (falling.instanceMatrix.array as Float32Array).some((v, i) => i % 16 === 0 && v !== 0);
    assert.ok(moving, "a flap is falling in the middle of the wave");
    gfx.update(item.t0 + boardPlan.boardSettle(item) + 0.1);
    assert.ok(!(falling.instanceMatrix.array as Float32Array).some((v, i) => i % 16 === 0 && v !== 0), "none falls once it is done");
  });
});

test("stuck flaps keep a character of their own for good while the rest read the message", { timeout: 30_000 }, async t => {
  const { deadMask } = await import("../src/gfxTreat.ts");
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    const item = boardItem("splitFlap", { seed: 3, treat: ["deadBulbs"], message: ["GATE 7"], rows: 4 }); // 80 flaps
    const { gfx } = await buildBoards([item], t);
    const dead = deadMask(3, 80);
    assert.equal(dead.filter(Boolean).length, 10);
    const lower = meshesOf(gfx).find(m => (m.userData.index as unknown[] | undefined)?.length === 1 && m.geometry.getAttribute("position").getY(0) < 0)!;
    const read = (at: number) => { gfx.update(at); return Array.from((lower.userData.index[0] as { array: Float32Array }).array); };
    const early = read(item.t0 + 0.01), late = read(item.t0 + 30);
    const { chars } = boardPlan.boardLayout(item);
    dead.forEach((isDead, i) => {
      if (isDead) {
        assert.equal(early[i], late[i], `stuck flap ${i} moved`);
        assert.ok(late[i] > 0, "it shows a character");
      } else assert.equal(boardPlan.FLAP_ALPHABET[late[i]], chars![i], `flap ${i}`);
    });
  });
});

test("a wall board stands at least 0.08 m off the wall on a mount that bridges the gap; a hung one hangs from its rods", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of boardDesigns) {
      const item = boardItem(design);
      const { gfx } = await buildBoards([item], t);
      gfx.update(item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      const { o, n } = boardFrame(item);
      const depth = (p: InstanceType<typeof THREE.Vector3>) => (p.x - o[0]) * n[0] + (p.z - o[2]) * n[2];
      let front = -Infinity, back = Infinity, hardware = 0;
      root.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return;
        const box = new THREE.Box3().setFromObject(obj);
        const near = [box.min.x, box.max.x].flatMap(px => [box.min.z, box.max.z].map(pz => depth(new THREE.Vector3(px, 0, pz))));
        back = Math.min(back, ...near);
        front = Math.max(front, ...near);
        if (Math.min(...near) < 0.02 && Math.max(...near) > 0.03) hardware = Math.max(hardware, Math.max(...near));
      });
      assert.ok(back > -0.005, `${design}: nothing behind the wall plane (${back})`);
      assert.ok(front >= 0.08, `${design}: front ${front}`);
      assert.ok(Math.abs(front - boardPlan.boardFront(design).face) < 0.003, `${design}: planned ${boardPlan.boardFront(design).face}, built ${front}`);
      assert.ok(hardware >= boardPlan.boardFront(design).hardware - 0.003, `${design}: the mount reaches ${hardware} m from the wall`);
      // the face the reports measure is the same front
      assert.ok(Math.abs(depth(new THREE.Vector3(...faceOf(item).center)) - front) < 0.003);
    }
    for (const design of boardDesigns) {
      const item = hungBoard(design);
      const { gfx } = await buildBoards([item], t);
      gfx.update(item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const [x, y, z] = world(item.at.u, item.at.v, 3.4);
      assert.ok(Math.abs(box.max.y - (3.4 + 0.012)) < 0.02, `${design}: the rods reach the ceiling flanges at 3.4 m (${box.max.y})`);
      const span = boardPlan.boardSpan(item);
      assert.ok(Math.abs(box.min.y - (2.6 - span.h)) < 0.02, `${design}: the housing hangs from its top edge at 2.6 m (${box.min.y})`);
      assert.ok(Math.abs(faceOf(item).center[1] - (2.6 - span.h / 2)) < 1e-9);
      assert.ok(Number.isFinite(x + y + z));
    }
  });
});

test("a neglected hung board hangs up to 2 degrees off true; a straight one and a wall board do not", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const tilt = async (item: BoardItem) => {
      const { gfx } = await buildBoards([item], t);
      gfx.update(item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      // the housing's own roll relative to the root: its matrix is the swing group's
      const swing = root.children.find(c => c instanceof THREE.Group && c.rotation.z !== 0);
      return swing ? Math.abs(swing.rotation.z) * 180 / Math.PI : 0;
    };
    const seen = new Set<number>();
    for (const seed of [1, 2, 3, 4, 5]) {
      const lean = await tilt(hungBoard("flipDot", { seed, treat: ["neglected"] }));
      assert.ok(lean >= 0.9 && lean <= 2.0001, `seed ${seed}: ${lean} degrees`);
      seen.add(+lean.toFixed(3));
    }
    assert.ok(seen.size >= 3, "seeded, not one fixed lean");
    assert.equal(await tilt(hungBoard("flipDot", { seed: 1, treat: [] })), 0);
    assert.equal(await tilt(boardItem("flipDot", { seed: 1, treat: ["neglected"] })), 0);
    assert.equal(await tilt(hungBoard("flipDot", { seed: 1, treat: ["neglected"] })), await tilt(hungBoard("flipDot", { seed: 1, treat: ["neglected"] })));
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every board design builds to ${language}`, { timeout: 180_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildBoards([...boardDesigns.map(design => boardItem(design, { name: design })),
        ...boardDesigns.map(design => hungBoard(design, { name: `hung-${design}` }))], t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), "fitted");
          const { fragmentShader, vertexShader } = buildShaders(language, o);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 20, `${seen.size} materials`);
    });
  });
}

test("an unknown design, a message too long or too tall, or a bad setting names the board and fails", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Record<string, unknown>, RegExp | string][] = [
      [{ design: "gas" }, /graphic "gate": no design "gas" for board; try: flipDot, splitFlap, discWall/],
      [{ message: ["TEN CHARS!"] }, 'board "gate": line 1 has 10 characters, the board fits 9'],
      [{ design: "splitFlap", message: ["Gate A", "A line that is much too long"] }, 'board "gate": line 2 has 28 characters, the board fits 20'],
      [{ message: ["A", "B", "C"] }, /board "gate": 3 lines need 21 rows, the board has 14/],
      [{ message: [] }, /board "gate": message needs at least one line of text/],
      [{ cols: 2 }, /board "gate": cols must be a whole number from 4 to 128, not 2/],
      [{ rows: 100 }, /board "gate": rows must be a whole number from 1 to 64, not 100/],
      [{ message: ["café"] }, /board "gate": line 1 has "é"/],
      [{ design: "splitFlap", message: ["shape: heart"] }, /board "gate": a split-flap board shows letters, not a shape/],
      [{ mount: "hang", normal: undefined, hangTo: 1, faceToward: { u: 0, v: 5 } }, /board "gate": hangTo 1 must be above the board's top edge \(at\.y 1\.6\)/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...baseBoard, ...change } as BoardItem])), typeof message === "string" ? { message } : message);
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [1, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeBoard>[0];
    assert.throws(() => makeBoard(bare, boardItem("flipDot")), /graphic "gate" \(board\) requires scan fitting/);
    const e = sceneEngine();
    Object.assign(e, { gpu: { backend: "webgl2" } });
    await assert.rejects(buildGfx(e, signCfg([baseBoard])), { message: 'graphic "gate" (board) needs WebGPU; this browser fell back to WebGL2' });
    for (const design of boardDesigns) {
      const w = sceneEngine();
      Object.assign(w, { gpu: { backend: "webgl2" } });
      await assert.rejects(buildGfx(w, signCfg([boardItem(design)])), { message: 'graphic "gate" (board) needs WebGPU; this browser fell back to WebGL2' });
    }
  });
});

test("a board design with a theme treatment changes its material or state, and an empty list changes nothing", { timeout: 300_000 }, async t => {
  // flicker and festive act on lit parts and bulbs: a board has none
  const treatments = ["deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "neglected", "pristine"] as const;
  const signature = async (item: BoardItem, theme?: string) => {
    const { gfx } = await buildBoards([item], t, { theme });
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (!shaders.has(material)) shaders.set(material, buildShaders("WGSL", mesh).fragmentShader);
    }
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify(boardState(gfx))).digest("hex");
  };
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    for (const item of [boardItem("flipDot", { treat: [], seed: 31 }), boardItem("splitFlap", { treat: [], seed: 31 }),
      boardItem("discWall", { treat: [], seed: 31, message: ["shape: ring"] }), hungBoard("flipDot", { treat: [], seed: 31 })]) {
      const label = `${item.design} ${item.mount}`;
      const none = await signature(item);
      assert.equal(await signature({ ...item }), none, `${label}: repeatable`);
      assert.notEqual(await signature({ ...item, treat: undefined }, "horror"), none, `${label}: the theme does act`);
      assert.equal(await signature(item, "horror"), none, `${label}: [] changes nothing`);
      for (const treatment of treatments) {
        assert.notEqual(await signature({ ...item, treat: [treatment] }), none, `${label} ${treatment}`);
      }
    }
  });
});

test("dead bulbs stick 12 % of the dots and flaps for good, on both sides", { timeout: 60_000 }, async t => {
  const { deadMask } = await import("../src/gfxTreat.ts");
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const item = boardItem("flipDot", { seed: 12, treat: ["deadBulbs"], message: ["O"] });
    const { gfx } = await buildBoards([item], t);
    const cells = 56 * 14, dead = deadMask(12, cells);
    assert.equal(dead.filter(Boolean).length, Math.round(cells * 0.12));
    assert.ok(log.mock.calls.some(c => new RegExp(`board "gate" flipDot 56x14, .*, ${dead.filter(Boolean).length} dead$`).test(String(c.arguments[0]))),
      "the metrics say how many are stuck");
    const turn = (at: number) => { gfx.update(at); return Array.from(discsOf(gfx).instanceMatrix.array as Float32Array); };
    const before = turn(item.t0), after = turn(item.t0 + 5);
    const { bits } = boardPlan.boardLayout(item);
    const mat = (a: number[], i: number) => a.slice(i * 16, i * 16 + 16).join();
    const sides = new Set<number>();
    for (let i = 0; i < cells; i++) {
      if (dead[i]) {
        assert.equal(mat(before, i), mat(after, i), `stuck dot ${i} moved`);
        sides.add(after[i * 16] < 0 ? 1 : 0); // turned over: its x axis points the other way
      } else assert.equal(mat(before, i) === mat(after, i), !bits![i], `dot ${i}: ${bits![i] ? "should have flipped" : "should not move"}`);
    }
    assert.equal(sides.size, 2, "some stuck dots sit on each side");
    assert.equal(boardPlan.boardCell(item, 0, 0, item.t0 + 9, { seed: 12, stuck: dead }), boardPlan.boardCell(item, 0, 0, item.t0 + 1, { seed: 12, stuck: dead }));
  });
});

test("a default board of each design costs a handful of draw calls, however many dots", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    const counts: Record<string, number> = {};
    for (const [design, dots] of [["flipDot", 784], ["splitFlap", 80], ["discWall", 2048]] as const) {
      const grid = design === "splitFlap" ? { rows: 4 } : {}; // four rows of flaps, as the cost was measured
      for (const item of [boardItem(design, grid), hungBoard(design, grid)]) {
        const { gfx } = await buildBoards([item], t);
        const meshes = meshesOf(gfx);
        counts[`${design} ${item.mount}`] = meshes.length;
        assert.ok(meshes.length <= 12, `${design} ${item.mount}: ${meshes.length} draws`);
        const biggest = discsOf(gfx);
        assert.ok(biggest.count >= (design === "splitFlap" ? 76 : dots) - 0, `${design}: its discs are one instanced mesh of ${biggest.count}`);
      }
    }
    assert.deepEqual(Object.keys(counts).length, 6);
    t.diagnostic(JSON.stringify(counts));
  });
});

test("a board plans its face, a settled time and the film's resolve check", { timeout: 10_000 }, () => {
  const face = faceOf(baseBoard);
  const span = boardPlan.boardSpan(baseBoard);
  assert.equal(face.capM, boardPlan.boardLayout(baseBoard).glyphRows * span.py);
  assert.equal(faceOf(boardItem("flipDot", { message: ["shape: star"] })).capM, 0);
  assert.equal(faceOf(boardItem("splitFlap")).capM, 0.064);
  const width = Math.hypot(face.corners[1][0] - face.corners[0][0], face.corners[1][2] - face.corners[0][2]);
  assert.ok(Math.abs(width - span.w) < 1e-9);
  assert.ok(Math.abs(face.corners[0][1] - face.corners[2][1] - span.h) < 1e-9);
  assert.equal(settledOf(baseBoard), boardPlan.boardSettle(baseBoard));
  assert.ok(settledOf(baseBoard) > 0.1 && settledOf(boardItem("splitFlap")) > 0.5);
  const { o, n } = boardFrame(hungBoard("flipDot"));
  assert.ok(Math.hypot(n[0], n[2]) > 0.999 && Math.abs(o[1] - 2.6) < 1e-9);
});

test("a scaled board grows as a whole in the scene, its cells and capitals with it", { timeout: 60_000 }, async t => {
  assert.ok(Math.abs(faceOf(boardItem("splitFlap", { scale: 2.5 })).capM - 2.5 * 0.064) < 1e-12);
  assert.ok(Math.abs(faceOf(boardItem("flipDot", { scale: 2 })).capM - 2 * faceOf(baseBoard).capM) < 1e-12);
  const wallFront = faceOf(boardItem("splitFlap", { scale: 2 })).center[2] - 2; // the wall plane is v = 2 (z = 2 here)
  assert.ok(Math.abs(wallFront - boardPlan.boardFront("splitFlap", 2).face) < 1e-9, "its face stands where the reports put it");
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    for (const make of [boardItem, hungBoard]) {
      const spread: number[] = [];
      for (const scale of [1, 2]) {
        const item = make("splitFlap", { scale, message: ["GATE 7", "NYC"] });
        const { gfx } = await buildBoards([item], t);
        const box = new THREE.Box3();
        for (const root of gfx.objects) { root.updateMatrixWorld(true); box.expandByObject(root); }
        const span = boardPlan.boardSpan(item);
        // it faces +v (+z), so its width runs along x: the housing's frame is the widest part
        assert.ok(Math.abs(box.max.x - box.min.x - span.w) < 0.01, `${item.mount} x${scale}: ${box.max.x - box.min.x} vs ${span.w}`);
        const flaps = discsOf(gfx), m = new THREE.Matrix4(), p = new THREE.Vector3();
        const xs = Array.from({ length: flaps.count }, (_, i) => {
          flaps.getMatrixAt(i, m);
          return p.setFromMatrixPosition(m.premultiply(flaps.matrixWorld)).x;
        });
        spread.push(Math.max(...xs) - Math.min(...xs));
      }
      assert.ok(Math.abs(spread[1] / spread[0] - 2) < 0.02, `the flaps spread twice as wide: ${spread}`);
    }
  });
});

test("PlayCanvas refuses every board design before writing, Radix takes them", { timeout: 10_000 }, () => {
  for (const design of boardDesigns) {
    assert.match(engineRefusal("playcanvas", "board", design, false)!, /PlayCanvas cannot draw board \(.+\) with fitting\. Use Radix in Remotion or HyperFrames\./);
    assert.equal(engineRefusal("remotion", "board", design, false), null);
    assert.equal(engineRefusal("hyperframes", "board", design, false), null);
  }
  assert.match(engineRefusal("playcanvas", "board", undefined, false)!, /PlayCanvas cannot draw board/);
});

// ---------------------------------------------------------------------------------------------------- pylon designs
const { pylonFrame, pylonLightAt } = await import("../src/gfxPlan.ts");
const { PYLON_PULSE, PYLON_RISE, PYLON_SETTLE, pylonLayout } = await import("../src/kinds/pylonPlan.ts");
const { makePylon } = await import("../src/kinds/pylon.ts");
const { mainFacing } = await import("../src/gfx.ts");
const pylonDesigns = ["transitEnamel", "parkTimber", "glassSteel", "digital"] as const;
const basePylon: PylonItem = { kind: "pylon", name: "totem", t0: 1, at: { u: 2, v: 1 }, ground: 0.1, faceToward: { u: 2, v: 6 },
  lines: ["Exit", "Hall 4", "Lifts"], arrows: ["left", "up", "right"] };
const pylonItem = (design: string, more: Partial<PylonItem> = {}): PylonItem => ({ ...basePylon, design, ...more });
const buildPylons = async (items: PylonItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, signCfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
const boxOf = (gfx: { objects: InstanceType<typeof THREE.Object3D>[] }) => {
  for (const root of gfx.objects) root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(gfx.objects[0]);
};

test("every pylon design draws with the scan's light; the first is transit enamel; there are four", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("pylon").map(d => d.id), [...pylonDesigns]);
  assert.equal(designOf(basePylon).id, "transitEnamel");
  assert.equal(itemNeedsFit(cfg, basePylon), true);
  for (const design of pylonDesigns) assert.equal(itemNeedsFit(cfg, pylonItem(design)), true, design);
  for (const design of designsOf("pylon")) assert.ok(design.tags.themes?.length && design.tags.materials?.length, design.id);
});

test("a pylon faces where its faceToward says: its local white is chosen for that way, and the face is upright", { timeout: 10_000 }, () => {
  const center = faceOf(basePylon).center;
  const facing = mainFacing(basePylon, center)!;
  const [x, , z] = world(basePylon.faceToward.u, basePylon.faceToward.v, 0);
  assert.ok(Math.abs(facing[0] - (x - center[0])) < 1e-9 && Math.abs(facing[2] - (z - center[2])) < 1e-9 && facing[1] === 0);
  const { n } = pylonFrame(basePylon);
  assert.ok(Math.abs(facing[0] / Math.hypot(facing[0], facing[2]) - n[0]) < 1e-9);
  const face = faceOf(basePylon);
  const ground = world(2, 1, 0.1)[1];
  assert.ok(Math.abs(face.corners[2][1] - ground) < 1e-9 && Math.abs(face.corners[0][1] - (ground + 2.4)) < 1e-9, "from the ground to h");
  assert.ok(Math.abs(face.center[1] - (ground + 1.2)) < 1e-9);
  assert.equal(face.capM, 0.18);
  assert.equal(faceOf({ ...basePylon, cap: 0.3, h: 3 }).capM, 0.3);
  const w = Math.hypot(face.corners[1][0] - face.corners[0][0], face.corners[1][2] - face.corners[0][2]);
  assert.ok(Math.abs(w - pylonLayout(basePylon).w) < 1e-9);
  assert.equal(settledOf(basePylon), PYLON_SETTLE);
});

test("only the digital pylon makes a piece light, planned where its builder puts it (within 1 mm)", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of pylonDesigns) {
      const item = pylonItem(design, design === "digital" ? { at: { u: -2, v: 1.5 }, faceToward: { u: 3, v: 4 } } : {});
      const { e, gfx } = await buildPylons([item], t);
      gfx.update(item.t0 + 4);
      if (design !== "digital") {
        assert.deepEqual(lightSpots(item, design), [], design);
        assert.equal(e.pieceLights?.slots.length ?? 0, 0, design);
        continue;
      }
      assert.equal(e.pieceLights?.slots.length, 1);
      const slot = e.pieceLights!.slots[0].sphere.value;
      const [spot] = lightSpots(item, design);
      assert.equal(spot.name, item.name);
      assert.ok(Math.hypot(slot.x - spot.at[0], slot.y - spot.at[1], slot.z - spot.at[2]) < 0.001, `${slot.toArray()} vs ${spot.at}`);
      assert.deepEqual(pylonLightAt(item), spot.at);
      // 0.3 m in front of the middle of the lettering, toward the viewer
      const { o, n } = pylonFrame(item);
      const { zone } = pylonLayout(item);
      assert.ok(Math.hypot(spot.at[0] - o[0] - 0.3 * n[0], spot.at[1] - o[1] - (zone.bottom + zone.top) / 2, spot.at[2] - o[2] - 0.3 * n[2]) < 1e-9);
    }
  });
});

test("the digital light is the screen's, dark before it powers on, and pulses with nothing but film time", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { e, gfx } = await buildPylons([pylonItem("digital")], t);
    gfx.update(0);
    assert.equal(e.pieceLights!.slots[0].radiance.value.length(), 0, "dark before t0");
    gfx.update(basePylon.t0 + 0.5);
    assert.equal(e.pieceLights!.slots[0].radiance.value.length(), 0, "dark while it is still rising");
    gfx.update(basePylon.t0 + 4);
    assert.ok(e.pieceLights!.slots[0].radiance.value.length() > 0.2);
    gfx.update(basePylon.t0 + 4);
    const again = e.pieceLights!.slots[0].radiance.value.length();
    gfx.update(basePylon.t0 + 5);
    gfx.update(basePylon.t0 + 4);
    assert.equal(e.pieceLights!.slots[0].radiance.value.length(), again);
  });
});

test("a pylon's state is a pure function of film time for every design, with and without a neglected lean", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const items = pylonDesigns.flatMap(design => [pylonItem(design, { name: design }),
      pylonItem(design, { name: `${design}-lean`, treat: ["neglected"], seed: 9, h: 3, arrows: undefined })]);
    const { e, gfx } = await buildPylons(items, t);
    const state = () => [snapshotOf(gfx), (e.pieceLights?.slots ?? []).map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()])];
    for (const at of [6, 1.5, 2.3]) {
      gfx.update(at);
      const fresh = state();
      gfx.update(9); gfx.update(2); gfx.update(at);
      assert.deepEqual(state(), fresh, `at ${at}`);
    }
    gfx.update(0.5);
    assert.ok(gfx.objects.every(root => !root.visible), "hidden before t0");
  });
});

test("a pylon rises out of the ground: nothing above it at t0, the full height 1.2 s later, never above h", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of pylonDesigns) for (const h of [2.4, 3.3]) {
      const item = pylonItem(design, { h });
      const { gfx } = await buildPylons([item], t);
      const ground = world(item.at.u, item.at.v, item.ground)[1];
      const top = (s: number) => { gfx.update(item.t0 + s); return boxOf(gfx).max.y - ground; };
      assert.ok(top(0) < 0.01, `${design}: top ${top(0)} at t0`);
      const middle = top(PYLON_RISE / 2);
      assert.ok(middle > 0.2 * h && middle < 0.8 * h, `${design}: ${middle} half way`);
      for (const s of [PYLON_RISE, PYLON_RISE + 0.5, 5]) {
        assert.ok(Math.abs(top(s) - h) < 0.01, `${design} h ${h}: top ${top(s)} at ${s}`);
      }
      assert.ok(boxOf(gfx).min.y - ground > -0.02, `${design}: it stands on the ground`);
    }
  });
});

test("everything of a pylon below the ground is cut away: every material carries a mask at the ground height", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of pylonDesigns) {
      const { gfx } = await buildPylons([pylonItem(design)], t);
      let count = 0;
      for (const mesh of meshesOf(gfx)) for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        count++;
        assert.ok((material as InstanceType<typeof THREE.MeshBasicNodeMaterial>).maskNode, `${design}: a material with no ground mask`);
      }
      assert.ok(count > 5, `${design}: ${count} materials`);
    }
  });
});

test("the lettering stands at the item's capital height, inside the panel, and an overfull pylon is reported and left alone", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const metrics = async (item: PylonItem) => {
      log.mock.resetCalls();
      await buildPylons([item], t);
      return log.mock.calls.map(c => String(c.arguments[0])).find(l => l.startsWith("gfx-metrics"))!;
    };
    for (const design of pylonDesigns) {
      const line = await metrics(pylonItem(design, { cap: 0.15 }));
      assert.match(line, new RegExp(`pylon "totem" ${design} 2\\.4 m, panel ${pylonLayout(pylonItem(design, { cap: 0.15 })).w.toFixed(2)} m, capitals 0\\.150 m, 3 lines`), line);
      assert.doesNotMatch(line, /does not fit/);
    }
    const crowded = await metrics(pylonItem("transitEnamel", { cap: 0.4, lines: ["Platform four and the river exit"], arrows: ["left"] }));
    assert.match(crowded, /capitals 0\.400 m/, "never resized");
    assert.match(crowded, /does not fit: the words need a panel [\d.]+ m wide, wider than the 1\.4 m a pylon panel can be/);
  });
});

test("pylon lettering wider than its planned textW is narrowed to textW; rows that fit draw as before", { timeout: 30_000 }, async t => {
  const { TPX } = await import("../src/gfxFace.ts");
  for (const design of pylonDesigns) {
    const item = pylonItem(design, { lines: ["Wide", "Fit"], arrows: ["left", "none"], cap: 0.18 });
    const layout = pylonLayout(item);
    const wideMax = layout.rows[0].textW * TPX;
    const fitMax = layout.rows[1].textW * TPX;
    const calls: { text: string; args: unknown[] }[] = [];
    const previous = globalThis.document;
    const baseDoc = signCanvasDoc();
    Object.assign(globalThis, {
      document: {
        ...baseDoc,
        createElement: () => {
          const c = baseDoc.createElement();
          const orig = c.getContext;
          c.getContext = () => {
            const ctx = orig();
            ctx.measureText = (s: string) => ({
              width: s === "Wide" ? wideMax * 1.4 : fitMax * 0.7,
              actualBoundingBoxAscent: 20,
            });
            ctx.fillText = (...args: unknown[]) => { calls.push({ text: String(args[0]), args }); };
            return ctx;
          };
          return c;
        },
      },
    });
    try {
      const { gfx } = await buildPylons([item], t);
      gfx.update(item.t0 + 4);
      const wideCalls = calls.filter(entry => entry.text === "Wide");
      const fitCalls = calls.filter(entry => entry.text === "Fit");
      assert.ok(wideCalls.length > 0, `${design}: drew Wide`);
      assert.ok(fitCalls.length > 0, `${design}: drew Fit`);
      for (const entry of wideCalls) {
        assert.equal(entry.args.length, 4, `${design}: Wide should pass maxWidth`);
        assert.ok((entry.args[3] as number) <= wideMax + 1e-6, `${design}: maxWidth ${entry.args[3]} <= ${wideMax}`);
      }
      for (const entry of fitCalls) {
        assert.equal(entry.args.length, 3, `${design}: Fit should draw without maxWidth`);
      }
    } finally {
      Object.assign(globalThis, { document: previous });
    }
  }
});

test("parkTimber post grain runs along the post (higher noise scale across x/z than along y); finger boards keep theirs", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { gfx } = await buildPylons([pylonItem("parkTimber")], t);
    gfx.update(6);
    const noiseScale = (wgsl: string) => {
      const scales = [...wgsl.matchAll(/vec3<f32>\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/g)]
        .map(m => m.slice(1).map(Number) as [number, number, number])
        .filter(([a, b, c]) => a > 1 || b > 1 || c > 1);
      assert.equal(scales.length, 1, `expected one grain scale vec3, got ${JSON.stringify(scales)}`);
      return scales[0];
    };
    const meshes = meshesOf(gfx);
    const post = meshes.find(m => m.geometry instanceof THREE.BoxGeometry
      && (m.geometry.parameters as { width: number; height: number }).height > 2);
    assert.ok(post, "found timber post mesh");
    const [px, py, pz] = noiseScale(buildShaders("WGSL", post!).fragmentShader);
    assert.ok(px > py && pz > py, `post grain scale should be higher across (${px}, ${pz}) than along (${py})`);

    const board = meshes.find(m => m.geometry instanceof THREE.ExtrudeGeometry);
    assert.ok(board, "found finger board mesh");
    const boardMats = Array.isArray(board!.material) ? board!.material : [board!.material];
    assert.equal(boardMats.length, 2);
    for (const [idx, mat] of boardMats.entries()) {
      const probeMesh = new THREE.Mesh(board!.geometry, mat);
      const [bx, by, bz] = noiseScale(buildShaders("WGSL", probeMesh).fragmentShader);
      assert.ok(by > bx && by > bz, `board material ${idx} keeps horizontal grain (${bx}, ${by}, ${bz})`);
    }
  });
});

test("transitEnamel canvas calls draw no ink rule outside the inset border", { timeout: 30_000 }, async t => {
  const { TPX } = await import("../src/gfxFace.ts");
  const rects: { style: string; x: number; y: number; w: number; h: number; W: number; H: number }[] = [];
  const previous = globalThis.document;
  const baseDoc = signCanvasDoc();
  Object.assign(globalThis, {
    document: {
      ...baseDoc,
      createElement: () => {
        const c = baseDoc.createElement();
        const orig = c.getContext;
        c.getContext = () => {
          const ctx = orig();
          ctx.fillRect = function (x: number, y: number, w: number, h: number) {
            rects.push({ style: this.fillStyle, x, y, w, h, W: c.width, H: c.height });
          };
          return ctx;
        };
        return c;
      },
    },
  });
  try {
    const { gfx } = await buildPylons([pylonItem("transitEnamel")], t);
    gfx.update(6);
    const inset = Math.round(0.035 * TPX);
    const inkStyle = "rgb(242,239,232)"; // #f2efe8 in signCfg
    const inkRules = rects.filter(r => r.style === inkStyle);
    assert.ok(inkRules.length >= 5, `expected rule under color band plus 4 border sides, got ${inkRules.length}`);
    for (const r of inkRules) {
      assert.ok(r.x >= inset && r.x + r.w <= r.W - inset,
        `ink rule [${r.x}..${r.x + r.w}] extends outside inset [${inset}..${r.W - inset}]`);
      assert.ok(r.y >= inset && r.y + r.h <= r.H - inset,
        `ink rule y [${r.y}..${r.y + r.h}] extends outside inset [${inset}..${r.H - inset}]`);
    }
  } finally {
    Object.assign(globalThis, { document: previous });
  }
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every pylon design builds to ${language}`, { timeout: 180_000 }, async t => {
    await withSignDoc(async () => {
      const { gfx } = await buildPylons(pylonDesigns.map(design => pylonItem(design, { name: design })), t, { fit: true });
      gfx.update(6);
      const seen = new Set<unknown>();
      for (const root of gfx.objects) root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), "fitted");
          const { fragmentShader, vertexShader } = buildShaders(language, o);
          assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
        }
      });
      assert.ok(seen.size > 15, `${seen.size} materials`);
    });
  });
}

test("an unknown design, arrows longer than the lines or a bad setting names the pylon and fails", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ design: "obelisk" }, /graphic "totem": no design "obelisk" for pylon; try: transitEnamel, parkTimber, glassSteel, digital/],
      [{ arrows: ["left", "up", "right", "none"] }, /graphic "totem" \(pylon\): arrows has 4 entries for 3 lines/],
      [{ arrows: ["sideways"] }, /graphic "totem" \(pylon\): arrows\[0\] must be one of left, right, up, none/],
      [{ lines: [] }, /graphic "totem" \(pylon\): needs at least one line of words/],
      [{ h: 9 }, /graphic "totem" \(pylon\): h must be between 1 and 6 m/],
      [{ cap: 2 }, /graphic "totem" \(pylon\): cap must be between 0\.05 and 0\.6 m/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...basePylon, ...change } as PylonItem])), message);
    }
    const bare = { e: sceneEngine(), cfg: signCfg([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [1, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makePylon>[0];
    assert.throws(() => makePylon(bare, pylonItem("digital")), /graphic "totem" \(pylon\) requires scan fitting/);
    // on WebGL2 a pylon is refused with plan 1's text
    const e = sceneEngine();
    Object.assign(e, { gpu: { backend: "webgl2" } });
    await assert.rejects(buildGfx(e, signCfg([basePylon])), { message: 'graphic "totem" (pylon) needs WebGPU; this browser fell back to WebGL2' });
  });
});

test("a pylon design with a new treatment changes its material or state, and an empty list changes nothing", { timeout: 400_000 }, async t => {
  const treatments = ["grime", "rust", "frost", "snowCap", "drained", "neglected", "pristine"] as const;
  const lit = ["flicker", "deadBulbs"] as const;
  const signature = async (item: PylonItem, theme?: string) => {
    const { e, gfx } = await buildPylons([item], t, { theme });
    gfx.update(6);
    const shaders = new Map<unknown, string>();
    for (const mesh of meshesOf(gfx)) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (!shaders.has(material)) shaders.set(material, buildShaders("WGSL", mesh).fragmentShader);
    }
    const glows = [...shaders.keys()].map(m => (m as { userData: { screenGlow?: { value: number } } }).userData.screenGlow?.value);
    const lights = (e.pieceLights?.slots ?? []).map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()]);
    return createHash("sha256").update([...shaders.values()].join("\n")).update(JSON.stringify([snapshotOf(gfx), lights, glows])).digest("hex");
  };
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    for (const design of pylonDesigns) {
      const none = await signature(pylonItem(design, { treat: [], seed: 31 }));
      assert.equal(await signature(pylonItem(design, { treat: [], seed: 31 })), none, `${design}: repeatable`);
      assert.notEqual(await signature(pylonItem(design, { seed: 31 }), "horror"), none, `${design}: the theme does act`);
      assert.equal(await signature(pylonItem(design, { treat: [], seed: 31 }), "horror"), none, `${design}: [] changes nothing`);
      for (const treatment of design === "digital" ? [...treatments, ...lit] : treatments) {
        assert.notEqual(await signature(pylonItem(design, { treat: [treatment], seed: 31 })), none, `${design} ${treatment}`);
      }
    }
  });
});

test("a neglected pylon leans between 1 and 2 degrees about its foot, seeded; the others stand true", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    for (const design of pylonDesigns) {
      const tilt = async (more: Partial<PylonItem>) => {
        const { gfx } = await buildPylons([pylonItem(design, more)], t);
        gfx.update(6);
        gfx.objects[0].updateMatrixWorld(true);
        const up = new THREE.Vector3(0, 1, 0).transformDirection(gfx.objects[0].children[0].matrixWorld);
        return Math.acos(Math.min(1, up.y)) * 180 / Math.PI;
      };
      assert.ok(await tilt({ treat: [] }) < 1e-6, `${design}: true`);
      const lean = await tilt({ treat: ["neglected"], seed: 3 });
      assert.ok(lean >= 1 - 1e-6 && lean <= 2 + 1e-6, `${design}: ${lean}`);
      assert.equal(await tilt({ treat: ["neglected"], seed: 3 }), lean);
      assert.notEqual(await tilt({ treat: ["neglected"], seed: 4 }), lean);
      // the lean sinks a corner of the foot into the ground, and every material of it is masked at the ground to cut that away
      const item = pylonItem(design, { treat: ["neglected"], seed: 3 });
      const { gfx } = await buildPylons([item], t);
      gfx.update(6);
      const ground = world(item.at.u, item.at.v, item.ground)[1];
      assert.ok(boxOf(gfx).min.y < ground - 1e-4, `${design}: no corner sunk`);
      for (const mesh of meshesOf(gfx)) for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        assert.ok((material as InstanceType<typeof THREE.MeshBasicNodeMaterial>).maskNode, `${design}: unmasked material on a leaning pylon`);
      }
    }
  });
});

test("digital pixel rows go dead (12 % of 24 bands, seeded) and dim the light; flicker moves it", { timeout: 60_000 }, async t => {
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const radiance = async (item: PylonItem, at: number) => {
      const built = await buildPylons([item], t);
      built.gfx.update(at);
      return built.e.pieceLights!.slots[0].radiance.value.length();
    };
    const dead = () => Number(/, (\d+) dead/.exec(String(log.mock.calls.map(c => c.arguments[0]).filter(l => String(l).startsWith("gfx-metrics")).at(-1)))?.[1]);
    const live = await radiance(pylonItem("digital", { treat: [] }), 6);
    assert.equal(dead(), 0);
    const dim = await radiance(pylonItem("digital", { treat: ["deadBulbs"] }), 6);
    assert.equal(dead(), Math.round(0.12 * 24));
    assert.ok(dim < live * 0.98 && dim > live * 0.8, `${dim} of ${live}`);
    const lengths = [];
    for (const at of [6, 6.013, 6.041, 6.09]) lengths.push(await radiance(pylonItem("digital", { treat: ["flicker"] }), at));
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.02 * lengths[0], lengths.join());
    // the screen's own picture flickers with the light through the flicker treatment alone (the next test): its glow
    // uniform stays at 1, flickering or not
    const glowAt = async (treat: PylonItem["treat"], at: number) => {
      const { gfx } = await buildPylons([pylonItem("digital", { treat })], t);
      gfx.update(at);
      for (const mesh of meshesOf(gfx)) for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const glow = material.userData.screenGlow as { value: number } | undefined;
        if (glow) return glow.value;
      }
      throw new Error("no screen");
    };
    for (const at of [6, 6.013, 6.041, 6.09]) assert.equal(await glowAt(["flicker"], at), 1, `${at} s`);
    for (const at of [6, 6.013, 6.041]) assert.equal(await glowAt([], at), 1);
  });
});

test("a flickering digital pylon's picture and its light dip by one factor at film time, the flicker's lowest point too", { timeout: 60_000 }, async t => {
  const { flickerGain, flickerPhase } = await import("../src/gfxTreat.ts");
  const phase = flickerPhase(9);
  // The flicker's lowest point from 6 to 16 s, to a tenth of a millisecond: about 0.24.
  let low = 6;
  for (let time = 6; time < 16; time += 1e-4) if (flickerGain(time, phase) < flickerGain(low, phase)) low = time;
  assert.ok(flickerGain(low, phase) < 0.25, `${flickerGain(low, phase)}`);
  await withSignDoc(async () => {
    const log = t.mock.method(console, "log", () => {});
    const at = async (treat: PylonItem["treat"], time: number) => {
      const { e, gfx } = await buildPylons([pylonItem("digital", { treat, seed: 9, t0: 1.7 })], t);
      gfx.update(time);
      const mesh = meshesOf(gfx).find(m => (m.material as InstanceType<typeof THREE.Material>).userData.screenGlow)!;
      const glass = mesh.material as InstanceType<typeof THREE.Material>;
      // the flicker treatment's factor in the glass's shader: sin(clock * 31 + phase) * sin(clock * 13 + phase)
      const flickers = buildShaders("WGSL", mesh).fragmentShader.match(/ \* 31\.0 \) \+ /g)?.length ?? 0;
      return { glow: (glass.userData.screenGlow as { value: number }).value, clock: fitSurfaces.get(glass)!.clock.value,
        flickers, light: e.pieceLights!.slots[0].radiance.value.length() };
    };
    for (const time of [low, 6, 6.041, 7.3]) {
      const flicker = await at(["flicker"], time), steady = await at([], time);
      const light = flicker.light / steady.light;
      assert.ok(Math.abs(light - flickerGain(time, phase)) < 1e-6, `${time} s: the light at ${light}`);
      // The glass's emission is its picture times the glow uniform times the treatment's flicker, which the shader takes
      // once, at the material's clock (film time) in the light's phase: the picture dips by glow x gain, the light by gain.
      assert.equal(flicker.flickers, 1);
      assert.equal(steady.flickers, 0);
      assert.equal(flicker.clock, time);
      const picture = flicker.glow * flickerGain(flicker.clock, phase);
      assert.ok(Math.abs(picture - light) < 1e-6, `${time} s: the picture at ${picture}, the light at ${light}`);
      assert.equal(steady.glow, 1);
    }
    log.mock.restore();
  });
});

test("PlayCanvas refuses every pylon design before writing, Radix takes them", { timeout: 10_000 }, () => {
  for (const design of pylonDesigns) {
    assert.match(engineRefusal("playcanvas", "pylon", design, false)!, /PlayCanvas cannot draw pylon \(.+\) with fitting\. Use Radix in Remotion or HyperFrames\./);
    assert.equal(engineRefusal("remotion", "pylon", design, false), null);
    assert.equal(engineRefusal("hyperframes", "pylon", design, false), null);
  }
  assert.match(engineRefusal("playcanvas", "pylon", undefined, false)!, /PlayCanvas cannot draw pylon/);
});

// ------------------------------------------------------------------------------------ wear on every kind and design
/** Parts that get no plate wear by design: their uv wraps a curved surface (gfxWear.ts), or they are swept tubes. */
const ROUND = /^(Tube|Sphere|Cylinder|Lathe|Torus|Cone|Capsule|Circle)Geometry$/;
const roundPart = (mesh: InstanceType<typeof THREE.Mesh>) => ROUND.test(mesh.geometry.type)
  || !!mesh.geometry.getAttribute("neonLit") // a neon tube or LED flex, swept along its path
  || mesh.name === "cage"; // a caged bulb's wire guard: tubes and rings in one geometry

test("under grime every kind and design keeps wear on every flat part; only round parts go without", { timeout: 120_000 }, async t => {
  const { gateWear } = await import("../src/gfxTreat.ts");
  const log = t.mock.method(console, "log", () => {});
  const title = { kind: "title", name: "west", t0: 1, at: { u: 1, v: 0 }, faceToward: { u: 0, v: 5 }, base: 0, lines: ["West"], cap: 0.6 } as GfxItem;
  const dimension = { kind: "dimension", name: "clear", t0: 1, at: { u: 1, v: 0 }, faceToward: { u: 0, v: 5 }, ground: 0, top: 3,
    caption: "Clear height" } as GfxItem;
  // piece: [meshes that keep wear, meshes]. Every flat part keeps it (plates, boxes, cases, letters, extruded outlines);
  // the rest are the round parts named here, which would get a seam-shaped wear (gfxWear.ts). Bolts, rods and bulbs
  // are many small meshes, so a share by count is low where they are; the plates are what the eye reads.
  const expected: [string, GfxItem, Record<string, unknown>, number, number][] = [
    ["sign classic", fittedSign("classic"), { fit: true }, 4, 4],
    ["sign lightbox", fittedSign("lightbox"), { fit: true }, 8, 10], // two rods
    ["sign enamel", fittedSign("enamel"), { fit: true }, 1, 5], // the plate; two eyelets and two chains
    ["label classic", fittedLabel("classic"), { fit: true }, 2, 3], // the pin's head
    ["label callout", fittedLabel("callout"), { fit: true }, 1, 4], // the plate; its leader, dot and halo
    ["label placard", fittedLabel("placard"), { fit: true }, 2, 4], // its post and the post's flange
    ["ticker classic", fittedTicker("classic"), { fit: true }, 6, 6],
    ["ticker fullColor", fittedTicker("fullColor"), { fit: true }, 14, 14],
    ["ticker newsCrawl", fittedTicker("newsCrawl"), { fit: true }, 8, 11], // three cables
    ["title", title, { fit: true }, 5, 5], ["dimension", dimension, { fit: true }, 8, 8],
    ["arrow foldedMetal", { ...arrow, design: "foldedMetal" }, {}, 4, 8], // both folds' skin and enamel; four rivets
    ["arrow lightTube", { ...arrow, design: "lightTube" }, {}, 1, 17], // the bridge; seven glass tubes, their haze, two collars
    ["arrow chevronEdge", { ...arrow, design: "chevronEdge" }, {}, 4, 4],
    ["neon glassTube", neonItem("glassTube"), {}, 7, 13], // tubes, rubber collars, supports and clips
    ["neon ledFlex", neonItem("ledFlex"), {}, 7, 13], // the flex, the bolts and their heads, rubber feeds
    ["neon bareTube", neonItem("bareTube"), {}, 3, 13], // tubes, wires, knockouts, boots, supports and clips
    ["marquee theater", marqueeItem("theater"), {}, 6, 10], // each bulb's socket, filament, glass and halo
    ["marquee carnival", marqueeItem("carnival"), {}, 7, 11],
    ["marquee cagedIndustrial", marqueeItem("cagedIndustrial"), {}, 4, 9], // and its wire cage
    ["blade enamelShop", bladeItem("enamelShop"), {}, 6, 21], // the scrolled bracket's bars, scrolls, rings and pins
    ["blade lightbox", bladeItem("lightbox"), {}, 14, 21], // the bar and its pins
    ["blade wroughtIron", bladeItem("wroughtIron"), {}, 12, 24], // the swinging bar, scrolls and rings
    ["blade edgeLit", bladeItem("edgeLit"), {}, 10, 21], // the standoff rods
    ["board flipDot", boardItem("flipDot"), {}, 3, 6], ["hung board flipDot", hungBoard("flipDot"), {}, 3, 7], // dots, cups, bolts or rods
    ["board splitFlap", boardItem("splitFlap"), {}, 7, 9], ["hung board splitFlap", hungBoard("splitFlap"), {}, 7, 10],
    ["board discWall", boardItem("discWall"), {}, 3, 6], ["hung board discWall", hungBoard("discWall"), {}, 3, 7],
    ["pylon transitEnamel", pylonItem("transitEnamel"), {}, 4, 12], // eight bolt heads
    ["pylon parkTimber", pylonItem("parkTimber"), {}, 6, 13], // six bolt heads; the pyramid cap is a four-sided cone
    ["pylon glassSteel", pylonItem("glassSteel"), {}, 7, 19], // eight bolt heads and four studs
    ["pylon digital", pylonItem("digital"), {}, 9, 9],
  ];
  await withSignDoc(async () => {
    for (const [label, item, more, keep, all] of expected) {
      const { gfx } = await buildSigns([{ ...item, treat: ["grime"] } as SignItem], t, more);
      const { open, shut } = gateWear(gfx.objects); // asked again after the build: what it kept and what it shut
      assert.deepEqual(shut.filter(mesh => !roundPart(mesh)).map(mesh => mesh.geometry.type), [], `${label}: only round parts lose wear`);
      assert.deepEqual([open.length, open.length + shut.length], [keep, all],
        `${label}: ${open.length} of ${open.length + shut.length} meshes keep wear, ${keep} of ${all} expected`);
      // the meshes that kept it still wear the worn material; the shut ones wear its twin without wear
      for (const mesh of open) assert.ok([mesh.material].flat().some(material => material.userData.wearGate === 1), label);
      for (const mesh of shut) for (const material of [mesh.material].flat()) assert.notEqual(material.userData.wearGate, 1, label);
      // no treatment: nothing worn, nothing to keep or shut, no material swapped
      const { gfx: plain } = await buildSigns([{ ...item, treat: [] } as SignItem], t, more);
      assert.deepEqual(gateWear(plain.objects), { open: [], shut: [] }, `${label} with treat []`);
    }
  });
  log.mock.restore();
});

test("the other sign, blade and pylon designs keep their geometry and fitted shaders", { timeout: 60_000 }, async t => {
  // Fingerprints of the settled pieces on 3e262d3, including their generated WGSL.
  const siblings: [GfxItem, string, "f32"?][] = [
    [fittedSign("enamel"), "102c4bc6fd9d8ef6b5e0f40a926c79434b9a34c83e6608cb017f3f100cff8381"],
    [baseBlade, "96d14b7169d40e6cc73065e1eeea6c2e085d71f4765bee802bb4c9d147b49a26"],
    [bladeItem("wroughtIron"), "813793771671f37aa09960b85d73db24c4a810c2fb021308101043924caaa670"],
    [bladeItem("edgeLit"), "272f0d12e7a45b48f086cb5dca4f6a2ca305becc3a3aa714eea21f4359bfb04a"],
    [basePylon, "6a08d376e267506f9dd4176955478bbaff672cf6576688ec2d50f7763f07810a"],
    // parkTimber post grain switched from [4, 38, 4] to [38, 4, 38]; glassSteel and digital are unchanged.
    [pylonItem("parkTimber"), "559a472622a613f11e44aa5a0032c1662eb48524b459605b6e2893f7a343b8ef"],
    [pylonItem("glassSteel"), "a9dfbe731c6a06ae09abba53e73dbb83c57320457155d5b434ab783667f3b171"],
    [pylonItem("digital"), "50a8b8e93a1835ad7aa2deac2b96e5673f5a1125ef7d3f624dfdbf56392f921e", "f32"], // its lamp colors go through the sRGB curve
  ];
  await withSignDoc(async () => {
    for (const [item, hash, precision] of siblings) {
      const e = sceneEngine();
      const gfx = await buildGfx(e, signCfg([item]));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      assert.equal(fingerprint(gfx, [6], precision ?? true), hash, item.design ?? item.kind);
    }
  });
});

test("selflit off extinguishes only the named piece and preserves its geometry at the same film time", { timeout: 60_000 }, async t => {
  const items: GfxItem[] = [fittedSign("lightbox"), bladeItem("lightbox"), pylonItem("digital"),
    { ...arrow, design: "lightTube" }, { ...samplePaint(), design: "lightStrip" }, fittedLabel("callout"),
    neonItem("ledFlex"), bladeItem("edgeLit"), marqueeItem("theater"), fittedTicker("fullColor"), fittedTicker("newsCrawl")];
  await withSignDoc(async () => {
    for (const item of items) {
      const modes = [];
      for (const off of [false, true]) {
        const e = sceneEngine();
        if (off) e.debugUnlitPiece = item.name;
        const gfx = await buildGfx(e, signCfg([item, fittedSign("lightbox", { name: "neighbor" })]));
        t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
        gfx.update(6);
        assert.ok(gfx.objects.every(o => o.visible), item.kind);
        const meshes = meshesOf({ objects: [gfx.objects[0]] });
        const materials = meshes.flatMap(m => Array.isArray(m.material) ? m.material : [m.material]);
        const emitting = materials.filter(m => {
          const emission = fitSurfaces.get(m)?.emission as { value?: { length(): number } } | undefined;
          return emission && emission.value?.length() !== 0;
        });
        assert.equal(emitting.length > 0, !off, item.design);
        assert.ok(materials.some(m => !m.transparent && m.visible), "hardware remains visible");
        if (item.design === "lightbox" || item.design === "digital") {
          assert.ok(materials.filter(m => m.transparent).every(m => m.visible === !off), "edge glow follows the lamp");
        }
        assert.equal(e.pieceLights!.slots[0].radiance.value.length() > 0, !off, item.design);
        modes.push([snapshotOf(gfx), e.pieceLights!.slots[1].radiance.value.toArray()]);
      }
      assert.deepEqual(modes[0], modes[1], item.design);
    }
  });
});

const samplePixel = (pixel: readonly number[], y = 0) => (node: TestNode, channel: number) => {
  if (node.value instanceof THREE.Texture) return pixel[channel];
  if (node === TSL.positionLocal) return channel === 1 ? y : 0;
  if (node.method === "fwidth") return 1; // distant pixels cover one display sample
  return undefined;
};

const emittedLuma = (emission: TestNode, pixel: readonly number[], y = 0) =>
  [0.2126, 0.7152, 0.0722].reduce((sum, weight, ch) => sum + weight * evaluate(emission, ch, samplePixel(pixel, y)), 0);

test("the lamp alone makes a lightbox print brighter than the frame under the same probe", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    // A uniform gray environment. Every channel reflected by the metal frame is at most the probe value.
    const room = 0.52;
    for (const item of [fittedSign("lightbox"), bladeItem("lightbox")]) {
      const e = sceneEngine();
      const gfx = await buildGfx(e, signCfg([item]));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      gfx.update(6);
      const faces = meshesOf(gfx).filter(m => m.geometry.type === "PlaneGeometry" && !Array.isArray(m.material) && !m.material.transparent);
      assert.equal(faces.length, item.kind === "blade" ? 2 : 1);
      for (const mesh of faces) {
        const surface = fitSurfaces.get(mesh.material as InstanceType<typeof THREE.Material>)!;
        const luminance = (pixel: readonly number[]) => emittedLuma(surface.emission as TestNode, pixel);
        assert.ok(luminance(FACE_WHITE) > room, item.kind);
        assert.ok(luminance([1, 1, 1]) > 10 * luminance([0.05, 0.05, 0.05]), "letter contrast");
      }
    }
  });
});

test("digital pylon type and running chevrons clear 3:1 against their field after the camera shoulder", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    let field = "", type = "";
    const strokes: string[] = [];
    // Capture the colors the pylon actually paints onto its screen texture.
    t.mock.method(document, "createElement", () => {
      const canvas = signCanvasDoc().createElement();
      const ctx = { ...canvas.getContext(), strokeStyle: "",
        fillRect(_x: number, _y: number, w: number, h: number) {
          if (w === canvas.width && h === canvas.height) field = this.fillStyle;
        },
        fillText() { type = this.fillStyle; }, stroke() { strokes.push(this.strokeStyle); },
      };
      return Object.assign(canvas, { getContext: () => ctx });
    });
    const white = { level: 0.85, at: [1, 0, 2], normal: [0, 1, 0] };
    const { place, colors } = litCfg([], white);
    for (const color of [undefined, "#ffa624"]) {
      const { e } = litEngine(() => white.level);
      Object.assign(e.renderer, { getMaxAnisotropy: () => 8 });
      const item = pylonItem("digital", { color, t0: 4, lines: ["Uptown"], arrows: ["up"] });
      const gfx = await buildGfx(e, signCfg([item], { place, colors: { ...colors, accent: "#8FA3B8" } }));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      const screen = meshesOf(gfx).find(m => !Array.isArray(m.material) && m.material.userData.screenGlow)!;
      const surface = fitSurfaces.get(screen.material as InstanceType<typeof THREE.Material>)!;
      const rgb = (css: string) => {
        assert.match(css, /^rgb\(\d+,\d+,\d+\)$/);
        return css.match(/\d+/g)!.map(v => Number(v) / 255);
      };
      // Flat central pixel, neutral white balance. Allow 0.05 stored units for the glass's diffuse and reflection.
      for (const gain of [1, 2]) {
        const linear = toLinear(surface.emission.add(0.05)).mul(gain);
        const exposed = TSL.vec3(shoulder(linear.r), shoulder(linear.g), shoulder(linear.b));
        const sample = (pixel: number[]) => [0, 1, 2].map(ch => evaluate(exposed as TestNode, ch, samplePixel(pixel)));
        const luma = (rgb: number[]) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        let typeContrast = 0, lowestChevron = Infinity;
        // Note 8's still, then the exact low point of each of the three phase-shifted chevrons.
        const trough = item.t0 + PYLON_SETTLE + PYLON_PULSE / 2;
        for (const time of [9.9, trough, trough + PYLON_PULSE / 3, trough + 2 * PYLON_PULSE / 3]) {
          strokes.length = 0;
          gfx.update(time);
          assert.equal(strokes.length, 3);
          const fieldPixel = rgb(field), typePixel = rgb(type);
          const fraction = Math.max(...fieldPixel) / Math.max(...typePixel);
          assert.ok(fraction >= 0.25 && fraction <= 0.35, `field peak is ${fraction} of type`);
          const bg = sample(fieldPixel);
          assert.ok(color ? bg[0] > bg[2] : bg[2] > bg[1] && bg[1] > bg[0] && bg[2] < 0.88, "field hue and headroom");
          const fieldLuma = luma(bg);
          typeContrast = luma(sample(typePixel)) / fieldLuma;
          lowestChevron = Math.min(lowestChevron, ...strokes.map(ink => luma(sample(rgb(ink))) / fieldLuma));
          assert.ok(Math.min(typeContrast, lowestChevron) >= 3, `${color ?? "default"} at ${gain}x: type ${typeContrast}, chevrons ${lowestChevron}`);
        }
        t.diagnostic(`${color ?? "default blue"} at ${gain}x exposure: type ${typeContrast.toFixed(2)}:1, dimmest sampled chevron ${lowestChevron.toFixed(2)}:1`);
      }
    }
  });
});

test("choosing the default digital blue preserves spill power, while a darker blue dims it", { timeout: 10_000 }, async t => {
  await withSignDoc(async () => {
    const powers = [];
    for (const color of [undefined, "#5fa1db", "#101b24"]) {
      const { gfx, e } = await buildPylons([pylonItem("digital", { color })], t);
      gfx.update(9.9);
      powers.push(e.pieceLights!.slots[0].radiance.value.length());
    }
    const [standard, chosen, dark] = powers;
    assert.ok(standard > 0 && Math.abs(chosen / standard - 1) < 0.01);
    assert.ok(dark > 0 && dark < chosen / 2);
  });
});

test("a horror diffuser shows a dead band and a flickering band at reproducible film times", { timeout: 30_000 }, async t => {
  await withSignDoc(async () => {
    const { gfx } = await buildSigns([fittedSign("lightbox")], t, { theme: "horror" });
    const face = meshesOf(gfx).find(m => m.geometry.type === "PlaneGeometry" && !Array.isArray(m.material) && !m.material.transparent)!;
    const emission = fitSurfaces.get(face.material as InstanceType<typeof THREE.Material>)!.emission as TestNode;
    const height = (face.geometry as InstanceType<typeof THREE.PlaneGeometry>).parameters.height;
    const rowsAt = (time: number) => {
      gfx.update(time);
      return Array.from({ length: 5 }, (_, i) => emittedLuma(emission, FACE_WHITE, height * ((i + 0.5) / 5 - 0.5)));
    };
    const first = rowsAt(6);
    const samples = Array.from({ length: 30 }, (_, f) => rowsAt(6 + f / 30));
    const peaks = first.map((_, i) => Math.max(...samples.map(rows => rows[i])));
    assert.ok(Math.min(...peaks) < 0.5 * Math.max(...peaks), "one tube stays dark");
    const dips = peaks.map((peak, i) => peak - Math.min(...samples.map(rows => rows[i])));
    assert.ok(Math.max(...dips) > 0.25, "a live tube visibly dips");
    rowsAt(9);
    rowsAt(2);
    assert.deepEqual(rowsAt(6), first);
  });
});

test("lightboxes and digital screens honor the lamp color in the edge glow and on the scan", { timeout: 30_000 }, async t => {
  const { spillTint } = await import("../src/lightBudget.ts");
  const color = "#387da2", rgb = [56, 125, 162].map(v => v / 255);
  await withSignDoc(async () => {
    for (const item of [fittedSign("lightbox", { color }), bladeItem("lightbox", { color }), pylonItem("digital", { color })]) {
      const e = sceneEngine();
      const gfx = await buildGfx(e, signCfg([item]));
      t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
      gfx.update(6);
      const halo = meshesOf(gfx).find(m => m.layers.isEnabled(GFX_SEE_THROUGH_LAYER))!;
      const mat = halo.material as InstanceType<typeof THREE.MeshBasicNodeMaterial>;
      assert.equal(mat.blending, THREE.AdditiveBlending);
      const emission = fitSurfaces.get(mat)!.emission as unknown as { value: InstanceType<typeof THREE.Vector3> };
      assert.ok(emission.value.clone().normalize().distanceTo(new THREE.Vector3(...rgb).normalize()) < 1e-6);
      const spill = e.pieceLights!.slots[0].radiance.value.clone().normalize();
      assert.ok(spill.distanceTo(new THREE.Vector3(...spillTint(rgb)).normalize()) < 1e-6);
      await assert.rejects(buildGfx(sceneEngine(), signCfg([{ ...item, color: "invalid" }])), new RegExp(item.name));
    }
  });
});

// ------------------------------------------------------------------------------------ horror on lit and classic signs
test("under horror a lightbox stays lit: one tube flickers, one is dead, and its light never falls below 60 % of full", { timeout: 60_000 }, async t => {
  // round 4: the whole box dimmed with the flicker to a dead grey slab (self-lit area 0 px)
  await withSignDoc(async () => {
    t.mock.method(console, "log", () => {});
    const { e, gfx } = await buildSigns([fittedSign("lightbox")], t, { theme: "horror" });
    const { e: e0, gfx: full } = await buildSigns([fittedSign("lightbox", { treat: [] })], t);
    full.update(6);
    const live = e0.pieceLights!.slots[0].radiance.value.length();
    const lengths: number[] = [];
    for (let f = 0; f < 60; f++) {
      gfx.update(6 + f / 30);
      lengths.push(e.pieceLights!.slots[0].radiance.value.length());
    }
    assert.ok(Math.min(...lengths) >= 0.6 * live, `${Math.min(...lengths) / live}`);
    assert.ok(Math.max(...lengths) <= 0.85 * live, `one tube is dead: ${Math.max(...lengths) / live}`);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.05 * live, "it flickers");
  });
});

test("under a wear theme the classic plate drawn without fitting multiplies the wear field onto its face", { timeout: 60_000 }, async t => {
  // round 4: the classic sign's horror sheet was byte-identical to the plain one
  const drawn = async (more: Record<string, unknown>, treat?: SignItem["treat"]) => {
    const log: string[] = [];
    const doc = signCanvasDoc();
    const make = doc.createElement;
    const spy = { ...doc, createElement: () => {
      const canvas = make() as ReturnType<typeof make> & { worn?: boolean };
      const get = canvas.getContext;
      canvas.getContext = () => {
        const g = get() as Record<string, unknown>;
        return Object.assign(g, {
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h), width: w, height: h }),
          putImageData() { canvas.worn = true; },
          drawImage(image: { worn?: boolean }) { log.push(`${g.globalCompositeOperation ?? "source-over"} ${image?.worn ? "wear" : "-"}`); },
        }) as never;
      };
      return canvas;
    } };
    const previous = globalThis.document;
    Object.assign(globalThis, { document: spy });
    try {
      const { gfx } = await buildSigns([fittedSign("classic", treat ? { treat } : {})], t, more);
      gfx.update(6);
    } finally { Object.assign(globalThis, { document: previous }); }
    return log.filter(line => line.endsWith("wear"));
  };
  assert.deepEqual(await drawn({ theme: "horror" }), ["multiply wear"]);
  assert.deepEqual(await drawn({}, ["rust"]), ["multiply wear"]);
  assert.deepEqual(await drawn({ theme: "abandoned" }), ["multiply wear"]);
  assert.deepEqual(await drawn({}), [], "plain: nothing");
  assert.deepEqual(await drawn({ theme: "festive" }), [], "nothing that wears");
  assert.deepEqual(await drawn({ theme: "horror", fit: true }), [], "fitted, its materials wear in the shader");
});

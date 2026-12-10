import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { GfxConfig, ScreenItem } from "../src/gfxPlan.ts";

const review = new URL("../../review/package.json", import.meta.url).href;
const coreSrcUrl = new URL("../src/", import.meta.url).href;
const stubJson: Record<string, string> = {
  "stub:scene.json": JSON.stringify({ scale: 1, flipX: false, rot: [0, 0, 0], floor: 0, room: { C: [0, 0], A: [1, 0], N: [0, 1] } }),
  "stub:floor.json": JSON.stringify({ res: 0.05, x0: 0, z0: 0, nx: 0, nz: 0, h: [] }),
  "stub:floors.json": "[]",
  "stub:afdepth.json": '{"depth":[]}',
};
const hook = registerHooks({
  resolve(name, context, next) {
    if (/^(three(\/|$)|@sparkjsdev\/radix)/.test(name)) return next(name, { ...context, parentURL: review });
    if (context.parentURL?.startsWith(coreSrcUrl)) {
      if (name === "./scene.json") return { url: "stub:scene.json", shortCircuit: true };
      if (name === "./generated/floor.json") return { url: "stub:floor.json", shortCircuit: true };
      if (name === "./generated/floors.json") return { url: "stub:floors.json", shortCircuit: true };
      if (name === "./generated/afdepth.json") return { url: "stub:afdepth.json", shortCircuit: true };
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url in stubJson) return { format: "json", source: stubJson[url], shortCircuit: true };
    return next(url, context);
  },
});
const THREE = await import("three/webgpu");
const { SplatCollection } = await import("@sparkjsdev/radix");
const { shaderHarness } = await import("./shaderBuilder.mts");
const { fitSurfaces } = await import("../src/fitLight.ts");
await import("../src/phone.ts"); // Register the phone's projection.
const { buildGfx } = await import("../src/gfx.ts");
const { designOf, designsOf, itemNeedsFit } = await import("../src/gfxDesign.ts");
const { faceOf, lightSpots, screenAxes, screenCenter, screenLightAt, settled, world } = await import("../src/gfxPlan.ts");
const plan = await import("../src/kinds/screenPlan.ts");
const { makeScreen } = await import("../src/kinds/screen.ts");
const { GFX_SEE_THROUGH_LAYER } = await import("../src/fitLayer.ts");
const { engineRefusal } = await import("../src/gfxAdd.ts");
const { deadMask, flickerGain, flickerPhase } = await import("../src/gfxTreat.ts");
const { resolveGfx } = await import("../src/gfxResolve.ts");
const { spillTint } = await import("../src/lightBudget.ts");
hook.deregister();

type Obj = InstanceType<typeof THREE.Object3D>;
type Built = { objects: Obj[]; update(t: number): void; prepare(t: number): Promise<void>; setVisible(v: boolean): void };
const designs = ["ledWall", "bezel", "crtStack"] as const;
const FPS = 30;
/** A clip's manifest: `count` frames at the film's rate, each frame's mean a color of its own. */
const manifest = (count: number, w = 1024, h = 576) => ({ fps: FPS, count, w, h,
  avg: Array.from({ length: count }, (_, i) => [0.05 + 0.9 * i / count, 0.3, 0.95 - 0.9 * i / count]) });
const clips: Record<string, ReturnType<typeof manifest>> = { clip: manifest(90), square: manifest(12, 512, 512), still: manifest(1, 800, 600) };

/** The page's fetch and createImageBitmap, serving each folder's manifest and recording the frames asked for. */
async function withFrames<T>(run: (asked: string[]) => Promise<T>) {
  const asked: string[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { fetch: g.fetch, createImageBitmap: g.createImageBitmap };
  g.fetch = async (u: string) => {
    const m = /^assets\/screens\/([\w-]+)\/(manifest\.json|\d{5}\.jpg)$/.exec(u);
    if (!m || !clips[m[1]]) return new Response("", { status: 404 });
    if (m[2] === "manifest.json") return new Response(JSON.stringify(clips[m[1]]));
    asked.push(u);
    return new Response(new Blob([u]));
  };
  g.createImageBitmap = async (blob: Blob) => ({ url: await blob.text(), width: 64, height: 36, close() {} });
  try { return await run(asked); } finally { Object.assign(g, saved); }
}

const sceneEngine = (more: Record<string, unknown> = {}) => {
  const { renderer } = shaderHarness("WGSL");
  renderer.render = () => {};
  renderer.clear = () => {};
  renderer.getContext = () => ({ finish() {} }) as WebGL2RenderingContext;
  Object.assign(renderer, { getMaxAnisotropy: () => 8 });
  return { renderer, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(),
    splats: Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY }),
    layers: [[]], gpu: { backend: "webgpu" }, fit: { depth: new THREE.Texture() },
    dof: { apertureTan: { value: 0 } }, clear: 0, fileUrl: (file: string) => `assets/${file}`, ...more } as unknown as Engine;
};
const cfgOf = (items: ScreenItem[], more: Record<string, unknown> = {}) => ({ items, light: { exposure: 1, wb: [1, 1, 1] as const },
  textured: false, fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" }, ...more }) as GfxConfig;
const base: ScreenItem = { kind: "screen", name: "wall", t0: 1, at: { u: 1, v: 2, y: 1.8 }, mount: "wall", normal: { u: 0, v: 1 }, w: 1.6, src: "clip" };
const screen = (design: string, more: Record<string, unknown> = {}) => ({ ...base, design, ...more }) as ScreenItem;
const hung = (design: string, more: Record<string, unknown> = {}) =>
  screen(design, { mount: "hang", normal: undefined, hangTo: 3.6, faceToward: { u: 1, v: 7 }, at: { u: 1, v: 2, y: 3.15 }, ...more });
const build = async (items: ScreenItem[], t: { after: (fn: () => void) => void }, more: Record<string, unknown> = {}) => {
  const e = sceneEngine();
  const gfx = await buildGfx(e, cfgOf(items, more)) as unknown as Built;
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
const at = async (gfx: Built, time: number) => { await gfx.prepare(time); gfx.update(time); };
const meshesOf = (gfx: { objects: Obj[] }) => {
  const meshes: InstanceType<typeof THREE.Mesh>[] = [];
  for (const root of gfx.objects) root.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o); });
  return meshes;
};
const shaderOf = (language: "WGSL" | "GLSL", mesh: InstanceType<typeof THREE.Mesh>, material?: InstanceType<typeof THREE.Material>) => {
  const { build: compile } = shaderHarness(language);
  const one = material ? new (mesh instanceof THREE.InstancedMesh ? THREE.InstancedMesh : THREE.Mesh)(mesh.geometry, material, 1 as never) : mesh;
  const built = compile(one, new THREE.PerspectiveCamera());
  return built.vertexShader + built.fragmentShader;
};
/** What moves in a screen: its parts' transforms, its own state (uniforms, the frame on its texture), and its light. */
const stateOf = (e: Engine, gfx: Built) => {
  for (const root of gfx.objects) root.updateMatrixWorld(true);
  return JSON.stringify([
    meshesOf(gfx).map(m => [m.visible, ...m.matrixWorld.elements.map(v => +v.toFixed(6))]),
    gfx.objects.map(root => root.userData.screen?.state()),
    e.pieceLights?.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray()]),
  ]);
};
const screenOf = (gfx: Built) => gfx.objects[0].userData.screen as {
  state(): { s: number; on: number; backlight: number; line: number; open: number; avg: number[]; frame?: string };
  alive: number; modules?: Uint8Array; rows?: Uint8Array; monitors?: number[];
};

test("a selflit off screen keeps its casing and playback geometry with no emission or spill", { timeout: 30_000 }, async t => {
  await withFrames(async () => {
    for (const design of designs) {
      const e = sceneEngine({ debugUnlitPiece: base.name });
      const gfx = await buildGfx(e, cfgOf([screen(design)]));
      t.after(() => { e.disposeGfxPieces?.(); for (const probe of e.probeTargets ?? []) probe.dispose(); });
      await gfx.prepare(6);
      gfx.update(6);
      assert.ok(gfx.objects[0].visible);
      assert.equal(e.pieceLights!.slots[0].radiance.value.length(), 0);
      const materials = meshesOf(gfx).flatMap(m => Array.isArray(m.material) ? m.material : [m.material]);
      assert.ok(materials.some(m => m.visible && !m.transparent), design);
      for (const mat of materials) {
        const emission = fitSurfaces.get(mat)!.emission as unknown as { value: InstanceType<typeof THREE.Vector3> };
        assert.equal(emission.value.length(), 0, design);
      }
    }
  });
});

test("every screen design draws with the scan's light, and the first is ledWall", { timeout: 10_000 }, () => {
  const cfg = { items: [] } as unknown as GfxConfig;
  assert.deepEqual(designsOf("screen").map(d => d.id), [...designs]);
  assert.equal(designOf(base).id, "ledWall");
  assert.equal(itemNeedsFit(cfg, base), true);
  for (const design of designs) assert.equal(itemNeedsFit(cfg, screen(design)), true, design);
});

test("a screen makes one piece light, reaching as far as its power, planned where its builder puts it (within 1 mm)", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    for (const design of designs) {
      for (const item of [screen(design), screen(design, { at: { u: -2, v: 1.5, y: 2.1 }, normal: { u: 0.6, v: -0.8 } }), hung(design),
        hung(design, { src: "square", ...(design === "crtStack" ? {} : { h: 0.7 }) })]) {
        const { e, gfx } = await build([item], t);
        assert.equal(e.pieceLights?.slots.length, 1, `${design} ${item.mount}`);
        await at(gfx, item.t0 + 3);
        const sphere = e.pieceLights!.slots[0].sphere.value;
        const [spot] = lightSpots(item, design);
        assert.equal(spot.name, item.name);
        assert.ok(Math.hypot(sphere.x - spot.at[0], sphere.y - spot.at[1], sphere.z - spot.at[2]) < 0.001, `${design}: ${sphere.toArray()} vs ${spot.at}`);
        assert.ok(sphere.w >= 0.6 && sphere.w <= 6, `its reach ${sphere.w}`);
        // a line light across its picture
        const span = e.pieceLights!.slots[0].span.value;
        assert.ok(span.length() > 0.1 && Math.abs(span.y) < 1e-12, `${design}: span ${span.toArray()}`);
        // 0.3 m in front of the middle of its face
        const c = screenCenter(item), { n } = screenAxes(item);
        assert.ok(Math.hypot(spot.at[0] - c[0] - 0.3 * n[0], spot.at[1] - c[1], spot.at[2] - c[2] - 0.3 * n[2]) < 1e-9);
        assert.deepEqual(screenLightAt(item), spot.at);
      }
    }
  });
});

test("the light is the clip's mean color at the frame shown: dark before tOn, then avg, held or looped, drained grey", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    const unit = (v: number[]) => { const l = Math.hypot(...v); return v.map(x => x / l); };
    const close = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i])) < 1e-4;
    for (const design of designs) {
      const item = screen(design, { treat: [] });
      const tOn = plan.screenOn(item);
      const { e, gfx } = await build([item], t);
      const radiance = async (time: number) => { await at(gfx, time); return e.pieceLights!.slots[0].radiance.value.toArray(); };
      assert.deepEqual(await radiance(0.5), [0, 0, 0], "before t0");
      assert.deepEqual(await radiance(item.t0 + 0.3), [0, 0, 0], "dark while it powers on");
      // the color of the frame on show, in linear light (spillTint)
      const tint = (c: number[]) => unit(spillTint(c));
      for (const k of [0, 1, 45, 89]) assert.ok(close(unit(await radiance(tOn + k / FPS)), tint(clips.clip.avg[k])), `${design} frame ${k}`);
      assert.ok(close(unit(await radiance(tOn + 200 / FPS)), tint(clips.clip.avg[89])), "it holds the last frame");
      const looped = await build([screen(design, { name: "loop", loop: true, treat: [] })], t);
      await at(looped.gfx, tOn + 100 / FPS);
      assert.ok(close(unit(looped.e.pieceLights!.slots[0].radiance.value.toArray()), tint(clips.clip.avg[10])), "it wraps with loop");
      const drained = await build([screen(design, { name: "drained", treat: ["drained"] })], t);
      await at(drained.gfx, tOn);
      const [r, g, b] = drained.e.pieceLights!.slots[0].radiance.value.toArray(), [r0, g0, b0] = await radiance(tOn);
      assert.ok((Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b) < (Math.max(r0, g0, b0) - Math.min(r0, g0, b0)) / Math.max(r0, g0, b0),
        "drained: less saturated");
    }
  });
});

test("a screen's state is a pure function of film time for every design and both mounts", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    const items = designs.flatMap(design => [screen(design, { name: `w-${design}` }), hung(design, { name: `h-${design}`, loop: true })]);
    for (const item of items) {
      const fresh = await build([item], t);
      await at(fresh.gfx, 6);
      const alone = stateOf(fresh.e, fresh.gfx);
      const seeked = await build([item], t);
      for (const time of [9, 2, 6]) await at(seeked.gfx, time);
      assert.equal(stateOf(seeked.e, seeked.gfx), alone, item.name);
      // film frame 132 after tOn of a 90-frame clip: the last held, or 42 looped
      assert.equal(screenOf(seeked.gfx).state().frame, `assets/screens/clip/000${item.loop ? 42 : 89}.jpg`);
      await at(seeked.gfx, 0.5);
      assert.ok(seeked.gfx.objects.every(root => !root.visible), "hidden before t0");
    }
  });
});

test("power-on: LED modules wake left to right, the backlight fades up from black, the CRTs open from a line; the clip starts at tOn", { timeout: 60_000 }, async t => {
  await withFrames(async asked => {
    t.mock.method(console, "log", () => {});
    const tOn = plan.screenOn(base);
    const led = await build([screen("ledWall")], t);
    await at(led.gfx, base.t0 + 0.05);
    const st = screenOf(led.gfx).state();
    assert.equal(st.on, 0);
    assert.ok(Math.abs(st.s - 0.05) < 1e-12);
    const span = plan.screenSpan(base, 9 / 16);
    const wake = (c: number, r: number) => screenOf(led.gfx).modules![4 * (r * span.cols + c) + 1] / 255 * plan.SCREEN_POWER_ON;
    for (let r = 0; r < span.rows; r++) for (let c = 0; c < span.cols; c++) {
      assert.ok(Math.abs(wake(c, r) - plan.ledWake(c, r, span.cols, (led.gfx.objects[0].userData.screen as { seed: number }).seed)) < 0.003, `module ${c},${r}`);
    }
    assert.ok(wake(span.cols - 1, 0) > wake(0, 0) + 0.3, "left to right");
    await at(led.gfx, tOn - 0.001);
    assert.equal(screenOf(led.gfx).state().on, 0, "dark until tOn");
    await at(led.gfx, tOn);
    assert.equal(screenOf(led.gfx).state().on, 1);
    assert.equal(asked.at(-1), "assets/screens/clip/00000.jpg", "frame 0 at tOn");
    const panel = await build([screen("bezel")], t);
    const backlight = async (time: number) => { await at(panel.gfx, time); return screenOf(panel.gfx).state().backlight; };
    assert.equal(await backlight(base.t0), 0, "from black");
    const mid = await backlight(base.t0 + 0.3);
    assert.ok(mid > 0.2 && mid < 0.8, `${mid}`);
    assert.equal(await backlight(tOn), 1);
    const crt = await build([screen("crtStack")], t);
    await at(crt.gfx, base.t0 + 0.08);
    let s = screenOf(crt.gfx).state();
    assert.ok(s.line > 0.5 && s.open === 0, "a line first");
    await at(crt.gfx, base.t0 + 0.35);
    s = screenOf(crt.gfx).state();
    assert.ok(s.open > 0.3 && s.open < 1, `opening ${s.open}`);
    await at(crt.gfx, tOn + 1);
    assert.equal(screenOf(crt.gfx).state().open, 1);
  });
});

test("a wall screen's front stands at least 0.08 m off the wall on hardware that bridges the gap; a hung one hangs from what is above", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    for (const design of designs) {
      const item = screen(design);
      const { gfx } = await build([item], t);
      await at(gfx, item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      const { o, n } = screenAxes(item);
      const depth = (p: InstanceType<typeof THREE.Vector3>) => (p.x - o[0]) * n[0] + (p.z - o[2]) * n[2];
      let front = -Infinity, back = Infinity, hardware = 0;
      root.traverse(obj => {
        if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
        const box = new THREE.Box3().setFromObject(obj);
        const near = [box.min.x, box.max.x].flatMap(px => [box.min.z, box.max.z].map(pz => depth(new THREE.Vector3(px, 0, pz))));
        back = Math.min(back, ...near);
        if (obj.layers.isEnabled(GFX_SEE_THROUGH_LAYER)) return; // the glow is light, not hardware
        front = Math.max(front, ...near);
        if (Math.min(...near) < 0.02 && Math.max(...near) > 0.03) hardware = Math.max(hardware, Math.max(...near));
      });
      const span = plan.screenSpan(item, 9 / 16);
      assert.ok(back > -0.005, `${design}: nothing behind the wall plane (${back})`);
      assert.ok(front >= 0.08, `${design}: front ${front}`);
      assert.ok(Math.abs(front - span.face) < 0.003, `${design}: planned front ${span.face}, built ${front}`);
      assert.ok(hardware >= span.hardware - 0.003, `${design}: the mount reaches ${hardware} m from the wall`);
      assert.ok(Math.abs(depth(new THREE.Vector3(...faceOf(item).center)) - span.face) < 1e-9, "the face the reports measure is the same front");
    }
    for (const design of designs) {
      const item = hung(design);
      const { gfx } = await build([item], t);
      await at(gfx, item.t0 + 3);
      const [root] = gfx.objects;
      root.updateMatrixWorld(true);
      let top = -Infinity, bottom = Infinity;
      root.traverse(obj => {
        if (!(obj instanceof THREE.Mesh) || obj.layers.isEnabled(GFX_SEE_THROUGH_LAYER)) return;
        const box = new THREE.Box3().setFromObject(obj);
        top = Math.max(top, box.max.y);
        bottom = Math.min(bottom, box.min.y);
      });
      const span = plan.screenSpan(item, 9 / 16);
      assert.ok(top >= 3.6 - 0.001 && top <= 3.6 + 0.03, `${design}: reaches the underside at 3.6 m (${top})`);
      assert.ok(Math.abs(bottom - (3.15 - span.h)) < 0.03, `${design}: the housing hangs from its top edge at 3.15 m (${bottom})`);
      assert.ok(Math.abs(faceOf(item).center[1] - (3.15 - span.h / 2)) < 1e-9);
    }
  });
});

test("a neglected hung screen hangs up to 2 degrees off true, seeded; a straight one and a wall screen do not", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    const lean = async (item: ScreenItem) => {
      const { gfx } = await build([item], t);
      await at(gfx, item.t0 + 3);
      const swing = gfx.objects[0].children.find(c => c.name === "swing");
      return swing ? Math.abs(swing.rotation.z) * 180 / Math.PI : 0;
    };
    const seen = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5]) {
      const deg = await lean(hung("bezel", { seed, treat: ["neglected"] }));
      assert.ok(deg >= 0.9 && deg <= 2.0001, `seed ${seed}: ${deg}`);
      seen.add(deg.toFixed(3));
    }
    assert.ok(seen.size >= 3, "seeded");
    assert.equal(await lean(hung("bezel", { seed: 1, treat: [] })), 0);
    assert.equal(await lean(screen("bezel", { seed: 1, treat: ["neglected"] })), 0);
  });
});

for (const language of ["WGSL", "GLSL"] as const) {
  test(`every screen design builds to ${language}`, { timeout: 180_000 }, async t => {
    await withFrames(async () => {
      t.mock.method(console, "log", () => {});
      const { gfx } = await build([...designs.map(design => screen(design, { name: design })),
        ...designs.map(design => hung(design, { name: `hung-${design}` }))], t, { fit: true });
      await at(gfx, 6);
      const seen = new Set<unknown>();
      for (const mesh of meshesOf(gfx)) {
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (seen.has(material)) continue;
          seen.add(material);
          assert.ok(fitSurfaces.has(material), "fitted");
          assert.doesNotMatch(shaderOf(language, mesh), /undefined|NaN/);
        }
      }
      assert.ok(seen.size > 20, `${seen.size} materials`);
    });
  });
}

test("an unknown design, a setting out of range or a missing clip names the screen and fails", { timeout: 30_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    const cases: [Record<string, unknown>, RegExp | string][] = [
      [{ design: "plasma" }, 'graphic "wall": no design "plasma" for screen; try: ledWall, bezel, crtStack'],
      [{ w: 30 }, 'screen "wall": w must be from 0.4 to 12 m for ledWall, not 30'],
      [{ design: "crtStack", h: 1 }, `screen "wall": a crtStack's monitors take their size from w alone: leave h out`],
      [{ src: "a/b" }, /screen "wall": src "a\/b" must name a folder in public\/screens\//],
      [{ src: "nothing" }, /assets\/screens\/nothing\/manifest\.json: HTTP 404 \(make the frames with tools\/screenframes\.py\)/],
    ];
    for (const [change, message] of cases) {
      await assert.rejects(buildGfx(sceneEngine(), cfgOf([{ ...base, ...change } as ScreenItem])), typeof message === "string" ? { message } : message,
        JSON.stringify(change));
    }
    await assert.rejects(buildGfx(sceneEngine({ fileUrl: undefined }), cfgOf([base])),
      { message: `graphic "wall" (screen) needs the engine's file URLs (EngineOptions.fileUrl)` });
    for (const design of designs) {
      await assert.rejects(buildGfx(sceneEngine({ gpu: { backend: "webgl2" } }), cfgOf([screen(design)])),
        { message: 'graphic "wall" (screen) needs WebGPU; this browser fell back to WebGL2' });
    }
    const bare = { e: sceneEngine(), cfg: cfgOf([]), head: "800 $px x", body: "500 $px x", seed: 1,
      c: { plate: [0, 0, 0], accent: [1, 0, 0], ink: [1, 1, 1], inkDim: [1, 1, 1], steel: [0, 0, 0], dark: [0, 0, 0] } } as unknown as Parameters<typeof makeScreen>[0];
    assert.throws(() => makeScreen(bare, base), /graphic "wall" \(screen\) requires scan fitting/);
    // a screen the film cannot hold stops when the film is resolved, naming it
    const cam = { fps: 30, frames: 30, frameSize: [1920, 1080] as [number, number], hFov: 60, pose: () => ({ pos: [0, 1.6, 0] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number] }) };
    assert.throws(() => resolveGfx(cfgOf([{ ...base, w: 0.2 }]), cam), { message: 'screen "wall": w must be from 0.4 to 12 m for ledWall, not 0.2' });
  });
});

test("a screen design with a theme treatment changes its material or state, and an empty list changes nothing", { timeout: 400_000 }, async t => {
  const treatments = ["flicker", "deadBulbs", "grime", "rust", "frost", "snowCap", "drained", "festive", "pristine"] as const;
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    const signature = async (item: ScreenItem, theme?: string) => {
      const { e, gfx } = await build([item], t, { theme });
      await at(gfx, 6.3);
      const shaders = new Map<unknown, string>();
      for (const mesh of meshesOf(gfx)) {
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (!shaders.has(material)) shaders.set(material, shaderOf("WGSL", mesh, material));
        }
      }
      const masks = screenOf(gfx);
      return createHash("sha256").update([...shaders.values()].join("\n")).update(stateOf(e, gfx))
        .update(JSON.stringify([Array.from(masks.modules ?? []), Array.from(masks.rows ?? []), masks.monitors ?? []])).digest("hex");
    };
    for (const item of [...designs.map(design => screen(design, { treat: [], seed: 31 })), hung("bezel", { treat: [], seed: 31 })]) {
      const label = `${item.design} ${item.mount}`;
      const none = await signature(item);
      assert.equal(await signature({ ...item }), none, `${label}: repeatable`);
      assert.notEqual(await signature({ ...item, treat: undefined }, "horror"), none, `${label}: the theme does act`);
      assert.equal(await signature(item, "horror"), none, `${label}: [] changes nothing`);
      for (const treatment of [...treatments, ...(item.mount === "hang" ? ["neglected"] as const : [])]) {
        assert.notEqual(await signature({ ...item, treat: [treatment] }), none, `${label} ${treatment}`);
      }
    }
  });
});

test("dead bulbs: 12 % of the LED modules, a few dead rows on the panel, one monitor of the six; the light dims and flicker moves it", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    const log = t.mock.method(console, "log", () => {});
    const tOn = plan.screenOn(base);
    const lit = async (item: ScreenItem, time = tOn + 1) => {
      const { e, gfx } = await build([item], t);
      await at(gfx, time);
      return { power: e.pieceLights!.slots[0].radiance.value.length(), screen: screenOf(gfx) };
    };
    const span = plan.screenSpan(base, 9 / 16), modules = span.cols * span.rows;
    const ledDead = await lit(screen("ledWall", { seed: 12, treat: ["deadBulbs"] }));
    const dead = deadMask(12, modules);
    dead.forEach((isDead, i) => assert.equal(ledDead.screen.modules![4 * i] === 0, isDead, `module ${i}`));
    assert.equal(dead.filter(Boolean).length, Math.round(modules * 0.12));
    const ledLive = await lit(screen("ledWall", { seed: 12, treat: [] }));
    assert.ok(Math.abs(ledDead.power / ledLive.power - (1 - dead.filter(Boolean).length / modules)) < 1e-3, "the light dims by the dead share");
    assert.ok(log.mock.calls.some(c => new RegExp(`^gfx-metrics screen "wall" ledWall ${span.cols}x${span.rows} modules, .*, ${dead.filter(Boolean).length} dead$`).test(String(c.arguments[0]))));
    const panel = await lit(screen("bezel", { seed: 12, treat: ["deadBulbs"] }));
    const rows = Array.from(panel.screen.rows!);
    const deadRows = rows.filter(v => v === 0).length;
    assert.ok(deadRows >= 4 && deadRows <= 12, `${deadRows} dead pixel rows`);
    assert.ok(Array.from((await lit(screen("bezel", { seed: 12, treat: [] }))).screen.rows!).every(v => v === 255));
    const crt = await lit(screen("crtStack", { seed: 12, treat: ["deadBulbs"] }));
    assert.deepEqual(crt.screen.monitors!.filter(v => v === 0).length, 1, "one dead monitor");
    assert.deepEqual(crt.screen.monitors, deadMask(12, 6).map(d => d ? 0 : 1));
    assert.ok(Math.abs(crt.power / (await lit(screen("crtStack", { seed: 12, treat: [] }))).power - 5 / 6) < 1e-3);
    // flicker: the backlight's phase is the item's own, and the light follows it
    const phase = flickerPhase(5);
    for (const time of [tOn + 1, tOn + 1.1, tOn + 1.2]) {
      const power = (await lit(screen("bezel", { seed: 5, treat: ["flicker"] }), time)).power;
      const steady = (await lit(screen("bezel", { seed: 5, treat: [] }), time)).power;
      assert.ok(Math.abs(power / steady - flickerGain(time, phase)) < 1e-3, `${time}`);
    }
  });
});

test("Gfx.prepare loads a screen's frame for film time t while it is up, and a screen-only film loads no fonts", { timeout: 30_000 }, async t => {
  await withFrames(async asked => {
    t.mock.method(console, "log", () => {});
    const item = screen("bezel", { until: 5 });
    const { gfx } = await build([item], t); // a font load would need a document: Node has none
    await gfx.prepare(0.5);
    assert.deepEqual(asked, [], "nothing before t0");
    await gfx.prepare(item.t0 + 0.1);
    assert.deepEqual(asked, ["assets/screens/clip/00000.jpg"], "the first frame, ready for tOn");
    await gfx.prepare(plan.screenOn(item) + 10 / FPS);
    assert.equal(asked.at(-1), "assets/screens/clip/00010.jpg");
    const before = asked.length;
    await gfx.prepare(6);
    assert.equal(asked.length, before, "nothing once it is taken away");
    gfx.update(plan.screenOn(item) + 10 / FPS);
    assert.equal(screenOf(gfx).state().frame, "assets/screens/clip/00010.jpg");
    // built again on the same page (the review window does): the old screen leaves the scene and lets its frames go
    const e = sceneEngine();
    const first = await buildGfx(e, cfgOf([item])) as unknown as Built;
    await at(first, 3);
    const picture = (first.objects[0].userData.screen as { state(): { frame?: string } }).state().frame;
    assert.ok(picture);
    await buildGfx(e, cfgOf([item]));
    t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
    assert.equal(first.objects[0].parent, null);
    assert.equal(e.scene.children.filter(c => c.userData.screen).length, 1);
    // the same picture on every part that shows it: a crtStack's six tubes read one texture
    const crt = await build([screen("crtStack", { name: "tv" })], t);
    await at(crt.gfx, 4);
    const maps = new Set<unknown>();
    for (const mesh of meshesOf(crt.gfx)) if (mesh.userData.picture) maps.add(mesh.userData.picture);
    assert.equal(maps.size, 1);
  });
});

test("a screen plans its face and settles once powered on; PlayCanvas refuses every design", { timeout: 10_000 }, () => {
  for (const design of designs) {
    const item = screen(design, { h: design === "crtStack" ? undefined : 0.9 });
    const face = faceOf(item), span = plan.screenSpan(item);
    const width = Math.hypot(face.corners[1][0] - face.corners[0][0], face.corners[1][2] - face.corners[0][2]);
    assert.ok(Math.abs(width - span.w) < 1e-9, design);
    assert.ok(Math.abs(face.corners[0][1] - face.corners[2][1] - span.h) < 1e-9, design);
    assert.equal(face.capM, 0, "no lettering");
    assert.equal(settled(item), 0.6);
    assert.match(engineRefusal("playcanvas", "screen", design, false)!, /PlayCanvas cannot draw screen \(.+\) with fitting\. Use Radix in Remotion or HyperFrames\./);
    assert.equal(engineRefusal("remotion", "screen", design, false), null);
    assert.equal(engineRefusal("hyperframes", "screen", design, false), null);
  }
  const [x, , z] = world(1, 2, 0);
  assert.ok(Number.isFinite(x + z));
});

test("a default screen of each design costs a handful of draw calls", { timeout: 60_000 }, async t => {
  await withFrames(async () => {
    t.mock.method(console, "log", () => {});
    for (const item of designs.flatMap(design => [screen(design), hung(design)])) {
      const { gfx } = await build([item], t);
      const draws = meshesOf(gfx).length;
      assert.ok(draws <= 18, `${item.design} ${item.mount}: ${draws} draws`);
      const showing = meshesOf(gfx).filter(m => m.userData.picture);
      assert.equal(showing.length, 1, `${item.design}: one part shows the clip`);
      assert.ok(showing[0].visible && showing[0].parent, `${item.design}: and it is in the piece`);
      t.diagnostic(`${item.design} ${item.mount}: ${draws} draws`);
    }
  });
});

test("under grime every screen design keeps wear on its cases, bezels and panels; only round parts go without", { timeout: 60_000 }, async t => {
  const { gateWear } = await import("../src/gfxTreat.ts");
  const log = t.mock.method(console, "log", () => {});
  // [item, meshes that keep wear, meshes]: the rest are round (gfxWear.ts), named here
  const expected: [ScreenItem, number, number][] = [
    [screen("ledWall"), 5, 6], // the module bolts
    [screen("bezel"), 7, 8], // the power light
    [screen("crtStack"), 10, 10],
    [hung("ledWall"), 4, 6], [hung("bezel"), 7, 9], [hung("crtStack"), 10, 12], // and the rods and their flanges
  ];
  await withFrames(async () => {
    for (const [item, keep, all] of expected) {
      const label = `${item.design} ${item.mount}`;
      const { gfx } = await build([{ ...item, treat: ["grime"] }], t);
      const { open, shut } = gateWear(gfx.objects); // asked again after the build: what it kept and what it shut
      assert.deepEqual(shut.map(mesh => mesh.geometry.type).filter(type => !/^(Cylinder|Sphere)Geometry$/.test(type)), [], label);
      assert.deepEqual([open.length, open.length + shut.length], [keep, all], label);
      const { gfx: plain } = await build([{ ...item, treat: [] }], t);
      assert.deepEqual(gateWear(plain.objects), { open: [], shut: [] }, `${label} with treat []`);
    }
  });
  log.mock.restore();
});

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { FestoonItem, GfxConfig, GfxItem, LanternItem, MarqueeItem, TickerItem, V3 } from "../src/gfxPlan.ts";

import { evaluate, type Node } from "./evaluateNode.ts";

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
const { SplatCollection, TSL, GpuSplats } = await import("@sparkjsdev/radix");
const { shaderHarness, shaderBuilder } = await import("./shaderBuilder.mts");
const { createFx, nightPoolNode, nightSpillNode, spillColorNode, spillOnCapture } = await import("../src/fxlib.ts");
const { nightColor, nightDark } = await import("../src/fx.tsl.ts");
const { FX_SNOW } = await import("../src/fxMath.ts");
const { nightLamps } = await import("../src/fitShade.ts");
const { PHONE } = await import("../src/track.ts");
const { shoulder, toLinear } = await import("../src/camera-sim.tsl.ts");
const { readPlace } = await import("../src/place.ts");
const { fitSurfaces, WHITE_ALBEDO } = await import("../src/fitLight.ts");
const { GFX_SEE_THROUGH_LAYER } = await import("../src/fitLayer.ts");
await import("../src/phone.ts"); // Register the phone's projection.
const { buildGfx, mainFacing } = await import("../src/gfx.ts");
const { faceOf, festoonFrame, festoonLightLine, festoonPoints, lanternLightAt, lightSpots, settled, tickerFrame, world } = await import("../src/gfxPlan.ts");
const { anchorRoom, inFrame, resolveGfx } = await import("../src/gfxResolve.ts");
const { budgetLights, lightsLine, spillGain, spillTint } = await import("../src/lightBudget.ts");
const { FESTOON_DESIGN_IDS, FESTOON_MAX_BULBS, festoonLayout, festoonState } = await import("../src/kinds/festoonPlan.ts");
const { LANTERN_DESIGN_IDS, lanternLayout, lanternState } = await import("../src/kinds/lanternPlan.ts");
hook.deregister();

const limit = { timeout: 60_000 };
const festoon = (more: Record<string, unknown> = {}) => ({ kind: "festoon", name: "string", t0: 1, from: { u: -3, v: 1, y: 3.5 }, to: { u: 2, v: 2, y: 3.1 }, ...more }) as FestoonItem;
const lantern = (more: Record<string, unknown> = {}) => ({ kind: "lantern", name: "lamp", t0: 1, at: { u: 1, v: 2, y: 4 }, mount: "hang", faceToward: { u: 0, v: 9 }, ...more }) as LanternItem;
const onWall = (more: Record<string, unknown> = {}) => lantern({ mount: "wall", faceToward: undefined, normal: { u: 0.6, v: -0.8 }, ...more });
const every = [...FESTOON_DESIGN_IDS.map(design => festoon({ design, name: design })), ...LANTERN_DESIGN_IDS.flatMap(design => [
  lantern({ design, name: design + "-hung" }), onWall({ design, name: design + "-wall" })])];
const cfg = (items: GfxItem[], more: Partial<GfxConfig> = {}): GfxConfig => ({ items, project: "test", light: { exposure: 1, wb: [1, 1, 1] },
  textured: false, fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" }, ...more });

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
type After = { after: (fn: () => void) => void };
const build = async (items: GfxItem[], t: After, more: Partial<GfxConfig> = {}) => {
  const e = sceneEngine(), gfx = await buildGfx(e, cfg(items, more));
  t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
  return { e, gfx };
};
type Roots = { objects: InstanceType<typeof THREE.Object3D>[] };
const meshesOf = (gfx: Roots) => {
  const meshes: InstanceType<typeof THREE.Mesh>[] = [];
  for (const root of gfx.objects) root.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o); });
  return meshes;
};
const shown = (gfx: Roots) => meshesOf(gfx).filter(mesh => { let ok = true; mesh.traverseAncestors(o => { ok &&= o.visible; }); return ok && mesh.visible; });
/** Everything a frame sets, at 6 places. */
const stateOf = ({ e, gfx }: { e: Engine; gfx: Roots }) => {
  for (const root of gfx.objects) root.updateMatrixWorld(true);
  return JSON.stringify([meshesOf(gfx).map(mesh => [mesh.visible, mesh.matrixWorld.elements, String(mesh.geometry.drawRange.count),
    mesh instanceof THREE.InstancedMesh ? [...mesh.instanceMatrix.array, ...(mesh.userData.festoonLit ?? [])] : 0, mesh.userData.lanternLevel?.value ?? 0]),
    e.pieceLights?.slots.map(s => [s.radiance.value.toArray(), s.sphere.value.toArray(), s.span.value.toArray()]),
    e.pieceLights?.night?.lamps.map(l => [l.sphere.toArray(), l.tint.toArray()])],
  (_, v) => typeof v === "number" ? +v.toFixed(6) + 0 : v);
};
const power = (e: Engine, i = 0) => e.pieceLights!.slots[i].radiance.value.length();

test("a film with only set dressing loads no font and makes no texture", limit, async t => {
  const fetched = t.mock.method(globalThis, "fetch", () => { throw new Error("no network"); });
  const { gfx } = await build(every, t);
  assert.equal(fetched.mock.callCount(), 0);
  for (const mesh of meshesOf(gfx)) for (const material of [mesh.material].flat()) {
    assert.ok(fitSurfaces.has(material), "every material is fitted");
    assert.ok(!Object.values(material).some(v => v instanceof THREE.Texture));
  }
});

for (const language of ["WGSL", "GLSL"] as const) test(`every design and mount builds to ${language}`, { timeout: 180_000 }, async t => {
  const { gfx } = await build(every, t, { theme: "horror" });
  gfx.update(5);
  const { build: shaders } = shaderHarness(language), seen = new Set<unknown>();
  for (const mesh of meshesOf(gfx)) {
    if (seen.has(mesh.material)) continue;
    seen.add(mesh.material);
    const { fragmentShader, vertexShader } = shaders(mesh, new THREE.PerspectiveCamera());
    assert.doesNotMatch(fragmentShader + vertexShader, /undefined|NaN/);
  }
  assert.ok(seen.size > 30, `${seen.size}`);
});

test("a frame is the same after a seek, in a second build, and gone after until", limit, async t => {
  for (const item of every) {
    const more = { ...item, until: 9, on: 2 }, a = await build([more], t), b = await build([more], t);
    a.gfx.update(3.3);
    const first = stateOf(a);
    for (const at of [8, 1.4]) a.gfx.update(at);
    assert.notEqual(stateOf(a), first);
    a.gfx.update(3.3);
    assert.equal(stateOf(a), first, item.name);
    b.gfx.update(3.3);
    assert.equal(stateOf(b), first, item.name);
    for (const at of [0.5, 9]) {
      a.gfx.update(at);
      assert.equal(shown(a.gfx).length, 0);
      assert.equal(power(a.e), 0);
    }
  }
});

test("the draw calls are the ones the log names, nine at most, and glass and halos are see-through", limit, async t => {
  const log = t.mock.method(console, "log", () => {});
  const cost: Record<string, number> = { filament: 7, shaded: 9, opal: 6, carriage: 6, opalGlobe: 5, paper: 4 };
  for (const item of every) {
    const { gfx } = await build([item], t);
    gfx.update(8);
    const meshes = shown(gfx), n = meshes.length;
    assert.equal(n, cost[item.design!], item.name);
    assert.ok(n <= 9);
    assert.ok(log.mock.calls.some(call => new RegExp(`^gfx-metrics ${item.kind} "${item.name}" ${item.design}.*, ${n} draw calls$`).test(String(call.arguments[0]))), item.name);
    const clear = meshes.filter(m => m.layers.isEnabled(GFX_SEE_THROUGH_LAYER)).length;
    assert.equal(clear, item.design === "paper" ? 0 : ["filament", "shaded", "carriage"].includes(item.design!) ? 2 : 1, item.name);
  }
});

test("the cable draws out from the first end, bulbs unfold behind it, and the string's ends never move", limit, async t => {
  const item = festoon({ wind: 1 }), { gfx } = await build([item], t);
  const cable = meshesOf(gfx).find(m => m.name === "cable")!, bulbs = meshesOf(gfx).filter(m => m instanceof THREE.InstancedMesh) as InstanceType<typeof THREE.InstancedMesh>[];
  const count = cable.geometry.getIndex()!.count, ends = [world(-3, 1, 3.5), world(2, 2, 3.1)];
  let last = -1;
  for (const s of [0, 0.2, 0.35, 0.5, 3, 7.7]) {
    gfx.update(item.t0 + s);
    const drawn = Math.min(count, cable.geometry.drawRange.count), m = new THREE.Matrix4();
    assert.ok(drawn >= last, "never back");
    last = drawn;
    festoonLayout(item).bulbs.forEach((b, i) => {
      bulbs[0].getMatrixAt(i, m);
      const size = new THREE.Vector3().setFromMatrixScale(m).x, { drawn: out } = festoonState(item, s);
      if (out < b.k) assert.ok(size < 0.001, `bulb ${i} waits for the cable at ${s} s`);
      if (out === 1) assert.ok(Math.abs(size - 1) < 1e-6);
    });
    cable.updateWorldMatrix(true, false);
    const p = festoonLayout(item).cable.at(-1)!;
    assert.ok(new THREE.Vector3(0, 0, 0).applyMatrix4(cable.matrixWorld).distanceTo(new THREE.Vector3(...ends[0])) < 1e-6);
    assert.ok(new THREE.Vector3(...p).applyMatrix4(cable.matrixWorld).distanceTo(new THREE.Vector3(...ends[1])) < 1e-6);
  }
  assert.equal(last, count);
});

test("a built lantern hangs from its point and stands on its wall, and a string's plates are on their walls", limit, async t => {
  const reach = (meshes: InstanceType<typeof THREE.Mesh>[], o: V3, n: V3) => meshes.flatMap(mesh => {
    mesh.updateWorldMatrix(true, false);
    const p = mesh.geometry.getAttribute("position");
    return Array.from({ length: p.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld))
      .map(v => (v.x - o[0]) * n[0] + (v.y - o[1]) * n[1] + (v.z - o[2]) * n[2]);
  });
  for (const design of LANTERN_DESIGN_IDS) {
    const hung = lantern({ design }), wall = onWall({ design });
    const a = await build([hung], t), b = await build([wall], t);
    for (const { gfx } of [a, b]) gfx.update(8);
    const up = reach(meshesOf(a.gfx).filter(m => !m.layers.isEnabled(GFX_SEE_THROUGH_LAYER)), world(1, 2, 4), [0, 1, 0]); // a halo reaches lower
    assert.ok(Math.abs(Math.max(...up) - 0.07) < 1e-6, `${design}: the rose reaches the underside`);
    assert.ok(Math.min(...up) + 4 >= lanternLayout(hung).bottom - 1e-3, `${design}: no lower than planned`);
    const [x, , z] = world(0.6, -0.8, 0), out = reach(meshesOf(b.gfx), world(1, 2, 4), [x, 0, z]);
    assert.ok(Math.abs(Math.min(...out) + 0.05) < 1e-6 && Math.max(...out) > 0.2, `${design}: out of the wall, but for its bolts`);
  }
  const item = festoon({ walls: [{ u: 1, v: 0 }, { u: 0, v: -1 }] }), { gfx } = await build([item], t);
  const ends = meshesOf(gfx).filter(m => m.name === "ends");
  for (const [mesh, at, n] of [[ends, world(-3, 1, 3.5), world(1, 0, 0)], [ends, world(2, 2, 3.1), world(0, -1, 0)]] as const) {
    const square = [-n[2], 0, n[0]] as V3, aside = reach(mesh, at, square), d = reach(mesh, at, n).filter((v, i) => Math.abs(v) < 0.5 && Math.abs(aside[i]) < 0.5);
    assert.ok(Math.abs(Math.min(...d) + 0.06) < 1e-6 && Math.max(...d) > 0.04, "through its pin, square to its wall");
    assert.ok(d.filter(v => Math.abs(v) < 1e-6).length > 20, "the plate's back is on the wall");
  }
});

// ------------------------------------------------------------------------------------------------ light
test("the planned light is the built one, dark before on and after until, and follows the lamps", limit, async t => {
  for (const item of every) {
    const it = { ...item, on: 3, until: 12 } as GfxItem, { e, gfx } = await build([it], t);
    const [spot] = lightSpots(it, it.design!), slot = e.pieceLights!.slots[0];
    gfx.update(10);
    const full = power(e);
    assert.ok(full > 0);
    assert.ok(Math.hypot(...spot.at.map((v, i) => v - slot.sphere.value.toArray()[i])) < 0.001, item.name);
    gfx.update(1 + 2.9);
    assert.equal(power(e), 0, "before on");
    gfx.update(1 + settled(it) + 0.01);
    assert.ok(Math.abs(power(e) / full - 1) < 0.02, "settled");
    if (it.kind === "festoon") {
      gfx.update(1 + 3.3);
      const share = festoonState(it, 3.3).lit.reduce((a, b) => a + b, 0) / festoonLayout(it).bulbs.length;
      assert.ok(share > 0.2 && share < 0.9 && Math.abs(power(e) / full / share - 1) < 0.03, `${share} lit`);
      const { span } = festoonLightLine(it), { along } = festoonFrame(it);
      assert.ok(span[0] * along[0] + span[2] * along[2] > 2.5, "as long as the string");
    }
    gfx.update(12);
    assert.equal(power(e), 0);
  }
});

test("a lit lantern lights the wall beside it and not a floor 4 m below", limit, async t => {
  for (const design of LANTERN_DESIGN_IDS) {
    const it = lantern({ design }), at = lanternLightAt(it), { e, gfx } = await build([it], t);
    gfx.update(9);
    const { sphere, radiance } = e.pieceLights!.slots[0], [x, y, z, radius] = sphere.value.toArray();
    const { x: r, y: g, z: b } = radiance.value, watts = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const light = { at: [x, y, z] as V3, radius, color: [1, 1, 1], power: () => watts };
    assert.ok(spillGain([light], [at[0] + 0.3, at[1], at[2]], [-1, 0, 0], 0) > 0.2, design);
    assert.ok(spillGain([light], [at[0], at[1] - 4, at[2]], [0, 1, 0], 0) < 0.05, design);
  }
});

// ------------------------------------------------------------------------------------------------ what is drawn
type Graph = { traverse(fn: (n: { value?: unknown; attribute?: unknown }) => void): void };
/** Every value a node graph reads: a uniform's number, an attribute's array. */
const reads = (node: unknown) => {
  const nodes = new Set<unknown>(), arrays = new Set<unknown>();
  (node as Graph).traverse(n => {
    nodes.add(n);
    for (const v of [n.value, n.attribute] as { array?: unknown }[]) if (v && typeof v === "object" && v.array) arrays.add(v.array);
  });
  return { nodes, arrays };
};
const surfaceOf = (mesh: InstanceType<typeof THREE.Mesh>) => fitSurfaces.get(mesh.material as InstanceType<typeof THREE.Material>)!;
const glowing = (gfx: Roots) => meshesOf(gfx).filter(m => surfaceOf(m).elementMask);
type Level = { value: number };

test("night pools follow the actual lamps, including a seek, the switch, dawn and visibility", limit, async t => {
  const { e, gfx } = await build([festoon({ t0: 0, on: 2, until: 8 }), onWall({ t0: 0, on: 2, until: 8 })], t);
  const night = e.pieceLights!.night!, bulbs = night.lamps;
  const state = (time: number) => {
    gfx.update(time);
    e.effects?.update(time, e.refCam.position);
    return bulbs.map(b => [...b.sphere.toArray(), ...b.tint.toArray()]);
  };
  state(5);
  assert.equal(night.weight.value, 0, "no look");
  e.effects = createFx({ glowKey: 2, glow: 0, items: [
    { kind: "night", place: 0, t0: 0, fall: 1, tDawn: 5, rise: 1, pick: null, stars: null, sky: null },
  ] }, 2);
  e.bindLights!(e.effects);
  state(1.9);
  assert.equal(night.weight.value, 1);
  assert.ok(bulbs.every(b => !b.tint.x));
  state(2.04);
  assert.ok(bulbs[0].tint.x > 0 && !bulbs[1].tint.x, "only the first bulb has struck");
  const full = state(4);
  for (const [i, { low, high }] of night.bounds.entries()) {
    const { sphere } = bulbs[i === 0 ? 0 : bulbs.length - 1];
    assert.ok(low.value.x <= sphere.x - sphere.w && high.value.y >= sphere.y + sphere.w);
  }
  assert.ok(bulbs.every(b => b.tint.x > b.tint.y && b.tint.y > b.tint.z));
  assert.equal(bulbs.length, festoonLayout(festoon()).bulbs.length + 1);
  assert.equal(bulbs[0].sphere.w, 1.5);
  assert.equal(bulbs.at(-1)!.sphere.w, 3);
  const large = await build([lantern({ size: 1.2 })], t);
  large.gfx.update(5);
  assert.equal(large.e.pieceLights!.night!.lamps[0].sphere.w, 6);
  state(5.5);
  assert.equal(night.weight.value, 0.5);
  state(6);
  assert.equal(night.weight.value, 0);
  state(8);
  assert.ok(bulbs.every(b => !b.tint.x));
  assert.deepEqual(state(4), full);
  gfx.setVisible(false);
  state(4);
  assert.ok(bulbs.every(b => !b.tint.x));
  gfx.setVisible(true);
  assert.deepEqual(state(4), full);
  e.effects = undefined;
  state(4);
  assert.equal(night.weight.value, 0);
});

test("night light warms dark surfaces, follows their normals and fades to zero", limit, () => {
  const { vec3, vec4, float } = TSL;
  const dark = [0.06, 0.08, 0.16];
  const pixel = (y: number, n = 1, night = 1, shade = 0, scale = 1) => {
    const pool = nightPoolNode(vec4(0, 0, 0, 3), vec4(1, 0.61, 0.23, shade), vec3(0, y, 0), vec3(0, n, 0));
    const lit = nightSpillNode(vec3(...dark).mul(scale), pool, float(night));
    return dark.map((_, i) => evaluate(lit as Node, i));
  };
  const [r, g, b] = pixel(-0.5);
  assert.ok(r > g && g > b && r > 0.3, [r, g, b].join());
  assert.ok(r > pixel(-1)[0] && pixel(-1)[0] > pixel(-2)[0]);
  assert.ok(r > pixel(-0.5, -1)[0] && r > pixel(-0.5, 1, 0.5)[0]);
  assert.ok(r > pixel(-0.5, 1, 1, 0, 0.5)[0], "texture remains");
  assert.deepEqual(pixel(-3), dark);
  assert.deepEqual(pixel(-4), dark);
  assert.deepEqual(pixel(-0.5, 1, 0), dark);
  assert.deepEqual(pixel(0.5, -1, 1, 1), dark, "shade stops light above");
});

test("nightDownReach follows each group without changing its bulbs or daylight", limit, async t => {
  const items = [festoon({ design: "opal" }), lantern({ design: "opalGlobe" }), onWall({ name: "wall" })];
  const original = await build(items, t);
  const tuned = await build([{ ...items[0], nightDownReach: 3.6 }, { ...items[1], nightDownReach: 5 }, items[2]], t);
  const { lamps, bounds } = tuned.e.pieceLights!.night!;
  assert.deepEqual(bounds.map(b => b.downReach), [3.6, 5, undefined]);
  for (const time of [6, 4, 12, 6]) {
    original.gfx.update(time);
    tuned.gfx.update(time);
    assert.equal(stateOf(tuned), stateOf(original));
    for (const { first, count, low, high, downReach } of bounds) {
      const bulbs = lamps.slice(first, first + count);
      for (const { sphere: s } of bulbs) {
        const reach = downReach ?? s.w;
        assert.ok(low.value.y <= s.y - reach);
        if (reach > s.w) {
          // A point just inside the 45-degree cone can sit outside the old sphere.
          const offset = (reach + s.w) / (2 * Math.SQRT2);
          assert.ok(low.value.x <= s.x - offset && high.value.x >= s.x + offset);
          assert.ok(low.value.z <= s.z - offset && high.value.z >= s.z + offset);
        }
      }
      assert.equal(high.value.y, Math.max(...bulbs.map(({ sphere: s }) => s.y + s.w)));
    }
  }
  assert.equal(loops(captureShader(tuned.e)).length, 3);
});

test("longer night pools light the floor, preserving the ceiling, rim and wall cut", limit, () => {
  const { vec3, vec4 } = TSL;
  const red = (down: number, across = 0, reach?: number, wall = false) => {
    const pool = nightPoolNode(vec4(0, 0, 0, 1.5), vec4(1, 0.61, 0.23, 0),
      vec3(across, -down, 0), vec3(0, down >= 0 ? 1 : -1, 0), wall ? vec4(1, 0, 0, 0) : undefined, reach);
    return evaluate(pool as Node, 0);
  };
  assert.equal(red(2.3), 0);
  assert.ok(red(2.3, 0, 4) > red(2.3, 0.8, 4) && red(2.3, 0.8, 4) > 0);
  assert.ok(red(1.8, 1.8, 4) > 0, "the pool can extend beyond the old radius at an angle");
  assert.ok(red(3.9, 0, 4) > 0);
  assert.equal(red(4, 0, 4), 0);
  assert.equal(red(1, 0, 0.5), 0);
  assert.equal(red(2.3, -0.1, 4, true), 0);
  for (const down of [-2, -1, -0.5, 0]) assert.equal(red(down, 0.5, 4), red(down, 0.5));
});

test("shaded bulbs light the floor beyond 1.5 m and cut off at the horizontal", limit, async t => {
  const { e, gfx } = await build([festoon({ design: "shaded" })], t);
  gfx.update(6);
  const { lamps, bounds } = e.pieceLights!.night!;
  assert.deepEqual(loops(captureShader(e)), [[0, lamps.length]]);
  const { sphere, tint } = lamps[0];
  assert.equal(bounds[0].high.value.y, Math.max(...lamps.map(l => l.sphere.y)));
  assert.ok(bounds[0].low.value.y <= sphere.y - 3);
  const red = (down: number, across = 0) => {
    const p = TSL.vec3(sphere.x + across, sphere.y - down, sphere.z);
    const pool = nightPoolNode(TSL.vec4(sphere), TSL.vec4(tint), p, TSL.vec3(0, 1, 0));
    return evaluate(pool as Node, 0);
  };
  assert.ok(red(2.5) > 0.02 && red(2.5) > red(3) && red(3) > 0);
  assert.equal(red(3.3), 0);
  assert.ok(red(0.5, 1) > red(0.1, 1) && red(0.1, 1) > 0);
  assert.equal(red(0, 1), 0);
  assert.equal(red(-0.01, 1), 0);
});

test("a wall lamp loses its pool within 2 cm behind the bracket and keeps all of it in front", limit, async t => {
  const { e, gfx } = await build([onWall(), lantern({ name: "hung" }), festoon()], t);
  gfx.update(6);
  const { bounds, lamps } = e.pieceLights!.night!;
  const { wall } = bounds[0];
  assert.ok(wall);
  assert.ok(bounds.slice(1).every(b => !b.wall));
  const { sphere, tint } = lamps[0], normal = new THREE.Vector3(...world(0.6, -0.8, 0));
  const red = (offset: number, clip = true) => {
    const p = new THREE.Vector3(...world(1, 2, 4)).addScaledVector(normal, offset);
    const pool = nightPoolNode(TSL.vec4(sphere), TSL.vec4(tint), TSL.vec3(p), TSL.vec3(normal), clip ? wall : undefined);
    return evaluate(pool as Node, 0);
  };
  assert.ok(red(-0.03, false) > 0);
  assert.equal(red(-0.03), 0);
  assert.ok(Math.abs(red(-0.01) / red(-0.01, false) - 0.5) < 1e-6);
  assert.ok(red(0.001) > 0);
  assert.equal(red(0.001), red(0.001, false));
});

test("settled snow stays below white in overlapping pools in either cue order", limit, () => {
  const { vec3, float } = TSL, snow = vec3(...FX_SNOW.snowRgb);
  for (const capture of [snow, nightDark(snow)]) for (const gain of [0, 4]) {
    const stored = gain ? spillColorNode(capture, vec3(gain)) : capture;
    const pool = vec3(20, 12, 5);
    const lit = nightSpillNode(stored, pool, float(1), capture);
    for (let i = 0; i < 3; i++) {
      const channel = evaluate(lit as Node, i);
      assert.ok(channel > evaluate(capture as Node, i) && channel < 1, String(channel));
      assert.equal(evaluate(nightSpillNode(stored, pool, float(0), capture) as Node, i), evaluate(stored as Node, i));
    }
  }
});

const captureSource = () => {
  const { vec3, vec4, float, uint } = TSL;
  return { count: 1, generator: { generateSplat: () =>
    GpuSplats.Splat(vec3(1), vec3(0.2, 0.01, 0.2), vec4(0, 0, 0, 1), vec3(0.1), float(1), uint(0)) } };
};
function captureShader(e: Engine) {
  const { Fn, vec4, uint } = TSL;
  const lit = spillOnCapture(captureSource(), e.pieceLights!);
  const shader = shaderBuilder("WGSL")(Fn(() => {
    const s = lit.generator.generateCovSplat!(uint(0));
    return vec4(s.get("rgb"), s.get("opacity"));
  })());
  assert.match(shader, /exp\(/);
  assert.doesNotMatch(shader, /undefined|NaN/);
  return shader;
}

// Check the actual array reads and loop bounds in the shader, independent of the uniform numbers.
const loops = (shader: string) => [...shader.matchAll(/for \( var i : i32 = (\d+); i < (\d+); i \+\+ \) \{([^}]+)}/g)]
  .map(([, first, end, body]) => {
    assert.equal(new Set([...body.matchAll(/(\w+)\.value\[ i \]/g)].map(m => m[1])).size, 2, "sphere and tint at i");
    return [Number(first), Number(end)];
  });

test("the capture shader reads each group's own bulbs, including the last wall lantern", limit, async t => {
  const string = festoon(), n = festoonLayout(string).bulbs.length;
  const { e, gfx } = await build([string, onWall()], t);
  gfx.update(5);
  const shader = captureShader(e);
  assert.deepEqual(loops(shader), [[0, n], [n, n + 1]]);
  assert.match(shader, /smoothstep\( -0\.02, 0\.0, \( dot\(/);
});

test("the night weight guards the bulb loop and the color write", limit, async t => {
  const { e } = await build([festoon()], t);
  const shader = captureShader(e);
  const guard = shader.match(/^(\s*)if \( \( (object\.\w+) > 0\.0 \) \) \{$/m);
  assert.ok(guard);
  const block = shader.slice(guard.index! + guard[0].length).split("\n" + guard[1] + "}")[0];
  assert.equal(loops(block).length, 1);
  assert.match(block, /\.rgb = /);
  assert.ok(block.includes(guard[2] + " * " + guard[2]), "the same weight scales the pool");
});

test("a rebuild with one ordinary slot replaces the cached shader and clears old pools", limit, async t => {
  const { e } = await build([festoon()], t);
  const source = captureSource(), first = spillOnCapture(source, e.pieceLights!);
  await buildGfx(e, cfg([onWall()]));
  assert.notEqual(spillOnCapture(source, e.pieceLights!), first);
  assert.deepEqual(loops(captureShader(e)), [[0, 1]]);
  e.debugUnlitPiece = true;
  await buildGfx(e, cfg([onWall()]));
  assert.equal(e.pieceLights!.slots.length, 1);
  assert.equal(e.pieceLights!.night, undefined);
});

test("the lamp-off diagnostic keeps the hardware but removes its glow, spill and night pool", limit, async t => {
  for (const off of ["string", "lamp", true] as const) {
    const e = sceneEngine();
    e.debugUnlitPiece = off;
    const gfx = await buildGfx(e, cfg([festoon(), lantern()]));
    t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
    gfx.update(6);
    assert.equal(gfx.objects.length, 2);
    const expected = off === true ? [] : off === "string" ? [3] : festoonLayout(festoon()).bulbs.map(() => 1.5);
    assert.deepEqual(e.pieceLights!.night?.lamps.map(l => l.sphere.w) ?? [], expected);
    for (const [i, name] of ["string", "lamp"].entries()) {
      const dark = off === true || off === name;
      assert.equal(power(e, i) === 0, dark);
      const part = { objects: [gfx.objects[i]] };
      assert.ok(shown(part).length);
      if (dark) for (const mesh of glowing(part)) assert.equal(evaluate(surfaceOf(mesh).emission as Node, 0), 0);
    }
  }
});

test("a night loop covers 20 and 200 bulbs and warns and samples both ends above 200", limit, async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const { e } = await build([festoon({ to: { u: 9, v: 1, y: 3.5 } })], t);
  assert.deepEqual(loops(captureShader(e)), [[0, 20]]);
  assert.equal(FESTOON_MAX_BULBS, 200);
  for (const n of [200, 201]) {
    const bulbs = Array.from({ length: n }, (_, i) => ({ sphere: new THREE.Vector4(i, 0, 0, 1.5), tint: new THREE.Vector4() }));
    const night = nightLamps([{ name: "long", bulbs }]);
    e.pieceLights!.night = night;
    night.update();
    assert.deepEqual(loops(captureShader(e)), [[0, 200]]);
    assert.equal(night.lamps.length, 200);
    assert.equal(night.lamps[0], bulbs[0]);
    assert.equal(night.lamps.at(-1), bulbs.at(-1));
    assert.equal(night.bounds[0].high.value.x, n + 0.5);
    assert.equal(warn.mock.callCount(), n - 200);
  }
  assert.match(String(warn.mock.calls[0].arguments[0]), /long.*201.*200/);
});

const parts = {
  filament: ["wire", "glass", "halo"], shaded: ["liner", "wire", "glass", "halo"], opal: ["ball", "halo"],
  carriage: ["chimney", "pane", "halo"], opalGlobe: ["globe", "halo"], paper: ["inner", "paper"],
};

// Read the built material face on by default. Use the same gray probe for diffuse and
// reflected light and the same blend as fittedMaterial, before the phone decodes stored color.
function lampSample(mesh: InstanceType<typeof THREE.Mesh>, light: number, night: number, facing = 1) {
  const { emission, albedo, roughness, metalness } = surfaceOf(mesh);
  const { festoonLit, festoonTints } = mesh.userData;
  const sample = (node: Node, i: number) => {
    if (node.method === "dot") return facing;
    if ((node as { _attributeName?: string })._attributeName === "lanternGlow") return 1; // middle of the paper
    const array = (node as { attribute?: { array: Float32Array } }).attribute?.array;
    if (array && array === festoonLit) return array[0];
    if (array && array === festoonTints) return array[i];
  };
  const illumination = nightColor(TSL.vec3(light), TSL.float(night));
  const specular = TSL.mix(TSL.vec3(1), albedo, metalness);
  const reflectance = TSL.mix(roughness.oneMinus().mul(0.04), 1, metalness);
  const reflected = TSL.mix(albedo, specular, reflectance).mul(illumination);
  const emitted = [0, 1, 2].map(i => evaluate(emission as Node, i, sample));
  return { emitted, linear: toLinear(reflected.add(TSL.vec3(...emitted))) };
}

// Fill both glare mips with the same highlight, add maximum positive sharpening
// and use the center of the lens (no shading loss).
function lampSensor(linear: ReturnType<typeof toLinear>, gain: number) {
  const exposed = linear.add(linear.sub(0.55).max(0).mul(PHONE.bloom)).add(0.05 * PHONE.sharpen).mul(gain);
  let peak = 0;
  const read = (node: Node, i: number) => {
    if (node.method !== "tanh") return;
    const x = evaluate(node.aNode!, i);
    peak = Math.max(peak, x);
    // A possible float32 lowering of tanh. Infinity / infinity loses the channel.
    const exp = Math.fround(Math.exp(2 * x));
    return (exp - 1) / (exp + 1);
  };
  const rgb = [exposed.r, exposed.g, exposed.b].map(c => evaluate(shoulder(c) as Node, 0, read));
  return { rgb, peak };
}

function bindNight(e: Engine) {
  e.effects = createFx({ glowKey: 2, glow: 0, items: [
    { kind: "night", place: 0, t0: 6, fall: 2, tDawn: 9, rise: 2, pick: null, stars: null, sky: null },
  ] }, 2);
  e.bindLights!(e.effects);
  return (time: number) => e.effects!.update(time, e.refCam.position);
}

test("opal and paper cores outshine nearby gray stone at night and return to daylight at dawn", limit, async t => {
  const { vec3, vec4, float } = TSL;
  const luma = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  for (const item of [festoon({ design: "opal" }), onWall({ design: "opalGlobe" }), lantern({ design: "opalGlobe" }), lantern({ design: "paper" })]) {
    const { e, gfx } = await build([item], t);
    gfx.update(6);
    const at = bindNight(e), mesh = glowing(gfx)[item.design === "paper" ? 1 : 0];
    const day = lampSample(mesh, 0.65, 0).emitted;
    at(8);
    // One gray patch facing the lamp, 30 cm away, with the same probe as the diffuser.
    const { sphere, tint } = e.pieceLights!.night!.lamps[0];
    const pool = nightPoolNode(vec4(sphere), vec4(tint), vec3(sphere.x, sphere.y - 0.3, sphere.z), vec3(0, 1, 0));
    const stone = nightSpillNode(nightDark(vec3(0.65)), pool, float(1));
    const receiver = lampSensor(toLinear(stone), 1).rgb;
    const core = lampSensor(lampSample(mesh, 0.65, 1).linear, 1).rgb;
    assert.ok(luma(core) > 2 * luma(receiver) && core[1] > core[2] + 0.2, item.design + " " + core);
    at(11);
    assert.deepEqual(lampSample(mesh, 0.65, 0).emitted, day);
  }
});

test("every lamp surface stays below the modeled shoulder overflow at day, dusk and night", limit, async t => {
  const white = { level: 0.94, at: [1, 0, 2], normal: [0, 1, 0] };
  const place = readPlace({ name: "", measured: { palette: [], brightness: 0.5, kelvin: 5600, keyLight: null, white } });
  // exposure.py clips auto-exposure and white balance here. Stress even a blue channel with full white tint.
  const gain = 2 ** 0.6 * 1.04, overflow = Math.log(3.4028234663852886e38) / 2;
  const peaks = new Map<string, number>();
  for (const calibrated of [false, true]) for (const color of [undefined, "#ffffff"]) {
    const e = sceneEngine();
    t.after(() => { for (const probe of e.probeTargets ?? []) probe.dispose(); });
    Object.assign(e.renderer, { readRenderTargetPixelsAsync: async (_target: unknown, _x: number, _y: number, w: number, h: number) =>
      Uint16Array.from({ length: w * h * 4 }, (_, i) => THREE.DataUtils.toHalfFloat(i % 4 === 3 ? 1 : white.level)) });
    const gfx = await buildGfx(e, cfg(every.map(it => ({ ...it, color, treat: [] })), calibrated ? { place } : {}));
    gfx.update(6);
    const at = bindNight(e);
    for (const [index, item] of every.entries()) {
      const names = parts[item.design as keyof typeof parts];
      const meshes = glowing({ objects: [gfx.objects[index]] });
      assert.equal(meshes.length, names.length, item.name);
      for (const light of [0.65, white.level / WHITE_ALBEDO]) for (const night of [0, 0.5, 1]) {
        at(6 + 2 * night);
        assert.equal(e.pieceLights!.night!.weight.value, night);
        const brightness: Record<string, number> = {};
        for (const [j, mesh] of meshes.entries()) {
          const name = names[j], label = item.design + "/" + name + " night=" + night;
          const { emitted, linear } = lampSample(mesh, light, night);
          assert.ok(emitted[0] > 0, label);
          if (name === "wire") assert.ok(emitted[0] >= 1.59, label);
          brightness[name] = [0.2126, 0.7152, 0.0722].reduce((v, k, i) => v + k * evaluate(linear as Node, i), 0);
          const { peak, rgb } = lampSensor(linear, gain);
          peaks.set(label, Math.max(peaks.get(label) ?? 0, peak));
          assert.ok(peak <= overflow - 2, `${label} at ${light}: ${peak}`);
          assert.ok(rgb.every(v => Number.isFinite(v) && v >= 0), label);
          if (!calibrated && !color && light === 0.65) {
            // Mutate the built part. Losing only red is the cyan failure from round 1.
            const surface = surfaceOf(mesh), saved = surface.emission;
            try {
              surface.emission = TSL.vec3(1.7, 0, 0);
              const bad = lampSensor(lampSample(mesh, light, night).linear, gain);
              assert.ok(bad.peak > overflow && Number.isNaN(bad.rgb[0]) && bad.rgb.slice(1).every(Number.isFinite), label);
            } finally {
              surface.emission = saved;
            }
          }
          if (["ball", "globe", "inner", "paper", "chimney"].includes(name)) {
            const day = name === "paper" ? 0.68 : name === "chimney" ? (calibrated ? 1.05 : 0.9) : 0.65;
            assert.ok(Math.abs(emitted[0] - (day + night * (1.45 - day))) < 1e-6, label);
            if (night === 1 && !color) {
              assert.ok(rgb[0] > 0.99 && rgb[1] > 0.9 && rgb[1] > rgb[2] + 0.05, label + " " + rgb);
            }
          }
          if (name === "chimney" && !color) {
            const rim = lampSample(mesh, light, night, 0).emitted[0];
            assert.ok(Math.abs(rim - 0.38 * (calibrated ? 1.05 : 0.9)) < 1e-6, label);
            const side = lampSample(mesh, light, night, 0.6).emitted[0];
            if (night === 1) assert.ok(emitted[0] > 1.5 * side, label);
            assert.ok(rgb[0] >= rgb[1] && rgb[1] > rgb[2], rgb.join());
            const normal = [linear.r, linear.g, linear.b].map(c => evaluate(shoulder(c.mul(gain)) as Node, 0));
            assert.ok(normal[0] >= normal[1] && normal[1] > normal[2] + 0.1, normal.join());
          }
        }
        if (brightness.wire) assert.ok(brightness.wire > brightness.glass, JSON.stringify(brightness));
        if (brightness.liner) assert.ok(brightness.glass > brightness.liner, JSON.stringify(brightness));
      }
    }
  }
  assert.equal(peaks.size, 3 * Object.values(parts).flat().length);
  t.diagnostic([...peaks].map(([name, x]) => name + " " + x.toFixed(2)).join(", "));
});

test("a lantern's drawn lamp is dark before on, lit after it, and dark for good when its bulb is dead", limit, async t => {
  for (const design of LANTERN_DESIGN_IDS) for (const make of [lantern, onWall]) {
    const it = make({ design, t0: 0, on: 3, treat: [] }), { gfx } = await build([it], t), lamps = glowing(gfx);
    assert.equal(lamps.length, { carriage: 3, opalGlobe: 2, paper: 2 }[design], design);
    const level = lamps[0].userData.lanternLevel as Level;
    for (const mesh of lamps) {
      const { emission } = surfaceOf(mesh), { opacityNode } = mesh.material as InstanceType<typeof THREE.MeshBasicNodeMaterial>;
      assert.equal(mesh.userData.lanternLevel, level);
      assert.ok(reads(emission).nodes.has(level), `${design}: its glow follows the lamp`);
      if (opacityNode) assert.ok(reads(opacityNode).nodes.has(level), `${design}: so does its haze`);
    }
    for (const [at, value] of [[0, 0], [2.99, 0], [3.1, lanternState(it, 3.1).lit], [3.3, 1], [8, 1], [1, 0]]) {
      gfx.update(at);
      assert.equal(level.value, value, `${design} at ${at} s`);
    }
    assert.ok(lanternState(it, 3.1).lit > 0.3);
  }
  const drawn = await Promise.all(Array.from({ length: 30 }, async (_, seed) => {
    const { e, gfx } = await build([lantern({ treat: ["deadBulbs"], seed: seed * 7919 })], t);
    gfx.update(8);
    assert.equal((glowing(gfx)[0].userData.lanternLevel as Level).value, Number(power(e) > 0), "the glass and the scan agree");
    return power(e) > 0;
  }));
  assert.equal(new Set(drawn).size, 2);
});

test("a hanging lantern swings about its hook as planned while its fixing stays still, and a globe on a wall is stiff", limit, async t => {
  for (const design of LANTERN_DESIGN_IDS) for (const make of [lantern, onWall]) {
    const it = make({ design, wind: 1, treat: [] }), { gfx } = await build([it], t);
    const hanging = glowing(gfx)[0].parent!, stiff = make === onWall && design === "opalGlobe";
    const [fixing, ...more] = meshesOf(gfx).filter(m => m.parent !== hanging);
    assert.ok(fixing && more.length === 0, "all but the fixing hangs");
    const still = fixing.matrixWorld.clone(), leans: number[] = [];
    for (const s of [2, 2.4, 3.1, 5.6]) {
      gfx.update(it.t0 + s);
      fixing.updateWorldMatrix(true, false);
      if (leans.length) assert.deepEqual(fixing.matrixWorld.elements, still.elements);
      still.copy(fixing.matrixWorld);
      leans.push(hanging.rotation.x);
      assert.ok(Math.abs(hanging.rotation.x - lanternState(it, s).swing) < 1e-9);
      assert.deepEqual(hanging.position.toArray(), lanternLayout(it).pivot);
    }
    if (stiff) assert.deepEqual(leans.map(v => v + 0), [0, 0, 0, 0]);
    else assert.ok(Math.max(...leans) - Math.min(...leans) > 0.01, `${design}: ${leans}`);
  }
});

test("every glowing part of a string follows its own bulb, and only the failing one stutters, in the glass as in the light", limit, async t => {
  for (const design of FESTOON_DESIGN_IDS) for (const treat of [[], ["flicker"], ["flicker", "deadBulbs"]]) {
    const { gfx } = await build([festoon({ design, treat, seed: 3 })], t), lamps = glowing(gfx), { festoonLit, festoonFails } = lamps[0].userData;
    assert.equal(lamps.length, { filament: 3, shaded: 4, opal: 2 }[design]);
    gfx.update(8);
    const fails = [...festoonFails as Float32Array], lit = [...festoonLit as Float32Array];
    assert.equal(fails.filter(v => v === 1).length, Number(treat.length > 0));
    assert.equal(fails.filter(v => v === 0).length, fails.length - Number(treat.length > 0));
    if (treat.length) assert.equal(lit[fails.indexOf(1)], 1, "a bulb that is lit");
    for (const mesh of lamps) {
      const s = surfaceOf(mesh), { nodes, arrays } = reads(s.emission);
      assert.ok(arrays.has(festoonLit), `${design}: its glow follows its bulb`);
      assert.equal(nodes.has(s.clock), treat.length > 0, `${design}: it stutters by the film's clock`);
      assert.equal(arrays.has(festoonFails), treat.length > 0, `${design}: at the failing bulb alone`);
    }
  }
  for (const design of LANTERN_DESIGN_IDS) for (const treat of [[], ["flicker"]]) {
    const { gfx } = await build([lantern({ design, treat })], t);
    for (const mesh of glowing(gfx)) assert.equal(reads(surfaceOf(mesh).emission).nodes.has(surfaceOf(mesh).clock), treat.length > 0, design);
  }
});

test("a string's light has the color of the bulbs that are lit", limit, async t => {
  const it = festoon({ t0: 0, on: 2, treat: ["festive"], seed: 3 }), { e, gfx } = await build([it], t);
  const { festoonLit, festoonTints } = glowing(gfx)[0].userData as { festoonLit: Float32Array; festoonTints: Float32Array };
  assert.ok(glowing(gfx).every(mesh => reads(surfaceOf(mesh).emission).arrays.has(festoonTints)), "the glass has them too");
  const share = (c: number[]) => c.map(v => v / (c[0] + c[1] + c[2]));
  const seen = [2.05, 2.2, 2.35, 8].map(at => {
    gfx.update(at);
    const total = festoonLit.reduce((a, b) => a + b, 0);
    const lit = spillTint([0, 1, 2].map(k => festoonLit.reduce((sum, w, i) => sum + w * festoonTints[3 * i + k], 0) / total) as V3);
    const light = share(e.pieceLights!.slots[0].radiance.value.toArray());
    share(lit).forEach((v, k) => assert.ok(Math.abs(light[k] - v) < 1e-4, `at ${at} s: ${light} for ${share(lit)}`));
    return light;
  });
  assert.ok(Math.abs(seen[0][0] - seen[3][0]) > 0.02, "the first bulb's color is not the whole string's");
});

test("nine strings share a film's eight lights, and the log says which merged", limit, async t => {
  const log = t.mock.method(console, "log", () => {});
  const items = Array.from({ length: 9 }, (_, i) => festoon({ name: `s${i}`, from: { u: 0, v: 4 * i + (i === 8 ? -3 : 0), y: 3 }, to: { u: 5, v: 4 * i + (i === 8 ? -3 : 0), y: 3 } }));
  const { e } = await build(items, t);
  assert.equal(e.pieceLights!.slots.length, 8);
  const line = lightsLine(budgetLights(items.flatMap(it => lightSpots(it, "filament")).map(s => ({ ...s, color: [1, 1, 1], radius: 1, power: () => 1 }))));
  assert.equal(line, "lights: 8 (merged: s7+s8)");
  assert.ok(log.mock.calls.some(call => call.arguments[0] === `gfx-${line}`));
});

test("dead bulbs, flicker, festive and neglect change the lamps and the light with them, and [] changes nothing", limit, async t => {
  const levels = async (item: GfxItem, times = [8]) => {
    const { e, gfx } = await build([item], t), out: number[] = [];
    for (const time of times) { gfx.update(time); out.push(power(e)); }
    const lit = meshesOf(gfx).map(m => m.userData.festoonLit as Float32Array).find(Boolean);
    const pools = e.pieceLights!.night!.lamps;
    if (lit) assert.deepEqual(pools.map(l => l.tint.x > 0), Array.from(lit, level => level > 0));
    else assert.equal(pools[0].tint.x > 0, out.at(-1)! > 0);
    return { out, lit: lit && [...lit], state: stateOf({ e, gfx }), color: e.pieceLights!.slots[0].radiance.value.toArray() };
  };
  const plain = await levels(festoon({ treat: [], seed: 3 })), dead = await levels(festoon({ treat: ["deadBulbs"], seed: 3 }));
  const n = dead.lit!.length, dark = dead.lit!.filter(v => v === 0).length;
  assert.equal(dark, Math.max(1, Math.round(n * 0.12)));
  assert.ok(Math.abs(dead.out[0] / plain.out[0] - (n - dark) / n) < 0.02);
  const times = [8, 8.013, 8.041, 8.09, 8.13];
  for (const make of [festoon, lantern]) {
    const steady = await levels(make({ treat: [] }), times), failing = await levels(make({ treat: ["flicker"] }), times);
    assert.ok(new Set(steady.out.map(v => v.toFixed(6))).size === 1);
    assert.ok(new Set(failing.out.map(v => v.toFixed(6))).size > 2 && Math.max(...failing.out) <= steady.out[0] * 1.02);
    assert.notDeepEqual((await levels(make({ treat: ["festive"] }))).color, (await levels(make({ treat: [] }))).color);
    assert.notEqual((await levels(make({ treat: ["neglected"] }))).state, (await levels(make({ treat: [] }))).state);
    assert.equal((await levels(make({ treat: [], theme: "horror" } as never))).state, (await levels(make({ treat: [] }))).state);
  }
  // one lamp is dark or lit whole, by its seed, and its light with it
  const lamps = await Promise.all(Array.from({ length: 30 }, (_, seed) => levels(lantern({ treat: ["deadBulbs"], seed: seed * 7919 }))));
  const out = lamps.filter(v => v.out[0] === 0).length;
  assert.ok(out > 0 && out < 15, `${out} of 30 dark`);
});

// ------------------------------------------------------------------------------------------------ in the frame
test("a string counts as in frame with three of nine points along it in view, and a ticker as before", limit, () => {
  // a 9:16 lens 10 m from a 10 m string, turned level; its frame is `share` of the string wide
  const string = festoon({ from: { u: -5, v: 0, y: 1.5 }, to: { u: 5, v: 0, y: 1.5 }, sag: 0.05 });
  const lens = (share: number) => ({ frameSize: [1080, 1920] as [number, number], hFov: 2 * Math.atan(share * 5 / 10) * 180 / Math.PI });
  const pose = { pos: world(0, 10, 1.5), quat: [0, 0, 0, 1] as [number, number, number, number] };
  assert.equal(inFrame(string, pose, lens(0.4)), true);
  assert.equal(inFrame(string, pose, lens(0.2)), false);
  const band = { kind: "ticker", name: "band", t0: 0, from: { u: -5, v: 0 }, to: { u: 5, v: 0 }, y: 1.5, message: "A", faceToward: { u: 0, v: 5 } } as TickerItem;
  assert.equal(inFrame(band, pose, lens(0.4)), true);
  assert.equal(inFrame(band, pose, lens(0.2)), false);
  assert.ok(Math.abs(tickerFrame(band).w - 9.955) < 1e-6);
  assert.equal(inFrame(lantern({ at: { u: 0, v: 0, y: 2.4 } }), pose, lens(0.4)), true);
});

test("both kinds have a face, an anchor and a facing, and bad settings stop the film by name", limit, () => {
  const it = festoon(), { corners, center, capM } = faceOf(it), { low } = festoonLayout(it);
  assert.equal(capM, 0);
  assert.deepEqual(corners.map(c => +c[1].toFixed(6)), [3.5, 3.1, low, low].map(v => +v.toFixed(6)));
  const middle = festoonPoints(it)[4];
  assert.ok(Math.abs(center[0] - middle[0]) < 1e-9 && center[1] < middle[1] && center[1] > low);
  assert.deepEqual(anchorRoom(it), [-0.5, 1.5, 0]);
  assert.deepEqual(anchorRoom(lantern()), [1, 2, 4]);
  assert.equal(mainFacing(it, center), undefined);
  assert.equal(mainFacing(lantern(), center), undefined);
  assert.deepEqual(mainFacing(onWall(), center)!.map(v => +v.toFixed(6)), world(0.6, -0.8, 0).map(v => +v.toFixed(6)));
  const cam = { fps: 30, frames: 60, frameSize: [1080, 1920] as [number, number], hFov: 40, pose: () => ({ pos: [0, 1.5, 0] as V3, quat: [0, 0, 0, 1] as [number, number, number, number] }) };
  assert.throws(() => resolveGfx(cfg([festoon({ sag: 9 })]), cam), /graphic "string" \(festoon\): sag must be between/);
  assert.throws(() => resolveGfx(cfg([lantern({ size: 9 })]), cam), /graphic "lamp" \(lantern\): size must be between/);
  assert.equal(resolveGfx(cfg([festoon({ wake: { within: 5 } })]), cam).items[0].t0, 1);
});

test("a lantern beside an old piece leaves it as it was", limit, async t => {
  const marquee = { kind: "marquee", name: "show", t0: 0, at: { u: 7, v: 4, y: 2 }, normal: { u: -1, v: 0 }, text: "OPEN" } as MarqueeItem;
  t.mock.method(globalThis, "fetch", () => { throw new Error("no network"); });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const loaded = [{ family: "Gfx Head", status: "loaded" }, { family: "Gfx Body", status: "loaded" }];
  Object.defineProperty(globalThis, "document", { configurable: true, value: { fonts: loaded } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "document", previous); else delete (globalThis as { document?: unknown }).document; });
  const alone = await build([marquee], t), beside = await build([marquee, festoon(), lantern()], t);
  const only = ({ e, gfx }: Awaited<ReturnType<typeof build>>) => { gfx.update(6); return stateOf({ e: { ...e, pieceLights: undefined } as Engine, gfx: { objects: [gfx.objects[0]] } }); };
  assert.equal(alone.e.pieceLights!.night, undefined);
  assert.equal(only(beside), only(alone));
  assert.deepEqual(beside.e.pieceLights!.slots[0].radiance.value.toArray(), alone.e.pieceLights!.slots[0].radiance.value.toArray());
});

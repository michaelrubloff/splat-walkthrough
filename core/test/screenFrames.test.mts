import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Engine } from "../src/phone.ts";
import type { GfxConfig } from "../src/gfxPlan.ts";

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
const { frameIndex, frameFile, loadScreenFrames, pageIo } = await import("../src/kinds/screenFrames.ts");
const { buildGfx } = await import("../src/gfx.ts");
hook.deregister();

const limit = { timeout: 10000 };
const FPS = 30;
const manifest = (count = 300) => ({ fps: FPS, count, w: 64, h: 36,
  avg: Array.from({ length: count }, (_, i) => [i / count, 0.5, 1 - i / count]) });
type Bitmap = { url: string; closed: boolean; width: number; height: number; close(): void };

/** Files served from memory; each image load waits until `release` lets it finish (in any order). */
function fakeIo(m: unknown = manifest()) {
  const asked: string[] = [];
  const waiting: { url: string; done: () => void }[] = [];
  let hold = false;
  return {
    asked, waiting,
    holdImages(on: boolean) { hold = on; },
    io: {
      json: async (url: string) => {
        if (!url.endsWith("/manifest.json")) throw new Error(`unexpected ${url}`);
        return structuredClone(m);
      },
      image: (url: string) => new Promise<Bitmap>(resolve => {
        asked.push(url);
        const bitmap = { url, closed: false, width: 64, height: 36, close() { this.closed = true; } };
        if (hold) waiting.push({ url, done: () => resolve(bitmap) });
        else resolve(bitmap);
      }),
    },
  };
}
const url = (file: string) => `screens/pattern/${file}`;
const shown = (frames: { texture: { image: unknown } }) => (frames.texture.image as Bitmap | null)?.url;

test("film frame N of a 30 fps film shows clip frame N - 60 when the screen comes on at t = 2", limit, () => {
  for (let n = 60; n < 360; n++) {
    assert.equal(frameIndex(n / FPS, 2, FPS, 300), n - 60, `frame ${n}`);
    // the time as the engines compute it (track frame / fps), and a hair under it
    assert.equal(frameIndex((n * (1 / FPS)), 2, FPS, 300), n - 60, `frame ${n} (product)`);
    assert.equal(frameIndex(n / FPS - 1e-9, 2, FPS, 300), n - 60, `frame ${n} (under)`);
  }
});

test("before the screen comes on it holds the first frame, after the clip the last", limit, () => {
  assert.equal(frameIndex(0, 2, FPS, 300), 0);
  assert.equal(frameIndex(1.99, 2, FPS, 300), 0);
  assert.equal(frameIndex(12, 2, FPS, 300), 299);
  assert.equal(frameIndex(100, 2, FPS, 300), 299);
  assert.equal(frameIndex(2 + 0.5 / FPS, 2, FPS, 300), 0);
  assert.equal(frameIndex(2 + 1 / FPS, 2, FPS, 300), 1);
  // a clip resampled to 24 fps in a film of the same rate, coming on at a time between frames
  assert.equal(frameIndex(3.5, 1.25, 24, 100), 54);
  assert.equal(frameFile(0), "00000.jpg");
  assert.equal(frameFile(299), "00299.jpg");
});

/** floor(a / b) for whole numbers, exactly. */
const div = (a: number, b: number) => {
  let q = Math.floor(a / b);
  while ((q + 1) * b <= a) q++;
  while (q * b > a) q--;
  return q;
};

test("a clip at another rate than the film's: film frame N shows the clip frame on display at that moment", limit, () => {
  // film fps F, clip fps f as a fraction num/den, the screen on at film frame on (tOn = on / F)
  for (const [F, num, den, on] of [[30, 24, 1, 60], [30, 25, 1, 60], [24, 30, 1, 48], [60, 30, 1, 120],
    [25, 30, 1, 50], [30, 30000, 1001, 60], [30, 60, 1, 45]]) {
    const f = num / den, tOn = on / F, count = 10000;
    for (let n = on; n < on + 12 * F; n++) {
      // seconds since tOn = (n - on) / F; clip frames shown = floor((n - on) * f / F) = floor((n - on) * num / (F * den))
      const expected = div((n - on) * num, F * den);
      assert.equal(frameIndex(n / F, tOn, f, count), expected, `film ${F} fps frame ${n}, clip ${f} fps`);
    }
  }
});

test("prepare loads the frame for film time t, once, and the result depends on t alone", limit, async () => {
  const a = fakeIo();
  const frames = await loadScreenFrames(url, 2, a.io);
  assert.deepEqual(frames.manifest, manifest());
  assert.equal(frames.texture.colorSpace, THREE.NoColorSpace);
  assert.equal(frames.texture.flipY, false);
  await frames.prepare(200 / FPS);
  assert.equal(shown(frames), "screens/pattern/00140.jpg");
  const version = frames.texture.version;
  await frames.prepare(200 / FPS); // the same frame again: nothing is loaded or uploaded
  assert.equal(a.asked.length, 1);
  assert.equal(frames.texture.version, version);
  // seeking about: 9 s, then 2 s, then 6 s shows what 6 s shows on its own
  for (const t of [9, 2, 6]) await frames.prepare(t);
  const b = fakeIo();
  const fresh = await loadScreenFrames(url, 2, b.io);
  await fresh.prepare(6);
  assert.equal(shown(frames), shown(fresh));
  assert.equal(shown(fresh), "screens/pattern/00120.jpg");
  assert.deepEqual(frames.avgAt(6), manifest().avg[120]);
  assert.deepEqual(frames.avgAt(0), manifest().avg[0]);
  // a frame replaced on the texture is released
  const first = a.asked.length;
  assert.ok(first >= 4);
  frames.dispose();
  assert.equal((frames.texture.image as Bitmap | null)?.closed ?? true, true);
});

test("when two frames load at once the one asked for last stays, whichever finishes first", limit, async () => {
  const a = fakeIo();
  const frames = await loadScreenFrames(url, 0, a.io);
  a.holdImages(true);
  const first = frames.prepare(10 / FPS);
  const second = frames.prepare(20 / FPS);
  assert.deepEqual(a.waiting.map(w => w.url), ["screens/pattern/00010.jpg", "screens/pattern/00020.jpg"]);
  a.waiting[1].done();
  await second;
  a.waiting[0].done();
  await first;
  assert.equal(shown(frames), "screens/pattern/00020.jpg");
});

test("a missing frame file stops the frame, naming the file; the texture keeps no new picture", limit, async () => {
  const a = fakeIo();
  const frames = await loadScreenFrames(url, 2, a.io);
  await frames.prepare(200 / FPS);
  const version = frames.texture.version;
  const missing = { ...a.io, image: async (u: string) => {
    if (u.endsWith("00141.jpg")) throw new Error("HTTP 404");
    return a.io.image(u);
  } };
  const broken = await loadScreenFrames(url, 2, missing);
  await broken.prepare(200 / FPS);
  const before = { image: broken.texture.image, version: broken.texture.version };
  await assert.rejects(broken.prepare(201 / FPS), { message: "screen frame screens/pattern/00141.jpg: HTTP 404" });
  assert.equal(broken.texture.image, before.image);
  assert.equal(broken.texture.version, before.version);
  // the next frame that exists loads as usual, and the missing one is asked for again, not taken as shown
  await broken.prepare(202 / FPS);
  assert.equal(shown(broken), "screens/pattern/00142.jpg");
  await assert.rejects(broken.prepare(201 / FPS), /00141\.jpg/);
  assert.equal(frames.texture.version, version);
  // the same through the page's fetch: a 404 is an error, never an empty picture
  const g = globalThis as Record<string, unknown>;
  const saved = { fetch: g.fetch, createImageBitmap: g.createImageBitmap };
  let decoded = 0;
  g.fetch = async () => new Response("", { status: 404 });
  g.createImageBitmap = async () => { decoded++; return { width: 1, height: 1, close() {} }; };
  try {
    const fromPage = await loadScreenFrames(url, 0, { json: async () => manifest(), image: pageIo.image });
    await assert.rejects(fromPage.prepare(0), { message: "screen frame screens/pattern/00000.jpg: HTTP 404" });
    assert.equal(fromPage.texture.image, null);
    assert.equal(decoded, 0);
  } finally {
    Object.assign(g, saved);
  }
});

test("a manifest that does not match its frames stops with the screen's name", limit, async () => {
  const bad = [
    [{ ...manifest(), count: 0, avg: [] }, /count/],
    [{ ...manifest(), fps: 0 }, /fps/],
    [{ ...manifest(), avg: manifest().avg.slice(1) }, /avg/],
    [{ ...manifest(), w: -1 }, /size/],
  ] as const;
  for (const [m, words] of bad) {
    await assert.rejects(loadScreenFrames(url, 0, fakeIo(m).io), (err: Error) =>
      words.test(err.message) && err.message.includes("screens/pattern/manifest.json"));
  }
  const missing = { json: async () => { throw new Error("HTTP 404"); }, image: fakeIo().io.image };
  await assert.rejects(loadScreenFrames(url, 0, missing), /screens\/pattern\/manifest\.json.*tools\/screenframes\.py/);
});

// ------------------------------------------------------------------------------------- the debug test screen
const engine = () => ({
  scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(),
  splats: Object.assign(new THREE.Object3D(), { collection: SplatCollection.EMPTY }),
  layers: [[]], gpu: { backend: "webgpu" }, clear: 0, fileUrl: (file: string) => `assets/${file}`,
} as unknown as Engine);
const noItems = { items: [], light: { exposure: 1, wb: [1, 1, 1] as const }, textured: false,
  fonts: { head: "Arial", headWeight: 800, body: "Arial", bodyWeight: 500 },
  colors: { plate: "#20242a", accent: "#d97b29", ink: "#f2efe8", inkDim: "#b8bec6" } } as GfxConfig;
/** fetch and createImageBitmap as the page has them, serving the manifest and recording the frames asked for. */
async function withBrowserIo<T>(run: (asked: string[]) => Promise<T>) {
  const asked: string[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { fetch: g.fetch, createImageBitmap: g.createImageBitmap };
  g.fetch = async (u: string) => {
    asked.push(u);
    if (u.endsWith("manifest.json")) return new Response(JSON.stringify(manifest()));
    if (u.endsWith(".jpg")) return new Response(new Blob([u]));
    return new Response("", { status: 404 });
  };
  g.createImageBitmap = async (blob: Blob, options: ImageBitmapOptions) => {
    assert.deepEqual(options, { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" });
    return { url: await blob.text(), width: 64, height: 36, close() {} };
  };
  try { return await run(asked); } finally { Object.assign(g, saved); }
}

test("debug.screenTest rides in front of the lens, comes on at tOn and loads its frame per film time", limit, async () => {
  await withBrowserIo(async asked => {
    const e = engine();
    e.debugScreenTest = { name: "pattern", tOn: 2 };
    const gfx = await buildGfx(e, noItems);
    assert.equal(gfx.objects.length, 1);
    const [quad] = gfx.objects as InstanceType<typeof THREE.Mesh>[];
    assert.equal(quad.parent, e.refCam);
    assert.equal(e.refCam.parent, e.scene);
    assert.deepEqual(quad.position.toArray(), [0, 0, -0.35]);
    quad.geometry.computeBoundingBox();
    const size = quad.geometry.boundingBox!.getSize(new THREE.Vector3());
    assert.ok(Math.abs(size.x - 0.3) < 1e-6 && Math.abs(size.y - 0.3 * 36 / 64) < 1e-6); // float32 positions
    await gfx.prepare(1);
    gfx.update(1);
    assert.equal(quad.visible, false);
    await gfx.prepare(200 / FPS);
    gfx.update(200 / FPS);
    assert.equal(quad.visible, true);
    assert.equal(asked.at(-1), "assets/screens/pattern/00140.jpg");
    const map = (quad.material as InstanceType<typeof THREE.MeshBasicNodeMaterial>).map!;
    assert.equal((map.image as { url: string }).url, "assets/screens/pattern/00140.jpg");
    gfx.setVisible(false);
    gfx.update(200 / FPS);
    assert.equal(quad.visible, false);
    // built again on the same page: the new quad rides the lens, the old one is gone
    const again = await buildGfx(e, noItems);
    assert.equal(quad.parent, null);
    assert.equal(again.objects[0].parent, e.refCam);
    assert.equal(e.refCam.parent, e.scene);
    // and without the screen the lens leaves the scene
    e.debugScreenTest = undefined;
    await buildGfx(e, noItems);
    assert.equal(again.objects[0].parent, null);
    assert.equal(e.refCam.parent, null);
  });
});

test("debug.screenTest at a point in the scan faces its normal", limit, async () => {
  await withBrowserIo(async () => {
    const e = engine();
    e.debugScreenTest = { name: "pattern", tOn: 0, at: { u: 1, v: 2, y: 1.5 }, normal: { u: 0, v: -1 }, w: 1.6 };
    const gfx = await buildGfx(e, noItems);
    const [quad] = gfx.objects;
    assert.equal(quad.parent, e.scene);
    assert.equal(e.refCam.parent, null);
    assert.deepEqual(quad.position.toArray().map(v => Math.round(v * 1e9) / 1e9), [1, 1.5, 2]);
    const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(quad.quaternion);
    assert.ok(facing.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9);
  });
});

test("a film with no items and no debug screen builds nothing and loads nothing", limit, async () => {
  await withBrowserIo(async asked => {
    const e = engine();
    const before = [...e.scene.children];
    const gfx = await buildGfx(e, noItems);
    await gfx.prepare(3);
    gfx.update(3);
    assert.deepEqual(gfx.objects, []);
    assert.deepEqual(e.scene.children, before);
    assert.deepEqual(asked, []);
  });
});

test("debug.screenTest names a plain folder and needs the engine's file URLs", limit, async () => {
  await withBrowserIo(async () => {
    const e = engine();
    e.debugScreenTest = { name: "../x", tOn: 0 };
    await assert.rejects(buildGfx(e, noItems), /debug\.screenTest.*name/);
    const bare = { ...engine(), fileUrl: undefined } as Engine;
    bare.debugScreenTest = { name: "pattern", tOn: 0 };
    await assert.rejects(buildGfx(bare, noItems), /debug\.screenTest.*file/);
  });
});

test("a looping screen loads the wrapped frame past the clip's end; a holding one keeps the last", limit, async () => {
  const held = await loadScreenFrames(url, 2, fakeIo(manifest(90)).io);
  const looped = await loadScreenFrames(url, 2, fakeIo(manifest(90)).io, true);
  for (const frames of [held, looped]) await frames.prepare(2 + 100 / FPS); // frame 100 of a 90-frame clip
  assert.equal(shown(held), "screens/pattern/00089.jpg");
  assert.equal(shown(looped), "screens/pattern/00010.jpg");
  assert.equal(looped.index(2 + 185 / FPS), 5);
  assert.deepEqual(looped.avgAt(2 + 100 / FPS), manifest(90).avg[10]);
  assert.equal(looped.index(1), 0, "before tOn the first frame is loaded, ready for it");
});

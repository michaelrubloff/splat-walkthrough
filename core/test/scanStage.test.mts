import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import type { ArrayData as Table, TypedArray } from "@sparkjsdev/radix";
import type { WebGPURenderer } from "three/webgpu";

const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
} });
after(() => hook.deregister());
const { ArrayData, GpuArrays, Sh, Splats } = await import("@sparkjsdev/radix");
const { createScanStage, uploadBase } = await import("../src/scanStage.ts");
const timeout = { timeout: 30_000 };

type Stored = { name: string; width: number; height: number; layers: Map<number, Uint8Array>; writes: number };

// Radix's own GpuArrays run. Only the device is a stand-in: writeTexture copies the bytes it is given to plain arrays.
function fakeGpu() {
  const textures = new Map<object, Stored>();
  const writeTexture = (
    { texture, origin }: { texture: Stored; origin: { x: number; y: number; z: number } }, values: TypedArray,
    { offset, bytesPerRow, rowsPerImage }: { offset: number; bytesPerRow: number; rowsPerImage: number },
    size: { width: number; height: number; depthOrArrayLayers: number },
  ) => {
    assert.equal(size.depthOrArrayLayers, 1);
    assert.equal(rowsPerImage, size.height);
    assert.ok(origin.x + size.width <= texture.width && origin.y + size.height <= texture.height);
    const texel = bytesPerRow / size.width;
    const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
    assert.ok(offset + bytesPerRow * size.height <= bytes.length, "a write reads past its data");
    let layer = texture.layers.get(origin.z);
    if (!layer) texture.layers.set(origin.z, layer = new Uint8Array(texture.width * texture.height * texel));
    for (let row = 0; row < size.height; row++) {
      layer.set(bytes.subarray(offset + row * bytesPerRow, offset + (row + 1) * bytesPerRow),
        ((origin.y + row) * texture.width + origin.x) * texel);
    }
    texture.writes++;
  };
  const renderer = {
    initTexture(texture: { name: string; image: { width: number; height: number } }) {
      textures.set(texture, { name: texture.name, width: texture.image.width, height: texture.image.height, layers: new Map(), writes: 0 });
    },
    backend: { isWebGPUBackend: true, device: { queue: { writeTexture } }, get: (texture: object) => ({ texture: textures.get(texture) }) },
  } as unknown as WebGPURenderer;
  const named = (test: RegExp) => [...textures.values()].filter(s => test.test(s.name));
  const contents = () => Object.fromEntries([...textures.values()].map(s => [s.name, [...s.layers].sort(([a], [b]) => a - b)]));
  return { renderer, named, contents };
}

function scan(count: number, degree: 1 | 2 | 3 | 4 = 3, seed = 1) {
  const data = Splats.make(count) as unknown as Table;
  Sh.add(data, "ext", degree);
  const name = Sh.bundleName("ext");
  for (const bundle of Object.values(data.bundles)) {
    for (const { data: values } of Object.values(bundle.channels)) {
      for (let i = 0; i < values.length; i++) values[i] = seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    }
  }
  return { data, name };
}
const shTextures = /Sh_/;
const resolved = Promise.resolve();

// A row is 1024 splats here and a slice starts on 4096. 12288 splats make layers of 4 rows.
for (const count of [1, 1023, 4096, 4097, 8192, 9000, 12288, 13000, 20480, 40961]) {
  for (const slice of [undefined, 4096, 5000]) {
    test(`base and ${slice ?? "default"} slices fill the textures of ${count} splats like fromData`, timeout, async () => {
      const { data, name } = scan(count);
      const whole = fakeGpu(), staged = fakeGpu();
      const expected = GpuArrays.fromData(whole.renderer, data);
      const arrays = uploadBase(staged.renderer, data, name);
      const stage = createScanStage([{ data, arrays, bundle: name, loaded: resolved }], () => {}, slice);
      await stage.loaded;
      let steps = 1;
      while (!stage.step()) steps++;
      const rows = slice === undefined ? 262144 : slice === 4096 ? 4096 : 8192;
      assert.equal(steps, Math.ceil(count / rows));
      assert.deepEqual(staged.contents(), whole.contents());
      assert.equal(arrays.count, expected.count);
      assert.equal(arrays.capacity, expected.capacity);
      assert.deepEqual(Object.keys(arrays.bundles), Object.keys(expected.bundles));
      assert.deepEqual(arrays.bundle(name).meta, expected.bundle(name).meta);
    });
  }
}

test("the base upload makes the SH textures and copies nothing into them", timeout, () => {
  const { data, name } = scan(9000);
  data.bundles[name].meta.note = "kept";
  const gpu = fakeGpu();
  const arrays = uploadBase(gpu.renderer, data, name);
  const sh = gpu.named(shTextures);
  assert.equal(sh.length, Object.keys(data.bundles[name].channels).length);
  assert.ok(sh.every(s => s.writes === 0));
  assert.ok(gpu.named(/./).filter(s => !sh.includes(s)).every(s => s.writes > 0));
  assert.equal(arrays.bundle(name).meta.note, "kept");
  assert.equal(arrays.count, 9000);
});

test("SH that arrives after the base upload is what the slices send", timeout, async () => {
  const { data, name } = scan(5000);
  const whole = fakeGpu(), staged = fakeGpu();
  GpuArrays.fromData(whole.renderer, data);
  const late = Object.values(data.bundles[name].channels).map(c => [c.data, c.data.slice()] as const);
  for (const [values] of late) values.fill(0);
  const arrays = uploadBase(staged.renderer, data, name);
  const loaded = new Promise<void>(resolve => setTimeout(() => {
    for (const [values, copy] of late) values.set(copy as never);
    resolve();
  }, 5));
  const stage = createScanStage([{ data, arrays, bundle: name, loaded }], () => {}, 4096);
  await stage.loaded;
  while (!stage.step());
  assert.deepEqual(staged.contents(), whole.contents());
});

test("two scans switch together, once, after the last slice of both", timeout, async () => {
  const one = scan(9000, 3, 1), two = scan(4097, 1, 2), other = scan(5);
  const first = fakeGpu(), second = fakeGpu();
  let shown = 0;
  const parts = [[one, first], [two, second]] as const;
  const stage = createScanStage(parts.map(([{ data, name }, gpu]) =>
    ({ data, bundle: name, arrays: uploadBase(gpu.renderer, data, name), loaded: resolved })), () => {
    shown++;
    assert.ok([...first.named(shTextures), ...second.named(shTextures)].every(s => s.writes));
    assert.equal(stage.done, false);
  }, 4096);
  await stage.loaded;
  for (let i = 0; i < 4; i++) {
    assert.equal(stage.step(), false);
    assert.equal(shown, 0);
    assert.equal(stage.done, false);
    assert.ok(stage.incomplete(one.data) && stage.incomplete(two.data));
  }
  assert.equal(stage.step(), true);
  assert.equal(stage.step(), true);
  assert.equal(shown, 1);
  assert.equal(stage.done, true);
  assert.ok(!stage.incomplete(one.data) && !stage.incomplete(two.data));
  assert.equal(stage.incomplete(other.data), false);
});

test("a slice before the scan is read throws, and an unstaged table is never incomplete", timeout, async t => {
  const { data, name } = scan(10);
  const unhandled = t.mock.fn();
  process.on("unhandledRejection", unhandled);
  t.after(() => process.off("unhandledRejection", unhandled));
  const arrays = uploadBase(fakeGpu().renderer, data, name);
  const stage = createScanStage([{ data, arrays, bundle: name, loaded: Promise.reject(Error("cut")) }], () => assert.fail());
  assert.throws(() => stage.step(), /still being read/);
  assert.equal(stage.incomplete(data), true);
  assert.equal(stage.incomplete(new ArrayData()), false);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(unhandled.mock.callCount(), 0);
  await assert.rejects(stage.loaded, /cut/);
  assert.throws(() => stage.step(), /still being read/);
  assert.equal(stage.done, false);
});

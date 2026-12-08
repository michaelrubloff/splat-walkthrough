import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The starter shares the dependencies installed for review.
const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, name === "@sparkjsdev/radix/core" ? { ...context, parentURL: review } : context);
} });
const { SplatFiles } = await import("@sparkjsdev/radix/core");
const { decodePlyStream, loadPlyStream } = await import("../src/plyStream.ts");
hook.deregister();

const scalar = {
  char: [1, "setInt8"], uint8: [1, "setUint8"], int16: [2, "setInt16"], ushort: [2, "setUint16"],
  int: [4, "setInt32"], uint32: [4, "setUint32"], float: [4, "setFloat32"], float64: [8, "setFloat64"],
} as const;
type Property = [string, keyof typeof scalar];
const floats = (names: string[]): Property[] => names.map(name => [name, "float"]);
const standard = floats("x y z scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 opacity f_dc_0 f_dc_1 f_dc_2".split(" "));
const rest = (n: number) => floats(Array.from({ length: n }, (_, i) => `f_rest_${i}`));

function ply(fields: Property[], count: number) {
  const header = new TextEncoder().encode([
    "ply", "format binary_little_endian 1.0", "comment scan fixture", "element prefix 3", "property uchar extra",
    `element vertex ${count}`, ...fields.map(([name, type]) => `property ${type} ${name}`),
    "element trailer 1", "property int tag", "end_header", "",
  ].join("\r\n"));
  const stride = fields.reduce((sum, [, type]) => sum + scalar[type][0], 0);
  const bytes = new Uint8Array(header.length + 3 + count * stride + 4);
  bytes.set(header);
  const view = new DataView(bytes.buffer);
  let at = header.length + 3;
  let seed = 23;
  for (let i = 0; i < count; i++) {
    for (const [, type] of fields) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const [size, put] = scalar[type];
      view[put](at, type.startsWith("float") ? seed / 2 ** 30 - 2 : seed, true);
      at += size;
    }
  }
  return bytes;
}

function chunks(bytes: Uint8Array, size: number) {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, at + size));
      at += size;
    },
  });
}

const mixed: Property[] = [
  ["ignored", "uint32"], ["ny", "float64"], ["roughness", "ushort"], ["nx", "int16"],
  ["metalness", "uint8"], ["nz", "char"], ...rest(24).reverse(), ...standard.slice().reverse(),
];
const points: Property[] = [
  ["blue", "ushort"], ["x", "int"], ["y", "int16"], ["z", "float64"], ["green", "char"], ["red", "uint8"], ["alpha", "uint32"],
];
for (const [name, bytes, sh] of [
  ["degree 3", ply([...standard, ...rest(45)], 1000), true],
  ["no SH", ply(standard, 31), true],
  ["shuffled degree 2 and extra properties", ply(mixed, 49), true],
  ["degree 1", ply([...standard, ...rest(9)], 8), true],
  ["degree 4", ply([...standard, ...rest(72)], 8), true],
  ["SH disabled", ply([...standard, ...rest(45)], 23), false],
  ["RGB point cloud", ply(points, 12), true],
] as const) {
  test(`matches Radix for ${name} with arbitrary chunk boundaries`, async () => {
    const { splats } = await SplatFiles.decode(bytes, sh ? {} : { sh: false });
    for (const size of [bytes.length, 1, 7, 65536]) {
      const data = await decodePlyStream(chunks(bytes, size), { sh });
      assert.deepEqual(data.toTransferable(), splats.toTransferable(), `chunk size ${size}`);
    }
  });
}

test("unsupported formats can use the regular loader", async () => {
  const { splats } = await SplatFiles.decode(ply(standard, 10));
  const compressed = await SplatFiles.encode(splats, "compressed-ply");
  await assert.rejects(decodePlyStream(chunks(compressed, 7)), { message: /^plyStream: unsupported/ });
  for (const layout of ["format ascii 1.0", "format binary_big_endian 1.0",
    "format binary_little_endian 1.0\nelement face 1\nproperty list uchar int indices"]) {
    const fields = standard.map(([name, type]) => `property ${type} ${name}`).join("\n");
    const header = new TextEncoder().encode(`ply\n${layout}\nelement vertex 0\n${fields}\nend_header\n`);
    await assert.rejects(decodePlyStream(chunks(header, 1)), { message: /^plyStream: unsupported/ });
  }
});

test("a truncated vertex fails without retrying the whole file", async () => {
  const bytes = ply(standard, 2);
  await assert.rejects(decodePlyStream(chunks(bytes.subarray(0, bytes.length - 5), 7)), /ended unexpectedly/);
});

test("vertex data can start past the 2 GiB boundary", async () => {
  const padding = 2_500_000_000;
  const header = (n: number) => new TextEncoder().encode([
    "ply", "format binary_little_endian 1.0", `element padding ${n}`, "property uchar pad", "element vertex 1",
    ..."x y z red green blue".split(" ").map(name => `property uchar ${name}`), "end_header", "",
  ].join("\n"));
  const row = Uint8Array.of(1, 2, 3, 127, 254, 0);
  const block = new Uint8Array(256 * 1024);
  let remaining = padding;
  const source = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(header(padding)); },
    pull(c) {
      if (remaining === 0) {
        c.enqueue(row);
        c.close();
        return;
      }
      const take = Math.min(remaining, block.length);
      c.enqueue(block.subarray(0, take));
      remaining -= take;
    },
  });
  const { splats } = await SplatFiles.decode(Uint8Array.of(...header(0), ...row));
  assert.deepEqual((await decodePlyStream(source)).toTransferable(), splats.toTransferable());
});

test("fetch streams the body, forwards the signal and reports completion", async t => {
  const bytes = ply([...standard, ...rest(45)], 2500);
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "scan.ply");
    assert.equal(options.signal, controller.signal);
    return new Response(new Blob([bytes]).stream(), { headers: { "Content-Length": String(bytes.length) } });
  });
  const progress: number[] = [];
  const data = await loadPlyStream("scan.ply", { signal: controller.signal, onProgress: n => progress.push(n) });
  const { splats } = await SplatFiles.decode(bytes);
  assert.deepEqual(data.toTransferable(), splats.toTransferable());
  assert.ok(progress.some(n => n > 0 && n < 1));
  assert.equal(progress.at(-1), 1);
  assert.deepEqual(progress, progress.slice().sort((a, b) => a - b));
});

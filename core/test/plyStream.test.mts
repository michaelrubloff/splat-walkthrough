import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rowIdentity, CHUNK_BYTES, type Repaint } from "../src/repaint.ts";
import { registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import type { TransferableArrayData } from "@sparkjsdev/radix/core";
import type { PlyJob, PlyReply } from "../src/plyWorker.ts";

// The starter shares the dependencies installed for review.
const review = new URL("../../review/package.json", import.meta.url).href;
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, name === "@sparkjsdev/radix/core" ? { ...context, parentURL: review } : context);
} });
after(() => hook.deregister());
const { ArrayData, SplatFiles } = await import("@sparkjsdev/radix/core");
const { decodePlyStream, loadPlyStream, planChunks, readPlyLayout, decodePlyRows, loadPlyParallel, PlyWorkerPool, PlyWorkerStartError } =
  await import("../src/plyStream.ts");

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
const fixtures = [
  ["degree 3", ply([...standard, ...rest(45)], 1000), true],
  ["no SH", ply(standard, 31), true],
  ["shuffled degree 2 and extra properties", ply(mixed, 49), true],
  ["degree 1", ply([...standard, ...rest(9)], 8), true],
  ["degree 4", ply([...standard, ...rest(72)], 8), true],
  ["SH disabled", ply([...standard, ...rest(45)], 23), false],
  ["RGB point cloud", ply(points, 12), true],
] as const;
for (const [name, bytes, sh] of fixtures) {
  test(`matches Radix for ${name} with arbitrary chunk boundaries`, async () => {
    const { splats } = await SplatFiles.decode(bytes, sh ? {} : { sh: false });
    for (const size of [bytes.length, 1, 7, 65536]) {
      const data = await decodePlyStream(chunks(bytes, size), { sh });
      assert.deepEqual(data.toTransferable(), splats.toTransferable(), `chunk size ${size}`);
    }
  });
}

test("reads a reduced preview copy as Radix does", async () => {
  // The header that core/tools/previewscan.py writes. tools/tests/test_previewscan.py checks it on the tool's side.
  const names = [..."x y z f_dc_0 f_dc_1 f_dc_2".split(" "), ...Array.from({ length: 9 }, (_, i) => `f_rest_${i}`),
    ..."opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ")];
  const header = new TextEncoder().encode(["ply", "format binary_little_endian 1.0",
    "comment splat-walkthrough preview copy, not for final renders", "element vertex 40",
    ...names.map(name => `property float ${name}`), "end_header", ""].join("\n"));
  const rows = new Uint8Array(Float32Array.from({ length: 40 * names.length }, (_, i) => ((i * 37) % 101) / 50 - 1).buffer);
  const bytes = Uint8Array.of(...header, ...rows);
  const { splats } = await SplatFiles.decode(bytes);
  assert.deepEqual((await decodePlyStream(chunks(bytes, 777))).toTransferable(), splats.toTransferable());
});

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

const timeout = { timeout: 10_000 };

const identity = { stamp: "100-123.45", formatKey: "a".repeat(64) };
const { encodeScanCache, loadScanCache, openScanCache } = await import("../src/plyStream.ts");

function cacheFile(data: Awaited<ReturnType<typeof decodePlyStream>>) {
  const { manifest, parts } = encodeScanCache(data, identity);
  const file = new Uint8Array(manifest.bytes);
  for (const part of parts) file.set(part.bytes, part.offset);
  return { file, manifest, parts };
}

for (const [name, bytes, sh] of fixtures) {
  test("cache round trip keeps every byte and metadata for " + name, timeout, async t => {
    const data = await decodePlyStream(track(t, chunks(bytes, 4093)), { sh });
    const table = data.toTransferable();
    table.bundles.extSplats.meta.test = { label: "café", flags: [true, 2] };
    const padding = table.bundles.extSplats.channels.extA;
    if (table.capacity > table.count) padding[padding.length - 1] = 1234;
    const { file, manifest, parts } = cacheFile(data);
    assert.equal(new TextDecoder().decode(file.subarray(0, 8)), "SWSCAN01");
    const end = 12 + new DataView(file.buffer).getUint32(8, true);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(file.subarray(12, end))), manifest);
    assert.equal(parts[1].offset, Math.ceil(end / 8) * 8);
    assert.ok(file.subarray(end, parts[1].offset).every(n => !n));
    for (const bundle of Object.values(table.bundles)) {
      assert.deepEqual(JSON.parse(JSON.stringify(bundle.def)), bundle.def);
      for (const a of Object.values(bundle.channels)) {
        assert.ok(parts.some(p => p.bytes.buffer === a.buffer && p.bytes.byteOffset === a.byteOffset && p.bytes.length === a.byteLength));
      }
    }
    const ranges = serveRanges(t, file);
    const progress: number[] = [];
    const copy = await loadScanCache("cache", { signal: t.signal, ...identity, concurrency: 3, sliceBytes: 4097,
      onProgress: n => progress.push(n) });
    assert.ok(ranges.length > 3);
    assert.equal(progress.at(-1), 1);
    assert.deepEqual(progress, progress.slice().sort((a, b) => a - b));
    assert.deepEqual(copy.toTransferable(), table);
    const { compareScanTables } = await import("../../review/src/page/scanCheck.ts");
    assert.deepEqual(compareScanTables(copy.toTransferable(), table), []);
  });
}

test("cache rejects invalid headers, layouts, identities, truncated files and bad ranges", timeout, async t => {
  const data = await decodePlyStream(track(t, chunks(ply(points, 8), 500)));
  const { file, manifest } = cacheFile(data);
  const bad = async (bytes: Uint8Array, range = true) => {
    serveRanges(t, bytes, range);
    await assert.rejects(loadScanCache("cache", { ...identity, signal: t.signal }), { message: /^scanCache: unusable/ });
    t.mock.restoreAll();
  };
  await bad(file, false);
  await bad(file.subarray(0, 9));
  await bad(file.subarray(0, -1));
  for (const index of [0, 7, 11, 12]) {
    const copy = file.slice();
    copy[index] = 255;
    await bad(copy);
  }
  for (const change of [
    (m: typeof manifest) => m.version++,
    (m: typeof manifest) => m.stamp = "200-123.45",
    (m: typeof manifest) => m.formatKey = "b".repeat(64),
    (m: typeof manifest) => m.bytes--,
    (m: typeof manifest) => m.count = -1,
    (m: typeof manifest) => m.capacity--,
    (m: typeof manifest) => m.bundles.extSplats.channels.extA.offset--,
    (m: typeof manifest) => m.bundles.extSplats.channels.extA.length--,
    (m: typeof manifest) => m.bundles.extSplats.channels.extA.type = "Float32Array",
    (m: typeof manifest) => delete m.bundles.extSplats.channels.extA,
  ]) {
    const copy = file.slice(), m = structuredClone(manifest);
    change(m);
    const json = new TextEncoder().encode(JSON.stringify(m));
    new DataView(copy.buffer).setUint32(8, json.length, true);
    copy.set(json, 12);
    await bad(copy);
  }
  for (const delta of [-1, 1]) {
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("Range")!)!;
      const bytes = file.slice(+a, +b + 1 + (+a > 12 ? delta : 0));
      return new Response(track(t, chunks(bytes, 333)), { status: 206, headers: { "Content-Range": "bytes " + a + "-" + b + "/" + file.length } });
    });
    await assert.rejects(loadScanCache("cache", { signal: t.signal, sliceBytes: 1024 }), { message: /^scanCache: unusable/ });
    t.mock.restoreAll();
  }
});

// Answer cache ranges by hand, so a test decides what arrives and when.
function gateRanges(t: TestContext, file: Uint8Array, answer: (start: number, end: number) => Promise<Response | void> | void) {
  const asked: number[] = [], answered: number[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init.headers).get("Range")!)!;
    asked.push(+first);
    const other = await answer(+first, +last);
    init.signal?.throwIfAborted();
    answered.push(+first);
    return other ?? new Response(track(t, chunks(file.subarray(+first, +last + 1), 4093)), {
      status: 206, headers: { "Content-Range": `bytes ${first}-${last}/${file.length}` },
    });
  });
  return { asked, answered };
}

async function shScan(t: TestContext, degree: 1 | 2 | 3 | 4, count = 4100, shFirst = false) {
  let data = await decodePlyStream(track(t, chunks(ply([...standard, ...rest([9, 24, 45, 72][degree - 1])], count), 65536)));
  const table = data.toTransferable();
  const name = Object.keys(table.bundles).find(n => /Sh$/.test(n))!;
  // Padding rows count too: the picture's textures hold them.
  for (const bundle of Object.values(table.bundles)) {
    for (const values of Object.values(bundle.channels)) values[values.length - 1] = 77;
  }
  if (shFirst) {
    const { [name]: sh, ...others } = table.bundles;
    data = ArrayData.fromTransferable({ ...table, bundles: { [name]: sh, ...others } }) as typeof data;
  }
  const { file, manifest } = cacheFile(data);
  const offsets = Object.values(manifest.bundles[name].channels).map(c => c.offset);
  const lengths = Object.values(manifest.bundles[name].channels).map(c => c.length);
  const start = Math.min(...offsets), end = start + lengths.reduce((a, b) => a + b, 0);
  return { data, file, name, isRest: (at: number) => at >= start && at < end };
}
const bases = (data: TransferableArrayData, name: string) =>
  Object.fromEntries(Object.entries(data.bundles).filter(([n]) => n !== name));

for (const degree of [1, 2, 3, 4] as const) {
  test(`staged cache at SH degree ${degree} gives every base byte first and the same table in the end`, timeout, async t => {
    const { data, file, name, isRest } = await shScan(t, degree);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { asked, answered } = gateRanges(t, file, start => isRest(start) ? held : undefined);
    const progress: number[] = [];
    const scan = await openScanCache("cache", { ...identity, signal: t.signal, restMin: 1, sliceBytes: 4097, concurrency: 3,
      onProgress: n => progress.push(n) });
    assert.equal(scan.rest?.bundle, name);
    assert.ok(!answered.some(isRest));
    assert.deepEqual(bases(scan.data.toTransferable(), name), bases(data.toTransferable(), name));
    assert.ok(progress.at(-1)! < 1);
    release();
    await scan.rest!.loaded;
    assert.equal(progress.at(-1), 1);
    assert.deepEqual(progress, progress.slice().sort((a, b) => a - b));
    assert.deepEqual(scan.data.toTransferable(), data.toTransferable());
    const total = asked.length;
    t.mock.restoreAll();
    const whole = serveRanges(t, file);
    const loaded = await loadScanCache("cache", { ...identity, signal: t.signal, sliceBytes: 4097, concurrency: 3 });
    assert.equal(whole.length, total);
    assert.deepEqual(scan.data.toTransferable(), loaded.toTransferable());
  });
}

for (const shFirst of [false, true]) {
  test(`no SH range is asked for before the last base range is answered${shFirst ? ", even with SH stored first" : ""}`, timeout, async t => {
    const { data, file, name, isRest } = await shScan(t, 3, 4100, shFirst);
    const answeredAtFirstRest: number[][] = [];
    const log = gateRanges(t, file, async start => {
      if (isRest(start)) answeredAtFirstRest.push([...log.answered]);
      // The last base slice is the slowest.
      else await new Promise(resolve => setTimeout(resolve, start % 7));
    });
    const scan = await openScanCache("cache", { signal: t.signal, restMin: 1, sliceBytes: 32768 });
    assert.deepEqual(bases(scan.data.toTransferable(), name), bases(data.toTransferable(), name));
    await scan.rest!.loaded;
    const base = log.asked.filter(at => !isRest(at)).sort((a, b) => a - b);
    assert.ok(base.length > 4);
    assert.deepEqual(answeredAtFirstRest[0].sort((a, b) => a - b), base);
    assert.deepEqual(scan.data.toTransferable(), data.toTransferable());
  });
}

test("a scan without SH, or with little of it, is read whole with the requests of loadScanCache", timeout, async t => {
  const plain = cacheFile(await decodePlyStream(track(t, chunks(ply(standard, 5000), 65536)))).file;
  const small = (await shScan(t, 3)).file;
  for (const file of [plain, small]) {
    const before = serveRanges(t, file);
    const expected = await loadScanCache("cache", { signal: t.signal, sliceBytes: 32768 });
    t.mock.restoreAll();
    const after = serveRanges(t, file);
    const scan = await openScanCache("cache", { signal: t.signal, sliceBytes: 32768, ...(file === plain && { restMin: 1 }) });
    assert.equal(scan.rest, undefined);
    assert.ok(!("rest" in scan));
    assert.deepEqual(after, before);
    assert.deepEqual(scan.data.toTransferable(), expected.toTransferable());
    t.mock.restoreAll();
  }
});

for (const fault of ["404", "short", "total", "offline"]) {
  test(`a failed SH part (${fault}) rejects loaded only, and never goes unhandled`, timeout, async t => {
    const { data, file, name, isRest } = await shScan(t, 2);
    const unhandled = t.mock.fn();
    process.on("unhandledRejection", unhandled);
    t.after(() => process.off("unhandledRejection", unhandled));
    gateRanges(t, file, async (start, end) => {
      if (!isRest(start)) return;
      if (fault === "offline") throw Error("offline");
      if (fault === "404") return new Response(null, { status: 404 });
      return new Response(track(t, chunks(file.subarray(start, end + (fault === "short" ? 0 : 1)), 4093)), {
        status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${file.length + (fault === "total" ? 8 : 0)}` },
      });
    });
    const scan = await openScanCache("cache", { signal: t.signal, restMin: 1 });
    // Nobody is listening yet. The failure must wait for whoever asks.
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(unhandled.mock.callCount(), 0);
    await assert.rejects(scan.rest!.loaded, { message: /^scanCache: unusable/ });
    assert.deepEqual(bases(scan.data.toTransferable(), name), bases(data.toTransferable(), name));
  });
}

test("a failed base part rejects the open like loadScanCache", timeout, async t => {
  const { file, isRest } = await shScan(t, 1);
  gateRanges(t, file, async start => start > 12 && !isRest(start) ? new Response(null, { status: 404 }) : undefined);
  await assert.rejects(openScanCache("cache", { signal: t.signal, restMin: 1 }), { message: /^scanCache: unusable/ });
});

test("an abort during SH rejects loaded with its reason and asks for nothing more", timeout, async t => {
  const { file, isRest } = await shScan(t, 3);
  const controller = new AbortController();
  let reached!: () => void;
  const reading = new Promise<void>(resolve => { reached = resolve; });
  const { asked } = gateRanges(t, file, start => {
    if (!isRest(start)) return;
    reached();
    return new Promise<void>(resolve => controller.signal.addEventListener("abort", () => resolve(), { once: true }));
  });
  const scan = await openScanCache("cache", { signal: controller.signal, restMin: 1, sliceBytes: 32768, concurrency: 2 });
  await reading;
  const reason = Error("closed");
  controller.abort(reason);
  const count = asked.length;
  await assert.rejects(scan.rest!.loaded, reason);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked.length, count);
});

function track(t: TestContext, stream: ReadableStream<Uint8Array>) {
  t.after(() => stream.cancel());
  return stream;
}

function serveRanges(t: TestContext, bytes: Uint8Array, allowRange = true) {
  const ranges: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get("Range") ?? "whole";
    ranges.push(range);
    if (range === "whole" || !allowRange) return new Response(track(t, chunks(bytes, 4093)));
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
    const end = Math.min(Number(last), bytes.length - 1);
    return new Response(track(t, chunks(bytes.subarray(Number(first), end + 1), 4093)), {
      status: 206, headers: { "Content-Range": `bytes ${first}-${end}/${bytes.length}` },
    });
  });
  return ranges;
}

test("planChunks covers each row once, including empty and short final chunks", timeout, () => {
  assert.deepEqual(planChunks(0), []);
  assert.deepEqual(planChunks(8, 4), [{ row: 0, rows: 4 }, { row: 4, rows: 4 }]);
  assert.deepEqual(planChunks((1 << 20) + 1), [{ row: 0, rows: 1 << 20 }, { row: 1 << 20, rows: 1 }]);
  assert.throws(() => planChunks(3, 0));
});

test("layout cancels a whole-file response and signals no ranges", timeout, async t => {
  let cancelled = false;
  const stream = track(t, new ReadableStream({ cancel() { cancelled = true; } }));
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(init.signal, t.signal);
    return new Response(stream);
  });
  await assert.rejects(readPlyLayout("scan.ply", { signal: t.signal }), /^Error: plyStream: no ranges/);
  assert.ok(cancelled);
});

function checkSlice(part: TransferableArrayData, whole: TransferableArrayData, row: number) {
  assert.deepEqual(part.meta, whole.meta);
  assert.deepEqual(Object.keys(part.bundles), Object.keys(whole.bundles));
  for (const [name, bundle] of Object.entries(whole.bundles)) {
    const actual = part.bundles[name];
    assert.deepEqual(actual.def, bundle.def);
    assert.deepEqual(actual.meta, bundle.meta);
    assert.deepEqual(Object.keys(actual.channels), Object.keys(bundle.channels));
    for (const [key, values] of Object.entries(bundle.channels)) {
      const width = values.length / whole.capacity;
      assert.deepEqual(actual.channels[key].subarray(0, part.count * width),
        values.subarray(row * width, (row + part.count) * width), `${name}.${key} at ${row}`);
    }
  }
}

for (const [name, bytes, sh] of fixtures) {
  test(`row slices and reverse assembly match every channel and padding for ${name}`, timeout, async t => {
    const requests = serveRanges(t, bytes);
    const layout = await readPlyLayout("scan.ply", { signal: t.signal });
    assert.deepEqual(requests, ["bytes=0-65535"]);
    assert.equal(layout.totalBytes, bytes.length);
    assert.equal(layout.dataStart + layout.count * layout.rowBytes, bytes.length - 4);
    const full = await decodePlyStream(track(t, chunks(bytes, 8192)), { sh });
    assert.equal(layout.count, full.count);
    assert.ok(full.capacity > full.count);
    const assembled = full.clone();
    for (const bundle of Object.values(assembled.toTransferable().bundles)) {
      for (const values of Object.values(bundle.channels)) values.fill(0);
    }
    for (const { row, rows } of planChunks(layout.count, Math.ceil(layout.count / 3)).reverse()) {
      const start = layout.dataStart + row * layout.rowBytes;
      const slice = bytes.subarray(start, start + rows * layout.rowBytes);
      const part = await decodePlyRows(track(t, chunks(slice, 37)), layout, rows, { sh });
      assert.equal(part.count, rows);
      checkSlice(part.toTransferable(), full.toTransferable(), row);
      assembled.copyFrom(part, { dstStart: row });
    }
    assert.deepEqual(assembled.toTransferable(), full.toTransferable());
  });
}

test("row decode rejects a truncated range", timeout, async t => {
  const bytes = ply(standard, 2);
  serveRanges(t, bytes);
  const layout = await readPlyLayout("scan.ply", {});
  const short = bytes.subarray(layout.dataStart, layout.dataStart + layout.rowBytes - 1);
  await assert.rejects(decodePlyRows(track(t, chunks(short, 5)), layout, 1, {}), /ended unexpectedly/);
});

test("worker transfers a row range and reports failed fetches by id", timeout, async t => {
  const { handlePlyMessage } = await import("../src/plyWorker.ts");
  const bytes = ply(mixed, 8);
  const ranges = serveRanges(t, bytes);
  const layout = await readPlyLayout("scan.ply", {});
  const start = layout.dataStart + layout.rowBytes;
  const end = start + layout.rowBytes * 3 - 1;
  const job = { id: 7, url: "scan.ply", start, end, layout, rows: 3, sh: false };
  const expected = await decodePlyRows(track(t, chunks(bytes.subarray(start, end + 1), 13)), layout, 3, { sh: false });
  const replies: PlyReply[] = [];
  await handlePlyMessage(job, (reply, transfer) => {
    if ("table" in reply) assert.deepEqual(transfer, ArrayData.transferables(reply.table));
    replies.push(structuredClone(reply, { transfer }));
  });
  assert.equal(ranges[1], `bytes=${start}-${end}`);
  assert.equal(replies.length, 1);
  assert.deepEqual(replies[0], { id: 7, table: expected.toTransferable() });
  t.mock.method(globalThis, "fetch", async () => { throw Error("offline"); });
  await handlePlyMessage({ ...job, id: 8 }, reply => replies.push(reply));
  assert.deepEqual(replies[1], { id: 8, error: "offline" });
});

const workers = { url: "worker.js", count: 2 };

function fakeWorkers(t: TestContext, run: (job: PlyJob, post: (reply: PlyReply, transfer?: ArrayBuffer[]) => void) => void) {
  const instances: FakeWorker[] = [];
  const jobs: PlyJob[] = [];
  class FakeWorker {
    onmessage?: (event: { data: PlyReply }) => void;
    onerror?: (event: { message: string }) => void;
    terminated = false;
    busy = false;
    postMessage(job: PlyJob) {
      assert.ok(!this.busy && !this.terminated);
      this.busy = true;
      jobs.push(job);
      run(job, (reply, transfer) => {
        this.busy = false;
        if (!this.terminated) this.onmessage?.({ data: structuredClone(reply, { transfer }) });
      });
    }
    terminate() { this.terminated = true; }
  }
  t.after(() => { for (const worker of instances) worker.terminate(); });
  const workerFactory = (url: string) => {
    assert.equal(url, workers.url);
    const worker = new FakeWorker();
    instances.push(worker);
    return worker as unknown as Worker;
  };
  return { instances, jobs, workerFactory };
}

test("parallel load reuses bounded workers and matches a larger padded SH table out of order", timeout, async t => {
  const { handlePlyMessage } = await import("../src/plyWorker.ts");
  const bytes = ply([...standard, ...rest(45)], 8201);
  serveRanges(t, bytes);
  const expected = await decodePlyStream(track(t, chunks(bytes, 65536)));
  const progress: number[] = [];
  let releaseFirst: () => void;
  const pool = fakeWorkers(t, (job, post) => {
    if (job.start === job.layout.dataStart) releaseFirst = () => { void handlePlyMessage(job, post); };
    else void handlePlyMessage(job, post).then(() => { if (job.rows === 5) releaseFirst(); });
  });
  const data = await loadPlyParallel("scan.ply", {
    workers, workerFactory: pool.workerFactory, rowsPerChunk: 2049, signal: t.signal,
    onProgress: n => progress.push(n),
  });
  assert.equal(pool.instances.length, 2);
  assert.ok(pool.instances.every(w => w.terminated));
  assert.deepEqual(pool.jobs.map(j => j.rows), [2049, 2049, 2049, 2049, 5]);
  assert.deepEqual(progress, [2049, 4098, 6147, 6152, 8201].map(n => n / 8201));
  assert.deepEqual(data.toTransferable(), expected.toTransferable());
});

test("parallel scans share the same worker limit and skip workers for empty scans", timeout, async t => {
  const { handlePlyMessage } = await import("../src/plyWorker.ts");
  const bytes = ply(points, 10);
  serveRanges(t, bytes);
  const fake = fakeWorkers(t, handlePlyMessage);
  const pool = new PlyWorkerPool(workers, fake.workerFactory);
  try {
    const scans = await Promise.all(["one.ply", "two.ply", "three.ply"].map(url =>
      loadPlyParallel(url, { workers: pool, signal: t.signal })));
    assert.equal(fake.instances.length, 2);
    assert.equal(fake.jobs.length, 3);
    for (const data of scans) assert.equal(data.count, 10);
  } finally {
    pool.terminate();
  }
  assert.ok(fake.instances.every(w => w.terminated));
  serveRanges(t, ply(points, 0));
  const empty = await loadPlyParallel("empty.ply", { workers, workerFactory: fake.workerFactory });
  assert.equal(empty.count, 0);
  assert.equal(fake.instances.length, 2);
});

for (const replied of [false, true]) {
  test(`pool classifies an error event ${replied ? "after" : "before"} that worker's first reply`, timeout, async t => {
    const bytes = ply(points, 1);
    serveRanges(t, bytes);
    const layout = await readPlyLayout("scan.ply", { signal: t.signal });
    const range = { url: "scan.ply", layout, rows: 1, start: layout.dataStart, end: layout.dataStart + layout.rowBytes - 1 };
    const { handlePlyMessage } = await import("../src/plyWorker.ts");
    const fake = fakeWorkers(t, (job, post) => {
      if (job.id === 0) void handlePlyMessage(job, post);
    });
    const pool = new PlyWorkerPool(workers, fake.workerFactory);
    t.after(() => pool.terminate());
    const first = pool.decode(range);
    const second = pool.decode(range);
    await first;
    const pending = [second, pool.decode(range), pool.decode(range)];
    fake.instances[replied ? 0 : 1].onerror!({ message: "script failed" });
    await Promise.all([...pending, pool.decode(range)].map(job =>
      assert.rejects(job, error => error instanceof Error && error.message.includes("script failed")
        && (error instanceof PlyWorkerStartError) === !replied)));
    assert.ok(fake.instances.every(w => w.terminated));
  });
}

for (const reason of ["worker error", "abort", "constructor failure"]) {
  test(`parallel load stops all started workers on ${reason}`, timeout, async t => {
    serveRanges(t, ply(points, 12));
    const controller = new AbortController();
    t.after(() => controller.abort());
    const fake = fakeWorkers(t, (job, post) => {
      if (reason === "constructor failure") return;
      queueMicrotask(() => {
        if (reason === "abort") controller.abort(Error(reason));
        else post({ id: job.id, error: reason });
      });
    });
    const workerFactory = (url: string) => {
      if (reason === "constructor failure" && fake.instances.length) throw Error(reason);
      return fake.workerFactory(url);
    };
    await assert.rejects(loadPlyParallel("scan.ply", {
      workers, workerFactory, rowsPerChunk: 3, signal: controller.signal,
    }), new RegExp(reason));
    assert.equal(fake.instances.length, reason === "constructor failure" ? 1 : 2);
    assert.ok(fake.instances.every(w => w.terminated));
  });
}

test("engine starts scans together, shares one worker and uploads in film order", timeout, async t => {
  // Stop at the upload boundary, with a stub renderer and no GPU.
  const modules = registerHooks({ resolve(name, context, next) {
    const stubRenderer = name === "@sparkjsdev/radix" && context.parentURL?.endsWith("?scans");
    const resolved = next(name, /^(three(\/|$)|@sparkjsdev\/radix)/.test(name) ? { ...context, parentURL: review } : context);
    if (!stubRenderer) return resolved;
    const stub = `
      export * from "${resolved.url}";
      export const createRenderer = ({ canvas }) => canvas;
      export const GpuArrays = { fromData: (r, data) => r.upload(data) };
    `;
    return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
  } });
  t.after(() => modules.deregister());
  const phone: typeof import("../src/phone.ts") = await import(new URL("../src/phone.ts?scans", import.meta.url).href);
  const { PHONE } = await import("../src/track.ts");
  const { Matrix4 } = await import("three/webgpu");
  const { Splats } = await import("@sparkjsdev/radix/core");
  const { handlePlyMessage } = await import("../src/plyWorker.ts");
  const uploads: number[] = [];
  const renderer = {
    getContext: () => ({ getExtension: () => null, getParameter: () => "test" }),
    domElement: { style: {}, remove() {} }, setPixelRatio() {}, setSize() {}, dispose() {},
    upload(data: { count: number }) {
      uploads.push(data.count);
      if (uploads.length === 3) throw Error("uploads complete");
      return { ...data, dispose() {} };
    },
  };
  const fake = fakeWorkers(t, handlePlyMessage);
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { baseURI: "https://test.invalid/project/", createElement: () => renderer } });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: function(url: string) {
    return fake.workerFactory(url);
  } });
  t.after(() => Reflect.deleteProperty(globalThis, "Worker"));
  const ranges = serveRanges(t, ply(points, 8));
  const options = {
    debug: { backend: "webgl2" }, host: { appendChild() {} }, cam: { ...PHONE, hFov: 64 }, width: 32, height: 32,
    plyUrl: "custom.PLY?v=1", fileUrl: (file: string) => "assets/" + file, scanWorkers: { ...workers, count: 1 },
    preloaded: new Map([["assets/sky.ply", { stamp: "sky", data: Splats.make(5) }]]),
    film: { portals: [], places: [["scene.ply", "sky.ply"], ["next.ply"]].map(files => ({ files, matrix: new Matrix4().elements })) },
  } as unknown as import("../src/phone.ts").EngineOptions;
  await assert.rejects(phone.createEngine(options), /uploads complete/);
  assert.deepEqual(ranges.slice(0, 2), ["bytes=0-65535", "bytes=0-65535"]);
  assert.equal(ranges.length, 4);
  assert.deepEqual(fake.jobs.map(j => j.url).sort(), ["https://test.invalid/project/assets/next.ply", "https://test.invalid/project/custom.PLY?v=1"]);
  assert.equal(fake.instances.length, 1);
  assert.ok(fake.instances[0].terminated);
  assert.deepEqual(uploads, [8, 5, 8]);

  const blocked = fakeWorkers(t, () => {});
  for (const mode of ["no ranges", "script error", "constructor throws", "no Worker"]) {
    uploads.length = 0;
    const requests = serveRanges(t, ply(points, 3), mode !== "no ranges");
    if (mode === "script error") Object.defineProperty(globalThis, "Worker", {
      configurable: true, value: function(url: string) {
        const worker = blocked.workerFactory(url);
        queueMicrotask(() => worker.onerror?.({ message: "404" } as ErrorEvent));
        return worker;
      },
    });
    if (mode === "constructor throws") Object.defineProperty(globalThis, "Worker", {
      configurable: true, value: function() { throw Error("disabled"); },
    });
    if (mode === "no Worker") Reflect.deleteProperty(globalThis, "Worker");
    await assert.rejects(phone.createEngine(options), /uploads complete/);
    assert.deepEqual(requests, mode === "no Worker" ? ["whole", "whole"] : ["bytes=0-65535", "bytes=0-65535", "whole", "whole"]);
    assert.deepEqual(uploads, [3, 5, 3]);
  }

  await t.test("keeper wins, cache hits skip decoding, failures and misses decode then save", timeout, async sub => {
    const data = await decodePlyStream(track(sub, chunks(ply(points, 9), 512)));
    const { file } = cacheFile(data);
    const calls: string[] = [], saves: string[] = [];
    options.stamps = { "scene.ply": identity.stamp, "next.ply": "next" };
    options.scanCache = {
      url(name) { calls.push(name); return name === "scene.ply" ? "cache" : undefined; },
      save(name, stamp, table) { saves.push([name, stamp, table.count].join("/")); throw Error("offline"); },
    };
    for (const mode of ["hit", "short", "offline"]) {
      uploads.length = calls.length = saves.length = 0;
      sub.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        if (url !== "cache") return new Response(track(sub, chunks(ply(points, 4), 500)));
        if (mode === "offline") throw Error("offline");
        const [, a, b] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("Range")!)!;
        return new Response(track(sub, chunks(file.slice(+a, +b + (mode === "hit" ? 1 : 0)), 512)), {
          status: 206, headers: { "Content-Range": "bytes " + a + "-" + b + "/" + file.length },
        });
      });
      await assert.rejects(phone.createEngine(options), /uploads complete/);
      assert.deepEqual(calls, ["scene.ply", "next.ply"]);
      assert.deepEqual(uploads, [mode === "hit" ? 9 : 4, 5, 4]);
      assert.deepEqual(saves.sort(), mode === "hit" ? ["next.ply/next/4"] : ["next.ply/next/4", "scene.ply/" + identity.stamp + "/4"]);
      sub.mock.restoreAll();
    }
  });
});

test("repaint validates every source chunk before decode, maps exact rows and preserves reset", async () => {
  const hash = (v: Uint8Array | string) => createHash("sha256").update(v).digest("hex");
  const bytes = ply(standard, 80000);
  const r: Repaint = {
    version: 1, id: "bench", mask: "a".repeat(64), binding: "", place: 0, bytes: bytes.length,
    chunks: [hash(bytes.subarray(0, CHUNK_BYTES)), hash(bytes.subarray(CHUNK_BYTES))], vertices: 80000,
    rows: [2, 79999], paint: { color: "#1180de", strength: 95, highlights: 70, brightness: 0 },
  };
  r.binding = hash(rowIdentity(r));
  const read = async (repaint?: Repaint, input = bytes) =>
    (await decodePlyStream(chunks(input, 31007), { repaint })).toTransferable();
  const original = await read();
  const painted = await read(r);
  assert.notDeepEqual(painted, original);
  assert.deepEqual(await read({ ...r, paint: { ...r.paint, strength: 0 } }), original);
  assert.deepEqual(await read(), original);
  const { Splats } = await import("@sparkjsdev/radix/core");
  const before = Splats.decoder(Splats.get(await decodePlyStream(chunks(bytes,1223))).bundle);
  const after = Splats.decoder(Splats.get(await decodePlyStream(chunks(bytes,4823),{repaint:r})).bundle);
  const a = Splats.makeExtSplat(), b = Splats.makeExtSplat();
  const changed = [];
  for (let i=0;i<r.vertices;i++) {
    before(i,a); after(i,b);
    if (a.rgb.r !== b.rgb.r || a.rgb.g !== b.rgb.g || a.rgb.b !== b.rgb.b) changed.push(i);
    assert.equal(a.opacity,b.opacity);
    assert.equal(a.center.x,b.center.x);
  }
  assert.deepEqual(changed,r.rows);
  const stale = bytes.slice();
  stale[30000] ^= 1;
  await assert.rejects(read(r, stale), /source changed/);
  await assert.rejects(read(r, bytes.subarray(0, bytes.length-1)), /source changed/);
  await assert.rejects(read(r, new Uint8Array(bytes.length+1)), /source changed/);
  await assert.rejects(read({ ...r, rows: [2, 3] }), /source changed/);
  await assert.rejects(read({ ...r, rows: [2, 2] }), /row order/);
  await assert.rejects(read({ ...r, rows: [79999, 80000] }), /row order/);
});

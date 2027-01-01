import { ArrayData, ArrayFormats, Sh, SplatMath, Splats, type SplatData, type TransferableArrayData } from "@sparkjsdev/radix/core";
import { colorTransform, verifiedSource, type Repaint } from "./repaint.ts";
import type { PlyJob, PlyReply } from "./plyWorker.ts";

type Options = { repaint?: Repaint; onProgress?: (fraction: number) => void; sh?: boolean };
type ReadScalar = (view: DataView, offset: number) => number;
type Scalar = { bytes: number; scale: number; read: ReadScalar };
type Element = { name: string; count: number; stride: number; fields: Map<string, { type: Scalar; offset: number }> };
export type PlyLayout = { headerLines: string[]; dataStart: number; rowBytes: number; count: number; totalBytes: number };
const headerLimit = 64 * 1024;

function unsupported(reason: string): never {
  throw new Error(`plyStream: unsupported ${reason}`);
}

// Radix core/ply.ts defines the scalar aliases and integer normalization used by propertyReader.
const scalarTypes: Record<string, Scalar> = {
  char:   { bytes: 1, scale: 127, read: (v, i) => v.getInt8(i) },
  uchar:  { bytes: 1, scale: 255, read: (v, i) => v.getUint8(i) },
  short:  { bytes: 2, scale: 32767, read: (v, i) => v.getInt16(i, true) },
  ushort: { bytes: 2, scale: 65535, read: (v, i) => v.getUint16(i, true) },
  int:    { bytes: 4, scale: 2147483647, read: (v, i) => v.getInt32(i, true) },
  uint:   { bytes: 4, scale: 4294967295, read: (v, i) => v.getUint32(i, true) },
  float:  { bytes: 4, scale: 1, read: (v, i) => v.getFloat32(i, true) },
  double: { bytes: 8, scale: 1, read: (v, i) => v.getFloat64(i, true) },
};
const aliases = new Map(Object.entries({
  int8: "char", uint8: "uchar", int16: "short", uint16: "ushort",
  int32: "int", uint32: "uint", float32: "float", float64: "double",
}));

// Follow parseHeader and elementOffset in Radix core/ply.ts for fixed-size elements.
function parseHeader(lines: string[]) {
  if (lines[0] !== "ply") unsupported("file signature");
  const elements: Element[] = [];
  const comments: string[] = [];
  let binary = false;
  for (const line of lines.slice(1)) {
    const [keyword, name, arg] = line.trim().split(/\s+/);
    if (keyword === "format") {
      if (name !== "binary_little_endian") unsupported(`format ${name}`);
      binary = true;
    } else if (keyword === "comment") {
      comments.push(line.trim().slice(8));
    } else if (keyword === "element") {
      if (name === "chunk") unsupported("compressed PLY");
      const count = Number(arg);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("plyStream: invalid element count");
      elements.push({ name, count, fields: new Map(), stride: 0 });
    } else if (keyword === "property") {
      if (name === "list") unsupported("list property");
      const key = aliases.get(name) ?? name;
      if (!Object.hasOwn(scalarTypes, key)) unsupported(`property type ${name}`);
      const element = elements.at(-1);
      if (!element) throw new Error("plyStream: property outside an element");
      const type = scalarTypes[key];
      if (!element.fields.has(arg)) element.fields.set(arg, { type, offset: element.stride });
      element.stride += type.bytes;
    }
  }
  if (!binary) unsupported("missing format");
  let skip = 0;
  for (const vertex of elements) {
    if (vertex.name === "vertex") return { vertex, comments, skip };
    skip += vertex.count * vertex.stride;
    if (!Number.isSafeInteger(skip)) throw new Error("plyStream: invalid element size");
  }
  return unsupported("missing vertex element");
}

function chunkReader(stream: ReadableStream<Uint8Array>) {
  let bytes: ReadableStreamBYOBReader;
  try {
    bytes = stream.getReader({ mode: "byob" });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    // An ordinary stream chooses its own chunks. Decode each one in place.
    const reader = stream.getReader();
    return { reader, read: () => reader.read() };
  }
  // Fetch exposes a byte stream. Reuse the buffer returned by each read.
  let buffer = new ArrayBuffer(256 * 1024);
  return { reader: bytes, async read() {
    const result = await bytes.read(new Uint8Array(buffer));
    if (result.value) buffer = result.value.buffer;
    return result;
  } };
}

async function readHeader(read: ReturnType<typeof chunkReader>["read"], limited = false) {
  const line = new Uint8Array(headerLimit); // The header limit in Radix core/ply.ts.
  const decoder = new TextDecoder();
  const lines: string[] = [];
  let length = 0;
  let headerBytes = 0;
  for (;;) {
    const { value, done } = await read();
    if (done && limited && headerBytes === headerLimit) unsupported("header over 64 KiB");
    if (done) throw new Error("plyStream: header ended unexpectedly");
    for (let i = 0; i < value.length; i++) {
      if (++headerBytes > line.length) unsupported("header over 64 KiB");
      if (headerBytes <= 3 && value[i] !== "ply".charCodeAt(headerBytes - 1)) unsupported("file signature");
      if (value[i] !== 10) {
        line[length++] = value[i];
        continue;
      }
      const text = decoder.decode(line.subarray(0, length)).replace(/\r$/, "");
      if (text === "end_header") return { ...parseHeader(lines), headerLines: lines, tail: value.subarray(i + 1), headerBytes };
      if (!lines.length && text !== "ply") unsupported("file signature");
      lines.push(text);
      length = 0;
    }
  }
}

// Radix core/ply.ts keeps readPly's field selection and row conversions private.
// Resolve readers once per file and pass a chunk view and row offset to each.
function vertexDecoder(vertex: Element, comments: string[], sh: boolean | undefined, repaint?: Repaint) {
  const { fields } = vertex;
  const has = (name: string) => fields.has(name);
  const reader = (name: string, normalized = false): ReadScalar => {
    const field = fields.get(name);
    if (!field) unsupported(`missing vertex property ${name}`);
    const { offset, type: { read, scale } } = field;
    return normalized && scale !== 1
      ? (v, i) => read(v, i + offset) / scale
      : (v, i) => read(v, i + offset);
  };
  const standard = ["scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3",
    "opacity", "f_dc_0", "f_dc_1", "f_dc_2"].every(has);
  if (repaint && (!standard || vertex.count !== repaint.vertices))
    throw Error("Repaint requires the inventoried standard PLY rows.");
  const transform = repaint && colorTransform(repaint.paint);
  let next = 0;
  const [x, y, z] = ["x", "y", "z"].map(n => reader(n));
  const [red, green, blue] = (standard ? ["f_dc_0", "f_dc_1", "f_dc_2"] : ["red", "green", "blue"])
    .map(n => reader(n, !standard));
  const normal = ["nx", "ny", "nz"].every(has) ? ["nx", "ny", "nz"].map(n => reader(n)) : undefined;
  const metal = has("metallic") ? reader("metallic", true) : has("metalness") ? reader("metalness", true) : undefined;
  const rough = has("roughness") ? reader("roughness", true) : undefined;
  const s = Splats.makeExtSplat();
  let readAppearance: (view: DataView, base: number) => void;
  if (standard) {
    const [sx, sy, sz] = ["scale_0", "scale_1", "scale_2"].map(n => reader(n));
    const [qx, qy, qz, qw] = ["rot_1", "rot_2", "rot_3", "rot_0"].map(n => reader(n));
    const opacity = reader("opacity");
    const dc = 0.28209479177387814;
    readAppearance = (v, i) => {
      s.scales.x = Math.exp(sx(v, i));
      s.scales.y = Math.exp(sy(v, i));
      s.scales.z = Math.exp(sz(v, i));
      const q = s.quaternion;
      q.x = qx(v, i);
      q.y = qy(v, i);
      q.z = qz(v, i);
      q.w = qw(v, i);
      SplatMath.normalizeQuat(q, q);
      s.opacity = 1 / (1 + Math.exp(-opacity(v, i)));
      s.rgb.r = 0.5 + dc * red(v, i);
      s.rgb.g = 0.5 + dc * green(v, i);
      s.rgb.b = 0.5 + dc * blue(v, i);
    };
  } else {
    const alpha = has("alpha") ? reader("alpha", true) : undefined;
    s.scales.x = s.scales.y = s.scales.z = 0.001;
    readAppearance = (v, i) => {
      if (alpha) s.opacity = alpha(v, i);
      s.rgb.r = red(v, i);
      s.rgb.g = green(v, i);
      s.rgb.b = blue(v, i);
    };
  }

  let shRest = 0;
  while (has(`f_rest_${shRest}`)) shRest++;
  const degree = shRest >= 72 ? 4 : shRest >= 45 ? 3 : shRest >= 24 ? 2 : shRest > 0 ? 1 : 0;
  const rest = Array.from({ length: sh === false ? 0 : Sh.COEFFICIENTS[degree] * 3 },
    (_, k) => reader(`f_rest_${(k % 3) * (shRest / 3) + Math.floor(k / 3)}`));
  const coeffs = new Float32Array(Sh.VALUES);
  const data = Splats.make(vertex.count, { meta: { format: "ply", comments } });
  const encode = Splats.encoder(data.bundles.extSplats);
  const encodeSh = Sh.prepare(data, degree, sh === false ? false : "ext");

  function write(row: number, view: DataView, base: number) {
    s.center.x = x(view, base);
    s.center.y = y(view, base);
    s.center.z = z(view, base);
    if (normal) {
      s.normal.x = normal[0](view, base);
      s.normal.y = normal[1](view, base);
      s.normal.z = normal[2](view, base);
    }
    if (metal) s.metallic = metal(view, base);
    if (rough) s.roughness = rough(view, base);
    readAppearance(view, base);
    if (repaint && transform && row === repaint.rows[next]) {
      const c = s.rgb;
      const [dr,dg,db] = transform(c.r,c.g,c.b);
      c.r += dr; c.g += dg; c.b += db;
      next++;
    }
    encode(row, s);
    if (encodeSh) {
      for (let k = 0; k < rest.length; k++) coeffs[k] = rest[k](view, base);
      encodeSh(row, coeffs);
    }
  }
  return { data, write };
}

async function decodeStream(stream: ReadableStream<Uint8Array>,
  { totalBytes, onProgress, sh, repaint }: Options & { totalBytes?: number }, slice?: { layout: PlyLayout; rows: number }): Promise<SplatData> {
  const { reader, read } = chunkReader(stream);
  try {
    const header = slice
      ? { ...parseHeader(slice.layout.headerLines), skip: 0, headerBytes: 0, tail: new Uint8Array(0) }
      : await readHeader(read);
    const { vertex, comments } = header;
    if (slice) vertex.count = slice.rows;
    let { skip, headerBytes: consumed } = header;
    const { data, write } = vertexDecoder(vertex, comments, sh, repaint);
    const partial = new Uint8Array(vertex.stride);
    const partialView = new DataView(partial.buffer);
    let used = 0;
    let row = 0;

    function consume(chunk: Uint8Array) {
      let at = Math.min(chunk.length, skip);
      skip -= at;
      if (used) {
        const take = Math.min(vertex.stride - used, chunk.length - at);
        partial.set(chunk.subarray(at, at + take), used);
        at += take;
        used += take;
        if (used === vertex.stride) {
          write(row++, partialView, 0);
          used = 0;
        }
      }
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      while (row < vertex.count && at + vertex.stride <= chunk.length) {
        write(row++, view, at);
        at += vertex.stride;
      }
      if (row < vertex.count && at < chunk.length) {
        partial.set(chunk.subarray(at));
        used = chunk.length - at;
      }
      consumed += chunk.length;
      if (onProgress) {
        const fraction = totalBytes && totalBytes > 0 ? consumed / totalBytes : row / (vertex.count || 1);
        if (fraction < 1) onProgress(fraction);
      }
    }

    consume(header.tail);
    header.tail = new Uint8Array(0); // Release the header chunk before requesting the next one.
    for (;;) {
      if (slice && row === vertex.count) {
        await reader.cancel();
        break;
      }
      const { value, done } = await read();
      if (done) break;
      consume(value);
    }
    if (skip || row !== vertex.count) throw new Error("plyStream: vertex data ended unexpectedly");
    onProgress?.(1);
    return data;
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function decodePlyStream(stream: ReadableStream<Uint8Array>,
  options: Options & { totalBytes?: number } = {}): Promise<SplatData> {
  return decodeStream(options.repaint ? verifiedSource(stream, options.repaint) : stream, options);
}

export function decodePlyRows(stream: ReadableStream<Uint8Array>, layout: PlyLayout, rows: number,
  options: Pick<Options, "sh"> = {}): Promise<SplatData> {
  return decodeStream(stream, options, { layout, rows });
}

export async function loadPlyStream(url: string, { signal, onProgress, sh, repaint }: Options & { signal?: AbortSignal } = {}): Promise<SplatData> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`plyStream: HTTP ${response.status} loading ${url}`);
  if (!response.body) throw new Error("plyStream: response has no body");
  const totalBytes = Number(response.headers.get("Content-Length"));
  return decodePlyStream(response.body, { totalBytes, onProgress, sh, repaint });
}

export async function fetchPlyRange(url: string, start: number, end: number, signal?: AbortSignal) {
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get("Content-Range") ?? "");
  const totalBytes = Number(range?.[3]);
  if (response.status !== 206 || !range || !Number.isSafeInteger(totalBytes) ||
      Number(range[1]) !== start || Number(range[2]) !== Math.min(end, totalBytes - 1)) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`plyStream: no ranges (HTTP ${response.status}) loading ${url}`);
  }
  if (!response.body) throw new Error("plyStream: response has no body");
  return { body: response.body, totalBytes };
}

export async function readPlyLayout(url: string, { signal }: { signal?: AbortSignal } = {}): Promise<PlyLayout> {
  const { body, totalBytes } = await fetchPlyRange(url, 0, headerLimit - 1, signal);
  const { reader, read } = chunkReader(body);
  try {
    const { vertex, skip, headerBytes, headerLines } = await readHeader(read, totalBytes > headerLimit);
    const dataStart = headerBytes + skip;
    if (dataStart + vertex.count * vertex.stride > totalBytes) {
      throw new Error("plyStream: vertex data ended unexpectedly");
    }
    return { headerLines, dataStart, rowBytes: vertex.stride, count: vertex.count, totalBytes };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function planChunks(count: number, rowsPerChunk = 1 << 20) {
  if (!Number.isSafeInteger(rowsPerChunk) || rowsPerChunk < 1) throw new RangeError("plyStream: invalid chunk size");
  const chunks: { row: number; rows: number }[] = [];
  for (let row = 0; row < count; row += rowsPerChunk) chunks.push({ row, rows: Math.min(count - row, rowsPerChunk) });
  return chunks;
}

type WorkerOptions = { url: string; count: number };
type WorkerFactory = (url: string) => Worker;
type Pending = { job: PlyJob; resolve: (table: TransferableArrayData) => void; reject: (error: Error) => void };

export class PlyWorkerStartError extends Error {}

// A film can share this queue across scans. Each worker accepts another range only after replying.
export class PlyWorkerPool {
  readonly count: number;
  private readonly url: string;
  private readonly factory: WorkerFactory;
  private readonly idle: Worker[] = [];
  private readonly active = new Map<Worker, Pending>();
  private readonly waiting: Pending[] = [];
  private stopped?: Error;
  private nextId = 0;

  constructor({ url, count }: WorkerOptions, factory: WorkerFactory = url => new Worker(url, { type: "module" })) {
    if (!Number.isSafeInteger(count) || count < 1) throw new RangeError("plyStream: invalid worker count");
    this.url = url;
    this.count = count;
    this.factory = factory;
  }

  decode(range: Omit<PlyJob, "id">): Promise<TransferableArrayData> {
    return new Promise((resolve, reject) => {
      if (this.stopped) return reject(this.stopped);
      const pending = { job: { ...range, id: this.nextId++ }, resolve, reject };
      let worker = this.idle.pop();
      if (!worker && this.active.size === this.count) {
        this.waiting.push(pending);
        return;
      }
      if (!worker) {
        try {
          worker = this.factory(this.url);
        } catch (cause) {
          const error = new PlyWorkerStartError(`plyStream: worker construction failed: ${cause}`, { cause });
          this.terminate(error);
          return reject(error);
        }
        this.listen(worker);
      }
      this.send(worker, pending);
    });
  }

  // Look up the current job so an idle worker never retains a resolved table promise.
  private listen(worker: Worker) {
    let replied = false;
    worker.onerror = event => {
      const message = `plyStream: worker failed: ${event.message}`;
      this.terminate(replied ? new Error(message) : new PlyWorkerStartError(message));
    };
    worker.onmessageerror = () => this.terminate(new Error("plyStream: unreadable worker message"));
    worker.onmessage = ({ data }: MessageEvent<PlyReply>) => {
      replied = true;
      const pending = this.active.get(worker);
      if (!pending || data?.id !== pending.job.id) return this.terminate(new Error("plyStream: wrong chunk id"));
      if ("error" in data) return this.terminate(new Error(`plyStream: worker failed: ${data.error}`));
      this.active.delete(worker);
      pending.resolve(data.table);
      const next = this.waiting.shift();
      if (next) this.send(worker, next);
      else this.idle.push(worker);
    };
  }

  private send(worker: Worker, pending: Pending) {
    this.active.set(worker, pending);
    try {
      worker.postMessage(pending.job);
    } catch (error) {
      this.terminate(error instanceof Error ? error : new Error(String(error)));
    }
  }

  terminate(error = new Error("plyStream: worker pool closed")) {
    if (this.stopped) return;
    this.stopped = error;
    for (const [worker, pending] of this.active) {
      worker.terminate();
      pending.reject(error);
    }
    for (const worker of this.idle) worker.terminate();
    for (const pending of this.waiting) pending.reject(error);
    this.active.clear();
    this.idle.length = this.waiting.length = 0;
  }
}

type ParallelOptions = Options & {
  workers: WorkerOptions | PlyWorkerPool;
  workerFactory?: WorkerFactory;
  rowsPerChunk?: number;
  signal?: AbortSignal;
};

export async function loadPlyParallel(url: string,
  { workers, workerFactory, rowsPerChunk, signal, sh, onProgress }: ParallelOptions): Promise<SplatData> {
  signal?.throwIfAborted();
  const layout = await readPlyLayout(url, { signal });
  signal?.throwIfAborted();
  const { vertex, comments } = parseHeader(layout.headerLines);
  const { data } = vertexDecoder(vertex, comments, sh);
  const chunks = planChunks(layout.count, rowsPerChunk);
  const pool = workers instanceof PlyWorkerPool ? workers : new PlyWorkerPool(workers, workerFactory);
  const abort = () => pool.terminate(signal!.reason);
  signal?.addEventListener("abort", abort, { once: true });
  let next = 0;
  let done = 0;
  async function run() {
    while (next < chunks.length) {
      const { row, rows } = chunks[next++];
      const start = layout.dataStart + row * layout.rowBytes;
      const end = start + rows * layout.rowBytes - 1;
      const table = await pool.decode({ url, start, end, layout, rows, sh });
      signal?.throwIfAborted();
      if (table.count !== rows) throw new Error("plyStream: wrong chunk size");
      data.copyFrom(ArrayData.fromTransferable(table), { dstStart: row, count: rows });
      done += rows;
      onProgress?.(done / layout.count);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(pool.count, chunks.length) }, run));
    signal?.throwIfAborted();
    if (!layout.count) onProgress?.(1);
    return data;
  } finally {
    signal?.removeEventListener("abort", abort);
    if (pool !== workers) pool.terminate();
  }
}

const cacheMagic = "SWSCAN01";
const manifestLimit = 1024 * 1024;
const aligned = (n: number) => Math.ceil(n / 8) * 8;
type CacheIdentity = { stamp: string; formatKey: string };
type ChannelInfo = { type: string; offset: number; length: number };
type CachePart = { offset: number; bytes: Uint8Array<ArrayBuffer> };
type Bundle = TransferableArrayData["bundles"][string];
export type ScanCacheManifest = CacheIdentity & Omit<TransferableArrayData, "bundles"> & {
  version: number;
  bytes: number;
  bundles: Record<string, Omit<Bundle, "channels"> & { channels: Record<string, ChannelInfo> }>;
};

// Only the header is new storage. Channel lengths include the unused rows at the end.
export function encodeScanCache(data: ArrayData, { stamp = "", formatKey = "" }: Partial<CacheIdentity> = {}) {
  const { count, capacity, meta, bundles } = data.toTransferable();
  const manifest: ScanCacheManifest = { version: 1, stamp, formatKey, count, capacity, meta, bundles: {}, bytes: 0 };
  const parts: CachePart[] = [];
  const channels: ChannelInfo[] = [];
  for (const [name, { def, meta, channels: arrays }] of Object.entries(bundles)) {
    const info: Record<string, ChannelInfo> = {};
    for (const [key, a] of Object.entries(arrays)) {
      info[key] = { type: a.constructor.name, offset: 0, length: a.byteLength };
      channels.push(info[key]);
      parts.push({ offset: 0, bytes: new Uint8Array(a.buffer, a.byteOffset, a.byteLength) });
    }
    manifest.bundles[name] = { def, meta, channels: info };
  }
  // Absolute offsets can gain a digit when the header grows. Iterate to a stable padded size.
  let start = 0;
  for (;;) {
    let offset = start;
    for (const [i, channel] of channels.entries()) {
      parts[i].offset = channel.offset = offset;
      offset += channel.length;
    }
    manifest.bytes = offset;
    const json = new TextEncoder().encode(JSON.stringify(manifest));
    if (json.length > manifestLimit) throw Error("scanCache: manifest too large");
    const size = aligned(12 + json.length);
    if (start === size) {
      const bytes = new Uint8Array(size);
      bytes.set(new TextEncoder().encode(cacheMagic));
      new DataView(bytes.buffer).setUint32(8, json.length, true);
      bytes.set(json, 12);
      parts.unshift({ offset: 0, bytes });
      return { manifest, parts };
    }
    start = size;
  }
}

function checkCache(valid: unknown, message: string): asserts valid {
  if (!valid) throw Error(message);
}

function allocateCache(m: ScanCacheManifest, start: number, total: number) {
  const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  checkCache(m.version === 1 && m.bytes === total && typeof m.stamp === "string" && typeof m.formatKey === "string"
    && Number.isSafeInteger(m.count) && Number.isSafeInteger(m.capacity) && m.count >= 0 && m.capacity >= m.count
    && record(m.meta) && record(m.bundles), "invalid manifest");
  const table: TransferableArrayData = { count: m.count, capacity: m.capacity, meta: m.meta, bundles: {} };
  const parts: (CachePart & { bundle: string })[] = [];
  let next = start;
  for (const [name, { def, meta, channels }] of Object.entries(m.bundles)) {
    checkCache(name !== "__proto__" && record(meta) && record(def.channels) && record(channels)
      && [1, 2, 4].includes(def.packing) && typeof def.serialize === "boolean"
      && Object.keys(def.channels).length === Object.keys(channels).length, "invalid bundle");
    const arrays: Bundle["channels"] = {};
    for (const [key, info] of Object.entries(channels)) {
      checkCache(key !== "__proto__" && Object.hasOwn(def.channels, key), "unknown channel");
      const format = ArrayFormats.info(def.channels[key]);
      checkCache(info.type === format.array.name && info.length === m.capacity * format.bytes
        && info.offset === next && next + info.length <= total, "invalid channel");
      const a = new format.array(m.capacity * format.components);
      arrays[key] = a;
      parts.push({ bundle: name, offset: next, bytes: new Uint8Array(a.buffer) });
      next += info.length;
    }
    table.bundles[name] = { def, meta, channels: arrays };
  }
  checkCache(next === total, "wrong file size");
  const data = ArrayData.fromTransferable(table);
  checkCache(Splats.find(data), "no splats");
  return { data: data as SplatData, parts };
}

type CacheOptions = Partial<CacheIdentity> & Pick<Options, "onProgress"> & {
  signal?: AbortSignal; concurrency?: number; sliceBytes?: number;
};

/** A scan whose base channels are filled. `rest` is there while its view-dependent color is still being read. */
export type StagedScan = { data: SplatData; rest?: { bundle: string; loaded: Promise<void> } };

export async function loadScanCache(url: string, options: CacheOptions = {}): Promise<SplatData> {
  return (await readScanCache(url, options, Infinity)).data;
}

/**
 * Open a saved copy as soon as everything but the view-dependent color (SH) is in. SH is read behind it into the same
 * arrays, and rest.loaded settles once it is complete. A copy with less than restMin bytes of SH is read whole.
 */
export function openScanCache(url: string, { restMin = 64 * 1024 * 1024, ...options }: CacheOptions & { restMin?: number } = {}) {
  return readScanCache(url, options, restMin);
}

async function readScanCache(url: string, {
  signal, onProgress, concurrency = 8, sliceBytes = 64 * 1024 * 1024, stamp, formatKey,
}: CacheOptions, restMin: number): Promise<StagedScan> {
  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  let total = 0;
  function fail(error: unknown): never {
    stop.abort();
    signal?.throwIfAborted();
    throw Error("scanCache: unusable " + (error instanceof Error ? error.message : String(error)));
  }
  async function fill(offset: number, bytes: Uint8Array) {
    active.throwIfAborted();
    const { body, totalBytes } = await fetchPlyRange(url, offset, offset + bytes.length - 1, active);
    const reader = body.getReader();
    let at = 0;
    try {
      total ||= totalBytes;
      checkCache(total === totalBytes && offset + bytes.length <= total, "inconsistent range");
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes.set(value, at);
        at += value.length;
      }
      checkCache(at === bytes.length, "short response");
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  try {
    checkCache(Number.isSafeInteger(concurrency) && concurrency > 0 && Number.isSafeInteger(sliceBytes) && sliceBytes > 0,
      "invalid range options");
    const prefix = new Uint8Array(12);
    await fill(0, prefix);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    checkCache(decoder.decode(prefix.subarray(0, 8)) === cacheMagic, "wrong magic");
    const length = new DataView(prefix.buffer).getUint32(8, true);
    const start = aligned(12 + length);
    checkCache(length > 0 && length <= manifestLimit && start <= total, "invalid manifest size");
    const header = new Uint8Array(start - 12);
    await fill(12, header);
    checkCache(header.subarray(length).every(n => n === 0), "invalid padding");
    const manifest: ScanCacheManifest = JSON.parse(decoder.decode(header.subarray(0, length)));
    checkCache((stamp === undefined || manifest.stamp === stamp) && (formatKey === undefined || manifest.formatKey === formatKey),
      "stale copy");
    const { data, parts } = allocateCache(manifest, start, total);
    let done = start;
    async function read(group: CachePart[]) {
      function* slices() {
        for (const { offset, bytes } of group) {
          for (let i = 0; i < bytes.length; i += sliceBytes) {
            yield { offset: offset + i, bytes: bytes.subarray(i, i + sliceBytes) };
          }
        }
      }
      const pending = slices();
      async function run() {
        for (const slice of pending) {
          await fill(slice.offset, slice.bytes);
          active.throwIfAborted();
          done += slice.bytes.length;
          onProgress?.(done / total);
        }
      }
      const count = group.reduce((sum, p) => sum + Math.ceil(p.bytes.length / sliceBytes), 0);
      await Promise.all(Array.from({ length: Math.min(count, concurrency) }, run));
      active.throwIfAborted();
      return count;
    }
    // Find SH by its bundle. Its place in the file is not part of the format.
    const bundle = Sh.find(data.bundles)?.name;
    const rest = parts.filter(p => p.bundle === bundle);
    if (bundle === undefined || rest.reduce((sum, p) => sum + p.bytes.length, 0) < restMin) {
      if (!await read(parts)) onProgress?.(1);
      return { data };
    }
    await read(parts.filter(p => p.bundle !== bundle));
    const loaded = read(rest).then(() => {}, fail);
    loaded.catch(() => {}); // It can fail before the caller has the promise.
    return { data, rest: { bundle, loaded } };
  } catch (error) {
    return fail(error);
  }
}

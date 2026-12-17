import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, stat, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { scanCacheKey } from "./build.mts";
import type { FilmDoc } from "./film-types.ts";

type Entry = NonNullable<FilmDoc["scanCache"]>[string];
type Upload = Entry & { id: string; temp: string; ranges: [number, number][] };
const magic = Buffer.from("SWSCAN01");
const freeBytes = async (dir: string) => {
  const fs = await statfs(dir);
  return fs.bavail * fs.bsize;
};

// Check the identity inside the file, even after a restart. The reader validates the Radix layout.
async function inspect(path: string, stamp: string, formatKey: string): Promise<Entry | undefined> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const prefix = Buffer.alloc(12);
    if ((await file.read(prefix)).bytesRead !== 12 || !prefix.subarray(0, 8).equals(magic)) return;
    const length = prefix.readUInt32LE(8);
    if (!length || length > 1024 * 1024 || 12 + length > size) return;
    const json = Buffer.alloc(length);
    if ((await file.read(json)).bytesRead !== length) return;
    const m = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
    if (m.version === 1 && m.bytes === size && m.stamp === stamp && m.formatKey === formatKey) {
      return { stamp, formatKey, bytes: size };
    }
  } finally {
    await file.close();
  }
}

export async function createScanStore(root: string, film: () => FilmDoc | null, free = freeBytes) {
  const dir = join(root, "review", "out", "scan-cache");
  const uploads = new Map<string, Upload>();
  const files = () => readdir(dir).catch(() => []);
  const remove = (path: string) => unlink(path).catch(() => {});
  for (const file of await files()) {
    if (/\.swscan\.[\w-]+\.part$/.test(file)) await remove(join(dir, file));
  }

  function allowed(name: string) {
    return /^[\w .-]+\.ply$/i.test(name) && Object.hasOwn(film()?.scanStamps ?? {}, name);
  }
  async function current(name: string) {
    if (!allowed(name)) return;
    const info = await stat(join(root, "public", name)).catch(() => undefined);
    if (info?.isFile()) return info.size + "-" + info.mtimeMs;
  }
  const pathOf = (name: string, stamp: string) => join(dir, name + "." + stamp.replace(/[^\w-]/g, "_") + ".swscan");

  async function committed(name: string, stamp: string, key: string) {
    const path = pathOf(name, stamp);
    const entry = await inspect(path, stamp, key).catch(() => undefined);
    if (entry) return { path, entry };
  }
  async function lookup(name: string) {
    const stamp = await current(name);
    const key = scanCacheKey(root);
    if (key && stamp) return committed(name, stamp, key);
  }
  async function state(stamps?: FilmDoc["scanStamps"]) {
    const key = scanCacheKey(root);
    if (!key) return {};
    const scanCache: NonNullable<FilmDoc["scanCache"]> = {};
    for (const name of Object.keys(film()?.scanStamps ?? {})) {
      const stamp = await current(name);
      if (!stamp) continue;
      if (stamps) stamps[name] = stamp;
      const hit = await committed(name, stamp, key);
      if (hit) scanCache[name] = hit.entry;
    }
    return { scanCacheKey: key, scanCache };
  }

  // Serialize filesystem changes. Receive request bodies outside the queue so slow clients
  // cannot block a new begin or shutdown. Recheck the upload id before opening the file.
  let closed = false;
  let tail = Promise.resolve();
  function change<T>(fn: () => Promise<T>) {
    const task = tail.then(fn);
    tail = task.then(() => {}, () => {});
    return task;
  }

  const begin = (name: string, body: Entry) => change(async () => {
    const stamp = await current(name);
    if (closed || !stamp) return { status: 404 };
    const formatKey = scanCacheKey(root);
    if (!formatKey || body?.stamp !== stamp || body.formatKey !== formatKey) return { status: 409 };
    const { bytes } = body;
    if (!Number.isSafeInteger(bytes) || bytes < 12) return { status: 400 };
    await mkdir(dir, { recursive: true });
    const old = uploads.get(name);
    uploads.delete(name);
    if (old) await remove(old.temp);
    if (await free(dir) < 2 * bytes) return { status: 507 };
    const id = randomUUID(), temp = pathOf(name, stamp) + "." + id + ".part";
    await (await open(temp, "wx")).close();
    uploads.set(name, { temp, id, stamp, formatKey, bytes, ranges: [] });
    return { status: 200, id };
  });

  async function put(name: string, id: string, offset: number, req: IncomingMessage) {
    const upload = uploads.get(name);
    if (!allowed(name) || !upload || upload.id !== id) return 404;
    const length = Number(req.headers["content-length"]);
    const end = offset + length;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0
        || length > 32 * 1024 * 1024 || end > upload.bytes) return 400;
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of req) {
      received += chunk.length;
      if (received > length) return 400;
      chunks.push(chunk);
    }
    if (received !== length) return 400;
    return change(async () => {
      if (closed || !allowed(name) || uploads.get(name) !== upload) return 404;
      if (upload.ranges.some(([a, b]) => a < end && offset < b)) return 409;
      const file = await open(upload.temp, "r+");
      try {
        if ((await file.writev(chunks, offset)).bytesWritten !== length) return 500;
        upload.ranges.push([offset, end]);
        return 200;
      } finally {
        await file.close();
      }
    });
  }

  const commit = (name: string, id: string) => change(async () => {
    const u = uploads.get(name);
    if (closed || !allowed(name) || !u || u.id !== id) return 404;
    // Size alone is insufficient for out-of-order writes into a sparse file.
    if (u.ranges.reduce((n, [a, b]) => n + b - a, 0) !== u.bytes) return 409;
    const entry = await inspect(u.temp, u.stamp, u.formatKey).catch(() => undefined);
    if (entry?.bytes !== u.bytes || await current(name) !== u.stamp || scanCacheKey(root) !== u.formatKey) return 409;
    const path = pathOf(name, u.stamp);
    await rename(u.temp, path);
    uploads.delete(name);
    for (const file of await files()) {
      if (file.startsWith(name + ".") && /^\d+-[\d_]+\.swscan$/.test(file.slice(name.length + 1))
          && join(dir, file) !== path) await remove(join(dir, file));
    }
    return 200;
  });

  async function close() {
    closed = true;
    await tail;
    for (const upload of uploads.values()) await remove(upload.temp);
    uploads.clear();
  }
  return { begin, put, commit, lookup, state, close };
}

import type { SplatData, TransferableArrayData, TypedArray } from "@sparkjsdev/radix/core";

function sameMeta(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const entries = Object.entries(a);
  return entries.length === Object.keys(b).length && entries.every(([key, value]) =>
    Object.hasOwn(b, key) && sameMeta(value, (b as Record<string, unknown>)[key]));
}

// Compare the full allocation, including unused rows. Preserve the bit pattern of float channels too.
function sameChannel(a: TypedArray, b: TypedArray): boolean {
  if (a.constructor !== b.constructor || a.length !== b.length) return false;
  const x = a instanceof Float32Array ? new Uint32Array(a.buffer, a.byteOffset, a.length) : a;
  const y = b instanceof Float32Array ? new Uint32Array(b.buffer, b.byteOffset, b.length) : b;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

export function compareScanTables(a: TransferableArrayData, b: TransferableArrayData): string[] {
  const differences: string[] = [];
  if (a.count !== b.count) differences.push("count");
  if (a.capacity !== b.capacity) differences.push("capacity");
  if (!sameMeta(a.meta, b.meta)) differences.push("meta");
  for (const name of new Set([...Object.keys(a.bundles), ...Object.keys(b.bundles)])) {
    const left = a.bundles[name], right = b.bundles[name];
    if (!left || !right) {
      differences.push(name);
      continue;
    }
    if (!sameMeta(left.def, right.def)) differences.push(name + ".def");
    if (!sameMeta(left.meta, right.meta)) differences.push(name + ".meta");
    for (const key of new Set([...Object.keys(left.channels), ...Object.keys(right.channels)])) {
      const x = left.channels[key], y = right.channels[key];
      if (!x || !y || !sameChannel(x, y)) differences.push(name + "." + key);
    }
  }
  return differences.slice(0, 8);
}

export async function runScanCheck(
  { loadPlyStream, loadPlyParallel, loadScanCache }: Partial<typeof import("@project/plyStream.ts")>,
  url: string, workers?: { url: string; count: number }, cacheUrl?: string,
) {
  if (!workers || !loadPlyStream || !loadPlyParallel) return { unsupported: true } as const;
  const start = performance.now();
  const stream = await loadPlyStream(url);
  const middle = performance.now();
  let parallel: SplatData | undefined;
  let cached: SplatData | undefined;
  try {
    parallel = await loadPlyParallel(url, { workers });
    const end = performance.now();
    const differences = compareScanTables(stream.toTransferable(), parallel.toTransferable());
    let cache;
    if (cacheUrl && loadScanCache) {
      parallel.setCapacity(0);
      parallel = undefined;
      const before = performance.now();
      cached = await loadScanCache(cacheUrl);
      const cacheMs = performance.now() - before;
      const cacheDifferences = compareScanTables(stream.toTransferable(), cached.toTransferable());
      cache = { cacheMs, cacheEqual: cacheDifferences.length === 0, cacheDifferences };
    }
    return {
      rows: stream.count, streamMs: middle - start, parallelMs: end - middle,
      workers: workers.count, equal: differences.length === 0, differences,
      ...cache,
    };
  } finally {
    stream.setCapacity(0);
    parallel?.setCapacity(0);
    cached?.setCapacity(0);
  }
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { Splats } from "@sparkjsdev/radix/core";
import { scanWorkerOptions } from "../src/page/api.ts";
import { compareScanTables, runScanCheck } from "../src/page/scanCheck.ts";

const timeout = { timeout: 10_000 };

test("scan worker options require a hash and honor limits, opt-out and measurement counts", timeout, () => {
  const scanWorkerHash = "abc123";
  const option = (search: string, hardwareConcurrency?: number) =>
    scanWorkerOptions({ scanWorkerHash, search, hardwareConcurrency });
  assert.equal(scanWorkerOptions({ search: "?workers=8" }), undefined);
  assert.equal(option("?timing=1&workers=0", 24), undefined);
  assert.deepEqual(option(""), { url: "/scan-worker.js?v=abc123", count: 2 });
  assert.equal(option("", 1)?.count, 1);
  assert.equal(option("", 12)?.count, 10);
  assert.equal(option("", 64)?.count, 16);
  for (const n of [1, 7, 32]) assert.equal(option("?workers=" + n, 8)?.count, n);
  for (const bad of ["33", "-1", "2.5", "8x", ""]) assert.equal(option("?workers=" + bad, 8)?.count, 6);
});

test("scan comparison checks metadata, valid rows, padding and missing channels in either table", timeout, () => {
  const original = Splats.make(3).toTransferable();
  original.meta = { source: "sample", nested: { a: 1, b: [2] } };
  const copy = structuredClone(original);
  copy.meta = { nested: { b: [2], a: 1 }, source: "sample" };
  assert.deepEqual(compareScanTables(original, copy), []);
  const bundle = copy.bundles.extSplats;
  bundle.meta = { different: true };
  bundle.channels.extA[0] = 1;
  bundle.channels.extB[bundle.channels.extB.length - 1] = 2;
  assert.deepEqual(compareScanTables(original, copy), ["extSplats.meta", "extSplats.extA", "extSplats.extB"]);
  const missing = structuredClone(original);
  delete missing.bundles.extSplats.channels.extA;
  for (const diff of [compareScanTables(original, missing), compareScanTables(missing, original)]) {
    assert.deepEqual(diff, ["extSplats.extA"]);
  }
  delete missing.bundles.extSplats;
  assert.deepEqual(compareScanTables(missing, original), ["extSplats"]);
  copy.count++;
  copy.capacity++;
  copy.meta = {};
  assert.deepEqual(compareScanTables(copy, original).slice(0, 3), ["count", "capacity", "meta"]);
});

test("scan check uses both decoders in order and releases its tables, including on failure", timeout, async () => {
  const url = "https://example.invalid/scan/scene.ply";
  const workers = { url: "/scan-worker.js?v=hash", count: 4 };
  const stream = Splats.make(3), parallel = Splats.make(3);
  const calls: string[] = [];
  const loaders = {
    async loadPlyStream(path: string) { calls.push(path); return stream; },
    async loadPlyParallel(path: string, options: { workers: unknown }) {
      calls.push(path);
      assert.deepEqual(options.workers, workers);
      return parallel;
    },
  };
  assert.deepEqual(await runScanCheck({ loadPlyStream: loaders.loadPlyStream }, url, workers), { unsupported: true });
  assert.deepEqual(await runScanCheck(loaders, url, undefined), { unsupported: true });
  const result = await runScanCheck(loaders, url, workers);
  assert.ok("equal" in result && result.equal);
  assert.deepEqual(result.differences, []);
  assert.equal(result.rows, 3);
  assert.equal(result.workers, 4);
  assert.ok(result.streamMs >= 0 && result.parallelMs >= 0);
  assert.deepEqual(calls, [url, url]);
  assert.equal(stream.capacity + parallel.capacity, 0);
  const other = Splats.make(2);
  await assert.rejects(runScanCheck({
    loadPlyStream: async () => other,
    loadPlyParallel: async () => { throw Error("failed"); },
  }, url, workers), /failed/);
  assert.equal(other.capacity, 0);
});

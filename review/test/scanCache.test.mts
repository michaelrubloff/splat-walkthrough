import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Splats } from "@sparkjsdev/radix/core";
import { scanCacheKey } from "../src/build.mts";
import { startServer } from "../src/server.mts";
import { runScanCheck } from "../src/page/scanCheck.ts";

const timeout = { timeout: 20_000 };
const hook = registerHooks({ resolve(name, context, next) {
  return next(name, name === "@sparkjsdev/radix/core" ? { ...context, parentURL: import.meta.url } : context);
} });
const project = await import("../../core/src/plyStream.ts").finally(() => hook.deregister());
const decoder = "export function loadScanCache() {}";
const version = JSON.parse(readFileSync(new URL("../node_modules/@sparkjsdev/radix/package.json", import.meta.url), "utf8")).version;
const core = readFileSync(new URL("../node_modules/@sparkjsdev/radix/dist/radix-core.module.js", import.meta.url));
const formatKey = createHash("sha256").update(decoder).update(version).update(createHash("sha256").update(core).digest()).digest("hex");
const name = "scene.ply", stamp = "8-100";
const state = { scanCacheKey: formatKey, scanCache: { [name]: { stamp, formatKey, bytes: 100 } } };

function installRadix(root: string, bytes: string) {
  const pkg = join(root, "node_modules/@sparkjsdev/radix");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@sparkjsdev/radix", version, main: "index.js" }));
  writeFileSync(join(pkg, "index.js"), "");
  const path = join(pkg, "dist/radix-core.module.js");
  writeFileSync(path, bytes);
  utimesSync(path, 100, 100);
  return path;
}

test("scan key follows Radix bytes across installs with the same version", timeout, t => {
  function key(bytes: string) {
    const root = mkdtempSync(join(tmpdir(), "radix-key-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/phone.ts"), 'export const ENGINE_KIND = "radix";');
    writeFileSync(join(root, "src/plyStream.ts"), decoder);
    installRadix(root, bytes);
    return scanCacheKey(root);
  }
  const first = key("one");
  assert.ok(first);
  assert.equal(key("one"), first);
  assert.notEqual(key("two"), first);
});

test("running server notices Radix changes and disables caching if core disappears", timeout, async t => {
  const { root, request } = await fixture(t);
  const path = installRadix(root, "one");
  const key = async () => (await (await request("/api/state")).json()).scanCacheKey;
  const first = await key();
  assert.ok(first);
  writeFileSync(path, "two");
  utimesSync(path, 200, 200);
  const second = await key();
  assert.ok(second && second !== first);
  writeFileSync(path, "three");
  utimesSync(path, 200, 200);
  assert.notEqual(await key(), second);
  rmSync(path);
  assert.equal(await key(), undefined);
});

test("a replaced PLY opens with a fresh stamp and uploads through the real HTTP routes", timeout, async t => {
  const { scan, request, stampOf, server, space } = await fixture(t);
  writeFileSync(scan, "replacement PLY");
  const film = await (await request("/api/film")).json();
  assert.equal(film.scanStamps[name], stampOf());
  const { createScanCache } = await import("../src/page/scanCache.ts");
  const { compareScanTables } = await import("../src/page/scanCheck.ts");
  const cache = createScanCache(project, await (await request("/api/state")).json(), "")!;
  t.after(() => cache.dispose());
  space(1_000_000_000);
  const native = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (path: string, init: RequestInit) => native(new URL(path, server.url), init));
  const original = Splats.make(2_100_000);
  original.bundles.extSplats.channels.extB.data.fill(123, 8_380_000);
  cache.save(name, film.scanStamps[name], original);
  await cache.firstFrame();
  const hit = await project.loadScanCache("/scan-cache/" + name, { signal: t.signal, formatKey, stamp: stampOf() });
  assert.deepEqual(compareScanTables(original.toTransferable(), hit.toTransferable()), []);
});

test("page gates cache support, waits for first frame, uploads views three at a time and commits once", timeout, async t => {
  const { createScanCache } = await import("../src/page/scanCache.ts");
  assert.equal(createScanCache({}, state, ""), undefined);
  assert.equal(createScanCache(project, {}, ""), undefined);
  assert.equal(createScanCache(project, state, "?cache=0"), undefined);
  const cache = createScanCache(project, state, "", 1024)!;
  t.after(() => cache.dispose());
  assert.equal(cache.url(name), "/scan-cache/scene.ply");
  assert.equal(cache.url("missing.ply"), undefined);
  const data = Splats.make(9);
  const buffers = project.encodeScanCache(data).parts.slice(1).map(p => p.bytes.buffer);
  let busy = 0, peak = 0, commits = 0, begins = 0;
  const slices = new Map<number, Uint8Array>();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/begin")) {
      begins++;
      assert.deepEqual(JSON.parse(String(init.body)), { stamp, formatKey, bytes: project.encodeScanCache(data, { stamp, formatKey }).manifest.bytes });
      return Response.json({ id: "abc" });
    }
    if (url.endsWith("/abc/commit")) {
      commits++;
      return Response.json({});
    }
    assert.equal(init.method, "PUT");
    const offset = Number(new URL(url, "http://localhost").searchParams.get("offset"));
    const bytes = init.body as Uint8Array<ArrayBuffer>;
    assert.ok(bytes.length <= 1024);
    if (offset >= project.encodeScanCache(data, { stamp, formatKey }).parts[1].offset) assert.ok(buffers.includes(bytes.buffer));
    slices.set(offset, bytes);
    peak = Math.max(peak, ++busy);
    await Promise.resolve();
    busy--;
    return new Response(null);
  });
  cache.save(name, stamp, data);
  assert.equal(begins, 0);
  await cache.firstFrame();
  await cache.firstFrame();
  assert.deepEqual([begins, peak, commits], [1, 3, 1]);
  const { parts, manifest } = project.encodeScanCache(data, { stamp, formatKey });
  const file = new Uint8Array(manifest.bytes);
  for (const [offset, bytes] of slices) file.set(bytes, offset);
  assert.equal([...slices.values()].reduce((sum, bytes) => sum + bytes.length, 0), file.length);
  for (const p of parts) assert.deepEqual(file.slice(p.offset, p.offset + p.bytes.length), p.bytes);
});

test("base color first is on by default, off by address, and never asked of a project without it", timeout, async () => {
  const { wantsBaseFirst } = await import("../src/page/scanCache.ts");
  assert.equal(wantsBaseFirst("", project), true);
  assert.equal(wantsBaseFirst("?timing=1&firstpicture=1", project), true);
  assert.equal(wantsBaseFirst("?firstpicture=0", project), false);
  const { openScanCache: _, ...older } = project;
  assert.equal(wantsBaseFirst("", older), false);
  assert.equal(wantsBaseFirst("", {}), false);
});

test("page aborts unfinished writes on disposal and gives up quietly on refusal", timeout, async t => {
  const { createScanCache } = await import("../src/page/scanCache.ts");
  for (const mode of ["pending", "writing", "refused"]) {
    const cache = createScanCache(project, state, "")!;
    t.after(() => cache.dispose());
    const calls: string[] = [];
    let signal: AbortSignal | null | undefined;
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      calls.push(url);
      signal = init.signal;
      if (mode === "refused") return new Response(null, { status: 507 });
      if (url.endsWith("/begin")) return Response.json({ id: "abc" });
      cache.dispose();
      throw Error("aborted");
    });
    cache.save(name, stamp, Splats.make(3));
    if (mode === "pending") cache.dispose();
    await cache.firstFrame();
    if (mode === "writing") assert.ok(signal?.aborted);
    else assert.equal(calls.length, mode === "pending" ? 0 : 1);
    assert.ok(!calls.some(url => url.endsWith("/commit")));
    t.mock.restoreAll();
  }
});

test("scan check compares the third table including padding and releases it", timeout, async () => {
  const cached = Splats.make(1);
  cached.toTransferable().bundles.extSplats.channels.extA.fill(7, 4);
  const result = await runScanCheck({
    loadPlyStream: async () => Splats.make(1), loadPlyParallel: async () => Splats.make(1),
    loadScanCache: async url => { assert.equal(url, "cache"); return cached; },
  }, "ply", { url: "worker", count: 2 }, "cache");
  assert.ok("cacheMs" in result && result.cacheMs! >= 0 && result.equal && !result.cacheEqual);
  assert.equal(cached.capacity, 0);
});

async function fixture(t: TestContext, enabled = true) {
  const root = mkdtempSync(join(tmpdir(), "review-cache-"));
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    try { await server?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
  });
  const dir = join(root, "review/out/scan-cache"), scan = join(root, "public", name);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "public"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/motion.ts"), "");
  writeFileSync(join(root, "src/phone.ts"), 'export const ENGINE_KIND = "radix";');
  writeFileSync(join(root, "src/plyStream.ts"), decoder);
  writeFileSync(scan, "ply");
  const stampOf = () => statSync(scan).size + "-" + statSync(scan).mtimeMs;
  writeFileSync(join(root, "review/out/film.json"), JSON.stringify({ track: {}, engineKey: "test", scanStamps: { [name]: stampOf() } }));
  if (enabled) writeFileSync(join(dir, "scene.ply.1-2.swscan.stale.part"), "");
  let free = 0;
  server = await startServer({ projectDir: root, open: false, scanCache: enabled, scanCacheFree: async () => free,
    exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }),
    pageBuild: { async rebuild() { return { js: Buffer.from(""), hash: "test", report: { arrow: false, holds: [] } }; }, async dispose() {} },
  });
  const request = (path: string, options?: RequestInit) => fetch(server!.url + path, { signal: t.signal, ...options });
  const post = (path: string, body: object, origin = server!.url) => request("/api/scan-cache/" + path, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { root, dir, scan, request, post, stampOf, server, space: (n: number) => { free = n; } };
}

test("store guards, free space, bounds, holes, replacement, range reads, freshness and cleanup", timeout, async t => {
  const { root, dir, scan, request, post, stampOf, server, space } = await fixture(t);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal((await (await request("/api/state")).json()).scanCacheKey, formatKey);
  const path = name + "/begin";
  for (const pass of [1, 2]) {
    const stamp = stampOf();
    const { parts, manifest } = project.encodeScanCache(Splats.make(pass), { stamp, formatKey });
    const bytes = manifest.bytes, body = { bytes, stamp, formatKey };
    const file = new Uint8Array(bytes);
    for (const part of parts) file.set(part.bytes, part.offset);
    space(2 * bytes - 1);
    assert.equal((await post(path, body)).status, 507);
    space(2 * bytes);
    assert.equal((await post(path, body, "https://bad.invalid")).status, 403);
    assert.equal((await post("other.ply/begin", body)).status, 404);
    assert.equal((await post("..%2Fscene.ply/begin", body)).status, 404);
    assert.equal((await post(path, { ...body, stamp: "old" })).status, 409);
    assert.equal((await post(path, { ...body, formatKey: "old" })).status, 409);
    const begin = async () => {
      const res = await post(path, body);
      assert.equal(res.status, 200);
      return name + "/" + (await res.json()).id;
    };
    const old = await begin(), current = await begin();
    assert.equal(readdirSync(dir).filter(p => p.endsWith(".part")).length, 1);
    const put = (id: string, offset: number, data: Uint8Array<ArrayBuffer>) =>
      request("/api/scan-cache/" + id + "?offset=" + offset, { method: "PUT", body: data });
    assert.ok(!(await put(old, 0, file)).ok);
    assert.ok(!(await put(current, -1, file)).ok);
    assert.ok(!(await put(current, 1, file)).ok);
    assert.ok((await put(current, 50, file.subarray(50))).ok);
    assert.ok(!(await post(current + "/commit", {})).ok);
    assert.ok((await put(current, 0, file.subarray(0, 50))).ok);
    assert.ok((await post(current + "/commit", {})).ok);
    assert.equal(readdirSync(dir).length, 1);
    for (const route of ["/api/state", "/api/film"]) assert.deepEqual((await (await request(route)).json()).scanCache, { [name]: body });
    const answer = await request("/scan-cache/" + name, { headers: { Range: "bytes=10-37" } });
    assert.equal(answer.status, 206);
    assert.deepEqual(new Uint8Array(await answer.arrayBuffer()), file.slice(10, 38));
    const stored = join(dir, readdirSync(dir)[0]);
    file[0] ^= 128;
    writeFileSync(stored, file);
    assert.equal((await request("/scan-cache/" + name)).status, 404);
    file[0] ^= 128;
    writeFileSync(stored, file.subarray(0, -1));
    assert.deepEqual((await (await request("/api/state")).json()).scanCache, {});
    writeFileSync(stored, file);
    if (pass === 1) writeFileSync(scan, "changed");
    else {
      await begin();
      writeFileSync(join(root, "src/plyStream.ts"), decoder + " ");
    }
    assert.equal((await request("/scan-cache/" + name)).status, 404);
    assert.deepEqual((await (await request("/api/state")).json()).scanCache, {});
  }
  await server.close();
  assert.ok(!readdirSync(dir).some(p => p.endsWith(".part")));
});

test("--no-scan-cache disables advertisement, reads and writes", timeout, async t => {
  const { post, request, dir } = await fixture(t, false);
  assert.equal((await (await request("/api/state")).json()).scanCacheKey, undefined);
  assert.equal((await post(name + "/begin", {})).status, 404);
  assert.equal((await request("/scan-cache/" + name)).status, 404);
  assert.deepEqual(readdirSync(dir), []);
});

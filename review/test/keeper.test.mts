import assert from "node:assert/strict";
import { test } from "node:test";
import { ArrayData, Splats } from "@sparkjsdev/radix/core";
import { keeperMessages } from "../src/page/keeper.ts";
import { canKeepTables, keepAndReload, takeKeptTables } from "../src/page/keptTables.ts";
import { scanUrl } from "../src/page/api.ts";

const timeout = { timeout: 10_000 };
const origin = "http://localhost:4321";
const entry = (name = "scene.ply") => ({
  name, stamp: "current", url: scanUrl(name), table: Splats.make(3).toTransferable(),
});

function keeper() {
  const replies: { type: string; tables?: ReturnType<typeof entry>[] }[] = [];
  const frame = {
    postMessage(data: typeof replies[number], target: string, transfer: ArrayBuffer[] = []) {
      assert.equal(target, origin);
      assert.deepEqual(new Set(transfer), new Set(ArrayData.transferables(data)));
      replies.push(structuredClone(data, { transfer }));
    },
  } as unknown as Window;
  const handle = keeperMessages({ contentWindow: frame }, origin);
  const send = (data: unknown, from = origin, source = frame) =>
    handle({ data, origin: from, source });
  return { replies, send };
}

test("keeper transfers every buffer exactly once, including shared views and metadata", timeout, () => {
  const { replies, send } = keeper();
  const tables = [entry(), entry("sky.ply")];
  const bytes = new Uint8Array(8);
  tables[0].table.meta = { bytes, alias: bytes.subarray(1), more: [new ArrayBuffer(4)] };
  const expected = structuredClone(tables);
  send({ type: "scan-keep", tables });
  send({ type: "scan-take" });
  send({ type: "scan-take" });
  assert.equal(bytes.byteLength, 0);
  assert.deepEqual(replies, [
    { type: "scan-kept" }, { type: "scan-tables", tables: expected }, { type: "scan-tables", tables: [] },
  ]);
});

test("keeper replaces and drops tables and ignores other origins and sources", timeout, () => {
  const { replies, send } = keeper();
  send({ type: "scan-keep", tables: [entry()] });
  send({ type: "scan-keep", tables: [entry("latest.ply")] });
  for (const type of ["scan-take", "scan-keep", "scan-drop"]) {
    send({ type, tables: [] }, "http://localhost:4322");
    send({ type, tables: [] }, origin, {} as Window);
  }
  assert.equal(replies.length, 2);
  send({ type: "scan-take" });
  assert.equal(replies[2].tables?.[0].name, "latest.ply");
  send({ type: "scan-keep", tables: [entry()] });
  send({ type: "scan-drop" });
  send({ type: "scan-take" });
  assert.deepEqual(replies[4], { type: "scan-tables", tables: [] });
});

function child() {
  const messages: { type: string; tables?: ReturnType<typeof entry>[] }[] = [];
  const listeners = new Set<(event: MessageEvent) => void>();
  const parent = {
    postMessage(data: typeof messages[number], target: string, transfer: ArrayBuffer[] = []) {
      assert.equal(target, origin);
      assert.deepEqual(new Set(transfer), new Set(ArrayData.transferables(data)));
      messages.push(structuredClone(data, { transfer }));
    },
  };
  const page = {
    parent, location: { origin },
    addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.delete(fn),
  } as unknown as Window;
  const reply = (data: unknown, from = origin, source = parent) => {
    for (const fn of listeners) fn({ data, origin: from, source } as unknown as MessageEvent);
  };
  return { page, parent, messages, reply, listeners };
}

test("direct app and silent or unrelated parents do not enable keeping", timeout, async () => {
  const { page, messages, reply, listeners } = child();
  const pending = takeKeptTables(page, async () => ({}), scanUrl, 20);
  const data = { type: "scan-tables", tables: [entry()] };
  reply(data, "https://example.org");
  reply(data, origin, { postMessage() {} });
  assert.equal(await pending, undefined);
  assert.equal(listeners.size, 0);
  assert.deepEqual(messages, [{ type: "scan-take" }]);
  Object.assign(page, { parent: page });
  assert.equal(await takeKeptTables(page, async () => ({}), scanUrl), undefined);
  assert.equal(listeners.size, 0);
});

test("take restores Radix data with current stamps and drops stale or moved scans", timeout, async () => {
  const { page, reply, listeners } = child();
  const stamps = { "scene.ply": "current", "sky.ply": "new", "room.ply": "current" };
  const pending = takeKeptTables(page, async () => stamps, scanUrl);
  const original = entry();
  reply({ type: "scan-tables", tables: [original, entry("sky.ply"), { ...entry("room.ply"), url: "old" }] });
  const options = await pending;
  assert.deepEqual(options?.stamps, stamps);
  assert.deepEqual([...options!.preloaded!.keys()], [original.url]);
  const data = options!.preloaded!.get(original.url)!.data;
  assert.ok(data instanceof ArrayData);
  assert.deepEqual(data.toTransferable(), original.table);
  assert.equal(listeners.size, 0);
});

test("empty take avoids stamp I/O and broken transport, decoding or stamp reads fall back", timeout, async () => {
  const { page, reply, listeners, parent } = child();
  let reads = 0;
  const stamps = async () => { reads++; throw Error("offline"); };
  const take = () => takeKeptTables(page, stamps, scanUrl);
  const empty = take();
  reply({ type: "scan-tables", tables: [] });
  assert.deepEqual(await empty, {});
  assert.equal(reads, 0);
  for (const table of [entry(), { ...entry(), table: null }]) {
    const pending = take();
    reply({ type: "scan-tables", tables: [table] });
    assert.deepEqual(await pending, {});
  }
  assert.equal(reads, 1);
  parent.postMessage = () => { throw Error("blocked"); };
  assert.equal(await take(), undefined);
  assert.equal(listeners.size, 0);
});

function scanView() {
  const data = Splats.make(3);
  const tables = new Map([["scan/scene.ply", { name: "scene.ply", stamp: "current", data }]]);
  const calls: string[] = [];
  const view = {
    enginePath: "radix" as const, backend: "webgpu" as const,
    tables: () => { calls.push("take"); return tables; },
    dispose: async () => { calls.push("dispose"); },
  };
  return { data, calls, view };
}

test("only a ready, healthy WebGPU Radix view with takeTables can hand off scans", timeout, () => {
  const { view } = scanView();
  assert.ok(canKeepTables(view, true, null));
  assert.ok(!canKeepTables(view, false, null));
  assert.ok(!canKeepTables(view, true, "fatal"));
  assert.ok(!canKeepTables({ ...view, backend: "webgl2" }, true, null));
  assert.ok(!canKeepTables({ ...view, enginePath: "spark" }, true, null));
  assert.ok(!canKeepTables({ ...view, tables: undefined }, true, null));
});

test("keep disposes before transfer and waits for the parent's acknowledgement", timeout, async () => {
  const { page, messages, reply, listeners } = child();
  const { data, calls, view } = scanView();
  const buffers = ArrayData.transferables(data.toTransferable());
  const expected = structuredClone(data.toTransferable());
  const pending = keepAndReload(page, view, () => calls.push("reload"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["take", "dispose"]);
  assert.deepEqual(messages, [{ type: "scan-keep", tables: [{ ...entry(), table: expected }] }]);
  assert.ok(buffers.length && buffers.every(b => b.byteLength === 0));
  reply({ type: "scan-kept" }, "https://example.org");
  reply({ type: "scan-kept" }, origin, { postMessage() {} });
  assert.equal(listeners.size, 1);
  reply({ type: "scan-kept" });
  await pending;
  assert.deepEqual(calls, ["take", "dispose", "reload"]);
  assert.equal(listeners.size, 0);
});

test("missing acknowledgement drops the handoff and reloads, as does a failed release", timeout, async () => {
  const { page, messages, listeners } = child();
  const { view, calls } = scanView();
  await keepAndReload(page, view, () => calls.push("reload"), 20);
  assert.deepEqual(messages.map(m => m.type), ["scan-keep", "scan-drop"]);
  assert.deepEqual(calls, ["take", "dispose", "reload"]);
  assert.equal(listeners.size, 0);
  view.tables = () => { throw Error("failed"); };
  await keepAndReload(page, view, () => calls.push("reload"));
  assert.deepEqual(calls.slice(-2), ["dispose", "reload"]);
});

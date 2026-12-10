import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createReviewServer } from "../mcp/server.mts";
import { startServer } from "../src/server.mts";
import { SAMPLE_NOTE, directorFixture, removeTempProject } from "./helpers.mts";

const T = { timeout: 60_000 };
const METHOD = "notifications/claude/channel";

type Push = { content: string; meta: { request_ids: string } };
type Win = { url: string; close: () => Promise<void> };

const open = async (dir: string): Promise<Win> => {
  const s = await startServer({ projectDir: dir, res: "preview", open: false });
  let closed = false;
  return {
    url: s.url,
    close: async () => {
      if (closed) return;
      closed = true;
      await s.close();
    },
  };
};

const rig = async (t: TestContext, opts: { channel?: boolean } = {}) => {
  const dir = await directorFixture();
  const wins: Win[] = [await open(dir)];
  const { server, checkin } = createReviewServer({ projectDir: dir, ...opts });
  const client = new Client({ name: "test", version: "1" });
  const pushes: Push[] = [];
  client.fallbackNotificationHandler = async (n) => {
    if (n.method === METHOD) pushes.push(n.params as unknown as Push);
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.server.connect(b)]);
  t.after(async () => {
    checkin.stop();
    await client.close();
    await server.close();
    for (const w of wins) await w.close();
    removeTempProject(dir);
  });
  return { dir, pushes, win: () => wins[wins.length - 1], restart: async () => void wins.push(await open(dir)) };
};

const post = async (url: string, path: string, body: unknown) =>
  (await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
const aDraft = (text: string) => ({
  item: { group: "Effects", id: "dissolve", name: "Dissolve" },
  cue: { kind: "dissolve", at: 2, from: [2, 0, 3], speed: 4, reach: 4 },
  text,
  t: 2,
  frame: 60,
  anchor: null,
  where: { u: 0.1, v: 0.2, y: 1.5, place: 0, world: [1, 1.5, 2] },
  point: null,
  active: { walk: null, effects: [], graphics: [], speed: 0 },
});
const waitFor = async (what: string, ok: () => boolean | Promise<boolean>) => {
  const end = Date.now() + 15_000;
  while (!(await ok())) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a submit makes one notification naming the ids; drafts alone push nothing", T, async (t) => {
  const r = await rig(t, { channel: true });
  await post(r.win().url, "/api/v1/drafts", aDraft("one"));
  await post(r.win().url, "/api/v1/drafts", aDraft("two"));
  await pause(400);
  assert.equal(r.pushes.length, 0, "nothing is pushed while the user is still adjusting drafts");
  await post(r.win().url, "/api/v1/requests/submit", {});
  await waitFor("a push", () => r.pushes.length >= 1);
  await pause(300);
  assert.deepEqual(r.pushes, [{ content: "2 request(s) submitted in the review window. Call take_request.", meta: { request_ids: "d1,d2" } }]);
});

test("a Submit of notes alone pushes them once", T, async (t) => {
  const r = await rig(t, { channel: true });
  const made = await post(r.win().url, "/api/notes", { note: SAMPLE_NOTE });
  assert.equal(made.id, 1, JSON.stringify(made));
  await pause(400);
  assert.equal(r.pushes.length, 0, "a note not yet submitted is not pushed");
  const sub = await post(r.win().url, "/api/v1/requests/submit", {});
  assert.deepEqual(sub.requests.map((x: { id: string }) => x.id), ["n1"]);
  await waitFor("a push", () => r.pushes.length >= 1);
  await pause(500);
  assert.deepEqual(r.pushes, [{ content: "1 request(s) submitted in the review window. Call take_request.", meta: { request_ids: "n1" } }]);
});

test("a dropped and reopened event stream does not repeat an id; a new one is pushed alone", T, async (t) => {
  const r = await rig(t, { channel: true });
  await post(r.win().url, "/api/v1/drafts", aDraft("one"));
  await post(r.win().url, "/api/v1/requests/submit", {});
  await waitFor("first push", () => r.pushes.length === 1);
  await r.win().close();
  await r.restart();
  await pause(1500);
  assert.equal(r.pushes.length, 1, "the reconnect lists d1 again and skips it");
  await post(r.win().url, "/api/v1/drafts", aDraft("two"));
  await post(r.win().url, "/api/v1/requests/submit", {});
  await waitFor("second push", () => r.pushes.length === 2);
  assert.equal(r.pushes[1]!.meta.request_ids, "d2");
  assert.match(r.pushes[1]!.content, /^1 request\(s\) submitted/);
});

test("a request submitted while the window is down is pushed once the window is back", T, async (t) => {
  const r = await rig(t, { channel: true });
  await post(r.win().url, "/api/v1/drafts", aDraft("one"));
  await pause(300);
  await r.win().close();
  const file = join(r.dir, "review", "drafts.json");
  const text = readFileSync(file, "utf8");
  assert.match(text, /"stage":\s*"draft"/);
  writeFileSync(file, text.replace(/"stage":\s*"draft"/, '"stage": "submitted"'));
  await pause(500);
  assert.equal(r.pushes.length, 0, "no push while the window is down");
  await r.restart();
  await waitFor("a push after reconnect", () => r.pushes.length === 1);
  assert.equal(r.pushes[0]!.meta.request_ids, "d1");
});

test("without --channel nothing is pushed and the capability is absent", T, async (t) => {
  const r = await rig(t);
  await post(r.win().url, "/api/v1/drafts", aDraft("one"));
  await post(r.win().url, "/api/v1/requests/submit", {});
  await pause(800);
  assert.equal(r.pushes.length, 0);
});

test("without --channel the capability is absent", T, async (t) => {
  const dir = await directorFixture();
  const { server, checkin } = createReviewServer({ projectDir: dir });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.server.connect(b)]);
  t.after(async () => {
    checkin.stop();
    await client.close();
    await server.close();
    removeTempProject(dir);
  });
  assert.equal(client.getServerCapabilities()?.experimental?.["claude/channel"], undefined);
});

test("a withdrawn and resubmitted request is pushed again; a reconnect while it stays submitted is not", T, async (t) => {
  const r = await rig(t, { channel: true });
  await post(r.win().url, "/api/v1/drafts", aDraft("one"));
  await post(r.win().url, "/api/v1/requests/submit", {});
  await waitFor("first push", () => r.pushes.length === 1);
  await post(r.win().url, "/api/v1/requests/d1/withdraw", {});
  await pause(500);
  await post(r.win().url, "/api/v1/requests/submit", {});
  await waitFor("second push", () => r.pushes.length === 2);
  assert.equal(r.pushes[1]!.meta.request_ids, "d1");
  await r.win().close();
  await r.restart();
  await pause(1500);
  assert.equal(r.pushes.length, 2, "still submitted across the reconnect: skipped");
});

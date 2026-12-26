import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCut, timings } from "../scripts/check-compare.mts";
import { decode, encode } from "../scripts/frames.mts";

const options = { timeout: 10_000 };
function picture(rows: number[][]) {
  return decode(encode({ width: rows[0].length, height: rows.length,
    pixels: Uint8Array.from(rows.flatMap(row => row.flatMap(n => [n, n, n, 255]))) }));
}
const a = picture([[1, 2, 3], [4, 5, 6]]), b = picture([[7, 8, 9], [10, 11, 12]]);

test("check compare includes every pixel at the ends and on an odd center column", options, () => {
  for (const [at, frame] of [[0, b], [1, a], [0.5, picture([[1, 8, 9], [4, 11, 12]])]] as const) {
    const { metrics, diff } = checkCut(a, b, frame, at);
    assert.equal(metrics.pass, true);
    assert.equal(metrics.differingPixels, 0);
    assert.equal(diff.pixels[0], 0);
  }
});

test("check compare fails one wrong level beside the line, flipped rows, and wrong dimensions", options, () => {
  const frame = picture([[1, 8, 9], [4, 11, 12]]);
  frame.pixels[4]--;
  const { metrics, diff } = checkCut(a, b, frame, 0.5);
  assert.equal(metrics.pass, false);
  assert.equal(metrics.differingPixels, 1);
  assert.equal(metrics.maxChannelDiff, 1);
  assert.ok(diff.pixels[4]);
  assert.equal(checkCut(a, b, picture([[4, 11, 12], [1, 8, 9]]), 0.5).metrics.differingPixels, 6);
  assert.throws(() => checkCut(a, b, picture([[1]]), 0.5), /dimensions/i);
});

test("check compare reports median and nearest-rank p90 in milliseconds", options, () => {
  assert.deepEqual(timings([4, 1, 5, 3, 6, 8, 2, 100, 9, 7]), { count: 10, medianMs: 5.5, p90Ms: 9 });
});

test("identical references cannot certify a comparison", options, () => {
  assert.equal(checkCut(a, a, a, 0.5).metrics.pass, false);
});

test("both neighboring columns and at least one percent of pixels must distinguish the references", options, () => {
  const black = picture([[0, 0, 0, 0]]);
  for (const x of [1, 2]) {
    const row = [1, 1, 1, 1];
    row[x] = 0;
    assert.equal(checkCut(black, picture([row]), picture([[0, 0, row[2], 1]]), 0.5).metrics.pass, false);
  }
  const row = Array(400).fill(0);
  const base = picture([row]);
  row[199] = row[200] = 1;
  assert.equal(checkCut(base, picture([row]), picture([row.map((n, x) => x < 200 ? 0 : n)]), 0.5).metrics.pass, false);
});

test("the acceptance cuts detect a wrong pixel in every quarter of either version", options, async () => {
  const { cuts } = await import("../scripts/check-compare.mts");
  const left = Array(8).fill(1), right = Array(8).fill(2);
  for (const side of [0, 1]) for (const x of [0, 2, 4, 6]) {
    const versions = [left.slice(), right.slice()];
    versions[side][x] = 3;
    assert.ok(cuts.some(at => {
      const actual = left.map((_, col) => versions[col < at * 8 ? 0 : 1][col]);
      return !checkCut(picture([left]), picture([right]), picture([actual]), at).metrics.pass;
    }), "side " + side + ", column " + x);
  }
  assert.deepEqual(cuts, [0, 0.25, 0.5, 0.75, 1]);
});

test("one pixel of cut displacement in either direction fails", options, async () => {
  const { cuts } = await import("../scripts/check-compare.mts");
  const left = Array(8).fill(1), right = Array(8).fill(2);
  for (const at of cuts) for (const delta of [-1, 1]) {
    const boundary = at * 8 + delta;
    if (boundary < 0 || boundary > 8) continue;
    const actual = left.map((_, x) => x < boundary ? 1 : 2);
    assert.equal(checkCut(picture([left]), picture([right]), picture([actual]), at).metrics.pass, false);
  }
});

test("each reference mounts a fresh window with its own film before capture", options, async () => {
  const { freshReference } = await import("../scripts/check-compare.mts");
  const info = { state: { fxKey: "a" }, film: { track: {}, fxKey: "a",
    looks: [{ id: "snow", fxKey: "b", fx: { items: [{ t0: -8 }] } }] } };
  const calls: unknown[] = [];
  const page = {
    async send() { return { identifier: "hook" }; },
    async fresh(state: unknown, previous: number) {
      calls.push([state, previous]);
      return { reloads: previous + 1, look: null };
    },
  };
  const first = await freshReference(page as never, info as never, "film", 0);
  await freshReference(page as never, info as never, "snow", first.reloads);
  assert.deepEqual(calls, [[{ fxKey: "a" }, 0], [{ fxKey: "b" }, 1]]);
});

test("the fresh reference supplies held effects and background only to the review app", options, async () => {
  const { runInNewContext } = await import("node:vm");
  const { freshReference } = await import("../scripts/check-compare.mts");
  const film = { track: { fx: { items: [] } }, fxKey: "a", background: "day",
    looks: [{ id: "snow", fxKey: "b", fx: { items: [{ t0: -8 }] }, background: "sky" }] };
  let source = "";
  const page = {
    async send(method: string, params: { source: string }) {
      if (method === "Page.addScriptToEvaluateOnNewDocument") source = params.source;
      return { identifier: "hook" };
    },
    async fresh() { return { reloads: 2, look: null }; },
  };
  await freshReference(page as never, { state: {}, film } as never, "snow", 1);
  for (const pathname of ["/app", "/compare"]) {
    const window = { fetch: async (_: string) => Response.json(film) };
    runInNewContext(source, { window, URL, Response, location: new URL("http://localhost" + pathname) }, { timeout: 1000 });
    const doc = await (await window.fetch("api/film")).json() as typeof film;
    assert.equal(doc.fxKey, pathname === "/app" ? "b" : "a");
    assert.deepEqual(doc.track.fx, pathname === "/app" ? film.looks[0].fx : film.track.fx);
    assert.equal(doc.background, pathname === "/app" ? "sky" : "day");
  }
});

test("the DevTools helper returns whole command replies and unwrapped evaluated values", options, async t => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { connect } = await import("../scripts/cdp.mts");
  const profile = mkdtempSync(join(tmpdir(), "cdp-test-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  writeFileSync(join(profile, "DevToolsActivePort"), "9\n/devtools");
  t.mock.method(globalThis, "fetch", async () => Response.json([{ type: "page", url: "about:blank", webSocketDebuggerUrl: "ws://test" }]));
  const replies: Record<string, object> = {
    "Runtime.enable": {}, "Page.addScriptToEvaluateOnNewDocument": { identifier: "7" },
    value: { result: { type: "number", value: 3 } }, nothing: { result: { type: "undefined" } },
    bad: { result: { type: "object" }, exceptionDetails: { text: "Uncaught" } },
  };
  class Socket extends EventTarget {
    onmessage?: (e: { data: string }) => void;
    constructor() { super(); setImmediate(() => this.dispatchEvent(new Event("open"))); }
    send(text: string) {
      const { id, method, params } = JSON.parse(text);
      setImmediate(() => this.onmessage!({ data: JSON.stringify({ id, result: replies[params.expression ?? method] }) }));
    }
    close() {}
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocket")!;
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: Socket });
  t.after(() => Object.defineProperty(globalThis, "WebSocket", original));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const chrome = { child: { spawnargs: ["--user-data-dir=" + profile] } } as unknown as import("../scripts/cdp.mts").Chrome;
  const page = await connect(chrome, "about:blank", stop, () => {});
  assert.deepEqual(await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "" }), { identifier: "7" });
  assert.equal(await page.evaluate("value"), 3);
  assert.equal(await page.evaluate("nothing"), undefined);
  await assert.rejects(page.evaluate("bad"), /Uncaught/);
});

test("a slow or failed browser shutdown ends that browser and warns instead of failing the check", options, async t => {
  const { endChrome } = await import("../scripts/check-compare.mts");
  const warnings = t.mock.method(console, "warn", () => {});
  const fake = (close: () => Promise<void>) => {
    const calls: string[] = [];
    const child = { kill(signal: string) { calls.push(signal); return true; }, unref() { calls.push("unref"); } };
    return { calls, chrome: { child, close } as unknown as import("../scripts/cdp.mts").Chrome };
  };
  const slow = fake(() => new Promise(() => {}));
  await endChrome(slow.chrome, 20);
  assert.deepEqual([slow.calls[0], slow.calls.at(-1)], ["SIGKILL", "unref"]);
  assert.match(String(warnings.mock.calls[0].arguments[0]), /Timed out closing Chrome/);
  const failed = fake(async () => { throw Error("gone"); });
  await endChrome(failed.chrome, 1000);
  assert.deepEqual([failed.calls[0], failed.calls.at(-1)], ["SIGKILL", "unref"]);
  const quick = fake(async () => {});
  await endChrome(quick.chrome, 1000);
  assert.deepEqual(quick.calls, []);
  assert.equal(warnings.mock.callCount(), 2);
});

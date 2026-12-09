import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { launchChrome } from "../tools/morphlab-parity/chrome.mjs";

test("Chrome cleanup waits for exit and a locked profile cannot fail a finished run", { timeout: 5000 }, async t => {
  const child = Object.assign(new EventEmitter(), { pid: 10, exitCode: null, signalCode: null });
  t.mock.method(childProcess, "spawn", () => child);
  t.mock.method(fs, "mkdtempSync", () => "test-profile");
  t.mock.method(files, "readFile", async () => "12345\n/devtools/browser/test\n");
  const remove = t.mock.method(files, "rm", async () => { throw Object.assign(Error("profile locked"), { code: "EPERM" }); });
  const warning = t.mock.method(console, "warn", () => {});
  const sent = Promise.withResolvers();
  class DebugSocket extends EventTarget {
    constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    send(message) { sent.resolve(message); }
  }
  t.mock.method(globalThis, "WebSocket", function () { return new DebugSocket(); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const stopping = launchChrome("test-browser", "about:blank").close();
  assert.equal(JSON.parse(await sent.promise).method, "Browser.close");
  assert.equal(remove.mock.callCount(), 0);
  child.emit("close", 0);
  await stopping;
  assert.equal(remove.mock.callCount(), 1);
  assert.deepEqual(remove.mock.calls[0].arguments, ["test-profile", { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }]);
  assert.match(warning.mock.calls[0].arguments.join(" "), /test-profile/);
});

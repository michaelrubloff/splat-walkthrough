import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fileVersion } from "../src/filmEdit.mts";

const script = fileURLToPath(new URL("../scripts/parity-window.mts", import.meta.url));
const notStarted = "[parity] the review window or its browser did not start"; // tools/paritylib/jobs.py looks for it

function run(folder: string, port: number, signal: AbortSignal) {
  const request = join(folder, "request.json");
  writeFileSync(request, JSON.stringify({ port, project: folder, frames: [0], backend: "webgpu", bench: 0, out: folder, result: join(folder, "r.json") }));
  // Node stands in for a Chrome that ends at once: it refuses Chrome's options.
  const child = spawn(process.execPath, [script, request], { env: { ...process.env, HYPERFRAMES_BROWSER_PATH: process.execPath }, stdio: ["ignore", "ignore", "pipe"], signal });
  child.on("error", () => {}); // stopped by the test's time limit
  let said = "";
  child.stderr.on("data", data => { said += data; });
  return new Promise<{ code: number | null; said: string }>(ok => child.once("close", code => ok({ code, said })));
}

test("a window that cannot be reached and a browser that ends at once are named as not started", { timeout: 90_000 }, async t => {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "parity-window-")));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src/blocking.ts"), "export {};\n");
  const keys = { engineKey: "a", viewKey: "b", sceneKey: "c", fxKey: "d" };
  const replies: Record<string, unknown> = {
    "/api/v1/hello": { projectDir: folder }, "/api/v1/requests": { requests: [] }, "/api/state": keys,
    "/api/film": { ...keys, drafts: [], sourceVersions: { "src/blocking.ts": fileVersion(folder, "src/blocking.ts") } },
  };
  const server = createServer((req, res) => res.end(req.url === "/app" ?
    '<script>window.__REVIEW__ = {"res":"1080p","engineKind":"x"};</script>' : JSON.stringify(replies[req.url!])));
  // Also after a failed assertion: an open server would keep the run from ending.
  const close = () => new Promise(ok => { server.close(ok); server.closeAllConnections(); });
  t.after(close);
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  const ended = await run(folder, port, t.signal);
  assert.equal(ended.code, 1);
  assert.ok(ended.said.includes(notStarted), ended.said);
  assert.match(ended.said, /Chrome ended/);

  await close();
  const unreachable = await run(folder, port, t.signal);
  assert.equal(unreachable.code, 1);
  assert.ok(unreachable.said.includes(notStarted), unreachable.said);
});

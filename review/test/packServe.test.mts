import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { SLOW } from "./helpers.mts";
import { tempFolder } from "./tutorialProject.mts";

const SCAN = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

async function serve(t: TestContext) {
  const parent = tempFolder(t, "pack-serve-"), dir = join(parent, "pack"), outside = join(parent, "outside");
  mkdirSync(join(dir, "scan"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  copyFileSync(resolve(import.meta.dirname, "../src/serve.mjs"), join(dir, "serve.mjs"));
  writeFileSync(join(dir, "index.html"), "<!doctype html>hello");
  writeFileSync(join(dir, "scan/scene.spz"), SCAN);
  writeFileSync(join(dir, "stray.txt"), "stray");
  symlinkSync(outside, join(dir, "linked"), "junction");
  const files = Object.fromEntries(["index.html", "scan/scene.spz", "linked/secret.txt", "../outside/secret.txt", "gone.js"].map(f => [f, { bytes: 1, sha256: "0" }]));
  writeFileSync(join(dir, "pack.json"), JSON.stringify({ format: "splat-walkthrough-pack", version: 1, files }));
  const child = spawn(process.execPath, [join(dir, "serve.mjs"), "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  const gone = new Promise<void>(done => child.on("exit", () => done()));
  t.after(async () => { child.kill(); await gone; });
  const url = await new Promise<string>((done, failed) => {
    let text = "";
    child.stdout.on("data", d => { text += d; const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(text); if (m) done(m[0]); });
    child.stderr.on("data", d => { text += d; });
    child.on("exit", () => failed(Error("the server stopped: " + text)));
  });
  const port = Number(new URL(url).port);
  // http.request sends the path as it is. fetch would tidy "..".
  const get = (path: string, { method = "GET", headers = {} }: { method?: string; headers?: Record<string, string> } = {}) =>
    new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((done, failed) => {
      const req = request({ host: "127.0.0.1", port, path, method, headers }, res => {
        const parts: Buffer[] = [];
        res.on("data", d => parts.push(d));
        res.on("end", () => done({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) }));
      });
      req.on("error", failed);
      req.end();
    });
  return { get, port, child, gone };
}

test("a pack's server gives its files, whole and in parts", SLOW, async t => {
  const { get } = await serve(t);
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(page.headers["x-content-type-options"], "nosniff");
  assert.equal((await get("/index.html?look=snow&t=2")).status, 200);
  assert.equal((await get("/pack.json")).status, 200);
  assert.deepEqual((await get("/scan/scene.spz")).body, SCAN);
  const head = await get("/scan/scene.spz", { method: "HEAD" });
  assert.equal(head.headers["content-length"], "1000");
  assert.equal(head.body.length, 0);
  for (const [range, from, to] of [["bytes=0-9", 0, 9], ["bytes=990-", 990, 999], ["bytes=-5", 995, 999], ["bytes=900-5000", 900, 999]] as const) {
    const part = await get("/scan/scene.spz", { headers: { range } });
    assert.equal(part.status, 206, range);
    assert.equal(part.headers["content-range"], `bytes ${from}-${to}/1000`);
    assert.deepEqual(part.body, SCAN.subarray(from, to + 1));
  }
  for (const range of ["bytes=1000-", "bytes=9-3", "bytes=-0", "bytes=a-b", "bytes=0-1,4-5"]) {
    assert.equal((await get("/scan/scene.spz", { headers: { range } })).status, 416, range);
  }
});

test("a pack's server gives nothing else, and answers only this computer", SLOW, async t => {
  const { get, port } = await serve(t);
  for (const path of ["/stray.txt", "/../outside/secret.txt", "/%2e%2e/outside/secret.txt", "/..%2foutside%2fsecret.txt", "/scan%2fscene.spz",
    "/scan/../scan/scene.spz", "/scan\\scene.spz", "/linked/secret.txt", "/gone.js", "/__proto__", "/scan/", "/%", "//index.html"]) {
    const { status, body } = await get(path);
    assert.equal(status, 404, path);
    assert.doesNotMatch(body.toString(), /secret|stray/);
  }
  assert.equal((await get("/", { headers: { host: "evil.example" } })).status, 403);
  assert.equal((await get("/", { headers: { host: `evil.example:${port}` } })).status, 403);
  assert.equal((await get("/", { headers: { host: `localhost:${port}` } })).status, 200);
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await get("/", { method })).status, 405);
});

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { test, type TestContext } from "node:test";
import { fileVersion } from "../src/filmEdit.mts";
import { startServer } from "../src/server.mts";
import { stateFilePath, writeState } from "../src/stateFile.mts";
import { checkShape } from "./contractShape.mts";
import { directorFixture, removeTempProject } from "./helpers.mts";

const T = { timeout: 90_000 };
const blocking = "src/blocking.ts";
const contract = JSON.parse(readFileSync(join(import.meta.dirname, "contract", "v1.json"), "utf8")) as {
  routes: Record<string, { request: unknown; answer: unknown }>;
};

type Running = { dir: string; url: string; close: () => Promise<void> };

async function start(t: TestContext): Promise<Running> {
  const dir = await directorFixture();
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await server?.close();
    removeTempProject(dir);
  });
  server = await startServer({ projectDir: dir, res: "preview", open: false });
  return { dir, url: server.url, close: server.close };
}

const call = async (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(url, {
    method,
    headers: method === "GET" ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, body: (await res.json()) as any };
};

const bases = (dir: string) => ({
  "src/blocking.ts": fileVersion(dir, "src/blocking.ts"),
  "src/gfxItems.ts": fileVersion(dir, "src/gfxItems.ts"),
  "src/scene.json": fileVersion(dir, "src/scene.json"),
});
const speedOp = (value: number) => ({ op: "set", ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value });
const shape = (route: string, which: "request" | "answer", actual: unknown) =>
  assert.deepEqual(checkShape(contract.routes[route][which], actual), [], `${route} ${which}`);

test("hello echoes the project and api 1; the state file lives exactly as long as the window", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const s = await startServer({ projectDir: dir, res: "preview", open: false });
  let closed = false;
  t.after(async () => { if (!closed) await s.close(); });
  const hello = await call(s.url + "/api/v1/hello", "GET");
  assert.equal(hello.status, 200);
  assert.equal(hello.body.api, 1);
  assert.equal(hello.body.projectDir, dir);
  assert.equal(hello.body.pid, process.pid);
  assert.equal(`http://127.0.0.1:${hello.body.port}`, s.url);
  shape("GET /api/v1/hello", "answer", hello.body);
  assert.deepEqual(JSON.parse(readFileSync(stateFilePath(dir), "utf8")), hello.body);
  await s.close();
  closed = true;
  assert.ok(!existsSync(stateFilePath(dir)), "removed at clean exit");
});

test("edit writes the file and records a window step; the same call again is a 409 and changes nothing", T, async (t) => {
  const w = await start(t);
  const versions = await call(w.url + "/api/v1/versions", "GET");
  assert.equal(versions.status, 200);
  shape("GET /api/v1/versions", "answer", versions.body);
  assert.deepEqual(versions.body, bases(w.dir));
  const request = { op: speedOp(6), base: versions.body };
  shape("POST /api/v1/edit", "request", request);
  const first = await call(w.url + "/api/v1/edit", "POST", request);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  shape("POST /api/v1/edit", "answer", first.body);
  assert.match(readFileSync(join(w.dir, blocking), "utf8"), /kind: "dissolve", at: 1, from: \[-8.0, 0.0, 3.0\], speed: 6,/);
  assert.equal(first.body.versions[blocking], fileVersion(w.dir, blocking));
  assert.equal(first.body.step.who, "window");
  const history = await call(w.url + "/api/v1/history?limit=5", "GET");
  shape("GET /api/v1/history?limit=5", "answer", history.body);
  assert.equal(history.body.steps.at(-1).id, first.body.step.id);
  const bytes = readFileSync(join(w.dir, blocking));
  const again = await call(w.url + "/api/v1/edit", "POST", request);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /\S/);
  assert.ok(!/[\r\n]/.test(again.body.error));
  assert.deepEqual(readFileSync(join(w.dir, blocking)), bytes);
  const undone = await call(w.url + "/api/v1/undo", "POST", {});
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  shape("POST /api/v1/undo", "answer", undone.body);
  assert.equal(undone.body.step.id, first.body.step.id);
  assert.match(readFileSync(join(w.dir, blocking), "utf8"), /speed: 4, reach: 4/);
});

test("an agent's write to blocking.ts while the user drags: the old base is refused and the text stays", T, async (t) => {
  const w = await start(t);
  const base = bases(w.dir);
  const path = join(w.dir, blocking);
  const agentText = readFileSync(path, "utf8") + "\n// written by the agent mid-drag\n";
  writeFileSync(path, agentText);
  const res = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(9), base });
  assert.equal(res.status, 409);
  assert.equal(readFileSync(path, "utf8"), agentText);
  const history = await call(w.url + "/api/v1/history", "GET");
  assert.ok(!history.body.steps.some((s: any) => s.who === "window"));
});

test("an edit the writer cannot do safely is a 422 that ends 'Send it to the agent instead.'", T, async (t) => {
  const w = await start(t);
  const res = await call(w.url + "/api/v1/edit", "POST", {
    op: { op: "set", ref: { list: "EFFECTS", index: 0 }, path: ["nope", "x"], value: 1 },
    base: bases(w.dir),
  });
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.match(res.body.error, /Send it to the agent instead\.$/);
});

test("bad requests, nothing to undo, wrong method and unknown routes are short JSON errors", T, async (t) => {
  const w = await start(t);
  const edit = (body: unknown) => call(w.url + "/api/v1/edit", "POST", body);
  for (const body of [{}, { op: 3, base: {} }, { op: speedOp(1) }, { op: { op: "zap", ref: {} }, base: {} }]) {
    const r = await edit(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, /\S/);
  }
  const none = await call(w.url + "/api/v1/undo", "POST", {});
  assert.equal(none.status, 409);
  assert.match(none.body.error, /nothing to undo/i);
  assert.equal((await call(w.url + "/api/v1/history?limit=zero", "GET")).status, 400);
  assert.equal((await call(w.url + "/api/v1/hello", "POST", {})).status, 405);
  assert.equal((await call(w.url + "/api/v1/nope", "GET")).status, 404);
});

test("a foreign Origin is a 403 on every v1 POST; no Origin and the window's own Origin pass", T, async (t) => {
  const w = await start(t);
  const base = bases(w.dir);
  for (const path of ["edit", "undo"]) {
    const body = path === "edit" ? { op: speedOp(5), base } : {};
    const r = await call(w.url + `/api/v1/${path}`, "POST", body, { origin: "http://evil.example" });
    assert.equal(r.status, 403, path);
  }
  assert.equal(fileVersion(w.dir, blocking), base[blocking], "nothing was written");
  const own = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(5), base }, { origin: w.url });
  assert.equal(own.status, 200);
  const status = await new Promise<number>((resolve, reject) => {
    const r = httpRequest(w.url + "/api/v1/hello", { headers: { host: "evil.example" } }, (m) => {
      m.resume();
      resolve(m.statusCode ?? 0);
    });
    r.on("error", reject);
    r.end();
  });
  assert.equal(status, 403, "a foreign Host is refused");
});

test("a leftover state file with a dead pid does not block a new window", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const child = spawn(process.execPath, ["-e", ""]);
  const pid = child.pid!;
  await new Promise((r) => child.once("exit", r));
  writeState(dir, { port: 9, pid, startedAt: "2026-01-01T00:00:00.000Z", projectDir: dir, api: 1 });
  const s = await startServer({ projectDir: dir, res: "preview", open: false });
  try {
    const hello = await call(s.url + "/api/v1/hello", "GET");
    assert.equal(hello.body.pid, process.pid);
    assert.equal(JSON.parse(readFileSync(stateFilePath(dir), "utf8")).pid, process.pid);
  } finally {
    await s.close();
  }
});

test("a second window on a live first one refuses and says where the first is", T, async (t) => {
  const w = await start(t);
  await assert.rejects(
    startServer({ projectDir: w.dir, res: "preview", open: false }),
    (err: Error) => err.message === `already open at ${w.url}`,
  );
  const hello = await call(w.url + "/api/v1/hello", "GET");
  assert.equal(hello.status, 200, "the first window is untouched");
  assert.ok(existsSync(stateFilePath(w.dir)));
  const cli = spawn(process.execPath, [join(import.meta.dirname, "..", "review.mts"), w.dir, "--no-open"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { cli.kill(); });
  let err = "";
  cli.stderr.on("data", (c) => (err += c));
  const code = await new Promise<number | null>((r) => cli.once("exit", r));
  assert.notEqual(code, 0);
  assert.ok(err.includes(`already open at ${w.url}`), err);
});

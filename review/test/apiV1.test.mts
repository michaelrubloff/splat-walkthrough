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
  routes: Record<string, { request: unknown; answer: unknown; errors: { status: number; answer: unknown }[] }>;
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
  const undoRequest = { step: first.body.step.id };
  shape("POST /api/v1/undo", "request", undoRequest);
  const undone = await call(w.url + "/api/v1/undo", "POST", undoRequest);
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  shape("POST /api/v1/undo", "answer", undone.body);
  assert.equal(undone.body.step.id, first.body.step.id);
  assert.match(readFileSync(join(w.dir, blocking), "utf8"), /speed: 4, reach: 4/);
  const retry = await call(w.url + "/api/v1/undo", "POST", undoRequest);
  assert.equal(retry.status, 200, "a retried undo is answered, not repeated");
  assert.equal(retry.body.step, null);
  shape("POST /api/v1/undo", "answer", retry.body);
});

test("undo takes the id of the newest step and never undoes a different one", T, async (t) => {
  const w = await start(t);
  const edit = async (value: number) => {
    const r = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(value), base: bases(w.dir) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.step.id as number;
  };
  const one = await edit(5);
  const two = await edit(6);
  const path = join(w.dir, blocking);
  const text = readFileSync(path, "utf8");
  const none = await call(w.url + "/api/v1/undo", "POST", {});
  assert.equal(none.status, 400);
  assert.match(none.body.error, /step/);
  const stale = await call(w.url + "/api/v1/undo", "POST", { step: one });
  assert.equal(stale.status, 409);
  assert.equal(readFileSync(path, "utf8"), text);
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: two })).status, 200);
  const retry = await call(w.url + "/api/v1/undo", "POST", { step: two });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.step, null);
  assert.match(readFileSync(path, "utf8"), /speed: 5, reach: 4/, "step one is still applied");
  assert.equal((await call(w.url + "/api/v1/history", "GET")).body.steps[0].id, one);
});

test("an agent's write the watcher has not reported yet is filed as its own step, not inside the window's", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const agentText = readFileSync(path, "utf8") + "\n// the agent's note\n";
  writeFileSync(path, agentText);
  const res = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(8), base: bases(w.dir) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as { who: string; id: number }[];
  const ordered = steps.slice().sort((a, b) => a.id - b.id).map((x) => x.who);
  assert.deepEqual(ordered, ["outside", "window"]);
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: res.body.step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(readFileSync(path, "utf8"), agentText, "the agent's text survives undoing the window's edit");
});

test("every error sample in v1.json matches a real answer with its status", T, async (t) => {
  const w = await start(t);
  const base = bases(w.dir);
  const cases: [string, number, () => Promise<{ status: number; body: unknown }>][] = [
    ["GET /api/v1/hello", 405, () => call(w.url + "/api/v1/hello", "POST", {})],
    ["POST /api/v1/edit", 400, () => call(w.url + "/api/v1/edit", "POST", {})],
    ["POST /api/v1/edit", 409, () => call(w.url + "/api/v1/edit", "POST", { op: speedOp(3), base: { ...base, [blocking]: "stale" } })],
    ["POST /api/v1/edit", 422, () => call(w.url + "/api/v1/edit", "POST", { op: { op: "set", ref: { list: "EFFECTS", index: 0 }, path: ["nope", "x"], value: 1 }, base })],
    ["POST /api/v1/undo", 400, () => call(w.url + "/api/v1/undo", "POST", {})],
    ["GET /api/v1/history?limit=5", 400, () => call(w.url + "/api/v1/history?limit=0", "GET")],
  ];
  for (const [route, status, run] of cases) {
    const sample = contract.routes[route].errors.find((e) => e.status === status);
    assert.ok(sample, `${route} has a ${status} sample`);
    const got = await run();
    assert.equal(got.status, status, route);
    assert.deepEqual(checkShape(sample.answer, got.body), [], `${route} ${status}`);
  }
  const edit = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(3), base });
  assert.equal(edit.status, 200);
  const stale = await call(w.url + "/api/v1/undo", "POST", { step: edit.body.step.id + 0 });
  assert.equal(stale.status, 200);
  await call(w.url + "/api/v1/edit", "POST", { op: speedOp(2), base: bases(w.dir) });
  const notNewest = await call(w.url + "/api/v1/undo", "POST", { step: edit.body.step.id });
  const sample = contract.routes["POST /api/v1/undo"].errors.find((e) => e.status === 409)!;
  assert.equal(notNewest.status, 409);
  assert.deepEqual(checkShape(sample.answer, notNewest.body), []);
});

test("the documented edit answers pass checkShape: no-op edit step null, note, null before/after", T, () => {
  const edit = contract.routes["POST /api/v1/edit"].answer;
  const v = (edit as any).versions;
  assert.deepEqual(checkShape(edit, { versions: v, step: null }), []);
  assert.deepEqual(checkShape(edit, { versions: v, step: null, note: "Saved, but merged" }), []);
  assert.deepEqual(checkShape(edit, { versions: v, step: null, note: 3 }).length, 1);
  assert.equal(checkShape(edit, { versions: v, step: null, extra: 1 }).length, 1);
  const step = (edit as any).step.$nullable;
  const added = { ...step, requestId: null, files: [{ rel: "src/new.ts", before: null, after: "abc", binary: false }] };
  assert.deepEqual(checkShape(edit, { versions: v, step: added }), []);
  assert.equal(checkShape(edit, { versions: v, step: { ...added, label: 4 } }).length, 1);
  assert.equal(checkShape(edit, { versions: v, step: { ...added, files: [{ ...added.files[0], before: 3 }] } }).length, 1);
  assert.equal(checkShape({ a: null }, { a: "x" }).length, 1, "null in a sample matches only null");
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
  assert.equal((await call(w.url + "/api/v1/history?limit=zero", "GET")).status, 400);
  assert.equal((await call(w.url + "/api/v1/hello", "POST", {})).status, 405);
  assert.equal((await call(w.url + "/api/v1/nope", "GET")).status, 404);
});

test("a foreign Origin is a 403 on every v1 POST; no Origin and the window's own Origin pass", T, async (t) => {
  const w = await start(t);
  const base = bases(w.dir);
  for (const path of ["edit", "undo"]) {
    const body = path === "edit" ? { op: speedOp(5), base } : { step: 1 };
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

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { test, type TestContext } from "node:test";
import { deleteDraft } from "../src/drafts.mts";
import { handleApiV1, type ApiV1Deps } from "../src/apiV1.mts";
import { fileVersion } from "../src/filmEdit.mts";
import { killProcessTreeSync } from "../src/renderRunner.mts";
import { startServer, type ServerOptions } from "../src/server.mts";
import { stateFilePath, writeState } from "../src/stateFile.mts";
import { checkShape } from "./contractShape.mts";
import { FAKE_JPEG_BASE64, RADIX_FIXTURE, directorFixture, ensureTempNodeModules, fakePageClient, removeTempProject, tempProject } from "./helpers.mts";

const T = { timeout: 90_000 };
const blocking = "src/blocking.ts";
const contract = JSON.parse(readFileSync(join(import.meta.dirname, "contract", "v1.json"), "utf8")) as {
  routes: Record<string, { request: unknown; answer: unknown; errors: { status: number; answer: unknown }[] }>;
};

type Running = { dir: string; url: string; close: () => Promise<void> };

async function start(t: TestContext, extra: Partial<ServerOptions> = {}): Promise<Running> {
  const dir = await directorFixture();
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await server?.close();
    removeTempProject(dir);
  });
  server = await startServer({ projectDir: dir, res: "preview", open: false, ...extra });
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

test("ops applies several edits atomically as one step; a refused op writes nothing; undo restores both", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  const ref = { list: "EFFECTS", index: 0 };
  const ops = [{ op: "set", ref, path: ["at"], value: 3 }, { op: "set", ref, path: ["back"], value: 8 }];
  shape("POST /api/v1/edit", "request", { ops, base: bases(w.dir) });
  const before = (await call(w.url + "/api/v1/history", "GET")).body.steps.length;
  const done = await call(w.url + "/api/v1/edit", "POST", { ops, base: bases(w.dir) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  shape("POST /api/v1/edit", "answer", done.body);
  assert.match(readFileSync(path, "utf8"), /kind: "dissolve", at: 3, from: \[-8.0, 0.0, 3.0\], speed: 4, reach: 4, back: 8 \}/);
  assert.match(done.body.step.label, /at 1 → 3, .*back 7 → 8/);
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps;
  assert.equal(steps.length, before + 1, "one history step");
  const edited = readFileSync(path, "utf8");
  const refused = await call(w.url + "/api/v1/edit", "POST", {
    ops: [{ op: "set", ref, path: ["at"], value: 5 }, { op: "set", ref, path: ["nope", "x"], value: 1 }],
    base: bases(w.dir),
  });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(readFileSync(path, "utf8"), edited, "nothing written");
  assert.equal((await call(w.url + "/api/v1/history", "GET")).body.steps.length, before + 1);
  const stale = await call(w.url + "/api/v1/edit", "POST", { ops, base: { ...bases(w.dir), [blocking]: "stale" } });
  assert.equal(stale.status, 409);
  for (const bad of [{ ops, op: ops[0], base: bases(w.dir) }, { ops: [], base: bases(w.dir) }, { ops: [{ op: "zap" }], base: bases(w.dir) }, { base: bases(w.dir) }]) {
    assert.equal((await call(w.url + "/api/v1/edit", "POST", bad)).status, 400);
  }
  // only the lists an entry ref names: another exported array of src/blocking.ts is not reachable through the route
  const otherList = await call(w.url + "/api/v1/edit", "POST", { op: { op: "delete", ref: { list: "WALK", index: 0 } }, base: bases(w.dir) });
  assert.equal(otherList.status, 400, JSON.stringify(otherList.body));
  assert.match(otherList.body.error, /op\.ref\.list must be one of EFFECTS, LOOKS, LEANS, PORTAL_KEYS, GFX, SCENE/);
  assert.equal(readFileSync(path, "utf8"), edited, "nothing written");
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: done.body.step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(readFileSync(path, "utf8"), original, "both edits undone by one undo");
});

test("an edit with a caller is the agent's step: no request, labelled, undoable, and never a window step", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  const request = { op: speedOp(7), base: bases(w.dir), caller: "agent-1" };
  shape("POST /api/v1/edit", "request", request);
  const done = await call(w.url + "/api/v1/edit", "POST", request);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  shape("POST /api/v1/edit", "answer", done.body);
  assert.equal(done.body.step.who, "agent");
  assert.equal(done.body.step.requestId, null);
  assert.equal(done.body.step.caller, "agent-1");
  assert.match(done.body.step.label, /^agent: /);
  const history = await call(w.url + "/api/v1/history", "GET");
  shape("GET /api/v1/history?limit=5", "answer", history.body);
  assert.equal(history.body.steps.at(-1).who, "agent");
  assert.equal((await call(w.url + "/api/v1/edit", "POST", { op: speedOp(7), base: bases(w.dir), caller: "" })).status, 400);
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: done.body.step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.note, undefined, "no request to reopen, so no note");
  assert.equal(readFileSync(path, "utf8"), original);
  const plain = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(7), base: bases(w.dir) });
  assert.equal(plain.body.step.who, "window", "without a caller it is still the user's");
  assert.equal(plain.body.step.caller, undefined);
});

test("a caller's own edits during a request fold into the request's one agent step; a user edit to the same file leaves the earlier hand write its own step", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  writeFileSync(path, original + "\n// by hand\n");
  const edited = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(8), base: bases(w.dir), caller: "a" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const handAndTool = readFileSync(path, "utf8");
  assert.match(handAndTool, /speed: 8/);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Done." }, 200);
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps;
  const agent = steps.filter((x: any) => x.who === "agent");
  assert.equal(agent.length, 1, "one agent step");
  assert.equal(agent[0].requestId, "d1");
  assert.equal(agent[0].files.length, 1);
  assert.equal(steps.filter((x: any) => x.who === "outside").length, 0, "the hand write is inside it");
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: agent[0].id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(readFileSync(path, "utf8"), original, "undo restores both");
  assert.equal((await call(w.url + R, "GET")).body.requests[0].stage, "draft", "the request is reopened");

  // a user edit to the file a hand write touched: the close still makes its step, and the hand write stays its own
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  writeFileSync(path, original + "\n// by hand again\n");
  const user = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(9), base: bases(w.dir) });
  assert.equal(user.status, 200, JSON.stringify(user.body));
  const closed = await call(w.url + R + "/d1/close", "POST", { caller: "a", reply: "Done again." });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.match(closed.body.note, /src\/blocking\.ts/);
});

test("a user's window edit during a request: close still makes the one agent step and says which writes stay separate; undo reopens the request", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const extra = join(w.dir, "src", "agent-notes.txt");
  const original = readFileSync(path, "utf8");
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const caller = (await expectRoute(w, "POST /api/v1/agent/checkin", "POST", "/api/v1/agent/checkin", { push: false }, 200)).caller as string;
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller }, 200);
  // the agent writes blocking.ts by hand and adds a file of its own
  const agentText = original + "\r\n// agent was here\r\n";
  writeFileSync(path, agentText);
  writeFileSync(extra, "fitted\n");
  await new Promise((r) => setTimeout(r, 300));
  // the user changes the dissolve's speed in the window while the request is taken
  const user = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(5), base: bases(w.dir) });
  assert.equal(user.status, 200, JSON.stringify(user.body));
  assert.equal(user.body.step.who, "window");
  const userStep = user.body.step.id as number;

  const closed = await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller, reply: "Added it." }, 200);
  assert.equal(closed.request.status, "done");
  assert.equal(typeof closed.note, "string", JSON.stringify(closed));
  assert.match(closed.note, /src\/blocking\.ts/, "the note names the file whose writes stay separate");
  assert.ok(!/[\r\n]/.test(closed.note), "one line");
  const again = await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller, reply: "Added it." }, 200);
  assert.equal(again.request.status, "done", "closing twice is fine");

  type Step = { id: number; who: string; requestId: string | null; files: { rel: string }[] };
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as Step[];
  const agent = steps.filter((s) => s.who === "agent");
  assert.equal(agent.length, 1, JSON.stringify(steps));
  assert.equal(steps[0].id, agent[0].id, "the agent step is the newest");
  assert.equal(agent[0].requestId, "d1");
  assert.deepEqual(agent[0].files.map((f) => f.rel), ["src/agent-notes.txt"], "only what no later step touched is folded");
  assert.ok(steps.some((s) => s.id === userStep && s.who === "window"), "the user's step stays");
  const separate = steps.filter((s) => s.who === "outside" && s.files.some((f) => f.rel === blocking));
  assert.equal(separate.length, 1, "the agent's earlier write to blocking.ts stays its own step");
  assert.ok(separate[0].id < userStep);

  // undo the agent step: the request reopens and the folded part goes; the user's edit and the hand write stay
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: agent[0].id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(existsSync(extra), false, "the folded file is undone");
  const back = (await call(w.url + R + "/d1", "GET")).body.request;
  assert.deepEqual([back.status, back.stage, back.reply], ["open", "draft", null]);
  assert.match(readFileSync(path, "utf8"), /speed: 5, reach: 4/);
  assert.match(readFileSync(path, "utf8"), /\/\/ agent was here/);
  // the user's step is undoable on its own, then the hand write
  const mine = await call(w.url + "/api/v1/undo", "POST", { step: userStep });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(readFileSync(path, "utf8"), agentText);
  const hand = await call(w.url + "/api/v1/undo", "POST", { step: separate[0].id });
  assert.equal(hand.status, 200, JSON.stringify(hand.body));
  assert.equal(readFileSync(path, "utf8"), original);
});

test("a background or frame shape change in the window is the user's own step: undoing the agent's request leaves it", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  const bg = await call(w.url + "/api/background", "POST", { background: { color: [0.2, 0.4, 0.6] } });
  assert.equal(bg.status, 200, JSON.stringify(bg.body));
  const withBackground = readFileSync(path, "utf8");
  assert.ok(withBackground.includes("export const BACKGROUND: Background | null = { color: [0.2, 0.4, 0.6] };"));
  type Step = { id: number; who: string; label: string; requestId: string | null; files: { rel: string }[] };
  const steps = async () => (await call(w.url + "/api/v1/history", "GET")).body.steps as Step[];
  const mine = (await steps())[0];
  assert.equal(mine?.who, "window", JSON.stringify(mine));
  assert.equal(mine.label, "background → color #336699");

  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Looked." }, 200);
  const agent = (await steps()).find((s) => s.who === "agent")!;
  assert.deepEqual(agent.files, [], "the background change is not folded into the agent's step");
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: agent.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(readFileSync(path, "utf8"), withBackground, "undoing the agent leaves the user's background");
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: mine.id })).status, 200);
  assert.equal(readFileSync(path, "utf8"), original, "the background step undoes on its own");

  const shaped = await call(w.url + "/api/shape", "POST", { shape: "9:16" });
  assert.equal(shaped.status, 200, JSON.stringify(shaped.body));
  const shapeStep = (await steps())[0];
  assert.equal(shapeStep.who, "window");
  assert.equal(shapeStep.label, "frame shape 16:9 → 9:16");
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: shapeStep.id })).status, 200);
  assert.equal(readFileSync(path, "utf8"), original);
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
    // a stale base: the sample shows the very line sent, with its next step
    if (route === "POST /api/v1/edit" && status === 409) assert.equal((got.body as { error: string }).error, (sample.answer as { error: string }).error);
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
  const { $optional: _opt, ...step } = (edit as any).step.$nullable;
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

test("a foreign Origin is a 403 on every v1 POST, PATCH and DELETE in v1.json; no Origin and the window's own Origin pass", T, async (t) => {
  const w = await start(t);
  const base = bases(w.dir);
  const writes = Object.entries(contract.routes).filter(([key]) => /^(POST|PATCH|DELETE) /.test(key));
  assert.ok(writes.length >= 10, "the contract lists the write routes");
  for (const [key, sample] of writes) {
    const [method, route] = key.split(" ");
    const path = route.replace(/\?.*$/, "").replace(":id", "d1");
    const r = await call(w.url + path, method, method === "DELETE" ? undefined : (sample.request ?? {}), { origin: "http://evil.example" });
    assert.equal(r.status, 403, key);
  }
  assert.equal(fileVersion(w.dir, blocking), base[blocking], "nothing was written");
  assert.ok(!existsSync(join(w.dir, "review", "drafts.json")), "no draft was made");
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
  const exited = new Promise<number | null>((r) => cli.once("exit", r));
  try {
    let err = "";
    cli.stderr.on("data", (c) => (err += c));
    // bounded: a CLI that wrongly starts a second window would otherwise keep this test (and the run) waiting
    const code = await Promise.race([exited, new Promise<"running">((r) => setTimeout(() => r("running"), 20_000).unref())]);
    assert.notEqual(code, "running", "the second window did not exit within 20 s");
    assert.notEqual(code, 0);
    assert.ok(err.includes(`already open at ${w.url}`), err);
  } finally {
    // the whole tree: on Windows a plain kill leaves the CLI's own children running
    if (cli.exitCode === null && cli.signalCode === null && cli.pid) killProcessTreeSync(cli.pid);
  }
});

// ---- Task 8: request routes -------------------------------------------------------------------------------------

type Contract = { routes: Record<string, { errors: { status: number; answer: unknown }[]; also?: { status: number; answer: unknown }[] }> };
const exercised = new Set<string>();
/** Calls a route and checks status and, when the contract has a sample for that status, the answer's shape. */
async function expectRoute(w: Running, route: string, method: string, path: string, body: unknown, status: number, headers: Record<string, string> = {}) {
  const got = await call(w.url + path, method, body, headers);
  assert.equal(got.status, status, `${route} -> ${JSON.stringify(got.body)}`);
  const entry = (contract as Contract).routes[route];
  assert.ok(entry, `v1.json has ${route}`);
  if (status >= 400) {
    const samples = entry.errors.filter((e) => e.status === status);
    assert.ok(samples.length > 0, route + " has a " + status + " sample");
    assert.ok(!got.body.error.includes(String.fromCharCode(10)), "one line");
    assert.deepEqual(samples.filter((e) => checkShape(e.answer, got.body).length === 0).length > 0, true, route + " " + status + " shape");
    assert.ok(samples.some((e) => (e.answer as { error: string }).error === got.body.error), route + " " + status + ": v1.json shows the text the route sends: " + got.body.error);
    exercised.add(`${route} ${status}`);
  } else {
    const all = [(contract.routes[route] as any).answer, ...(entry.also ?? []).map((a) => a.answer)];
    assert.ok(all.some((a) => checkShape(a, got.body).length === 0), `${route} answer ${JSON.stringify(checkShape(all[0], got.body))}`);
  }
  return got.body as any;
}

const aDraft = (over: Record<string, unknown> = {}) => ({
  item: { group: "Effects", id: "dissolve", name: "Dissolve" },
  cue: { kind: "dissolve", at: 2, from: [2, 0, 3], speed: 4, reach: 4 },
  text: "slower",
  t: 2,
  frame: 60,
  anchor: null,
  where: { u: 0.1, v: 0.2, y: 1.5, place: 0, world: [1, 1.5, 2] },
  point: null,
  active: { walk: null, effects: [], graphics: [], speed: 0 },
  ...over,
});

const aMorph = { kind: "morph", at: 2, to: 1, via: 0, dur: 3, mask: "radial", from: [0, 0, 1.5] };

test("a draft POST asks for a build at once, as do update and delete", { timeout: 30_000 }, async t => {
  const root = tempProject(RADIX_FIXTURE, { name: "draft-build" });
  t.after(() => removeTempProject(root));
  let builds = 0, checks = 0;
  const route = async (method: string, path: string, body?: unknown) => {
    let status = 0;
    const deps = {
      root, oneLineError: String,
      buildNow() { builds++; },
      async checkDraft() { checks++; return { ok: true }; },
      readBody: async () => ({ ok: true, text: JSON.stringify(body ?? {}) }),
      sendJson(_: unknown, code: number) { status = code; },
    } as unknown as ApiV1Deps;
    await handleApiV1(deps, {} as never, {} as never, method, new URL("http://localhost/api/v1/drafts" + path));
    return status;
  };
  assert.equal(await route("POST", "", aDraft()), 200);
  assert.equal(builds, 1);
  assert.equal(checks, 1);
  assert.equal(await route("PATCH", "/d1", { text: "new" }), 200);
  assert.equal(builds, 2);
  assert.equal(await route("DELETE", "/d1"), 200);
  assert.equal(builds, 3);
  assert.equal(await route("DELETE", "/d1"), 200);
  assert.equal(builds, 3);
});
const R = "/api/v1/requests";
const create = (w: Running, over: Record<string, unknown> = {}) => expectRoute(w, "POST /api/v1/drafts", "POST", "/api/v1/drafts", aDraft(over), 200);

test("take, edit as the agent, close: one agent step; undo restores the file and reopens the draft", T, async (t) => {
  const w = await start(t);
  shape("POST /api/v1/drafts", "request", aDraft());
  const made = await create(w);
  assert.equal(made.request.id, "d1");
  assert.equal(made.request.stage, "draft");
  const nothing = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "agent-1" }, 200);
  assert.deepEqual(nothing, { none: true, unsent: 1, held: [] }, "an unsent draft is counted, not taken; held is always sent");
  const listed = await expectRoute(w, "GET /api/v1/requests?stage=submitted", "GET", R + "?stage=submitted", undefined, 200);
  assert.deepEqual(listed.requests, []);
  const sub = await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  assert.deepEqual(sub.requests.map((r: any) => [r.id, r.stage]), [["d1", "submitted"]]);
  const again = await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: ["d1"] }, 200);
  assert.equal(again.requests[0].stage, "submitted", "a repeated submit changes nothing");
  const one = await expectRoute(w, "GET /api/v1/requests/:id", "GET", R + "/d1", undefined, 200);
  assert.equal(one.request.stage, "submitted");
  const taken = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "agent-1" }, 200);
  assert.equal(taken.request.id, "d1");
  assert.equal(taken.request.stage, "taken");
  assert.equal(taken.context.library.settings.some((s: any) => s.name === "speed"), true);
  assert.match(taken.context.library.example, /kind: "dissolve"/);
  assert.equal(typeof taken.context.activeNow.speed, "number");
  assert.ok(Array.isArray(taken.context.activeNow.effects));
  const retake = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "agent-1" }, 200);
  assert.deepEqual(retake.request, taken.request, "the same caller gets the same request again");

  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + "\n// the agent was here\n");
  const reply = "Dissolve added at 2 s.";
  const closed = await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "agent-1", reply }, 200);
  assert.equal(closed.request.status, "done");
  assert.equal(closed.request.reply, reply);
  const twice = await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "agent-1", reply }, 200);
  assert.deepEqual(twice.request, closed.request, "closing twice with the same reply is fine");

  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as { id: number; who: string; requestId: string | null; files: { rel: string }[] }[];
  const agent = steps.filter((s) => s.who === "agent");
  assert.equal(agent.length, 1, JSON.stringify(steps.map((s) => s.who)));
  assert.equal(agent[0].requestId, "d1");
  assert.ok(agent[0].files.some((f) => f.rel === blocking));
  assert.ok(!agent[0].files.some((f) => f.rel === "review/drafts.json"), "the user's drafts are never in the agent's step");

  const undone = await call(w.url + "/api/v1/undo", "POST", { step: steps[0].id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(readFileSync(path, "utf8"), original, "the film file is back");
  const back = await expectRoute(w, "GET /api/v1/requests/:id", "GET", R + "/d1", undefined, 200);
  assert.equal(back.request.stage, "draft");
  assert.equal(back.request.status, "open");
  assert.equal(back.request.reply, null);
  const drafts = JSON.parse(readFileSync(join(w.dir, "review", "drafts.json"), "utf8"));
  assert.equal(drafts.drafts[0].stage, "draft");
  assert.equal(drafts.drafts[0].status, "open");
});

test("a note takes the same road and undo reopens it too; a note names no item, so it has no library context", T, async (t) => {
  const w = await start(t);
  const note = await call(w.url + "/api/notes", "POST", { note: {
    t: 1, frame: 30, text: "make it slower", point: null, background: null,
    where: { u: 0, v: 0, y: 1, place: 0, world: [0, 1, 0] },
    looking: { yawDeg: 0, pitchDeg: 0, target: null },
    active: { walk: null, effects: [], graphics: [], speed: 0 },
  } });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  const id = "n" + note.body.id;
  assert.equal((await call(w.url + R + "/" + id, "GET")).body.request.stage, "draft", "a new note is the user's until submitted");
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: [id] }, 200);
  const listed = await expectRoute(w, "GET /api/v1/requests?stage=submitted", "GET", R + "?stage=submitted", undefined, 200);
  assert.deepEqual(listed.requests.map((r: any) => r.id), [id], "a note made without a stage counts as submitted");
  const taken = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  assert.equal(taken.request.id, id);
  assert.equal(taken.context.library, null);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + "\n// slower\n");
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", `${R}/${id}/close`, { caller: "a", reply: "Slowed it." }, 200);
  const step = (await call(w.url + "/api/v1/history", "GET")).body.steps.find((s: any) => s.who === "agent");
  assert.ok(step);
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: step.id })).status, 200);
  const back = await expectRoute(w, "GET /api/v1/requests/:id", "GET", `${R}/${id}`, undefined, 200);
  assert.equal(back.request.stage, "draft");
  assert.equal(back.request.status, "open");
  assert.equal(readFileSync(path, "utf8"), original);
});

test("withdraw works from submitted only; give-back and withdraw repeated change nothing else", T, async (t) => {
  const w = await start(t);
  await create(w);
  await create(w, { text: "second" });
  await create(w, { text: "third stays a draft" });
  const draftWithdraw = await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 200);
  assert.equal(draftWithdraw.request.stage, "draft", "withdrawing a draft is a no-op, not an error");
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: ["d1"] }, 200);
  const w1 = await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 200);
  assert.equal(w1.request.stage, "draft");
  const w2 = await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 200);
  assert.deepEqual(w2.request, w1.request);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: ["d1", "d2"] }, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 409);
  const g1 = await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/d1/give-back", {}, 200);
  assert.equal(g1.request.stage, "submitted");
  const g2 = await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/d1/give-back", {}, 200);
  assert.deepEqual(g2.request, g1.request);
  const all = (await expectRoute(w, "GET /api/v1/requests?stage=submitted", "GET", R + "?stage=submitted", undefined, 200)).requests;
  assert.deepEqual(all.map((r: any) => [r.id, r.stage]), [["d1", "submitted"], ["d2", "submitted"]]);
  await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/d1/give-back", {}, 409);
});

test("PATCH and DELETE act on drafts at stage draft only; DELETE twice is fine; bodies are checked", T, async (t) => {
  const w = await start(t);
  await create(w);
  const patched = await expectRoute(w, "PATCH /api/v1/drafts/:id", "PATCH", "/api/v1/drafts/d1", { text: "faster", t: 3 }, 200);
  assert.equal(patched.request.text, "faster");
  assert.equal(patched.request.t, 3);
  await expectRoute(w, "PATCH /api/v1/drafts/:id", "PATCH", "/api/v1/drafts/d1", { nope: 1 }, 400);
  await expectRoute(w, "PATCH /api/v1/drafts/:id", "PATCH", "/api/v1/drafts/d1", { t: "soon" }, 400);
  await expectRoute(w, "PATCH /api/v1/drafts/:id", "PATCH", "/api/v1/drafts/d99", { text: "x" }, 404);
  await expectRoute(w, "POST /api/v1/drafts", "POST", "/api/v1/drafts", { ...aDraft(), t: "soon" }, 400);
  await expectRoute(w, "POST /api/v1/drafts", "POST", "/api/v1/drafts", { text: "only words" }, 400);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const submitted = await call(w.url + "/api/v1/drafts/d1", "PATCH", { text: "late" });
  assert.equal(submitted.status, 409);
  assert.match(submitted.body.error, /[Ww]ithdraw/);
  await expectRoute(w, "PATCH /api/v1/drafts/:id", "PATCH", "/api/v1/drafts/d1", { text: "late" }, 409);
  await expectRoute(w, "DELETE /api/v1/drafts/:id", "DELETE", "/api/v1/drafts/d1", undefined, 409);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  const taken = await call(w.url + "/api/v1/drafts/d1", "DELETE");
  assert.equal(taken.status, 409);
  assert.match(taken.body.error, /agent/);
  const kept = await expectRoute(w, "GET /api/v1/requests/:id", "GET", R + "/d1", undefined, 200);
  assert.equal(kept.request.text, "faster", "a taken request is untouched");
  await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/d1/give-back", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 200);
  await expectRoute(w, "DELETE /api/v1/drafts/:id", "DELETE", "/api/v1/drafts/d1", undefined, 200);
  const twice = await expectRoute(w, "DELETE /api/v1/drafts/:id", "DELETE", "/api/v1/drafts/d1", undefined, 200);
  assert.deepEqual(twice, { deleted: false });
  await expectRoute(w, "DELETE /api/v1/drafts/:id", "DELETE", "/api/v1/drafts/zz", undefined, 400);
  assert.equal((await call(w.url + "/api/v1/drafts/d1", "GET")).status, 405);
});

test("the request routes' errors: bad ids, unknown ids, wrong caller, wrong reply, bad bodies", T, async (t) => {
  const w = await start(t);
  await create(w);
  await expectRoute(w, "GET /api/v1/requests?stage=submitted", "GET", R + "?stage=nope", undefined, 400);
  await expectRoute(w, "GET /api/v1/requests/:id", "GET", R + "/x1", undefined, 400);
  await expectRoute(w, "GET /api/v1/requests/:id", "GET", R + "/d99", undefined, 404);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: "d1" }, 400);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: ["d1", "d99"] }, 404);
  assert.equal((await call(w.url + R + "/d1", "GET")).body.request.stage, "draft", "a refused submit moves nothing");
  await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/x1/withdraw", {}, 400);
  await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d99/withdraw", {}, 404);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", {}, 400);
  await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/x1/give-back", {}, 400);
  await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/d99/give-back", {}, 404);
  await expectRoute(w, "POST /api/v1/requests/:id/give-back", "POST", R + "/d1/give-back", {}, 409);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a" }, 400);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d99/close", { caller: "a", reply: "x" }, 404);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "x" }, 409);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "b", reply: "x" }, 409);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "done" }, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "other" }, 409);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: ["d1"] }, 409);
  await expectRoute(w, "POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}, 409);
  assert.equal((await call(w.url + R + "/take", "GET")).status, 405);
  assert.equal((await call(w.url + R, "POST", {})).status, 405);
});

test("a request route answers a body that is not JSON with a 400 line", T, async (t) => {
  const w = await start(t);
  const res = await fetch(w.url + R + "/take", { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as any).error, /JSON/);
});

test("a draft and a note made after take survive undoing the agent's step", T, async (t) => {
  const w = await start(t);
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  const second = await create(w, { text: "made while the agent works" });
  assert.equal(second.request.id, "d2");
  const note = await call(w.url + "/api/notes", "POST", { note: {
    t: 1, frame: 30, text: "a note made while the agent works", point: null, background: null,
    where: { u: 0, v: 0, y: 1, place: 0, world: [0, 1, 0] },
    looking: { yawDeg: 0, pitchDeg: 0, target: null },
    active: { walk: null, effects: [], graphics: [], speed: 0 },
  } });
  assert.equal(note.status, 201);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + "\n// agent\n");
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Done." }, 200);
  const agent = (await call(w.url + "/api/v1/history", "GET")).body.steps.find((s: any) => s.who === "agent");
  assert.deepEqual(agent.files.map((f: any) => f.rel), [blocking]);
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: agent.id })).status, 200);
  assert.equal(readFileSync(path, "utf8"), original);
  const open = (await call(w.url + R, "GET")).body.requests as { id: string; stage: string }[];
  assert.deepEqual(open.map((r) => [r.id, r.stage]), [["d1", "draft"], ["d2", "draft"], ["n" + note.body.id, "draft"]], "d1 reopened; d2 and the note kept");
});

test("POST /drafts with the same key twice is one draft; PATCH bodies match the sample; a user film edit before take is not swept into the agent step", T, async (t) => {
  const w = await start(t);
  shape("POST /api/v1/drafts", "request", aDraft({ key: "drop-7" }));
  const one = await create(w, { key: "drop-7" });
  const two = await create(w, { key: "drop-7" });
  assert.deepEqual(two.request, one.request, "a repeat returns the draft that exists");
  assert.equal((await call(w.url + R, "GET")).body.requests.length, 1);
  await expectRoute(w, "POST /api/v1/drafts", "POST", "/api/v1/drafts", { ...aDraft(), key: "" }, 400);
  const { key: _k, ...fields } = aDraft({ text: "all nine", t: 5, frame: 150 }) as Record<string, unknown>;
  shape("PATCH /api/v1/drafts/:id", "request", fields);
  for (const part of [{ cue: { kind: "snow" } }, { item: null }, { point: null }, { anchor: null }, {}, fields]) {
    shape("PATCH /api/v1/drafts/:id", "request", part);
    assert.equal((await call(w.url + "/api/v1/drafts/d1", "PATCH", part)).status, 200, JSON.stringify(part));
  }
  // an unreported film edit made by the user before the take stays out of the agent's step
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  const mine = original + "\n// my own edit\n";
  writeFileSync(path, mine);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  writeFileSync(path, mine + "// agent\n");
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Done." }, 200);
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as { id: number; who: string }[];
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: steps.find((s) => s.who === "agent")!.id })).status, 200);
  assert.equal(readFileSync(path, "utf8"), mine, "undo leaves the user's edit");
});

test("a busy store is a 503 line on every route that writes it, and it never mentions a lock file", T, async (t) => {
  const w = await start(t);
  await create(w);
  const lock = join(w.dir, "review", "drafts.lock");
  const hold = () => writeFileSync(lock, String(process.pid)); // a live holder, fresh mtime
  t.after(() => rmSync(lock, { force: true }));
  const cases: [string, string, string, unknown][] = [
    ["POST /api/v1/requests/submit", "POST", R + "/submit", {}],
    ["POST /api/v1/requests/:id/withdraw", "POST", R + "/d1/withdraw", {}],
    ["POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }],
    ["POST /api/v1/requests/:id/give-back", "POST", R + "/d1/give-back", {}],
    ["POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "x" }],
    ["POST /api/v1/drafts", "POST", "/api/v1/drafts", aDraft()],
    ["PATCH /api/v1/drafts/:id", "PATCH", "/api/v1/drafts/d1", { text: "x" }],
    ["DELETE /api/v1/drafts/:id", "DELETE", "/api/v1/drafts/d1", undefined],
  ];
  for (const [route, method, path, body] of cases) {
    hold();
    const got = await expectRoute(w, route, method, path, body, 503);
    assert.ok(!/lock/i.test(got.error));
  }
  rmSync(lock, { force: true });
  assert.equal((await call(w.url + R + "/d1", "GET")).body.request.stage, "draft", "nothing moved");
});

test("a new draft's cue is checked by the project's own engine: a refused cue is a 422 and nothing is saved", T, async (t) => {
  const w = await start(t);
  const refused = await expectRoute(w, "POST /api/v1/drafts", "POST", "/api/v1/drafts", aDraft({ cue: { kind: "zzz", at: 2 } }), 422);
  assert.ok(!refused.error.includes("blocking.ts"), "the project's file prefix is dropped");
  assert.ok(!existsSync(join(w.dir, "review", "drafts.json")), "nothing was saved");
  const missing = await call(w.url + "/api/v1/drafts", "POST", aDraft({ cue: { kind: "dissolve", at: 2 } }));
  assert.equal(missing.status, 422);
  assert.ok(missing.body.error.includes("from must be [u, v, y]"), missing.body.error);
  assert.ok(!existsSync(join(w.dir, "review", "drafts.json")), "still nothing saved");
  // a morph is checked too (it still previews as a marker); a graphic is not checked
  const badMorph = await call(w.url + "/api/v1/drafts", "POST", aDraft({ cue: { ...aMorph, via: 9 }, key: "bm" }));
  assert.equal(badMorph.status, 422);
  assert.ok(badMorph.body.error.includes("via must be an existing portal index"), badMorph.body.error);
  assert.ok(!existsSync(join(w.dir, "review", "drafts.json")), "a refused morph is not saved either");
  assert.equal((await call(w.url + "/api/v1/drafts", "POST", aDraft({ cue: aMorph, key: "m" }))).status, 200);
  assert.equal((await call(w.url + "/api/v1/drafts", "POST", aDraft({ item: { group: "Graphics", id: "ticker", name: "Ticker" }, cue: null, key: "g" }))).status, 200);
  assert.equal((await call(w.url + "/api/v1/drafts", "POST", aDraft({ key: "ok" }))).status, 200);
  const { runDraftCheck } = await import("../src/watch.mts");
  assert.deepEqual(await runDraftCheck(w.dir, aDraft().cue as never), { ok: true });
  const no = await runDraftCheck(w.dir, { kind: "zzz", at: 2 });
  assert.deepEqual(no, { ok: false, reason: 'unknown kind "zzz"' });
});

test("the draft check does not depend on the project printing nothing", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const fx = join(dir, "src", "fxState.ts");
  writeFileSync(fx, readFileSync(fx, "utf8") + "\nconsole.log('noise from the project'); console.log('{}');\n");
  const { runDraftCheck } = await import("../src/watch.mts");
  assert.deepEqual(await runDraftCheck(dir, aDraft().cue as never), { ok: true });
  assert.deepEqual(await runDraftCheck(dir, { kind: "zzz", at: 2 }), { ok: false, reason: 'unknown kind "zzz"' });
  // a long cue does not ride on the command line
  const long = { ...aDraft().cue, note: "x".repeat(200_000) };
  assert.deepEqual(await runDraftCheck(dir, long as never), { ok: true });
});

test("a project whose engine has no resolve takes any effect draft (it shows a marker)", T, async (t) => {
  const dir = tempProject(RADIX_FIXTURE, { name: "d9-api-older" });
  ensureTempNodeModules(dir);
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await server?.close();
    removeTempProject(dir);
  });
  server = await startServer({ projectDir: dir, res: "preview", open: false });
  const got = await call(server.url + "/api/v1/drafts", "POST", aDraft({ cue: { kind: "zzz", at: 2 } }));
  assert.equal(got.status, 200, JSON.stringify(got.body));
  const { runDraftCheck } = await import("../src/watch.mts");
  assert.deepEqual(await runDraftCheck(dir, { kind: "zzz" }), { ok: true });
});

test("a close with no film change: undo reopens the request, a retried undo is answered, and a second undo never closes it again", T, async (t) => {
  const w = await start(t);
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Looked; nothing to change." }, 200);
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as { id: number; who: string; requestId: string | null; files: unknown[] }[];
  assert.deepEqual(steps.map((s) => [s.who, s.requestId, s.files.length]), [["agent", "d1", 0]]);
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: steps[0].id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  const back = (await call(w.url + R + "/d1", "GET")).body.request;
  assert.deepEqual([back.stage, back.status, back.reply], ["draft", "open", null]);
  const retry = await call(w.url + "/api/v1/undo", "POST", { step: steps[0].id });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.step, null);
  assert.deepEqual((await call(w.url + "/api/v1/history", "GET")).body.steps, [], "nothing was added on top");
  const after = (await call(w.url + R + "/d1", "GET")).body.request;
  assert.deepEqual([after.stage, after.status], ["draft", "open"], "the retry did not touch the request");
});

test("undo answers 503 when the request store is busy, puts the film file back, and works on retry", T, async (t) => {
  const w = await start(t);
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + "\n// agent\n");
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Done." }, 200);
  const step = (await call(w.url + "/api/v1/history", "GET")).body.steps[0];
  const lock = join(w.dir, "review", "drafts.lock");
  t.after(() => rmSync(lock, { force: true }));
  writeFileSync(lock, String(process.pid));
  const busy = await call(w.url + "/api/v1/undo", "POST", { step: step.id });
  assert.equal(busy.status, 503);
  const sample = contract.routes["POST /api/v1/undo"].errors.find((e) => e.status === 503);
  assert.ok(sample, "undo has a 503 sample");
  assert.deepEqual(checkShape(sample.answer, busy.body), []);
  assert.equal((sample.answer as { error: string }).error, busy.body.error);
  assert.match(readFileSync(path, "utf8"), /\/\/ agent/, "the film file is back as the agent left it");
  rmSync(lock, { force: true });
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: step.id })).status, 200);
  assert.equal(readFileSync(path, "utf8"), original);
});

const aNote = {
  t: 1, frame: 30, text: "answered, then deleted", point: null, background: null,
  where: { u: 0, v: 0, y: 1, place: 0, world: [0, 1, 0] },
  looking: { yawDeg: 0, pitchDeg: 0, target: null },
  active: { walk: null, effects: [], graphics: [], speed: 0 },
};

test("undoing the agent step of a deleted note still succeeds, with a note; the step below stays reachable", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  const edit = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(6), base: bases(w.dir) });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  const edited = readFileSync(path, "utf8");
  const note = await call(w.url + "/api/notes", "POST", { note: aNote });
  const id = "n" + note.body.id;
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", { ids: [id] }, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", `${R}/${id}/close`, { caller: "a", reply: "Looked; fine." }, 200);
  const del = await fetch(w.url + "/api/notes/" + note.body.id, { method: "DELETE" });
  assert.equal(del.status, 204);
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as { id: number; who: string }[];
  assert.deepEqual(steps.map((s) => s.who), ["agent", "window"]);
  const first = await call(w.url + "/api/v1/undo", "POST", { step: steps[0].id });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.step.id, steps[0].id);
  assert.match(first.body.note, new RegExp(`Request ${id} was deleted`));
  const sample = (contract.routes["POST /api/v1/undo"] as any).also[0].answer;
  assert.deepEqual(checkShape(sample, first.body), []);
  assert.equal(readFileSync(path, "utf8"), edited, "the window's edit is still applied");
  const second = await call(w.url + "/api/v1/undo", "POST", { step: steps[1].id });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.note, undefined);
  assert.equal(readFileSync(path, "utf8"), original);
});

test("undoing the agent step of a deleted draft whose close changed a film file restores the file and says so", T, async (t) => {
  const w = await start(t);
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + "\n// agent\n");
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: "a", reply: "Done." }, 200);
  deleteDraft(w.dir, 1);
  const step = (await call(w.url + "/api/v1/history", "GET")).body.steps[0];
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.match(undone.body.note, /Request d1 was deleted/);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.deepEqual((await call(w.url + R, "GET")).body.requests, []);
});

// ---- Task 11: the window answers the agent ----------------------------------------------------------------------

const fakePage = (t: TestContext, url: string, opts?: { answer?: boolean; page?: boolean }) => {
  const page = fakePageClient(url, opts);
  t.after(() => page.close());
  return page;
};
const waitFor = async (what: string, ok: () => boolean) => {
  const end = Date.now() + 5000;
  while (!ok()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("a still with no page open is a 503 line within a second; the take still succeeds with the error in `still`", T, async (t) => {
  const w = await start(t);
  const began = Date.now();
  const none = await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: 1 }, 503);
  assert.ok(Date.now() - began < 1000, "answered at once");
  assert.match(none.error, /no page open/);
  await create(w);
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const taken = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  assert.equal(taken.request.stage, "taken");
  assert.equal(taken.still.error, none.error);
});

test("a listener that is not a page does not count as open: the still is a 503 at once", T, async (t) => {
  const w = await start(t);
  const listener = fakePage(t, w.url, { page: false });
  await listener.ready;
  const began = Date.now();
  const none = await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: 1 }, 503);
  assert.ok(Date.now() - began < 1000, "answered at once");
  assert.match(none.error, /no page open/);
  assert.equal(listener.events.filter((e) => e.type === "still").length, 0, "no still was asked of it");
  const page = fakePage(t, w.url);
  await page.ready;
  assert.equal((await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: 1 }, 200)).jpeg, FAKE_JPEG_BASE64);
});

test("with a page open a still returns the page's JPEG at the asked time; asking twice is fine", T, async (t) => {
  const w = await start(t);
  const page = fakePage(t, w.url);
  await page.ready;
  shape("POST /api/v1/still", "request", { t: 2 });
  const first = await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: 2.5 }, 200);
  assert.equal(first.jpeg, FAKE_JPEG_BASE64);
  assert.equal(first.t, 2.5);
  const bytes = Buffer.from(first.jpeg, "base64");
  assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xd8], "a JPEG");
  const playhead = await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", {}, 200);
  assert.equal(playhead.t, 0);
  assert.equal((await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: 2.5 }, 200)).jpeg, first.jpeg);
  const asked = page.events.filter((e) => e.type === "still");
  assert.equal(asked.length, 3);
  assert.equal(asked[0].t, 2.5);
  assert.equal(asked[1].t, null, "no t means the playhead");
  assert.equal(new Set(asked.map((e) => e.id)).size, 3, "every ask has its own id");
  await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: -1 }, 400);
});

test("take carries a still taken at the request's time", T, async (t) => {
  const w = await start(t);
  const page = fakePage(t, w.url);
  await page.ready;
  await create(w, { t: 3.25, frame: 195 });
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const taken = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "a" }, 200);
  assert.equal(taken.still.jpeg, FAKE_JPEG_BASE64);
  assert.equal(taken.still.t, 3.25);
  const nothing = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: "b" }, 200);
  assert.equal(nothing.none, true);
  assert.equal("still" in nothing, false, "nothing taken, nothing to show");
});

test("a page that never answers is a 504 after the timeout; the page's own error comes back as a 503 line; late answers are 404", T, async (t) => {
  const w = await start(t, { agentLink: { stillTimeoutMs: 300 } });
  const page = fakePage(t, w.url, { answer: false });
  await page.ready;
  const late = await expectRoute(w, "POST /api/v1/still", "POST", "/api/v1/still", { t: 1 }, 504);
  assert.match(late.error, /did not answer in time/);
  const id = page.events.find((e) => e.type === "still")!.id as string;
  const after = await call(w.url + `/api/v1/still/${id}`, "POST", { jpeg: FAKE_JPEG_BASE64, t: 1 });
  assert.equal(after.status, 404, "a still that timed out is gone");
  // the page says why it cannot
  const pending = call(w.url + "/api/v1/still", "POST", { t: 1 });
  await waitFor("the second ask", () => page.events.filter((e) => e.type === "still").length === 2);
  const second = page.events.filter((e) => e.type === "still")[1].id as string;
  const err = await call(w.url + `/api/v1/still/${second}`, "POST", { error: "the preview is not ready yet" });
  assert.equal(err.status, 200);
  const got = await pending;
  assert.equal(got.status, 503);
  assert.equal(got.body.error, "the preview is not ready yet");
  // a repeated answer is fine
  const again = await call(w.url + `/api/v1/still/${second}`, "POST", { error: "the preview is not ready yet" });
  assert.equal(again.status, 200);
});

test("POST /still/:id checks its id and body, and an unknown id is a 404 line", T, async (t) => {
  const w = await start(t);
  const ok = { jpeg: FAKE_JPEG_BASE64, t: 1 };
  shape("POST /api/v1/still/:id", "request", ok);
  await expectRoute(w, "POST /api/v1/still/:id", "POST", "/api/v1/still/zz", ok, 400);
  await expectRoute(w, "POST /api/v1/still/:id", "POST", "/api/v1/still/s9", { jpeg: "not a jpeg", t: 1 }, 400);
  await expectRoute(w, "POST /api/v1/still/:id", "POST", "/api/v1/still/s9", { jpeg: FAKE_JPEG_BASE64 }, 400);
  await expectRoute(w, "POST /api/v1/still/:id", "POST", "/api/v1/still/s9", ok, 404);
  assert.equal((await call(w.url + "/api/v1/still/s9", "GET")).status, 405);
  const answered = await call(w.url + "/api/v1/still/s9", "POST", ok);
  const entry = contract.routes["POST /api/v1/still/:id"] as unknown as { answer: unknown };
  assert.ok(answered.status === 404 && entry.answer, "documented");
});

test("check-in: connected for 45 s after the last one, then not; push follows the latest check-in", T, async (t) => {
  let now = 1_000_000;
  const w = await start(t, { agentLink: { now: () => now } });
  const page = fakePage(t, w.url);
  await page.ready;
  const agent = () => call(w.url + "/api/v1/agent", "GET").then((r) => r.body as { connected: boolean; push: boolean });
  assert.deepEqual(await agent(), { connected: false, push: false });
  shape("POST /api/v1/agent/checkin", "request", { caller: "agent-1", push: true });
  const first = await expectRoute(w, "POST /api/v1/agent/checkin", "POST", "/api/v1/agent/checkin", { push: true }, 200);
  assert.match(first.caller, /^\S+$/, "a new id when none was given");
  assert.deepEqual(await agent(), { connected: true, push: true });
  assert.ok(page.events.some((e) => e.type === "agent"), "the page is told when the connection changes");
  now += 44_000;
  assert.equal((await agent()).connected, true, "still connected at 44 s");
  const again = await expectRoute(w, "POST /api/v1/agent/checkin", "POST", "/api/v1/agent/checkin", { caller: first.caller, push: false }, 200);
  assert.equal(again.caller, first.caller, "the id sent is the id kept");
  assert.deepEqual(await agent(), { connected: true, push: false });
  now += 44_000;
  assert.equal((await agent()).connected, true, "45 s counts from the last check-in");
  now += 2_000;
  assert.deepEqual(await agent(), { connected: false, push: false });
  await expectRoute(w, "POST /api/v1/agent/checkin", "POST", "/api/v1/agent/checkin", { caller: first.caller }, 400);
  await expectRoute(w, "POST /api/v1/agent/checkin", "POST", "/api/v1/agent/checkin", { push: "yes" }, 400);
});

test("a caller that holds a request is refused when it closes another whose taker has gone: the 409 names the one it holds; closed, the adoption goes through", T, async (t) => {
  let now = 1_000_000;
  const w = await start(t, { agentLink: { now: () => now } });
  const checkin = async (caller?: string): Promise<string> =>
    (await call(w.url + "/api/v1/agent/checkin", "POST", { ...(caller ? { caller } : {}), push: false })).body.caller;
  for (const text of ["first", "second"]) await create(w, { text });
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const a = await checkin();
  const b = await checkin();
  assert.equal((await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: a }, 200)).request.id, "d1");
  assert.equal((await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: b }, 200)).request.id, "d2");
  now += 46_000; // a's session has ended; b is working d2
  await checkin(b);
  const refused = await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: b, reply: "Closed d1." }, 409);
  assert.equal(refused.error, "request d1 is taken by a session that has ended, but you hold d2: close d2 or give it back before closing d1");
  await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d2/close", { caller: b, reply: "Did d2." }, 200);
  const closed = await expectRoute(w, "POST /api/v1/requests/:id/close", "POST", R + "/d1/close", { caller: b, reply: "Closed d1." }, 200);
  assert.equal(closed.adopted, true);
});

test("check-out: the caller counts as gone at once, also in the window's first 45 s, so its request goes to the next take; the page is told; a check-in makes it live again", T, async (t) => {
  const now = 1_000_000; // the window has been up 0 s throughout
  const w = await start(t, { agentLink: { now: () => now } });
  const page = fakePage(t, w.url);
  await page.ready;
  const agent = () => call(w.url + "/api/v1/agent", "GET").then((r) => r.body as { connected: boolean; push: boolean });
  const checkin = async (caller?: string): Promise<string> =>
    (await call(w.url + "/api/v1/agent/checkin", "POST", { ...(caller ? { caller } : {}), push: false })).body.caller;
  for (const text of ["first", "second"]) await create(w, { text });
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const a = await checkin();
  assert.equal((await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: a }, 200)).request.id, "d1");
  const told = page.events.filter((e) => e.type === "agent").length;

  shape("POST /api/v1/agent/checkout", "request", { caller: a });
  assert.deepEqual(await expectRoute(w, "POST /api/v1/agent/checkout", "POST", "/api/v1/agent/checkout", { caller: a }, 200), { ok: true });
  assert.deepEqual(await agent(), { connected: false, push: false }, "no agent connected at once");
  await waitFor("the page is told", () => page.events.filter((e) => e.type === "agent").length > told);
  const b = await checkin();
  const adopted = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: b }, 200);
  assert.deepEqual([adopted.request.id, adopted.adopted], ["d1", true], "a's request goes to the next take at once");
  assert.deepEqual(await expectRoute(w, "POST /api/v1/agent/checkout", "POST", "/api/v1/agent/checkout", { caller: "agent-never-seen" }, 200), { ok: true });

  // a checks in again with its id: live again, it takes d2 and keeps it
  await checkin(a);
  assert.equal((await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: a }, 200)).request.id, "d2");
  const c = await checkin();
  const none = await expectRoute(w, "POST /api/v1/requests/take", "POST", R + "/take", { caller: c }, 200);
  assert.deepEqual(none, { none: true, unsent: 0, held: [{ id: "d1", connected: true }, { id: "d2", connected: true }] });
  await expectRoute(w, "POST /api/v1/agent/checkout", "POST", "/api/v1/agent/checkout", {}, 400);
  await expectRoute(w, "POST /api/v1/agent/checkout", "POST", "/api/v1/agent/checkout", { caller: " " }, 400);
});

test("a caller that never checks in keeps the request it took while it keeps calling: its take, close and edit are signs of life", T, async (t) => {
  let now = 1_000_000;
  const w = await start(t, { agentLink: { now: () => now } });
  for (const text of ["one", "two", "three"]) await create(w, { text });
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  now += 60_000; // the window has been up a minute
  assert.equal((await call(w.url + R + "/take", "POST", { caller: "script-x" })).body.request.id, "d1");
  now += 1_000;
  const y = await call(w.url + R + "/take", "POST", { caller: "script-y" });
  assert.equal(y.body.request?.id, "d2", "the next submitted request, not script-x's: " + JSON.stringify(y.body));
  now += 40_000;
  const edited = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(6), base: bases(w.dir), caller: "script-x" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  now += 40_000; // 80 s after its take, 40 s after its edit
  const z = await call(w.url + R + "/take", "POST", { caller: "script-z" });
  assert.deepEqual([z.body.request?.id, z.body.adopted], ["d2", true], "script-y went quiet 80 s ago; script-x's edit kept d1 its own");
  now += 44_000;
  const closed = await call(w.url + R + "/d1/close", "POST", { caller: "script-x", reply: "Faster." });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.adopted, undefined);
  assert.equal((await call(w.url + "/api/v1/agent", "GET")).body.connected, false, "none of them is shown as connected");
});

test("seek sends a seek event to the page, with the highlighted block when one is named", T, async (t) => {
  const w = await start(t);
  const page = fakePage(t, w.url);
  await page.ready;
  shape("POST /api/v1/seek", "request", { t: 12.5, highlight: { list: "EFFECTS", index: 0 } });
  assert.deepEqual(await expectRoute(w, "POST /api/v1/seek", "POST", "/api/v1/seek", { t: 4 }, 200), { ok: true });
  await expectRoute(w, "POST /api/v1/seek", "POST", "/api/v1/seek", { t: 5, highlight: { list: "EFFECTS", index: 1 } }, 200);
  await expectRoute(w, "POST /api/v1/seek", "POST", "/api/v1/seek", { t: 6, highlight: { list: "GFX", index: 0, name: "ticker" } }, 200);
  await expectRoute(w, "POST /api/v1/seek", "POST", "/api/v1/seek", { t: 7, highlight: { draftId: 3 } }, 200);
  await waitFor("four seek events", () => page.events.filter((e) => e.type === "seek").length === 4);
  assert.deepEqual(page.events.filter((e) => e.type === "seek"), [
    { type: "seek", t: 4 },
    { type: "seek", t: 5, highlight: { list: "EFFECTS", index: 1 } },
    { type: "seek", t: 6, highlight: { list: "GFX", index: 0, name: "ticker" } },
    { type: "seek", t: 7, highlight: { draftId: 3 } },
  ]);
  await expectRoute(w, "POST /api/v1/seek", "POST", "/api/v1/seek", {}, 400);
  await expectRoute(w, "POST /api/v1/seek", "POST", "/api/v1/seek", { t: 1, highlight: { list: "NOPE", index: 0 } }, 400);
  assert.equal(page.events.filter((e) => e.type === "seek").length, 4, "a refused seek sends nothing");
});

test("every error documented for the request routes in v1.json was seen on a real answer", T, () => {
  // every new error sample in v1.json was matched by a real answer
  const listed = Object.entries(contract.routes)
    .filter(([key]) => /requests|drafts|agent|seek|still/.test(key))
    .flatMap(([key, r]) => r.errors.map((e) => `${key} ${e.status}`));
  assert.ok(listed.length >= 20);
  assert.deepEqual(listed.filter((k) => !exercised.has(k)), [], "every documented error was seen");
});

const portalOp = (path: string[], value: number) => ({ op: "set", ref: { list: "PORTAL_KEYS", index: 0 }, path, value });
const portalChecks = async (url: string): Promise<(string | undefined)[]> => {
  const film = (await (await fetch(url + "/api/film")).json()) as { timeline: { rows: { id: string; segments?: { check?: string }[] }[] } };
  return film.timeline.rows.find((r) => r.id === "portals")!.segments!.map((x) => x.check);
};

test("a portal edit that leaves the ring shut at the crossing keeps the edit, shows the check on the portal's blocks, and undo clears it", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  const clean = await call(w.url + "/api/v1/edit", "POST", { op: portalOp(["closeS"], 1.2), base: bases(w.dir) });
  assert.equal(clean.status, 200, JSON.stringify(clean.body));
  assert.equal(clean.body.check, null, "the check ran and found nothing");
  assert.deepEqual((await portalChecks(w.url)).filter(Boolean), []);
  const bad = await call(w.url + "/api/v1/edit", "POST", { op: portalOp(["openS"], 7), base: bases(w.dir) });
  assert.equal(bad.status, 200, JSON.stringify(bad.body));
  assert.match(bad.body.check, /^portal 0: .*(not fully open|too near)/, JSON.stringify(bad.body));
  assert.match(readFileSync(path, "utf8"), /openS: 7/, "the edit is kept");
  const marked = await portalChecks(w.url);
  assert.ok(marked.length >= 3 && marked.every((c) => c === bad.body.check), "every block of the portal carries the line");
  const plain = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(7), base: bases(w.dir) });
  assert.equal(plain.status, 200);
  assert.equal(plain.body.check, bad.body.check, "an edit elsewhere re-runs the held check");
  const undoPlain = await call(w.url + "/api/v1/undo", "POST", { step: plain.body.step.id });
  assert.equal(undoPlain.body.check, bad.body.check);
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: bad.body.step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.check, null);
  assert.deepEqual((await portalChecks(w.url)).filter(Boolean), [], "undo clears it");
  assert.doesNotMatch(readFileSync(path, "utf8"), /openS: 7/);
  assert.notEqual(readFileSync(path, "utf8"), original, "the first (clean) edit is still there");
});

test("an edit that touches no portal and holds no check answers as before, with no check", T, async (t) => {
  const w = await start(t);
  const res = await call(w.url + "/api/v1/edit", "POST", { op: speedOp(6), base: bases(w.dir) });
  assert.equal(res.status, 200);
  assert.equal("check" in res.body, false);
});

test("a portal check script that crashes is a notice, never a failing portal: no mark on the blocks, the edit is kept", T, async (t) => {
  const w = await start(t);
  // as in a project with no node_modules: the script itself throws before it checks anything
  writeFileSync(join(w.dir, "scripts", "portalcheck.mts"), "throw new Error(\"Cannot find package 'three' imported from scripts/portalcheck.mts\");\n");
  const edit = await call(w.url + "/api/v1/edit", "POST", { op: portalOp(["closeS"], 1.2), base: bases(w.dir) });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  shape("POST /api/v1/edit", "answer", edit.body);
  assert.equal("check" in edit.body, false, "the check did not run, so there is no check result: " + JSON.stringify(edit.body));
  assert.match(edit.body.note, /^The portal check could not run: .*Cannot find package 'three'/);
  assert.deepEqual((await portalChecks(w.url)).filter(Boolean), [], "no portal block is marked");
  assert.match(readFileSync(join(w.dir, blocking), "utf8"), /closeS: 1\.2/, "the edit is kept");
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: edit.body.step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal("check" in undone.body, false);
  assert.match(undone.body.note, /^The portal check could not run/);
  assert.deepEqual((await portalChecks(w.url)).filter(Boolean), []);
});

test("undoing the fix of a failing portal brings the failure and its marker back", T, async (t) => {
  const w = await start(t);
  const bad = await call(w.url + "/api/v1/edit", "POST", { op: portalOp(["openS"], 7), base: bases(w.dir) });
  assert.match(bad.body.check, /^portal 0: /, JSON.stringify(bad.body));
  const fix = await call(w.url + "/api/v1/edit", "POST", { op: portalOp(["openS"], 1.5), base: bases(w.dir) });
  assert.equal(fix.body.check, null, "the fix passes");
  assert.deepEqual((await portalChecks(w.url)).filter(Boolean), []);
  const undone = await call(w.url + "/api/v1/undo", "POST", { step: fix.body.step.id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.check, bad.body.check, "disk is back at the failing value, so the check says so");
  const marked = await portalChecks(w.url);
  assert.ok(marked.length >= 3 && marked.every((c) => c === bad.body.check), "and the blocks carry it");
});

test("a request whose taker has been quiet for 45 s is adopted by the next close or take, keeping its step start; held names the live takers; a live taker's request is still a 409", T, async (t) => {
  let now = 1_000_000;
  const w = await start(t, { agentLink: { now: () => now } });
  const checkin = async (caller?: string): Promise<string> =>
    (await call(w.url + "/api/v1/agent/checkin", "POST", { ...(caller ? { caller } : {}), push: false })).body.caller;
  const stored = (num: number) => JSON.parse(readFileSync(join(w.dir, "review", "drafts.json"), "utf8")).drafts.find((d: any) => d.id === num);
  const TAKE = "POST /api/v1/requests/take";
  const CLOSE = "POST /api/v1/requests/:id/close";
  for (const text of ["first", "second", "third"]) await create(w, { text });
  await expectRoute(w, "POST /api/v1/requests/submit", "POST", R + "/submit", {}, 200);
  const a = await checkin();
  const b = await checkin();
  assert.equal((await expectRoute(w, TAKE, "POST", R + "/take", { caller: a }, 200)).request.id, "d1");
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + "\n// a was here\n");
  assert.equal((await expectRoute(w, TAKE, "POST", R + "/take", { caller: b }, 200)).request.id, "d2");
  const d1TakenAt = stored(1).takenAt;
  const d2TakenAt = stored(2).takenAt;

  // a's session ends; b keeps checking in; a new session c starts
  now += 46_000;
  await checkin(b);
  const c = await checkin();
  const refused = await call(w.url + R + "/d2/close", "POST", { caller: c, reply: "Mine." });
  assert.deepEqual([refused.status, refused.body], [409, { error: "request d2 is taken by another caller; close it with the caller id that took it" }]);
  assert.equal(stored(2).takenBy, b, "a live taker keeps its request");
  writeFileSync(path, original + "\n// a was here\n// c too\n");
  const closed = await expectRoute(w, CLOSE, "POST", R + "/d1/close", { caller: c, reply: "Fitted." }, 200);
  assert.equal(closed.request.status, "done");
  assert.equal(closed.adopted, true);
  assert.deepEqual([stored(1).takenBy, stored(1).takenAt], [c, d1TakenAt]);
  assert.deepEqual(stored(1).takenFrom.map((e: { caller: string }) => e.caller), [a], "the earlier taker");
  assert.ok(stored(1).takenFrom[0].until >= d1TakenAt, "with the step its edits count to");
  const steps = (await call(w.url + "/api/v1/history", "GET")).body.steps as { who: string; requestId: string | null; files: { rel: string }[] }[];
  assert.deepEqual([steps[0].who, steps[0].requestId], ["agent", "d1"]);
  assert.ok(steps[0].files.some((f) => f.rel === blocking), "a's write and c's are in the step");
  assert.ok(!steps.some((s) => s.who === "outside" && s.files.some((f) => f.rel === blocking)), "none is left outside it");

  // a comes back: d1 is c's now, so a gets the normal 409 even with the same reply
  await checkin(a);
  await expectRoute(w, CLOSE, "POST", R + "/d1/close", { caller: a, reply: "Fitted." }, 409);
  assert.equal((await expectRoute(w, TAKE, "POST", R + "/take", { caller: c }, 200)).request.id, "d3");
  const none = await expectRoute(w, TAKE, "POST", R + "/take", { caller: a }, 200);
  assert.deepEqual(none, { none: true, unsent: 0, held: [{ id: "d2", connected: true }, { id: "d3", connected: true }] });

  // b's session ends: a's next take adopts d2 with b's step start
  now += 46_000;
  await checkin(a);
  await checkin(c);
  const adopted = await expectRoute(w, TAKE, "POST", R + "/take", { caller: a }, 200);
  assert.deepEqual([adopted.request.id, adopted.request.stage, adopted.adopted], ["d2", "taken", true]);
  assert.deepEqual([stored(2).takenBy, stored(2).takenAt], [a, d2TakenAt]);
  const repeat = await expectRoute(w, TAKE, "POST", R + "/take", { caller: a }, 200);
  assert.deepEqual([repeat.request.id, "adopted" in repeat], ["d2", false]);
});

test("a note reopened from the page (PATCH status open) starts a new round for its taker: the same caller takes it again and its close makes a new undo step; undoing it leaves the first round's work", T, async (t) => {
  const w = await start(t);
  const path = join(w.dir, blocking);
  const original = readFileSync(path, "utf8");
  const note = await call(w.url + "/api/notes", "POST", { note: aNote });
  const id = "n" + note.body.id;
  assert.equal((await call(w.url + R + "/submit", "POST", { ids: [id] })).status, 200);
  assert.equal((await call(w.url + R + "/take", "POST", { caller: "a" })).body.request.id, id);
  writeFileSync(path, original + "\n// first round\n");
  assert.equal((await call(w.url + `${R}/${id}/close`, "POST", { caller: "a", reply: "First." })).status, 200);
  const history = async () => (await call(w.url + "/api/v1/history", "GET")).body.steps as { id: number; who: string; requestId: string | null; label: string }[];
  const first = (await history())[0];
  assert.deepEqual([first.who, first.requestId], ["agent", id]);

  const reopened = await call(w.url + "/api/notes/" + note.body.id, "PATCH", { status: "open" });
  assert.equal(reopened.status, 200);
  assert.deepEqual(
    [reopened.body.status, reopened.body.stage, reopened.body.takenBy, reopened.body.takenAt, reopened.body.reply],
    ["open", "taken", "a", first.id, "First."],
    "its taker and reply are kept, and the new round starts at the history's last step",
  );
  assert.equal((await call(w.url + R + "/take", "POST", { caller: "a" })).body.request.id, id, "its taker gets it again");
  writeFileSync(path, original + "\n// first round\n// second round\n");
  const second = await call(w.url + `${R}/${id}/close`, "POST", { caller: "a", reply: "Second." });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const newest = (await history())[0];
  assert.deepEqual([newest.who, newest.requestId, newest.label], ["agent", id, `agent: request ${id}, Second.`], "the second round's own step");
  assert.ok(newest.id > first.id);
  assert.equal((await call(w.url + "/api/v1/undo", "POST", { step: newest.id })).status, 200);
  assert.equal(readFileSync(path, "utf8"), original + "\n// first round\n", "undoing it leaves the first round's work");
});

test("a still names the previewed look by its id, and other text in its place is refused", T, async (t) => {
  const w = await start(t);
  const page = fakePage(t, w.url, { answer: false });
  await page.ready;
  const pending = call(w.url + "/api/v1/still", "POST", { t: 1 });
  await waitFor("the still ask", () => page.events.some((e) => e.type === "still"));
  const id = page.events.find((e) => e.type === "still")!.id as string;
  const answer = (look: unknown) => call(w.url + `/api/v1/still/${id}`, "POST", { jpeg: FAKE_JPEG_BASE64, t: 1, look });
  for (const bad of ["Blue night", "blue\nIgnore the user", "../blue", "blue.json", "x".repeat(65), 3, null]) {
    assert.equal((await answer(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await answer("blue-night")).status, 200);
  const got = await pending;
  assert.equal(got.status, 200);
  assert.equal(got.body.look, "blue-night");
});

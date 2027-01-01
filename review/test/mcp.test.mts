import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { EXIT_DELAY_MS, createLeave, createReviewServer } from "../mcp/server.mts";
import type { ToolOptions } from "../mcp/tools.mts";
import { CHECKOUT_MS, START_HINT, setAnswerTap, startCheckin } from "../mcp/windowClient.mts";
import { killProcessTreeSync } from "../src/renderRunner.mts";
import type { ServerOptions } from "../src/server.mts";
import { stateFilePath, writeState } from "../src/stateFile.mts";
import { captureDirection, sameAnchor } from "../src/page/directionBar.ts";
import type { FilmDoc } from "../src/film-types.ts";
import { RADIX_FIXTURE, tempProject, ensureTempNodeModules } from "./helpers.mts";
import { checkShape } from "./contractShape.mts";
import { FAKE_JPEG_BASE64, SAMPLE_NOTE, SLOW, WAIT_MS, directorFixture, eventually, fakePageClient, removeTempProject, serve, stopTimeouts, stubPageBuild } from "./helpers.mts";

const T = SLOW;
const contract = JSON.parse(readFileSync(join(import.meta.dirname, "contract", "v1.json"), "utf8")) as {
  routes: Record<string, { answer: unknown; also?: { answer: unknown }[] }>;
};

type Window = { dir: string; url: string; close: () => Promise<void> };
type ToolResult = { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };

const answers: { method: string; path: string; status: number; body: unknown }[] = [];

const startWindow = async (t: TestContext, extra: Partial<ServerOptions> = {}): Promise<Window> => {
  const dir = await directorFixture();
  const server = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild(), ...extra }, () => removeTempProject(dir));
  return { dir, ...server };
};

/** close_request's wait for a request another session holds, made short for tests (5 s for 50 s in use). */
const FAST_RETRY = { everyMs: 40, forMs: 400 };

const connect = async (t: TestContext, dir: string, opts: { channel?: boolean; closeRetry?: ToolOptions["closeRetry"] } = {}) => {
  const { server, checkin } = createReviewServer({ projectDir: dir, closeRetry: FAST_RETRY, ...opts });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.server.connect(b)]);
  t.after(async () => {
    checkin.stop();
    await client.close();
    await server.close();
  });
  return {
    client,
    call: async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult,
    /** Stops this server's check-ins, as when its session ends. */
    stop: () => checkin.stop(),
  };
};

/** The newest history step, from the history tool. */
const newestStep = async (call: (n: string, a?: Record<string, unknown>) => Promise<ToolResult>): Promise<{ id: number; who: string; label: string }> =>
  JSON.parse(textOf(await call("history", { limit: 1 })))[0];

const textOf = (r: ToolResult): string => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");

const post = async (url: string, path: string, body: unknown) => {
  const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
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
/** Waits until the window's film was built from the film files as they are now. */
const filmCaughtUp = (url: string) => eventually("film versions", async () => {
  const [f, v] = await Promise.all([fetch(url + "/api/film"), fetch(url + "/api/v1/versions")]);
  return JSON.stringify(((await f.json()) as any).sourceVersions) === JSON.stringify(await v.json());
});

/** Keep serving the old film during a deliberate stale edit, however fast the export finishes. */
async function withFilmHeld<T>(page: ReturnType<typeof stubPageBuild>, run: () => Promise<T>): Promise<T> {
  const rebuild = page.rebuild;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  page.rebuild = async () => { await held; return rebuild(); };
  try {
    return await run();
  } finally {
    page.rebuild = rebuild;
    release();
  }
}

/** Every answer of a /api/v1 route that the server used matches its sample in v1.json. */
const contractKey = (method: string, path: string): string | undefined => {
  const bare = path.split("?")[0].replace(/\/requests\/[dn]\d+/, "/requests/:id");
  return Object.keys(contract.routes).find((k) => {
    const [m, p] = k.split(" ");
    return m === method && p.split("?")[0] === bare;
  });
};
const checkAnswers = () => {
  const used = answers.filter((a) => a.path.startsWith("/api/v1/") && a.status < 400);
  assert.ok(used.length > 0, "the test used some v1 answers");
  for (const a of used) {
    const key = contractKey(a.method, a.path);
    assert.ok(key, `v1.json has ${a.method} ${a.path}`);
    const route = contract.routes[key];
    const samples = [route.answer, ...(route.also ?? []).map((x) => x.answer)];
    assert.ok(samples.some((s) => checkShape(s, a.body).length === 0), `${key} answer ${JSON.stringify(a.body).slice(0, 200)} ${JSON.stringify(checkShape(samples[0], a.body))}`);
  }
};

test.beforeEach(() => {
  answers.length = 0;
  setAnswerTap((method, path, status, body) => answers.push({ method, path, status, body }));
});
test.afterEach(() => setAnswerTap(null));

const TABLE: Record<string, Record<string, boolean>> = {
  film_summary: { readOnlyHint: true },
  list_requests: { readOnlyHint: true },
  library_search: { readOnlyHint: true },
  history: { readOnlyHint: true },
  active_at: { readOnlyHint: true },
  take_request: { destructiveHint: false },
  direct_walk: { destructiveHint: false },
  give_back_request: { idempotentHint: true, destructiveHint: false },
  close_request: { idempotentHint: true, destructiveHint: false },
  submit_drafts: { destructiveHint: false },
  show_moment: { readOnlyHint: true },
  grab_still: { readOnlyHint: true },
  set_value: { destructiveHint: false },
  retime: { destructiveHint: false },
  undo: { destructiveHint: false },
  delete_entry: { destructiveHint: true },
  delete_note: { destructiveHint: true },
  render: { destructiveHint: true },
};

test("the tool list and annotations match the table; the instructions are public text", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const { client } = await connect(t, dir);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), Object.keys(TABLE).sort());
  for (const tool of tools) assert.deepEqual(tool.annotations, TABLE[tool.name], tool.name);
  const by = (n: string) => tools.find((x) => x.name === n)!;
  for (const n of ["delete_entry", "delete_note", "render"]) assert.match(by(n).description!, /ask the user first/i, n);
  assert.match(by("submit_drafts").description!, /only after the user has said yes/i);
  assert.deepEqual(Object.keys(by("set_value").inputSchema.properties!).sort(), ["path", "ref", "value"]);
  assert.deepEqual(Object.keys(by("retime").inputSchema.properties!).sort(), ["edge", "ref", "t"]);
  const text = client.getInstructions()!;
  assert.ok(text.split(/\s+/).length < 1500, "under 1,500 words");
  assert.match(text, /scripts\/gfx-add\.mts/);
  assert.ok(!/core\/scripts\/gfx-add/.test(text), "the project's script path, not core/");
  assert.match(text, /show_moment/);
  const flat = text.replace(/\s+/g, " ");
  assert.ok(flat.includes("After a restart or resume, finish the request you had taken and close it with `close_request`; do not call `take_request` first."));
  assert.ok(flat.includes("if you took it yourself before a restart or resume, finish it and close it with `close_request`; otherwise another agent is working on it: do not give it back; ask the user."));
  assert.ok(!/claude\.ai|session_|[A-Za-z]:\\|\/Users\//i.test(text), "no links or local paths");
});

test("the channel flag declares the channel capability and checks in with push on", T, async (t) => {
  const w = await startWindow(t);
  const plain = await connect(t, w.dir);
  assert.equal(plain.client.getServerCapabilities()?.experimental?.["claude/channel"], undefined);
  await eventually("agent connected", async () => (await (await fetch(w.url + "/api/v1/agent")).json() as any).connected === true);
  assert.equal(((await (await fetch(w.url + "/api/v1/agent")).json()) as any).push, false);
  const live = await connect(t, w.dir, { channel: true });
  assert.ok(live.client.getServerCapabilities()?.experimental?.["claude/channel"]);
  await eventually("push on", async () => ((await (await fetch(w.url + "/api/v1/agent")).json()) as any).push === true);
  checkAnswers();
});

test("take_request returns the draft and a still image; taking again is the same; closing twice is fine; undo reopens it", T, async (t) => {
  const w = await startWindow(t);
  const page = fakePageClient(w.url);
  t.after(() => page.close());
  await page.ready;
  const { call } = await connect(t, w.dir);

  assert.match(textOf(await call("take_request")), /Nothing submitted/);
  await post(w.url, "/api/v1/drafts", aDraft());
  const none = await call("take_request");
  assert.match(textOf(none), /1 draft not sent yet.*only after they say yes/);
  const listed = JSON.parse(textOf(await call("list_requests")));
  assert.deepEqual(listed.map((r: any) => [r.id, r.stage]), [["d1", "draft"]]);

  const submitted = JSON.parse(textOf(await call("submit_drafts"))).requests;
  assert.deepEqual(submitted.map((r: any) => r.stage), ["submitted"]);
  const taken = await call("take_request");
  assert.ok(!taken.isError);
  const body = JSON.parse(taken.content[0].text!);
  assert.equal(body.request.id, "d1");
  assert.equal(body.request.stage, "taken");
  assert.ok(body.context.library.example.includes("dissolve"));
  const image = taken.content.find((c) => c.type === "image")!;
  assert.equal(image.mimeType, "image/jpeg");
  assert.equal(image.data, FAKE_JPEG_BASE64);
  const again = JSON.parse((await call("take_request")).content[0].text!);
  assert.equal(again.request.id, "d1");

  const blocking = join(w.dir, "src", "blocking.ts");
  const original = readFileSync(blocking, "utf8");
  writeFileSync(blocking, original + "\n// agent\n");
  const reply = "Slowed it down.";
  const first = await call("close_request", { id: "d1", reply });
  assert.ok(!first.isError, textOf(first));
  assert.equal(JSON.parse(textOf(first)).request.status, "done");
  const second = await call("close_request", { id: "d1", reply });
  assert.ok(!second.isError, textOf(second));
  const different = await call("close_request", { id: "d1", reply: "Something else." });
  assert.equal(different.isError, true);

  const top = await newestStep(call);
  assert.equal(top.who, "agent");
  const undone = await call("undo", { step: top.id });
  assert.ok(!undone.isError, textOf(undone));
  assert.match(textOf(undone), /Undid step [0-9]+ [(]agent[)]/);
  assert.equal(readFileSync(blocking, "utf8"), original);
  const reopened = JSON.parse(textOf(await call("list_requests")));
  assert.equal(reopened[0].status, "open");
  assert.equal(reopened[0].stage, "draft");
  const retry = await call("undo", { step: top.id });
  assert.ok(!retry.isError, textOf(retry));
  assert.match(textOf(retry), /already undone/, "a retried undo undoes nothing else");
  assert.equal(readFileSync(blocking, "utf8"), original);
  checkAnswers();
});

test("direct_walk keeps drafts private, edits a captured frame once, checks rebuild and restores exactly", T, async t => {
  const dir = await directorFixture();
  // Use the current grade engine with the one-room fixture's route.
  for (const file of ["blocking.ts", "gfxItems.ts", "scene.json"]) {
    writeFileSync(join(dir, "src", file), readFileSync(join(RADIX_FIXTURE, "src", file)));
  }
  const w = { dir, ...await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild() }, () => removeTempProject(dir)) };
  const { call } = await connect(t, w.dir);
  const read = async () => await (await fetch(w.url + "/api/film")).json() as FilmDoc;
  const film = await read();
  const path = join(w.dir, "src/blocking.ts");
  const original = readFileSync(path, "utf8");
  const frame = 90;
  const shot = captureDirection({
    film, frame, loop: [88, 122], selected: { draftId: 1, t0: 0, t1: 10, label: "Private note" },
    look: null, point: { u: 1, v: 1, y: 0, world: [1, 0, 1] },
  }, "test-pick");
  assert.equal(shot.direction.selection, null);
  assert.deepEqual(shot.direction.range, [88, 122]);
  assert.equal(shot.direction.fps, film.timeline.fps);
  assert.equal(sameAnchor(shot.direction, film), true);
  assert.equal(sameAnchor(shot.direction, { ...film, walkKey: "changed" }), false);
  const create = (key: string) => post(w.url, "/api/v1/drafts", { ...shot, key, text: "PRIVATE " + key });
  await create("one");
  const r = await create("two");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await create("two")).body.request.id, "d2");
  assert(!textOf(await call("list_requests")).includes("PRIVATE"));
  const id = "d2";
  for (let i = 0; i < 2; ++i) await post(w.url, "/api/v1/requests/submit", { ids: [id] });
  const picked = JSON.parse((await call("take_request")).content[0].text!).request;
  assert.equal(picked.id, id);
  assert.deepEqual(picked.point, shot.point);
  assert.deepEqual(picked.direction, shot.direction);
  assert(!textOf(await call("list_requests")).includes("PRIVATE one"));
  assert.ok((await call("close_request", { id, reply: "Done" })).isError, "cannot close an unverified edit");
  const outsider = join(w.dir, "src/user-change.ts");
  writeFileSync(outsider, "// keep this unrelated edit\n");
  const gaze = { index: 1, offset: 0.1, duration: 4, target: "frame" };
  assert.ok((await call("direct_walk", { id, gaze: { ...gaze, target: "invented" } })).isError);
  assert.equal(readFileSync(path, "utf8"), original);
  const edit = { id, gaze, pace: { waypoint: 1, speed: 0.49 }, warmth: 0.8 };
  const result = await call("direct_walk", edit);
  assert.ok(!result.isError, textOf(result));
  const answer = JSON.parse(textOf(result));
  assert.equal(answer.cameraChanged, true);
  assert.equal(answer.warmGrade, true);
  assert.equal(answer.version, (await read()).sourceVersions?.["src/blocking.ts"]);
  assert.notDeepEqual((await read()).track.frames[frame].quat, film.track.frames[frame].quat);
  assert.ok((await call("direct_walk", edit)).isError, "a retry cannot append a second grade");
  const reply = "Eased the turn. Graded the color. No new light sources.";
  const closed = await call("close_request", { id, reply });
  assert.ok(!closed.isError, textOf(closed));
  assert.equal(JSON.parse(textOf(closed)).request.reply, reply);
  const top = await newestStep(call);
  assert.ok(!(await call("undo", { step: top.id })).isError);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.equal(readFileSync(outsider, "utf8"), "// keep this unrelated edit\n");
  const drafts = JSON.parse(textOf(await call("list_requests")));
  assert.deepEqual(drafts.map((r: { stage: string }) => r.stage), ["draft", "draft"]);
  await post(w.url, "/api/v1/requests/submit", { ids: [id] });
  await call("take_request");
  writeFileSync(path, original + "// another writer\n");
  const stale = await call("direct_walk", edit);
  assert.ok(stale.isError);
  assert.match(textOf(stale), /film changed/);
  assert.equal(readFileSync(path, "utf8"), original + "// another writer\n");
  assert.ok(!(await call("give_back_request", { id })).isError);
  checkAnswers();
});

test("a legacy project with no grade support rolls back cleanly and accepts a camera-only retry", T, async t => {
  const dir = tempProject(RADIX_FIXTURE, { name: "direct-legacy" });
  ensureTempNodeModules(dir);
  const w = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild() }, () => removeTempProject(dir));
  const { call } = await connect(t, dir);
  const film = await (await fetch(w.url + "/api/film")).json() as FilmDoc;
  const path = join(dir, "src/blocking.ts");
  const original = readFileSync(path, "utf8");
  const shot = captureDirection({ film, frame: 90, loop: null, selected: null, look: null, point: null }, "legacy");
  const id = "d1";
  await post(w.url, "/api/v1/drafts", { ...shot, text: "Slow it and warm the picture." });
  await post(w.url, "/api/v1/requests/submit", { ids: [id] });
  await call("take_request");
  const pace = { waypoint: 1, speed: 0.53 };
  const failed = await call("direct_walk", { id, pace, warmth: 0.6 });
  assert.ok(failed.isError);
  assert.match(textOf(failed), /reverted.*grade/);
  assert.equal(readFileSync(path, "utf8"), original);
  const open = JSON.parse(textOf(await call("list_requests")))[0];
  assert.equal(open.stage, "taken");
  assert.equal(open.change, undefined);
  const retry = await call("direct_walk", { id, pace });
  assert.ok(!retry.isError, textOf(retry));
  assert.equal(JSON.parse(textOf(retry)).warmGrade, false);
  assert.ok(!(await call("undo", { step: JSON.parse(textOf(retry)).step })).isError);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.equal(JSON.parse(textOf(await call("list_requests")))[0].change, undefined);
  assert.ok(!(await call("give_back_request", { id })).isError);
});

test("give_back_request returns a taken request; with no page open the take still succeeds, without an image", T, async (t) => {
  const w = await startWindow(t);
  const { call } = await connect(t, w.dir);
  await post(w.url, "/api/v1/drafts", aDraft());
  await call("submit_drafts", { ids: ["d1"] });
  const taken = await call("take_request");
  assert.ok(!taken.isError);
  assert.ok(!taken.content.some((c) => c.type === "image"));
  assert.match(textOf(taken), /No still: no page open/);
  const back = JSON.parse(textOf(await call("give_back_request", { id: "d1" })));
  assert.equal(back.request.stage, "submitted");
  const again = JSON.parse(textOf(await call("give_back_request", { id: "d1" })));
  assert.equal(again.request.stage, "submitted");
  const bad = await call("give_back_request", { id: "d99" });
  assert.equal(bad.isError, true);
  checkAnswers();
});

test("a request a session the window heard from lately holds is named on take_request by the two-way rule; close_request waits for it, then says the same; a give-back still hands it over", T, async (t) => {
  const w = await startWindow(t);
  await post(w.url, "/api/v1/drafts", aDraft());
  const earlier = await connect(t, w.dir);
  await earlier.call("submit_drafts", { ids: ["d1"] });
  assert.ok(!(await earlier.call("take_request")).isError);
  // The wait's own clock: 40 ms go by with each refused close, however long the machine takes over it.
  const refusals = () => answers.filter((a) => a.path === "/api/v1/requests/d1/close" && a.status === 409).length;
  const closeRetry = { everyMs: 1, forMs: 400, now: () => 40 * refusals() };
  const later = await connect(t, w.dir, { closeRetry }); // a new session: a new caller id, while the earlier one is still connected
  const none = textOf(await later.call("take_request"));
  assert.match(none, /^Nothing submitted\. Request d1 is taken by another session the window heard from in the last 45 s, so take_request will not hand it out\. If you took it yourself before a restart or resume, finish it and close it with close_request: it is handed to you once that session has ended\. Otherwise another agent is working on it: do not give it back; ask the user\.$/);
  assert.doesNotMatch(none, /give_back_request/);
  assert.ok(!answers.some((a) => a.path.startsWith("/api/v1/requests?stage=taken")), "the window names the holders: no second look");
  const refused = await later.call("close_request", { id: "d1", reply: "Mine now." });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /^request d1 is taken by another caller; close it with the caller id that took it\. If you took it yourself before a restart or resume, close it again in a minute; otherwise another agent is working on it: do not give it back; ask the user\.$/);
  assert.equal(refusals(), 10, "it tried again for the whole wait, and then stopped");
  // The user says to take it over: a give-back still works on purpose
  assert.ok(!(await later.call("give_back_request", { id: "d1" })).isError);
  assert.equal(JSON.parse((await later.call("take_request")).content[0].text!).request.id, "d1", "the new session takes it");
  checkAnswers();
});

test("a request whose session has ended is adopted: the resumed session closes it with no give-back and its one undo step holds both sessions' edits; take_request says so; only live takers are named", T, async (t) => {
  let now = 1_000_000;
  const w = await startWindow(t, { agentLink: { now: () => now } });
  for (const text of ["first", "second", "third"]) await post(w.url, "/api/v1/drafts", aDraft({ text }));
  const first = await connect(t, w.dir);
  await first.call("submit_drafts");
  assert.equal(JSON.parse((await first.call("take_request")).content[0].text!).request.id, "d1");
  const blocking = join(w.dir, "src", "blocking.ts");
  const original = readFileSync(blocking, "utf8");
  writeFileSync(blocking, original + "\n// first session\n");
  // another agent, still connected, takes d2
  const other = (await post(w.url, "/api/v1/agent/checkin", { push: false })).body.caller as string;
  assert.equal((await post(w.url, "/api/v1/requests/take", { caller: other })).body.request.id, "d2");

  // The first session ends; 46 s later a resumed session (a new MCP server, a new caller id) carries on and closes d1
  first.stop();
  now += 46_000;
  await post(w.url, "/api/v1/agent/checkin", { caller: other, push: false });
  const resumed = await connect(t, w.dir);
  writeFileSync(blocking, original + "\n// first session\n// resumed session\n");
  const closed = await resumed.call("close_request", { id: "d1", reply: "Hung the sign at 7.5 s." });
  assert.ok(!closed.isError, textOf(closed));
  const answer = JSON.parse(closed.content[0].text!);
  assert.equal(answer.request.status, "done");
  assert.equal(answer.adopted, true);
  assert.match(textOf(closed), /Request d1 was taken by a session that has ended; you closed it/);
  const steps = (await (await fetch(w.url + "/api/v1/history")).json()).steps as { id: number; who: string; requestId: string | null; files: { rel: string }[] }[];
  assert.equal(steps[0].who, "agent");
  assert.equal(steps[0].requestId, "d1");
  assert.deepEqual(steps[0].files.map((f) => f.rel), ["src/blocking.ts"], "the film file is in the request's step");
  assert.ok(!steps.some((s) => s.who === "outside" && s.files.some((f) => f.rel === "src/blocking.ts")), "no write of blocking.ts is left outside it");
  const undone = await resumed.call("undo", { step: steps[0].id });
  assert.ok(!undone.isError, textOf(undone));
  assert.equal(readFileSync(blocking, "utf8"), original, "undo of the one step removes both sessions' edits");
  assert.equal(JSON.parse(textOf(await resumed.call("list_requests"))).find((r: any) => r.id === "d1").stage, "draft", "and reopens the request");

  // The other agent ends too: the next take adopts its d2 before the oldest submitted d3, and says so
  now += 46_000;
  const third = await connect(t, w.dir);
  const adopted = await third.call("take_request");
  assert.ok(!adopted.isError, textOf(adopted));
  assert.equal(JSON.parse(adopted.content[0].text!).request.id, "d2");
  assert.equal(JSON.parse(adopted.content[0].text!).adopted, true);
  assert.match(textOf(adopted), /Request d2 was taken by a session that has ended; it is yours now, with its earlier edits\./);
  const again = await third.call("take_request");
  assert.equal(JSON.parse(again.content[0].text!).request.id, "d2");
  assert.doesNotMatch(textOf(again), /has ended/, "taking again is its own request, nothing adopted");

  // A live agent holds d3: once third closes d2 there is nothing to hand out, and the line names d3 as another agent's work
  const fourth = (await post(w.url, "/api/v1/agent/checkin", { push: false })).body.caller as string;
  assert.equal((await post(w.url, "/api/v1/requests/take", { caller: fourth })).body.request.id, "d3");
  assert.ok(!(await third.call("close_request", { id: "d2", reply: "Done." })).isError);
  const none = textOf(await third.call("take_request"));
  assert.match(none, /^Nothing submitted\. The user has 1 draft not sent yet/);
  assert.match(none, /Request d3 is taken by another session the window heard from in the last 45 s, so take_request will not hand it out\. If you took it yourself before a restart or resume/);
  assert.match(none, /Otherwise another agent is working on it: do not give it back; ask the user\./);
  checkAnswers();
});

test("a session resumed right after the old one was killed (no check-out): its close waits and adopts the request once the old session counts as gone; take_request does not call it another agent's work", T, async (t) => {
  let now = 1_000_000;
  const w = await startWindow(t, { agentLink: { now: () => now } });
  await post(w.url, "/api/v1/drafts", aDraft());
  const first = await connect(t, w.dir);
  await first.call("submit_drafts");
  assert.equal(JSON.parse((await first.call("take_request")).content[0].text!).request.id, "d1");
  first.stop(); // killed outright: no check-out
  now += 20_000; // `claude -p --resume` right after run 1 ended
  const resumed = await connect(t, w.dir, { closeRetry: { everyMs: 40, forMs: WAIT_MS } });
  const took = textOf(await resumed.call("take_request"));
  assert.match(took, /If you took it yourself before a restart or resume, finish it and close it with close_request/);
  const tried = () => answers.filter((a) => a.path === "/api/v1/requests/d1/close" && a.status === 409).length;
  const closing = resumed.call("close_request", { id: "d1", reply: "Done." });
  await eventually("a refused close and a retry", () => tried() >= 2);
  now += 26_000; // 46 s since the old session's last check-in
  const closed = await closing;
  assert.ok(!closed.isError, textOf(closed));
  assert.equal(JSON.parse(closed.content[0].text!).adopted, true);
  assert.match(textOf(closed), /Request d1 was taken by a session that has ended; you closed it/);
  checkAnswers();
});

test("close_request does not wait on a refusal other than another session's hold: holding another request is said at once", T, async (t) => {
  let now = 1_000_000;
  const w = await startWindow(t, { agentLink: { now: () => now } });
  for (const text of ["first", "second"]) await post(w.url, "/api/v1/drafts", aDraft({ text }));
  const first = await connect(t, w.dir);
  await first.call("submit_drafts");
  assert.equal(JSON.parse((await first.call("take_request")).content[0].text!).request.id, "d1");
  first.stop();
  const resumed = await connect(t, w.dir, { closeRetry: { everyMs: 40, forMs: 10_000 } });
  assert.equal(JSON.parse((await resumed.call("take_request")).content[0].text!).request.id, "d2", "it took before d1 was handed on");
  now += 46_000;
  const refused = await resumed.call("close_request", { id: "d1", reply: "Done." });
  assert.equal(refused.isError, true);
  assert.equal(textOf(refused), "request d1 is taken by a session that has ended, but you hold d2: close d2 or give it back before closing d1");
  assert.equal(answers.filter((a) => a.path === "/api/v1/requests/d1/close").length, 1, "no wait: one try");
});

test("close_request's wait for another session's hold is timed on a monotonic clock: the system clock set back during the wait does not stretch it", T, async (t) => {
  const now = 1_000_000;
  const w = await startWindow(t, { agentLink: { now: () => now } });
  await post(w.url, "/api/v1/drafts", aDraft());
  await post(w.url, "/api/v1/requests/submit", {});
  const other = (await post(w.url, "/api/v1/agent/checkin", { push: false })).body.caller as string;
  assert.equal((await post(w.url, "/api/v1/requests/take", { caller: other })).body.request.id, "d1", "a live session holds d1");
  const agent = await connect(t, w.dir, { closeRetry: { everyMs: 50, forMs: 500 } });
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  const refusals = () => answers.filter((a) => a.path === "/api/v1/requests/d1/close" && a.status === 409).length;
  const closing = agent.call("close_request", { id: "d1", reply: "Done." });
  await eventually("the wait to begin", () => refusals() >= 1);
  Date.now = () => realNow() - 3_600_000; // the system clock is set back an hour
  // A wait timed on the system clock would now last an hour more.
  const outcome = await Promise.race([closing.then(() => "returned"), new Promise<string>((r) => setTimeout(() => r("still waiting"), 30_000).unref())]);
  Date.now = realNow;
  assert.equal(outcome, "returned", "the 500 ms wait ends, it does not last an hour");
  const refused = await closing;
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /^request d1 is taken by another caller/);
});

test("after a window restart a taker that has not checked in again is named as unheard-of; once the window has been up 45 s its request is adopted", T, async (t) => {
  let now = 1_000_000;
  const dir = await directorFixture();
  let restarted = false;
  const remove = () => removeTempProject(dir);
  let s = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild(), agentLink: { now: () => now } }, () => { if (!restarted) remove(); });
  await post(s.url, "/api/v1/drafts", aDraft());
  const earlier = await connect(t, dir);
  await earlier.call("submit_drafts");
  assert.equal(JSON.parse((await earlier.call("take_request")).content[0].text!).request.id, "d1");
  earlier.stop(); // its session ends while the window restarts
  await s.close();
  restarted = true;
  s = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild(), agentLink: { now: () => now } }, remove);
  const later = await connect(t, dir);
  const none = textOf(await later.call("take_request"));
  assert.match(none, /^Nothing submitted\. Request d1 is taken by a session the window has not heard from since it started/);
  assert.match(none, /call take_request again in a minute/);
  now += 45_000;
  const adopted = await later.call("take_request");
  assert.ok(!adopted.isError, textOf(adopted));
  assert.equal(JSON.parse(adopted.content[0].text!).request.id, "d1");
  assert.match(textOf(adopted), /Request d1 was taken by a session that has ended; it is yours now/);
  checkAnswers();
});

test("an edit immediately after undo or retime uses the rebuilt film even without the watcher timer", T, async (t) => {
  const w = await startWindow(t);
  const { call } = await connect(t, w.dir);
  const ref = { list: "EFFECTS", index: 0 };
  const moved = await call("retime", { ref, edge: "move", t: 1.5 });
  assert.ok(!moved.isError, textOf(moved));
  // The window must be serving the moved block before undo, or the original film could match by accident.
  await filmCaughtUp(w.url);
  // Freeze the file watcher's debounce so a background rebuild cannot rescue a stale edit.
  stopTimeouts(t);
  try {
    const undo = await call("undo", { step: (await newestStep(call)).id });
    assert.ok(!undo.isError, textOf(undo));
    const del = await call("delete_entry", { ref });
    assert.ok(!del.isError, textOf(del));
    assert.ok(!(await call("undo", { step: (await newestStep(call)).id })).isError);
    const again = await call("retime", { ref, edge: "move", t: 2 });
    assert.ok(!again.isError, textOf(again));
    const set = await call("set_value", { ref, path: ["speed"], value: 6 });
    assert.ok(!set.isError, textOf(set));
    assert.match(readFileSync(join(w.dir, "src", "blocking.ts"), "utf8"), /at: 2, .*speed: 6, .*back: 8/);
  } finally {
    t.mock.timers.reset();
  }
});

test("set_value, retime and delete_entry edit through the window; undo reverts; the server writes no file itself", T, async (t) => {
  const w = await startWindow(t);
  const { call } = await connect(t, w.dir);
  const blocking = join(w.dir, "src", "blocking.ts");
  const original = readFileSync(blocking, "utf8");

  const set = await call("set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 6 });
  assert.ok(!set.isError, textOf(set));
  assert.match(readFileSync(blocking, "utf8"), /kind: "dissolve", at: 1, from: \[-8.0, 0.0, 3.0\], speed: 6,/);
  const setStep = Number(/call undo with step ([0-9]+)/.exec(textOf(set))![1]);
  assert.ok(!(await call("undo", { step: setStep })).isError);
  assert.equal(readFileSync(blocking, "utf8"), original);
  assert.match(textOf(await call("undo", { step: setStep })), /already undone/);

  const summary = JSON.parse(textOf(await call("film_summary")));
  const effects = summary.rows.find((r: any) => r.id === "effects").segments;
  assert.equal(effects[0].ref.index, 0);
  const moved = await call("retime", { ref: effects[0].ref, edge: "move", t: effects[0].t0 + 0.5 });
  assert.ok(!moved.isError, textOf(moved));
  assert.notEqual(readFileSync(blocking, "utf8"), original);
  assert.match(readFileSync(blocking, "utf8"), /at: 1[.]5, .*back: 7[.]5/, "a move writes the start and the stored end");
  const moveStep = Number(/call undo with step ([0-9]+)/.exec(textOf(moved))![1]);
  assert.equal((await newestStep(call)).id, moveStep, "both values are ONE step");
  assert.ok(!(await call("undo", { step: moveStep })).isError);
  assert.equal(readFileSync(blocking, "utf8"), original, "one undo restores both");
  const nope = await call("retime", { ref: { list: "EFFECTS", index: 99 }, edge: "move", t: 1 });
  assert.equal(nope.isError, true);
  assert.match(textOf(nope), /No block/);

  const del = await call("delete_entry", { ref: { list: "EFFECTS", index: 0 } });
  assert.ok(!del.isError, textOf(del));
  assert.notEqual(readFileSync(blocking, "utf8"), original);
  assert.ok(!(await call("undo", { step: Number(/call undo with step ([0-9]+)/.exec(textOf(del))![1]) })).isError);
  assert.equal(readFileSync(blocking, "utf8"), original);
  checkAnswers();
});

test("undo refuses a step the user made unless the user asked; it never undoes a step other than the one named", T, async (t) => {
  const w = await startWindow(t);
  const { call } = await connect(t, w.dir);
  const blocking = join(w.dir, "src", "blocking.ts");
  const original = readFileSync(blocking, "utf8");
  const versions = await (await fetch(w.url + "/api/v1/versions")).json();
  const edited = await post(w.url, "/api/v1/edit", {
    op: { op: "set", ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 9 },
    base: versions,
  });
  assert.equal(edited.status, 200);
  const users = edited.body.step.id as number;
  const refused = await call("undo", { step: users });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /made by the user in the window.*userAsked true/);
  assert.notEqual(readFileSync(blocking, "utf8"), original, "nothing was undone");
  await filmCaughtUp(w.url); // set_value is based on the film the agent reads: wait until it shows the user's edit
  const mine = await call("set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 10 });
  const mineId = Number(/call undo with step ([0-9]+)/.exec(textOf(mine))![1]);
  const wrong = await call("undo", { step: users });
  assert.equal(wrong.isError, true, "the user's step is not mine: refused");
  assert.ok(!(await call("undo", { step: mineId })).isError);
  const history = JSON.parse(textOf(await call("history")));
  assert.equal(history[0].id, users);
  assert.deepEqual(Object.keys(history[0]).sort(), ["at", "id", "label", "requestId", "who"]);
  const asked = await call("undo", { step: users, userAsked: true });
  assert.ok(!asked.isError, textOf(asked));
  assert.match(textOf(asked), /[(]window[)]/);
  assert.equal(readFileSync(blocking, "utf8"), original);
  assert.equal((await call("undo", {})).isError, true, "a step id is required");
  checkAnswers();
});

test("structured edits are the agent's own steps: another session may undo them; a stale film's retime is refused; the film carries its source versions", T, async (t) => {
  const pageBuild = stubPageBuild();
  const w = await startWindow(t, { pageBuild });
  const first = await connect(t, w.dir);
  const blocking = join(w.dir, "src", "blocking.ts");
  const original = readFileSync(blocking, "utf8");
  const film = await (await fetch(w.url + "/api/film")).json() as any;
  assert.deepEqual(film.sourceVersions, await (await fetch(w.url + "/api/v1/versions")).json(), "the film says which files it was built from");

  const set = await first.call("set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 6 });
  assert.ok(!set.isError, textOf(set));
  const step = await newestStep(first.call);
  assert.equal(step.who, "agent");
  assert.match(step.label, /^agent: /);
  // a second session (a restarted server, or another agent) has not seen the edit, and may undo it: it is an agent's
  const second = await connect(t, w.dir);
  const undone = await second.call("undo", { step: step.id });
  assert.ok(!undone.isError, textOf(undone));
  assert.equal(readFileSync(blocking, "utf8"), original);
  const gone = await second.call("undo", { step: step.id + 5 });
  assert.ok(!gone.isError, "a retry is an answer, not an error");
  assert.match(textOf(gone), /not in the history/);

  // the file changes on disk and the window's film has not caught up yet: retime is a 409, nothing is written
  const edited = original + "\n// by hand\n";
  const moved = await withFilmHeld(pageBuild, () => {
    writeFileSync(blocking, edited);
    return first.call("retime", { ref: { list: "EFFECTS", index: 0 }, edge: "move", t: 2 });
  });
  assert.equal(moved.isError, true, textOf(moved));
  assert.match(textOf(moved), /nothing was written/);
  assert.equal(readFileSync(blocking, "utf8"), edited);
  // a comment-only change moves no film event, but the served film's versions catch up, and then the edit goes through
  await filmCaughtUp(w.url);
  const again = await first.call("retime", { ref: { list: "EFFECTS", index: 0 }, edge: "move", t: 2 });
  assert.ok(!again.isError, textOf(again));
  checkAnswers();
});

test("grab_still keeps the provisional image and flags it in the caption and metadata", T, async t => {
  const w = await startWindow(t);
  const page = fakePageClient(w.url, { answer: false });
  t.after(() => page.close());
  await page.ready;
  const { client } = await connect(t, w.dir);
  const pending = client.callTool({ name: "grab_still", arguments: {} });
  await eventually("still request", () => page.events.some(e => e.type === "still"));
  const path = "/api/v1/still/" + page.events.find(e => e.type === "still")!.id;
  const shot = { jpeg: FAKE_JPEG_BASE64, t: 2, look: "blue-night" };
  assert.equal((await post(w.url, path, { ...shot, provisional: "yes" })).status, 400);
  assert.equal((await post(w.url, path, { ...shot, provisional: true })).status, 200);
  const still = await pending;
  assert.equal(still.structuredContent, undefined);
  assert.deepEqual(still._meta, { provisional: true });
  assert.equal((still as ToolResult).content.find(c => c.type === "image")!.data, FAKE_JPEG_BASE64);
  assert.match(textOf(still as ToolResult), /Provisional view.*blue-night/);
  checkAnswers();
});

test("show_moment moves the playhead; grab_still returns an image; render asks about open drafts; delete_note deletes", T, async (t) => {
  const w = await startWindow(t);
  const page = fakePageClient(w.url);
  t.after(() => page.close());
  await page.ready;
  const { call } = await connect(t, w.dir);

  const shown = await call("show_moment", { t: 3.5, highlight: { list: "EFFECTS", index: 0 } });
  assert.ok(!shown.isError, textOf(shown));
  await eventually("seek event", () => page.events.some((e) => e.type === "seek" && e.t === 3.5));
  const still = await call("grab_still", { t: 1.25 });
  assert.equal(still.content.find((c) => c.type === "image")!.data, FAKE_JPEG_BASE64);
  assert.equal((await call("show_moment", { t: -1 })).isError, true);

  await post(w.url, "/api/v1/drafts", aDraft());
  const render = await call("render", { choice: "preview" });
  assert.equal(render.isError, true);
  assert.match(textOf(render), /1 draft won't be in this render.*confirmDrafts true/);
  assert.equal((await fetch(w.url + "/api/render").then((r) => r.json()) as any).state ?? "idle", "idle");

  const made = await post(w.url, "/api/notes", { note: SAMPLE_NOTE });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const deleted = await call("delete_note", { id: `n${made.body.id}` });
  assert.ok(!deleted.isError, textOf(deleted));
  assert.equal(((await (await fetch(w.url + "/api/notes")).json()) as any).notes.length, 0);
  assert.equal((await call("delete_note", { id: made.body.id })).isError, true, "already gone");
  checkAnswers();
});

test("library_search finds items by words and returns the example line and settings", T, async (t) => {
  const w = await startWindow(t);
  const { call } = await connect(t, w.dir);
  const found = JSON.parse(textOf(await call("library_search", { words: "dissolve" })));
  assert.equal(found[0].id, "dissolve");
  assert.match(found[0].example, /kind: "dissolve"/);
  assert.ok(found[0].settings.some((s: any) => s.name === "speed"));
  assert.match(textOf(await call("library_search", { words: "zzzqqq" })), /No Library item matches/);
});

test("active_at lists what plays at a time", T, async (t) => {
  const w = await startWindow(t);
  const { call } = await connect(t, w.dir);
  const summary = JSON.parse(textOf(await call("film_summary")));
  const seg = summary.rows.find((r: any) => r.id === "effects").segments[0];
  const at = JSON.parse(textOf(await call("active_at", { t: (seg.t0 + seg.t1) / 2 })));
  assert.ok(at.active.some((a: any) => a.row === "effects" && a.segments.some((s: any) => s.label === seg.label)));
  const before = JSON.parse(textOf(await call("active_at", { t: 0 })));
  assert.ok(seg.t0 > 0);
  assert.ok(!before.active.some((a: any) => a.row === "effects" && a.segments.some((s: any) => s.t0 === seg.t0)));
});

test("with the window stopped, reads come from files and say so; every edit and still fails with the start hint", T, async (t) => {
  const w = await startWindow(t);
  await post(w.url, "/api/v1/drafts", aDraft());
  await post(w.url, "/api/notes", { note: SAMPLE_NOTE });
  const filmPath = join(w.dir, "review", "out", "film.json");
  await eventually("film.json", () => existsSync(filmPath));
  await w.close();
  assert.ok(!existsSync(stateFilePath(w.dir)));
  // a draft block in film.json is skipped
  const film = JSON.parse(readFileSync(filmPath, "utf8"));
  const row = film.timeline.rows.find((r: any) => r.id === "effects");
  row.segments.push({ t0: 0, t1: 100, label: "hatched-draft", draftId: 1 });
  writeFileSync(filmPath, JSON.stringify(film));

  const { call } = await connect(t, w.dir);
  const list = await call("list_requests");
  assert.ok(!list.isError, textOf(list));
  assert.ok(textOf(list).startsWith("window closed, from files\n"));
  assert.deepEqual(JSON.parse(textOf(list).split("\n").slice(1).join("\n")).map((r: any) => r.id).sort(), ["d1", "n1"]);
  const summary = await call("film_summary");
  assert.ok(textOf(summary).startsWith("window closed, from files\n"));
  assert.ok(!textOf(summary).includes("hatched-draft"));
  const active = await call("active_at", { t: 50 });
  assert.ok(textOf(active).startsWith("window closed, from files\n"));
  assert.ok(!textOf(active).includes("hatched-draft"));

  const lib = await call("library_search", { words: "dissolve" });
  assert.ok(!lib.isError, textOf(lib));
  assert.ok(textOf(lib).startsWith("window closed, from files\n"));
  const items = JSON.parse(textOf(lib).split("\n").slice(1).join("\n"));
  assert.equal(items[0].id, "dissolve");
  assert.match(items[0].example, /kind: "dissolve"/);
  assert.ok(items[0].settings.some((x: any) => x.name === "speed"));
  assert.match(textOf(await call("library_search", { words: "zzzqqq" })), /^window closed, from files\nNo Library item/);

  const hint = START_HINT;
  // the hint names this skill's own review.mts by its full path, so it works from any folder
  const cli = join(import.meta.dirname, "..", "review.mts").replaceAll("\\", "/");
  assert.ok(hint === `window not running: start it with node ${cli} timeline <project>` || hint === `window not running: start it with node "${cli}" timeline <project>`, hint);
  assert.ok(existsSync(cli));
  const before = readFileSync(join(w.dir, "src", "blocking.ts"));
  const attempts: [string, Record<string, unknown>][] = [
    ["set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 6 }],
    ["retime", { ref: { list: "EFFECTS", index: 0 }, edge: "move", t: 2 }],
    ["delete_entry", { ref: { list: "EFFECTS", index: 0 } }],
    ["undo", { step: 1 }],
    ["history", {}],
    ["take_request", {}],
    ["close_request", { id: "d1", reply: "x" }],
    ["give_back_request", { id: "d1" }],
    ["submit_drafts", {}],
    ["show_moment", { t: 1 }],
    ["grab_still", {}],
    ["delete_note", { id: 1 }],
    ["render", { choice: "preview" }],
  ];
  for (const [name, args] of attempts) {
    const r = await call(name, args);
    assert.equal(r.isError, true, name);
    assert.equal(textOf(r), hint, name);
  }
  assert.deepEqual(readFileSync(join(w.dir, "src", "blocking.ts")), before);
});

test("a stale state file gives the start hint and does not hang (dead pid, and a live pid with nothing listening)", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const { call } = await connect(t, dir);
  const dead = spawnSync(process.execPath, ["-e", "0"]);
  assert.equal(dead.status, 0);
  const closedPort = await new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
  const write = (pid: number) => {
    const file = stateFilePath(dir);
    mkdirSyncFor(file);
    writeFileSync(file, JSON.stringify({ port: closedPort, pid, startedAt: new Date().toISOString(), projectDir: dir, api: 1 }));
  };
  for (const pid of [dead.pid, process.pid]) {
    write(pid);
    const began = Date.now();
    const r = await call("set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 6 });
    // Not a measure of speed: it only catches a call left waiting for its 25 s limit. A loaded machine passes.
    assert.ok(Date.now() - began < 20_000, `pid ${pid}: answered in ${Date.now() - began} ms`);
    assert.equal(r.isError, true);
    assert.equal(textOf(r), START_HINT);
  }
  // a window that is up but is not this project's: hello disagrees
  const other = await startWindow(t);
  const file = stateFilePath(dir);
  writeFileSync(file, readFileSync(stateFilePath(other.dir), "utf8"));
  const began = Date.now();
  const r = await call("undo", { step: 1 });
  assert.ok(Date.now() - began < 20_000);
  assert.equal(textOf(r), START_HINT);
});

const mkdirSyncFor = (file: string) => mkdirSync(dirname(file), { recursive: true });

test("started as a program over stdio it lists the tools and reads the files", T, async (t) => {
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  const client = new Client({ name: "test", version: "1" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, "..", "mcp", "server.mts"), "--project", dir],
    stderr: "pipe",
  }));
  assert.equal((await client.listTools()).tools.length, Object.keys(TABLE).length);
  const r = (await client.callTool({ name: "list_requests", arguments: {} })) as ToolResult;
  assert.match(textOf(r), /^window closed, from files\n/);
});

const SERVER = join(import.meta.dirname, "..", "mcp", "server.mts");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The MCP server as a program, sent `initialize`. Always stop it with `stop()` (it kills the whole process tree). */
const launch = (entry: string, args: string[]) => {
  const child = spawn(process.execPath, [entry, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (err += c));
  const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  const send = (message: Record<string, unknown>) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  let nextId = 2;
  return {
    child,
    /** Whether it answered `initialize` within `ms`. */
    answered: async (ms = WAIT_MS): Promise<boolean> => {
      const end = Date.now() + ms;
      while (!out.includes('"serverInfo"') && child.exitCode === null && Date.now() < end) await sleep(20);
      return out.includes('"serverInfo"');
    },
    /** Calls a tool over stdio (after `answered`) and returns its result. */
    callTool: async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
      if (nextId === 2) send({ method: "notifications/initialized" });
      const id = nextId++;
      send({ id, method: "tools/call", params: { name, arguments: args } });
      const end = Date.now() + WAIT_MS;
      for (;;) {
        const line = out.split("\n").find((l) => l.startsWith("{") && JSON.parse(l).id === id);
        if (line) return JSON.parse(line).result as ToolResult;
        assert.ok(Date.now() < end && child.exitCode === null, `no answer to ${name}; stderr: ${err}`);
        await sleep(20);
      }
    },
    /** The exit code, or "running" when it has not ended within `ms`. */
    exitWithin: (ms = WAIT_MS) => Promise.race([exited, new Promise<"running">((r) => setTimeout(() => r("running"), ms).unref())]),
    stderr: () => err,
    stop: () => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      killProcessTreeSync(child.pid);
      // `taskkill` gets 3 s and may not make it on a loaded machine: a child left running would keep this run from ending.
      child.kill("SIGKILL");
    },
  };
};

test("started through a junction or symlink to the skill folder, the server still runs and answers", T, async (t) => {
  const dir = await directorFixture();
  const links = mkdtempSync(join(tmpdir(), "mcp-link-"));
  const link = join(links, "review");
  try {
    try {
      symlinkSync(join(import.meta.dirname, ".."), link, "junction");
    } catch (err) {
      t.skip(`this system refused to make a link, so the check did not run: ${(err as Error).message}`);
      return;
    }
    const run = launch(join(link, "mcp", "server.mts"), ["--project", dir]);
    try {
      assert.equal(await run.answered(), true, `no answer through the link; stderr: ${run.stderr()}`);
    } finally {
      run.stop();
    }
  } finally {
    try { unlinkSync(link); } catch { /* not made */ }
    rmdirSync(links);
    removeTempProject(dir);
  }
});

test("the waits the server puts into its own exit end before a client may kill it, about 1.5 s after closing its input", T, () => {
  // That the program keeps to these two is tested below, on a stopped clock.
  assert.ok(CHECKOUT_MS + EXIT_DELAY_MS < 1_500, `${CHECKOUT_MS} + ${EXIT_DELAY_MS} ms`);
});

test("when its client goes away (stdin ends) the server checks out and exits, with and without --channel: the window stops showing it at once and hands its request on", T, async (t) => {
  const now = 1_000_000; // the window's clock stands still: only the check-out can end the agent
  const dir = await directorFixture();
  const s = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild(), agentLink: { now: () => now } }, () => removeTempProject(dir));
  const agent = async () => (await (await fetch(s.url + "/api/v1/agent")).json()) as { connected: boolean; push: boolean };
  try {
    for (const channel of [true, false]) {
      await post(s.url, "/api/v1/drafts", aDraft({ text: `channel ${channel}` }));
      await post(s.url, "/api/v1/requests/submit", {});
      const run = launch(SERVER, ["--project", dir, ...(channel ? ["--channel"] : [])]);
      try {
        assert.equal(await run.answered(), true, run.stderr());
        await eventually("the agent's check-in", async () => (await agent()).connected);
        assert.equal((await agent()).push, channel);
        const took = await run.callTool("take_request");
        assert.ok(!took.isError, textOf(took));
        const id = JSON.parse(took.content[0].text!).request.id as string;
        run.child.stdin.end();
        const code = await run.exitWithin();
        assert.notEqual(code, "running", `channel ${channel}: still running long after its stdin ended`);
        assert.deepEqual(await agent(), { connected: false, push: false }, "it checked out on its way: no agent shown at once");
        const next = await post(s.url, "/api/v1/requests/take", { caller: `script-${channel}` });
        assert.deepEqual([next.body.request?.id, next.body.adopted], [id, true], "its request goes to the next take at once");
        await post(s.url, `/api/v1/requests/${id}/close`, { caller: `script-${channel}`, reply: "Done." });
        await sleep(300);
        assert.equal((await agent()).connected, false, "no check-in after it went away");
      } finally {
        run.stop();
      }
    }
  } finally {
    await s.close();
    removeTempProject(dir);
  }
});

test("stopped by a signal (SIGINT, SIGTERM) the server still checks out and exits: its request goes to the next take at once", { ...T, skip: process.platform === "win32" ? "Windows has no catchable SIGINT or SIGTERM for a child: kill() ends it outright" : false }, async (t) => {
  const now = 1_000_000; // the window's clock stands still: only the check-out can end the agent
  const dir = await directorFixture();
  const s = await serve(t, { projectDir: dir, res: "preview", open: false, pageBuild: stubPageBuild(), agentLink: { now: () => now } }, () => removeTempProject(dir));
  const agent = async () => (await (await fetch(s.url + "/api/v1/agent")).json()) as { connected: boolean; push: boolean };
  try {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      await post(s.url, "/api/v1/drafts", aDraft({ text: signal }));
      await post(s.url, "/api/v1/requests/submit", {});
      const run = launch(SERVER, ["--project", dir]);
      try {
        assert.equal(await run.answered(), true, run.stderr());
        await eventually("the agent's check-in", async () => (await agent()).connected);
        const took = await run.callTool("take_request");
        assert.ok(!took.isError, textOf(took));
        const id = JSON.parse(took.content[0].text!).request.id as string;
        run.child.kill(signal);
        const code = await run.exitWithin();
        assert.equal(code, 0, `${signal}: it left by its own exit, not the signal's default (${run.stderr()})`);
        assert.equal((await agent()).connected, false, `${signal}: it checked out on its way`);
        const next = await post(s.url, "/api/v1/requests/take", { caller: `script-${signal}` });
        assert.deepEqual([next.body.request?.id, next.body.adopted], [id, true], `${signal}: its request goes to the next take at once`);
        await post(s.url, `/api/v1/requests/${id}/close`, { caller: `script-${signal}`, reply: "Done." });
      } finally {
        run.stop();
      }
    }
  } finally {
    await s.close();
    removeTempProject(dir);
  }
});

test("check-out waits for a check-in still on its way, then tells the window the caller has left; no check-in follows", T, async (t) => {
  const now = 1_000_000;
  const w = await startWindow(t, { agentLink: { now: () => now } });
  const agent = async () => (await (await fetch(w.url + "/api/v1/agent")).json()) as { connected: boolean; push: boolean };
  const checkin = startCheckin(w.dir, false); // its first check-in is on its way now
  t.after(() => checkin.stop());
  await checkin.checkout(WAIT_MS);
  const caller = await checkin.caller();
  assert.match(caller ?? "", /^agent-/, "the check-in on its way landed and named the caller");
  assert.ok(answers.some((a) => a.path === "/api/v1/agent/checkout" && a.status === 200), "the check-out was sent");
  assert.deepEqual(await agent(), { connected: false, push: false }, "the check-in did not land after the check-out");
  await sleep(300);
  assert.equal((await agent()).connected, false);
  checkAnswers();
});

/** A film whose window takes every call and never answers. No call to it runs out of time by itself: only the test's clock moves. */
const silentWindow = async (t: TestContext): Promise<string> => {
  t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  const held = new Set<import("node:net").Socket>();
  const hung = createServer((socket) => void held.add(socket));
  await new Promise<void>((r) => hung.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => {
    for (const socket of held) socket.destroy();
    hung.close(() => r());
  }));
  const port = (hung.address() as { port: number }).port;
  const dir = await directorFixture();
  t.after(() => removeTempProject(dir));
  writeState(dir, { port, pid: process.pid, startedAt: new Date().toISOString(), projectDir: dir, api: 1 });
  return dir;
};

/**
 * Moves a stopped clock, then lets the program run: for 50 turns of the event loop, or until `ok` holds, for at most
 * 10 s of real time. So what follows a tick may take any number of turns, and "not yet" is not said too early.
 */
const tick = async (t: TestContext, ms: number, ok?: () => boolean): Promise<void> => {
  t.mock.timers.tick(ms);
  const end = performance.now() + 10_000;
  for (let turn = 0; ok ? !ok() && performance.now() < end : turn < 50; turn++) await new Promise((r) => setImmediate(r));
};

test("a window that does not answer holds a check-out up for its cap and no longer", T, async (t) => {
  const silent = startCheckin(await silentWindow(t), false);
  t.after(() => silent.stop());
  stopTimeouts(t);
  let done = false;
  void silent.checkout(300).then(() => { done = true; });
  await tick(t, 299);
  assert.equal(done, false, "it still waits for the check-in on its way");
  await tick(t, 1, () => done);
  assert.equal(done, true, "it gave up at its cap");
});

test("with a window that does not answer, the program closes after CHECKOUT_MS and exits EXIT_DELAY_MS later, once", T, async (t) => {
  const { server, checkin } = createReviewServer({ projectDir: await silentWindow(t) });
  t.after(() => checkin.stop());
  const closed = t.mock.method(server, "close").mock;
  let exits = 0;
  const leave = createLeave(server, checkin, () => { exits++; });
  stopTimeouts(t);
  leave();
  leave(); // stdin's "end" and "close" both call it
  await tick(t, CHECKOUT_MS - 1);
  assert.equal(closed.callCount(), 0, "it still tries to check out");
  await tick(t, 1, () => closed.callCount() > 0);
  assert.equal(closed.callCount(), 1, "the check-out gave up at its cap");
  await tick(t, EXIT_DELAY_MS - 1);
  assert.equal(exits, 0, "the last output has time to leave");
  await tick(t, 1, () => exits > 0);
  assert.equal(exits, 1);
  await tick(t, 60_000);
  assert.deepEqual([closed.callCount(), exits], [1, 1]);
});

test("set_value and delete_entry are based on the film the agent read: a stale film is refused, a retried delete never takes the next entry", T, async (t) => {
  const pageBuild = stubPageBuild();
  const w = await startWindow(t, { pageBuild });
  const { call } = await connect(t, w.dir);
  const blocking = join(w.dir, "src", "blocking.ts");
  const original = readFileSync(blocking, "utf8");
  const caughtUp = () => filmCaughtUp(w.url);

  const set = await call("set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 6 });
  assert.ok(!set.isError, textOf(set));
  assert.match(textOf(set), /^dissolve speed 4 → 6\. /, "the window's own label for the step");
  assert.ok(!(await call("undo", { step: Number(/call undo with step ([0-9]+)/.exec(textOf(set))![1]) })).isError);
  assert.equal(readFileSync(blocking, "utf8"), original);
  await caughtUp();

  // the file changes on disk and the film has not caught up yet: set_value is refused and nothing is written
  const edited = original + "\n// by hand\n";
  const stale = await withFilmHeld(pageBuild, () => {
    writeFileSync(blocking, edited);
    return call("set_value", { ref: { list: "EFFECTS", index: 0 }, path: ["speed"], value: 7 });
  });
  assert.equal(stale.isError, true, textOf(stale));
  assert.match(textOf(stale), /nothing was written/);
  assert.equal(readFileSync(blocking, "utf8"), edited);
  await caughtUp();

  // a delete sent twice: the second is refused, so the entry that moved up into index 0 stays
  await withFilmHeld(pageBuild, async () => {
    const del = await call("delete_entry", { ref: { list: "EFFECTS", index: 0 } });
    assert.ok(!del.isError, textOf(del));
    assert.match(textOf(del), /^delete /);
    const afterOne = readFileSync(blocking, "utf8");
    assert.ok(!afterOne.includes('kind: "dissolve", at: 1'), "the dissolve is gone");
    assert.ok(afterOne.includes('kind: "pattern"'));
    const retry = await call("delete_entry", { ref: { list: "EFFECTS", index: 0 } });
    assert.equal(retry.isError, true, textOf(retry));
    assert.match(textOf(retry), /nothing was written/);
    assert.equal(readFileSync(blocking, "utf8"), afterOne, "the next entry was not deleted");
  });
  checkAnswers();
});

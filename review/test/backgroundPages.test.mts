import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { eventually, RADIX_FIXTURE, removeTempProject, serve, SLOW, stubPageBuild, tempProject } from "./helpers.mts";

const editors = ["doorway", "repaint"];
const session = /<script id="review-session">([\s\S]*?)<\/script>/;

test("ordinary serve returns the original editor pages", SLOW, async t => {
  const root = tempProject(RADIX_FIXTURE);
  const server = await serve(t, { projectDir: root, open: false, pageBuild: stubPageBuild() }, () => removeTempProject(root));
  for (const editor of editors) {
    const template = readFileSync(new URL(`../src/page/${editor}/index.html`, import.meta.url), "utf8");
    assert.doesNotMatch(template, session);
    const response = await fetch(new URL("/" + editor, server.url), { signal: t.signal });
    assert.equal(await response.text(), template, editor);
  }
});

function exerciseSession(script: string, origin: string, allowed: boolean) {
  const page = new EventTarget();
  const actions: string[] = [];
  class EventSource {
    constructor(url: string) { actions.push(url); }
    close() { actions.push("closed"); }
  }
  runInNewContext(script, {
    location: { origin }, addEventListener: page.addEventListener.bind(page), EventSource,
  }, { timeout: 1_000 });
  // Repeated events must not leak streams. A cached page needs a new one when restored.
  for (const event of ["pageshow", "pageshow", "pagehide", "pagehide", "pageshow", "pagehide"]) {
    page.dispatchEvent(new Event(event));
  }
  assert.deepEqual(actions, allowed ? ["/api/events", "closed", "/api/events", "closed"] : [], origin);
}

test("background editor sessions stay on their own server and never count as timeline viewers", SLOW, async t => {
  const root = tempProject(RADIX_FIXTURE);
  let idle = false;
  const server = await serve(t, {
    projectDir: root, open: false, pageBuild: stubPageBuild(), compareBuild: stubPageBuild(),
    background: { idleMs: 250, onIdle: () => { idle = true; } },
  }, () => removeTempProject(root));
  const get = (path: string) => fetch(new URL(path, server.url), { signal: t.signal });
  const { origin, port } = new URL(server.url);
  for (const editor of editors) {
    const html = await (await get("/" + editor)).text();
    const match = session.exec(html);
    assert.ok(match, editor);
    exerciseSession(match[1], origin, true);
    exerciseSession(match[1], "http://localhost:" + port, true);
    exerciseSession(match[1], "null", false); // file://
    exerciseSession(match[1], "http://127.0.0.1:" + (Number(port) - 1), false);
    exerciseSession(match[1], "http://example.invalid:" + port, false);
  }
  for (const path of ["/", "/app", "/compare", "/doorway.css"]) {
    assert.doesNotMatch(await (await get(path)).text(), session, path);
  }
  const cancel = new AbortController();
  try {
    const response = await fetch(new URL("/api/events", server.url), { signal: cancel.signal });
    assert.equal(response.status, 200);
    assert.equal((await (await get("/api/state")).json()).pages, 0);
    idle = false;
    await delay(550);
    assert.equal(idle, false);
  } finally {
    cancel.abort();
  }
  await eventually("the last editor to release the server", () => idle);
});

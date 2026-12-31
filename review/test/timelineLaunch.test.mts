import assert from "node:assert/strict";
import { existsSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { launchTimeline } from "../src/timelineLaunch.mts";
import { readLiveState } from "../src/stateFile.mts";
import { DEAD_PID, eventually, RADIX_FIXTURE, removeTempProject, serve, SLOW, stubPageBuild, tempProject } from "./helpers.mts";

test("timeline reuses the project and opens once across retries, headless setup and connected pages", SLOW, async t => {
  const root = tempProject(RADIX_FIXTURE, { name: "timeline with spaces" });
  const server = await serve(t, { projectDir: root, open: false, pageBuild: stubPageBuild() }, () => removeTempProject(root));
  const url = server.url + "/?timeline=1";
  const opened: string[] = [];
  const open = (target: string) => opened.push(target);
  writeFileSync(resolve(root, "review/out/timeline.lock"), String(DEAD_PID));
  assert.equal(await launchTimeline(root), url);
  const abandoned = resolve(root, "review/out/timeline.lock");
  writeFileSync(abandoned, String(process.pid));
  utimesSync(abandoned, 1, 1);
  assert.deepEqual(await Promise.all([launchTimeline(root, open), launchTimeline(root, open)]), [url, url]);
  assert.deepEqual(opened, [url]);
  assert.equal((await readLiveState(root))?.pid, process.pid);
  assert.equal(existsSync(resolve(root, "review/out/timeline.lock")), false);

  // Once the browser is connected, no temporary marker is needed to suppress repeated opens.
  unlinkSync(resolve(root, "review/out/timeline.opened"));
  const cancel = new AbortController();
  const stream = await fetch(server.url + "/api/events?page=1", { signal: cancel.signal });
  try {
    assert.equal(stream.status, 200);
    assert.equal(await launchTimeline(root, open), url);
    assert.deepEqual(opened, [url]);
  } finally {
    cancel.abort();
  }
  await eventually("page to disconnect", async () => {
    const state = await (await fetch(server.url + "/api/state")).json();
    return state.pages === 0;
  });
  assert.equal(await launchTimeline(root, open), url);
  assert.deepEqual(opened, [url, url]);
});

test("an idle background window can exit after the page closes", SLOW, async t => {
  const root = tempProject(RADIX_FIXTURE);
  let idle = false;
  const server = await serve(t, { projectDir: root, open: false, pageBuild: stubPageBuild(),
    background: { idleMs: 250, onIdle: () => { idle = true; } } }, () => removeTempProject(root));
  const cancel = new AbortController();
  await fetch(server.url + "/api/events?page=1", { signal: cancel.signal });
  try {
    await delay(550);
    assert.equal(idle, false);
  } finally {
    cancel.abort();
  }
  await eventually("idle notification", () => idle);
});

test("a missing scan or failed export never opens a broken starter", SLOW, async t => {
  const root = tempProject(RADIX_FIXTURE);
  t.after(() => removeTempProject(root));
  const open = () => assert.fail("unexpected browser");
  await assert.rejects(launchTimeline(resolve(root, "absent"), open), /not a film project/);
  writeFileSync(resolve(root, "src/motion.ts"), "this is invalid TypeScript !");
  await assert.rejects(launchTimeline(root, open), /.+/);
  assert.equal(await readLiveState(root), null);
  assert.equal(existsSync(resolve(root, "review/out/timeline.lock")), false);
  unlinkSync(resolve(root, "public/scene.ply"));
  await assert.rejects(launchTimeline(root, open), /public\/scene\.ply/);
});

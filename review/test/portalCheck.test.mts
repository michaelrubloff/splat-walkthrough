import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { couldNotRun, createPortalCheckStore, runPortalCheck, touchesPortals } from "../src/portalCheck.mts";
import type { EditOp } from "../src/filmEdit-types.ts";
import { SLOW, WAIT_MS } from "./helpers.mts";

const T = SLOW;

const project = (script: string | null): string => {
  const dir = mkdtempSync(join(tmpdir(), "portalcheck-"));
  if (script !== null) {
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "scripts", "portalcheck.mts"), script);
  }
  return dir;
};

test("the first FAIL line is the answer; a pass and a project with no check script say nothing", T, async () => {
  const bad = project('console.log("places: a -> b"); console.log("  FAIL: portal 0: the ring is not fully open at the crossing"); console.log("  FAIL: later"); process.exit(1);');
  const good = project('console.log("PASS");');
  try {
    assert.deepEqual(await runPortalCheck(bad, WAIT_MS), { ok: false, line: "portal 0: the ring is not fully open at the crossing" });
    assert.deepEqual(await runPortalCheck(good, WAIT_MS), { ok: true });
    assert.equal(await runPortalCheck(project(null)), null, "an older project has no check to run");
  } finally {
    rmSync(bad, { recursive: true, force: true });
    rmSync(good, { recursive: true, force: true });
  }
});

test("a check that never ends is stopped at the bound; it and a crash could not run, which is not a failing portal", T, async () => {
  const slow = project("setInterval(() => {}, 1000);");
  const crash = project('console.error("boom: cannot read x"); process.exit(2);');
  const thrown = project("throw new Error(\"Cannot find package 'three'\");");
  try {
    const t0 = Date.now();
    const got = await runPortalCheck(slow, 300);
    assert.ok(Date.now() - t0 < 60_000, "killed, not waited for: the script never ends by itself");
    assert.equal(got !== null && "ran" in got && got.ran, false, JSON.stringify(got));
    assert.match((got as { reason: string }).reason, /did not finish/);
    assert.deepEqual(await runPortalCheck(crash, WAIT_MS), { ran: false, reason: "boom: cannot read x" });
    const threw = await runPortalCheck(thrown, WAIT_MS);
    assert.equal(threw !== null && "ran" in threw, true, JSON.stringify(threw));
    assert.match((threw as { reason: string }).reason, /Cannot find package 'three'/);
    assert.equal(couldNotRun("boom"), "The portal check could not run: boom");
  } finally {
    // the stopped check may still hold its folder for a moment on Windows
    for (const dir of [slow, crash, thrown]) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an offline starter can run its portal check with Review's Three", T, async () => {
  const dir = project('import { Vector3 } from "three"; if (new Vector3().length() !== 0) process.exit(1);');
  try {
    assert.deepEqual(await runPortalCheck(dir, WAIT_MS), { ok: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only an edit of a portal clock starts the check", () => {
  const portal = { list: "PORTAL_KEYS", index: 0 } as const;
  const effect = { list: "EFFECTS", index: 0 } as const;
  const set = (ref: EditOp extends { ref: infer R } ? R : never): EditOp => ({ op: "set", ref, path: ["x"], value: 1 });
  assert.equal(touchesPortals([set(portal)]), true);
  assert.equal(touchesPortals([set(effect), { op: "delete", ref: portal }]), true);
  assert.equal(touchesPortals([set(effect)]), false);
});

test("the store puts a check on the portals' blocks of a film and takes it off again", () => {
  const film = {
    track: {},
    timeline: {
      rows: [
        { id: "walk", label: "Walk", kind: "segments", segments: [{ t0: 0, t1: 1, label: "stop 0" }] },
        {
          id: "portals", label: "Portals", kind: "segments",
          segments: [
            { t0: 1, t1: 2, label: "ring opens", ref: { list: "PORTAL_KEYS", index: 0 } },
            { t0: 2, t1: 3, label: "open", ref: { list: "PORTAL_KEYS", index: 0 } },
            { t0: 4, t1: 5, label: "ring opens", ref: { list: "PORTAL_KEYS", index: 1 } },
          ],
        },
      ],
    },
  };
  const json = Buffer.from(JSON.stringify(film));
  const store = createPortalCheckStore();
  assert.equal(store.overlay(json), json, "nothing held: the very same bytes");
  store.set("portal 1: the lens brushes the ring");
  const marked = JSON.parse(store.overlay(json).toString("utf8")).timeline.rows;
  assert.deepEqual(marked[1].segments.map((s: { check?: string }) => s.check), [undefined, undefined, "portal 1: the lens brushes the ring"], "the line names its portal");
  assert.equal(marked[0].segments[0].check, undefined);
  store.set("the walk returns to a place it has left");
  assert.ok(JSON.parse(store.overlay(json).toString("utf8")).timeline.rows[1].segments.every((s: { check?: string }) => s.check), "a film-wide line goes on every portal");
  store.set(null);
  assert.equal(store.overlay(json), json);
});

test("only the newest check may set the held line", () => {
  const store = createPortalCheckStore();
  const older = store.begin();
  const newer = store.begin();
  assert.equal(store.finish(newer, null), true);
  assert.equal(store.finish(older, "stale line from a slower run"), false);
  assert.equal(store.held(), null);
  const third = store.begin();
  assert.equal(store.finish(third, "portal 0: x"), true);
  assert.equal(store.held(), "portal 0: x");
});

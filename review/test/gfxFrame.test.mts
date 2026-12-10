import assert from "node:assert/strict";
import { test } from "node:test";
import { gfxAt } from "../src/page/gfxFrame.ts";

test("the review window loads what a frame shows (a screen's clip frame) before it poses the graphics", { timeout: 10_000 }, async () => {
  const calls: string[] = [];
  let release!: () => void;
  const gfx = {
    prepare: (t: number) => new Promise<void>(done => { calls.push(`prepare ${t}`); release = done; }),
    update: (t: number) => { calls.push(`update ${t}`); },
  };
  const drawn = gfxAt(gfx, 2.5);
  await Promise.resolve();
  assert.deepEqual(calls, ["prepare 2.5"], "nothing is posed while the frame loads");
  release();
  await drawn;
  assert.deepEqual(calls, ["prepare 2.5", "update 2.5"]);
  // an older project's graphics have no prepare; a film with none has no graphics
  const old: string[] = [];
  await gfxAt({ update: t => { old.push(`update ${t}`); } }, 1);
  assert.deepEqual(old, ["update 1"]);
  await gfxAt(null, 1);
  // a frame that fails to load is not drawn with the frame before it
  const failed: string[] = [];
  await assert.rejects(gfxAt({ prepare: async () => { throw new Error("screen frame screens/tv/00009.jpg: HTTP 404"); },
    update: t => { failed.push(`update ${t}`); } }, 3), /00009\.jpg: HTTP 404/);
  assert.deepEqual(failed, []);
});

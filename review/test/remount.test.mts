import assert from "node:assert/strict";
import { test } from "node:test";
import { freshMountOptions, keepFreshTables, releaseTables, sameFilmKeys, type ScanTables } from "../src/page/remount.ts";

const urlOf = (name: string) => "scan/" + encodeURIComponent(name);

test("a remount filters and labels the engine's tables with the same current stamps", { timeout: 30_000 }, async () => {
  const stamps = { "scene.ply": "changed", "other.ply": "old" };
  const options = await freshMountOptions(tables(), async () => stamps, urlOf);
  assert.equal(options.stamps, stamps);
  assert.deepEqual([...options.preloaded.keys()], [urlOf("other.ply")]);
});
const tables = (): ScanTables => new Map(["scene.ply", "blue sky.ply", "other.ply"].map(name =>
  [urlOf(name), { name, stamp: "old", data: {} as import("@sparkjsdev/radix").ArrayData }]));

test("a changed stamp drops that table", { timeout: 30_000 }, () => {
  const before = tables();
  const fresh = keepFreshTables(before, { "scene.ply": "new", "blue sky.ply": "old" }, urlOf);
  assert.deepEqual([...fresh.keys()], [urlOf("blue sky.ply")]);
  assert.equal(fresh.get(urlOf("blue sky.ply")), before.get(urlOf("blue sky.ply")));
  assert.equal(keepFreshTables(before, {}, urlOf).size, 0);
  assert.equal(before.size, 3);
});

test("the render path hands its tables back", { timeout: 30_000 }, async () => {
  const before = tables();
  const order: string[] = [];
  const kept = await releaseTables({
    tables() { order.push("take"); return new Map(before); },
    async dispose() { before.clear(); await Promise.resolve(); order.push("disposed"); },
  });
  order.push("render");
  const stamps = { "scene.ply": "old", "blue sky.ply": "changed" };
  assert.deepEqual([...keepFreshTables(kept!, stamps, urlOf).keys()], [urlOf("scene.ply")]);
  assert.deepEqual(order, ["take", "disposed", "render"]);
  assert.equal(await releaseTables({ async dispose() { order.push("legacy"); } }), undefined);
  assert.equal(order.at(-1), "legacy");
});

test("a film key change during render requires reload, a new stamp alone allows reuse", { timeout: 30_000 }, () => {
  const film = { engineKey: "e", compileKey: "c", viewKey: "v", sceneKey: "s", fxKey: "f", scanStamps: {} };
  const fresh = { ...film, scanStamps: { "scene.ply": "new" } };
  assert.ok(sameFilmKeys(film, fresh));
  for (const key of ["engineKey", "compileKey", "viewKey", "sceneKey", "fxKey"]) {
    assert.equal(sameFilmKeys(film, { ...fresh, [key]: "changed" }), false);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, cpSync, existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { directorFixture, removeTempProject } from "../../review/test/helpers.mts";

const sample = { version: 1, stamp: { bytes: 5, modified: 1, frames: 2, checksum: 4 },
  res: 0.25, x0: -1, z0: 1, nx: 2, nz: 1, ground: [1, 2], top: [4, 2], under: [4, null],
  open: [0, 1], walkOpen: 0.5, airOpen: [0.5, 0.6, 0.7], airCovered: [0.2, 0.3, 0.4] };

test("air validates shape, measurements and colors, samples centers and clamps edges", { timeout: 5000 }, async () => {
  const { readAir, airAt, flatAir } = await import("../src/air.ts");
  const map = readAir(sample);
  assert.equal(airAt(map, -0.875, 1.125).under, 4);
  assert.equal(airAt(map, 10, 0).under, null);
  assert.equal(airAt(map, -0.75, 1.125).ground, 1.5);
  assert.deepEqual(airAt(flatAir(3), 1, 5), { ground: 3, top: 3, open: 1, under: null });
  for (const [key, value] of Object.entries({ nx: -1, version: 2, res: 0, stamp: {}, top: [0, 0], open: [1, 2],
    ground: [NaN, 1], under: [2, null], airOpen: [2, 1, 1], walkOpen: -1, extra: 42 })) {
    assert.throws(() => readAir({ ...sample, [key]: value }), new RegExp(key));
  }
});

test("fxcheck warns on absent, damaged and stale air and accepts current stamps", { timeout: 30000 }, async t => {
  const root = await directorFixture();
  t.after(() => removeTempProject(root));
  const load = (path: string) => import(pathToFileURL(join(root, path)).href);
  const { fxFor } = await load("src/fxState.ts");
  const { checkFx, airStamp } = await load("scripts/fxRules.mts");
  const film = fxFor({ id: "test", cues: [{ kind: "fog", at: 1 }], report: [] });
  const warning = () => {
    const warnings: string[] = [];
    checkFx(film, (level: string, msg: string) => { if (level === "WARN") warnings.push(msg); });
    return warnings.join(" ");
  };
  assert.match(warning(), /missing.*run tools\/airmap.py/);
  const file = join(root, "public/air.json");
  writeFileSync(file, "{");
  assert.match(warning(), /damaged.*run tools\/airmap.py/);
  writeFileSync(file, JSON.stringify(sample));
  assert.match(warning(), /stale.*run tools\/airmap.py/);
  writeFileSync(file, JSON.stringify({ ...sample, stamp: airStamp() }));
  assert.doesNotMatch(warning(), /airmap/);
});

test("HyperFrames links a present air map only for fog and drops stale links", { timeout: 30000 }, async t => {
  const root = await directorFixture();
  t.after(() => removeTempProject(root));
  for (const name of ["hf-build.mts", "debugOptions.ts"]) {
    copyFileSync(new URL("../../adapters/hyperframes/scripts/" + name, import.meta.url), join(root, "scripts", name));
  }
  cpSync(new URL("../src/fonts", import.meta.url), join(root, "src/fonts"), { recursive: true });
  mkdirSync(join(root, "src/hf"), { recursive: true });
  writeFileSync(join(root, "src/hf/app.ts"), "export {};");
  // Isolate asset linking from bundling. The stub never reads or runs the page.
  writeFileSync(join(root, "bundle-stub.mjs"), `import { registerHooks } from "node:module";
    registerHooks({ resolve(name, ctx, next) {
      return name === "esbuild" ? { shortCircuit: true, url: "data:text/javascript,export async function build(){return {outputFiles:[{contents:''}]}}" } : next(name, ctx);
    } });`);
  const source = join(root, "public/air.json"), link = join(root, "hyperframes/assets/air.json");
  const build = (fog: boolean) => {
    writeFileSync(join(root, "test.json"), JSON.stringify({ format: "splat-walkthrough-track", fps: 30, frameCount: 2,
      fx: { items: fog ? [{ kind: "fog" }] : [] } }));
    execFileSync(process.execPath, ["--import", "./bundle-stub.mjs", "scripts/hf-build.mts", "--track", "test.json"], { cwd: root, timeout: 10000 });
    return existsSync(link);
  };
  writeFileSync(source, "{}");
  assert.equal(build(false), false);
  assert.ok(build(true));
  assert.equal(statSync(link, { bigint: true }).ino, statSync(source, { bigint: true }).ino);
  unlinkSync(source);
  assert.equal(build(true), false);
});

test("first active draw asks once through fileUrl and missing maps use the datum", { timeout: 10000 }, async t => {
  const { loadAir, airAt } = await import("../src/air.ts");
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string) => new Response(null, { status: 404 }));
  const map = await loadAir(name => "assets/" + name, 3);
  assert.equal(fetch.mock.calls[0].arguments[0], "assets/air.json");
  assert.equal(airAt(map, 0, 0).ground, 3);
});

test("the roof line is worked out once for each map", { timeout: 5000 }, async () => {
  const { readAir, roofHeights } = await import("../src/air.ts");
  const map = readAir(sample), roof = roofHeights(map);
  assert.equal(roofHeights(map), roof);
  const higher = roofHeights(readAir({ ...sample, top: [6, 2] }));
  assert.ok(Math.abs(roof[0] - 4) < 1e-5 && Math.abs(higher[0] - 6) < 1e-5, "a new map has its own");
});

test("air reload bypasses the HTTP cache and reads the replacement map", { timeout: 5000 }, async t => {
  const { loadAir } = await import("../src/air.ts");
  let datum = 2;
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _options?: RequestInit) =>
    Response.json({ ...sample, ground: [datum, 2], under: [null, null] }));
  assert.equal((await loadAir(String, 0)).ground[0], 2);
  datum = 3;
  assert.equal((await loadAir(String, 0)).ground[0], 3);
  assert.equal(fetch.mock.calls[1].arguments[1]?.cache, "no-store");
});

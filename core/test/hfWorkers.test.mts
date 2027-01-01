import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { directorFixture, removeTempProject } from "../../review/test/helpers.mts";

test("HyperFrames parallel scan loading is explicit, bounded and safe to rebuild", { timeout: 30_000 }, async t => {
  const root = await directorFixture();
  t.after(() => removeTempProject(root));
  for (const name of ["hf-build.mts", "debugOptions.ts"])
    copyFileSync(new URL("../../adapters/hyperframes/scripts/" + name, import.meta.url), join(root, "scripts", name));
  cpSync(new URL("../src/fonts", import.meta.url), join(root, "src/fonts"), { recursive: true });
  // Replace only the bundler. The builder itself must pass the worker entry and reader count to the correct outputs.
  writeFileSync(join(root, "mock.mjs"), `import { registerHooks } from "node:module";
    registerHooks({ resolve(name, ctx, next) {
      const src='export async function build(opts){if(opts.write===false)return {outputFiles:[{contents:Buffer.from(opts.entryPoints[0])}]}}';
      return name === "esbuild" ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(src) } : next(name,ctx);
    } });`);
  const track = join(root, "test.json");
  writeFileSync(track, JSON.stringify({ format: "splat-walkthrough-track", fps: 30, frameCount: 2 }));
  const run = (...opts: string[]) => spawnSync(process.execPath, ["--import", "./mock.mjs", "scripts/hf-build.mts", "--track", track, ...opts],
    { cwd: root, timeout: 5000, encoding: "utf8" });
  const config = () => JSON.parse(readFileSync(join(root, "hyperframes/index.html"), "utf8").match(/__SPLAT__ = (.+);/)![1]);
  const worker = join(root, "hyperframes/assets/scan-worker.js");
  for (const bad of [[], ["0"], ["-1"], ["1.5"], ["1e1"], ["9"], ["1", "--scan-workers", "2"]]) {
    const result = run("--scan-workers", ...bad);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--scan-workers/);
    assert.ok(!existsSync(join(root, "hyperframes")));
  }
  assert.match(run("--scan-workers=4").stderr, /Use a space/);
  assert.ok(!existsSync(join(root, "hyperframes")));
  mkdirSync(join(root, "hyperframes"));
  const assets = join(root, "hyperframes/assets");
  symlinkSync(join(root, "public"), assets, "junction");
  try {
    assert.match(run().stderr, /plain output directory/);
    assert.ok(!existsSync(join(root, "public/app.js")));
  } finally {
    unlinkSync(assets);
  }
  const base = run();
  assert.equal(base.status, 0, base.stderr);
  assert.equal(config().scanWorkers, undefined);
  assert.equal(existsSync(worker), false);
  const original = join(root, "do-not-modify");
  writeFileSync(original, "original");
  mkdirSync(join(root, "hyperframes/assets"), { recursive: true });
  linkSync(original, worker);
  const app = join(root, "hyperframes/assets/app.js");
  const previous = join(root, "previous.js");
  linkSync(app, previous);
  writeFileSync(previous, "stale");
  const parallel = run("--scan-workers", "4");
  assert.equal(parallel.status, 0, parallel.stderr);
  assert.equal(readFileSync(original, "utf8"), "original");
  assert.equal(readFileSync(previous, "utf8"), "stale");
  assert.equal(readFileSync(app, "utf8"), join(root,"src/hf/app.ts"));
  assert.equal(config().scanWorkers, 4);
  assert.equal(readFileSync(worker, "utf8"), join(root,"src/plyWorker.ts"));
  assert.equal(run().status, 0);
  assert.equal(config().scanWorkers, undefined);
  assert.ok(!existsSync(worker));
  writeFileSync(track, JSON.stringify({ format: "splat-walkthrough-track", fps: 30, frameCount: 2,
    film: { places: [{ files: ["SCAN-WORKER.JS"] }] } }));
  assert.match(run("--scan-workers", "2").stderr, /reserved/i);
});

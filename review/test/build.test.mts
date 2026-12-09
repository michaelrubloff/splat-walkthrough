import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPageBuild, reviewPhoneSource } from "../src/build.mts";

test("custom Radix modules load when any optical factory is absent", { timeout: 2000 }, async () => {
  const names = ["makeDof", "refTargetSize", "maxSplatRadius", "createSensorPass", "createIspPass", "createBloom"];
  for (const missing of [...names, null]) {
    const declarations = names.filter(n => n !== missing).map(n => "const " + n + " = () => {};");
    const source = reviewPhoneSource(['export const ENGINE_KIND = "radix";', ...declarations].join("\n"));
    const phone = await import("data:text/javascript," + encodeURIComponent(source));
    assert.equal(phone.ENGINE_KIND, "radix");
    if (missing) assert.equal(phone.reviewOptics, undefined, missing);
    else assert.deepEqual(Object.keys(phone.reviewOptics).sort(), names.toSorted());
  }
});

const CORE_SRC = resolve(import.meta.dirname, "..", "..", "core", "src");

const makeTempDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

// Mirror tools/project_files.py TREES ("src", None, {"generated"}) and new_scan.py placeholders.
const copyCoreSrc = (fromDir: string, toDir: string): void => {
  mkdirSync(toDir, { recursive: true });
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "generated") continue;
      copyCoreSrc(join(fromDir, entry.name), join(toDir, entry.name));
    } else if (entry.isFile()) {
      cpSync(join(fromDir, entry.name), join(toDir, entry.name));
    }
  }
};

const writeStarterPlaceholders = (srcDir: string): void => {
  const genDir = join(srcDir, "generated");
  mkdirSync(genDir, { recursive: true });
  writeFileSync(join(genDir, "exposure.json"), '{"ev":[],"wb":[]}');
  writeFileSync(join(genDir, "survey.json"), "[]");
  writeFileSync(join(genDir, "afdepth.json"), '{"fps":30,"frames":0,"checksum":0,"depth":[]}');
  writeFileSync(join(genDir, "floor.json"), '{"res":0.05,"x0":0,"z0":0,"nx":0,"nz":0,"h":[]}');
  writeFileSync(join(genDir, "floors.json"), "[]");
  writeFileSync(
    join(srcDir, "scene.json"),
    JSON.stringify({
      ply: "scene.ply",
      scale: 1,
      flipX: false,
      rot: [0, 0, 0],
      floor: 0,
      room: { C: [0, 0], A: [1, 0], N: [0, 1] },
    }),
  );
};

test("page bundle for a Radix project holds one copy of three, includes Radix, and omits Spark", { timeout: 30_000 }, async (t) => {
  const dir = makeTempDir("review-build-radix-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-radix", type: "module" }));
  copyCoreSrc(CORE_SRC, src);
  writeStarterPlaceholders(src);

  build = await createPageBuild(dir);
  const { js, hash } = await build.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  const text = Buffer.from(js).toString("utf8");
  assert.equal(text.split('REVISION = "187"').length - 1, 1);
  assert.equal(text.includes("SplatRenderer"), true);
  assert.equal(text.includes("createFx"), true);
  assert.equal(text.includes("class SparkRenderer"), false);
});

test("page bundle uses the Radix project's effects and graphics fitting rule", { timeout: 30_000 }, async (t) => {
  const dir = makeTempDir("review-build-radix-fxlib-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-radix-fxlib", type: "module" }));
  writeFileSync(
    join(src, "phone.ts"),
    [
      'export const ENGINE_KIND = "radix";',
      "export const getEngine = async () => ({ renderer: { domElement: null }, gpu: { backend: 'webgpu', adapter: '', software: false }, scene: { children: [] }, refCam: {}, rtRef: {}, rtA: {}, cam: {}, clear: 0, noDof: false, layers: [] });",
      "export const renderFrame = async () => undefined;",
    ].join("\n"),
  );
  writeFileSync(
    join(src, "fxlib.ts"),
    'export const createSkyQuad = () => "radix-real-fxlib-marker";\n',
  );
  writeFileSync(join(src, "gfxDesign.ts"), 'export const needsFit = cfg => cfg.project === "project-fit-marker";');

  build = await createPageBuild(dir);
  const { js } = await build.rebuild();
  const text = Buffer.from(js).toString("utf8");
  assert.equal(text.includes("radix-real-fxlib-marker"), true);
  assert.equal(text.includes("project-fit-marker"), true);
});

test("page bundle for a Spark project holds one copy of three, includes Spark, and omits Radix", { timeout: 30_000 }, async (t) => {
  const dir = makeTempDir("review-build-spark-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-spark", type: "module" }));
  writeFileSync(
    join(src, "phone.ts"),
    [
      'import * as THREE from "three";',
      'import { SparkRenderer } from "@sparkjsdev/spark";',
      "export const getEngine = async () => ({ renderer: new THREE.WebGLRenderer(), spark: new SparkRenderer({ renderer: null as never }), glRenderer: '', softwareGpu: false, scene: new THREE.Scene(), refCam: new THREE.PerspectiveCamera(), cam: {}, clear: 0, noDof: false, sortGaveUp: 0 });",
      "export const renderFrame = async () => undefined;",
    ].join("\n"),
  );

  build = await createPageBuild(dir);
  const { js, hash } = await build.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  const text = Buffer.from(js).toString("utf8");
  assert.equal(text.split('REVISION = "187"').length - 1, 1);
  assert.equal(text.split("class SparkRenderer").length - 1, 1);
  assert.equal(text.includes("class SplatRenderer"), false);
});

test("page bundle stubs @project/gfxResolve.ts for older projects that have gfx.ts without gfxResolve.ts", { timeout: 30_000 }, async (t) => {
  const dir = makeTempDir("review-build-no-gfxresolve-");
  let build: Awaited<ReturnType<typeof createPageBuild>> | undefined;
  t.after(async () => {
    await build?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const src = join(dir, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-older-gfx", type: "module" }));
  writeFileSync(
    join(src, "phone.ts"),
    [
      'export const ENGINE_KIND = "radix";',
      "export const getEngine = async () => ({ renderer: { domElement: null }, gpu: { backend: 'webgpu', adapter: '', software: false }, scene: { children: [] }, refCam: {}, rtRef: {}, rtA: {}, cam: {}, clear: 0, noDof: false, layers: [] });",
      "export const renderFrame = async () => undefined;",
    ].join("\n"),
  );
  writeFileSync(join(src, "gfxItems.ts"), "export const GFX = { items: [] };\n");
  writeFileSync(
    join(src, "gfx.ts"),
    "export const buildGfx = async () => ({ update() {}, setVisible() {}, objects: [] });\n",
  );

  build = await createPageBuild(dir);
  const { js, hash } = await build.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(js.byteLength > 0);
});

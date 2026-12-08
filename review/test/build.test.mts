import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPageBuild } from "../src/build.mts";

const CORE_SRC = resolve(import.meta.dirname, "..", "..", "core", "src");

const makeTempDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

test("page bundle for a Radix project holds one copy of three, includes Radix, and omits Spark", async () => {
  const dir = makeTempDir("review-build-radix-");
  try {
    const src = join(dir, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-radix", type: "module" }));
    for (const file of [
      "phone.ts",
      "camera-sim.ts",
      "camera-sim.tsl.ts",
      "glow.tsl.ts",
      "plyStream.ts",
      "room.ts",
      "shape.ts",
      "track.ts",
      "fxMath.ts",
      "portalMath.ts",
      "fxlib.ts",
    ]) {
      cpSync(join(CORE_SRC, file), join(src, file));
    }

    const build = await createPageBuild(dir);
    try {
      const { js, hash } = await build.rebuild();
      assert.match(hash, /^[0-9a-f]{64}$/);
      const text = Buffer.from(js).toString("utf8");
      assert.equal(text.split('REVISION = "187"').length - 1, 1);
      assert.equal(text.includes("SplatRenderer"), true);
      assert.equal(text.includes("class SparkRenderer"), false);
    } finally {
      await build.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("page bundle for a Spark project holds one copy of three, includes Spark, and omits Radix", async () => {
  const dir = makeTempDir("review-build-spark-");
  try {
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

    const build = await createPageBuild(dir);
    try {
      const { js, hash } = await build.rebuild();
      assert.match(hash, /^[0-9a-f]{64}$/);
      const text = Buffer.from(js).toString("utf8");
      assert.equal(text.split('REVISION = "187"').length - 1, 1);
      assert.equal(text.split("class SparkRenderer").length - 1, 1);
      assert.equal(text.includes("class SplatRenderer"), false);
    } finally {
      await build.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

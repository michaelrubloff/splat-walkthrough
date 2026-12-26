import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { WebGPURenderer } from "three/webgpu";
import { FX_SKY_QUAD_FLAT_FRAG, FX_SKY_QUAD_FRAG } from "../src/fxMath.ts";

// three is installed with the review window, not beside core
async function modules() {
  const from = pathToFileURL(join(import.meta.dirname, "../../review/package.json")).href;
  const hook = registerHooks({ resolve: (s, c, next) => next(s, /^three(\/|$)/.test(s) ? { ...c, parentURL: from } : c) });
  try {
    return { ...await import("../src/glow.tsl.ts"), ...await import("three/webgpu") };
  } finally {
    hook.deregister();
  }
}

test("an ordinary sky never builds or draws the flat backdrop's shader", { timeout: 20000 }, async t => {
  const { Color, PerspectiveCamera, createSkyQuad } = await modules();
  const drawn: unknown[] = [];
  const renderer = { autoClear: true, render: (mesh: { material: unknown }) => { drawn.push(mesh.material); } } as unknown as WebGPURenderer;
  const quad = createSkyQuad(renderer);
  t.after(() => quad.dispose());
  const sky = { top: new Color(0, 0, 1), low: new Color(1, 1, 1) }, camera = new PerspectiveCamera();
  quad(camera, sky);
  quad(camera, { ...sky, ground: 1 });
  quad(camera, { ...sky, ground: 0.9 });
  quad(camera, sky);
  assert.equal(drawn[0], drawn[3]);
  assert.equal(drawn[1], drawn[2]);
  assert.notEqual(drawn[0], drawn[1]);
  assert.equal(renderer.autoClear, true);
});

test("PlayCanvas keeps its sky shader, and the flat one is exact when both colors match", { timeout: 1000 }, () => {
  assert.equal(createHash("sha256").update(FX_SKY_QUAD_FRAG).digest("hex"), "bdfd28725e1e49c8ddd8020d645f22e1c91af7002e252d1dae1e95f0da0cc77a");
  assert.match(FX_SKY_QUAD_FLAT_FRAG, /uniform float ground;/);
  assert.match(FX_SKY_QUAD_FLAT_FRAG, /low \+ \(top - low\) \*/);
  assert.match(FX_SKY_QUAD_FLAT_FRAG, /c \+= \(low \* ground - c\) \*/);
});

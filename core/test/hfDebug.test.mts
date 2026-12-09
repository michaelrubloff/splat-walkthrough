import assert from "node:assert/strict";
import { test } from "node:test";

const limit = { timeout: 10000 };

test("HyperFrames --debug options keep numbers and flags and take JSON values", limit, async () => {
  const { parseDebugOptions } = await import("../../adapters/hyperframes/scripts/debugOptions.ts");
  assert.deepEqual(parseDebugOptions(""), {});
  // Today's options: numbers, true and false, the WebGL2 backend.
  assert.deepEqual(parseDebugOptions("maxSh=0,clear=16711935,noDof=true,noGlow=false,minAlpha=.5,backend=webgl2"),
    { maxSh: 0, clear: 16711935, noDof: true, noGlow: false, minAlpha: 0.5, backend: "webgl2" });
  assert.throws(() => parseDebugOptions("backend=webgpu"), { message: "debug backend must be webgl2" });
  // A value that parses as JSON is used as JSON, commas inside it included.
  assert.deepEqual(parseDebugOptions('whitePlate={"at":{"u":1,"v":2,"y":0.1}}'),
    { whitePlate: { at: { u: 1, v: 2, y: 0.1 } } });
  assert.deepEqual(parseDebugOptions('noDof=true,whitePlate={"at":{"u":1,"v":2,"y":0.1},"normal":{"u":0,"v":-1}},maxSh=0'),
    { noDof: true, whitePlate: { at: { u: 1, v: 2, y: 0.1 }, normal: { u: 0, v: -1 } }, maxSh: 0 });
  assert.deepEqual(parseDebugOptions('pieceLight={"name":"a, b}","color":[1,0.5,0],"radius":2,"power":3}'),
    { pieceLight: { name: "a, b}", color: [1, 0.5, 0], radius: 2, power: 3 } });
});

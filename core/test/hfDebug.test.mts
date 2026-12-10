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

test("a --debug value that looks like JSON but does not parse is reported, not dropped in silence", limit, async () => {
  const { parseDebugOptions } = await import("../../adapters/hyperframes/scripts/debugOptions.ts");
  const warnings: string[] = [];
  // PowerShell 5.1 strips the double quotes from a native command's argument unless they are written \".
  const options = parseDebugOptions("noDof=true,whitePlate={at:{u:1,v:2,y:0.1}}", w => warnings.push(w));
  assert.equal(options.noDof, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /whitePlate is not valid JSON/);
  assert.match(warnings[0], /PowerShell 5\.1/);
  parseDebugOptions('maxSh=0,whitePlate={"at":{"u":1,"v":2,"y":0.1}},list=[1,2]', w => warnings.push(w));
  assert.equal(warnings.length, 1);
});

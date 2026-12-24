// Stand-in for splat-transform. Reject incorrect argument order and output suffixes.
import assert from "node:assert/strict";
import { appendFileSync, closeSync, openSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE;
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\n");
console.error("fake converter diagnostic");
if (args.includes("--info=json")) {
  assert.deepEqual(args.slice(1), ["--info=json", "null"]);
  readFileSync(args[0]);
  const lodCounts = /\.lcc2?$/i.test(args[0]) ? [2, 1] : [2];
  console.log(JSON.stringify({ numGaussians: 2, lodCounts, shBands: 3 }));
} else {
  assert.equal(args.shift(), "--ply-logit-opacity");
  const level = args[0].startsWith("--select-lod=") ? Number(args.shift().split("=")[1]) : 0;
  assert.equal(args.length, 2);
  const [src, out] = args;
  readFileSync(src);
  assert.match(out, /\.part-[\w-]+\.ply$/);
  if (mode === "hold") {
    const fd = openSync(out, "wx");
    try {
      writeFileSync(fd, String(process.pid));
      await new Promise(resolve => setTimeout(resolve, 15_000));
      throw new Error("Expected to be interrupted");
    } finally {
      closeSync(fd);
    }
  }
  const count = mode === "short" || level === 1 ? 1 : 2;
  const fields = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2";
  const props = fields.split(" ").map(f => "property float " + f + "\n").join("");
  const header = "ply\nformat binary_little_endian 1.0\nelement vertex " + count + "\n" + props + "end_header\n";
  const bytes = mode === "truncated" ? 1 : count * 14 * 4;
  writeFileSync(out, Buffer.concat([Buffer.from(mode === "linear" ? header.replace("opacity", "opacity_linear") : header),
    Buffer.alloc(bytes)]));
  if (mode === "fail") process.exitCode = 7;
}

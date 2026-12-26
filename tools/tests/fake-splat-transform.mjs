// Stand-in for splat-transform. Reject incorrect argument order and output suffixes.
import assert from "node:assert/strict";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, dirname, join } from "node:path";

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE || "";
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\n");
console.error("fake converter diagnostic");
if (args.includes("--info=json")) {
  assert.deepEqual(args.slice(1), ["--info=json", "null"]);
  readFileSync(args[0]);
  const lodCounts = mode === "wrong-count" ? [1] : /\.lcc2?$/i.test(args[0]) ? JSON.parse(process.env.FAKE_COUNTS || "[2,1]") : [2];
  console.log(JSON.stringify({ numGaussians: lodCounts[0], lodCounts, shBands: 3 }));
} else if (args.at(-1).endsWith(".spz")) {
  const [src, out] = args;
  assert.equal(args.length, 2);
  assert.match(src, /\.ply$/);
  assert.match(out, /\.scan\.part-[0-9a-f]{32}\.spz$/);
  readFileSync(src);
  // The start of an SPZ v4: magic, version, count, degree, fractional bits.
  const header = Buffer.alloc(16);
  header.write("NGSP");
  header.writeUInt32LE(4, 4);
  header.writeUInt32LE(2, 8);
  header[13] = 12;
  writeFileSync(out, header);
  if (mode === "fail" || (mode === "fail-sky-spz" && src.endsWith("_sky.ply"))) process.exitCode = 7;
} else if (args[0] === "-g") {
  const [device, cpu, level, src, out] = args;
  assert.equal(args.length, 5);
  assert.deepEqual([device, cpu, level], ["-g", "cpu", "--select-lod=1"]);
  assert.equal(basename(out), "lod-meta.json");
  readFileSync(src);
  writeFileSync(out, "{}");
  if (mode === "env" || mode === "fail-sky" || mode === "crash-sky") {
    const env = join(dirname(out), "env");
    mkdirSync(env);
    writeFileSync(join(env, "meta.json"), "{}");
  }
  if (mode === "fail-export") process.exitCode = 8;
  if (mode === "warn-lcc") console.error("  ! failed to load environment.bin: damaged data");
  if (mode === "warn-lcc2") console.error("  ! failed to load LCC2 environment chunk: damaged data");
  if (mode.startsWith("warn-")) console.error("progress\n".repeat(1200));
} else {
  assert.equal(args.shift(), "--ply-logit-opacity");
  const level = args[0].startsWith("--select-lod=") ? Number(args.shift().split("=")[1]) : 0;
  assert.equal(args.length, 2);
  const [src, out] = args;
  readFileSync(src);
  assert.match(out, /\.part-[\w-]+\.ply$/);
  const tmp = join(dirname(out), "." + basename(out) + "." + process.pid + "." + Date.now() + ".0123456789ab.tmp");
  if (mode === "crash" || (mode === "crash-sky" && basename(src) === "meta.json")) {
    writeFileSync(tmp, "incomplete");
    process.exit(15);
  }
  if (mode === "tree") {
    spawn(process.execPath, ["-e", "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 12000)", tmp],
      { stdio: "ignore" });
    await new Promise(resolve => setTimeout(resolve, 12000));
    throw new Error("Expected to be interrupted");
  }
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
  const data = Buffer.alloc(bytes);
  if (mode.startsWith("position:")) {
    const [, axis, value] = mode.split(":");
    data.writeFloatLE(Number(value), 56 + Number(axis) * 4);
  }
  if (basename(src) === "meta.json" && basename(dirname(src)) === "env") {
    for (let i = 0; i < count; i++) data.writeFloatLE(600, i * 56);
    if (mode === "fail-sky") process.exitCode = 9;
  }
  writeFileSync(tmp, Buffer.concat([Buffer.from(mode === "linear" ? header.replace("opacity", "opacity_linear") : header), data]));
  renameSync(tmp, out);
  if (mode === "fail") process.exitCode = 7;
}

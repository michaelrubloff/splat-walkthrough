import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { bakeRows, BLOCK_ROWS, plyFingerprint, readLayout, type BakeOptions } from "../scripts/plyRows.mts";

const DC = 0.28209479177387814;
const REQUIRED = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ");
const logit = (a: number) => Math.log(a / (1 - a));
type Row = Record<string, number>;
const plain = (i: number): Row => ({ x: i, y: -i / 3, z: 0.1, f_dc_0: 0.2, f_dc_1: -0.4, f_dc_2: 0.9, opacity: logit(0.6),
  scale_0: -4, scale_1: -5.5, scale_2: -3, rot_0: 2, rot_1: 0.2, rot_2: -0.4, rot_3: 0.6 });

function ply(rows: Row[], { extra = [], comments = [], header = (h: string) => h }: { extra?: string[]; comments?: string[]; header?: (h: string) => string } = {}) {
  const columns = [...REQUIRED.slice(0, 6), ...extra, ...REQUIRED.slice(6)];
  const text = header(["ply", "format binary_little_endian 1.0", `element vertex ${rows.length}`, ...comments.map(c => `comment ${c}`),
    ...columns.map(c => `property float ${c}`), "end_header", ""].join("\n"));
  return Buffer.concat([Buffer.from(text), Buffer.from(new Float32Array(rows.flatMap(r => columns.map(c => r[c] ?? 0))).buffer)]);
}
const rest = (n: number) => Array.from({ length: n }, (_, i) => `f_rest_${i}`);

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ply-rows-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** Change a splat's 14 numbers in place: center 0-2, scales 3-5, quaternion xyzw 6-9, rgb 10-12, opacity 13. */
type Edit = (s: Float32Array, row: number) => void;
const kernel = (edit: Edit) => ({ run(input: Float32Array, output: Float32Array, count: number, first: number) {
  output.set(input.subarray(0, count * 14));
  for (let i = 0; i < count; i++) edit(output.subarray(i * 14, i * 14 + 14), first + i);
} });
async function bake(dir: string, bytes: Buffer, edit: Edit, opts: Partial<BakeOptions> = {}) {
  const from = join(dir, "source.ply"), to = join(dir, "saved.ply");
  writeFileSync(from, bytes);
  const layout = await readLayout(from), source = await open(from, "r"), target = await open(to, "w");
  try {
    const counts = await bakeRows(source, layout, target, { kernel: kernel(edit), id: "0123456789abcdef", ...opts });
    return { counts, layout, from, to, saved: await readRows(to) };
  } finally {
    await source.close();
    await target.close();
  }
}
async function readRows(file: string) {
  const layout = await readLayout(file), bytes = readFileSync(file).subarray(layout.body);
  const names = layout.lines.filter(l => l.startsWith("property ")).map(l => l.split(" ")[2]);
  const rows: Row[] = Array.from({ length: layout.count }, (_, i) => Object.fromEntries(names.map((n, k) => [n, bytes.readFloatLE(i * layout.stride + 4 * k)])));
  return { layout, bytes, rows };
}
const near = (actual: number, expected: number, why: string, tolerance = 1e-5) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${why}: ${actual} is not ${expected}`);

test("a kernel that changes nothing gives the source's rows byte for byte, extra columns included", { timeout: 10000 }, async t => {
  const rows: Row[] = [0, 1, 2, 3].map(i => ({ ...plain(i), nx: 0.3, is_foreground: i, ...Object.fromEntries(rest(9).map((r, k) => [r, k + i])) }));
  rows[2].opacity = Infinity; // a scan may hold an opacity of exactly 1
  const source = ply(rows, { extra: ["nx", "ny", "nz", ...rest(9), "is_foreground"], comments: ["minx -1", "source A scanner"] });
  const { counts, layout, saved } = await bake(folder(t), source, () => {});
  assert.ok(saved.bytes.equals(source.subarray(layout.body)));
  assert.deepEqual(counts, { read: 4, written: 4, changed: 0, dropped: 0, overWhite: 0, shineLimited: 0, notFinite: 0, moved: false });
  assert.ok(saved.layout.lines.includes("comment minx -1"));
});

test("a changed splat changes its own row and only the fields that changed", { timeout: 10000 }, async t => {
  const extra = ["nx", "ny", "nz", ...rest(9), "is_foreground"];
  const rows = [0, 1, 2, 3, 4, 5].map(i => ({ ...plain(i), nx: 0, ny: 1, nz: 0, ...Object.fromEntries(rest(9).map((r, k) => [r, 0.1 * (k + 1)])) }));
  const edits: Edit[] = [() => {}, s => { s[0] += 0.5; }, s => { s[4] *= 2; }, s => {
    // A quarter turn about z, before the splat's own turn: xyzw = (0, 0, s, s) times it.
    const [x, y, z, w] = s.subarray(6, 10), h = Math.SQRT1_2;
    s.set([h * x - h * y, h * y + h * x, h * z + h * w, h * w - h * z], 6);
  }, s => { s[10] = 0.25; s[11] = 0.5; s[12] = 0.75; }, s => { s[13] = 0.25; }];
  const { counts, saved, from } = await bake(folder(t), ply(rows, { extra }), (s, row) => edits[row](s, row));
  const before = (await readRows(from)).rows;
  const differs = (i: number) => Object.keys(before[i]).filter(k => !Object.is(before[i][k], saved.rows[i][k]));
  const colors = ["f_dc_0", "f_dc_1", "f_dc_2"];
  assert.deepEqual([0, 1, 2, 3, 5].map(differs), [[], ["x"], ["scale_1"], ["nx", "ny", "nz", "rot_0", "rot_1", "rot_2", "rot_3"], ["opacity"]]);
  assert.deepEqual(differs(4).filter(k => !k.startsWith("f_rest")), colors);
  near(saved.rows[1].x, 1.5, "x");
  near(saved.rows[2].scale_1, -5.5 + Math.log(2), "scale");
  assert.deepEqual([-1, 0, 0].map((v, k) => Math.abs(saved.rows[3][["nx", "ny", "nz"][k]] - v) < 1e-6), [true, true, true]);
  // Worked by hand: the quarter turn times (2, 0.2, -0.4, 0.6) / |q|, w first.
  const q = [2, 0.2, -0.4, 0.6].map(v => v / Math.hypot(2, 0.2, -0.4, 0.6)), h = Math.SQRT1_2;
  [h * (q[0] - q[3]), h * (q[1] - q[2]), h * (q[2] + q[1]), h * (q[3] + q[0])].forEach((v, k) => near(saved.rows[3][`rot_${k}`], v, `rot_${k}`));
  [0.25, 0.5, 0.75].forEach((v, k) => near(0.5 + DC * saved.rows[4][colors[k]], v, colors[k]));
  near(saved.rows[5].opacity, logit(0.25), "opacity");
  assert.equal(counts.changed, 5);
  assert.equal(counts.moved, true);
});

test("view-dependent color follows the effect's own change of color", { timeout: 10000 }, async t => {
  for (const bands of [0, 9, 24, 45, 72]) {
    const names = rest(bands), n = bands / 3;
    const row = { ...plain(0), ...Object.fromEntries(names.map((r, k) => [r, 0.01 * (k + 1)])) };
    const value = (channel: number, k: number) => 0.01 * (channel * n + k + 1);
    // Every output channel takes a share of every input channel: written by hand, not by the bake.
    const mix = [[0.5, 0.25, 0], [0, 0.5, 0.1], [0.2, 0, 0.3]];
    const { saved, counts } = await bake(folder(t), ply([row], { extra: names }), s => {
      s.set(mix.map(m => m[0] * s[10] + m[1] * s[11] + m[2] * s[12]), 10);
    });
    for (let c = 0; c < 3; c++) for (let k = 0; k < n; k++) {
      near(saved.rows[0][`f_rest_${c * n + k}`], mix[c][0] * value(0, k) + mix[c][1] * value(1, k) + mix[c][2] * value(2, k), `degree of ${bands}, ${c}, ${k}`, 1e-4);
    }
    assert.equal(counts.shineLimited, 0);
    // An effect that lays a fixed color over the splat leaves it no view-dependent color.
    const flat = await bake(folder(t), ply([row], { extra: names }), s => { s.set([0.1, 0.2, 0.3], 10); });
    for (const name of names) assert.equal(flat.saved.rows[0][name] + 0, 0);
  }
});

test("a steep change of color cannot make view-dependent color glitter", { timeout: 10000 }, async t => {
  const row = { ...plain(0), ...Object.fromEntries(rest(9).map(r => [r, 0.1])) };
  const { saved, counts } = await bake(folder(t), ply([row, { ...plain(1) }], { extra: rest(9) }), s => { s[10] = s[10] * 40 - s[11] * 10; });
  // The first row of the matrix sums to 50 and is held to 1.25, in proportion: (40 - 10) / 50 * 1.25.
  near(saved.rows[0].f_rest_0, 0.1 * 0.75, "held", 1e-4);
  near(saved.rows[0].f_rest_3, 0.1, "the other channels", 1e-4);
  assert.equal(counts.shineLimited, 1, "a splat with no view-dependent color is not counted");
});

test("only splats the effect itself hides are dropped", { timeout: 10000 }, async t => {
  const rows = [0, 1, 2, 3].map(plain);
  rows[1].opacity = logit(0.001); // faint already
  const edit: Edit = (s, row) => { if (row !== 0) s[13] = row === 3 ? 0 : s[13] * 0.004; };
  const { saved, counts } = await bake(folder(t), ply(rows), edit);
  assert.deepEqual(saved.rows.map(r => r.x), [0, 1]);
  assert.deepEqual([counts.written, counts.dropped, counts.moved], [2, 2, true]);
  const all = await bake(folder(t), ply(rows), edit, { keepAll: true });
  assert.deepEqual(all.saved.rows.map(r => r.x), [0, 1, 2, 3]);
  near(all.saved.rows[3].opacity, logit(1e-6), "an opacity of 0 is written as a finite number", 1e-3);
  assert.equal(all.counts.dropped, 0);
  await assert.rejects(bake(folder(t), ply([plain(0), plain(2)]), s => { s[13] = 0; }), /every splat/);
});

test("rows keep their numbers across blocks and dropped rows leave no gap", { timeout: 60000 }, async t => {
  const n = BLOCK_ROWS + 5;
  const rows = Array.from({ length: n }, (_, i) => plain(i));
  const seen: number[] = [];
  const { saved, counts } = await bake(folder(t), ply(rows), (s, row) => {
    if (row % BLOCK_ROWS < 2) seen.push(row);
    if (row === 1 || row === BLOCK_ROWS + 1) s[13] = 0;
    else s[1] = row;
  });
  assert.deepEqual(seen, [0, 1, BLOCK_ROWS, BLOCK_ROWS + 1]);
  assert.deepEqual([counts.read, counts.written, saved.layout.count], [n, n - 2, n - 2]);
  const kept = rows.map((_, i) => i).filter(i => i !== 1 && i !== BLOCK_ROWS + 1);
  assert.ok(saved.rows.every((r, k) => r.x === kept[k] && r.y === kept[k]));
});

test("colors over white are kept and counted", { timeout: 10000 }, async t => {
  const rows = [0, 1, 2].map(plain);
  rows[2].f_dc_0 = (1.5 - 0.5) / DC;
  const { saved, counts } = await bake(folder(t), ply(rows), (s, row) => { if (row !== 0) s[10] = 1.8; });
  near(0.5 + DC * saved.rows[1].f_dc_0, 1.8, "color");
  assert.equal(counts.overWhite, 1, "a splat already over white is not counted again");
});

test("a result that is not a number keeps the row, and too many stop the save", { timeout: 60000 }, async t => {
  const rows = Array.from({ length: 20000 }, (_, i) => plain(i));
  const { saved, counts, from } = await bake(folder(t), ply(rows), (s, row) => { if (row < 2) s[0] = NaN; else s[0] += 1; });
  assert.deepEqual([counts.notFinite, saved.rows[0], saved.rows[1].x], [2, (await readRows(from)).rows[0], 1]);
  await assert.rejects(bake(folder(t), ply(rows), (s, row) => { if (row < 3) s[0] = Infinity; }), /3 splats.*not finite/);
  // A row that is not finite in the scan itself is carried over and does not count against the effect.
  rows[5].x = NaN;
  const odd = await bake(folder(t), ply(rows), s => { s[1] += 1; });
  assert.equal(odd.counts.notFinite, 0);
  near(odd.saved.rows[5].y, -5 / 3, "y");
});

test("the header has the new count and a comment of its own, and drops bounds that are no longer true", { timeout: 10000 }, async t => {
  const comments = ["minx -1", "maxz 3", "minimum things", "splat-walkthrough saved 00000000000000ff", "source A scanner"];
  const dir = folder(t);
  const { saved, to, layout } = await bake(dir, ply([0, 1].map(plain), { comments }), (s, row) => { if (row) s[13] = 0; });
  assert.equal(layout.saved, true);
  const text = readFileSync(to).subarray(0, saved.layout.body).toString("latin1");
  assert.deepEqual(text.split("\n").filter(l => /comment|element/.test(l)).map(l => l.trimEnd()),
    ["element vertex 1", "comment minimum things", "comment source A scanner", "comment splat-walkthrough saved 0123456789abcdef"]);
  assert.ok(text.endsWith("end_header\n"));
});

test("a saved file never passes for its source, even when only the middle changed", { timeout: 60000 }, async t => {
  const n = 160_000; // over 8 MiB, so the check reads only the ends
  const source = ply(Array.from({ length: n }, (_, i) => plain(i % 1000)));
  assert.ok(source.length > 8 * 2 ** 20);
  const { from, to } = await bake(folder(t), source, (s, row) => { if (row === n / 2) s[10] = 0.9; });
  assert.notEqual(plyFingerprint(from).sha256, plyFingerprint(to).sha256);
  const check = "import json,sys; sys.path.insert(0, sys.argv[1]); import new_scan as n; print(json.dumps([n.same_ply(*sys.argv[2:4]), n.ply_fingerprint(sys.argv[2]), n.ply_fingerprint(sys.argv[3])]))";
  const python = spawnSync(process.platform === "win32" ? "python" : "python3", ["-I", "-c", check, join(import.meta.dirname, "../../tools"), from, to], { encoding: "utf8", timeout: 30000 });
  assert.ifError(python.error);
  assert.equal(python.status, 0, python.stderr);
  const pair = [from, to].map(f => { const { size, sha256 } = plyFingerprint(f); return [size, sha256]; });
  assert.deepEqual(JSON.parse(python.stdout), [false, ...pair]);
});

test("an unusual PLY is refused by its first problem", { timeout: 10000 }, async t => {
  const dir = folder(t), file = join(dir, "odd.ply"), rows = [plain(0)];
  const cases: [Buffer, RegExp][] = [
    [Buffer.from("solid"), /not a PLY/],
    [ply(rows, { header: h => h.replace("binary_little_endian", "ascii") }), /binary_little_endian/],
    [ply(rows, { header: h => h.replace("property float opacity\n", "") }), /no opacity/],
    [ply(rows, { header: h => h.replace("float opacity", "uchar opacity") }), /4 bytes/],
    [ply(rows, { header: h => h.replace("float opacity", "uint opacity") }), /opacity.*float/],
    [ply(rows, { header: h => h.replace("property float x", "property float y") }), /twice/],
    [ply(rows, { header: h => h.replace("end_header", "element face 1\nproperty list uchar int v\nend_header") }), /face/],
    [ply(rows, { header: h => h.replace("end_header\n", "end_header\r\n") }), /line/],
    [ply(rows, { extra: rest(10) }), /f_rest/],
    [ply(rows, { comments: ["x".repeat(70000)] }), /64 KiB/],
    [ply(rows).subarray(0, -4), /cut short/],
    [ply([]), /no splats/],
  ];
  for (const [bytes, message] of cases) {
    writeFileSync(file, bytes);
    await assert.rejects(readLayout(file), message, String(message));
  }
  await assert.rejects(readLayout(join(dir, "missing.ply")), /ENOENT/);
});

test("a stop between blocks ends the save", { timeout: 60000 }, async t => {
  const stop = new AbortController();
  const rows = Array.from({ length: BLOCK_ROWS + 1 }, (_, i) => plain(i));
  await assert.rejects(bake(folder(t), ply(rows), s => { s[0] += 1; stop.abort(new Error("stopped")); }, { signal: stop.signal }), /stopped/);
});

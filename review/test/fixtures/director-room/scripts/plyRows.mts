/**
 * Read a plain splat PLY block by block, let a kernel change each splat and write the result ([save-splat]).
 * A splat the kernel leaves alone keeps its exact bytes, and so does every group of fields that did not change.
 */
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import type { Kernel } from "./glslCpu.mts";

/** Keep colors over white, as the live effect draws them (a lit sign). false clips a changed splat's color at white. */
const OVER_WHITE = true;

export const BLOCK_ROWS = 262_144;
const HEADER_LIMIT = 64 * 1024;
const FINGERPRINT_BYTES = 4 * 2 ** 20;
const REQUIRED = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2".split(" ");
const DC = 0.28209479177387814;
const FLOATS = 14;
const HIDDEN = 1 / 255; // the engine draws nothing below this
const MARK = "comment splat-walkthrough saved ";
const NUDGE = 1 / 64; // the step in base color that measures how an effect treats view-dependent color
const SHINE_LIMIT = 1.25;

export type PlyLayout = {
  count: number; stride: number; body: number; lines: string[];
  /** Each property's place in a row, in 4-byte words. */
  at: Map<string, number>;
  /** How many f_rest_ values a row has. */
  rest: number;
  /** This file was itself written by a save. */
  saved: boolean;
};
export type BakeCounts = {
  read: number; written: number; changed: number; dropped: number; overWhite: number; shineLimited: number; notFinite: number;
  /** Something other than color changed: a splat's place, size, turn or opacity, or a splat was dropped. */
  moved: boolean;
};
export type BakeOptions = {
  kernel: Pick<Kernel, "run">;
  /** 16 hex digits that make this file's header its own. */
  id: string;
  keepAll?: boolean; signal?: AbortSignal; onProgress?: (share: number) => void;
};

/** The size and hash of new_scan.ply_fingerprint: the whole file when small, or its first and last 4 MiB. */
export function plyFingerprint(path: string): { size: number; sha256: string } {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd), hash = createHash("sha256"), chunk = Buffer.alloc(FINGERPRINT_BYTES);
    const take = (from: number, to: number) => {
      while (from < to) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, to - from), from);
        if (!n) throw new Error(`${path}: the file changed while it was read`);
        hash.update(chunk.subarray(0, n));
        from += n;
      }
    };
    if (size <= 2 * FINGERPRINT_BYTES) take(0, size);
    else {
      take(0, FINGERPRINT_BYTES);
      take(size - FINGERPRINT_BYTES, size);
    }
    return { size, sha256: hash.digest("hex") };
  } finally { closeSync(fd); }
}

export async function readLayout(path: string): Promise<PlyLayout> {
  const refuse = (why: string): never => { throw new Error(`${path}: ${why}. Saving a splat needs the plain PLY that new_scan.py links into public/`); };
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(HEADER_LIMIT);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    if (head.toString("latin1", 0, 4) !== "ply\n") return refuse("not a PLY with plain line ends");
    const end = head.subarray(0, bytesRead).indexOf("\nend_header\n");
    if (end < 0) return refuse(head.subarray(0, bytesRead).includes("\nend_header\r") ? "the header's line ends are not plain" : "the header does not end within 64 KiB");
    const body = end + "\nend_header\n".length, lines = head.toString("latin1", 0, end).split("\n");
    if (lines[1]?.trim() !== "format binary_little_endian 1.0") return refuse("the format is not binary_little_endian 1.0");
    const at = new Map<string, number>(), types = new Map<string, string>();
    let element = "", count = -1;
    for (const line of lines.slice(2)) {
      const [keyword, ...words] = line.trim().split(/\s+/);
      if (keyword === "element") {
        element = words[0];
        if (element !== "vertex" || count >= 0 || !/^\d{1,10}$/.test(words[1] ?? "") || words.length !== 2) return refuse(`unsupported element ${JSON.stringify(words.join(" ").slice(0, 40))}`);
        count = Number(words[1]);
      } else if (keyword === "property") {
        const [type, name] = words;
        if (!element || words.length !== 2 || !["float", "float32", "int", "int32", "uint", "uint32"].includes(type)) {
          return refuse(`every property must be one value of 4 bytes, not ${JSON.stringify(words.join(" ").slice(0, 40))}`);
        }
        if (at.has(name)) return refuse(`the property ${JSON.stringify(name.slice(0, 40))} is there twice`);
        types.set(name, type);
        at.set(name, at.size);
      }
    }
    for (const name of REQUIRED) if (!at.has(name)) return refuse(`there is no ${name}`);
    let rest = 0;
    while (at.has(`f_rest_${rest}`)) rest++;
    for (const name of [...REQUIRED, "nx", "ny", "nz", ...Array.from({ length: rest }, (_, k) => `f_rest_${k}`)]) {
      if (at.has(name) && !types.get(name)!.startsWith("float")) return refuse(`${name} is not a float`);
    }
    if (![0, 9, 24, 45, 72].includes(rest)) return refuse(`${rest} f_rest values are not whole degrees of view-dependent color`);
    if (count <= 0) return refuse("there are no splats");
    const stride = at.size * 4;
    if ((await file.stat()).size < body + count * stride) return refuse("the file is cut short");
    return { count, stride, body, lines, at, rest, saved: lines.some(l => l.startsWith(MARK)) };
  } finally { await file.close(); }
}

/** The new header. `room` pads it to one length, so it can be completed once the count is known. */
function header(layout: PlyLayout, id: string, count: number, moved: boolean, room?: number) {
  const lines = layout.lines.filter(l => !l.startsWith(MARK) && !(moved && /^comment (?:min|max)[xyz]\s/.test(l)))
    .map(l => /^\s*element\s/.test(l) ? `element vertex ${count}` : l);
  const text = [...lines, MARK + id, "end_header", ""].join("\n");
  return room === undefined ? text : text.replace(MARK + id, MARK + id + " ".repeat(room - text.length));
}

async function readAll(file: FileHandle, bytes: Uint8Array, position: number) {
  for (let done = 0; done < bytes.length;) {
    const { bytesRead } = await file.read(bytes, done, bytes.length - done, position + done);
    if (!bytesRead) throw new Error("The scan was cut short while it was read.");
    done += bytesRead;
  }
}
async function writeAll(file: FileHandle, bytes: Uint8Array, position: number) {
  for (let done = 0; done < bytes.length;) done += (await file.write(bytes, done, bytes.length - done, position + done)).bytesWritten;
}

export async function bakeRows(source: FileHandle, layout: PlyLayout, target: FileHandle, opts: BakeOptions): Promise<BakeCounts> {
  if (!/^[0-9a-f]{16}$/.test(opts.id)) throw new Error("bakeRows needs an id of 16 hex digits");
  const { at, count, rest } = layout, width = layout.stride / 4, coefficients = rest / 3;
  const column = (name: string) => at.get(name)!;
  const [X, Y, Z] = ["x", "y", "z"].map(column), OPACITY = column("opacity");
  const [S0, S1, S2] = [0, 1, 2].map(k => column(`scale_${k}`)), [W, QX, QY, QZ] = [0, 1, 2, 3].map(k => column(`rot_${k}`));
  const [R, G, B] = [0, 1, 2].map(k => column(`f_dc_${k}`)), REST = Array.from({ length: rest }, (_, k) => column(`f_rest_${k}`));
  const NORMAL = ["nx", "ny", "nz"].every(n => at.has(n)) ? ["nx", "ny", "nz"].map(column) : undefined;
  const counts: BakeCounts = { read: 0, written: 0, changed: 0, dropped: 0, overWhite: 0, shineLimited: 0, notFinite: 0, moved: false };
  const most = Math.min(count, BLOCK_ROWS), rows = new Float32Array(most * width);
  const input = new Float32Array(most * FLOATS), output = new Float32Array(most * FLOATS);
  const nudged = rest ? [0, 1, 2].map(() => new Float32Array(most * FLOATS)) : [];
  const matrix = new Float64Array(9), shine = new Float64Array(3);
  const room = header(layout, opts.id, count, false).length;
  if (room > HEADER_LIMIT) throw new Error("The scan's header has no room for another comment.");
  let position = room;
  const differs = (a: number, b: number) => Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(b));

  for (let first = 0; first < count; first += most) {
    opts.signal?.throwIfAborted();
    const n = Math.min(most, count - first), bytes = new Uint8Array(rows.buffer, 0, n * layout.stride);
    await readAll(source, bytes, layout.body + first * layout.stride);
    // Decode as the engine does (src/plyStream.ts vertexDecoder).
    for (let i = 0, r = 0, s = 0; i < n; i++, r += width, s += FLOATS) {
      input[s] = rows[r + X]; input[s + 1] = rows[r + Y]; input[s + 2] = rows[r + Z];
      input[s + 3] = Math.exp(rows[r + S0]); input[s + 4] = Math.exp(rows[r + S1]); input[s + 5] = Math.exp(rows[r + S2]);
      const x = rows[r + QX], y = rows[r + QY], z = rows[r + QZ], w = rows[r + W], length = Math.sqrt(x * x + y * y + z * z + w * w);
      const turned = length > 0;
      input[s + 6] = turned ? x / length : 0; input[s + 7] = turned ? y / length : 0;
      input[s + 8] = turned ? z / length : 0; input[s + 9] = turned ? w / length : 1;
      input[s + 10] = 0.5 + DC * rows[r + R]; input[s + 11] = 0.5 + DC * rows[r + G]; input[s + 12] = 0.5 + DC * rows[r + B];
      input[s + 13] = 1 / (1 + Math.exp(-rows[r + OPACITY]));
    }
    opts.kernel.run(input, output, n, first);
    let recolored = false;
    for (let s = 10; rest && s < n * FLOATS && !recolored; s += FLOATS) {
      recolored = differs(output[s], input[s]) || differs(output[s + 1], input[s + 1]) || differs(output[s + 2], input[s + 2]);
    }
    if (recolored) for (let c = 0; c < 3; c++) {
      for (let s = 10 + c; s < n * FLOATS; s += FLOATS) input[s] += NUDGE;
      opts.kernel.run(input, nudged[c], n, first);
      for (let i = 0, r = 0, s = 10 + c; i < n; i++, r += width, s += FLOATS) input[s] = 0.5 + DC * rows[r + [R, G, B][c]];
    }

    let kept = 0;
    for (let i = 0, r = 0, s = 0; i < n; i++, r += width, s += FLOATS) {
      let fromScan = true, finite = true;
      for (let k = 0; k < FLOATS; k++) {
        fromScan &&= Number.isFinite(input[s + k]);
        finite &&= Number.isFinite(output[s + k]);
      }
      if (recolored) for (let c = 0; c < 3; c++) for (let k = 10; k < 13; k++) finite &&= Number.isFinite(nudged[c][s + k]);
      if (fromScan && !finite) counts.notFinite++;
      if (fromScan && finite) {
        const alpha = output[s + 13], faded = differs(alpha, input[s + 13]);
        if (faded && alpha < HIDDEN && input[s + 13] >= HIDDEN && !opts.keepAll) {
          counts.dropped++;
          continue;
        }
        const shifted = differs(output[s], input[s]) || differs(output[s + 1], input[s + 1]) || differs(output[s + 2], input[s + 2]);
        if (shifted) { rows[r + X] = output[s]; rows[r + Y] = output[s + 1]; rows[r + Z] = output[s + 2]; }
        let sized = false;
        // Sizes are fractions of a meter, so theirs is a share of the size.
        for (let k = 3; k < 6; k++) if (Math.abs(output[s + k] - input[s + k]) > 1e-6 * input[s + k]) {
          rows[r + [S0, S1, S2][k - 3]] = Math.log(Math.max(output[s + k], 1e-30));
          sized = true;
        }
        const [x, y, z, w] = [output[s + 6], output[s + 7], output[s + 8], output[s + 9]];
        const turned = differs(x, input[s + 6]) || differs(y, input[s + 7]) || differs(z, input[s + 8]) || differs(w, input[s + 9]);
        if (turned) {
          rows[r + QX] = x; rows[r + QY] = y; rows[r + QZ] = z; rows[r + W] = w;
          if (NORMAL) turnNormal(rows, r, NORMAL, output.subarray(s + 6, s + 10), input.subarray(s + 6, s + 10));
        }
        if (faded) {
          const a = Math.min(Math.max(alpha, 1e-6), 1 - 1e-6);
          rows[r + OPACITY] = Math.log(a / (1 - a));
        }
        const colored = differs(output[s + 10], input[s + 10]) || differs(output[s + 11], input[s + 11]) || differs(output[s + 12], input[s + 12]);
        if (colored) {
          let over = false, was = false;
          for (let k = 0; k < 3; k++) {
            const v = output[s + 10 + k];
            over ||= v > 1;
            was ||= input[s + 10 + k] > 1;
            rows[r + [R, G, B][k]] = ((OVER_WHITE ? v : Math.min(v, 1)) - 0.5) / DC;
          }
          if (over && !was) counts.overWhite++;
          if (rest) recolorShine(r, s);
        }
        if (shifted || sized || turned || faded || colored) counts.changed++;
        counts.moved ||= shifted || sized || turned || faded;
      }
      if (kept !== i) rows.copyWithin(kept * width, r, r + width);
      kept++;
    }
    await writeAll(target, bytes.subarray(0, kept * layout.stride), position);
    position += kept * layout.stride;
    counts.read += n;
    counts.written += kept;
    opts.onProgress?.(counts.read / count);
  }
  if (counts.notFinite > counts.read / 10_000) {
    throw new Error(`The effects gave ${counts.notFinite.toLocaleString("en-US")} splats a value that is not finite. Nothing was saved.`);
  }
  if (!counts.written) throw new Error("The effects hide every splat at this moment, so there is nothing to save. Choose another --time.");
  counts.moved ||= counts.dropped > 0;
  opts.signal?.throwIfAborted();
  await writeAll(target, Buffer.from(header(layout, opts.id, counts.written, counts.moved, room), "latin1"), 0);
  return counts;

  /**
   * The file keeps view-dependent color apart from base color, while an effect acts on their sum. Measure how a small
   * step in each channel comes out of the effect, and pass the coefficients through the same 3x3 change.
   */
  function recolorShine(r: number, s: number) {
    let any = false;
    for (let k = 0; k < rest && !any; k++) any = rows[r + REST[k]] !== 0;
    if (!any) return;
    let limited = false;
    for (let to = 0; to < 3; to++) {
      let sum = 0;
      for (let from = 0; from < 3; from++) sum += Math.abs(matrix[to * 3 + from] = (nudged[from][s + 10 + to] - output[s + 10 + to]) / NUDGE);
      if (sum <= SHINE_LIMIT) continue;
      for (let from = 0; from < 3; from++) matrix[to * 3 + from] *= SHINE_LIMIT / sum;
      limited = true;
    }
    if (limited) counts.shineLimited++;
    for (let k = 0; k < coefficients; k++) {
      for (let from = 0; from < 3; from++) shine[from] = rows[r + REST[from * coefficients + k]];
      for (let to = 0; to < 3; to++) {
        rows[r + REST[to * coefficients + k]] = matrix[to * 3] * shine[0] + matrix[to * 3 + 1] * shine[1] + matrix[to * 3 + 2] * shine[2];
      }
    }
  }
}

/** Turn a stored normal by the turn that takes the quaternion `from` to `to`. A scan without normals stores zeros. */
function turnNormal(rows: Float32Array, r: number, at: number[], to: Float32Array, from: Float32Array) {
  const v = at.map(k => rows[r + k]);
  if (!v.some(x => x !== 0)) return;
  const [ax, ay, az, aw] = to, [bx, by, bz, bw] = [-from[0], -from[1], -from[2], from[3]];
  const x = aw * bx + bw * ax + ay * bz - az * by, y = aw * by + bw * ay + az * bx - ax * bz;
  const z = aw * bz + bw * az + ax * by - ay * bx, w = aw * bw - ax * bx - ay * by - az * bz;
  const [tx, ty, tz] = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  const out = [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
  at.forEach((k, i) => { rows[r + k] = out[i]; });
}

import { Encoding, Splats } from "@sparkjsdev/radix/core";
import { Vector3 } from "three/webgpu";
import type { PlaceObject } from "./phone.ts";

type Capture = Extract<PlaceObject, { kind: "capture" }>;
type Grid = ReturnType<typeof buildGrid>;
const grids = new WeakMap<Capture, Grid>();

// A PLY's extended splats already have float centers and half-float log scales.
// Reuse those words in place. The table uses doubles to match the linear picker's radii.
let scales: Float64Array | undefined;
function geometry(capture: Capture) {
  const { bundle } = Splats.get(capture.data);
  const matrix = capture.matrix.clone();
  const scale = matrix.getMaxScaleOnAxis();
  const channels = bundle.channels;
  if ("extA" in channels) {
    const xyz = Encoding.floatView(channels.extA.data);
    const b = channels.extB.data;
    const table = scales ??= Float64Array.from({ length: 65536 }, (_, h) => Math.exp(Encoding.decodeHalf(h)));
    return {
      matrix,
      center: (i: number, p: Vector3) => p.fromArray(xyz, 4 * i).applyMatrix4(matrix),
      radius: (i: number) => {
        const xy = b[4 * i + 1];
        return scale * Math.max(table[xy & 65535], table[xy >>> 16], table[b[4 * i + 2] & 65535]);
      },
    };
  }
  const row = Splats.makeExtSplat();
  const decode = Splats.decoder(bundle);
  return {
    matrix,
    center: (i: number, p: Vector3) => { Splats.loadCenter(bundle, i, p); return p.applyMatrix4(matrix); },
    radius: (i: number) => {
      decode(i, row);
      return scale * Math.max(row.scales.x, row.scales.y, row.scales.z);
    },
  };
}

// The first click builds this place's grid and can take about a second for ten million splats.
// Offsets and indices are the only retained index arrays. The last bucket holds uncommon
// splats wider in radius than a cell, so one outlier never widens every ray's neighborhood.
function buildGrid(capture: Capture) {
  const reader = geometry(capture);
  const { leaves } = capture;
  const count = capture.object.count;
  const low = new Vector3(Infinity, Infinity, Infinity);
  const high = new Vector3(-Infinity, -Infinity, -Infinity);
  const p = new Vector3();
  for (let k = 0; k < count; k++) {
    reader.center(leaves ? leaves[k] : k, p);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
    low.min(p);
    high.max(p);
  }
  if (high.x < low.x) {
    low.set(0, 0, 0);
    high.set(0, 0, 0);
  }
  const span = high.sub(low);
  // Fit a cubic cell to the desired number of buckets, including flat or narrow captures.
  const cells = (extent: number, width: number) => Math.max(1, Math.ceil(extent / width));
  const upperExtent = Math.max(span.x, span.y, span.z);
  let lower = 0, width = upperExtent || 1;
  const budget = Math.max(1, Math.ceil(count / 32));
  for (let i = 0; i < 32 && upperExtent > 0; i++) {
    const w = (lower + width) / 2;
    if (cells(span.x, w) * cells(span.y, w) * cells(span.z, w) <= budget) width = w;
    else lower = w;
  }
  const dims = [cells(span.x, width), cells(span.y, width), cells(span.z, width)];
  const [nx, ny, nz] = dims;
  const large = nx * ny * nz;
  const offsets = new Uint32Array(large + 2);
  const buckets = new Uint32Array(count);
  const coord = (value: number, min: number, size: number) => Math.min(size - 1, Math.floor((value - min) / width));
  for (let k = 0; k < count; k++) {
    const i = leaves ? leaves[k] : k;
    reader.center(i, p);
    let cell = large;
    if (reader.radius(i) <= width && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
      cell = coord(p.x, low.x, nx) + nx * (coord(p.y, low.y, ny) + ny * coord(p.z, low.z, nz));
    }
    buckets[k] = cell;
    offsets[cell + 1]++;
  }
  for (let i = 1; i < offsets.length; i++) offsets[i] += offsets[i - 1];
  const cursor = offsets.slice(0, -1);
  const indices = new Uint32Array(count);
  for (let k = 0; k < count; k++) indices[cursor[buckets[k]]++] = leaves ? leaves[k] : k;
  return { ...reader, low, width, dims, large, offsets, indices };
}

function nearestInGrid(grid: Grid, origin: Vector3, axis: Vector3) {
  let nearest = Infinity;
  const delta = new Vector3();
  const check = (cell: number) => {
    for (let j = grid.offsets[cell]; j < grid.offsets[cell + 1]; j++) {
      const i = grid.indices[j];
      grid.center(i, delta).sub(origin);
      const distance = delta.dot(axis);
      if (distance < 0 || distance >= nearest) continue;
      const radius = grid.radius(i);
      if (delta.addScaledVector(axis, -distance).lengthSq() <= radius * radius) nearest = distance;
    }
  };
  check(grid.large);
  const { dims, width } = grid;
  const low = grid.low.toArray(), o = origin.toArray(), d = axis.toArray();
  let enter = 0, exit = nearest;
  // Include a one-cell shell for rays that miss the box of centers but touch a splat.
  for (let a = 0; a < 3; a++) {
    const min = low[a] - width, max = low[a] + (dims[a] + 1) * width;
    if (d[a] === 0) {
      if (o[a] < min || o[a] > max) return nearest;
    } else {
      const t0 = (min - o[a]) / d[a], t1 = (max - o[a]) / d[a];
      enter = Math.max(enter, Math.min(t0, t1));
      exit = Math.min(exit, Math.max(t0, t1));
    }
  }
  if (enter > exit) return nearest;
  const cell = d.map((v, a) => Math.max(-1, Math.min(dims[a], Math.floor((o[a] + enter * v - low[a]) / width))));
  const step = d.map(Math.sign);
  const dt = d.map(v => width / Math.abs(v));
  const next = d.map((v, a) => v === 0 ? Infinity : (low[a] + (cell[a] + (v > 0 ? 1 : 0)) * width - o[a]) / v);
  const visited = new Set<number>();
  for (;;) {
    for (let z = Math.max(0, cell[2] - 1); z <= Math.min(dims[2] - 1, cell[2] + 1); z++) {
      for (let y = Math.max(0, cell[1] - 1); y <= Math.min(dims[1] - 1, cell[1] + 1); y++) {
        for (let x = Math.max(0, cell[0] - 1); x <= Math.min(dims[0] - 1, cell[0] + 1); x++) {
          const id = x + dims[0] * (y + dims[1] * z);
          if (!visited.has(id)) { visited.add(id); check(id); }
        }
      }
    }
    const a = next[0] <= next[1] && next[0] <= next[2] ? 0 : next[1] <= next[2] ? 1 : 2;
    // A neighboring center may project into a later cell. Stop only once the ray
    // has covered every possible projection closer than the best one found.
    if (next[a] >= Math.min(exit, nearest)) return nearest;
    cell[a] += step[a];
    if (cell[a] < -1 || cell[a] > dims[a]) return nearest;
    next[a] += dt[a];
  }
}

export function pickIndexedCapture(capture: Capture, origin: Vector3, direction: Vector3) {
  const axis = direction.clone().normalize();
  if (!axis.lengthSq() || !Number.isFinite(origin.lengthSq())) return null;
  let grid = grids.get(capture);
  if (!grid || !grid.matrix.equals(capture.matrix)) {
    grid = buildGrid(capture);
    grids.set(capture, grid);
  }
  const distance = nearestInGrid(grid, origin, axis);
  return Number.isFinite(distance) ? { point: origin.clone().addScaledVector(axis, distance), distance } : null;
}

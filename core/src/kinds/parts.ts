/**
 * Solids as plain arrays, for pieces made of hardware: no three.js and no DOM, so their tests (and scripts/export-gfx.mts)
 * read them under Node. Every solid is closed, its triangles wound counterclockwise seen from outside. Meters.
 */
import type { V3 } from "../gfxPlan.ts";

export type Part = { position: number[]; normal: number[]; index: number[] };

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: V3): V3 => { const n = length(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
/** Two unit vectors square to `z` (a unit vector), so [x, y, z] is a right-handed basis. */
export function basisAlong(z: V3): [V3, V3, V3] {
  const x = unit(cross(Math.abs(z[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], z));
  return [x, cross(z, x), z];
}
/** A right-handed basis whose y is `up` (a unit vector): stands a lathe along it. */
export function upright(up: V3): [V3, V3, V3] { const [x] = basisAlong(up); return [x, up, cross(x, up)]; }

const empty = (): Part => ({ position: [], normal: [], index: [] });
function quad(out: Part, corners: V3[]) {
  const from = out.position.length / 3, n = unit(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])));
  for (const c of corners) { out.position.push(...c); out.normal.push(...n); }
  out.index.push(from, from + 1, from + 2, from, from + 2, from + 3);
}

const CREASE = Math.cos(Math.PI / 5); // two runs of a profile that turn less than this share a smooth edge
/**
 * A profile of [radius, height] points turned about the y axis: it goes up the outside, from the axis back to the axis,
 * or closes on itself (a ring, a shell with a thickness). `flat` leaves each of the `segments` sides flat (four make a
 * square tower, its corners on the x and z axes).
 */
export function lathe(profile: [r: number, y: number][], segments: number, flat = false): Part {
  const out = empty();
  const runs = profile.slice(1).map((p, i) => ({ a: profile[i], b: p })).filter(({ a, b }) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9);
  const slope = runs.map(({ a, b }) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[1] - a[1]) / l, (a[0] - b[0]) / l]; });
  const closed = profile[0][0] > 1e-9 && Math.hypot(profile[0][0] - profile.at(-1)![0], profile[0][1] - profile.at(-1)![1]) < 1e-9;
  /** The normal where run i meets run j, seen from run i: shared across a gentle turn. */
  const shared = (i: number, j: number) => {
    const s = slope[i], t = slope[j];
    if (!t || s[0] * t[0] + s[1] * t[1] < CREASE) return s;
    const l = Math.hypot(s[0] + t[0], s[1] + t[1]);
    return [(s[0] + t[0]) / l, (s[1] + t[1]) / l];
  };
  const angle = (k: number) => { const t = ((k % segments) / segments) * 2 * Math.PI; return [Math.cos(t), Math.sin(t)]; };
  runs.forEach(({ a, b }, i) => {
    const wrap = (j: number) => closed ? (j + runs.length) % runs.length : j;
    const na = flat ? slope[i] : shared(i, wrap(i - 1)), nb = flat ? slope[i] : shared(i, wrap(i + 1));
    for (let k = 0; k < segments; k++) {
      const [c0, s0] = angle(k), [c1, s1] = angle(k + 1);
      const at = ([r, y]: [number, number], c: number, s: number): V3 => [r * c, y, r * s];
      const corners = [at(a, c0, s0), at(b, c0, s0), at(b, c1, s1), at(a, c1, s1)];
      const pole = a[0] <= 1e-9 ? 0 : b[0] <= 1e-9 ? 2 : -1; // a corner that would repeat its neighbor on the axis
      const use = pole === 0 ? [0, 1, 2] : pole === 2 ? [0, 1, 3] : [0, 1, 2, 3];
      const mid = 2 * Math.PI * (k + 0.5) / segments, inset = Math.cos(Math.PI / segments);
      const side = unit([slope[i][0] * Math.cos(mid), slope[i][1] * inset, slope[i][0] * Math.sin(mid)]);
      const from = out.position.length / 3;
      for (const v of use) {
        const [c, s] = v < 2 ? [c0, s0] : [c1, s1], n = v === 0 || v === 3 ? na : nb;
        const onAxis = v === pole || (pole === 2 && v === 1);
        out.position.push(...corners[v]);
        out.normal.push(...(flat ? side : unit(onAxis && Math.abs(n[0]) < 1e-9 ? [0, n[1], 0] : [n[0] * c, n[1], n[0] * s])));
      }
      out.index.push(from, from + 1, from + 2);
      if (use.length === 4) out.index.push(from, from + 2, from + 3);
    }
  });
  return out;
}

/** Rings of `segments` points round a path, joined in the path's order; `loop` joins the last to the first. */
function sweep(path: V3[], radius: number, segments: number, loop: boolean): Part {
  const points = path.filter((p, i) => i === 0 || length(sub(p, path[i - 1])) > 1e-7);
  if (loop && length(sub(points[0], points.at(-1)!)) <= 1e-7) points.pop();
  if (points.length < 2) throw new Error("a tube needs two different points");
  const n = points.length, out = empty();
  const steps = points.map((p, i) => unit(sub(points[(i + 1) % n], p)));
  const tangent = (i: number): V3 => {
    if (!loop && i === 0) return steps[0];
    if (!loop && i === n - 1) return steps[n - 2];
    const a = steps[(i - 1 + n) % n], b = steps[i], sum: V3 = [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    return length(sum) > 1e-6 ? unit(sum) : a;
  };
  // carry the ring's first direction along the path, so it never turns about it
  let x = basisAlong(tangent(0))[0];
  for (let i = 0; i < n; i++) {
    const z = tangent(i), k = dot(x, z), flat: V3 = [x[0] - k * z[0], x[1] - k * z[1], x[2] - k * z[2]];
    x = length(flat) > 1e-6 ? unit(flat) : basisAlong(z)[0];
    const y = cross(z, x);
    for (let s = 0; s < segments; s++) {
      const t = (s / segments) * 2 * Math.PI, c = Math.cos(t), d = Math.sin(t);
      const nrm: V3 = [x[0] * c + y[0] * d, x[1] * c + y[1] * d, x[2] * c + y[2] * d];
      out.normal.push(...nrm);
      out.position.push(...points[i].map((v, a) => v + radius * nrm[a]));
    }
  }
  for (let i = 0; i < (loop ? n : n - 1); i++) for (let s = 0; s < segments; s++) {
    const a = i * segments + s, b = i * segments + (s + 1) % segments, j = ((i + 1) % n) * segments;
    out.index.push(a, b, j + (s + 1) % segments, a, j + (s + 1) % segments, j + s);
  }
  if (!loop) for (const end of [0, n - 1]) {
    const z = tangent(end), sign = end === 0 ? -1 : 1, from = out.position.length / 3;
    const cap: V3 = [sign * z[0], sign * z[1], sign * z[2]];
    out.position.push(...points[end]);
    out.normal.push(...cap);
    for (let s = 0; s < segments; s++) {
      out.position.push(...out.position.slice(3 * (end * segments + s), 3 * (end * segments + s) + 3));
      out.normal.push(...cap);
    }
    for (let s = 0; s < segments; s++) {
      const a = from + 1 + s, b = from + 1 + (s + 1) % segments;
      out.index.push(from, ...(end === 0 ? [b, a] : [a, b]));
    }
  }
  return out;
}

/** A round wire along a path. The index runs along the path (6 * segments a step), so a prefix draws a prefix; the end caps come last. */
export const tube = (path: V3[], radius: number, segments: number): Part => sweep(path, radius, segments, false);
/** A round wire along a path that closes on itself. */
export const loop = (path: V3[], radius: number, segments: number): Part => sweep(path, radius, segments, true);
/** A ring of wire of `radius` (to the wire's middle) in the plane square to `axis`. */
export function ring(center: V3, axis: V3, radius: number, wire: number, steps = 16): Part {
  const [x, y] = basisAlong(unit(axis));
  return loop(Array.from({ length: steps }, (_, k) => {
    const t = (k / steps) * 2 * Math.PI, c = radius * Math.cos(t), s = radius * Math.sin(t);
    return center.map((v, a) => v + x[a] * c + y[a] * s) as V3;
  }), wire, 6);
}

export function box(center: V3, size: V3): Part {
  const [x, y, z] = [0, 1, 2].map(k => [center[k] - size[k] / 2, center[k] + size[k] / 2]);
  const out = empty();
  for (const face of [
    [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
    [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  ]) quad(out, face.map(([i, j, k]) => [x[i], y[j], z[k]] as V3));
  return out;
}

/** A flat pane with a thickness: `corners` counterclockwise as its front is seen, the thickness half each way. */
export function slab(corners: [V3, V3, V3, V3], thickness: number): Part {
  const n = unit(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])));
  const off = (k: number) => corners.map(c => c.map((v, a) => v + k * n[a] * thickness / 2) as V3);
  const front = off(1), back = off(-1), out = empty();
  quad(out, front);
  quad(out, [back[3], back[2], back[1], back[0]]);
  for (let k = 0; k < 4; k++) quad(out, [back[k], back[(k + 1) % 4], front[(k + 1) % 4], front[k]]);
  return out;
}

/** One chain link standing in the xy plane, its long way up: `length` and `width` over all, of wire `wire` thick. */
export function link(length: number, width: number, wire: number): Part {
  const r = (width - wire) / 2, half = Math.max(0, (length - wire) / 2 - r), path: V3[] = [];
  for (const [y, from] of [[half, 0], [-half, Math.PI]]) for (let k = 0; k <= 6; k++) {
    const t = from + (k / 6) * Math.PI;
    path.push([r * Math.cos(t), y + r * Math.sin(t), 0]);
  }
  return loop(path, wire / 2, 6);
}

/** The part moved to `at`, its x, y and z turned onto `basis` (three unit vectors, right-handed). */
export function placed(p: Part, at: V3, basis: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]): Part {
  const turn = (list: number[], o: V3) => {
    const out = new Array<number>(list.length);
    for (let i = 0; i < list.length; i += 3) for (let k = 0; k < 3; k++) {
      out[i + k] = o[k] + list[i] * basis[0][k] + list[i + 1] * basis[1][k] + list[i + 2] * basis[2][k];
    }
    return out;
  };
  return { position: turn(p.position, at), normal: turn(p.normal, [0, 0, 0]), index: [...p.index] };
}

export function merged(parts: Part[]): Part {
  const out = empty();
  for (const p of parts) {
    const from = out.position.length / 3;
    for (const v of p.position) out.position.push(v);
    for (const v of p.normal) out.normal.push(v);
    for (const i of p.index) out.index.push(from + i);
  }
  return out;
}

// Checks on plain-array solids (src/kinds/parts.ts), shared by the tests of the pieces built from them.
import type { Part } from "../src/kinds/parts.ts";

type V3 = [number, number, number];
const at = (list: number[], i: number): V3 => [list[3 * i], list[3 * i + 1], list[3 * i + 2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const trianglesOf = (p: Part): [V3, V3, V3][] =>
  Array.from({ length: p.index.length / 3 }, (_, t) => [0, 1, 2].map(k => at(p.position, p.index[3 * t + k])) as [V3, V3, V3]);
export const volumeOf = (p: Part) => trianglesOf(p).reduce((sum, [a, b, c]) => sum + dot(a, cross(b, c)) / 6, 0);

/** Equal points (to 1e-7 m) as one id each. */
function joined(p: Part): number[] {
  const ids = new Map<string, number>();
  return Array.from({ length: p.position.length / 3 }, (_, i) => {
    const key = at(p.position, i).map(v => Math.round(v * 1e7) + 0).join();
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key)!;
  });
}

/** What is wrong with a solid: open edges, bad indices, normals or triangles, or a winding against its normals. */
export function problemsOf(p: Part): string[] {
  const found = new Set<string>(), count = p.position.length / 3;
  if (p.normal.length !== p.position.length) found.add("normals do not match positions");
  if (p.index.length % 3) found.add("index is not whole triangles");
  if (![...p.position, ...p.normal].every(Number.isFinite)) found.add("a number is not finite");
  if (!p.index.every(i => Number.isInteger(i) && i >= 0 && i < count)) return [...found, "an index is out of range"];
  for (let i = 0; i < count; i++) if (Math.abs(Math.hypot(...at(p.normal, i)) - 1) > 1e-6) found.add("a normal is not unit length");
  const id = joined(p), edges = new Map<string, number>();
  trianglesOf(p).forEach(([a, b, c], t) => {
    const face = cross(sub(b, a), sub(c, a));
    if (!(Math.hypot(...face) > 1e-12)) found.add("a triangle has no area");
    const corners = [0, 1, 2].map(k => p.index[3 * t + k]);
    if (dot(face, corners.reduce((s, i) => s.map((v, k) => v + p.normal[3 * i + k]) as V3, [0, 0, 0] as V3)) <= 0) {
      found.add("a triangle's winding is against its normals");
    }
    for (let k = 0; k < 3; k++) {
      const key = `${id[corners[k]]}>${id[corners[(k + 1) % 3]]}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  });
  for (const [key, n] of edges) if (edges.get(key.split(">").reverse().join(">")) !== n) { found.add("an edge is open"); break; }
  return [...found];
}

/** The distance between two solids' surfaces, 0 where they cross; Infinity past `far`. */
export function gapBetween(a: Part, b: Part, far = 0.01): number {
  const bounds = (tri: V3[]) => [0, 1, 2].map(k => [Math.min(...tri.map(p => p[k])), Math.max(...tri.map(p => p[k]))]);
  const ta = trianglesOf(a).map(tri => ({ tri, b: bounds(tri) })), tb = trianglesOf(b).map(tri => ({ tri, b: bounds(tri) }));
  const all = (list: typeof ta) => [0, 1, 2].map(k => [Math.min(...list.map(t => t.b[k][0])), Math.max(...list.map(t => t.b[k][1]))]);
  const apart = (x: number[][], y: number[][]) => [0, 1, 2].some(k => x[k][0] > y[k][1] + far || y[k][0] > x[k][1] + far);
  if (apart(all(ta), all(tb))) return Infinity;
  let best = Infinity;
  for (const x of ta) for (const y of tb) {
    if (apart(x.b, y.b)) continue;
    for (const [s, t] of [[x.tri, y.tri], [y.tri, x.tri]]) for (let k = 0; k < 3; k++) {
      if (crosses(s[k], s[(k + 1) % 3], t)) return 0;
      best = Math.min(best, toTriangle(s[k], t));
    }
  }
  return best <= far ? best : Infinity;
}
function crosses(p: V3, q: V3, [a, b, c]: V3[]): boolean {
  const d = sub(q, p), e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = dot(e1, h);
  if (Math.abs(det) < 1e-18) return false;
  const s = sub(p, a), u = dot(s, h) / det, w = cross(s, e1), v = dot(d, w) / det, t = dot(e2, w) / det;
  return u >= 0 && v >= 0 && u + v <= 1 && t >= 0 && t <= 1;
}
function toTriangle(p: V3, [a, b, c]: V3[]): number {
  const n = cross(sub(b, a), sub(c, a)), len = Math.hypot(...n) || 1;
  const inside = [[a, b], [b, c], [c, a]].every(([s, t]) => dot(cross(sub(t, s), sub(p, s)), n) >= 0);
  if (inside) return Math.abs(dot(sub(p, a), n)) / len;
  return Math.min(...[[a, b], [b, c], [c, a]].map(([s, t]) => {
    const d = sub(t, s), k = Math.max(0, Math.min(1, dot(sub(p, s), d) / (dot(d, d) || 1)));
    return Math.hypot(...sub(p, s.map((v, i) => v + k * d[i]) as V3));
  }));
}

/** The parts not joined to the first one through parts at most `gap` apart: none when nothing floats. */
export function floating(parts: Part[], gap: number): number[] {
  const seen = new Set([0]), queue = [0];
  while (queue.length) {
    const i = queue.pop()!;
    for (let j = 0; j < parts.length; j++) if (!seen.has(j) && gapBetween(parts[i], parts[j], gap) <= gap) { seen.add(j); queue.push(j); }
  }
  return parts.map((_, i) => i).filter(i => !seen.has(i));
}

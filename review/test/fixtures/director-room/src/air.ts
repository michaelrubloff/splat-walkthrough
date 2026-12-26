import { AIR } from "./weatherMath.ts";

export type AirStamp = { bytes: number; modified: number; frames: number; checksum: number };
export type AirMap = {
  version: 1; stamp: AirStamp; res: number; nx: number; nz: number; x0: number; z0: number;
  ground: number[]; under: (number | null)[]; top: number[]; open: number[];
  airOpen: number[]; airCovered: number[]; walkOpen: number;
};

export function flatAir(datum: number): AirMap {
  return { version: 1, stamp: { bytes: 0, modified: 0, frames: 0, checksum: 0 },
    res: 0.25, nx: 1, nz: 1, x0: 0, z0: 0, ground: [datum], under: [null], top: [datum], open: [1],
    airOpen: Array(3).fill(AIR.fallback), airCovered: Array(3).fill(AIR.fallback), walkOpen: 1 };
}

export function readAir(raw: unknown): AirMap {
  const bad = (key: string): never => { throw Error("air.json: invalid " + key); };
  if (!raw || typeof raw !== "object") bad("map");
  const m = raw as AirMap;
  const example = flatAir(0);
  for (const key of Object.keys(m)) if (!Object.hasOwn(example, key)) bad(key);
  if (m.version !== 1) bad("version");
  if (m.res !== example.res) bad("res");
  for (const k of ["x0", "z0"] as const) if (!Number.isFinite(m[k])) bad(k);
  for (const k of ["nx", "nz"] as const) if (!Number.isInteger(m[k]) || m[k] < 1 || m[k] > 8192) bad(k);
  if (!m.stamp || typeof m.stamp !== "object") bad("stamp");
  for (const k of Object.keys(m.stamp)) if (!Object.hasOwn(example.stamp, k)) bad("stamp." + k);
  for (const k of ["frames", "bytes", "modified", "checksum"] as const) {
    const v = m.stamp[k];
    if (!Number.isFinite(v) || (k !== "checksum" && (!Number.isSafeInteger(v) || v < 0))) bad("stamp." + k);
  }
  const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
  if (!unit(m.walkOpen)) bad("walkOpen");
  for (const k of ["airOpen", "airCovered"] as const) {
    if (!Array.isArray(m[k]) || m[k].length !== 3 || !Array.from(m[k]).every(unit)) bad(k);
  }
  const n = m.nx * m.nz;
  if (n > 4194304) bad("nx * nz");
  for (const k of ["ground", "top", "under", "open"] as const) {
    if (!Array.isArray(m[k]) || m[k].length !== n) bad(k);
  }
  for (let i = 0; i < n; i++) {
    const h = m.ground[i], roof = m.under[i];
    if (!Number.isFinite(h) || Math.abs(h) > 65504) bad("ground");
    if (!Number.isFinite(m.top[i]) || m.top[i] < h || m.top[i] > 65504) bad("top");
    if (roof !== null && (!Number.isFinite(roof) || roof < h + 2.1998 || roof > m.top[i])) bad("under");
    if (!unit(m.open[i])) bad("open");
  }
  return m;
}

export async function loadAir(fileUrl: ((file: string) => string) | undefined, datum: number): Promise<AirMap> {
  if (!fileUrl) return flatAir(datum);
  const response = await fetch(fileUrl("air.json"), { cache: "no-store" });
  if (response.status === 404) return flatAir(datum);
  if (!response.ok) throw Error("air.json: HTTP " + response.status);
  try { return readAir(await response.json()); }
  catch (error) { throw Error("Damaged air.json. Run tools/airmap.py. " + String(error)); }
}

const roofs = new WeakMap<AirMap, Float32Array>();

// The height of the roof line, carried past the roof's edges as far as `open` fades there
// (the map tool blurs cover by the same 0.6 m). The map's own `top` drops to the ground
// at an edge, which would cut an upright line through the air. A large map takes a while,
// and a new fog pass is made for every picture size, so the result is kept with the map.
export function roofHeights(map: AirMap): Float32Array {
  const kept = roofs.get(map);
  if (kept) return kept;
  const { nx, nz, res, under, top } = map;
  const sigma = 0.6 / res, reach = Math.ceil(4 * sigma);
  const kernel = Float64Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-(((i - reach) / sigma) ** 2) / 2));
  const blur = (data: Float32Array, n: number, step: number) => {
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const place = Math.floor(i / step) % n, inside = place >= reach && place < n - reach;
      let sum = 0;
      for (let k = -reach; k <= reach; k++) {
        const to = inside ? k : Math.max(0, Math.min(n - 1, place + k)) - place;
        sum += kernel[k + reach] * data[i + to * step];
      }
      out[i] = sum;
    }
    return out;
  };
  const spread = (value: (i: number) => number) => {
    const data = new Float32Array(top.length);
    for (let i = 0; i < data.length; i++) if (under[i] !== null) data[i] = value(i);
    return blur(blur(data, nx, 1), nz, nx);
  };
  const cover = spread(() => 1), roof = spread(i => top[i]);
  for (let i = 0; i < roof.length; i++) roof[i] = cover[i] > 1e-6 ? roof[i] / cover[i] : top[i];
  roofs.set(map, roof);
  return roof;
}

// Match clamp-to-edge linear sampling at cell centers. A missing underside
// has no interpolated height, so return the nearest cell for that channel.
export function airAt(m: AirMap, x: number, z: number) {
  const u = Math.max(0, Math.min(m.nx - 1, (x - m.x0) / m.res - 0.5));
  const v = Math.max(0, Math.min(m.nz - 1, (z - m.z0) / m.res - 0.5));
  const a = Math.floor(u), b = Math.floor(v), dx = u - a, dz = v - b;
  const row = (data: number[], j: number) => data[j * m.nx + a] * (1 - dx) + data[j * m.nx + Math.ceil(u)] * dx;
  const sample = (data: number[]) => row(data, b) * (1 - dz) + row(data, Math.ceil(v)) * dz;
  return { ground: sample(m.ground), open: sample(m.open), top: sample(m.top),
    under: m.under[Math.round(v) * m.nx + Math.round(u)] };
}

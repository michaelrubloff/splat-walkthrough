/**
 * Places and portals: a film can be made of several captures ("places") joined by portals, with one continuous walk
 * through them. A film of one capture needs none of this: src/scene.json then has no "places" and no "portals", and
 * everything here is the identity.
 *
 * src/scene.json describes the FIRST place at its top level, as for any film, and may add:
 *   "name": "street"            a name for the first place (default "first")
 *   "sky": "scene_sky.ply"      a sky or environment capture in public/, drawn with the first place (same transform)
 *   "added": ["snow.ply"]    extra splats in public/, drawn after the sky with the same transform
 *   "skyNear": 800              how near that sky's dome comes, in the capture's own units, in any direction
 *                               (tools/addplace.py writes it; scripts/fxcheck.mts reads it, with the place's scale)
 *   "far": 8000                 the camera's far plane, meters (default 200; a sky dome is kilometers out)
 *   "extSplats": true           extended-precision splats, for captures hundreds of meters across
 *   "places":  [{ "name", "file", "ply", "sky"?, "scale", "flipX", "rot", "floor", "room"? }, ...]
 *   "portals": [{ "from", "to", "radius", "center",
 *                 "entry": { "at": [u, v], "face": [du, dv] }, "exit": { "at": [u, v], "see": [du, dv] } }, ...]
 * tools/addplace.py links a capture into public/ and adds its entry.
 *
 * Every place is surveyed on its own, exactly like a single capture: its own leveled frame (meters, +Y up, its floor
 * at y = 0, from its scale / flipX / rot / floor) and its own room frame (u, v). A portal is one disc with two ends:
 *   entry  in the `from` place: where it stands, and the side it is first seen from (`face`)
 *   exit   in the `to` place: where the walker comes out, and what is seen through it (`see`)
 * both in that place's room frame. `center` is the disc's height above the floor, the same at both ends, so the
 * floors meet; `radius` is its size fully open.
 *
 * Unfolding: each place is put into the first place's world through the portal that leads to it, so that the portal's
 * two ends are one disc. The walker then walks one continuous path straight through the disc: no camera is ever
 * teleported, and the walker model (src/motion.ts) sees nothing special. Places may overlap in the world; which one is
 * drawn where is decided by the renderer (src/phone.ts): the place the lens is in everywhere, the other place through
 * the open disc. A chain unfolds the same way, each place through its own portal. Out of scope: two portals open at
 * once, and a route that returns to a place it has left (scripts/portalcheck.mts fails both).
 *
 * Runs in Node and in the browser: no DOM, no renderer.
 */
import * as THREE from "three";
import SCENE_JSON from "./scene.json" with { type: "json" };
import FLOOR_JSON from "./generated/floor.json" with { type: "json" };
import FLOORS_JSON from "./generated/floors.json" with { type: "json" };

type Room = { C: number[]; A: number[]; N: number[] };
type PlaceJson = {
  name?: string;
  file?: string;
  sky?: string | null;
  added?: string[] | null;
  scale: number;
  flipX: boolean;
  rot: number[];
  floor: number;
  room?: Room;
};
type PortalJson = {
  from: number | string;
  to: number | string;
  morphOnly?: boolean; // use the pair's transform without a ring or a geometric crossing
  radius: number;
  center: number;
  entry: { at: number[]; face: number[] };
  exit: { at: number[]; see: number[] };
};
type SceneJson = PlaceJson & { far?: number; extSplats?: boolean; places?: PlaceJson[]; portals?: PortalJson[] };
// a floor-height map in a place's own frame (tools/floormap.py, tools/floorplane.py)
type Grid = { res: number; x0: number; z0: number; nx: number; nz: number; h: (number | null)[] };

const S = SCENE_JSON as unknown as SceneJson;
// src/generated/floor.json is the first place's map; floors.json holds the others' by place index ([] = none)
const GRIDS: (Grid | null | undefined)[] = [FLOOR_JSON as Grid, ...(FLOORS_JSON as unknown as (Grid | null)[]).slice(1)];

// Nearest cell, no interpolation, so stair edges stay sharp. No map, or outside it: 0, a flat floor.
const gridAt = (F: Grid | null | undefined, x: number, z: number, onMissing?: () => void): number => {
  if (!F || !F.h || F.h.length === 0) {
    onMissing?.();
    return 0;
  }
  const ix = Math.floor((x - F.x0) / F.res);
  const iz = Math.floor((z - F.z0) / F.res);
  const height = ix < 0 || iz < 0 || ix >= F.nx || iz >= F.nz ? null : F.h[iz * F.nx + ix];
  if (height == null) onMissing?.();
  return height ?? 0;
};

export type Place = {
  index: number;
  name: string;
  files: string[]; // capture, optional sky, then added files
  added?: string[];
  room: Room;
  base: THREE.Matrix4; // capture -> the place's own frame
  unfold: THREE.Matrix4; // the place's own frame -> the world
  matrix: THREE.Matrix4; // capture -> the world
  y0: number; // the world height of the place's floor datum
};
export type Portal = {
  index: number;
  morphOnly?: boolean;
  from: number;
  to: number;
  radius: number;
  center: number; // the disc's center above the floor
  C: THREE.Vector3; // its center in the world
  N: THREE.Vector3; // unit normal, horizontal, pointing to the `from` side
  matrix: THREE.Matrix4; // its frame in the world: +Z = N, +Y up
};

const IDENTITY_ROOM: Room = { C: [0, 0], A: [1, 0], N: [0, 1] };
const defs: PlaceJson[] = [S, ...(S.places ?? [])];
const names = defs.map((d, k) => d.name ?? (k === 0 ? "first" : `place${k}`));

export const placeIndex = (p: number | string): number => {
  const k = typeof p === "number" ? p : names.indexOf(p);
  if (!(k >= 0 && k < defs.length)) throw new Error(`src/scene.json has no place ${JSON.stringify(p)} (it has: ${names.join(", ")})`);
  return k;
};

const baseOf = (d: PlaceJson) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(0, -d.floor, 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(d.rot[0] + (d.flipX ? Math.PI : 0), d.rot[1], d.rot[2], "XYZ")),
    new THREE.Vector3().setScalar(d.scale),
  );
const roomOf = (k: number): Room => (k === 0 ? (S.room ?? IDENTITY_ROOM) : (defs[k].room ?? IDENTITY_ROOM));
// room frame -> the place's own (x, z)
const roomXZ = (k: number, u: number, v: number): [number, number] => {
  const r = roomOf(k);
  return [r.C[0] + u * r.A[0] + v * r.N[0], r.C[1] + u * r.A[1] + v * r.N[1]];
};
const roomDir = (k: number, d: number[]) => {
  const r = roomOf(k);
  return new THREE.Vector3(d[0] * r.A[0] + d[1] * r.N[0], 0, d[0] * r.A[1] + d[1] * r.N[1]).normalize();
};
// a frame at `pos` whose +Z points along `z` (an Object3D's lookAt, as the portal ends are defined)
const frameAt = (pos: THREE.Vector3, z: THREE.Vector3) => {
  const o = new THREE.Object3D();
  o.position.copy(pos);
  o.lookAt(pos.clone().add(z));
  o.updateMatrixWorld(true);
  return o.matrixWorld.clone();
};

const unfold: (THREE.Matrix4 | null)[] = defs.map((_, k) => (k === 0 ? new THREE.Matrix4() : null));
// A scene.json written before the spelling change names the disc's height "centre": read it as "center".
const portalDefs: PortalJson[] = (S.portals ?? []).map((p) => {
  const old = (p as { centre?: number }).centre;
  if (typeof p.center !== "number" && typeof old !== "number") throw new Error('src/scene.json: a portal has no "center" (its height above the floor, meters)');
  return typeof p.center === "number" ? p : { ...p, center: old as number };
});
const portalWorld: THREE.Matrix4[] = [];
{
  const reached = new Set<number>([0]);
  portalDefs.forEach((p, i) => {
    const from = placeIndex(p.from);
    const to = placeIndex(p.to);
    const uFrom = unfold[from];
    if (!uFrom) throw new Error(`src/scene.json portal ${i}: its "from" place (${names[from]}) is not reached by an earlier portal`);
    if (reached.has(to)) throw new Error(`src/scene.json portal ${i}: place ${names[to]} is already in the film (a route cannot return to a place it has left)`);
    reached.add(to);
    const [ex, ez] = roomXZ(from, p.entry.at[0], p.entry.at[1]);
    const entry = frameAt(new THREE.Vector3(ex, gridAt(GRIDS[from], ex, ez) + p.center, ez), roomDir(from, p.entry.face));
    const [xx, xz] = roomXZ(to, p.exit.at[0], p.exit.at[1]);
    // what is seen through the disc lies along the exit's -Z
    const exit = frameAt(new THREE.Vector3(xx, gridAt(GRIDS[to], xx, xz) + p.center, xz), roomDir(to, p.exit.see).negate());
    const world = uFrom.clone().multiply(entry);
    portalWorld.push(world);
    unfold[to] = world.clone().multiply(exit.invert());
  });
}
/** Places that no portal leads to yet. They can be surveyed (they sit at the first place's origin until a portal
 *  puts them somewhere), but not walked into: scripts/portalcheck.mts and preflight fail while there are any. */
export const UNREACHED: string[] = names.filter((_, k) => !unfold[k]);
for (let k = 0; k < unfold.length; k++) unfold[k] ??= new THREE.Matrix4();

export const PLACES: Place[] = defs.map((d, k) => {
  const base = baseOf(d);
  const u = unfold[k]!;
  const file = k === 0 ? "scene.ply" : d.file;
  if (!file) throw new Error(`src/scene.json: place ${names[k]} has no "file" (its capture in public/)`);
  const files = [file, ...(d.sky ? [d.sky] : [])];
  if (d.added != null) {
    if (!Array.isArray(d.added)) throw new Error("src/scene.json: added must be a list of PLY filenames");
    for (const name of d.added) {
      if (typeof name !== "string" || !/^[\w-][\w.-]*\.ply$/i.test(name) ||
          files.some(f => f.toLowerCase() === name.toLowerCase())) {
        throw new Error(`src/scene.json: invalid or repeated added file ${JSON.stringify(name)} in ${names[k]}`);
      }
      files.push(name);
    }
  }
  return {
    index: k,
    name: names[k],
    files,
    ...(d.added?.length && { added: d.added }),
    room: roomOf(k),
    base,
    unfold: u,
    matrix: u.clone().multiply(base),
    y0: new THREE.Vector3().applyMatrix4(u).y,
  };
});
export const PORTALS: Portal[] = portalDefs.map((p, i) => {
  const m = portalWorld[i];
  return {
    index: i,
    ...(p.morphOnly && { morphOnly: true }),
    from: placeIndex(p.from),
    to: placeIndex(p.to),
    radius: p.radius,
    center: p.center,
    C: new THREE.Vector3().setFromMatrixPosition(m),
    N: new THREE.Vector3(0, 0, 1).transformDirection(m),
    matrix: m,
  };
});
export const FAR = S.far ?? 200;
export const EXT_SPLATS = S.extSplats ?? false;
// true when the renderer has more to draw than one capture at public/scene.ply
export const HAS_FILM = PLACES.length > 1 || PLACES[0].files.length > 1 || S.far !== undefined || EXT_SPLATS;

const inv = PLACES.map((p) => p.unfold.clone().invert());
/** A point of a place's own frame (meters, +Y up, its floor at 0) in the world. */
export const toWorld = (place: number | string, x: number, y: number, z: number) =>
  new THREE.Vector3(x, y, z).applyMatrix4(PLACES[placeIndex(place)].unfold);
/** A world point in a place's own frame. */
export const toLocal = (place: number | string, x: number, y: number, z: number) =>
  new THREE.Vector3(x, y, z).applyMatrix4(inv[placeIndex(place)]);

/** The floor's world height at world (x, z) for someone standing in `place` (places may overlap in the world). */
export const floorIn = (place: number, x: number, z: number, onMissing?: () => void): number => {
  if (place === 0) return gridAt(GRIDS[0], x, z, onMissing);
  const l = toLocal(place, x, 0, z);
  return PLACES[place].y0 + gridAt(GRIDS[place], l.x, l.z, onMissing);
};

// ---- for blocking: points of any place, written in that place's room frame ----
const R0 = roomOf(0);
/** A point of `place` (its room frame, u and v) in the first place's room frame, where PATH and SUBJ are written. */
export const inPlace = (place: number | string, u: number, v: number): [number, number] => {
  const k = placeIndex(place);
  if (k === 0) return [u, v];
  const [lx, lz] = roomXZ(k, u, v);
  const w = toWorld(k, lx, 0, lz);
  const dx = w.x - R0.C[0];
  const dz = w.z - R0.C[1];
  return [dx * R0.A[0] + dz * R0.A[1], dx * R0.N[0] + dz * R0.N[1]];
};
/** World height of a place's floor datum: add it to a height above that place's floor. */
export const placeY = (place: number | string) => PLACES[placeIndex(place)].y0;
/** d meters in front of a portal on its `from` side (negative = beyond it) and s meters to the walker's right as they
 *  approach it: in the first place's room frame, for routes round and through a ring. */
export const beforePortal = (portal: number, d: number, s = 0): [number, number] => {
  const p = PORTALS[portal];
  // the walker approaches along -N; their right is N turned a quarter turn (seen from above, +Y up)
  const x = p.C.x + d * p.N.x + s * p.N.z;
  const z = p.C.z + d * p.N.z - s * p.N.x;
  const dx = x - R0.C[0];
  const dz = z - R0.C[1];
  return [dx * R0.A[0] + dz * R0.A[1], dx * R0.N[0] + dz * R0.N[1]];
};

/**
 * Which place a walker is in at each point of a route on the floor plan, from its geometry alone: the place changes
 * where the route passes through a portal's disc (within its radius of the center line), going the portal's way. A
 * route that goes round a ring crosses its plane outside the disc, which changes nothing. The walker model uses this
 * for the floor under the feet; the lens has its own, timed version (src/portalState.ts placeAt).
 */
type RouteMorph = { start: number; end: number; from: number; to: number }; // indices in pts
export const placesAlong = (pts: ArrayLike<{ x: number; z: number }>, morphs: RouteMorph[] = [],
  morphPairs: ReadonlySet<number> = new Set()): Int32Array => {
  const out = new Int32Array(pts.length);
  if (!PORTALS.length) return out;
  let place = 0;
  for (let k = 0; k < pts.length; k++) {
    for (const m of morphs) if (k === m.end && place === m.from) place = m.to;
    out[k] = place;
    if (!k || morphs.some(m => m.start <= k && k < m.end)) continue;
    const a = pts[k - 1];
    const b = pts[k];
    for (const p of PORTALS) {
      if (p.morphOnly || morphPairs.has(p.index)) continue;
      if (place !== p.from && place !== p.to) continue;
      const da = (a.x - p.C.x) * p.N.x + (a.z - p.C.z) * p.N.z;
      const db = (b.x - p.C.x) * p.N.x + (b.z - p.C.z) * p.N.z;
      const forward = da > 0 && db <= 0; // from the `from` side to the far side
      const back = da <= 0 && db > 0;
      if (!(place === p.from ? forward : back)) continue;
      const s = da / (da - db);
      const off = Math.hypot(a.x + (b.x - a.x) * s - p.C.x, a.z + (b.z - a.z) * s - p.C.z);
      if (off < p.radius) {
        place = place === p.from ? p.to : p.from;
        break;
      }
    }
    out[k] = place;
  }
  return out;
};

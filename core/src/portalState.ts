/**
 * The state of the film's portals at any time, from the walk alone. Everything here is a pure function of time,
 * because frames render out of order: no "previous frame", no simulation.
 *
 *   clockOf(i)        portal i's clock in seconds (src/blocking.ts PORTAL_KEYS, keyed to the walk)
 *   radiusAt(i, t)    its ring's radius: 0 before it ignites, eased open, held, eased shut
 *   planeDistAt(i, t) the lens's signed distance to its plane (> 0 on its `from` side)
 *   placeAt(t)        the place the lens is in after each open-disc crossing or completed morph
 *   filmStateAt(t)    the above for one frame (src/track.ts FilmState); FILM is what the renderer needs once
 *
 * A film of one place has no portals: FILM is undefined unless it has a sky, added files or a far plane of its own, and
 * filmStateAt is never called.
 */
import { DURATION_S, anchorTime, camPositionAt } from "./motion.ts";
import { PORTAL_KEYS, PORTAL_LOOK } from "./blocking.ts";
import { FX } from "./fxState.ts";
import type { Cue } from "./room.ts";
import { EXT_SPLATS, FAR, HAS_FILM, PLACES, PORTALS } from "./places.ts";
import type { FilmDef, FilmState, PortalClock, PortalLook } from "./track.ts";

const KEYS = PORTAL_KEYS;
const morphs = (FX?.items ?? []).flatMap((it, index) => it.kind === "morph" ? [{ it, index }] : []);
export const morphOnly = (i: number) => !!PORTALS[i].morphOnly || morphs.some(({ it }) => it.via === i);
const rings = PORTALS.map(p => p.index).filter(i => !morphOnly(i));
const at = (c: Cue) => (typeof c === "number" ? c : anchorTime(c.a, c.o));
// A portal without a clock yet (the places are surveyed before the walk is blocked) never opens. scripts/portalcheck.mts
// and preflight fail while any ring lacks one, or PORTAL_KEYS has more entries than there are portals.
const NEVER = 1e9;
const CLOCKS: PortalClock[] = PORTALS.map((_, i) => {
  const k = !morphOnly(i) && KEYS[i];
  return k
    ? { ignite: at(k.ignite), openS: k.openS, close: at(k.close), closeS: k.closeS }
    : { ignite: NEVER, openS: 1, close: NEVER + 2, closeS: 1 };
});
/** Portals of src/scene.json that have no clock in src/blocking.ts PORTAL_KEYS (and the count of spare clocks). */
export const UNKEYED = rings.filter(i => !KEYS[i]);
export const SPARE_KEYS = Math.max(0, KEYS.length - PORTALS.length);
export const clockOf = (i: number) => CLOCKS[i];

const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const smooth = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};
// the same curve as pRadius in src/portalMath.ts
export const radiusAt = (i: number, t: number) => {
  if (morphOnly(i)) return 0;
  const c = CLOCKS[i];
  return PORTALS[i].radius * easeOut((t - c.ignite) / c.openS) * (1 - smooth((t - c.close) / c.closeS));
};
export const planeDistAt = (i: number, t: number) => camPositionAt(t).sub(PORTALS[i].C).dot(PORTALS[i].N);

/** Every time the lens crosses a portal's plane: when, how far from the disc's center, and whether inside the open disc. */
export type Crossing = { portal: number; t: number; off: number; inDisc: boolean; forward: boolean };
export const PLANE_CROSSINGS: Crossing[] = (() => {
  const out: Crossing[] = [];
  const DT = 1 / 120;
  PORTALS.forEach((p, i) => {
    if (morphOnly(i)) return;
    let prev = planeDistAt(i, 0);
    for (let t = DT; t <= DURATION_S; t += DT) {
      const d = planeDistAt(i, t);
      if (prev > 0 !== d > 0) {
        let a = t - DT;
        let b = t;
        const sa = planeDistAt(i, a) > 0;
        for (let k = 0; k < 30; k++) {
          const m = (a + b) / 2;
          if (planeDistAt(i, m) > 0 === sa) a = m;
          else b = m;
        }
        const q = camPositionAt(b).sub(p.C);
        const off = q.addScaledVector(p.N, -q.dot(p.N)).length();
        out.push({ portal: i, t: b, off, inDisc: off < radiusAt(i, b), forward: sa });
      }
      prev = d;
    }
  });
  return out.sort((x, y) => x.t - y.t);
})();

/** The times the lens changes place, in order. Places overlap in the world, so a crossing counts only for a portal of
 *  the place the lens is in, inside its open disc, going that portal's way. */
export const THROUGH: { portal: number; t: number; off: number; from: number; to: number }[] = (() => {
  const out: { portal: number; t: number; off: number; from: number; to: number }[] = [];
  let place = 0;
  // A timed crossing participates in the same ordered itinerary as a physical crossing.
  const events = [...PLANE_CROSSINGS, ...morphs.map(({ it }) => ({
    portal: it.via, t: it.t0 + it.dur, off: 0, inDisc: true, forward: PORTALS[it.via].from === it.place,
  }))].sort((a, b) => a.t - b.t);
  for (const c of events) {
    const p = PORTALS[c.portal];
    if (!c.inDisc) continue;
    if (!morphOnly(c.portal) && morphs.some(({ it }) => it.t0 <= c.t && c.t < it.t0 + it.dur)) continue;
    const next = place === p.from && c.forward ? p.to : place === p.to && !c.forward ? p.from : -1;
    if (next < 0) continue;
    out.push({ portal: c.portal, t: c.t, off: c.off, from: place, to: next });
    place = next;
  }
  return out;
})();
export const placeAt = (t: number): number => {
  let place = 0;
  for (const c of THROUGH) {
    if (c.t > t) break;
    place = c.to;
  }
  return place;
};
/** When the lens goes through portal i for the first time (Infinity if it never does). */
export const crossTime = (i: number) => THROUGH.find((c) => c.portal === i)?.t ?? Number.POSITIVE_INFINITY;

for (const [k, { it, index }] of morphs.entries()) {
  if (morphs.slice(0, k).some(({ it: other }) => other.t0 < it.t0 + it.dur && it.t0 < other.t0 + other.dur)) {
    throw new Error(`src/blocking.ts EFFECTS[${index}] (morph): another place transition is already active in this window`);
  }
  if (placeAt(it.t0) !== it.place) throw new Error(`src/blocking.ts EFFECTS[${index}] (morph): the film is in place ${placeAt(it.t0)} at ${it.t0} s, expected ${it.place}`);
}

// The portal whose turn it is: the last one whose ring has begun to ignite (its sparks outlive it for a moment), and
// the first one before that. The next ring's effects take over half a second before it ignites.
const FX_LEAD_S = 0.5;
export const turnAt = (t: number): number => {
  let i = rings[0] ?? 0;
  for (const k of rings) if (t >= CLOCKS[k].ignite - FX_LEAD_S) i = k;
  return i;
};
export const filmStateAt = (t: number): FilmState => {
  const morph = morphs.find(({ it }) => t >= it.t0 && t < it.t0 + it.dur);
  const portal = morph?.it.via ?? turnAt(t);
  return { t, place: placeAt(t), portal, radius: radiusAt(portal, t), planeDist: planeDistAt(portal, t),
    ...(morph && { morph: morph.index }) };
};

const LOOK = PORTAL_LOOK as PortalLook | null;
/** What the renderer needs to know about the film (src/track.ts FilmDef); undefined for one capture and nothing more. */
export const FILM: FilmDef | undefined = HAS_FILM
  ? {
      far: FAR,
      extSplats: EXT_SPLATS,
      places: PLACES.map((p) => ({ name: p.name, files: p.files, matrix: p.matrix.toArray(), ...(p.added && { added: p.added }) })),
      portals: PORTALS.map((p, i) => ({
        from: p.from,
        to: p.to,
        radius: p.radius,
        matrix: p.matrix.toArray(),
        ground: -p.center,
        clock: CLOCKS[i],
        ...(morphOnly(i) && { morphOnly: true }),
      })),
      look: rings.length ? LOOK : null,
    }
  : undefined;
/** The sampler for src/track.ts frameInputs: only a film with portals has a state per frame. */
export const FILM_AT = PORTALS.length ? filmStateAt : undefined;

/**
 * The state of the film's portals at any time, from the walk alone. Everything here is a pure function of time,
 * because frames render out of order: no "previous frame", no simulation. (Spark's own portal teleporting compares
 * with the previous frame and is never used.)
 *
 *   clockOf(i)        portal i's clock in seconds (src/blocking.ts PORTAL_KEYS, keyed to the walk)
 *   radiusAt(i, t)    its ring's radius: 0 before it ignites, eased open, held, eased shut
 *   planeDistAt(i, t) the lens's signed distance to its plane (> 0 on its `from` side)
 *   placeAt(t)        the place the lens is in. It changes only when the lens passes THROUGH an open disc; walking
 *                     round a ring crosses its plane too, outside the disc, and that changes nothing
 *   filmStateAt(t)    the above for one frame (src/track.ts FilmState); FILM is what the renderer needs once
 *
 * A film of one place has no portals: FILM is undefined unless it has a sky file or a far plane of its own, and
 * filmStateAt is never called.
 */
import { DURATION_S, anchorTime, camPositionAt } from "./motion.ts";
import { PORTAL_KEYS, PORTAL_LOOK } from "./blocking.ts";
import type { Cue } from "./room.ts";
import { EXT_SPLATS, FAR, HAS_FILM, PLACES, PORTALS } from "./places.ts";
import type { FilmDef, FilmState, PortalClock, PortalLook } from "./track.ts";

const KEYS = PORTAL_KEYS;
const at = (c: Cue) => (typeof c === "number" ? c : anchorTime(c.a, c.o));
// A portal without a clock yet (the places are surveyed before the walk is blocked) never opens. scripts/portalcheck.mts
// and preflight fail while any portal lacks one, or PORTAL_KEYS has more entries than there are portals.
const NEVER = 1e9;
const CLOCKS: PortalClock[] = PORTALS.map((_, i) => {
  const k = KEYS[i];
  return k
    ? { ignite: at(k.ignite), openS: k.openS, close: at(k.close), closeS: k.closeS }
    : { ignite: NEVER, openS: 1, close: NEVER + 2, closeS: 1 };
});
/** Portals of src/scene.json that have no clock in src/blocking.ts PORTAL_KEYS (and the count of spare clocks). */
export const UNKEYED = PORTALS.map((_, i) => i).filter((i) => !KEYS[i]);
export const SPARE_KEYS = Math.max(0, KEYS.length - PORTALS.length);
export const clockOf = (i: number) => CLOCKS[i];

const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const smooth = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};
// the same curve as pRadius in src/portalMath.ts
export const radiusAt = (i: number, t: number) => {
  const c = CLOCKS[i];
  return PORTALS[i].radius * easeOut((t - c.ignite) / c.openS) * (1 - smooth((t - c.close) / c.closeS));
};
export const planeDistAt = (i: number, t: number) => camPositionAt(t).sub(PORTALS[i].C).dot(PORTALS[i].N);

/** Every time the lens crosses a portal's plane: when, how far from the disc's centre, and whether inside the open disc. */
export type Crossing = { portal: number; t: number; off: number; inDisc: boolean; forward: boolean };
export const PLANE_CROSSINGS: Crossing[] = (() => {
  const out: Crossing[] = [];
  const DT = 1 / 120;
  PORTALS.forEach((p, i) => {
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
  for (const c of PLANE_CROSSINGS) {
    const p = PORTALS[c.portal];
    if (!c.inDisc) continue;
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

// The portal whose turn it is: the last one whose ring has begun to ignite (its sparks outlive it for a moment), and
// the first one before that. The next ring's effects take over half a second before it ignites.
const FX_LEAD_S = 0.5;
export const turnAt = (t: number): number => {
  let i = 0;
  for (let k = 1; k < CLOCKS.length; k++) if (t >= CLOCKS[k].ignite - FX_LEAD_S) i = k;
  return i;
};
export const filmStateAt = (t: number): FilmState => {
  const portal = turnAt(t);
  return { t, place: placeAt(t), portal, radius: radiusAt(portal, t), planeDist: planeDistAt(portal, t) };
};

const LOOK = PORTAL_LOOK as PortalLook | null;
/** What the renderer needs to know about the film (src/track.ts FilmDef); undefined for one capture and nothing more. */
export const FILM: FilmDef | undefined = HAS_FILM
  ? {
      far: FAR,
      extSplats: EXT_SPLATS,
      places: PLACES.map((p) => ({ name: p.name, files: p.files, matrix: p.matrix.toArray() })),
      portals: PORTALS.map((p, i) => ({
        from: p.from,
        to: p.to,
        radius: p.radius,
        matrix: p.matrix.toArray(),
        ground: -p.centre,
        clock: CLOCKS[i],
      })),
      look: PORTALS.length ? LOOK : null,
    }
  : undefined;
/** The sampler for src/track.ts frameInputs: only a film with portals has a state per frame. */
export const FILM_AT = PORTALS.length ? filmStateAt : undefined;

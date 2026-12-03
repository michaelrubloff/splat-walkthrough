import type { FilmDef, PortalLook } from "../track.ts";

// The film can tune its copy in src/blocking.ts. These are the values tested by PlayCanvas.
const STARTER_RING: PortalLook = {
  ring: 11000, // hot points turning on the circle
  sparks: 2400, // sparks thrown off along the turn, each with a trail of `trail` points
  trail: 9,
  haze: 48, // soft blobs behind the ring
  hazeRgb: [1.0, 0.5, 0.1],
  spin: 2.6, // rad/s
  ember: [
    [1.0, 0.93, 0.7], // white-hot
    [1.0, 0.42, 0.05], // mid
    [0.5, 0.06, 0.0], // dying
  ],
  emberGain: 3.2, // ember colors are written this far over white...
  glow: 0.45, // ...and bloom by this much...
  // ...where they are above this key. It must clear the captures' own whites: with no ring lit, a frame has to render
  // the same with debug.noGlow. 1.05 leaked on two captures; raise it, and emberGain with it ([glow-key]).
  glowKey: 1.05,
  light: 1, // the ring's light on nearby surfaces
  lightTint: [
    [1.18, 0.84, 0.52], // lit color = color * this...
    [0.16, 0.05, 0.0], // ...+ this, never above white
  ],
  peel: true, // the splats seen through the opening disc are pulled onto it and burn away
};

export function portalScope(film: FilmDef | undefined, gfxCount: number, fxCount: number,
  options: { dof: string; width: number; height: number }) {
  if (!film || (film.places.length === 1 && !film.portals.length)) return;
  const reject = (reason: string): never => { throw new Error(`[pc-places] ${reason}`); };
  if (film.places.length !== 2) reject(`expected two places, got ${film.places.length}`);
  if (film.portals.length !== 1) reject(`expected one portal link, got ${film.portals.length}`);
  if (film.places.some(p => p.files.length > 1)) reject("sky files in a portal film are outside the supported scope");
  if (film.places.some(p => p.files.length !== 1)) reject("each place must name a capture file");
  const { from, to } = film.portals[0];
  if (from !== 0 || to !== 1) reject("the portal link must lead from the first place to the second");
  if (options.dof !== "splat") reject(`--dof ${options.dof} in a portal film requires --dof splat`);
  if (!(options.width > 0 && options.height > 0 && Math.max(options.width, options.height) <= 7680 && Math.min(options.width, options.height) <= 4320))
    reject(`--width ${options.width} --height ${options.height} exceeds the portal size range (up to 7680x4320 / 4320x7680)`);
  if (gfxCount) reject("graphics in a portal film are outside the supported scope");
  if (fxCount) reject("effects in a portal film are outside the supported scope");
  const look = film.look;
  const keys = new Set([...Object.keys(STARTER_RING), ...Object.keys(look ?? {})]);
  for (const key of keys) {
    const expected = Object.hasOwn(STARTER_RING, key) ? STARTER_RING[key as keyof PortalLook] : undefined;
    const actual = look && Object.hasOwn(look, key) ? look[key as keyof PortalLook] : undefined;
    if (!Object.hasOwn(STARTER_RING, key) || JSON.stringify(actual) !== JSON.stringify(expected)) {
      reject(`PORTAL_LOOK.${key}: expected ${JSON.stringify(expected) ?? "<missing>"}, got ${JSON.stringify(actual) ?? "<missing>"}`);
    }
  }
}

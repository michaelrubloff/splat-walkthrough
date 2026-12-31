/**
 * This project's graphics inside the scan (experimental). The kinds are arrow, route, paint, dimension, title, sign,
 * label, neon, board, blade, pylon, marquee, screen and ticker; `guide-graphics.md` has a row for each. All three engines
 * draw the original designs. Paint, arrow, alternate route and signage designs, fitting and the neon, board, blade,
 * pylon, marquee and screen kinds need Radix on WebGPU in Remotion or HyperFrames.
 * With `items` empty nothing is built and the film's frames are exactly what they were.
 *
 * Add pieces with `node scripts/gfx-add.mts` (see `guide-graphics.md`); `--fields <kind>` lists a kind's fields.
 */
import BRAND from "./brand.json" with { type: "json" };
import PKG from "../package.json" with { type: "json" };
import SCENE from "./scene.json" with { type: "json" };
import PLACE from "./place.json" with { type: "json" };
import type { GfxConfig, GfxItem } from "./gfxPlan.ts";
import { readPlace } from "./place.ts";

/**
 * AN EXAMPLE TO COPY FROM, not this scan's: a label pinned to a real object, a measured clear height and an LED
 * ticker, as they might stand in a street scan. Copy an entry into `items` below and replace every number with one measured here.
 */
export const EXAMPLE: GfxItem[] = [
  {
    kind: "label",
    name: "column",
    t0: 2.0,
    faceToward: { u: 0, v: 9 }, // where the walker is while it reads
    at: { u: -2.2, v: 0.3, y: 2.85 }, // center of the plate, clear of the object it names
    w: 3.3,
    h: 1.1,
    text: "Steel column",
    sub: "on the island",
    anchor: { u: -0.36, v: 0.28, y: 2.15 }, // a point ON the object's surface, toward the walker
    attach: 0.92,
  },
  {
    kind: "dimension",
    name: "clear height",
    t0: 4.0,
    faceToward: { u: 0, v: 12 },
    at: { u: -4.8, v: -5.7 },
    ground: 0.09, // tools/vclear.py: the ground at this point
    top: 6.54, // tools/vclear.py: the underside of the structure above it
    caption: "Clear height",
    feet: true,
  },
  {
    // an LED ticker along a structure overhead: only where it hangs is this scan's; the message is the user's
    kind: "ticker",
    name: "ticker",
    t0: 1.0,
    faceToward: { u: -10, v: 12 }, // the side the walker is on
    from: { u: -30.0, v: 0.3 }, // its two ends, a hand's width clear of the columns it runs behind
    to: { u: -1.0, v: 0.3 },
    y: 4.3, // center of the LEDs: under the structure (tools/vclear.py), clear of what stands there
    message: "MAIN STREET · PLATFORM {2} · NEXT TRAIN 4 MIN · ",
    bullets: { "2": { bg: "#2f7dd1", fg: "#ffffff" } },
    rods: { toY: 5.1, every: 3 },
  },
];

export const GFX: GfxConfig = {
  items: [
    // gfx-add: new entries go above this line
  ],
  project: PKG.name,
  theme: (SCENE as { theme?: string }).theme,
  darkWear: false,
  place: readPlace(PLACE),
  // the light the objects stand in, set by eye against real surfaces beside them (open shade is about 0.85 and a
  // touch blue; full sun is 1). Compare a still with and without (debug.noGfx) before trusting it.
  light: { exposure: 1, wb: [1, 1, 1] },
  textured: true,
  // Google Fonts families (the brand's) and the weights to draw with; the render stops if one cannot be loaded.
  // Archivo and Source Sans 3 ship in src/fonts/; any other family needs the network at every render
  fonts: { head: "Archivo", headWeight: 800, body: "Source Sans 3", bodyWeight: 500 },
  colors: { plate: BRAND.colors.ground, accent: BRAND.colors.accent, ink: BRAND.colors.light, inkDim: BRAND.colors.body },
};

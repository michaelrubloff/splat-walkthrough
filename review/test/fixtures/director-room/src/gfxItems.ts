/**
 * This project's graphics inside the scan (experimental; all three engines; SKILL.md "Graphics inside the scan").
 * With `items` empty nothing is built and the film's frames are exactly what they were.
 *
 * Every number here is measured in THIS scan, and every name and figure shown comes from the person the film is for
 * or from a measurement ([gfx-facts]): find the anchor in stills, measure it (tools/vclear.py for heights,
 * tools/routeground.py for the ground under a line, the survey tools for anything else), add the item, run
 * `node scripts/export-gfx.mts` and `python -I tools/gfxcover.py`, then look at stills before sending a preview.
 * src/gfxPlan.ts says what each kind is and what its fields mean.
 */
import BRAND from "./brand.json" with { type: "json" };
import SCENE from "./scene.json" with { type: "json" };
import { signGraphic } from "./blocking.ts";
import type { GfxConfig, GfxItem } from "./gfxPlan.ts";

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
    signGraphic,
    {
      kind: "label", name: "Pedestal label", t0: 1, until: 6, seed: 7,
      faceToward: { u: 0, v: 4 }, at: { u: 3.6, v: 0.6, y: 1.9 }, anchor: { u: 3.2, v: 0.5, y: 1.2 },
      w: 1.6, h: 0.5, text: "Pedestal",
    },
    {
      kind: "label", name: "Panel label", t0: 3, wake: { within: 4 },
      faceToward: { u: 0, v: 2 }, at: { u: 2.4, v: -1.5, y: 1.9 }, anchor: { u: 2.1, v: -1.4, y: 1.2 },
      w: 1.6, h: 0.5, text: "Panel",
    },
  ],
  theme: (SCENE as { theme?: string }).theme,
  // the light the objects stand in, set by eye against real surfaces beside them (open shade is about 0.85 and a
  // touch blue; full sun is 1). Compare a still with and without (debug.noGfx) before trusting it.
  light: { exposure: 1, wb: [1, 1, 1] },
  textured: true,
  // Google Fonts families (the brand's) and the weights to draw with; the render stops if one cannot be loaded
  fonts: { head: "Archivo", headWeight: 800, body: "Source Sans 3", bodyWeight: 500 },
  colors: { plate: BRAND.colors.ground, accent: BRAND.colors.accent, ink: BRAND.colors.light, inkDim: BRAND.colors.body },
};

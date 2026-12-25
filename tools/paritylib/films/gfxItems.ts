/** The render check's graphics (tools/parity.py). tools/paritylib/kit.py fills in each film's pieces. */
import BRAND from "./brand.json" with { type: "json" };
import SCENE from "./scene.json" with { type: "json" };
import PLACE from "./place.json" with { type: "json" };
import type { GfxConfig, GfxItem } from "./gfxPlan.ts";
import { readPlace } from "./place.ts";

export const EXAMPLE: GfxItem[] = [];

export const GFX: GfxConfig = {
  items: [
    // gfx-add: new entries go above this line
  ],
  project: "parity-check",
  theme: (SCENE as { theme?: string }).theme,
  place: readPlace(PLACE),
  light: { exposure: 1, wb: [1, 1, 1] },
  textured: true,
  fonts: { head: "Archivo", headWeight: 800, body: "Source Sans 3", bodyWeight: 500 },
  colors: { plate: BRAND.colors.ground, accent: BRAND.colors.accent, ink: BRAND.colors.light, inkDim: BRAND.colors.body },
};

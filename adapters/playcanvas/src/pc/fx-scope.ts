import type { FilmDef, FxDef, FxItem } from "../track.ts";
import type { GfxConfig } from "../gfxPlan.ts";
import { itemNeedsFit } from "../gfxDesign.ts";

const KINDS: ReadonlySet<string> = new Set<FxItem["kind"]>([
  "dissolve",
  "scan",
  "night",
  "snow",
  "unroll",
  "ripple",
]);

/** Check that a film's effects fit the PlayCanvas adapter's supported scope; reject anything else by name. */
export function fxScope(
  fx: FxDef | undefined,
  film: FilmDef | undefined,
  gfx: GfxConfig,
  options: { dof: string; width: number; height: number },
): void {
  const added = film?.places.find(p => p.added?.length)?.added;
  if (added || fx?.items.some(it => it.kind === "builtSnow")) {
    throw new Error(`[pc-fx] added files (${added?.join(", ") ?? "snow.ply"}) and builtSnow need Remotion or HyperFrames`);
  }
  const item = gfx.items.find(it => itemNeedsFit(gfx, it));
  if (item) throw new Error(`graphics kind ${item.kind} (and the fitting layer) needs the Radix engine in Remotion or HyperFrames`);
  if (!fx?.items.length) return;
  const reject = (reason: string): never => {
    throw new Error(`[pc-fx] ${reason}`);
  };
  if (fx.items.some(it => it.kind === "snow" && it.shelter)) {
    reject("snow shelter needs the Radix engine");
  }
  if (fx.items.some(it => it.kind === "pattern" || it.kind === "morph" || it.kind === "grade")) {
    reject("pattern, morph and grade effects need the Radix engine");
  }
  if (film && (film.portals.length > 0 || film.places.length > 1)) {
    reject("effects in a multi-place or portal film are outside the supported scope");
  }
  if (gfx.items.length > 0) {
    reject("effects with graphics inside the scan (src/gfxItems.ts) are outside the supported scope");
  }
  if (options.dof !== "splat" && options.dof !== "off") {
    reject(`--dof ${options.dof} in a film with effects requires --dof splat or --dof off`);
  }
  if (!(options.width > 0 && options.height > 0 && Math.max(options.width, options.height) <= 7680 && Math.min(options.width, options.height) <= 4320)) {
    reject(`--width ${options.width} --height ${options.height} exceeds the effects size range (up to 7680x4320 / 4320x7680)`);
  }
  if (!(typeof fx.glow === "number" && Number.isFinite(fx.glow) && fx.glow >= 0)) {
    reject(`FX_LOOK.glow must be a non-negative finite number, got ${JSON.stringify(fx.glow)}`);
  }
  if (!(typeof fx.glowKey === "number" && Number.isFinite(fx.glowKey) && fx.glowKey > 0)) {
    reject(`FX_LOOK.glowKey must be a positive finite number, got ${JSON.stringify(fx.glowKey)}`);
  }
  for (let k = 0; k < fx.items.length; k++) {
    const it = fx.items[k] as { kind?: unknown; place?: unknown };
    if (typeof it.kind !== "string" || !KINDS.has(it.kind)) {
      reject(`EFFECTS[${k}]: unknown effect kind ${JSON.stringify(it.kind)}`);
    }
    if (it.place !== 0) {
      reject(`EFFECTS[${k}] (${it.kind}): place ${JSON.stringify(it.place)} is outside one-place effects scope`);
    }
  }
}

// Live Morph Lab values: the fields the engine reads through uniforms every frame can change in place,
// without compiling the engine again. Pure, so the page and the tests share it. Types only.
import type { FxItem } from "../../../core/src/track.ts";
import type { Segment } from "../film-types.ts";

const MORPH_LIVE = ["radius", "softness", "style"] as const;

/** Set one live value on the item the engine reads. False when the key is not a live one for this kind. */
export const setItemValue = (item: FxItem | undefined, key: string, value: number): boolean => {
  if (!item || !Number.isFinite(value)) return false;
  if (item.kind === "pattern") {
    // only numbers: axis and the reveal field (`pattern`) are not numeric uniforms
    if (typeof (item.settings as Record<string, unknown>)[key] !== "number") return false;
    (item.settings as Record<string, unknown>)[key] = value;
    return true;
  }
  if (item.kind === "morph" && (MORPH_LIVE as readonly string[]).includes(key) && typeof (item as Record<string, unknown>)[key] === "number") {
    (item as Record<string, unknown>)[key] = value;
    return true;
  }
  return false;
};

/** Copy every live value of `next` onto the items the engine reads. Items that don't match by kind are left alone. */
export const applyItemValues = (target: FxItem[], next: FxItem[]): void => {
  for (const [i, item] of next.entries()) {
    const to = target[i];
    if (!to || to.kind !== item.kind) continue;
    if (item.kind === "pattern" && to.kind === "pattern") {
      // settings.pattern is compiled in (it is in the compile key), so it never changes here
      const { pattern: _pattern, ...rest } = item.settings;
      Object.assign(to.settings, rest);
    }
    else if (item.kind === "morph" && to.kind === "morph") {
      for (const key of MORPH_LIVE) (to as Record<string, unknown>)[key] = (item as Record<string, unknown>)[key];
    }
  }
};

/** The fx item index of a block that is an EFFECTS entry (the cues start with EFFECTS); undefined for any other block. */
export const fxIndexOfSegment = (seg: Segment): number | undefined =>
  seg.ref?.list === "EFFECTS" ? seg.ref.index : undefined;

/** A film change needs a page reload when the engine's compile key or the page bundle changed; otherwise the values apply live. */
export const filmChangeNeedsReload = (
  current: { compileKey: string; bundleHash: string },
  next: { compileKey?: string; engineKey: string; bundleHash: string },
): boolean => (next.compileKey ?? next.engineKey) !== current.compileKey || next.bundleHash !== current.bundleHash;

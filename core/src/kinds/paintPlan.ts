/**
 * Paint lettering's size on its page (meters right and down the page), with no room frame or scene: src/gfxPlan.ts
 * paintLayout lays the page in the room, and the paint recipe (src/kinds/recipes.ts) warns from it before writing.
 */
import type { PaintItem } from "../gfxPlan.ts";

export const PAINT_CAP_DEFAULT = 1.6;
export const paintLineWidth = (line: string, cap: number) => [...line].length * cap * 0.84;

/** The capitals, the width (the longest line, or the row of glyphs), the height (every row) and the rows' pitches. */
export function paintSize(it: Pick<PaintItem, "name" | "cap" | "lines" | "glyphs">) {
  const cap = it.cap ?? PAINT_CAP_DEFAULT;
  const lines = it.lines ?? [], glyphs = it.glyphs ?? [];
  const rows = lines.length + Number(glyphs.length > 0);
  if (!lines.some(line => line.trim()) && !glyphs.length) throw new Error(`paint "${it.name}" needs lettering or glyphs`);
  const pitch = cap * 1.45, height = cap + (rows - 1) * pitch;
  const glyphPitch = cap * 1.25;
  const width = Math.max((glyphs.length - 1) * glyphPitch + cap, ...lines.map(line => paintLineWidth(line, cap)));
  return { cap, width, height, pitch, glyphPitch };
}

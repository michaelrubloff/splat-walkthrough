/**
 * The graphics at a film time, as the engines draw them: what the frame shows is loaded first (a screen's clip frame,
 * core/src/kinds/screenFrames.ts), then the graphics are posed. An older project's graphics have no prepare.
 */
export type GfxAt = { prepare?: (t: number) => Promise<void>; update: (t: number) => void };

export async function gfxAt(gfx: GfxAt | null | undefined, t: number): Promise<void> {
  if (!gfx) return;
  await gfx.prepare?.(t);
  gfx.update(t);
}

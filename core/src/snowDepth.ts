/** snowbuild stores consecutive groups of splats by millimeters above their support. */
export function snowBins(comments: unknown, count: number): number[] | undefined {
  const tag = "snow_mm ";
  const line = Array.isArray(comments) && comments.find(c => typeof c === "string" && c.startsWith(tag));
  const bins: number[] = line ? line.slice(tag.length).split(" ").map(Number) : [];
  if (bins.length && bins.length <= 601 && bins.every(n => Number.isSafeInteger(n) && n >= 0) &&
      bins.reduce((a, b) => a + b, 0) === count) return bins;
}

/** fxlib lowers the center by rise * (1 - weight) and multiplies alpha by weight.
 * A cap resting more than 8 cm above the paint belongs to a separate object. */
export function paintBurialWeight(gap: number, rise: number, opacity: number, phase = 1) {
  if (gap - rise > .08) return;
  if (gap <= 0 || !(opacity > 0)) return Infinity;
  // Stagger the last few percent so a level inscription doesn't switch in one frame.
  const opaque = (.90 + .04 * phase) / opacity;
  return Math.max(opaque, rise > 0 ? 1 - gap / rise : 0);
}

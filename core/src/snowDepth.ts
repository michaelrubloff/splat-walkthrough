/** snowbuild stores consecutive groups of splats by millimeters above their support. */
export function snowBins(comments: unknown, count: number): number[] | undefined {
  const tag = "snow_mm ";
  const line = Array.isArray(comments) && comments.find(c => typeof c === "string" && c.startsWith(tag));
  const bins: number[] = line ? line.slice(tag.length).split(" ").map(Number) : [];
  if (bins.length && bins.length <= 601 && bins.every(n => Number.isSafeInteger(n) && n >= 0) &&
      bins.reduce((a, b) => a + b, 0) === count) return bins;
}

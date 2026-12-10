// Plain numbers only: the recipes also run in the review Library, which has no scene.
/** Rough size of a label for its words, in meters (the builder fits the lettering to the plate it is given). */
export const labelSize = (text: string, sub: string | undefined, design: string | undefined) => {
  const placard = design === "placard";
  const h = placard ? (sub ? 0.36 : 0.28) : (sub ? 0.5 : 0.36);
  // The text column keeps about a third of the height free at the sides; capitals run 0.62 em wide on average.
  const head = h * (placard ? (sub ? 0.26 : 0.34) : sub ? 0.36 : 0.46);
  const small = h * (placard ? 0.15 : 0.24);
  const words = Math.max([...text].length * head * 0.62, [...(sub ?? "")].length * small * 0.58);
  const w = words + h * (placard ? 0.45 : 0.55);
  const [lo, hi] = placard ? [0.45, 1.1] : [0.9, 3];
  return { w: Math.min(hi, Math.max(lo, Math.ceil(w * 100) / 100)), h };
};

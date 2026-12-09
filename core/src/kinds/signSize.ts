// Plain numbers only: the recipes also run in the review Library, which has no scene.
/** Rough size of a sign for its words, in meters (the builder fits the lettering to the plate it is given). */
export const signSize = (text: string) => {
  const h = 0.6;
  // The text column starts 0.245 plate heights in and keeps 0.16 free; capitals are 0.42 of the height, 0.66 em wide.
  const w = h * (0.405 + 0.42 * 0.66 * [...text].length);
  return { w: Math.min(3.6, Math.max(1.2, Math.ceil(w * 100) / 100)), h };
};

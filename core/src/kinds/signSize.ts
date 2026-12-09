// Plain numbers only: the recipes also run in the review Library, which has no scene.
export const SIGN_MIN_CAP_PX = 24; // capitals at least this tall on a 1920x1080 frame at the reading distance
export const SIGN_MAX_CAP = 0.35; // m
export const SIGN_CAP_SHARE = 0.3; // capitals are this share of the plate's height (faceOf's estimate)

/**
 * The capital height (m) a sign needs to read from `distance` meters on a 1920x1080 frame with horizontal field of
 * view `hFov` degrees: 24 px, at least the 0.18 m of a 0.6 m plate and at most 0.35 m.
 */
export const signCapHeight = (distance: number, hFov: number) => {
  const focalPx = 960 / Math.tan((hFov / 2) * (Math.PI / 180));
  const cap = SIGN_MIN_CAP_PX * Math.max(distance, 0) / focalPx;
  return Math.min(SIGN_MAX_CAP, Math.max(0.6 * SIGN_CAP_SHARE, cap));
};

/** Rough size of a sign for its words, in meters (the builder fits the lettering to the plate it is given). */
export const signSize = (text: string, cap = 0.6 * SIGN_CAP_SHARE) => {
  const h = Math.round((cap / SIGN_CAP_SHARE) * 1000) / 1000;
  // The text column starts 0.245 plate heights in and keeps 0.16 free; capitals are 0.42 of the height, 0.66 em wide.
  const w = h * (0.405 + 0.42 * 0.66 * [...text].length);
  return { w: Math.min(8, Math.max(2 * h, Math.ceil(w * 100) / 100)), h };
};

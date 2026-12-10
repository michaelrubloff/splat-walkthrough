// Plain numbers only: the recipes also run in the review Library, which has no scene.
export const SIGN_MIN_CAP_PX = 24; // capitals at least this tall on a 1920x1080 frame at the reading distance
export const SIGN_MAX_CAP = 0.35; // m: the most a note's capitals grow to (a sign's, a label's, a pylon's, a board's)
export const SIGN_CAP_SHARE = 0.3; // capitals are this share of the plate's height (faceOf's estimate)

const tanHalf = (hFov: number) => Math.tan((hFov / 2) * (Math.PI / 180));

/** How tall (px) capitals `cap` m tall stand on a frame `width` px wide, from `distance` m (export-gfx's measure). */
export const capPx = (cap: number, distance: number, hFov: number, width = 1920) =>
  distance > 0 ? (cap * (width / 2)) / tanHalf(hFov) / distance : Infinity;

/** The capital height (m) that comes to 24 px from `distance` m on a frame `width` px wide, horizontal field of view `hFov`. */
export const readingCap = (distance: number, hFov: number, width = 1920) =>
  (SIGN_MIN_CAP_PX * Math.max(distance, 0) * tanHalf(hFov)) / (width / 2);

/**
 * The capital height (m) a sign needs to read from `distance` meters on a frame `width` px wide (1920 at 1080p) with
 * horizontal field of view `hFov` degrees: 24 px, at least the 0.18 m of a 0.6 m plate and at most 0.35 m.
 */
export const signCapHeight = (distance: number, hFov: number, width = 1920) =>
  Math.min(SIGN_MAX_CAP, Math.max(0.6 * SIGN_CAP_SHARE, readingCap(distance, hFov, width)));

/** Rough size of a sign for its words, in meters (the builder fits the lettering to the plate it is given). */
export const signSize = (text: string, cap = 0.6 * SIGN_CAP_SHARE) => {
  const h = Math.round((cap / SIGN_CAP_SHARE) * 1000) / 1000;
  // The text column starts 0.245 plate heights in and keeps 0.16 free; capitals are 0.42 of the height, 0.66 em wide.
  const w = h * (0.405 + 0.42 * 0.66 * [...text].length);
  return { w: Math.min(8, Math.max(2 * h, Math.ceil(w * 100) / 100)), h };
};

/** Where a piece's lettering is read from (gfx-add's measure on the walk, else the note's camera), and the frame's lens and width. */
export type Reading = { distance: number; hFov: number; width: number };

/**
 * What to tell the user when a piece's capitals still come to under 24 px where it is read from: their height and size
 * there, the most the kind grows to (`most`), and what to do besides pinning the note nearer (`fix`). Undefined when
 * they read, or when nothing says where it is read from.
 */
export function readWarning(cap: number, reading: Reading | undefined, most: string, fix?: string): string | undefined {
  if (!reading || !(cap > 0)) return undefined;
  const px = capPx(cap, reading.distance, reading.hFov, reading.width);
  if (px >= SIGN_MIN_CAP_PX - 0.05) return undefined;
  return `capitals ${cap.toFixed(2)} m tall come to about ${Math.round(px)} px from ${reading.distance.toFixed(1)} m, the farthest it is read from `
    + `(${SIGN_MIN_CAP_PX} px is the least); ${most}: pin the note nearer the walk${fix ? `, or ${fix}` : ""}`;
}

// Plain numbers only: the recipes also run in the review Library, which has no scene.
import { SIGN_MAX_CAP } from "./signSize.ts";

/** A label's capitals as a share of its plate's height, with a second line and without (faceOf's estimate). */
export const labelCapShare = (sub: boolean) => sub ? 0.25 : 0.32;
/** The widest a label's plate is, by design (m). */
export const labelMaxW = (design: string | undefined) => design === "placard" ? 1.1 : 3;

/**
 * Rough size of a label for its words, in meters (the builder fits the lettering to the plate it is given). With `cap`
 * (m), the plate grows from its own height until its capitals are that tall, to capitals of 0.35 m at most. `needW` is
 * the width the words want; past labelMaxW the plate stops and the builder shrinks the lettering to fit.
 */
export const labelSize = (text: string, sub: string | undefined, design: string | undefined, cap?: number) => {
  const placard = design === "placard";
  const base = placard ? (sub ? 0.36 : 0.28) : (sub ? 0.5 : 0.36);
  const share = labelCapShare(!!sub);
  const h = cap === undefined ? base : Math.min(SIGN_MAX_CAP / share, Math.max(base, Math.ceil((cap / share) * 100) / 100));
  // The text column keeps about a third of the height free at the sides; capitals run 0.62 em wide on average.
  const head = h * (placard ? (sub ? 0.26 : 0.34) : sub ? 0.36 : 0.46);
  const small = h * (placard ? 0.15 : 0.24);
  const words = Math.max([...text].length * head * 0.62, [...(sub ?? "")].length * small * 0.58);
  const needW = Math.ceil((words + h * (placard ? 0.45 : 0.55)) * 100) / 100;
  const lo = placard ? 0.45 : 0.9;
  return { w: Math.min(labelMaxW(design), Math.max(lo, needW)), h, needW };
};

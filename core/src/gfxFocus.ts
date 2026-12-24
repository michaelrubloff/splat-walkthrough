/** Time windows use frame indices, inclusive at the start and exclusive at the end. */
export type FrameRun = [number, number];
export const MAX_BLUR_SHARE = 0.05;
const MAX_BLUR_SHARE_TEXT = `${Number((MAX_BLUR_SHARE * 100).toFixed(6))}%`;
export const sharpLetters = (sigma: number, caps: number) => caps > 0 && sigma < MAX_BLUR_SHARE * caps;
export const readingFrames = (fps: number) => Math.ceil(0.5 * fps);

export function frameRuns(flags: readonly boolean[], minFrames: number): FrameRun[] {
  const runs: FrameRun[] = [];
  let start = 0;
  for (let f = 0; f <= flags.length; f++) {
    if (flags[f]) continue;
    if (f - start >= minFrames) runs.push([start, f]);
    start = f + 1;
  }
  return runs;
}

export type FocusLens = { gainPx: number[]; band: number; blurCapPx: number };

/** A depth interval around focus for the same lettering translated along the viewing ray at its current angle.
 * Upright caps project to k/z. For two road-cap endpoints at z +/- h their separation is k*z/(z*z-h*h),
 * so k/z is a conservative lower bound. Give only depths that also keep at least 18 output pixels. */
export function depthAdvice(focus: number, gain: number, band: number, blurCap: number, k: number, h = 0): string {
  if (!(k > 0)) return "The projected lettering has no measurable height for a depth recommendation.";
  // Uncapped sigma < MAX_BLUR_SHARE*k/z iff |z-focus| - band*z < MAX_BLUR_SHARE*k/gain.
  const allowance = gain > 0 ? MAX_BLUR_SHARE * k / gain : Infinity;
  const near = (focus - allowance) / (1 + band);
  const far = (focus + allowance) / (1 - band);
  // The radius cap can extend the interval toward the camera when the two intervals overlap.
  const capped = MAX_BLUR_SHARE * k / blurCap;
  const low = Math.max(0.1 + h, capped > near ? 0 : near);
  const high = Math.max(capped, far);
  // Round toward the interior. Neither a printed endpoint nor a rounded time should promise a failing edit.
  const lo = (Math.floor(low * 100) + 1) / 100;
  const hi = (Math.ceil(high * 100) - 1) / 100;
  if (hi < lo) return `No depth around focus keeps blur under ${MAX_BLUR_SHARE_TEXT} of the capitals at the reported precision.`;
  const readable = Math.min(hi, Math.floor(k / 18 * 100) / 100);
  const caps = (z: number) => (k * z / (z * z - h * h)).toFixed(1);
  const optical = Number.isFinite(hi)
    ? `Blur stays under ${MAX_BLUR_SHARE_TEXT} at ${lo.toFixed(2)}–${hi.toFixed(2)} m camera depth around focus (${caps(lo)} to ${caps(hi)} px capitals).`
    : "The lens adds no depth-of-field blur at this frame.";
  if (lo > readable) return optical + " No verified depth around focus also gives 18 px capitals at this angle.";
  return optical + ` Try a note ${lo.toFixed(2)}–${readable.toFixed(2)} m deep at the same angle `
    + `(${caps(lo)} to ${caps(readable)} px capitals).`;
}

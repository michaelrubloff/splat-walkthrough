/** Size of a note thumbnail: `targetWidth` wide (at least 1 px), the source's aspect ratio. */
export const thumbSize = (srcW: number, srcH: number, targetWidth: number): [number, number] => {
  const w = Math.max(1, Math.round(targetWidth));
  return [w, Math.max(1, Math.round((srcH * w) / Math.max(1, srcW)))];
};

/** Size of a still: the source's size, or smaller so the long side is at most `maxSide` px. Never enlarged. */
export const cappedSize = (srcW: number, srcH: number, maxSide: number): [number, number] => {
  const long = Math.max(srcW, srcH);
  if (long <= maxSide) return [srcW, srcH];
  const k = maxSide / long;
  return [Math.max(1, Math.round(srcW * k)), Math.max(1, Math.round(srcH * k))];
};

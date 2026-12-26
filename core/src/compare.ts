import type { Background } from "./room.ts";
import type { FxDef } from "./track.ts";

export type VersionDef = { id: string; label: string; fx?: FxDef; background: Background | null };
export type Cut = { kind: "swipe"; at: number };

// Compare at pixel centers. Send an integer boundary to the GPU so rounding a
// fractional position to float32 cannot change which side owns a tie.
export const firstRight = (cut: Cut, width: number) =>
  Math.max(0, Math.min(width, Math.ceil(cut.at * width - 0.5)));

export function visible(cut: Cut, width?: number): number[] {
  const boundary = width === undefined ? cut.at : firstRight(cut, width);
  return boundary <= 0 ? [1] : boundary >= (width ?? 1) ? [0] : [0, 1];
}

export function versionAt(cut: Cut, x: number, _y: number, w: number, _h: number): number {
  return x < firstRight(cut, w) ? 0 : 1;
}

// Raw texel row for a top-origin canvas pixel. Three's textureLoad does this conversion.
export const targetRow = (y: number, height: number, backend: "webgpu" | "webgl2") =>
  backend === "webgl2" ? height - 1 - y : y;

export const SWIPE_KEYS = [[0, 0], [1, 0], [3, 1], [4.5, 1], [6, 0.5], [8, 0.5]] as const;
/** Share covered by the second version. */
export function swipeAt(t: number): number {
  for (let i = 1; i < SWIPE_KEYS.length; i++) {
    const [end, b] = SWIPE_KEYS[i];
    if (t > end) continue;
    const [start, a] = SWIPE_KEYS[i - 1];
    const u = Math.max(0, (t - start) / (end - start));
    return a + (b - a) * u * u * (3 - 2 * u);
  }
  return SWIPE_KEYS[SWIPE_KEYS.length - 1][1];
}

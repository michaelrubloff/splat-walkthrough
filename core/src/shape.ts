/**
 * Output shape, canonical render sizes, lens-angle conversion, and short-side optical scaling.
 *
 * Shared by all three engines (Remotion, HyperFrames, PlayCanvas) and by the Node scripts. Pure TypeScript: no
 * three.js, no PlayCanvas, no DOM.
 *
 * One project setting (`SHAPE` in `src/blocking.ts`) picks the output aspect ratio; 16:9 is the default. Every size
 * rule that keeps optics consistent across resolutions and shapes (splat radius cap, bloom mip level, sensor grain)
 * keys off the frame's short side `min(width, height)` relative to 1080 px, so 1080x1920 gets the same optics as
 * 1920x1080 and every 16:9 resolution evaluates to the exact same floating-point values as before.
 */

export type Shape = "16:9" | "9:16" | "1:1" | "4:5";
export type SizeTier = "meter" | "preview" | "720p" | "1080p" | "4K" | "6K" | "8K";

/**
 * How `LENS_HFOV` (defined as the horizontal angle of a 16:9 frame) maps to non-16:9 shapes:
 *  - "diagonal" (default): preserves the 16:9 diagonal angle. On 9:16 this is the same phone turned 90 degrees
 *    (38.7 x 64.0 deg at LENS_HFOV = 64); on 4:5 (48.3 x 58.3 deg) and 1:1 (53.8 x 53.8 deg) it keeps the same
 *    lens magnification instead of widening.
 *  - "long": `LENS_HFOV` spans the frame's longer side `max(width, height)`. Identical to "diagonal" on 16:9 and
 *    9:16; wider on 4:5 (53.1 x 64.0 deg) and 1:1 (64.0 x 64.0 deg).
 *  - "horizontal": keeps `LENS_HFOV` across the width regardless of height (very wide vertically on 9:16).
 */
export type LensMode = "diagonal" | "long" | "horizontal";

export const DEFAULT_SHAPE: Shape = "16:9";
export const DEFAULT_LENS_MODE: LensMode = "diagonal";

export type ShapeSpec = {
  aspect: [number, number];
  meter: [number, number];
  preview: [number, number];
  "720p": [number, number];
  "1080p": [number, number];
  "4K": [number, number];
  "6K": [number, number];
  "8K": [number, number];
};

// Every canonical width and height is even (required by H.264 yuv420p) and matches its exact aspect ratio.
export const SHAPES: Record<Shape, ShapeSpec> = {
  "16:9": {
    aspect: [16, 9],
    meter: [320, 180],
    preview: [640, 360],
    "720p": [1280, 720],
    "1080p": [1920, 1080],
    "4K": [3840, 2160],
    "6K": [6144, 3456],
    "8K": [7680, 4320],
  },
  "9:16": {
    aspect: [9, 16],
    meter: [180, 320],
    preview: [360, 640],
    "720p": [720, 1280],
    "1080p": [1080, 1920],
    "4K": [2160, 3840],
    "6K": [3456, 6144],
    "8K": [4320, 7680],
  },
  "1:1": {
    aspect: [1, 1],
    meter: [180, 180],
    preview: [360, 360],
    "720p": [720, 720],
    "1080p": [1080, 1080],
    "4K": [2160, 2160],
    "6K": [3456, 3456],
    "8K": [4320, 4320],
  },
  "4:5": {
    aspect: [4, 5],
    meter: [192, 240],
    preview: [360, 450],
    "720p": [720, 900],
    "1080p": [1080, 1350],
    "4K": [2160, 2700],
    "6K": [3456, 4320],
    "8K": [4320, 5400],
  },
};

export const SHAPE_LIST: readonly Shape[] = ["16:9", "9:16", "1:1", "4:5"];
export const LENS_MODES: readonly LensMode[] = ["diagonal", "long", "horizontal"];
export const SIZE_TIERS: readonly SizeTier[] = ["meter", "preview", "720p", "1080p", "4K", "6K", "8K"];

const DEG = Math.PI / 180;
const DIAG_16_9 = Math.hypot(16, 9);

export const isShape = (v: unknown): v is Shape => typeof v === "string" && v in SHAPES;

export const parseShape = (v?: unknown): Shape => {
  if (v === undefined || v === null || v === "") return DEFAULT_SHAPE;
  if (isShape(v)) return v;
  throw new Error(`unknown SHAPE ${JSON.stringify(v)}: expected one of ${SHAPE_LIST.join(", ")}`);
};

export const isLensMode = (v: unknown): v is LensMode =>
  v === "diagonal" || v === "long" || v === "horizontal";

export const parseLensMode = (v?: unknown): LensMode => {
  if (v === undefined || v === null || v === "") return DEFAULT_LENS_MODE;
  if (isLensMode(v)) return v;
  throw new Error(`unknown LENS_MODE ${JSON.stringify(v)}: expected one of ${LENS_MODES.join(", ")}`);
};

export const isSizeTier = (v: unknown): v is SizeTier =>
  v === "meter" || v === "preview" || v === "720p" || v === "1080p" || v === "4K" || v === "6K" || v === "8K";

export const parseSizeTier = (v: string): SizeTier => {
  const norm = v.toLowerCase();
  if (norm === "meter" || norm === "preview" || norm === "720p" || norm === "1080p") return norm;
  const up = v.toUpperCase();
  if (up === "4K" || up === "6K" || up === "8K") return up;
  throw new Error(`unknown --res ${JSON.stringify(v)}: expected one of ${SIZE_TIERS.join(", ")}`);
};

export const shapeSize = (shape: Shape, tier: SizeTier = "1080p"): [number, number] => {
  const [w, h] = SHAPES[shape][tier];
  return [w, h];
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Output height (even px) for a given width under `shape`. Exact for all standard 16:9 widths. */
export const heightForWidth = (shape: Shape, width: number): number => {
  const [aw, ah] = SHAPES[shape].aspect;
  return even((width * ah) / aw);
};

/** Output width (even px) for a given height under `shape`. */
export const widthForHeight = (shape: Shape, height: number): number => {
  const [aw, ah] = SHAPES[shape].aspect;
  return even((height * aw) / ah);
};

/**
 * Horizontal field of view (degrees) for an output frame of `width x height`, given the film's `LENS_HFOV`
 * (its horizontal angle at 16:9) and `LENS_MODE`.
 *
 * Returns `lensFov` directly (no trigonometric round-trip) on any 16:9 frame so 16:9 renders stay bit-identical.
 */
export const frameHFov = (
  lensFov: number,
  width: number,
  height: number,
  mode: LensMode = DEFAULT_LENS_MODE,
): number => {
  if (mode === "horizontal") return lensFov;
  if (mode === "long") {
    if (width >= height) return lensFov;
    return (2 * Math.atan(Math.tan((lensFov / 2) * DEG) * (width / height))) / DEG;
  }
  // "diagonal": preserve the 16:9 sensor diagonal
  if (width * 9 === height * 16) return lensFov;
  if (width * 16 === height * 9) {
    return (2 * Math.atan(Math.tan((lensFov / 2) * DEG) * (width / height))) / DEG;
  }
  const t0 = Math.tan((lensFov / 2) * DEG);
  const td = (t0 * DIAG_16_9) / 16;
  const tx = (td * width) / Math.hypot(width, height);
  return (2 * Math.atan(tx)) / DEG;
};

/** Short-side scale relative to 1080p (1.0 at 1920x1080, 1080x1920, 1080x1080, 1080x1350; 2.0 at 4K). */
export const shortSideScale = (width: number, height: number): number => Math.min(width, height) / 1080;

/**
 * Maximum splat on-screen radius in pixels of the reference render ([pixel-radius], [pc-radius]).
 * Keyed to the short side so 1080x1920 matches 1920x1080 (512 px) and 2160x3840 matches 3840x2160 (1024 px).
 */
export const maxSplatRadius = (width: number, height: number): number => 512 * shortSideScale(width, height);

/** Mip-level offset for sensor veiling glare/bloom ([res-scale]). Keyed to the short side. */
export const bloomLodFor = (width: number, height: number): number => Math.max(0, Math.log2(shortSideScale(width, height)));

/** Per-pixel sensor grain multiplier ([res-scale]). Keyed to the short side. */
export const grainScaleFor = (width: number, height: number): number => Math.sqrt(Math.max(1, shortSideScale(width, height)));

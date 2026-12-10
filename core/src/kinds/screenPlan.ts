/**
 * Screens on real structure that play the user's own footage, as plain numbers (no three.js, no DOM), so
 * scripts/export-gfx.mts, the recipe and the tests can read them under Node: each design's sizes, the checks on an item,
 * the frame rule (which clip frame a film time shows), the power-on and the light. src/kinds/screen.ts draws them;
 * src/kinds/screenFrames.ts loads the frames (public/screens/<src>/, tools/screenframes.py).
 *
 *   ledWall   an LED video wall: a 6 mm pixel pitch in 32 x 32 LED modules (0.192 m), module seams, cabinets on rails
 *   bezel     a display panel in a thin bezel, its backlight blooming past the edges
 *   crtStack  six old CRT monitors, three across and two high, each showing the clip with scanlines and curvature
 *
 * Power-on takes 0.6 s from t0 (LED modules wake in a sweep, the backlight fades up from black, the CRTs open from a
 * line); the clip starts at tOn = t0 + 0.6 s and is dark before it.
 */
import type { ScreenItem } from "../gfxPlan.ts";
import { lightPower } from "../lightBudget.ts";

export const SCREEN_DESIGN_IDS = ["ledWall", "bezel", "crtStack"] as const;
export type ScreenDesign = typeof SCREEN_DESIGN_IDS[number];
export const SCREEN_POWER_ON = 0.6; // s from t0 to the first clip frame
export const SCREEN_W = 1.6; // m: the picture's width when the user gives none
export const SCREEN_ASPECT = 9 / 16; // the picture's height over its width until the clip's manifest is read
export const SCREEN_LIGHT_OUT = 0.3; // m in front of the face's middle
export const SCREEN_STANDOFF = 0.01; // the recipe puts the back this far off the wall's visible front
export const SCREEN_HANG_DROP = 0.45; // m a hung screen's top edge hangs below what it hangs from

/** LED wall: the pitch, LEDs a module side, modules a cabinet side, the trim round the face, cabinet and rail depths. */
export const LED = { pitch: 0.006, module: 32, cabinet: 3, trim: 0.014, depth: 0.075, mount: 0.06, flash: 0.09 } as const;
export const LED_MODULE = LED.pitch * LED.module; // 0.192 m
/** Display: the bezel's sides, top and bottom, the panel's and its rear body's depths, and the wall mount's depth. */
export const BEZEL = { side: 0.014, top: 0.014, bottom: 0.022, panel: 0.032, body: 0.035, mount: 0.045 } as const;
/**
 * CRT stack: case height and depth as shares of its width, the tube's visible width as a share of the case's (4:3), the
 * gap between cases, the shelf under each row and how far it reaches past the cases, the wall brackets' depth.
 */
export const CRT = { across: 3, high: 2, caseH: 0.88, caseD: 0.9, tube: 0.76, gap: 0.008, shelf: 0.014, lip: 0.02, mount: 0.04 } as const;
/** The picture's width (and height) each design takes, in meters. */
export const SCREEN_LIMITS: Record<ScreenDesign, { w: [number, number]; h?: [number, number] }> = {
  ledWall: { w: [0.4, 12], h: [0.2, 6] }, bezel: { w: [0.3, 3], h: [0.2, 2] }, crtStack: { w: [0.9, 3] },
};
/**
 * How bright the picture glows (times its own values), and how strongly the screen lights the scan: a white frame's
 * glow over the local white, which the frame on show scales by its luminance ([spill]).
 */
export const SCREEN_GLOW: Record<ScreenDesign, { picture: number; light: number }> = {
  ledWall: { picture: 1.45, light: 2.6 }, bezel: { picture: 1.25, light: 2.0 }, crtStack: { picture: 1.05, light: 1.3 },
};

const isDesign = (v: unknown): v is ScreenDesign => (SCREEN_DESIGN_IDS as readonly unknown[]).includes(v);
export const screenDesign = (it: Pick<ScreenItem, "design">): ScreenDesign => isDesign(it.design) ? it.design : "ledWall";
const bad = (it: Pick<ScreenItem, "name">, what: string) => new Error(`screen "${it.name}": ${what}`);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const ramp = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const easeInOutCubic = (x: number) => { const t = clamp01(x); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// ------------------------------------------------------------------------------------------------ the checks
/** Stops with the screen's name when it cannot be drawn. */
export function screenCheck(it: ScreenItem): void {
  if (it.mount !== "wall" && it.mount !== "hang") throw bad(it, `mount must be "wall" or "hang", not ${JSON.stringify((it as { mount?: unknown }).mount)}`);
  const { u, v, y } = it.at ?? { u: NaN, v: NaN, y: NaN };
  if (![u, v, y].every(Number.isFinite)) throw bad(it, "at must be a point");
  if (it.mount === "wall") {
    const n = it.normal ?? { u: NaN, v: NaN };
    if (!(finite(n.u) && finite(n.v) && Math.hypot(n.u, n.v) > 1e-6)) throw bad(it, "normal must be a direction out of the wall");
  } else {
    if (!(finite(it.hangTo) && it.hangTo > y)) throw bad(it, `hangTo ${it.hangTo} must be above the screen's top edge (at.y ${y})`);
    const f = it.faceToward ?? { u: NaN, v: NaN };
    if (!(finite(f.u) && finite(f.v))) throw bad(it, "faceToward must be a point of the room");
  }
  if (typeof it.src !== "string" || !/^[\w-]+$/.test(it.src)) {
    throw bad(it, `src ${JSON.stringify(it.src)} must name a folder in public/screens/ (letters, digits, - and _; gfx-add --src makes it)`);
  }
  if (it.loop !== undefined && typeof it.loop !== "boolean") throw bad(it, "loop must be true or false");
  const design = screenDesign(it), limits = SCREEN_LIMITS[design];
  const [lo, hi] = limits.w;
  if (!(finite(it.w) && it.w >= lo && it.w <= hi)) throw bad(it, `w must be from ${lo} to ${hi} m for ${design}, not ${it.w}`);
  if (it.h !== undefined) {
    if (!limits.h) throw bad(it, `a ${design}'s monitors take their size from w alone: leave h out`);
    const [hlo, hhi] = limits.h;
    if (!(finite(it.h) && it.h >= hlo && it.h <= hhi)) throw bad(it, `h must be from ${hlo} to ${hhi} m for ${design}, not ${it.h}`);
  }
}

// ------------------------------------------------------------------------------------------------ the size
export type ScreenSpan = {
  design: ScreenDesign;
  w: number; h: number; // the housing (display and its frame) as the walker sees it
  depth: number; // the housing's depth, back to front
  face: number; hardware: number; // on a wall: how far the front and the end of the mount stand off the wall plane
  picture: { w: number; h: number; dy: number }; // the lit area (a crtStack: one tube's), and how far its middle sits above the housing's
  cols: number; rows: number; // ledWall: modules across and down; crtStack: monitors; bezel: 1 x 1
  caseW: number; caseH: number; caseD: number; // crtStack: one monitor's case
};

/**
 * How big the screen stands. `aspect` is the clip's height over its width (from its manifest); the item's own `h`
 * wins. An LED wall is built of whole modules, so its face is the nearest whole number of 0.192 m modules.
 */
export function screenSpan(it: ScreenItem, aspect = SCREEN_ASPECT): ScreenSpan {
  const design = screenDesign(it);
  const pw = it.w, ph = it.h ?? it.w * aspect;
  const none = { caseW: 0, caseH: 0, caseD: 0 };
  if (design === "ledWall") {
    const cols = Math.max(2, Math.round(pw / LED_MODULE)), rows = Math.max(1, Math.round(ph / LED_MODULE));
    const W = cols * LED_MODULE, H = rows * LED_MODULE;
    return { design, w: W + 2 * LED.trim, h: H + 2 * LED.trim, depth: LED.depth, face: LED.mount + LED.depth, hardware: LED.mount,
      picture: { w: W, h: H, dy: 0 }, cols, rows, ...none };
  }
  if (design === "bezel") {
    return { design, w: pw + 2 * BEZEL.side, h: ph + BEZEL.top + BEZEL.bottom, depth: BEZEL.panel + BEZEL.body,
      face: BEZEL.mount + BEZEL.body + BEZEL.panel, hardware: BEZEL.mount, picture: { w: pw, h: ph, dy: (BEZEL.bottom - BEZEL.top) / 2 },
      cols: 1, rows: 1, ...none };
  }
  const caseW = (pw - (CRT.across - 1) * CRT.gap) / CRT.across, caseH = CRT.caseH * caseW, caseD = CRT.caseD * caseW;
  const tw = CRT.tube * caseW;
  return { design, w: pw + 2 * CRT.lip, h: CRT.high * (caseH + CRT.shelf) + (CRT.high - 1) * CRT.gap, depth: caseD + CRT.lip,
    face: CRT.mount + caseD + CRT.lip, hardware: CRT.mount, picture: { w: tw, h: tw * 0.75, dy: 0.035 * caseH },
    cols: CRT.across, rows: CRT.high, caseW, caseH, caseD };
}

// ------------------------------------------------------------------------------------------------ the frame rule
/** The film time the clip starts at: the end of the power-on. */
export const screenOn = (it: Pick<ScreenItem, "t0">) => it.t0 + SCREEN_POWER_ON;

/**
 * The clip frame a screen shows at film time t: floor((t - tOn) * fps + 1e-6) (the 1e-6 keeps a time computed as
 * frame / fps on its own frame); undefined (dark) before tOn; after the last frame, the last (or wrapped, with loop).
 * `fps` is the manifest's: the film's own when gfx-add extracted the clip, so film frame k after tOn shows file k.
 */
export function clipFrame(t: number, tOn: number, fps: number, count: number, loop = false): number | undefined {
  const k = Math.floor((t - tOn) * fps + 1e-6);
  if (k < 0) return undefined;
  return k < count ? k : loop ? k % count : count - 1;
}

// ------------------------------------------------------------------------------------------------ the power-on
const hash = (seed: number, a: number) => {
  let h = Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(a + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
};
/** Seconds after t0 an LED module wakes: a sweep from left to right over 0.42 s, each module up to 0.1 s late (seeded). */
export const ledWake = (col: number, row: number, cols: number, seed: number) =>
  0.42 * (cols > 1 ? col / (cols - 1) : 0) + 0.1 * hash(seed, row * cols + col);
/** A module's brightness calibration (0.97 to 1.03) and its tint's drift (-1 to 1), seeded: LED walls are never even. */
export const ledTrim = (col: number, row: number, cols: number, seed: number) =>
  ({ gain: 0.97 + 0.06 * hash(seed + 11, row * cols + col), tint: 2 * hash(seed + 23, row * cols + col) - 1 });
/** How far a display's backlight has come up from black at s seconds after t0 (1 from tOn on). */
export const backlightAt = (s: number) => easeInOutCubic(ramp(s, 0, SCREEN_POWER_ON));
/** A CRT's raster at s seconds after t0: the bright line's strength, then how far it has opened (0 a line, 1 full height). */
export const crtOpen = (s: number) => ({ line: ramp(s, 0, 0.12), open: s <= 0.12 ? 0 : easeOutCubic(ramp(s, 0.12, SCREEN_POWER_ON)) });

/** Everything about a screen that moves, at film time t, for a clip of `count` frames at `fps`. */
export function screenState(it: ScreenItem, t: number, clip: { fps: number; count: number }) {
  const s = t - it.t0;
  const frame = clipFrame(t, screenOn(it), clip.fps, clip.count, it.loop === true);
  return { s, frame, on: frame !== undefined, backlight: backlightAt(s), crt: crtOpen(s) };
}

// ------------------------------------------------------------------------------------------------ the light
/** How strongly a screen lights the scan: its design's strength, times the live share of its lit area. */
export function screenLightPower(it: ScreenItem, alive: number, aspect = SCREEN_ASPECT): number {
  const span = screenSpan(it, aspect);
  const area = span.picture.w * span.picture.h * (span.design === "crtStack" ? CRT.across * CRT.high : 1);
  return lightPower(area, SCREEN_GLOW[span.design].light) * alive;
}

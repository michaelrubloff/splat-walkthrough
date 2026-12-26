/**
 * The tutorial film: a short walk on a crosswalk at Queensboro Plaza, under the elevated line, looking north.
 * Change a line, save the file, and the review window shows it. Undo is in the window.
 *
 * Its numbers fit one scan: Queensboro Plaza, 10,911,308 splats. Points are [u, v] in meters on the street. v gets
 * smaller as you walk. y is the height above the street.
 */
import { at, type Background, type FxCue, type FxLook, type Glide, type KeyOf, type Lean, type Move, type PortalKey, type WP } from "./room.ts";
import type { LensMode, Shape } from "./shape.ts";
import type { SoundCue } from "./sound.ts";
import type { PortalLook } from "./track.ts";

// ---- The lines the levels change ----

// The levels go here. An empty list shows the place as it was scanned.
export const EFFECTS: FxCue[] = [];

// What is behind the scan, where it holds nothing. This scan has no sky, so the film draws one: `top` is overhead,
// `low` is at the horizon. Each color is [red, green, blue] from 0 to 1. null is black.
export const BACKGROUND: Background | null = { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } };

// ---- The walk ----

// Points to look at: at(u, v, height).
export const SUBJ = {
  north: at(3.0, -45.0, 4.2), // the far side of the street, seen under the deck
};
export type Target = keyof typeof SUBJ | "path" | "pathLow";

// The route. The film starts at the first point and ends at the last. `dwell` is how many seconds the walker stands
// there. `speed` is the walking speed on the way to a point, in meters per second.
export const PATH: WP[] = [
  { u: -3.0, v: 18.5, dwell: 1.2 }, // stop 0: on the crosswalk
  { u: -3.0, v: 12.0, dwell: 2.2, speed: 1.15 }, // stop 1: past the first median, still under the deck
];
export const BASE_SPEED = 1.15;
export const EYE_HEIGHT_M = 1.7;

// Where the walker looks, and when. ["arr", 0] is the arrival at stop 0, which is the start of the film.
export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [
  { a: ["arr", 0], o: 0, target: "north", dur: 0.01 },
];
export const LEANS: Lean[] = [];
export const MOVE: Move = "walk";
export const GLIDE: Glide = { speed: 0.8, height: 1.5, ease: 0 };
export const TURN_PEAK_DEG = 30;
export const RANDOM_DRAWS = "per-event";

// ---- The camera ----

export const SHAPE: Shape = "16:9";
export const LENS_HFOV = 64; // how wide it sees, in degrees. 64 is a phone's main camera
export const LENS_MODE: LensMode = "diagonal";
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const PUPIL = { perM: 40, minMm: 35, maxMm: 50 };
export const AUTOFOCUS = { missIsFar: true, medianS: 2.4 };

// ---- Not used in this film ----

export const SOUNDS: SoundCue[] = []; // No effect sounds in the final mix.
export const PORTAL_KEYS: (PortalKey | null)[] = [];
export const PORTAL_LOOK: PortalLook | null = null;
export const FX_LOOK: FxLook = { glow: 0.5, glowKey: 1.05 };

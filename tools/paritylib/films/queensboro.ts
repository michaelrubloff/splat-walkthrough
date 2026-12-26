/**
 * A two-stop walk under an elevated line, for the render check (tools/parity.py). Its numbers fit the Queensboro
 * Plaza scan. tools/paritylib/kit.py adds each film's EFFECTS, and its BACKGROUND line when the film has one.
 */
import { at, type Background, type FxCue, type FxLook, type KeyOf, type Lean, type PortalKey, type WP } from "./room.ts";
import type { PortalLook } from "./track.ts";

export const SUBJ = {
  north: at(3.0, -45.0, 4.2), // the far side of the street, seen under the deck
  high: at(-60.0, -25.0, 42.0), // the open sky beside the line
};
export type Target = keyof typeof SUBJ | "path" | "pathLow";
export const PATH: WP[] = [{ u: -3.0, v: 18.5, dwell: 1.2 }, { u: -3.0, v: 16.5, dwell: 1.8, speed: 1.15 }];
export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [
  { a: ["arr", 0], o: 0, target: "north", dur: 0.01 },
  //UP { a: ["arr", 0], o: 0.8, target: "high", dur: 2.5 },
];
export const LEANS: Lean[] = [];
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const PUPIL = { perM: 40, minMm: 35, maxMm: 50 };
export const AUTOFOCUS = { missIsFar: true, medianS: 2.4 };
export const BASE_SPEED = 1.15;
export const EYE_HEIGHT_M = 1.7;
export const LENS_HFOV = 64;
export const TURN_PEAK_DEG = 30;
export const PORTAL_KEYS: PortalKey[] = [];
export const PORTAL_LOOK: PortalLook | null = null;
export const FX_LOOK: FxLook = { glow: 0.5, glowKey: 1.05 };

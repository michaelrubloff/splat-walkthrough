/**
 * A two-stop walk across a subway mezzanine, for the render check (tools/parity.py). Its numbers fit the Chambers
 * Street scan. tools/paritylib/kit.py adds each film's EFFECTS, and its BACKGROUND line when the film has one.
 */
import { at, type Background, type FxCue, type FxLook, type KeyOf, type Lean, type PortalKey, type WP } from "./room.ts";
import type { LensMode, Shape } from "./shape.ts";
import type { PortalLook } from "./track.ts";

export const SUBJ = {
  entry: at(11.5, 4.9, 2.2), // the sign over the turnstiles
  gate: at(7.8, 5.6, 1.25), // the dark beyond them
};
export type Target = keyof typeof SUBJ | "path" | "pathLow";
export const PATH: WP[] = [{ u: 3.35, v: 5.95, dwell: 0.35 }, { u: 4.3, v: 6.1, dwell: 2.2, speed: 0.62 }];
export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [
  { a: ["arr", 0], o: 0, target: "entry", dur: 0.01 },
  { a: ["arr", 1], o: -0.2, target: "gate", dur: 1.0 },
];
export const LEANS: Lean[] = [];
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const BASE_SPEED = 0.6;
export const SHAPE: Shape = "16:9";
export const LENS_HFOV = 64;
export const LENS_MODE: LensMode = "diagonal";
export const TURN_PEAK_DEG = 700;
export const PORTAL_KEYS: PortalKey[] = [];
export const PORTAL_LOOK: PortalLook | null = null;
export const FX_LOOK: FxLook = { glow: 0.55, glowKey: 2.0 };

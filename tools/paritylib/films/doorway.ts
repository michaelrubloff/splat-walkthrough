/**
 * A walk in a ring through a glowing doorway from one scan into another, for the render check (tools/parity.py).
 * Its numbers fit the Queensboro Plaza and Chambers Street scans. tools/paritylib/kit.py adds EFFECTS.
 */
import { at, type Background, type FxCue, type FxLook, type KeyOf, type Lean, type PortalKey, type WP } from "./room.ts";
import type { PortalLook } from "./track.ts";

export const SUBJ = { ahead: at(1.7, 2, 1.5) };
export type Target = keyof typeof SUBJ | "path" | "pathLow";
export const PATH: WP[] = [
  { u: -2.6, v: 2, dwell: 3, speed: 1.1 },
  { u: -1.3, v: 5, dwell: 1, speed: 1.1 },
  { u: 1.7, v: 5.6, dwell: 1, speed: 1.1 },
  { u: 4.8, v: 4.7, dwell: 1, speed: 1.1 },
  { u: 4.9, v: 0, dwell: 1, speed: 1.1 },
  { u: 1.6, v: -1.9, dwell: 1, speed: 1.1 },
  { u: -1.9, v: -0.9, dwell: 1, speed: 1.1 },
  { u: -2.7, v: 2, dwell: 1, speed: 1.1 },
  { u: 4.5, v: 2, dwell: 4, speed: 1.1 },
];
export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [{ a: ["arr", 0], o: 0, target: "ahead", dur: 0.01 }];
export const LEANS: Lean[] = [];
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const BASE_SPEED = 0.55;
export const LENS_HFOV = 64;
export const TURN_PEAK_DEG = 30;
export const PORTAL_KEYS: PortalKey[] = [{ ignite: 0.5, openS: 1.2, close: { a: ["arr", 8], o: 0.5 }, closeS: 1 }];
export const PORTAL_LOOK: PortalLook | null = {
  ring: 11000, sparks: 2400, trail: 9, haze: 48, hazeRgb: [1.0, 0.5, 0.1], spin: 2.6,
  ember: [[1.0, 0.93, 0.7], [1.0, 0.42, 0.05], [0.5, 0.06, 0.0]],
  emberGain: 3.2, glow: 0.45, glowKey: 1.05, light: 1,
  lightTint: [[1.18, 0.84, 0.52], [0.16, 0.05, 0.0]],
  peel: true,
};
export const FX_LOOK: FxLook = { glow: 0.5, glowKey: 1.05 };

import { at, type FxCue, type FxLook, type KeyOf, type Lean, type PortalKey, type WP } from "./room.ts";
import type { PortalLook } from "./track.ts";

export const SUBJ = {
  ahead: at(4.0, 0.0, 1.4),
  frame: at(2.4, -1.94, 1.4),
};
export type Target = keyof typeof SUBJ | "path" | "pathLow";

export const PATH: WP[] = [
  { u: 0.0, v: 0.0, dwell: 1.5 },
  { u: 1.5, v: 0.2, dwell: 0.8, speed: 0.65 },
  { u: 3.0, v: 0.0, dwell: 1.5, speed: 0.55 },
];

export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [
  { a: ["arr", 0], o: 0, target: "ahead", dur: 0.01 },
  { a: ["dep", 0], o: 0.3, target: "frame", dur: 1.2 },
  { a: ["dep", 1], o: 0.2, target: "ahead", dur: 1.2 },
];

export const LEANS: Lean[] = [];
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const BASE_SPEED = 0.55;
export const LENS_HFOV = 64;
export const TURN_PEAK_DEG = 30;
export const PORTAL_KEYS: PortalKey[] = [];
export const PORTAL_LOOK: PortalLook | null = null;
export const EFFECTS: FxCue[] = [];
export const FX_LOOK: FxLook = { glow: 0.5, glowKey: 1.05 };

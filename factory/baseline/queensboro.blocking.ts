/**
 * The factory's measuring clip at Queensboro Plaza: a 12 s vertical glide up the crosswalk under the elevated line. It is
 * the same in every baseline run, so the times of two releases can be compared. It is not an approved shot.
 *
 * Room frame (src/scene.json): C = the column beside the crosswalk on the second median. U runs along the line toward the
 * north-east, V across it toward the south kerb.
 */
import { at, type Background, type FxCue, type FxLook, type Glide, type KeyOf, type Lean, type Move, type PortalKey, type WP } from "./room.ts";
import type { LensMode, Shape } from "./shape.ts";
import type { PortalLook } from "./track.ts";

export const SUBJ = {
  north: at(3.0, -45.0, 4.2), // the far side of the street, seen under the deck
};
export type Target = keyof typeof SUBJ | "path" | "pathLow";

export const PATH: WP[] = [
  { u: -3.0, v: 18.5, dwell: 0 },
  { u: -3.0, v: 13.1, dwell: 0 },
];
export const LOOKS: KeyOf<keyof typeof SUBJ>[] = [{ a: ["arr", 0], o: 0, target: "north", dur: 0.01 }];
export const LEANS: Lean[] = [];
export const PUPIL_BOOST_MM: Partial<Record<Target, number>> = {};
export const BASE_SPEED = 0.55;

export const MOVE: Move = "glide";
export const GLIDE: Glide = { speed: 0.45, height: 1.5, ease: 0 };

export const SHAPE: Shape = "9:16";
export const LENS_HFOV = 64;
export const LENS_MODE: LensMode = "diagonal";
export const BACKGROUND: Background | null = null;
export const TURN_PEAK_DEG = 30;
export const RANDOM_DRAWS = "per-event";

export const PORTAL_KEYS: (PortalKey | null)[] = [];
export const PORTAL_LOOK: PortalLook | null = null;
export const EFFECTS: FxCue[] = [];
export const FX_LOOK: FxLook = { glow: 0.5, glowKey: 1.05 };

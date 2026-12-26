/**
 * Sounds for the film's effects: what src/blocking.ts SOUNDS may say, and the sound each kind of effect makes by default.
 * src/soundState.ts puts them on the film's clock, scripts/export-timeline.mts writes them to tools/out/sound.json, and
 * tools/effectsound.py makes them as the final mix is made. Nothing that draws imports this file.
 */
import type { Cue, FxCue } from "./room.ts";
import type { FxItem } from "./track.ts";

// tools/effectsound.py makes each of these and says what it is. hush and wind are steady: they last as long as the effect.
export type SoundName = "arrive" | "sweep" | "wave" | "fall" | "hush" | "wind";

// One entry of SOUNDS. A rule for a kind beats `effects`; between two rules for one effect the later wins.
//   gain    dB, -24 to 12, on top of the sound's own level (which follows the loudness of the film's bed)
//   nth     which effect of that kind, counted from 0 in EFFECTS order; left out = all of them
//   offset  seconds, -5 to 5: earlier or later than the picture
//   lasts   seconds, 0.1 to 600; left out = 2 for a sound that passes, the rest of the film for a steady one
//   place   a film of several places: heard only while the lens is there; left out = everywhere
export type SoundCue =
  | { on: "effects"; gain?: number }
  | { on: FxCue["kind"]; nth?: number; sound?: SoundName | "none"; gain?: number; offset?: number }
  | { at: Cue; sound: SoundName; lasts?: number; gain?: number; place?: number | string };

export const STEADY: Record<SoundName, boolean> = { arrive: false, sweep: false, wave: false, fall: false, hush: true, wind: true };

/**
 * seconds: how long the effect takes to come. undo: when it is undone (FX_NEVER = not) and how long that takes.
 * limits: the shortest and longest a passing sound may be. A steady one keeps to the shortest only: it lasts as long as the effect.
 */
export type EffectSound = { sound: SoundName; seconds: number; limits?: [number, number]; undo?: { t: number; seconds: number } };

/** A kind with no row makes no sound; the export says so. */
export const EFFECT_SOUNDS: { [K in FxItem["kind"]]?: (it: Extract<FxItem, { kind: K }>) => EffectSound } = {
  dissolve: it => ({ sound: "sweep", seconds: it.reach / it.speed, limits: [0.6, 4], undo: { t: it.tBack, seconds: it.reach / it.speed } }),
  scan: it => ({ sound: "sweep", seconds: it.reach / it.speed, limits: [0.6, 4] }),
  unroll: it => ({ sound: "sweep", seconds: it.reach / it.speed, limits: [0.6, 4] }),
  ripple: it => ({ sound: "wave", seconds: it.life, limits: [0.6, 6] }),
  night: it => ({ sound: "fall", seconds: it.fall, limits: [1, 6], undo: { t: it.tDawn, seconds: it.rise } }),
  snow: it => ({ sound: "hush", seconds: it.grow, undo: { t: it.tMelt, seconds: it.melt } }),
  pattern: it => ({ sound: "arrive", seconds: it.ramp, limits: [0.6, 6], undo: { t: it.tBack, seconds: it.ramp } }),
  morph: it => ({ sound: "arrive", seconds: it.dur, limits: [0.6, 6] }),
};

// ---- tools/out/sound.json ----
// t0, t1: seconds on the film's clock; t1 null = the film's end. A steady sound rises over `rise` from t0 and is gone at
// t1, fading over `fall`. t0 may be before the film: the sound is cut to it. stays: only in a film of several places, when the lens is where
// the sound is.
export type SoundItem = {
  key: string; from: string; sound: SoundName; steady: boolean; t0: number; t1: number | null;
  rise?: number; fall?: number; gain: number; stays?: [number, number | null][];
};
export type SoundDoc = { format: "splat-walkthrough-sound"; version: 1; fps: number; frames: number; cues: SoundItem[] };
export const MAX_SOUNDS = 256; // tools/effectsound.py refuses more

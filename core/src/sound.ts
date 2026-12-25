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

/** seconds: how long the effect takes to come. undo: when it is undone (FX_NEVER = not) and how long that takes. */
export type EffectSound = { sound: SoundName; seconds: number; undo?: { t: number; seconds: number } };

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
/** A kind with no row makes no sound; the export says so. */
export const EFFECT_SOUNDS: { [K in FxItem["kind"]]?: (it: Extract<FxItem, { kind: K }>) => EffectSound } = {
  dissolve: it => {
    const seconds = clamp(it.reach / it.speed, 0.6, 4);
    return { sound: "sweep", seconds, undo: { t: it.tBack, seconds } };
  },
  scan: it => ({ sound: "sweep", seconds: clamp(it.reach / it.speed, 0.6, 4) }),
  unroll: it => ({ sound: "sweep", seconds: clamp(it.reach / it.speed, 0.6, 4) }),
  ripple: it => ({ sound: "wave", seconds: clamp(it.life, 0.6, 6) }),
  night: it => ({ sound: "fall", seconds: clamp(it.fall, 1, 6), undo: { t: it.tDawn, seconds: clamp(it.rise, 1, 6) } }),
  snow: it => ({ sound: "hush", seconds: it.grow, undo: { t: it.tMelt, seconds: it.melt } }),
  pattern: it => {
    const seconds = clamp(it.ramp, 0.6, 6);
    return { sound: "arrive", seconds, undo: { t: it.tBack, seconds } };
  },
  morph: it => ({ sound: "arrive", seconds: clamp(it.dur, 0.6, 6) }),
};

// ---- tools/out/sound.json ----
// t0, t1: seconds on the film's clock; t1 null = the film's end. A steady sound rises over `rise` from t0 and is gone at
// t1, fading over `fall`; its t0 may be before the film. stays: only in a film of several places, when the lens is where
// the sound is.
export type SoundItem = {
  key: string; from: string; sound: SoundName; steady: boolean; t0: number; t1: number | null;
  rise?: number; fall?: number; gain: number; stays?: [number, number | null][];
};
export type SoundDoc = { format: "splat-walkthrough-sound"; version: 1; fps: number; frames: number; cues: SoundItem[] };
export const MAX_SOUNDS = 256; // tools/effectsound.py refuses more

import type { Kind } from "./session.ts";

export type Clip = { fps: number; frames: number; seconds: number; poster: number };
export const MORPH_HOLD = 0.3;
export const PATTERN_RISE = 0.4;
export const ease = (x: number) => x * x * (3 - 2 * x);

export function parseClip(kind: Kind, duration?: string, rate = "24"): Clip | undefined {
  const fps = Number(rate);
  if (!/^\d+$/.test(rate) || !Number.isSafeInteger(fps) || fps < 1) throw Error("--fps needs a positive integer");
  if (duration === undefined) return;
  const requested = Number(duration);
  const frames = Math.round(requested * fps);
  if (!Number.isFinite(requested) || !Number.isSafeInteger(frames) || frames < 2) {
    throw Error("--clip needs a positive duration covering at least two frames at --fps");
  }
  const seconds = frames / fps;
  if (kind === "morph" && (seconds <= 2 * MORPH_HOLD || (frames - 1) / fps < seconds - MORPH_HOLD ||
    (Math.floor(MORPH_HOLD * fps) + 1) / fps >= seconds - MORPH_HOLD)) {
    throw Error("--clip and --fps must sample both 0.3 s morph holds and the transition between them");
  }
  return { fps, frames, seconds, poster: Math.min(frames - 1, Math.round(seconds * 0.6 * fps)) };
}

export function clipSample(kind: Kind, clip: Clip, elapsed: number) {
  const fraction = kind === "pattern" ? elapsed / (clip.seconds * PATTERN_RISE)
    : (elapsed - MORPH_HOLD) / (clip.seconds - 2 * MORPH_HOLD);
  const progress = ease(Math.max(0, Math.min(1, fraction)));
  return { progress, side: progress === 0 ? "source" : progress === 1 ? "target" : "blend" } as const;
}

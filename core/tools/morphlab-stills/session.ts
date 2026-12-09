import { libraryModes, modeThumbnail } from "../../../review/src/libraryModes.ts";
import { MORPH_DEFAULTS, MORPH_RANGES, PATTERN_DEFAULTS, PATTERN_RAMP, PATTERN_RANGES, PATTERN_SHOWCASE, type PatternSettings } from "../../src/morphlab/defaults.ts";
import { REVEAL_FIELDS, type PatternMode } from "../../src/morphlab/modes.ts";
import { FX_NEVER, type FilmDef, type FrameInputs, type FxItem, type PhoneCam, type SceneFrame } from "../../src/track.ts";
import type { Background } from "../../src/room.ts";
import type { Clip } from "./clip.ts";

export type Kind = keyof typeof libraryModes;
type Style = "clean" | "fire" | "plasma";
export type Still = { id: string; family: string; label: string; file: string; number: number; style?: Style };

type Overrides = { pattern?: Partial<PatternSettings>; morph?: { radius?: number; softness?: number } };

export function parseSettings(kind: Kind, text?: string): Overrides {
  if (text === undefined) return {};
  const settings: Record<string, string | number | boolean> = {};
  for (const part of text.split(",")) {
    const match = /^\s*(\w+)\s*=\s*([^=,\s]+)\s*$/.exec(part);
    if (!match) throw Error("--set expects key=value, got " + JSON.stringify(part));
    const [, key, raw] = match;
    if (Object.hasOwn(settings, key)) throw Error("--set repeats " + key);
    const allowed = kind === "pattern" ? Object.hasOwn(PATTERN_DEFAULTS, key) : key === "radius" || key === "softness";
    if (!allowed) throw Error("Unknown " + kind + " setting --set " + key);
    if (key === "axis" || key === "pattern") {
      const valid = key === "axis" ? ["x", "y", "z", "xyz"].includes(raw) : Object.hasOwn(REVEAL_FIELDS, raw);
      if (!valid) throw Error("Invalid --set " + key + "=" + raw);
      settings[key] = raw;
    } else if (typeof PATTERN_DEFAULTS[key as keyof PatternSettings] === "boolean") {
      if (raw !== "true" && raw !== "false") throw Error("--set " + key + " expects true or false");
      settings[key] = raw === "true";
    } else {
      const [min, max] = kind === "pattern" ? PATTERN_RANGES[key as keyof typeof PATTERN_RANGES] : MORPH_RANGES[key as "radius" | "softness"];
      const value = Number(raw);
      if (!Number.isFinite(value) || value < min || value > max) throw Error("--set " + key + " must be from " + min + " to " + max);
      if (key === "frequency" && value === 0) throw Error("--set frequency must be nonzero");
      if (["emitterCount", "instanceCount", "symmetry"].includes(key) && !Number.isInteger(value)) throw Error("--set " + key + " must be an integer");
      settings[key] = value;
    }
  }
  return kind === "pattern" ? { pattern: settings } : { morph: settings };
}

export function stillJobs(kind: Kind, subset?: string): Still[] {
  const modes = libraryModes[kind];
  const ids = subset === undefined ? modes.map(m => m.id) : [...new Set(subset.split(",").map(id => id.trim()))];
  const jobs: Still[] = ids.map(id => {
    const mode = modes.find(m => m.id === id);
    if (!mode) throw Error("Unknown " + kind + " mode " + JSON.stringify(id));
    return { ...mode, file: modeThumbnail(kind, id), ...(kind === "morph" ? { style: "clean" as const } : {}) };
  });
  if (kind === "morph") {
    const first = jobs[0];
    for (const style of ["fire", "plasma"] as const) {
      jobs.push({ ...first, style, file: "morph-" + first.id + "-" + style + ".jpg" });
    }
  }
  return jobs;
}

export type Inputs = {
  clip?: Clip;
  kind: Kind; jobs: Still[]; via: number; width: number; height: number; fps: number;
  place: number; overrides: Overrides;
  frame: FrameInputs; film?: FilmDef; camera: PhoneCam; scene: SceneFrame; background?: Background;
  captures: Record<string, string>; backend: "webgpu" | "webgl2";
};

export function stillPlace(kind: Kind, perFramePlace: number | undefined, frame: FrameInputs, film: FilmDef | undefined, via: number) {
  const place = perFramePlace ?? frame.film?.place ?? 0;
  if (!Number.isInteger(place) || place < 0 || place >= (film?.places.length ?? 1)) throw Error("Missing capture for frame place " + place);
  if (kind === "pattern") return place;
  const pair = film?.portals[via];
  if (!pair) throw Error("--kind morph needs two places joined by portal pair --via " + via);
  return place === pair.to ? pair.to : pair.from;
}

export function previewItem(input: Pick<Inputs, "kind" | "film" | "frame" | "fps" | "camera" | "via" | "place" | "overrides">,
  center: number[]): Extract<FxItem, { kind: Kind }> {
  const frame = input.frame;
  const t = frame.t ?? frame.film?.t ?? frame.frame / input.fps + input.camera.readout / 2;
  frame.t = t;
  const place = input.place;
  if (input.kind === "pattern") {
    // Keep the open-disc view across the crossing, including the far place visible through it.
    if (frame.film || input.film?.portals.length || place !== 0) {
      frame.film = { portal: 0, radius: 0, planeDist: 0, ...frame.film, t, place };
      delete frame.film.morph;
    }
    return { kind: "pattern", place, mode: 0, t0: t - 0.6 * PATTERN_RAMP, ramp: PATTERN_RAMP, tBack: FX_NEVER,
      center, settings: { ...PATTERN_DEFAULTS } };
  }
  if (input.film) {
    input.film.look = null;
    for (const portal of input.film.portals) portal.morphOnly = true;
  }
  const pair = input.film?.portals[input.via];
  if (!pair) throw Error("--kind morph needs two places joined by portal pair --via " + input.via);
  frame.film = { t, place, portal: input.via, morph: 0, radius: 0, planeDist: 0 };
  return {
    kind: "morph", place, to: place === pair.from ? pair.to : pair.from, via: input.via,
    mask: 0, style: 0, t0: t - MORPH_DEFAULTS.dur / 2, dur: MORPH_DEFAULTS.dur, center: [...frame.pos],
    radius: Math.min(MORPH_RANGES.radius[1], 2 * frame.focus + MORPH_DEFAULTS.softness), softness: MORPH_DEFAULTS.softness,
    ...input.overrides.morph,
  };
}

export function selectStill(item: ReturnType<typeof previewItem>, job: Still, overrides: Overrides = {}) {
  if (item.kind === "pattern") {
    item.mode = job.number;
    item.settings = { ...PATTERN_DEFAULTS, ...PATTERN_SHOWCASE[job.id as PatternMode], ...overrides.pattern };
    item.layout = job.id === "volumetricKaleidoscope" ? "volumetricKaleidoscope" : undefined;
  } else {
    item.mask = job.number;
    item.style = job.style === "fire" ? 1 : job.style === "plasma" ? 2 : 0;
  }
}

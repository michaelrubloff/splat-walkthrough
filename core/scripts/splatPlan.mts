/**
 * What saving a film's effects into a scan would keep at one moment, and everything it would leave out ([save-splat]).
 * Pure: no files, no three. FX_SAVE (src/fxMath.ts) holds the answer and the sentence for each kind of effect.
 */
import { FX_ON_SKY, FX_SAVE, fxDefGlows, fxItemActive } from "../src/fxMath.ts";
import type { Background } from "../src/room.ts";
import type { FxDef, FxItem } from "../src/track.ts";

export type PlanFilm = {
  fx?: FxDef; background: Background | null; labels: readonly string[];
  /** The film's places by index, and whether the saved one has a sky or added files. */
  places: readonly string[]; sky: boolean; added?: boolean;
  graphics: number; ring?: { glow: number; glowKey: number } | null;
};
export type PlanEffect = { label: string; kind: FxItem["kind"]; state: "saved" | "partly" | "idle" | "elsewhere" | "left out"; sentence: string };
export type SplatPlan = {
  /** The effects to write into the scan and into its sky file, in film order. */
  scan: FxItem[]; sky: FxItem[];
  effects: PlanEffect[]; leftOut: string[]; refused: string[]; glowKey: number;
};

// The kinds src/fxlib.ts createWorldModifier draws. Any other kind must not pass as saved.
const IN_SHADER: readonly string[] = ["dissolve", "scan", "night", "snow", "grade", "unroll", "ripple", "pattern"];

export function splatPlan(film: PlanFilm, time: number, place: number): SplatPlan {
  const items = film.fx?.items ?? [];
  const plan: SplatPlan = { scan: [], sky: [], effects: [], leftOut: [], refused: [], glowKey: film.ring?.glow ? film.ring.glowKey : film.fx?.glowKey ?? 1 };
  items.forEach((it, i) => {
    const label = film.labels[i] ?? `effect ${i}`;
    if (it.kind !== "morph" && it.kind !== "fog" && it.kind !== "formation" && it.kind !== "builtSnow" && !IN_SHADER.includes(it.kind)) {
      throw new Error(`${label}: saving a ${it.kind} effect is not supported, so nothing can be saved from this film.`);
    }
    const active = fxItemActive(it, time);
    const say = (state: PlanEffect["state"], sentence: string) => { plan.effects.push({ label, kind: it.kind, state, sentence }); };
    const leave = (part: string) => { if (!plan.leftOut.includes(part)) plan.leftOut.push(part); };
    if (it.kind === "morph") {
      if (!active) return say("idle", "It is not playing at this moment.");
      plan.refused.push(`${label}: ${FX_SAVE.morph.sentence}`);
      leave("the morph");
      return say("left out", FX_SAVE.morph.sentence);
    }
    if (it.place !== place) return say("elsewhere", `It is in ${film.places[it.place]}.`);
    if (!active) return say("idle", "It is not playing at this moment.");
    if (it.kind === "fog" || it.kind === "formation" || it.kind === "builtSnow") {
      leave(it.kind === "fog" ? "the fog and mist" : it.kind === "formation" ? "the gathered splats" : "the built snow");
      return say("left out", FX_SAVE[it.kind].sentence);
    }
    if (it.kind === "pattern" && it.layout) {
      const why = `${FX_SAVE.pattern.volumetric.sentence} Saving it is not supported yet.`;
      plan.refused.push(`${label}: ${why}`);
      leave("the copies of the scan");
      return say("left out", why);
    }
    if (it.kind === "pattern" && it.mode === 0) {
      leave("a pattern that changes nothing");
      return say("left out", FX_SAVE.pattern.passthrough.sentence);
    }
    plan.scan.push(it);
    if (film.sky && FX_ON_SKY.includes(it.kind)) plan.sky.push(it);
    if (it.kind === "night" && it.stars) leave("the stars");
    if (it.kind === "night" && it.sky) leave("the night's sky");
    if (it.kind === "snow" && it.fog) leave("the haze");
    if (it.kind === "snow" && it.flakes) leave("the falling snow");
    const whole = (it.kind === "night" && !it.stars && !it.sky) || (it.kind === "snow" && !it.flakes && !it.fog);
    const rule = it.kind === "night" && it.pick ? FX_SAVE.night.pick : FX_SAVE[it.kind];
    if (whole) say("saved", "All of it stays as it is at this moment.");
    else say(rule.save === "yes" ? "saved" : "partly", rule.sentence);
  });
  if (film.ring?.glow || film.fx && film.fx.glow > 0 && fxDefGlows(film.fx)) plan.leftOut.push("glow");
  if (film.background) plan.leftOut.push("background");
  if (film.ring) plan.leftOut.push("the portal rings and their light");
  if (film.graphics) plan.leftOut.push(`${film.graphics} graphic${film.graphics > 1 ? "s" : ""} with their light and shade`);
  if (film.sky && !plan.sky.length) plan.leftOut.push("the place's sky file, which these effects do not change");
  if (film.added) plan.leftOut.push("the place's added files");
  plan.leftOut.push("the camera's lens, blur, exposure and grain");
  return plan;
}

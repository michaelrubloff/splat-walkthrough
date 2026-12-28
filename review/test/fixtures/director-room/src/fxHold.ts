import { FX_NIGHT } from "./fxMath.ts";
import { FX_NEVER, type FxItem } from "./track.ts";

type HoldRule =
  | { type: "steady"; rise: "fall" | "grow" | "ramp"; factor: number; starsFactor?: number;
      end: "tClear" | "tDawn" | "tMelt" | "tBack"; cueEnd: "clear" | "dawn" | "melt" | "back" }
  | { type: "passes"; sentence: string };

export const FX_HOLD = {
  night: { type: "steady", rise: "fall", factor: 1, starsFactor: 1 + FX_NIGHT.starsFallDelay, end: "tDawn", cueEnd: "dawn" },
  fog: { type: "steady", rise: "grow", factor: 1, end: "tClear", cueEnd: "clear" },
  builtSnow: { type: "steady", rise: "grow", factor: 1, end: "tMelt", cueEnd: "melt" },
  snow: { type: "steady", rise: "grow", factor: 1, end: "tMelt", cueEnd: "melt" },
  grade: { type: "steady", rise: "grow", factor: 1, end: "tClear", cueEnd: "clear" },
  pattern: { type: "steady", rise: "ramp", factor: 1, end: "tBack", cueEnd: "back" },
  dissolve: { type: "passes", sentence: "The dissolve passes once." },
  scan: { type: "passes", sentence: "The scan passes once." },
  unroll: { type: "passes", sentence: "The unroll passes once." },
  ripple: { type: "passes", sentence: "The ripple passes once." },
  morph: { type: "passes", sentence: "A morph changes places and cannot be held." },
  formation: { type: "passes", sentence: "It belongs to a graphic and keeps that graphic's times." },
} as const satisfies Record<FxItem["kind"], HoldRule>;

export const heldStart = (rise: number) => -2 * rise;

export function fullyRisen(item: FxItem): boolean {
  const rule = FX_HOLD[item.kind];
  if (rule.type === "passes") return false;
  const factor = item.kind === "night" && item.stars ? FX_HOLD.night.starsFactor : rule.factor;
  return item.t0 + Reflect.get(item, rule.rise) * factor <= 0 && Reflect.get(item, rule.end) >= 0;
}

export function holdItem(item: FxItem): FxItem {
  const rule = FX_HOLD[item.kind];
  if (rule.type === "passes") throw new Error(`Cannot hold ${item.kind}. ${rule.sentence}`);
  return { ...item, t0: heldStart(Reflect.get(item, rule.rise)), [rule.end]: FX_NEVER };
}

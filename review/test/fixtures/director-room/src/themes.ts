export type Treatment = "frost" | "snowCap" | "grime" | "rust" | "flicker" | "deadBulbs" | "drained" | "festive" | "neglected" | "pristine";

export const THEME_WORDS: Record<string, Treatment[]> = {
  winter: ["frost", "snowCap"],
  snow: ["snowCap"],
  horror: ["grime", "rust", "flicker", "deadBulbs", "drained"],
  abandoned: ["grime", "rust", "neglected"],
  festive: ["festive"],
  holiday: ["festive"],
  pristine: ["pristine"],
  corporate: ["pristine"],
};

export function treatmentsFor(theme: string | undefined, explicit?: Treatment[]): { treatments: Treatment[]; unknown: string[] } {
  const treatments = new Set<Treatment>();
  const unknown: string[] = [];
  const words = (theme ?? "").toLowerCase().split(/[,\s]+/).filter(Boolean);
  for (const word of new Set(words)) {
    if (Object.prototype.hasOwnProperty.call(THEME_WORDS, word)) {
      for (const treatment of THEME_WORDS[word]) treatments.add(treatment);
    } else {
      unknown.push(word);
    }
  }
  return { treatments: [...(explicit ? new Set(explicit) : treatments)], unknown };
}

import { isFormation } from "./formation.ts";
import type { GfxConfig, GfxItem } from "./gfxPlan.ts";
import type { PlaceSheet } from "./place.ts";
import type { Treatment } from "./themes.ts";
import originals from "./originalDesigns.json" with { type: "json" };

export type DesignInfo = {
  id: string;
  kind: GfxItem["kind"];
  name: string;
  seeThroughLetters?: "etching" | "frit";
  tags: { era?: string[]; setting?: string[]; materials?: string[]; themes?: Treatment[] };
};

const registry = new Map<string, Map<string, DesignInfo>>();

export function registerDesigns(kind: string, list: DesignInfo[]): void {
  const designs = registry.get(kind) ?? new Map<string, DesignInfo>();
  for (const design of list) designs.set(design.id, design);
  registry.set(kind, designs);
}

export function designsOf(kind: string): DesignInfo[] {
  return Array.from(registry.get(kind)?.values() ?? []);
}

export function designOf(it: GfxItem): DesignInfo {
  const designs = designsOf(it.kind);
  const design = it.design === undefined ? designs[0] : designs.find(d => d.id === it.design);
  if (design) return design;
  throw new Error(`graphic "${it.name}": no design "${it.design}" for ${it.kind}; try: ${designs.map(d => d.id).join(", ")}`);
}

export function rankDesigns(kind: string, place: PlaceSheet, treatments: Treatment[]): { id: string; score: number }[] {
  return designsOf(kind).map(({ id, tags }) => {
    let score = 0;
    if (place.era !== undefined && tags.era?.includes(place.era)) score++;
    if (place.setting !== undefined && tags.setting?.includes(place.setting)) score++;
    for (const tag of new Set(tags.materials)) if (place.materials?.includes(tag)) score++;
    for (const tag of new Set(tags.themes)) if (treatments.includes(tag)) score++;
    return { id, score };
  }).sort((a, b) => b.score - a.score);
}

for (const design of originals as DesignInfo[]) registerDesigns(design.kind, [design]);
const legacyDefaults = new Map(originals.map(d => [d.kind, d.id]));

/** The graphics that are built and projected as objects: without the figures made of splats, which the reports do not measure. */
export function withoutFormations(cfg: GfxConfig): GfxConfig {
  return cfg.items.some(isFormation) ? { ...cfg, items: cfg.items.filter(it => !isFormation(it)) } : cfg;
}

export function needsFit(cfg: GfxConfig): boolean {
  return cfg.items.some(it => !isFormation(it) && itemNeedsFit(cfg, it));
}

function usesOriginalDesign(it: GfxItem): boolean {
  const original = legacyDefaults.get(it.kind);
  return original !== undefined && (it.design === undefined || it.design === original);
}

export function itemNeedsFit(cfg: GfxConfig, it: GfxItem): boolean {
  return cfg.fit === true || !usesOriginalDesign(it);
}

export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(value)) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export function itemSeed(project: string, it: GfxItem, index: number): number {
  if (it.seed !== undefined) return it.seed;
  if (usesOriginalDesign(it)) return 40 + 17 * index;
  return fnv1a32(project + "/" + it.name);
}

import type { GfxConfig, GfxItem } from "./gfxPlan.ts";
import type { PlaceSheet } from "./place.ts";
import type { Treatment } from "./themes.ts";

export type DesignInfo = {
  id: string;
  kind: GfxItem["kind"];
  name: string;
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

const originals: DesignInfo[] = [
  { kind: "sign", id: "classic", name: "Hanging sign", tags: { materials: ["steel"] } },
  { kind: "label", id: "classic", name: "Label plate", tags: { materials: ["steel"] } },
  { kind: "ticker", id: "classic", name: "LED ticker", tags: { materials: ["steel"], setting: ["station"] } },
  { kind: "title", id: "classic", name: "Standing title", tags: { materials: ["paint"] } },
  { kind: "dimension", id: "classic", name: "Ranging pole", tags: { materials: ["steel"] } },
  { kind: "route", id: "ribbon", name: "Route ribbon", tags: { setting: ["street"] } },
];
for (const design of originals) registerDesigns(design.kind, [design]);
const legacyDefaults = new Map(originals.map(d => [d.kind, d.id]));

export function needsFit(cfg: GfxConfig): boolean {
  return cfg.items.some(it => itemNeedsFit(cfg, it));
}

export function itemNeedsFit(cfg: GfxConfig, it: GfxItem): boolean {
  return cfg.fit === true || !legacyDefaults.has(it.kind)
    || (it.design !== undefined && it.design !== legacyDefaults.get(it.kind));
}

export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(value)) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export function itemSeed(project: string, it: GfxItem, index: number): number {
  if (it.design === undefined && it.seed === undefined && legacyDefaults.has(it.kind)) return 40 + 17 * index;
  return it.seed ?? fnv1a32(project + "/" + it.name);
}

// Shared by the renderer and the review Library, which has no scene or GPU.
import { registerDesigns, type DesignInfo } from "../gfxDesign.ts";

export const ROUTE_DESIGNS: DesignInfo[] = [
  {
    kind: "route",
    id: "ribbon",
    name: "Route ribbon",
    tags: {
      era: ["modern", "contemporary"],
      setting: ["street", "plaza", "courtyard", "promenade"],
      materials: ["asphalt", "concrete", "stone"],
      themes: ["pristine"],
    },
  },
  {
    kind: "route",
    id: "chevronLane",
    name: "Chevron lane",
    tags: {
      era: ["contemporary", "modern", "industrial"],
      setting: ["station", "concourse", "warehouse", "garage", "terminal", "corridor"],
      materials: ["steel", "concrete", "metal", "aluminum", "terrazzo"],
      themes: ["pristine", "festive", "rust"],
    },
  },
  {
    kind: "route",
    id: "lightPath",
    name: "Light path",
    tags: {
      era: ["contemporary", "modern", "1930s", "historic"],
      setting: ["gallery", "indoor gallery", "museum", "theater", "station", "concourse", "courtyard", "arcade", "covered street arcade", "lobby"],
      materials: ["marble", "limestone", "granite", "stone", "brass", "terrazzo", "glass", "wood"],
      themes: ["festive", "flicker", "deadBulbs", "frost", "snowCap"],
    },
  },
  {
    kind: "route",
    id: "paintedLane",
    name: "Painted lane",
    tags: {
      era: ["1930s", "1950s", "1970s", "industrial", "vintage", "historic"],
      setting: ["street", "alley", "parking", "warehouse", "garage", "courtyard", "factory", "platform", "market"],
      materials: ["asphalt", "concrete", "brick", "cobblestone", "stone", "paint", "wood"],
      themes: ["grime", "neglected", "rust", "drained", "snowCap"],
    },
  },
];

registerDesigns("route", ROUTE_DESIGNS);

export const PAINT_DESIGNS: DesignInfo[] = [
  { kind: "paint", id: "thermoplastic", name: "Worn thermoplastic",
    tags: { setting: ["street", "crossing"], materials: ["asphalt", "concrete"], themes: ["grime", "neglected"] } },
  { kind: "paint", id: "sprayStencil", name: "Spray stencil",
    tags: { era: ["industrial"], setting: ["garage", "warehouse"], materials: ["concrete", "steel"] } },
  { kind: "paint", id: "lightStrip", name: "Inlaid floor light",
    tags: { era: ["contemporary"], setting: ["station", "concourse", "gallery"], materials: ["terrazzo", "marble"], themes: ["deadBulbs", "flicker"] } },
  { kind: "paint", id: "chalk", name: "Pavement chalk",
    tags: { setting: ["plaza", "courtyard", "market"], materials: ["stone", "brick"], themes: ["festive"] } },
];
registerDesigns("paint", PAINT_DESIGNS);

registerDesigns("arrow", [
  { kind: "arrow", id: "foldedMetal", name: "Folded metal",
    tags: { era: ["historic", "industrial"], materials: ["steel", "paint"], setting: ["station", "warehouse"], themes: ["grime", "rust"] } },
  { kind: "arrow", id: "lightTube", name: "Light tube",
    tags: { era: ["vintage", "contemporary"], materials: ["glass", "brass"], setting: ["arcade", "theater"], themes: ["flicker", "deadBulbs", "festive"] } },
  { kind: "arrow", id: "chevronEdge", name: "Chevron edge",
    tags: { era: ["modern"], materials: ["aluminum", "stone"], setting: ["concourse", "gallery"], themes: ["pristine", "frost"] } },
]);

registerDesigns("sign", [
  { kind: "sign", id: "lightbox", name: "Lightbox",
    tags: { era: ["modern", "contemporary"], materials: ["aluminum", "glass", "steel"],
      setting: ["station", "concourse", "arcade", "lobby", "street", "plaza"], themes: ["flicker", "deadBulbs", "festive", "frost"] } },
  { kind: "sign", id: "enamel", name: "Enamel plate",
    tags: { era: ["historic", "1930s", "1950s", "vintage", "industrial"], materials: ["steel", "iron", "tile", "brick"],
      setting: ["station", "platform", "subway", "market", "street"], themes: ["grime", "rust", "neglected", "drained", "snowCap"] } },
]);

registerDesigns("label", [
  { kind: "label", id: "callout", name: "Callout",
    tags: { era: ["modern", "contemporary"], materials: ["glass", "aluminum", "steel", "concrete", "stone"],
      setting: ["gallery", "museum", "station", "concourse", "lobby", "plaza", "street", "arcade"],
      themes: ["flicker", "deadBulbs", "frost", "pristine"] } },
  { kind: "label", id: "placard", name: "Museum placard",
    tags: { era: ["historic", "1930s", "1950s", "vintage"], materials: ["stone", "marble", "brass", "bronze", "limestone", "iron"],
      setting: ["museum", "gallery", "courtyard", "plaza", "park", "arcade", "lobby", "subway", "platform"],
      themes: ["grime", "neglected", "rust", "drained", "snowCap"] } },
]);

registerDesigns("neon", [
  { kind: "neon", id: "glassTube", name: "Glass neon",
    tags: { era: ["historic", "1930s", "1950s", "vintage", "contemporary"], materials: ["glass", "brick", "tile", "stone", "plaster"],
      setting: ["street", "arcade", "theater", "bar", "market", "station", "subway"], themes: ["flicker", "deadBulbs", "festive", "grime", "rust", "snowCap"] } },
  { kind: "neon", id: "ledFlex", name: "LED flex on acrylic",
    tags: { era: ["modern", "contemporary"], materials: ["glass", "aluminum", "steel", "concrete", "marble"],
      setting: ["lobby", "concourse", "gallery", "plaza", "street", "station"], themes: ["pristine", "frost", "festive", "drained"] } },
  { kind: "neon", id: "bareTube", name: "Bare tubes on a raceway",
    tags: { era: ["industrial", "1950s", "1970s", "vintage"], materials: ["brick", "concrete", "steel", "tile", "iron"],
      setting: ["street", "alley", "market", "platform", "subway", "warehouse", "garage"], themes: ["grime", "rust", "neglected", "deadBulbs", "flicker"] } },
]);

registerDesigns("marquee", [
  { kind: "marquee", id: "theater", name: "Theater marquee",
    tags: { era: ["historic", "1930s", "1950s", "vintage", "contemporary"], materials: ["brick", "stone", "tile", "plaster", "marble", "glass"],
      setting: ["theater", "street", "arcade", "lobby", "station", "plaza", "concourse"], themes: ["flicker", "deadBulbs", "festive", "pristine", "drained"] } },
  { kind: "marquee", id: "carnival", name: "Carnival letters",
    tags: { era: ["vintage", "1930s", "1950s", "historic"], materials: ["wood", "brick", "plaster", "concrete"],
      setting: ["park", "market", "plaza", "street", "arcade", "fair"], themes: ["festive", "flicker", "deadBulbs", "grime", "neglected", "snowCap"] } },
  { kind: "marquee", id: "cagedIndustrial", name: "Caged industrial letters",
    tags: { era: ["industrial", "1950s", "1970s", "modern"], materials: ["brick", "concrete", "steel", "iron", "tile"],
      setting: ["subway", "platform", "warehouse", "garage", "alley", "station", "market"], themes: ["grime", "rust", "neglected", "deadBulbs", "flicker", "frost"] } },
]);

registerDesigns("ticker", [
  { kind: "ticker", id: "fullColor", name: "Full color board",
    tags: { era: ["modern", "contemporary"], materials: ["aluminum", "steel", "glass", "concrete"],
      setting: ["station", "concourse", "terminal", "plaza", "street", "arcade", "lobby"],
      themes: ["flicker", "deadBulbs", "festive", "drained", "frost", "snowCap"] } },
  { kind: "ticker", id: "newsCrawl", name: "News crawl",
    tags: { era: ["modern", "contemporary"], materials: ["aluminum", "glass", "steel", "stone"],
      setting: ["station", "concourse", "lobby", "gallery", "museum", "plaza", "arcade"],
      themes: ["flicker", "deadBulbs", "pristine", "frost", "drained"] } },
]);

registerDesigns("board", [
  { kind: "board", id: "flipDot", name: "Flip-dot sign",
    tags: { era: ["historic", "1970s", "1980s", "vintage", "industrial", "contemporary"], materials: ["concrete", "steel", "tile", "brick", "aluminum"],
      setting: ["station", "platform", "subway", "concourse", "street", "garage", "terminal"], themes: ["grime", "rust", "deadBulbs", "neglected", "snowCap", "drained"] } },
  { kind: "board", id: "splitFlap", name: "Split-flap board",
    tags: { era: ["historic", "1950s", "1960s", "1970s", "vintage"], materials: ["tile", "marble", "stone", "brick", "plaster"],
      setting: ["station", "concourse", "terminal", "arcade", "lobby", "airport"], themes: ["grime", "neglected", "deadBulbs", "rust", "pristine"] } },
  { kind: "board", id: "discWall", name: "Flip-disc wall",
    tags: { era: ["modern", "contemporary"], materials: ["concrete", "glass", "aluminum", "steel", "marble"],
      setting: ["lobby", "gallery", "plaza", "atrium", "museum", "concourse", "street"], themes: ["pristine", "frost", "drained", "deadBulbs"] } },
]);

registerDesigns("blade", [
  { kind: "blade", id: "enamelShop", name: "Enamel shop sign on a scrolled bracket",
    tags: { era: ["historic", "1930s", "1950s", "vintage", "victorian"], materials: ["brick", "stone", "plaster", "tile", "iron"],
      setting: ["street", "market", "arcade", "alley", "station", "subway"], themes: ["grime", "rust", "neglected", "snowCap", "frost"] } },
  { kind: "blade", id: "lightbox", name: "Double-sided lightbox on a flat bracket",
    tags: { era: ["1950s", "1970s", "modern", "contemporary"], materials: ["brick", "concrete", "steel", "glass", "tile"],
      setting: ["street", "market", "arcade", "concourse", "station", "subway"], themes: ["flicker", "deadBulbs", "grime", "pristine", "drained"] } },
  { kind: "blade", id: "wroughtIron", name: "Wrought-iron frame on a swinging bar",
    tags: { era: ["historic", "victorian", "1930s", "vintage"], materials: ["brick", "stone", "plaster", "iron", "timber"],
      setting: ["street", "market", "alley", "courtyard", "plaza", "arcade"], themes: ["rust", "neglected", "snowCap", "frost", "grime"] } },
  { kind: "blade", id: "edgeLit", name: "Edge-lit acrylic panel on standoff rods", seeThroughLetters: "etching",
    tags: { era: ["modern", "contemporary"], materials: ["glass", "aluminum", "steel", "concrete", "marble"],
      setting: ["lobby", "concourse", "plaza", "street", "gallery", "station"], themes: ["pristine", "frost", "drained", "flicker", "deadBulbs"] } },
]);

registerDesigns("pylon", [
  { kind: "pylon", id: "transitEnamel", name: "Transit enamel totem",
    tags: { era: ["historic", "1930s", "1950s", "vintage", "industrial"], materials: ["steel", "iron", "tile", "brick", "concrete"],
      setting: ["station", "platform", "subway", "street", "market", "plaza"], themes: ["grime", "rust", "neglected", "drained", "snowCap", "frost"] } },
  { kind: "pylon", id: "parkTimber", name: "Park timber post",
    tags: { era: ["historic", "vintage", "contemporary"], materials: ["wood", "stone", "gravel", "grass", "brick"],
      setting: ["park", "courtyard", "trail", "garden", "plaza", "promenade", "campus"], themes: ["grime", "neglected", "drained", "snowCap", "frost", "rust"] } },
  { kind: "pylon", id: "glassSteel", name: "Glass fin in steel", seeThroughLetters: "frit",
    tags: { era: ["modern", "contemporary"], materials: ["glass", "steel", "aluminum", "concrete", "marble", "terrazzo"],
      setting: ["lobby", "concourse", "gallery", "plaza", "street", "station", "terminal", "campus"], themes: ["pristine", "frost", "drained", "snowCap", "grime"] } },
  { kind: "pylon", id: "digital", name: "Digital screen pylon",
    tags: { era: ["modern", "contemporary"], materials: ["steel", "aluminum", "glass", "concrete", "asphalt"],
      setting: ["station", "concourse", "terminal", "plaza", "street", "campus", "garage"], themes: ["flicker", "deadBulbs", "pristine", "drained", "frost", "snowCap"] } },
]);

registerDesigns("screen", [
  { kind: "screen", id: "ledWall", name: "LED video wall",
    tags: { era: ["modern", "contemporary"], materials: ["steel", "aluminum", "concrete", "glass"],
      setting: ["street", "plaza", "concourse", "station", "terminal", "arena", "atrium", "lobby"], themes: ["deadBulbs", "flicker", "drained", "frost", "snowCap", "grime"] } },
  { kind: "screen", id: "bezel", name: "Display in a bezel",
    tags: { era: ["contemporary", "modern"], materials: ["glass", "aluminum", "tile", "marble", "plaster", "stone"],
      setting: ["station", "platform", "subway", "concourse", "lobby", "gallery", "museum", "airport", "terminal"], themes: ["pristine", "flicker", "deadBulbs", "drained", "grime"] } },
  { kind: "screen", id: "crtStack", name: "Stack of CRT monitors",
    tags: { era: ["1980s", "1990s", "vintage", "industrial", "historic"], materials: ["brick", "concrete", "steel", "tile", "wood"],
      setting: ["warehouse", "gallery", "arcade", "bar", "market", "alley", "garage", "subway"], themes: ["grime", "rust", "deadBulbs", "neglected", "flicker", "drained"] } },
]);

registerDesigns("festoon", [
  { kind: "festoon", id: "filament", name: "Filament bulbs on rubber cable",
    tags: { era: ["historic", "1930s", "1950s", "vintage"], materials: ["brick", "steel", "iron", "wood", "stone"],
      setting: ["street", "market", "courtyard", "alley", "plaza", "park"], themes: ["festive", "flicker", "deadBulbs", "neglected", "frost", "snowCap"] } },
  { kind: "festoon", id: "shaded", name: "Enamel shades",
    tags: { era: ["industrial", "1950s", "1930s"], materials: ["tile", "concrete", "steel", "brick"],
      setting: ["station", "platform", "subway", "warehouse", "garage", "market"], themes: ["grime", "rust", "deadBulbs", "flicker", "neglected", "snowCap"] } },
  { kind: "festoon", id: "opal", name: "Opal balls",
    tags: { era: ["modern", "contemporary"], materials: ["glass", "stone", "marble", "aluminum", "concrete"],
      setting: ["plaza", "lobby", "concourse", "promenade", "courtyard", "arcade"], themes: ["festive", "pristine", "frost", "snowCap"] } },
]);

registerDesigns("lantern", [
  { kind: "lantern", id: "carriage", name: "Carriage lantern",
    tags: { era: ["historic", "victorian", "vintage"], materials: ["brick", "iron", "stone", "wood"],
      setting: ["street", "alley", "courtyard", "market", "plaza"], themes: ["grime", "rust", "neglected", "snowCap", "frost", "flicker"] } },
  { kind: "lantern", id: "opalGlobe", name: "Opal globe",
    tags: { era: ["1930s", "1950s", "historic"], materials: ["tile", "marble", "brass", "terrazzo", "plaster"],
      setting: ["station", "subway", "platform", "concourse", "lobby", "arcade"], themes: ["pristine", "deadBulbs", "flicker", "grime"] } },
  { kind: "lantern", id: "paper", name: "Ribbed paper lantern",
    tags: { era: ["contemporary", "vintage"], materials: ["wood", "plaster", "concrete"],
      setting: ["market", "courtyard", "garden", "arcade", "park"], themes: ["festive"] } },
]);

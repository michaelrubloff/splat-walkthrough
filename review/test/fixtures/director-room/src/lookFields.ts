import type { FxCue } from "./room.ts";

export type FieldClass = "portable" | "sized" | "fact";
type Kind = FxCue["kind"];
type Fields<T> = {
  [K in keyof T & string]-?: K extends "pick" | "stars" | "sky" | "settings"
    ? `${K}.${keyof NonNullable<T[K]> & string}` : K
}[keyof T & string];
type Classes = { [K in Kind]: Record<Fields<Extract<FxCue, { kind: K }>>, FieldClass> };

const common = { kind: "portable", place: "fact", at: "fact", look: "fact" } as const;

// Dotted keys are relative to a cue, just like the part after effects.<index>. in a fit.
export const FIELD_CLASS = {
  dissolve: { ...common, from: "fact", speed: "sized", reach: "sized", back: "fact", above: "portable", edge: "portable" },
  scan: { ...common, from: "fact", dir: "fact", speed: "sized", depth: "sized", reach: "sized", colors: "portable", colours: "portable" },
  night: {
    ...common, fall: "portable", dawn: "fact", rise: "portable",
    "pick.rgb": "fact", "pick.at": "fact", "pick.facing": "fact", "pick.above": "fact", "pick.half": "fact",
    "pick.radius": "fact", picks: "fact",
    "pick.tol": "portable", "pick.lit": "portable", "pick.gain": "portable", "pick.reach": "sized",
    "stars.count": "portable", "stars.radius": "fact", "sky.day": "portable", "sky.night": "portable", "sky.dayFlat": "fact",
  },
  fog: { ...common, grow: "portable", clear: "fact", clearS: "portable", amount: "portable", reach: "sized",
    low: "portable", top: "portable", drift: "portable", halo: "portable", rain: "portable", wet: "portable", sun: "portable", color: "portable" },
  builtSnow: { ...common, grow: "portable", melt: "fact", meltS: "portable" },
  snow: { ...common, grow: "portable", melt: "fact", meltS: "portable", fog: "portable", flakes: "portable", shelter: "portable", box: "portable" },
  grade: { ...common, grow: "portable", clear: "fact", clearS: "portable", amount: "portable", tone: "portable",
    saturation: "portable", shadows: "portable", mids: "portable", highlights: "portable" },
  unroll: { ...common, from: "fact", dir: "fact", speed: "sized", lead: "sized", zone: "sized", twist: "portable", reach: "sized" },
  ripple: { ...common, from: "fact", speed: "sized", amp: "portable", wave: "portable", life: "portable" },
  pattern: {
    ...common, mode: "portable", from: "fact", back: "fact", ramp: "portable",
    "settings.emitterRadius": "sized", "settings.influenceRadius": "sized", "settings.radiusMeters": "sized",
    "settings.displacementMeters": "sized", "settings.displacementRevealAmount": "sized",
    "settings.axis": "portable", "settings.strengthStart": "portable", "settings.strengthEnd": "portable",
    "settings.effectScale": "portable", "settings.emitterCount": "portable", "settings.falloff": "portable",
    "settings.debugTint": "portable", "settings.instanceCount": "portable", "settings.phaseDegrees": "portable",
    "settings.mirrorAlternateInstances": "portable", "settings.frequency": "portable", "settings.colorIntensity": "portable",
    "settings.debugField": "portable", "settings.ribbonCellDensity": "portable", "settings.ribbonColorPhase": "portable",
    "settings.ribbonTwist": "portable", "settings.ribbonWidth": "portable", "settings.foldStrength": "portable",
    "settings.symmetry": "portable", "settings.gearyTilesCellDensity": "portable", "settings.gearyTilesColorPhase": "portable",
    "settings.gearyTilesTwist": "portable", "settings.lineWidth": "portable", "settings.revealSharpness": "portable",
    "settings.pattern": "portable", "settings.fieldScale": "portable", "settings.frontWidth": "portable",
  },
  morph: { ...common, mask: "portable", style: "portable", from: "fact", to: "fact", via: "fact",
    dur: "portable", radius: "sized", softness: "sized" },
} as const satisfies Classes;

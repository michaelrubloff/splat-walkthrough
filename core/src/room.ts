/**
 * The room frame and the blocking types shared by src/blocking.ts (scene-specific) and src/motion.ts (the generic
 * walker model, the same in every project made from the skill's starter).
 *
 * Room frame (src/scene.json): world (x, z) = C + u·A + v·N, meters. Stage 1 sets it: C is a landmark that is easy to
 * find again (a doorway, the middle of a wall), A a main axis of the room (along its length, along a corridor) and N the
 * axis across it. Write down what C, A and N are in scene.json's "note".
 */
import SCENE from "./scene.json" with { type: "json" };
import { inPlace, placeY } from "./places.ts";
import type { PatternSettings } from "./morphlab/defaults.ts";
import type { MaskMode, MorphStyle, PatternMode } from "./morphlab/modes.ts";

const RC = SCENE.room.C;
const RA = SCENE.room.A;
const RN = SCENE.room.N;
export const roomToWorld = (u: number, v: number): [number, number] => [
  RC[0] + u * RA[0] + v * RN[0],
  RC[1] + u * RA[1] + v * RN[1],
];
const roomDet = RA[0] * RN[1] - RA[1] * RN[0];
export const worldToRoom = (x: number, z: number): [number, number] => [
  ((x - RC[0]) * RN[1] - (z - RC[1]) * RN[0]) / roomDet,
  ((z - RC[1]) * RA[0] - (x - RC[0]) * RA[1]) / roomDet,
];

// A subject point. y is ABSOLUTE world height (the lowest floor is 0; a raised level keeps its own
// height), not height above the floor underfoot.
export type P3 = { x: number; z: number; y: number; u: number; v: number };
export const at = (u: number, v: number, y: number): P3 => {
  const [x, z] = roomToWorld(u, v);
  return { x, z, y, u, v };
};

// The same for a film of several places (src/places.ts): a point of `place` (its name or index in src/scene.json),
// written in THAT place's room frame, with y its height above that place's floor datum. PATH and SUBJ hold points of
// the first place's room frame; these two put any place's points there.
export const atPlace = (place: number | string, u: number, v: number, y: number): P3 => {
  const [u0, v0] = inPlace(place, u, v);
  return at(u0, v0, y + placeY(place));
};
export const wpPlace = (place: number | string, u: number, v: number, rest: Omit<WP, "u" | "v"> = {}): WP => {
  const [u0, v0] = inPlace(place, u, v);
  return { u: u0, v: v0, ...rest };
};

// Route waypoint (room frame). `dwell` = seconds standing there; `speed` = walking speed on the leg arriving at it.
export type WP = { u: number; v: number; dwell?: number; speed?: number };
// How the camera moves. "walk": a person filming on a phone. "glide": one constant speed along the route, no steps, no hand.
export type Move = "walk" | "glide";
// What is drawn where the scan has nothing. RGB, 0 to 1, as the picture shows them.
// color: one flat color. sky: zenith to horizon by the ray's height, as a night effect's sky is drawn.
export type Background = { color: [number, number, number] } | { sky: { top: [number, number, number]; low: [number, number, number] } };
// speed: m/s along the lens's own path; height: the lens above the floor, m; ease: seconds to reach speed and to lose it (0 = none)
export type Glide = { speed: number; height: number; ease: number };
// Anchors: ["arr", k] / ["dep", k] = arrival at / departure from the k-th stop.
export type Anchor = ["arr" | "dep", number];
// Gaze keyframe: at (anchor time + o) start turning toward `target`. dur = the shortest it may take; the model lengthens
// every turn so its peak speed stays within PEAK_PAN. "path" = look where you're walking; "pathLow" = glance down.
export type KeyOf<S extends string> = { a: Anchor; o: number; target: S | "path" | "pathLow"; dur?: number };
// Leaning in for a closer look (head forward/left/down, meters; side > 0 = to the left).
export type Lean = {
  a: Anchor;
  o: number;
  fwd: number;
  side?: number;
  down: number;
  inDur: number;
  hold: number;
  outDur: number;
};

// A portal's clock, one entry per portal of src/scene.json in the same order (src/blocking.ts PORTAL_KEYS). `ignite`
// and `close` are moments on the film's clock: seconds, or keyed to the walk like a gaze key (anchor + o seconds), so
// they move with the walk when it changes. openS / closeS: how long the ring takes to open and to shut.
export type Cue = number | { a: Anchor; o: number };
export type PortalKey = { ignite: Cue; openS: number; close: Cue; closeS: number };

// ---- Effects: a captured place turned into something else (src/blocking.ts EFFECTS; SKILL.md "Effects") ----
// `at` is when the effect starts, and the other moments (back, dawn, melt) are when it is undone: seconds on the
// film's clock, or keyed to the walk like a gaze key. Leave one out and that effect is not undone.
// Points are [u, v, y]: the room frame of `place` (default: the first place) and height above ITS floor datum.
// Directions are [du, dv] in that room frame. Lengths are meters, speeds meters per second.
type FxOn = { place?: number | string; at: Cue; look?: string };
export type NightPick = { rgb: number[]; tol?: number; above?: number; at: number[]; facing?: number[]; half?: number; radius?: number; lit?: number[]; gain?: number; reach?: number };
export type FxCue =
  // Dissolve to dust: from `from` a front runs out at `speed` to `reach` meters; what it passes becomes motes that
  // drift off. above: only what is higher than this (a structure overhead, not the floor). back: when it re-forms.
  | (FxOn & { kind: "dissolve"; from: number[]; speed: number; reach: number; back?: Cue; above?: number; edge?: number })
  // Scan wave: a wall of light travels along `dir` from `from` for `reach` meters (default 150); for `depth` meters
  // behind it the capture shows as bare points. colors: [low, high] RGB, blended by height ("colours", the name
  // before the spelling change, is still read).
  | (FxOn & { kind: "scan"; from: number[]; dir: number[]; speed: number; depth: number; reach?: number; colors?: [number[], number[]]; colours?: [number[], number[]] })
  // Night: day falls to night over `fall` seconds (dawn + rise: and returns). pick: what lights up at night, chosen
  // by color (`rgb`, within `tol`), by height (`above`) and, with `facing`, by lying within `half` meters of the
  // upright plane through `at` that faces `facing`. Optional radius limits emission to a sphere around `at` in meters.
  // The chosen surface is lit in the color `lit` (default: rgb), `gain` times the
  // glow's key (default 3), and throws its light about `reach` meters. stars: a dome of `count` points `radius` meters from the
  // lens: beyond everything in the capture, and nearer than a sky file's dome, which would hide them
  // (scripts/fxcheck.mts checks both ends). sky: a backdrop for a capture that has no sky file: [zenith, horizon]
  // RGB by day and by night; it is drawn for the whole film. dayFlat: day stands in for a flat BACKGROUND color, so
  // the ground is not darkened until night falls (a fitted look sets it).
  | (FxOn & {
      kind: "night";
      fall: number;
      dawn?: Cue;
      rise?: number;
      pick?: NightPick;
      picks?: NightPick[]; // Alternative to pick. All lamps share one fade and one night treatment.
      stars?: { count: number; radius: number };
      sky?: { day: [number[], number[]]; night: [number[], number[]]; dayFlat?: boolean };
    })
  // Distance fog and low mist share one envelope. Reach and top are meters, drift is along U in m/s.
  | (FxOn & { kind: "fog"; grow?: number; clear?: Cue; clearS?: number; amount?: number; reach?: number;
      low?: number; top?: number; drift?: number; halo?: number; rain?: number; wet?: number; sun?: number; color?: number[] })
  // Built snow rises from the ground in added snow.ply. meltS defaults to grow.
  | (FxOn & { kind: "builtSnow"; grow: number; melt?: Cue; meltS?: number })
  // Snow: flakes fall round the lens and snow settles on what faces up over `grow` seconds; fog: haze per meter;
  // flakes: how many; box: the box of falling snow that travels with the lens [across, up, across]. melt + meltS:
  // when it goes, and over how long.
  | (FxOn & { kind: "snow"; grow: number; melt?: Cue; meltS?: number; fog?: number; flakes?: number; shelter?: number; box?: number[] })
  // Grade: the scan's colors move toward a chosen light over `grow` seconds (default 2.5; clear + clearS: and back).
  // tone: brightness out for brightness in at 0, 1/8 ... 1, never falling. saturation: color strength, 0 to 2. shadows,
  // mids, highlights: an RGB shift for each tone range, -0.5 to 0.5 (its brightness part is dropped). amount: how much
  // of all this shows, 0 to 1. It lights nothing: a lamp darkens with the wall beside it. tools/reflook.py fits one.
  | (FxOn & { kind: "grade"; grow?: number; clear?: Cue; clearS?: number; amount?: number; tone?: number[]; saturation?: number; shadows?: number[]; mids?: number[]; highlights?: number[] })
  // Unroll: the place builds itself ahead of the walker. Beyond a front that runs along `dir` from `from` (a point on
  // the axis the place turns about: the middle of a corridor at mid height) everything is wrung round that axis,
  // flung outward and thinned to nothing. The front is `lead` meters out at `at` and runs away at `speed`; `zone`:
  // how deep the loose part is; twist: radians; reach: how far the place goes along `dir` (default 150).
  | (FxOn & { kind: "unroll"; from: number[]; dir: number[]; speed: number; lead?: number; zone?: number; twist?: number; reach?: number })
  // Ripple: rings of waves run out from `from` (a point on the floor) at `speed`: floor, walls and ceiling rise and
  // fall `amp` meters with wavelength `wave`, and settle after `life` seconds.
  | (FxOn & { kind: "ripple"; from: number[]; speed: number; amp: number; wave: number; life: number })
  // Pattern: the named displacement grows around `from` over `ramp` seconds (default 4). At `back` it begins
  // to fade over the same interval. settings: overrides for Morph Lab's displacement controls (morphlab/defaults.ts).
  | { kind: "pattern"; mode: PatternMode; from: number[]; place?: number; at: Cue; back?: Cue; ramp?: number; settings?: Partial<PatternSettings>; look?: string }
  // Morph: over `dur` seconds the named mask reveals place `to` from `from` in the source place. via: index of
  // the portal joining the places. radius and softness: extent and edge width in meters. style: edge color treatment.
  | { kind: "morph"; mask: MaskMode; style?: MorphStyle; from: number[]; place?: number; to: number; via: number; at: Cue; dur: number; radius?: number; softness?: number; look?: string };
// The glow on what the effects light (src/track.ts FxDef). Not used in a film whose portals have a look: it sets it.
export type FxLook = { glow: number; glowKey: number };

/**
 * Graphics that stand INSIDE the scan (experimental; all three engines): what an item is, where it stands and
 * every moment of its animation, as plain numbers. No three.js and no DOM here, so scripts/export-gfx.mts can read
 * it under Node. src/gfxItems.ts is the project's list; src/gfx.ts (Radix) or src/pc/gfxPc.ts (PlayCanvas) builds and
 * draws the objects.
 *
 * Places: u, v in the room frame (src/scene.json, meters), y = world height (the floor is 0 at the room's origin;
 * measure the ground where the item stands, it is rarely exactly 0). Times: seconds of the film; an item starts
 * drawing itself at t0 and every later moment is a closed-form function of the film's time ([pure-time]).
 *
 * Kinds:
 *   sign       a plate hung on two rods (or chains) from a structure overhead; it swings down and its letters rise
 *   label      a plate pinned to a real object by a rod (anchor), a callout with a glowing dot on it, or a placard on its own post (post)
 *   dimension  a banded ranging pole from the ground to a measured height, with a plate that counts up to the value
 *   title      large letters standing on the ground, rising out of it one by one
 *   route      a ribbon laid on the ground along a line, drawing itself out and ending in an arrow
 *   arrow      a hovering wayfinding arrow aimed at a point or the walk's next waypoint
 *   ticker     an LED band between two points, its message scrolling along it: the original amber band (src/gfxTicker.ts; PlayCanvas: src/pc/gfxTickerPc.ts),
 *              an RGB full color board or a news crawl with a label block (src/kinds/ticker.ts)
 *   neon       glowing tubes on a wall forming a word, an arrow or a shape; they strike on, and arrows chase (src/kinds/neon.ts)
 *   board      a flip-dot sign, a split-flap departure board or a flip-disc wall that flips to its message (src/kinds/board.ts)
 *   blade      a sign standing out from a wall on a bracket, its face square to the wall so it reads from both sides; the bracket swings out (src/kinds/blade.ts)
 *   pylon      a wayfinding totem standing on the ground (transit enamel, park timber, glass and steel, or a digital screen);
 *              it rises out of the ground, its panels turn into place and its arrows pulse (src/kinds/pylon.ts)
 *   marquee    bulb letters on a wall (theater channel letters in a box, painted carnival wood, caged industrial steel); the letters come on one by one, then the bulbs chase (src/kinds/marquee.ts)
 *   screen     an LED wall, a display in a bezel or a stack of old CRT monitors playing the user's own clip frame-exact
 *              (src/kinds/screen.ts; its frames: src/kinds/screenFrames.ts)
 *   festoon    string lights: bulbs on a cable that hangs between two points; it draws out, or is there and comes on (src/kinds/festoon.ts)
 *   lantern    one lantern under something overhead or on a wall bracket, swinging a little (src/kinds/lantern.ts)
 */
import { FONT } from "./dotFont.ts";
import { roomToWorld } from "./room.ts";
import { boardCap, boardFront, boardGrid, boardScale, boardSettle, boardSpan } from "./kinds/boardPlan.ts";
import { bladeDefaults, bladeLettering, BLADE_DESIGN_IDS, BLADE_SETTLE } from "./kinds/bladePlan.ts";
import { PYLON_CAP_DEFAULT as PYLON_CAP, PYLON_H_DEFAULT, PYLON_SETTLE, pylonLayout } from "./kinds/pylonPlan.ts";
import { MARQUEE_CAP_DEFAULT, MARQUEE_DESIGN_IDS, marqueeFront, marqueeLayout, marqueeSettled } from "./kinds/marqueePlan.ts";
import { neonChaseCycle, neonFront, neonLayout, NEON_CAP_DEFAULT, NEON_DESIGN_IDS, NEON_SETTLE, NEON_STRIKE } from "./kinds/neonPlan.ts";
import { screenSpan, SCREEN_LIGHT_OUT, SCREEN_POWER_ON } from "./kinds/screenPlan.ts";
import { PAINT_CAP_DEFAULT, paintLineWidth, paintSize } from "./kinds/paintPlan.ts";
import { festoonLayout, festoonSettled, festoonSpan } from "./kinds/festoonPlan.ts";
import { lanternLayout, lanternSettled } from "./kinds/lanternPlan.ts";
import type { PlaceSheet } from "./place.ts";
import type { Treatment } from "./themes.ts";

export type UV = { u: number; v: number };
export type P3 = UV & { y: number };
/** The wall at a clicked point (tools/wallat.py), for pieces that hang on it. Room frame and world heights, meters. */
export type WallFit = {
  at: P3; // the clicked point snapped onto the wall plane
  normal: UV; // horizontal unit vector out of the wall, on the walker's side
  along: UV; // horizontal unit vector along the wall, to the viewer's right when facing it
  ground: number; // floor height at the wall's foot below `at`
  width: number; // flat, unbroken run of wall through `at` (m)
  top: number; // world height to which the plane continues above `at`
  rms: number; // plane fit residual (m)
  r?: number; // radius it was fitted within (m): wallat's --r, or 0.25 when that took in a corner
  clutter?: number; // how far splats before the wall (a pipe, a lamp) stand out from `at` (m); wallat warns over 0.05
};
/** A piece that stands on a wall: its back center on the wall plane (the front is `at` + the design's depth along `normal`) and the way it faces. */
export type OnWall = { at: P3; normal: UV };
export type Wake = { within: number } | { inView: true };
export type CompanionFx =
  | { kind: "ripple"; at: "land" | number; amp?: number; wave?: number; speed?: number; life?: number }
  | { kind: "dissolve"; at: "rise" | number; reach?: number; speed?: number; back?: number };
type Base = {
  name: string; // for the reports
  design?: string;
  seed?: number;
  treat?: Treatment[];
  t0: number; // film seconds: when it starts to draw itself
  until?: number; // film seconds: when it is taken away (default: it stays)
  wake?: Wake;
  fx?: CompanionFx[];
};
type Facing = { faceToward: UV }; // a point of the room the face is turned to (where the walker is when it reads)

export type SignItem = Base & Facing & {
  kind: "sign";
  color?: string; // #rrggbb lamp color on a lightbox or digital screen
  at: P3; // center of the plate's TOP edge
  w: number;
  h: number;
  text: string;
  hangTo: number; // world height of the underside of what it hangs from (measured: tools/vclear.py)
  rods?: "rods" | "chains"; // what it hangs on; lightbox: rods, enamel: chains. classic always hangs on rods
};
export type LabelItem = Base & Facing & {
  kind: "label";
  at: P3; // center of the plate
  w: number;
  h: number;
  text: string;
  sub?: string; // a second, smaller line
  anchor?: P3; // the point on the real object the rod is pinned to
  attach?: number; // where the rod meets the plate's edge, as a share of its width from the left (default 0.9)
  post?: { floor: number }; // instead of an anchor: the plate stands on a post from this ground height
};
export type DimensionItem = Base & Facing & {
  kind: "dimension";
  at: UV;
  ground: number; // measured world height of the ground here
  top: number; // measured world height of what it reaches (tools/vclear.py prints both)
  caption: string; // e.g. "Clear height"
  feet?: boolean; // also show the value in feet
  plate?: { y: number; w: number; h: number }; // the plate's center height above the ground and its size
};
export type TitleItem = Base & Facing & {
  kind: "title";
  at: UV; // center of the lettering
  base: number; // measured world height of the ground under it
  lines: string[];
  cap: number; // capital height, meters
  gap?: number; // between lines, meters (default 0.38 x cap)
};
export type RouteItem = Base & {
  kind: "route";
  from: UV;
  to: UV;
  s0?: number; // meters along the line where the ribbon starts (default 0)
  width?: number; // default 1.2
  arrowLen?: number; // the arrowhead is the last arrowLen meters of the line (default 3.3)
  arrowW?: number; // default 3.4
  draw?: number; // seconds the ribbon takes to draw itself out (default 2.1)
  flow?: number; // m/s the chevrons run (default 1.6)
  dot?: number; // lightPath spacing in meters (default 0.9)
  lane?: number; // paintedLane width in meters (default width)
} & ({ ground?: undefined; step: number; h: number[] } // routeground.py heights every step meters from 'from'
  | { ground: PaintGround; step?: number; h?: number[] }); // roadsurface.py grid takes precedence on fitted routes
export type TickerItem = Base & Facing & {
  kind: "ticker";
  from: UV; // the band's two ends; its face looks to the side `faceToward` is on
  to: UV;
  y: number; // world height of the center of the LED area
  message: string; // capitals, figures and - . , : ' ! ? / & +; "*" or "·" = a separator; "{X}" = X on a colored disc; "{#rrggbb}" = the color of what follows (fullColor and every design)
  label?: string; // newsCrawl: a fixed block of words at the band's left end, on the film's accent color
  bullets?: Record<string, { bg: string; fg: string }>; // the discs' colors, by character (#rrggbb)
  color?: string; // the LEDs' color (default amber, #ff7a29)
  pitch?: number; // meters between LEDs (default 0.055)
  rows?: number; // LEDs high (default 11; 7 is the least, 9 for bullets as discs)
  module?: number; // LEDs per module: the seams, and the order it powers on in (default 32)
  scroll?: number; // columns per second, right to left (default 20)
  rods?: { toY: number; every: number }; // rods from the housing up to a measured height, one every so many meters
};
export type ArrowItem = Base & {
  kind: "arrow";
  at: P3;
  ground: number;
  target: UV | "nextTurn";
  size?: number;
  drop?: number;
  bob?: number;
};
/** Parsed roadsurface.py output. JSON module imports infer arrays and strings for pairs and detector labels. */
export type PaintGround = {
  name: string; place: string; note: string;
  from: readonly number[]; to: readonly number[];
  origin: readonly number[]; along: readonly number[]; across: readonly number[];
  step: number; ns: number; nd: number;
  hTop: readonly number[]; hMed: readonly number[]; light: readonly number[]; sun: readonly number[];
  holes: readonly { u: number; v: number; r: number; source: string; // "given" or "detected"
    cue?: string; score?: number; fit?: number }[]; // detected only: "rim" or "dark", cue strength and circle fit
};
export type PaintItem = Base & {
  kind: "paint";
  at: UV; // center of the inscription
  along: UV; // left-to-right reading and pour direction in the room frame
  ground: PaintGround;
  lines?: string[];
  glyphs?: ("left" | "right" | "straight" | "uturn")[];
  cap?: number; // capital height in meters (default 1.6)
  pour?: number; // seconds to reach the far end (default 3.6)
};
export type NeonItem = Base & OnWall & {
  kind: "neon";
  text?: string; // one line of ASCII 32-126, bent in single-stroke letters; or a shape, not both
  shape?: "arrowLeft" | "arrowRight" | "arrowUp" | "heart" | "star";
  color?: string; // #rrggbb, the tubes' glow (defaults by design)
  cap?: number; // capital height of the letters, or the breadth of a shape, meters (default 0.35)
  chase?: number; // seconds a cycle: the tubes light one after another (arrows default to 1.2; text stays lit without it)
};
export type BoardItem = Base & {
  kind: "board";
  at: P3; // on a wall: the back center on the wall plane; hung: the middle of the housing's top edge
  message: string[]; // one line per row of text (a dot board: seven rows a line); "shape: heart" draws a shape on a dot board instead
  cols?: number; // dots or characters across (default by design: 56, 20 or 64)
  rows?: number; // dots or lines down (default by design: 14, a split-flap board's lines, or 32)
  scale?: number; // the cells and housing at this multiple of the design's size (default 1; a note sizes it so its capitals read)
} & ({ mount: "wall"; normal: UV } | { mount: "hang"; hangTo: number; faceToward: UV });
export type BladeItem = Base & OnWall & {
  kind: "blade";
  color?: string; // #rrggbb lamp color on a lightbox or digital screen
  text: string; // the first line, on both faces
  sub?: string; // a second, smaller line
  out?: number; // how far the sign's far edge stands from the wall, meters (default 0.9)
  w?: number; // the sign's width, out from the wall, meters (default 0.7)
  h?: number; // its height with what it hangs by, meters (default 0.5)
  swing?: number; // a wrought-iron frame's sway about its bar, degrees (default 3)
};
export type PylonItem = Base & Facing & {
  kind: "pylon";
  color?: string; // #rrggbb lamp color on a lightbox or digital screen
  at: UV; // the pylon's foot
  ground: number; // measured world height of the ground there
  lines: string[]; // the words, a row each
  arrows?: ("left" | "right" | "up" | "none")[]; // one per line, in order; a line past the end has none
  h?: number; // height in meters (default 2.4)
  cap?: number; // capital height in meters (default 0.18; a note sizes it to read from where it was pinned)
};
export type MarqueeItem = Base & OnWall & {
  kind: "marquee";
  text: string; // one line of ASCII 32-126 in capitals and figures (the font's), in bulb letters
  cap?: number; // capital height of the letters in meters (default 0.6)
  chase?: number; // bulbs a second the chase moves, after the last letter is on (default 6)
  bulbColor?: string; // #rrggbb, every bulb's glow (default warm white; carnival bulbs default to a palette of colors)
};
export type FestoonItem = Base & {
  kind: "festoon";
  from: P3; // the two points it is fixed at, on the structure
  to: P3;
  walls?: [UV | null, UV | null]; // each end's measured wall normal: a plate there, else an eye bolt alone
  sag?: number; // meters under the straight line at the middle (default 6 % of the run, at least 0.15)
  every?: number; // meters between bulbs (default by design: 0.6, 0.9 or 0.45)
  on?: number; // seconds after t0 at which the bulbs start to light (default: just behind the cable as it draws out)
  wind?: number; // 0 to 1: how much it sways (default 0.3)
  color?: string; // #rrggbb, every bulb's glow (default warm white by design)
  nightDownReach?: number; // meters straight down from each bulb's center at night (0.1 to 6, default by design)
};
export type LanternItem = Base & {
  kind: "lantern";
  at: P3; // on a wall: the back plate's center on the wall; hung: the point overhead it hangs from
  drop?: number; // hung: meters from there to the lantern's top (default by design: 0.6, 0.4 or 0.5)
  size?: number; // the lantern's own height in meters (default by design: 0.45, 0.3 or 0.4)
  on?: number; // seconds after t0 at which its lamp comes on (default: once it is in place)
  wind?: number; // 0 to 1: how much it swings (default 0.3)
  color?: string; // #rrggbb, its lamp's glow (default warm white by design)
  nightDownReach?: number; // meters straight down from the lamp's center at night (0.1 to 6, default scales with size)
} & ({ mount: "wall"; normal: UV } | { mount: "hang"; faceToward: UV });
export type FigureShape = "arrow" | "heart" | "star" | "ring";
/** What a formation forms: lines of words, a built-in shape, or a picture in public/logos/ (never committed). One of them. */
export type Figure = { lines: string[] } | { shape: FigureShape } | { logo: string };
/**
 * A word, a shape or a logo made of the scan's own splats (src/formation.ts). It resolves into an effect
 * (src/fxState.ts formationItems), not into an object of src/gfx.ts. Not in GfxItem yet: no helper recipe or Library
 * entry makes one, and the reports do not measure it.
 */
export type GatherItem = Base & Facing & {
  kind: "gather";
  at: P3; // center of the figure
  figure: Figure;
  w: number; // the figure's planned box, meters: it is fitted inside
  h: number;
  source: { at: P3; radius: number }; // where in the scan its splats come from
  count?: number; // splats (default 24000, at most 120000)
  keep?: boolean; // the scan keeps its splats and copies fly (default: they leave their place and come home at `until`)
};
export type GfxItem = SignItem | LabelItem | DimensionItem | TitleItem | RouteItem | TickerItem | ArrowItem | PaintItem | NeonItem | BoardItem | BladeItem | PylonItem | MarqueeItem | ScreenItem | FestoonItem | LanternItem;
export type ScreenItem = Base & {
  kind: "screen";
  at: P3; // on a wall: the back center on the wall plane; hung: the middle of the housing's top edge
  w: number; // the picture's width in meters (a crtStack: the three monitors')
  h?: number; // the picture's height (default: w times the clip's aspect; gfx-add writes it)
  src: string; // the clip's folder in public/screens/ (tools/screenframes.py; gfx-add --src makes it)
  loop?: boolean; // wrap past the clip's end (default: hold its last frame)
} & ({ mount: "wall"; normal: UV } | { mount: "hang"; hangTo: number; faceToward: UV });

export type GfxConfig = {
  items: GfxItem[];
  theme?: string;
  /** Experimental. Let worn rims on dark fitted plates catch light. Off by default. */
  darkWear?: boolean;
  place?: PlaceSheet;
  fit?: boolean;
  project?: string;
  /** The light the objects stand in, set by eye against real surfaces beside them: 1 and [1, 1, 1] leave the colors as given. */
  light: { exposure: number; wb: readonly [number, number, number] };
  /** Grain, uneven shading, wear and a hair of softness. false: flat colors and vector-sharp text. */
  textured: boolean;
  /** Google Fonts families and the weights to draw with (src/fonts.ts loads them, the same in every engine; Archivo
   *  and Source Sans 3 ship with the project, any other family needs the network at every render). */
  fonts: { head: string; headWeight: number; body: string; bodyWeight: number };
  /** Colors as #rrggbb. */
  colors: { plate: string; accent: string; ink: string; inkDim: string };
};

// ---- easing (all pure) ----
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const ramp = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
export const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
export const easeInOutCubic = (x: number) => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
export const easeOutBack = (x: number, s = 1.70158) => {
  const t = clamp01(x);
  return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2);
};
const pop = (s: number, a: number, b: number, k = 2.0) => (s <= a ? 0 : easeOutBack(ramp(s, a, b), k));
/** Each of n letters' rise, 0..1, over [a, b] seconds, `each` seconds per letter. */
const rise = (s: number, n: number, a: number, b: number, each: number) => {
  const gap = Math.max(0, (b - a - each) / Math.max(1, n - 1));
  return Array.from({ length: n }, (_, i) => easeOutCubic((s - a - i * gap) / each));
};

// ---- places ----
export type V3 = [number, number, number];
export const world = (u: number, v: number, y: number): V3 => {
  const [x, z] = roomToWorld(u, v);
  return [x, y, z];
};

// ---- the state of each kind, s = seconds since its t0 ----
export const paintState = (s: number, it: PaintItem) =>
  (it.pour ?? 3.6) > 0 ? clamp01(s / (it.pour ?? 3.6)) : Number(s >= 0);

export const signState = (s: number, letters: number) => ({
  rods: easeInOutCubic(ramp(s, 0, 0.5)), // the rods come down from the structure
  angle: (Math.PI / 2) * (1 - easeOutBack(ramp(s, 0.5, 1.4), 1.9)), // the plate swings down from flat
  hung: s >= 0.5,
  letters: rise(s, letters, 1.4, 2.3, 0.32),
});
/** Where a lightbox's piece light sits: in front of its face's center, 0.2 m out toward the viewer. */
export const signLightAt = (it: SignItem): V3 => {
  const o = world(it.at.u, it.at.v, it.at.y);
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  const len = Math.hypot(tx - o[0], tz - o[2]) || 1;
  return [o[0] + 0.2 * (tx - o[0]) / len, o[1] - it.h / 2, o[2] + 0.2 * (tz - o[2]) / len];
};
/** The way a sign's face looks once it hangs: level, toward its faceToward (a unit vector). */
export const signFacing = (it: SignItem): V3 => {
  const o = world(it.at.u, it.at.v, it.at.y);
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  const len = Math.hypot(tx - o[0], tz - o[2]) || 1;
  return [(tx - o[0]) / len, 0, (tz - o[2]) / len];
};
/** Half a lightbox's light: along its face, `half` meters each way of its middle ([spill] line light). */
export const signLightSpan = (it: SignItem, half: number): V3 => {
  const n = signFacing(it);
  return [n[2] * half, 0, -n[0] * half];
};
/** Where a callout's piece light sits: 0.1 m from its glowing dot toward the walker, level with it. */
export const calloutLightAt = (it: LabelItem): V3 => {
  const a = it.anchor ?? it.at;
  const o = world(a.u, a.v, a.y);
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  const len = Math.hypot(tx - o[0], tz - o[2]) || 1;
  return [o[0] + 0.1 * (tx - o[0]) / len, o[1], o[2] + 0.1 * (tz - o[2]) / len];
};
/** A wall piece's frame in the world: its back center, the way it faces (horizontal) and the viewer's right as they face it. */
export const neonFrame = (it: OnWall) => {
  const o = world(it.at.u, it.at.v, it.at.y);
  const [x0, z0] = roomToWorld(0, 0), [x1, z1] = roomToWorld(it.normal.u, it.normal.v);
  const len = Math.hypot(x1 - x0, z1 - z0) || 1;
  const n: V3 = [(x1 - x0) / len, 0, (z1 - z0) / len];
  return { o, n, right: [n[2], 0, -n[0]] as V3 };
};
/** How far in front of a neon piece's back its light sits (m). */
export const NEON_LIGHT_OUT = 0.3;
/** Where a neon piece's light sits: in front of its middle, off the wall. */
export const neonLightAt = (it: NeonItem): V3 => {
  const { o, n } = neonFrame(it);
  return [o[0] + NEON_LIGHT_OUT * n[0], o[1], o[2] + NEON_LIGHT_OUT * n[2]];
};
/** A board's frame in the world: where its origin is (wall: the back center; hung: the top edge's middle), the way it faces (horizontal) and the viewer's right. */
export const boardFrame = (it: BoardItem) => {
  const o = world(it.at.u, it.at.v, it.at.y);
  const [x0, z0] = roomToWorld(0, 0);
  const [x1, z1] = it.mount === "wall" ? roomToWorld(it.normal.u, it.normal.v) : roomToWorld(it.faceToward.u, it.faceToward.v);
  const [dx, dz] = it.mount === "wall" ? [x1 - x0, z1 - z0] : [x1 - o[0], z1 - o[2]];
  const len = Math.hypot(dx, dz) || 1;
  const n: V3 = [dx / len, 0, dz / len];
  return { o, n, right: [n[2], 0, -n[0]] as V3 };
};
/** A blade's frame: the same as a neon's (its back center on the wall, out of the wall, along the wall to the viewer's right). */
export const bladeFrame = neonFrame;
/** The middle of a blade's sign in the world (it stands out from the wall by `out - w / 2`): where its light sits and the face is centered. */
export const bladeCenter = (it: BladeItem): V3 => {
  const { o, n } = neonFrame(it);
  const { out, w } = bladeDefaults(it);
  return [o[0] + (out - w / 2) * n[0], o[1], o[2] + (out - w / 2) * n[2]];
};
export const bladeLightAt = bladeCenter;
/** A pylon's frame in the world: its foot on the ground, the way it faces (horizontal) and the viewer's right as they face it. */
export const pylonFrame = (it: PylonItem) => {
  const o = world(it.at.u, it.at.v, it.ground);
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  const len = Math.hypot(tx - o[0], tz - o[2]) || 1;
  const n: V3 = [(tx - o[0]) / len, 0, (tz - o[2]) / len];
  return { o, n, right: [n[2], 0, -n[0]] as V3 };
};
/** How far in front of a digital pylon's screen its light sits (m). */
export const PYLON_LIGHT_OUT = 0.3;
/** Where a digital pylon's piece light sits: in front of the middle of its lettering, toward the viewer. */
export const pylonLightAt = (it: PylonItem): V3 => {
  const { o, n } = pylonFrame(it);
  const { zone } = pylonLayout(it);
  return [o[0] + PYLON_LIGHT_OUT * n[0], o[1] + (zone.bottom + zone.top) / 2, o[2] + PYLON_LIGHT_OUT * n[2]];
};
/** A marquee piece's frame in the world: its back center, the way it faces (horizontal) and the viewer's right as they face it. */
export const marqueeFrame = (it: MarqueeItem) => neonFrame(it);
/** How far in front of a marquee piece's back its light sits (m). */
export const MARQUEE_LIGHT_OUT = 0.45;
/** Where a marquee's light sits: in front of its middle, off the wall. */
export const marqueeLightAt = (it: MarqueeItem): V3 => {
  const { o, n } = marqueeFrame(it);
  return [o[0] + MARQUEE_LIGHT_OUT * n[0], o[1], o[2] + MARQUEE_LIGHT_OUT * n[2]];
};
/** A screen's frame in the world: its origin (wall: the back center; hung: the top edge's middle), the way it faces and the viewer's right. */
export const screenAxes = (it: ScreenItem) => {
  const o = world(it.at.u, it.at.v, it.at.y);
  const [x0, z0] = roomToWorld(0, 0);
  const [x1, z1] = it.mount === "wall" ? roomToWorld(it.normal.u, it.normal.v) : roomToWorld(it.faceToward.u, it.faceToward.v);
  const [dx, dz] = it.mount === "wall" ? [x1 - x0, z1 - z0] : [x1 - o[0], z1 - o[2]];
  const len = Math.hypot(dx, dz) || 1;
  const n: V3 = [dx / len, 0, dz / len];
  return { o, n, right: [n[2], 0, -n[0]] as V3 };
};
/** The middle of a screen's front in the world, for a clip of `aspect` (height over width; the item's h wins). */
export const screenCenter = (it: ScreenItem, aspect?: number): V3 => {
  const span = screenSpan(it, aspect);
  const { o, n } = screenAxes(it);
  const front = it.mount === "wall" ? span.face : span.depth / 2;
  return [o[0] + front * n[0], it.mount === "wall" ? o[1] : o[1] - span.h / 2, o[2] + front * n[2]];
};
/** Where a screen's piece light sits: 0.3 m in front of the middle of its face. */
export const screenLightAt = (it: ScreenItem, aspect?: number): V3 => {
  const c = screenCenter(it, aspect), { n } = screenAxes(it);
  return [c[0] + SCREEN_LIGHT_OUT * n[0], c[1], c[2] + SCREEN_LIGHT_OUT * n[2]];
};
/** A festoon's frame in the world: `from`, level toward `to`, and square to both (src/kinds/festoonPlan.ts). */
export const festoonFrame = (it: FestoonItem) => {
  const o = world(it.from.u, it.from.v, it.from.y), b = world(it.to.u, it.to.v, it.to.y);
  const len = Math.hypot(b[0] - o[0], b[2] - o[2]) || 1;
  const along: V3 = [(b[0] - o[0]) / len, 0, (b[2] - o[2]) / len];
  return { o, along, side: [-along[2], 0, along[0]] as V3 };
};
/** A festoon's light: a line from end to end, two thirds of the sag under the straight line between them. */
export const festoonLightLine = (it: FestoonItem): { at: V3; span: V3 } => {
  const a = world(it.from.u, it.from.v, it.from.y), b = world(it.to.u, it.to.v, it.to.y);
  return { at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - festoonLayout(it).sag * 2 / 3, (a[2] + b[2]) / 2],
    span: [(b[0] - a[0]) / 2, (b[1] - a[1]) / 2, (b[2] - a[2]) / 2] };
};
/** Nine points along a festoon's cable in the world, end to end. */
export const festoonPoints = (it: FestoonItem): V3[] => {
  const { o, along } = festoonFrame(it), { cable } = festoonLayout(it);
  return Array.from({ length: 9 }, (_, k) => {
    const [x, y] = cable[Math.round(k / 8 * (cable.length - 1))];
    return [o[0] + x * along[0], o[1] + y, o[2] + x * along[2]];
  });
};
/** A lantern's frame in the world: `at`, the way it faces (horizontal) and the viewer's right as they face it. */
export const lanternFrame = (it: LanternItem) => {
  const o = world(it.at.u, it.at.v, it.at.y);
  const [x0, z0] = roomToWorld(0, 0);
  const [x1, z1] = it.mount === "wall" ? roomToWorld(it.normal.u, it.normal.v) : roomToWorld(it.faceToward.u, it.faceToward.v);
  const [dx, dz] = it.mount === "wall" ? [x1 - x0, z1 - z0] : [x1 - o[0], z1 - o[2]];
  const len = Math.hypot(dx, dz);
  const n: V3 = len > 1e-9 ? [dx / len, 0, dz / len] : [0, 0, 1];
  return { o, n, right: [n[2], 0, -n[0]] as V3 };
};
/** The middle of a lantern's lamp at rest, where its light is. */
export const lanternLightAt = (it: LanternItem): V3 => {
  const { o, n } = lanternFrame(it), { lamp } = lanternLayout(it);
  return [o[0] + lamp[2] * n[0], o[1] + lamp[1], o[2] + lamp[2] * n[2]];
};
export const labelState = (s: number) => ({
  pin: pop(s, 0, 0.3, 2.4),
  rod: easeInOutCubic(ramp(s, 0.2, 0.7)),
  plate: easeOutCubic(ramp(s, 0.6, 1.1)),
  text: ramp(s, 0.9, 1.5),
});
export const dimensionState = (s: number, meters: number) => {
  const line = easeInOutCubic(ramp(s, 0.3, 1.8));
  return { foot: pop(s, 0, 0.3), line, head: pop(s, 1.75, 2.1), plate: easeOutCubic(ramp(s, 0.2, 0.65)), feet: ramp(s, 2.0, 2.45), value: meters * line };
};
const TITLE_EACH = 0.5;
const titleSpan = (it: TitleItem, k: number): [number, number] => {
  let a = 0;
  for (let i = 0; i < k; i++) a += 0.6 + 0.07 * it.lines[i].length;
  return [a, a + TITLE_EACH + 0.1 * it.lines[k].length];
};
export const titleState = (s: number, it: TitleItem) => it.lines.map((l, k) => rise(s, [...l].length, ...titleSpan(it, k), TITLE_EACH));
export type RouteChevronState = { s: number; land: number; pulse: number };
export type RouteDotState = { s: number; onAt: number; on: boolean; lit: number };
export type RouteState = {
  head: number;
  arrow: number;
  flow: number;
  chevrons?: RouteChevronState[];
  dots?: RouteDotState[];
  reveal?: number;
};

export const ROUTE_MARKING_LIFT = 0.002; // Thin fitted markings above the measured floor, in meters.
export const routeDefaults = (it: RouteItem) => {
  const len = Math.hypot(it.to.u - it.from.u, it.to.v - it.from.v);
  const arrowLen = Math.min(it.arrowLen ?? 3.3, len / 2);
  const width = it.width ?? 1.2;
  return {
    len,
    s0: it.s0 ?? 0,
    s1: len - arrowLen,
    arrowLen,
    width,
    arrowW: it.arrowW ?? 3.4,
    draw: it.draw ?? 2.1,
    flow: it.flow ?? 1.6,
    dot: it.dot ?? 0.9,
    lane: Math.max(0.25, it.lane ?? width),
    chevronWidth: Math.max(0.45, width * 0.92),
    lightRadius: Math.min(0.155, Math.max(0.088, width * 0.098)),
    lift: 0.025,
    chevronEvery: 1.6,
  };
};

/** Plan dimensions of the outermost chevron layer, shared by mesh and capture seat. */
export const routePlinth = (width: number) => ({
  width: width + 0.04, sweep: width * 0.34 + 0.012, band: width * 0.22 + 0.036,
});

export const routeChevronPositions = (it: RouteItem) => {
  const R = routeDefaults(it);
  const span = Math.max(0, R.len - R.s0);
  const spacing = Math.min(R.chevronEvery, Math.max(0.65, R.width * 1.35));
  const count = Math.max(1, Math.floor(span / spacing));
  const step = count > 0 ? span / count : 0;
  return { spacing: step || spacing, positions: Array.from({ length: count }, (_, k) => R.s0 + (k + 0.5) * step) };
};

export const routeDotPositions = (it: RouteItem) => {
  const R = routeDefaults(it);
  const dot = Math.max(0.05, R.dot);
  const span = Math.max(0, R.len - R.s0);
  const count = Math.max(1, Math.floor(span / dot + 1e-6) + 1);
  return { dot, positions: Array.from({ length: count }, (_, k) => Math.min(R.len, R.s0 + k * dot)) };
};

const routeSettled = (it: RouteItem): number => {
  const R = routeDefaults(it);
  if (it.design === "lightPath") {
    const { dot, positions } = routeDotPositions(it);
    const speed = Math.max(1e-6, R.flow);
    return ((positions.length - 1) * dot) / speed + 0.2;
  }
  return R.draw + 0.4;
};

export const routeState = (s: number, it: RouteItem): RouteState => {
  const R = routeDefaults(it);
  const head = R.s0 + (R.len - R.s0) * easeInOutCubic(ramp(s, 0, R.draw));
  const reach = R.draw * 0.82; // the arrowhead opens out as the head reaches its base
  const arrow = s <= reach ? 0 : easeOutBack((s - reach) / 0.4, 1.6);
  const flow = R.flow * Math.max(0, s);
  if (it.design === "chevronLane") {
    const { spacing, positions } = routeChevronPositions(it);
    const count = positions.length;
    const landDur = Math.min(0.45, R.draw * 0.45);
    const spread = Math.max(0, R.draw - landDur);
    const wavePeriod = Math.max(1.2, spacing * 3);
    const chevrons = positions.map((at, k) => {
      const start = count > 1 ? (k / (count - 1)) * spread : 0;
      const land = s < start ? 0 : easeOutCubic(ramp(s, start, start + landDur));
      const wave = Math.pow(0.5 + 0.5 * Math.cos((((at - R.s0) - flow) / wavePeriod) * Math.PI * 2), 4);
      return { s: at, land, pulse: land * wave };
    });
    return { head, arrow, flow, chevrons };
  }
  if (it.design === "lightPath") {
    const { dot, positions } = routeDotPositions(it);
    const speed = Math.max(1e-6, R.flow);
    const dots = positions.map((at, k) => {
      const onAt = (k * dot) / speed;
      const on = s >= onAt;
      const lit = on ? 0.25 + 0.75 * easeOutCubic(ramp(s, onAt, onAt + 0.15)) : 0;
      return { s: at, onAt, on, lit };
    });
    return { head, arrow, flow, dots };
  }
  if (it.design === "paintedLane") {
    return { head, arrow, flow, reveal: easeInOutCubic(ramp(s, 0, R.draw)) };
  }
  return { head, arrow, flow };
};
export const arrowDefaults = (it: ArrowItem) => ({ size: it.size ?? 1.2, drop: it.drop ?? 1.1, bob: it.bob ?? 0.04 });

/** Seconds after t0 at which the item has finished drawing itself. */
export const settled = (it: GfxItem): number =>
  it.kind === "arrow" ? arrowDefaults(it).drop :
  it.kind === "paint" ? (it.pour ?? 3.6) :
  it.kind === "board" ? boardSettle(it) :
  it.kind === "pylon" ? PYLON_SETTLE :
  it.kind === "screen" ? SCREEN_POWER_ON :
  it.kind === "neon" ? (neonChaseCycle(it) === undefined ? NEON_STRIKE : NEON_STRIKE + NEON_SETTLE) :
  it.kind === "blade" ? BLADE_SETTLE :
  it.kind === "marquee" ? marqueeSettled(it) :
  it.kind === "festoon" ? festoonSettled(it) :
  it.kind === "lantern" ? lanternSettled(it) :
  it.kind === "ticker" ? 1.5 : it.kind === "sign" ? 2.3 : it.kind === "label" ? 1.5 : it.kind === "dimension" ? (it.feet ? 2.45 : 2.1) : it.kind === "title" ? titleSpan(it, it.lines.length - 1)[1] : routeSettled(it);

// ---- geometry the reports and the builder share ----
export const routeUV = (it: RouteItem, s: number): [number, number] => {
  const len = Math.hypot(it.to.u - it.from.u, it.to.v - it.from.v);
  const k = len > 0 ? s / len : 0;
  return [it.from.u + (it.to.u - it.from.u) * k, it.from.v + (it.to.v - it.from.v) * k];
};
export const routeGround = (it: RouteItem, s: number, { fitted = true }: { fitted?: boolean } = {}) => {
  if (it.ground && (fitted || !it.h || it.step === undefined)) {
    checkGroundGrid(it.ground, `route "${it.name}"`);
    return paintGridSampler(it.ground, ...routeUV(it, s))(it.ground.hTop);
  }
  if (!it.h || it.h.length < 2) return it.h?.[0] ?? 0;
  const f = Math.min(it.h.length - 1.000001, Math.max(0, s / it.step!));
  const i = Math.floor(f);
  return it.h[i] + (it.h[i + 1] - it.h[i]) * (f - i);
};
export const dimensionPlate = (it: DimensionItem) => {
  const H = it.top - it.ground;
  return it.plate ?? { y: H / 2, w: Math.max(1.2, H * 0.66), h: Math.max(0.52, H * 0.29) };
};
/**
 * A ticker's band in the world: its center, the direction to the viewer's right as they read it, the way its face
 * looks, and its size in LEDs and meters (whole LEDs: the band is centered between its two ends).
 */
export const tickerFrame = (it: TickerItem) => {
  const pitch = it.pitch ?? 0.055;
  const rows = it.rows ?? 11;
  const a = roomToWorld(it.from.u, it.from.v);
  const b = roomToWorld(it.to.u, it.to.v);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(len > pitch * 20)) throw new Error(`src/gfxItems.ts: ticker "${it.name}" is shorter than 20 LEDs`);
  const d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const mid: V3 = [(a[0] + b[0]) / 2, it.y, (a[1] + b[1]) / 2];
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  // the horizontal normal on the side the walker is on
  let n = [-d[1], d[0]];
  if (n[0] * (tx - mid[0]) + n[1] * (tz - mid[2]) < 0) n = [d[1], -d[0]];
  const right: V3 = [n[1], 0, -n[0]]; // +X of an object whose +Z is n and +Y is up
  const cols = Math.floor(len / pitch);
  return { center: mid, right, normal: [n[0], 0, n[1]] as V3, cols, rows, pitch, w: cols * pitch, h: rows * pitch };
};
/** LEDs across a newsCrawl's fixed label block: about 4.6 LEDs a letter and 8 of margin, at most 30 % of the band. */
export const tickerLabelCols = (it: TickerItem, cols: number) =>
  it.label ? Math.min(Math.floor(cols * 0.3), Math.max(14, Math.ceil([...it.label].length * 4.6 + 8))) : 0;
export { tickerTopAbove } from "./kinds/tickerText.ts"; // plain numbers, so the recipes can use it without a scene
/** Where a ticker design's piece light sits: 0.25 m in front of the middle of its face, toward the walker. */
export const tickerLightAt = (it: TickerItem): V3 => {
  const F = tickerFrame(it);
  return [F.center[0] + 0.25 * F.normal[0], F.center[1], F.center[2] + 0.25 * F.normal[2]];
};
/** Rough title size in meters (the builder measures the real one from the font and logs it as gfx-metrics). */
export const titleSize = (it: TitleItem) => {
  const n = Math.max(...it.lines.map((l) => [...l].length));
  const gap = it.gap ?? it.cap * 0.38;
  return { w: n * it.cap * 0.82, h: it.lines.length * it.cap + (it.lines.length - 1) * gap };
};

/** Project a room point into the measurement grid once for all sampled channels. */
type Grid = Pick<PaintGround, "origin" | "along" | "across" | "step" | "ns" | "nd">;
export function checkGroundGrid(g: Grid, graphic: string) {
  if (!(Number.isFinite(g.step) && g.step > 0 && g.ns >= 2 && g.nd >= 2)) {
    throw new Error(`${graphic} needs a measured grid with positive spacing and at least two samples on each axis`);
  }
}
export function paintGridSampler(g: Grid, u: number, v: number) {
  const du = u - g.origin[0], dv = v - g.origin[1];
  const coord = (axis: readonly number[], n: number) =>
    Math.max(0, Math.min(n - 1, (du * axis[0] + dv * axis[1]) / g.step));
  const s = coord(g.along, g.ns), d = coord(g.across, g.nd);
  const i = Math.min(Math.floor(s), g.ns - 2), j = Math.min(Math.floor(d), g.nd - 2);
  const a = s - i, b = d - j, k = j * g.ns + i;
  return (values: readonly number[], stride = 1, c = 0) =>
    (1 - b) * ((1 - a) * values[stride * k + c] + a * values[stride * (k + 1) + c])
    + b * ((1 - a) * values[stride * (k + g.ns) + c] + a * values[stride * (k + g.ns + 1) + c]);
}
export function paintGroundAt(g: PaintGround, u: number, v: number) {
  const sample = paintGridSampler(g, u, v);
  return { y: sample(g.hTop), light: [sample(g.light, 3, 0), sample(g.light, 3, 1), sample(g.light, 3, 2)],
    sun: sample(g.sun) };
}

export { paintLineWidth };
/**
 * The room frame's handedness: 1 when u turns into v as world x turns into z, -1 when the frame is mirrored. A direction
 * d's right in the room (as a walker going along d sees it) is roomHand() * (-d.v, d.u).
 */
export function roomHand(): 1 | -1 {
  const o = roomToWorld(0, 0), a = roomToWorld(1, 0), n = roomToWorld(0, 1);
  return (a[0] - o[0]) * (n[1] - o[1]) - (a[1] - o[1]) * (n[0] - o[0]) < 0 ? -1 : 1;
}
/** Artwork coordinates are meters right and down the page, so lettering reads from above in either room handedness. */
export function paintLayout(it: PaintItem) {
  const cap = it.cap ?? PAINT_CAP_DEFAULT, len = Math.hypot(it.along.u, it.along.v);
  if (!(Number.isFinite(cap) && cap > 0 && Number.isFinite(len) && len > 0 && Number.isFinite(it.pour ?? 3.6) && (it.pour ?? 3.6) >= 0)) {
    throw new Error(`paint "${it.name}" needs a positive cap, a direction and a nonnegative pour`);
  }
  const u = it.along.u / len, v = it.along.v / len;
  const hand = roomHand();
  const room = (x: number, y: number): [number, number] =>
    [it.at.u + u * x - hand * v * y, it.at.v + v * x + hand * u * y];
  return { room, ...paintSize(it) };
}
/** The item's design among its kind's (the first when it names none), checked before it is used as one of them. */
function designAmong<T extends string>(it: { kind: string; name: string; design?: string }, ids: readonly T[]): T {
  const design = it.design ?? ids[0];
  if (!(ids as readonly string[]).includes(design)) throw new Error(`graphic "${it.name}": no design "${design}" for ${it.kind}; try: ${ids.join(", ")}`);
  return design as T;
}
/**
 * The item's face as the walker sees it: its four corners and center in the world (finished pose), the height in
 * meters of its main text's capitals (an estimate from the layout; the render logs the measured share as
 * gfx-metrics), and the point of the face where that text sits. A route has no face: its ends and middle.
 */
export const faceOf = (it: Exclude<GfxItem, ArrowItem>): { corners: V3[]; center: V3; capM: number } => {
  if (it.kind === "paint") {
    const { room, width, height, cap } = paintLayout(it);
    const point = (x: number, y: number) => {
      const [u, v] = room(x, y);
      return world(u, v, paintGroundAt(it.ground, u, v).y);
    };
    const w = width / 2, h = height / 2;
    return { corners: [point(-w, -h), point(w, -h), point(-w, h), point(w, h)], center: point(0, 0), capM: cap };
  }
  if (it.kind === "route") {
    const R = routeDefaults(it);
    const at = (s: number) => world(...routeUV(it, s), routeGround(it, s));
    return { corners: [at(R.s0), at((R.s0 + R.len) / 2), at(R.len)], center: at((R.s0 + R.len) / 2), capM: 0 };
  }
  if (it.kind === "ticker") {
    const F = tickerFrame(it);
    const p = (x: number, y: number): V3 => [F.center[0] + F.right[0] * x, F.center[1] + y, F.center[2] + F.right[2] * x];
    return { corners: [p(-F.w / 2, F.h / 2), p(F.w / 2, F.h / 2), p(-F.w / 2, -F.h / 2), p(F.w / 2, -F.h / 2)], center: F.center, capM: 7 * F.pitch };
  }
  if (it.kind === "board") {
    const { w, h, depth } = boardSpan(it);
    const { design } = boardGrid(it);
    const { o, n, right } = boardFrame(it);
    const front = it.mount === "wall" ? boardFront(design, boardScale(it)).face : depth / 2; // the housing's front
    const cy = it.mount === "wall" ? o[1] : o[1] - h / 2;
    const c: V3 = [o[0] + front * n[0], cy, o[2] + front * n[2]];
    const p = (x: number, y: number): V3 => [c[0] + right[0] * x, c[1] + y, c[2] + right[2] * x];
    return { corners: [p(-w / 2, h / 2), p(w / 2, h / 2), p(-w / 2, -h / 2), p(w / 2, -h / 2)], center: c, capM: boardCap(it) };
  }
  if (it.kind === "screen") {
    const span = screenSpan(it);
    const { right } = screenAxes(it);
    const c = screenCenter(it);
    const p = (x: number, y: number): V3 => [c[0] + right[0] * x, c[1] + y, c[2] + right[2] * x];
    return { corners: [p(-span.w / 2, span.h / 2), p(span.w / 2, span.h / 2), p(-span.w / 2, -span.h / 2), p(span.w / 2, -span.h / 2)], center: c, capM: 0 };
  }
  if (it.kind === "neon") {
    const { w, h } = neonLayout(it);
    const { o, n, right } = neonFrame(it);
    const front = neonFront(designAmong(it, NEON_DESIGN_IDS)).face; // the design's front-most tube
    const c: V3 = [o[0] + front * n[0], o[1], o[2] + front * n[2]];
    const p = (x: number, y: number): V3 => [c[0] + right[0] * x, c[1] + y, c[2] + right[2] * x];
    return { corners: [p(-w / 2, h / 2), p(w / 2, h / 2), p(-w / 2, -h / 2), p(w / 2, -h / 2)], center: c,
      capM: it.text === undefined ? 0 : it.cap ?? NEON_CAP_DEFAULT };
  }
  if (it.kind === "blade") {
    // the sign's face, in the plane square to the wall; its right is toward the wall, as a walker on the +along side sees it
    const { out, w, h } = bladeDefaults(it);
    const { o, n } = bladeFrame(it);
    const p = (z: number, y: number): V3 => [o[0] + n[0] * z, o[1] + y, o[2] + n[2] * z];
    return { corners: [p(out, h / 2), p(out - w, h / 2), p(out, -h / 2), p(out - w, -h / 2)], center: bladeCenter(it),
      capM: bladeLettering(it, designAmong(it, BLADE_DESIGN_IDS)).cap };
  }
  if (it.kind === "pylon") {
    // an upright piece: its width and its height, from the ground up, standing square to the viewer
    const { w } = pylonLayout(it);
    const { o, right } = pylonFrame(it);
    const p = (x: number, y: number): V3 => [o[0] + right[0] * x, o[1] + y, o[2] + right[2] * x];
    const h = it.h ?? PYLON_H_DEFAULT;
    return { corners: [p(-w / 2, h), p(w / 2, h), p(-w / 2, 0), p(w / 2, 0)], center: p(0, h / 2), capM: it.cap ?? PYLON_CAP };
  }
  if (it.kind === "marquee") {
    const { w, h } = marqueeLayout(it);
    const { o, n, right } = marqueeFrame(it);
    const front = marqueeFront(designAmong(it, MARQUEE_DESIGN_IDS)).face; // the lettering's face
    const c: V3 = [o[0] + front * n[0], o[1], o[2] + front * n[2]];
    const p = (x: number, y: number): V3 => [c[0] + right[0] * x, c[1] + y, c[2] + right[2] * x];
    return { corners: [p(-w / 2, h / 2), p(w / 2, h / 2), p(-w / 2, -h / 2), p(w / 2, -h / 2)], center: c, capM: it.cap ?? MARQUEE_CAP_DEFAULT };
  }
  if (it.kind === "festoon") {
    // no words: its two ends, and the points under them at the lowest glass
    const { low } = festoonLayout(it), { level } = festoonSpan(it), { o, along } = festoonFrame(it);
    const p = (k: number, y: number): V3 => [o[0] + k * level * along[0], y, o[2] + k * level * along[2]];
    return { corners: [p(0, it.from.y), p(1, it.to.y), p(0, low), p(1, low)], center: p(0.5, (festoonPoints(it)[4][1] + low) / 2), capM: 0 };
  }
  if (it.kind === "lantern") {
    const { h, w, top } = lanternLayout(it), { o, n, right } = lanternFrame(it);
    const p = (x: number, y: number): V3 => [o[0] + right[0] * x + n[0] * top[2], o[1] + y, o[2] + right[2] * x + n[2] * top[2]];
    return { corners: [p(-w / 2, top[1]), p(w / 2, top[1]), p(-w / 2, top[1] - h), p(w / 2, top[1] - h)], center: p(0, top[1] - h / 2), capM: 0 };
  }
  // the face's frame: right = to the walker's right as they look at it, up = world up
  const o = it.kind === "sign" ? world(it.at.u, it.at.v, it.at.y) : it.kind === "label" ? world(it.at.u, it.at.v, it.at.y) : world(it.at.u, it.at.v, it.kind === "dimension" ? it.ground : it.base);
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  const n = [tx - o[0], tz - o[2]];
  const nl = Math.hypot(n[0], n[1]) || 1;
  const right = [n[1] / nl, -n[0] / nl]; // +X of a three.js object whose +Z looks at the walker
  const pt = (x: number, y: number): V3 => [o[0] + right[0] * x, o[1] + y, o[2] + right[1] * x];
  let x0: number, x1: number, y0: number, y1: number, capM: number;
  if (it.kind === "sign") [x0, x1, y0, y1, capM] = [-it.w / 2, it.w / 2, -it.h, 0, it.h * 0.3];
  else if (it.kind === "label") [x0, x1, y0, y1, capM] = [-it.w / 2, it.w / 2, -it.h / 2, it.h / 2, it.h * (it.sub ? 0.25 : 0.32)];
  else if (it.kind === "dimension") {
    const P = dimensionPlate(it);
    [x0, x1, y0, y1, capM] = [0.22, 0.22 + P.w, P.y - P.h / 2, P.y + P.h / 2, P.h * 0.35];
  } else {
    const T = titleSize(it);
    [x0, x1, y0, y1, capM] = [-T.w / 2, T.w / 2, 0, T.h, it.cap];
  }
  return { corners: [pt(x0, y1), pt(x1, y1), pt(x0, y0), pt(x1, y0)], center: pt((x0 + x1) / 2, (y0 + y1) / 2), capM };
};

/**
 * The way a piece's one readable face looks (level, unit) when its back is blank: a plate (label, sign, dimension,
 * title), a ticker's and a screen's housing, a board on a wall; seen from behind, it shows that back. Undefined for a
 * piece read from either side (a blade, a pylon, a hung board), one whose lit tubes and bulbs show from behind too (a
 * neon, a marquee), one read from above (paint, a route) or from anywhere (an arrow, a festoon, a lantern).
 */
export function readableFacing(it: GfxItem): V3 | undefined {
  if (it.kind === "board") return it.mount === "wall" ? boardFrame(it).n : undefined;
  if (it.kind === "screen") return screenAxes(it).n;
  if (it.kind === "ticker") return tickerFrame(it).normal;
  if (it.kind !== "label" && it.kind !== "sign" && it.kind !== "dimension" && it.kind !== "title") return undefined;
  const o = world(it.at.u, it.at.v, 0);
  const [tx, tz] = roomToWorld(it.faceToward.u, it.faceToward.v);
  const len = Math.hypot(tx - o[0], tz - o[2]);
  return len > 1e-9 ? [(tx - o[0]) / len, 0, (tz - o[2]) / len] : undefined;
}

// ---- piece lights ----
/**
 * Where an item's design lights the scan, for reports made without building it (scripts/export-gfx.mts): one entry
 * per piece light its builder makes, at its settled spot. A kind whose designs light the scan adds them here.
 */
export function lightSpots(it: GfxItem, design: string): { name: string; at: V3 }[] {
  if (it.kind === "arrow" && design === "lightTube") return [{ name: it.name, at: world(it.at.u, it.at.v, it.at.y) }];
  if (it.kind === "sign" && design === "lightbox") return [{ name: it.name, at: signLightAt(it) }];
  if (it.kind === "label" && design === "callout" && it.anchor) return [{ name: it.name, at: calloutLightAt(it) }];
  if (it.kind === "neon") return [{ name: it.name, at: neonLightAt(it) }];
  if (it.kind === "blade" && (design === "lightbox" || design === "edgeLit")) return [{ name: it.name, at: bladeLightAt(it) }];
  if (it.kind === "pylon" && design === "digital") return [{ name: it.name, at: pylonLightAt(it) }];
  if (it.kind === "marquee") return [{ name: it.name, at: marqueeLightAt(it) }];
  if (it.kind === "screen") return [{ name: it.name, at: screenLightAt(it) }]; // every design lights the scan
  if (it.kind === "ticker" && design !== "classic") return [{ name: it.name, at: tickerLightAt(it) }];
  if (it.kind === "festoon") return [{ name: it.name, at: festoonLightLine(it).at }];
  if (it.kind === "lantern") return [{ name: it.name, at: lanternLightAt(it) }];
  if (it.kind === "paint" && design === "lightStrip") return [{ name: it.name, at: paintLightLine(it).at }];
  return [];
}

/** How far a light strip's diffusers stand over the floor (src/kinds/paint.ts buildPaintGeometry's lift and seat). */
export const LIGHT_STRIP_TOP = 0.0049;
/**
 * A light strip inscription's piece light: a line along its reading direction through the middle of its lettering, at
 * the diffusers' top over the measured floor, from a quarter capital in from each end of its widest line.
 */
export function paintLightLine(it: PaintItem): { at: V3; span: V3 } {
  const { width, cap, room } = paintLayout(it);
  const half = Math.max(0, width / 2 - cap / 4);
  const end = (x: number): V3 => {
    const [u, v] = room(x, 0);
    return world(u, v, paintGroundAt(it.ground, u, v).y + LIGHT_STRIP_TOP);
  };
  const a = end(-half), b = end(half);
  return { at: [0, 1, 2].map(i => (a[i] + b[i]) / 2) as V3, span: [0, 1, 2].map(i => (b[i] - a[i]) / 2) as V3 };
}

// ---- ticker bitmap and power-on timing (shared by Radix and PlayCanvas; no three.js, no DOM) ----
export type RGB = readonly number[];

export { FONT } from "./dotFont.ts"; // 5x7 dot-matrix glyphs, rows top to bottom

const hex = (c: string): RGB => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) throw new Error(`src/gfxItems.ts: "${c}" is not a #rrggbb color`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
};

export const TICKER_POWER = { t0: 0.15, span: 1.15, flicker: 0.2 };

/**
 * The message as LED cells, `rows` high: RGBA per cell (alpha = how lit). Letters are upper-cased; a space is a gap;
 * "*" or "·" is a separator (a small block of LEDs); "{X}" is a bullet: the character X on a disc, in the colors
 * the item's `bullets` gives it (default: the ticker's color, dark character). Returns the data and its width.
 */
export const messageCells = (it: TickerItem) => {
  const rows = it.rows ?? 11;
  if (rows < 7) throw new Error(`src/gfxItems.ts: ticker "${it.name}" needs at least 7 rows of LEDs`);
  let color = hex(it.color ?? "#ff7a29");
  type Cell = [number, number, number, number];
  const cols: Cell[][] = []; // cols[x][y], y = 0 at the top
  const blank = (): Cell[] => Array.from({ length: rows }, () => [0, 0, 0, 0] as Cell);
  const top = Math.floor((rows - 7) / 2);
  let lit: Cell = [color[0], color[1], color[2], 1];
  const glyph = (ch: string) => {
    const f = FONT[ch.toUpperCase()];
    if (!f) throw new Error(`src/gfxItems.ts: ticker "${it.name}" has no glyph for "${ch}" (it has A-Z, 0-9 and - . , : ' ! ? / & +)`);
    return f;
  };
  const msg = it.message;
  let i = 0;
  while (i < msg.length) {
    const ch = msg[i];
    if (ch === "{" && msg[i + 1] === "#") {
      // "{#rrggbb}": everything after it, up to the next mark, is lit in that color
      const mark = /^\{(#[0-9a-f]{6})\}/i.exec(msg.slice(i, i + 9));
      if (!mark) throw new Error(`src/gfxItems.ts: ticker "${it.name}" has a color mark that is not {#rrggbb} (at "${msg.slice(i, i + 9)}")`);
      color = hex(mark[1]);
      lit = [color[0], color[1], color[2], 1];
      i += 9;
      continue;
    }
    if (ch === "{" && msg[i + 2] === "}") {
      const g = msg[i + 1];
      const f = glyph(g);
      const b = it.bullets?.[g];
      const bg = b ? hex(b.bg) : color;
      const fg = b ? hex(b.fg) : [0.02, 0.02, 0.02];
      if (rows >= 9) {
        // a 9x9 disc with the character (single width) in it; a dark character is LEDs left almost off
        const y0 = Math.floor((rows - 9) / 2);
        for (let x = 0; x < 9; x++) {
          const c = blank();
          for (let y = 0; y < 9; y++) {
            if (Math.hypot(x - 4, y - 4) > 4.6) continue;
            const gx = x - 2;
            const gy = y - 1;
            const on = gx >= 0 && gx < 5 && gy >= 0 && gy < 7 && f[gy][gx] === "1";
            c[y0 + y] = on ? [fg[0], fg[1], fg[2], Math.max(...fg) > 0.5 ? 1 : 0.06] : [bg[0], bg[1], bg[2], 1];
          }
          cols.push(c);
        }
      } else {
        // too few rows for a disc: the character alone, in the bullet's color
        for (let x = 0; x < 5; x++) {
          const c = blank();
          for (let y = 0; y < 7; y++) if (f[y][x] === "1") c[top + y] = [bg[0], bg[1], bg[2], 1];
          cols.push(c, c);
        }
      }
      for (let k = 0; k < 3; k++) cols.push(blank());
      i += 3;
      continue;
    }
    if (ch === " ") {
      for (let k = 0; k < 5; k++) cols.push(blank());
    } else if (ch === "*" || ch === "·") {
      for (let k = 0; k < 4; k++) {
        const c = blank();
        c[top + 3] = lit;
        c[top + 4] = lit;
        cols.push(c);
      }
      for (let k = 0; k < 2; k++) cols.push(blank());
    } else {
      const f = glyph(ch);
      for (let x = 0; x < 5; x++) {
        for (let k = 0; k < 2; k++) {
          const c = blank();
          for (let y = 0; y < 7; y++) if (f[y][x] === "1") c[top + y] = lit;
          cols.push(c);
        }
      }
      for (let k = 0; k < 2; k++) cols.push(blank());
    }
    i++;
  }
  if (!cols.length) throw new Error(`src/gfxItems.ts: ticker "${it.name}" has an empty message`);
  const W = cols.length;
  const data = new Uint8Array(W * rows * 4);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < rows; y++) {
      const c = cols[x][y];
      const k = 4 * ((rows - 1 - y) * W + x); // texture row 0 is the bottom
      for (let j = 0; j < 4; j++) data[k + j] = Math.round(c[j] * 255);
    }
  }
  return { data, W, rows };
};

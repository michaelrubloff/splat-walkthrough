import type { BladeItem, BoardItem, FestoonItem, LanternItem, MarqueeItem, NeonItem, P3, PaintItem, PylonItem, ScreenItem, UV, WallFit } from "../gfxPlan.ts";
import { BOARD_DEFAULTS, BOARD_DIMS, BOARD_HANG_DROP, BOARD_SCALE_RANGE, BOARD_STANDOFF, boardCap, boardCheck, boardGrid, boardSpan } from "./boardPlan.ts";
import { BLADE_CLEAR, BLADE_DESIGN_IDS, BLADE_H, BLADE_MAX_H, BLADE_MAX_W, BLADE_OUT, BLADE_PLATE_W, BLADE_STANDOFF, BLADE_W, bladeDefaults, bladeLettering, bladeSize, type BladeDesign } from "./bladePlan.ts";
import { DRESSING_HEADROOM } from "./dressing.ts";
import { FESTOON_DESIGN_IDS, FESTOON_SAG, festoonCheck, festoonLayout, festoonSag, festoonSpan } from "./festoonPlan.ts";
import { LANTERN_DESIGN_IDS, LANTERN_DROP, LANTERN_SIZE, lanternCheck, lanternDefaults, lanternLayout } from "./lanternPlan.ts";
import { labelCapShare, labelMaxW, labelSize } from "./labelSize.ts";
import { MARQUEE_CAP_DEFAULT, MARQUEE_CAP_MAX, MARQUEE_DESIGN_IDS, MARQUEE_STANDOFF, marqueeCapWarning, marqueeSpan } from "./marqueePlan.ts";
import { NEON_DESIGN_IDS, NEON_SHAPES, NEON_STANDOFF, neonSpan } from "./neonPlan.ts";
import { paintSize } from "./paintPlan.ts";
import { PYLON_ARROWS, PYLON_CAP_DEFAULT, PYLON_CAP_MIN_FIT, PYLON_MAX_LINES, pylonMaxFitCap, pylonProblems } from "./pylonPlan.ts";
import { screenCheck, screenDesign, screenSpan, SCREEN_DESIGN_IDS, SCREEN_HANG_DROP, SCREEN_LIMITS, SCREEN_STANDOFF, SCREEN_W } from "./screenPlan.ts";
import { readingCap, readWarning, SIGN_CAP_SHARE, SIGN_MAX_CAP, signCapHeight, signSize, type Reading } from "./signSize.ts";
import { tickerCorner, TICKER_CLEAR, tickerMessageProblem, tickerTopAbove } from "./tickerText.ts";
export type { UV } from "../gfxPlan.ts";

export function noHangAt({ u, v }: UV, wallOption: boolean) {
  return `nothing to hang from above ${u.toFixed(2)},${v.toFixed(2)}: choose a spot under a ceiling or beam`
    + (wallOption ? ", or use --mount wall" : "");
}

/** The kinds a note can become. A signage kind has no recipe until its own task adds one (and takes it off
 * NOT_FROM_NOTE). */
export type FromNoteKind = "arrow" | "route" | "paint" | "dimension" | "title"
  | "sign" | "label" | "ticker" | "neon" | "board" | "blade" | "pylon" | "marquee" | "screen" | "festoon" | "lantern";
/** What tools/spanclear.py measured between a festoon's two ends: see its docstring. */
export type SpanFit = {
  held: [number, number]; hits: { what: "cable" | "bulbs"; from: number; to: number }[];
  floor: number | null; unmeasured: number; samples: number; sag: number;
};
export type RecipeInput = {
  name: string;
  t0: number;
  anchor: UV;
  at?: P3; // the note's clicked point
  // The camera at the note's frame and the film's lens, to size lettering; `read` is how far the lettering is read from,
  // which gfx-add measures on the walk (src/gfxReading.ts), and `width` the frame's width in px (1920 unless said).
  viewer?: { u: number; v: number; hFov: number; read?: number; width?: number };
  wall?: WallFit; // the wall fitted at `at` (tools/wallat.py), for a recipe that measures "wall" (or "ends")
  endWall?: WallFit; // a recipe that measures "ends": the wall fitted at `end`, where wallat finds one
  walls?: [UV | null, UV | null]; // a festoon: the measured wall normal at each end, where it can take a plate
  span?: SpanFit; // a festoon: what was measured between its ends
  mount?: "wall" | "hang"; // a board, a screen or a lantern: where it goes (gfx-add picks it from the measured wall or underside, or --mount)
  src?: string; // a screen: its clip's folder in public/screens/ (gfx-add --src extracts it there, named after the piece)
  source?: P3; // a gathered figure: where its splats come from, the point of --source-note
  logo?: string; // a figure's logo in public/logos/ (gfx-add --logo copies it there, named after the piece)
  aspect?: number; // a screen: its clip's height over its width (from the folder's manifest.json)
  ground: number;
  groundUnmeasured?: boolean; // true when an unposted label took the walk floor because the ground was not measured
  underside?: number;
  // A rebuild keeps the fitted fields in sized. A board changing designs needs a new grid and scale.
  rebuild?: boolean;
  appliedFocusTiming?: boolean; // report only: the edit applies the focus check's suggested times
  sized?: Record<string, unknown>;
  faceToward?: UV;
  design?: string;
  post?: boolean; // a label stands on a post (the placard design always does)
  text?: string[];
  glyphs?: string[];
  line?: { from: UV; to: UV };
  // The room frame's handedness (src/gfxPlan.ts roomHand), which turns paint across its strip: gfx-add passes it, and
  // the paint recipe refuses without it (it loads no room of its own).
  hand?: 1 | -1;
  // How near the walk comes to the pin (`anchor`) from t0 on, horizontally (m). A board writes its 6 m wake only when
  // that surely happens; without it (the review Library, a hand-made input) it always does.
  nearest?: number;
  end?: P3; // a recipe that spans two notes (usesEnd): the second note's clicked point, `at` being the first's
  target?: UV;
  groundImport?: string;
  set?: Record<string, unknown>;
};
export type Built = { item: Record<string, unknown>; imports: { name: string; path: string }[] };
export type Recipe = {
  kind: FromNoteKind;
  fields: Record<string, string>;
  /** "midspan" is the underside overhead at the middle between a recipe's two notes (see usesEnd); "ends" the wall at
   * each of the two, where wallat finds one. */
  measures: ("ground" | "underside" | "roadsurface" | "wall" | "midspan" | "ends")[];
  /** Its lettering is sized to read from where it is read (RecipeInput.viewer.read: gfx-add measures it on the walk). */
  reads?: boolean;
  needsText: boolean;
  usesLine: boolean;
  /** A piece between two notes (--note A --to-note B), the second arriving as `end` with its height. */
  usesEnd?: boolean;
  /** What to tell the user about a built piece (it stays where it is). */
  warn?: (item: Record<string, unknown>, input?: RecipeInput) => string[];
  selfLit: (design: string | undefined) => boolean;
  /** A recipe that measures "wall": the built piece's width along the wall and the world height of its top, which
   * gfx-add checks against the measured wall (wallWarnings in gfxAdd.ts). */
  wallSpan?: (item: Record<string, unknown>) => { w: number; top: number };
  /** What a first write chose for the piece's size that a rebuild must keep (gfx-add saves it as RecipeInput.sized). */
  sized?: (item: Record<string, unknown>, input: RecipeInput) => Record<string, unknown> | undefined;
  build: (input: RecipeInput) => Built;
};

// Keep the field copy here so recipes also work in projects without the review catalog.
export const SHARED_FIELDS: Record<string, string> = {
  name: "Names the item in reports and the film timeline.",
  t0: "Starts the animation at this time in film seconds.",
  design: "Selects a registered design for this kind. Omit it to use the first design.",
  wake: "Delays t0 until the camera comes within a distance in meters or the graphic comes into view.",
  fx: "Adds companion ripple or dissolve cues tied to this graphic's anchor and timing.",
  seed: "Sets a repeatable seed for this item's visual variation.",
  treat: "Lists the item's treatments in place of those suggested by the theme.",
};

const micrometers = (v: number) => Math.round(v * 1e6) / 1e6; // keeps 1.01 + 0.01 from printing as 2.0100000000000002
const TITLE_CAP = 0.65;
const PAINT_GLYPHS = ["left", "right", "straight", "uturn"] satisfies NonNullable<PaintItem["glyphs"]>;

function measuredNumber(value: unknown, name: string, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} needs a finite measured ${field}`);
  return value;
}

function buildItem(kind: FromNoteKind, input: RecipeInput, fields: Record<string, unknown>): Built {
  measuredNumber(input.anchor?.u, input.name, "anchor.u");
  measuredNumber(input.anchor?.v, input.name, "anchor.v");
  measuredNumber(input.ground, input.name, "ground");
  const item: Record<string, unknown> = { kind, name: input.name, t0: input.t0 };
  if (input.design !== undefined) item.design = input.design;
  return { item: { ...item, ...fields, ...input.sized, ...input.set }, imports: [] };
}

function measuredLine(input: RecipeInput) {
  if (!input.line) throw new Error(`${input.name} needs measured line endpoints`);
  return input.line;
}

function buildOnStrip(kind: "route" | "paint", input: RecipeInput, fields: Record<string, unknown>): Built {
  const name = input.groundImport;
  if (!name) throw new Error(`${input.name} needs a groundImport from roadsurface`);
  const ground = { $import: name };
  const built = buildItem(kind, input, { ...fields, ground });
  if (built.item.ground === ground) built.imports.push({ name, path: `./generated/paint_${input.name}.json` });
  return built;
}

function lettering(input: RecipeInput) {
  if (!input.text?.some(line => line.trim())) throw new Error(`${input.name} needs text`);
  if (!input.faceToward) throw new Error(`${input.name} needs faceToward`);
  return { text: input.text, faceToward: input.faceToward };
}

/**
 * Where a piece's lettering is read from: gfx-add's measure on the walk (viewer.read: the farthest the camera is while the
 * piece is finished and wholly in frame, where the check judges its capitals), else the camera at the note's frame, from
 * `at`. Undefined without a camera (the review Library, a hand-made input).
 */
function readingOf(input: RecipeInput | undefined, at: UV): Reading | undefined {
  const viewer = input?.viewer;
  if (!viewer) return undefined;
  return { distance: viewer.read ?? Math.hypot(at.u - viewer.u, at.v - viewer.v), hFov: viewer.hFov, width: viewer.width ?? 1920 };
}
const needed = (reading: Reading) => readingCap(reading.distance, reading.hFov, reading.width);
const upCm = (v: number) => Math.ceil(v * 100 - 1e-6) / 100, downCm = (v: number) => Math.floor(v * 100 + 1e-6) / 100;
const listed = (warning: string | undefined) => warning === undefined ? [] : [warning];

/** The handedness given (gfx-add passes roomHand()). Without it the paint recipe stops, naming `hand`. */
function handOf(input: RecipeInput): 1 | -1 {
  const { hand } = input;
  if (hand === undefined) {
    throw new Error(`${input.name} needs the room's handedness: pass hand (1 or -1), roomHand() of src/gfxPlan.ts, as gfx-add does`);
  }
  if (hand !== 1 && hand !== -1) throw new Error(`${input.name} needs the room's handedness as 1 or -1, not ${JSON.stringify(hand)}`);
  return hand;
}

/** A board flips as the camera comes within this of it (ruling R3). */
const BOARD_WAKE = 6;
/**
 * Whether a board standing at `at` surely wakes: the walk's nearest approach to the pin plus the board's distance from
 * the pin (resolveGfx measures from the board) is within BOARD_WAKE. A wake that never happens would stop the film, so a
 * board pinned farther from the walk (across a platform or a plaza) flips at its t0 instead. Unmeasured, it wakes.
 */
function boardWakes(input: RecipeInput, at: UV) {
  return input.nearest === undefined || input.nearest + Math.hypot(at.u - input.anchor.u, at.v - input.anchor.v) <= BOARD_WAKE + 1e-9;
}

/** m: a hung board's, sign's or screen's bottom stays this far over the floor under it, where a walker passes beneath (review minor 10). */
const BOARD_HEADROOM = 2.1;
const lowLine = (bottom: number, fix: string) =>
  `hung here its bottom is ${bottom.toFixed(2)} m over the floor, under the ${BOARD_HEADROOM} m a walker passes beneath: ${fix}`;
/** m: a hung sign's top edge hangs this far under what it hangs from. */
const SIGN_HANG_DROP = 0.45;
const SIGN_DEFAULT_H = 0.6;
/** The capitals a sign wants where it is read (the default plate's without a camera). */
function signWanted(input: RecipeInput, at: UV) {
  const reading = readingOf(input, at);
  return reading ? signCapHeight(reading.distance, reading.hFov, reading.width) : SIGN_DEFAULT_H * SIGN_CAP_SHARE;
}
/** The level surface spanclear found is at the string's own height: a floor it lies on, or a ceiling it is pinned to. */
const liesOn = ({ from, to }: Pick<FestoonItem, "from" | "to">, floor: number) => Math.min(from.y, to.y) - floor < 0.3;
/** A hung sign's tallest plate that keeps its bottom 2.1 m over the floor (to the mm); Infinity unmeasured. */
function signRoom(input: RecipeInput | undefined) {
  if (!input || !Number.isFinite(input.underside) || !Number.isFinite(input.ground)) return Infinity;
  return Math.floor((input.underside! - SIGN_HANG_DROP - input.ground - BOARD_HEADROOM) * 1000 + 1e-6) / 1000;
}

function signFitCap(input: RecipeInput) {
  return Math.min(signWanted(input, input.anchor), Math.max(SIGN_DEFAULT_H, signRoom(input)) * SIGN_CAP_SHARE);
}

/** Save the physical size even when the entry leaves its default unwritten. Explicit settings already persist in set. */
function saveDimensions(defaults: Record<string, number | undefined>) {
  return (item: Record<string, unknown>, input: RecipeInput) => {
    const dimensions: Record<string, number> = {};
    for (const [field, fallback] of Object.entries(defaults)) {
      const value = item[field] ?? fallback;
      if (input.set?.[field] === undefined && typeof value === "number") dimensions[field] = value;
    }
    return Object.keys(dimensions).length ? dimensions : undefined;
  };
}
const savePlate = saveDimensions({ w: undefined, h: undefined });

/** Offer the current reading's fit only for dimensions that are still under the recipe's control. */
function readingFitWarning(input: RecipeInput, item: Record<string, unknown>, fit: Record<string, unknown>, reason?: string) {
  const edits: string[] = [];
  let significant = false;
  for (const [field, value] of Object.entries(fit)) {
    const kept = item[field] ?? input.sized?.[field];
    if (input.set?.[field] !== undefined || typeof value !== "number" || typeof kept !== "number" || kept === value) continue;
    if (Math.abs(value - kept) > Math.max(0.005, kept * 0.02)) significant = true;
    // Once any change is visible, include the whole fit (a blade's width and reach, for example).
    edits.push(`--set ${input.name}.${field}=${value}`);
  }
  if (!significant) return [];
  if (input.appliedFocusTiming) return ["The current reading would choose a different size. Kept the geometry used to verify the suggested focus window."];
  return [`Warning - kept the saved size. ${reason ?? "The current reading would choose a different size."} To apply it, use ${edits.join(" ")}`];
}

/** Run the same recipe at the new reading to get its suggested dimensions, including any unwritten defaults. */
function freshReadingWarning(recipe: Recipe, item: Record<string, unknown>, input?: RecipeInput) {
  if (!input?.rebuild || !input.sized || !input.viewer) return [];
  const fresh = { ...input, rebuild: false, sized: undefined };
  const fit = recipe.sized?.(recipe.build(fresh).item, fresh);
  if (!fit) return [];
  if (recipe.kind === "blade") {
    // Keep the near edge clear of the wall when the user has already set the other dimension.
    const { w, out } = input.set ?? {};
    if (typeof w === "number" && typeof fit.out === "number") fit.out = Math.max(fit.out, w + BLADE_CLEAR);
    if (typeof out === "number" && typeof fit.w === "number") fit.w = Math.min(fit.w, out - BLADE_CLEAR);
  }
  const reason = recipe.kind === "pylon" && (input.set?.lines !== undefined || input.set?.arrows !== undefined) && typeof fit.cap === "number"
    ? `The words now fit at ${fit.cap} m capitals.` : undefined;
  return readingFitWarning(input, item, fit, reason);
}

const hungOver = (item: BoardItem, input: RecipeInput | undefined) =>
  item.mount === "hang" && input && Number.isFinite(input.underside) && Number.isFinite(input.ground)
    ? input.underside! - BOARD_HANG_DROP - input.ground : undefined; // from its top edge down to the floor

/**
 * A board as large as it can grow from `item` (its own size): to capitals of 0.35 m, and hung, its bottom no lower than
 * 2.1 m over the floor (`headroom` when that is what stops it).
 */
function boardReach(item: BoardItem, input: RecipeInput | undefined) {
  const unit = { ...item, scale: 1 }, cap = boardCap(unit);
  const most = cap > 0 ? SIGN_MAX_CAP / cap : 1;
  const over = hungOver(item, input);
  const room = over === undefined ? Infinity : (over - BOARD_HEADROOM) / boardSpan(unit).h;
  return { cap, most: Math.min(BOARD_SCALE_RANGE[1], downCm(Math.min(most, room))), headroom: room < most };
}

function boardFitScale(item: BoardItem, input: RecipeInput | undefined, reading: Reading, shrinkHung: boolean) {
  const reach = boardReach(item, input);
  const grown = reach.cap > 0 ? Math.max(1, Math.min(reach.most, upCm(needed(reading) / reach.cap))) : 1;
  if (!shrinkHung || item.mount !== "hang" || !(reach.cap > 0)) return grown;
  const unitW = boardSpan(item, 1).w;
  if (unitW * grown <= BOARD_HUNG_W + 1e-9) return grown;
  const narrow = downCm(BOARD_HUNG_W / unitW);
  if (narrow >= BOARD_SCALE_RANGE[0] && reach.cap * narrow >= needed(reading) - 1e-9) return narrow;
  return grown;
}

/** m: a hung board wider than this warns (it stays as built): over a walk, it reads as a bar across the frame. */
const BOARD_HUNG_W = 3;
/** The line for a hung board wider than BOARD_HUNG_W, with the --set that narrows it: fewer columns where they still
 * hold its longest line, a smaller scale. */
function hungWidthLine(it: BoardItem): string[] {
  if (it.mount !== "hang") return [];
  const span = boardSpan(it), scale = it.scale ?? 1;
  if (span.w <= BOARD_HUNG_W + 1e-9) return [];
  const { design, cols } = boardGrid(it), d = BOARD_DIMS[design];
  const message = Array.isArray(it.message) ? it.message.filter(line => typeof line === "string") : [];
  const longest = Math.max(1, ...message.map(line => [...line].length));
  const need = Math.max(4, design === "splitFlap" ? longest : 6 * longest - 1);
  const fit = Math.floor((BOARD_HUNG_W / scale - 2 * d.margin) / d.px + 1e-6);
  const smaller = downCm(scale * BOARD_HUNG_W / span.w);
  const ways = [
    ...(fit >= need && fit < cols ? [`--set ${it.name}.cols=${fit}`] : []),
    ...(smaller >= BOARD_SCALE_RANGE[0] ? [`--set ${it.name}.scale=${smaller}`] : []),
    "fewer characters on its longest line",
  ];
  return [`hung, it is ${span.w.toFixed(2)} m wide, wider than the ${BOARD_HUNG_W} m a hung board keeps to: narrow it with ${ways.join(", or ")}`];
}

/** A board's grid where the user gave none: as many columns as its longest line needs (to 128), and a hung disc wall as many
 * rows as the drop under its hang holds to 2.1 m over the floor (to the 32 of its default; at least its lettering's, the
 * floor check stopping one that still reaches below the floor). Defaults stay unwritten. */
function fitBoardGrid(item: Record<string, unknown>, input: RecipeInput) {
  if (input.rebuild) return; // a saved board keeps its grid
  const it = item as unknown as BoardItem, { design } = boardGrid(it);
  const message = Array.isArray(it.message) ? it.message.filter(line => typeof line === "string") : [];
  const shape = /^\s*shape\s*:/i.test(message[0] ?? "");
  if (it.cols === undefined && !shape && message.length) {
    const longest = Math.max(...message.map(line => [...line].length));
    const need = design === "splitFlap" ? longest : 6 * longest - 1;
    if (need > BOARD_DEFAULTS[design].cols) item.cols = Math.min(128, need);
  }
  if (design === "discWall" && it.rows === undefined && it.mount === "hang" && Number.isFinite(input.underside)) {
    const d = BOARD_DIMS.discWall, most = BOARD_DEFAULTS.discWall.rows!;
    const drop = input.underside! - BOARD_HANG_DROP - input.ground - BOARD_HEADROOM - 2 * d.margin;
    const rows = Math.min(most, Math.max(shape ? 7 : 7 * Math.max(1, message.length), Math.floor(drop / d.py + 1e-6)));
    if (rows < most) item.rows = rows;
  }
}

/**
 * A band on two faces of a corner (the walls wallat fitted at its notes): how far its housing must move out to clear
 * them, from its pins or from the ends `band` it has now (the user's --set of from and to).
 */
function tickerTurn(input: RecipeInput, band?: { from: UV; to: UV }) {
  const { at, end, wall, endWall, faceToward } = input;
  if (!at || !end || !wall || !endWall || !faceToward) return undefined;
  const design = input.set?.design ?? input.design;
  try {
    return tickerCorner(band?.from ?? at, band?.to ?? end, wall, endWall, faceToward, typeof design === "string" ? design : undefined);
  } catch (error) {
    throw new Error(`${input.name}: ${(error as Error).message}`);
  }
}

// One entry per kind with a recipe; a kind without one yet is simply absent (its task adds the entry).
const recipes = {
  arrow: {
    kind: "arrow",
    fields: {
      at: "Places the hovering center at room coordinates u and v and world height y. A note puts it 1.3 m over the measured ground.",
      ground: "Sets the measured floor height under the arrow for its landing ripple.",
      target: "Points toward a room position, or follows the next waypoint with nextTurn.",
      size: "Sets the length in meters. Defaults to 1.2.",
      drop: "Sets the time in seconds from the start of the drop to landing. Defaults to 1.1.",
      bob: "Sets the vertical oscillation amplitude in meters after landing. Defaults to 0.04.",
    },
    measures: ["ground"],
    needsText: false,
    usesLine: false,
    selfLit: design => design === "lightTube",
    build: input => buildItem("arrow", input, {
      at: { ...input.anchor, y: input.ground + 1.3 },
      ground: input.ground,
      target: input.target ?? "nextTurn",
    }),
  },
  route: {
    kind: "route",
    fields: {
      design: "Chooses how the path appears. The original ribbon works in all engines.",
      step: "Sets the spacing between ground samples in meters.",
      h: "Gives the measured world ground heights from the starting point onward, one per sample.",
      ground: "Supplies the measured grid along the line (src/generated/paint_<piece>.json): gfx-add measures it with tools/roadsurface.py; rerun gfx-add for the note to measure it again. Fitted routes use this grid for heights and light, taking precedence over h/step.",
      s0: "Starts the ribbon this many meters along the line. Defaults to 0.",
      width: "Sets the ribbon width in meters. Defaults to 1.2.",
      arrowLen: "Sets the arrowhead length in meters, capped at half the line length. Defaults to 3.3.",
      arrowW: "Sets the arrowhead width in meters. Defaults to 3.4.",
      draw: "Sets the drawing time in seconds. Defaults to 2.1.",
      flow: "Sets the chevron speed in meters per second. Defaults to 1.6.",
      dot: "Sets the spacing between floor lights in meters for the lightPath design. Defaults to 0.9.",
      lane: "Sets the painted lane width in meters for the paintedLane design. Defaults to the width; a note's paintedLane gets 0.5.",
    },
    measures: ["ground", "roadsurface"],
    needsText: false,
    usesLine: true,
    selfLit: () => false,
    build(input) {
      const { from, to } = measuredLine(input);
      const design = input.set?.design ?? input.design;
      const built = buildOnStrip("route", input, { from, to, ...(design === "paintedLane" ? { lane: 0.5 } : {}) });
      const start = built.item.from as UV, end = built.item.to as UV;
      if (start.u === end.u && start.v === end.v) throw new Error(`${input.name} needs distinct route endpoints`);
      return built;
    },
  },
  paint: {
    kind: "paint",
    fields: {
      at: "Centers the inscription at this room point in meters. A note puts it halfway along the strip from the pin.",
      along: "Sets the left-to-right reading and pour direction as a room vector. A note turns the words across the strip to face its start: they read to the right of a walker going from the pin along it.",
      ground: "Supplies the parsed paint_<name>.json from roadsurface.py, including measured heights, light and cover cutouts.",
      lines: "Sets the words on each line in the film's heading font.",
      glyphs: "Adds a row of left, right, straight or U-turn arrows below the words.",
      cap: "Sets capital height in meters. The default is 1.6.",
      pour: "Sets the time in seconds for the pour to reach the far edge. The default is 3.6.",
    },
    measures: ["ground", "roadsurface"],
    needsText: false, // A row of glyphs can stand alone.
    usesLine: true,
    selfLit: design => design === "lightStrip",
    // The words run across the walk (gfx-add measures the floor as wide as they are) and their rows along the strip: rows
    // longer than the strip (a level change cuts it) run past its ends, off the floor measured for them. Say so, with
    // the capitals that fit. The piece stays as built.
    warn(item, input) {
      const line = input?.line;
      if (!line) return [];
      const strip = Math.hypot(line.to.u - line.from.u, line.to.v - line.from.v);
      const { cap, height } = paintSize(item as unknown as PaintItem);
      if (height <= strip + 1e-9) return [];
      const fits = downCm(cap * strip / height);
      const rows = ((item.lines as string[] | undefined)?.length ?? 0) + Number(!!(item.glyphs as string[] | undefined)?.length);
      return [`the lettering runs ${height.toFixed(2)} m along the walk, past the ends of its ${strip.toFixed(2)} m strip: `
        + `offer capitals of ${fits} m (--set ${item.name}.cap=${fits})${rows > 1 ? ", fewer lines" : ""} or a longer strip`];
    },
    build(input) {
      const { from, to } = measuredLine(input);
      const du = to.u - from.u, dv = to.v - from.v;
      const length = Math.hypot(du, dv);
      if (!(length > 0)) throw new Error(`${input.name} needs distinct line endpoints for paint direction`);
      // The walker comes from the pin along d: the words read to their right (hand * perp(d), perp(p) = (-p.v, p.u)), so
      // in paintLayout the foot of the letters is toward the walker (-d) and their top, where `straight` points, ahead.
      const hand = handOf(input), d = { u: du / length, v: dv / length };
      const built = buildOnStrip("paint", input, {
        at: { u: (from.u + to.u) / 2, v: (from.v + to.v) / 2 },
        along: { u: -hand * d.v + 0, v: hand * d.u + 0 }, // + 0: no -0
        ...(input.text && { lines: input.text }),
        ...(input.glyphs && { glyphs: input.glyphs }),
      });
      const { glyphs, lines } = built.item;
      if (glyphs !== undefined && (!Array.isArray(glyphs) || glyphs.some(g => !PAINT_GLYPHS.includes(g)))) {
        throw new Error(`${input.name} needs glyphs from ${PAINT_GLYPHS.join(", ")}`);
      }
      if (lines !== undefined && (!Array.isArray(lines) || lines.some(line => typeof line !== "string"))) {
        throw new Error(`${input.name} needs an array of text lines`);
      }
      if (!lines?.some(line => line.trim())) {
        if (!glyphs?.length) throw new Error(`${input.name} needs text or glyphs`);
        delete built.item.lines;
      }
      return built;
    },
  },
  dimension: {
    kind: "dimension",
    fields: {
      at: "Places the pole at this room position in meters.",
      ground: "Sets the measured world height at the foot of the pole.",
      top: "Sets the measured world height at the top of the pole.",
      caption: "Names the measurement on the plate.",
      feet: "Adds the value in feet.",
      plate: "Sets the center height above ground (y), width (w), and height (h) in meters. The default uses H, the height in meters found by subtracting ground from top.",
    },
    measures: ["ground", "underside"],
    needsText: true,
    usesLine: false,
    selfLit: () => false,
    build(input) {
      const { text, faceToward } = lettering(input);
      const top = measuredNumber(input.underside, input.name, "underside");
      return buildItem("dimension", input, {
        at: input.anchor, faceToward, ground: input.ground, top, caption: text.join(" "),
      });
    },
  },
  title: {
    kind: "title",
    fields: {
      at: "Centers the lettering at this room position in meters.",
      base: "Sets the measured world height of the ground under the letters.",
      lines: "Sets one string per line of lettering.",
      cap: `Sets the capital letter height in meters. Defaults to ${TITLE_CAP}.`,
      gap: "Sets the vertical gap between lines in meters.",
    },
    measures: ["ground"],
    needsText: true,
    usesLine: false,
    selfLit: () => false,
    build(input) {
      const { text, faceToward } = lettering(input);
      return buildItem("title", input, { at: input.anchor, faceToward, base: input.ground, lines: text, cap: TITLE_CAP });
    },
  },
  sign: {
    kind: "sign",
    fields: {
      at: "Places the middle of the plate's top edge at room coordinates u and v and world height y.",
      hangTo: "Sets the measured world height of the overhead surface in meters.",
      w: "Sets the plate width in meters. A note sizes it to the words.",
      h: "Sets the plate height in meters. A note sizes it to the words.",
      text: "Sets the words on the sign.",
      color: "Sets the lightbox lamp color as #rrggbb.",
      rods: "Hangs the sign on two rods or two chains. Enamel defaults to chains, other designs to rods.",
    },
    measures: ["ground", "underside"],
    needsText: true,
    usesLine: false,
    reads: true,
    selfLit: design => design === "lightbox",
    sized: savePlate,
    warn(item, input) {
      const reading = readingOf(input, item.at as UV);
      const h = reading && upCm(needed(reading) / SIGN_CAP_SHARE);
      // hung lower than a walker passes beneath at its own size (or the user's): it stays, and says so
      const plate = item.h as number, top = (item.at as P3).y;
      const bottom = input && Number.isFinite(input.ground) ? top - plate - input.ground : undefined;
      const low = bottom !== undefined && bottom < BOARD_HEADROOM - 1e-9 ? [lowLine(bottom, "pin it under something higher")] : [];
      const room = signRoom(input), headroom = room * SIGN_CAP_SHARE < SIGN_MAX_CAP && plate >= room - 1e-9;
      const fit = input?.rebuild && input.sized && input.text && reading
        ? readingFitWarning(input, item, signSize(input.text.join(" "), signFitCap(input))) : [];
      if (fit.length) return [...low, ...fit];
      return [...low, ...listed(readWarning(plate * SIGN_CAP_SHARE, reading, headroom
        ? `hung here, any larger it would hang lower than ${BOARD_HEADROOM} m over the floor` : `a sign's capitals are ${SIGN_MAX_CAP} m at most`,
        headroom ? "pin it under something higher" : `set a taller plate with --set ${item.name}.h=${h}`))];
    },
    build(input) {
      const u = measuredNumber(input.anchor?.u, input.name, "anchor.u");
      const v = measuredNumber(input.anchor?.v, input.name, "anchor.v");
      if (typeof input.underside !== "number" || !Number.isFinite(input.underside)) {
        throw new Error(noHangAt({ u, v }, false));
      }
      const { text, faceToward } = lettering(input);
      const words = text.join(" ");
      // Capitals tall enough to read (24 px at 1080p) from where it is read, when the camera is known, and its bottom no
      // lower than 2.1 m over the floor (the default plate stays, and warns, where even that hangs lower).
      // Older saves with only h derive the matching width from it. Without saved sizes a rebuild uses the old fit.
      const kept = typeof input.sized?.h === "number" ? input.sized.h * SIGN_CAP_SHARE : undefined;
      const size = signSize(words, kept ?? (input.rebuild ? signWanted(input, { u, v }) : signFitCap(input)));
      return buildItem("sign", input, {
        at: { ...input.anchor, y: micrometers(input.underside - SIGN_HANG_DROP) }, faceToward, ...size, text: words,
        hangTo: input.underside,
      });
    },
  },
  label: {
    kind: "label",
    fields: {
      at: "Places the middle of the plate at room coordinates u and v and world height y.",
      anchor: "Sets the point on the real object a callout or rod-mounted plate points at.",
      attach: "Sets the rod attachment as a fraction of the plate width from the left.",
      post: "Stands the plate on a post from this ground height instead of an anchor. A placard needs one.",
      w: "Sets the plate width in meters. A note sizes it to the words.",
      h: "Sets the plate height in meters. A note sizes it to the words.",
      text: "Sets the first line of words.",
      sub: "Sets a second, smaller line.",
    },
    measures: ["ground"],
    needsText: true,
    usesLine: false,
    reads: true,
    selfLit: design => design === "callout",
    sized: savePlate,
    warn(item, input) {
      const it = item as unknown as { name: string; text: string; sub?: string; design?: string; h: number; at: UV };
      const reading = readingOf(input, it.at), share = labelCapShare(!!it.sub);
      const { needW } = labelSize(it.text, it.sub, it.design, it.h * share);
      const most = labelMaxW(it.design);
      const fit = freshReadingWarning(RECIPES.label, item, input);
      return [
        ...(fit.length ? fit : listed(readWarning(it.h * share, reading, `a label's capitals are ${SIGN_MAX_CAP} m at most`,
          reading && `set a taller plate with --set ${it.name}.h=${upCm(needed(reading) / share)}`))),
        ...(needW > most + 1e-9 ? [`the words need a plate ${needW.toFixed(2)} m wide, and a ${it.design === "placard" ? "placard" : "label"} is ${most} m `
          + "wide at most: the lettering comes out smaller than its plate; shorten them"] : []),
      ];
    },
    build(input) {
      const { at } = input;
      if (!at || ![at.u, at.v, at.y].every(Number.isFinite)) {
        throw new Error(`${input.name} needs the note's clicked point: pin the note on the object itself`);
      }
      const { text, faceToward } = lettering(input);
      if (text.length > 2) throw new Error(`${input.name} takes one or two lines of text, not ${text.length}`);
      const design = input.set?.design ?? input.design;
      const post = input.post === true || design === "placard";
      const wantsPost = post || (input.set?.post !== undefined && input.set.post !== false);
      if (input.groundUnmeasured && wantsPost) {
        throw new Error(`${input.name} has no measured ground (it was saved without a post): rerun its note with --design placard or --post, or pass --ground <m>`);
      }
      // The plate sits 0.5 m from the pin toward where the walker stands, and a quarter meter above it.
      const du = faceToward.u - at.u, dv = faceToward.v - at.v, away = Math.hypot(du, dv) || 1;
      const [first, second] = text;
      const plate = { u: at.u + 0.5 * du / away, v: at.v + 0.5 * dv / away };
      // Capitals tall enough to read (24 px at 1080p) from where it is read, when the camera is known.
      const reading = readingOf(input, plate);
      const { w, h } = labelSize(first, second?.trim() ? second : undefined, typeof design === "string" ? design : undefined,
        reading && needed(reading));
      return buildItem("label", input, {
        at: { ...plate, y: post ? input.ground + 1.1 : at.y + 0.25 },
        faceToward, w, h, text: first,
        ...(second?.trim() ? { sub: second } : {}),
        ...(post ? { post: { floor: input.ground } } : { anchor: at }),
      });
    },
  },
  neon: {
    kind: "neon",
    fields: {
      at: "Places the piece's back center on the wall at room coordinates u and v and world height y. A note puts it 0.01 m off the wall's visible front, at the pinned height.",
      normal: "Sets the horizontal direction out of the wall as a room vector. A note takes it from the measured wall.",
      text: "Sets one line of words (ASCII letters, digits and punctuation) in single-stroke tube letters. Give text or a shape.",
      shape: "Draws arrowLeft, arrowRight, arrowUp, heart or star instead of words.",
      color: "Sets the tubes' glow as #rrggbb. Glass tubes default to pink, bare tubes to red-orange and LED flex to blue.",
      cap: "Sets the capital height in meters, or a shape's breadth. Defaults to 0.35.",
      chase: "Sets seconds per cycle for the tubes to light one after another. Arrows default to 1.2; words stay lit without it.",
    },
    measures: ["wall"],
    needsText: false, // A shape (--glyph) can stand alone.
    usesLine: false,
    selfLit: design => design === undefined || (NEON_DESIGN_IDS as readonly string[]).includes(design),
    wallSpan(item) {
      const span = neonSpan(item as unknown as NeonItem);
      return { w: span.w, top: (item.at as P3).y + span.h / 2 };
    },
    build(input) {
      const { wall } = input;
      if (!wall) throw new Error(`${input.name} needs the wall at its point: pin a note on the wall itself`);
      const words = input.text?.map(line => line.trim()).filter(Boolean).join(" ");
      const shape = input.glyphs?.[0];
      if (!words && !shape) throw new Error(`${input.name} needs text or a shape (--text, or --glyph ${NEON_SHAPES.join("|")})`);
      if (words && shape) throw new Error(`${input.name} takes text or a shape, not both`);
      if (input.glyphs && input.glyphs.length > 1) throw new Error(`${input.name} takes one shape`);
      if (shape && !(NEON_SHAPES as readonly string[]).includes(shape)) {
        throw new Error(`${input.name} needs a shape from ${NEON_SHAPES.join(", ")}`);
      }
      const { normal } = wall;
      return buildItem("neon", input, {
        at: { u: micrometers(wall.at.u + NEON_STANDOFF * normal.u), v: micrometers(wall.at.v + NEON_STANDOFF * normal.v), y: wall.at.y }, normal,
        ...(words ? { text: words } : { shape }),
      });
    },
  },
  blade: {
    kind: "blade",
    fields: {
      at: "Places the bracket plate's back center on the wall at room coordinates u and v, and the middle of the sign at world height y. A note puts it 0.01 m off the wall's visible front, at the pinned height.",
      normal: "Sets the horizontal direction out of the wall as a room vector. A note takes it from the measured wall.",
      text: "Sets the first line of words, on both faces of the sign.",
      sub: "Sets a second, smaller line.",
      out: `Sets how far the sign's far edge stands from the wall in meters. Defaults to ${BLADE_OUT}. A note makes it wider when the words need a wider sign.`,
      w: `Sets the sign's width, out from the wall, in meters. Defaults to ${BLADE_W}. A note makes it wider so the words read from where it was pinned.`,
      h: `Sets the sign's height, with what it hangs by, in meters. Defaults to ${BLADE_H}. A note makes it taller so the words read from where it was pinned.`,
      color: "Sets the lightbox lamp color as #rrggbb.",
      swing: "Sets how far a wrought-iron frame sways about its bar in degrees. Defaults to 3.",
    },
    measures: ["wall"],
    needsText: true,
    usesLine: false,
    selfLit: design => design === "lightbox" || design === "edgeLit",
    // The sign stands square to the wall, so it needs only its bracket plate of the wall's width.
    wallSpan(item) {
      return { w: BLADE_PLATE_W, top: (item.at as P3).y + bladeDefaults(item as Pick<BladeItem, "h">).h / 2 };
    },
    reads: true,
    warn(item, input) {
      const it = item as unknown as BladeItem, { w, h, out } = bladeDefaults(it);
      const warnings: string[] = [];
      if (w > BLADE_W || h > BLADE_H) {
        warnings.push(`the blade is ${w} x ${h} m, out to ${out} m (defaults ${BLADE_W} x ${BLADE_H}, out to ${BLADE_OUT} m)`);
      }
      const fit = freshReadingWarning(RECIPES.blade, item, input);
      if (fit.length) return [...warnings, ...fit];
      const letters = bladeLettering(it, (BLADE_DESIGN_IDS as readonly string[]).includes(it.design ?? "") ? it.design as BladeDesign : "enamelShop");
      const short = readWarning(letters.cap, readingOf(input, it.at), `a blade is ${BLADE_MAX_W} m wide at most (${BLADE_MAX_H} m tall, capitals of ${SIGN_MAX_CAP} m)`,
        letters.limited ? `shorten the words or set a wider sign with --set ${it.name}.w=<m>` : `set a taller sign with --set ${it.name}.h=<m>`);
      if (short) warnings.push(short);
      else if (letters.limited && letters.cap < signCapHeight(0, 70) - 1e-6) { // narrower than the width of the widest blade can carry
        warnings.push(`the words are too long for a blade: the lettering is ${(letters.cap * 100).toFixed(0)} cm high on a sign ${w} m wide; shorten them or set a wider sign with --set ${it.name}.w=<m>`);
      }
      return warnings;
    },
    sized: saveDimensions({ w: BLADE_W, h: BLADE_H, out: BLADE_OUT }),
    build(input) {
      const { wall } = input;
      if (!wall) throw new Error(`${input.name} needs the wall at its point: pin a note on the wall itself`);
      const lines = (input.text ?? []).map(line => line.trim()).filter(Boolean);
      if (!lines.length) throw new Error(`${input.name} needs text`);
      if (lines.length > 2) throw new Error(`${input.name} takes one or two lines of text, not ${lines.length}`);
      const [text, sub] = lines;
      const design = input.set?.design ?? input.design;
      const id = (BLADE_DESIGN_IDS as readonly unknown[]).includes(design) ? design as BladeDesign : "enamelShop";
      // Capitals tall enough to read (24 px at 1080p) from where it is read, as a sign's are.
      const reading = readingOf(input, wall.at);
      const size = bladeSize(text, sub, reading ? signCapHeight(reading.distance, reading.hFov, reading.width) : signCapHeight(0, 70), id);
      const { normal } = wall;
      return buildItem("blade", input, {
        at: { u: micrometers(wall.at.u + BLADE_STANDOFF * normal.u), v: micrometers(wall.at.v + BLADE_STANDOFF * normal.v), y: wall.at.y }, normal,
        text, ...(sub !== undefined && { sub }),
        ...(size.out > BLADE_OUT && { out: size.out }), ...(size.w > BLADE_W && { w: size.w }), ...(size.h > BLADE_H && { h: size.h }),
      });
    },
  },
  pylon: {
    kind: "pylon",
    fields: {
      at: "Stands the pylon's foot at room coordinates u and v. A note takes the point it is pinned at.",
      ground: "Sets the measured world height of the ground at its foot.",
      faceToward: "Turns the panels toward this room point. A note takes where the walker stood.",
      color: "Sets the digital screen light color as #rrggbb.",
      lines: "Sets the words, a row each, in the film's heading font.",
      arrows: "Gives each line left, right, up or none, in order. A line past the end of the list has none.",
      h: "Sets the height in meters. Defaults to 2.4.",
      cap: "Sets the capital height in meters. A note sizes it to read from where the pylon is read: 24 px on a 1080p frame, 0.18 to 0.35 m. Defaults to 0.18.",
    },
    measures: ["ground"],
    needsText: true,
    usesLine: false,
    selfLit: design => design === "digital",
    reads: true,
    sized: saveDimensions({ cap: PYLON_CAP_DEFAULT }),
    warn(item, input) {
      const reading = readingOf(input, item.at as UV);
      const problems = pylonProblems(item as unknown as PylonItem);
      const fit = freshReadingWarning(RECIPES.pylon, item, input);
      if (fit.length) return [...problems, ...fit];
      return [...problems,
        ...listed(readWarning((item.cap as number | undefined) ?? PYLON_CAP_DEFAULT, reading, `a pylon's capitals are ${SIGN_MAX_CAP} m at most`,
          reading && `set taller ones with --set ${item.name}.cap=${Math.min(0.6, upCm(needed(reading)))}`))];
    },
    build(input) {
      const { text, faceToward } = lettering(input);
      const arrows = input.glyphs ?? [];
      if (text.length > PYLON_MAX_LINES) throw new Error(`${input.name} takes at most ${PYLON_MAX_LINES} lines, not ${text.length}`);
      if (arrows.length > text.length) throw new Error(`${input.name} has ${arrows.length} arrows for ${text.length} lines: give each line at most one`);
      for (const arrow of arrows) {
        if (!(PYLON_ARROWS as readonly string[]).includes(arrow)) {
          throw new Error(`${input.name} needs arrows from ${PYLON_ARROWS.join(", ")}, not ${JSON.stringify(arrow)}`);
        }
      }
      // A blank line is dropped with its arrow.
      const kept = text.map((line, i) => ({ line: line.trim(), arrow: arrows[i] })).filter(row => row.line);
      const reading = readingOf(input, input.anchor);
      const lines = kept.map(row => row.line);
      const keptArrows = arrows.length ? kept.flatMap(row => row.arrow === undefined ? [] : [row.arrow]) : undefined;
      let cap = reading ? signCapHeight(reading.distance, reading.hFov, reading.width) : undefined;
      // On the first write, if the words do not fit at 0.18 m capitals, shrink down to 24 px where read (never under 0.10 m).
      if (reading && cap !== undefined && !input.rebuild && input.sized?.cap === undefined && input.set?.cap === undefined) {
        const draftLines = Array.isArray(input.set?.lines) && input.set.lines.length > 0
          && input.set.lines.every((l): l is string => typeof l === "string" && l.trim().length > 0)
          ? input.set.lines : lines;
        const hasSetArrows = input.set !== undefined && "arrows" in input.set;
        const draftArrows = !hasSetArrows ? keptArrows
          : Array.isArray(input.set?.arrows) && input.set.arrows.every(a => (PYLON_ARROWS as readonly unknown[]).includes(a))
            ? (input.set.arrows as PylonItem["arrows"]) : undefined;
        const draft = {
          kind: "pylon" as const, name: input.name, t0: input.t0,
          design: (input.set?.design ?? input.design) as PylonItem["design"],
          h: typeof input.set?.h === "number" ? input.set.h : undefined,
          at: input.anchor, ground: input.ground, faceToward, lines: draftLines,
          ...(draftArrows ? { arrows: draftArrows as PylonItem["arrows"] } : {}),
          cap,
        };
        if (pylonProblems(draft).length) {
          const fit = Math.floor(Math.min(cap, pylonMaxFitCap(draft)) * 1000 + 1e-9) / 1000;
          const minCap = Math.max(PYLON_CAP_MIN_FIT, needed(reading));
          if (fit >= minCap - 1e-9 && pylonProblems({ ...draft, cap: fit }).length === 0) cap = fit;
        }
      }
      return buildItem("pylon", input, {
        at: input.anchor, ground: input.ground, faceToward, lines,
        ...(keptArrows ? { arrows: keptArrows } : {}),
        ...(cap === undefined ? {} : { cap }),
      });
    },
  },
  marquee: {
    kind: "marquee",
    fields: {
      at: "Places the piece's back center on the wall at room coordinates u and v and world height y. A note puts it 0.01 m off the wall's visible front, at the pinned height.",
      normal: "Sets the horizontal direction out of the wall as a room vector. A note takes it from the measured wall.",
      text: "Sets one line of words (ASCII letters, digits and punctuation) in bulb letters. Capitals and figures read best.",
      cap: "Sets the capital height in meters. Defaults to 0.6. A note makes them taller when they need it to read from where the marquee is read (24 px at 1080p), to 2 m at most, and warns past that.",
      chase: "Sets how many bulbs a second the chase moves once the letters are on. Defaults to 6.",
      bulbColor: "Sets every bulb's glow as #rrggbb. Defaults to warm white; carnival bulbs default to a palette of red, amber, green and blue.",
    },
    measures: ["wall"],
    needsText: true,
    usesLine: false,
    selfLit: design => design === undefined || (MARQUEE_DESIGN_IDS as readonly string[]).includes(design), // every design lights the scan
    wallSpan(item) {
      const span = marqueeSpan(item as unknown as MarqueeItem);
      return { w: span.w, top: (item.at as P3).y + span.h / 2 };
    },
    reads: true,
    sized: saveDimensions({ cap: MARQUEE_CAP_DEFAULT }),
    warn(item, input) {
      const reading = readingOf(input, item.at as P3);
      if (!reading) return [];
      const fit = freshReadingWarning(RECIPES.marquee, item, input);
      if (fit.length) return fit;
      const cap = (item.cap as number | undefined) ?? MARQUEE_CAP_DEFAULT;
      // at its largest it can only be nearer; smaller than it reads (the user's --set), the height that reads
      if (cap >= MARQUEE_CAP_MAX - 1e-9) return listed(readWarning(cap, reading, `a marquee's capitals are ${MARQUEE_CAP_MAX} m at most`));
      return listed(marqueeCapWarning(item as unknown as MarqueeItem, reading.distance, reading.hFov));
    },
    build(input) {
      const { wall } = input;
      if (!wall) throw new Error(`${input.name} needs the wall at its point: pin a note on the wall itself`);
      const words = input.text?.map(line => line.trim()).filter(Boolean).join(" ");
      if (!words) throw new Error(`${input.name} needs text (--text "<words>")`);
      const { normal } = wall;
      // Bulb letters 0.6 m tall, or taller to read (24 px at 1080p) from where it is read, to 2 m at most.
      const reading = readingOf(input, wall.at), need = reading ? needed(reading) : 0;
      return buildItem("marquee", input, {
        at: { u: micrometers(wall.at.u + MARQUEE_STANDOFF * normal.u), v: micrometers(wall.at.v + MARQUEE_STANDOFF * normal.v), y: wall.at.y }, normal,
        text: words, ...(need > MARQUEE_CAP_DEFAULT && { cap: Math.min(MARQUEE_CAP_MAX, upCm(need)) }),
      });
    },
  },
  ticker: {
    kind: "ticker",
    fields: {
      from: "Sets one end of the band: the first note's point in room coordinates u and v.",
      to: "Sets the other end: the second note's point.",
      y: "Sets the world height of the center of the LEDs in meters. A note gives the mean of the two points' heights.",
      message: "Sets the scrolling text. Use {X} for a marked character, * for a separator and {#rrggbb} to color what follows until the next mark.",
      label: "Sets the fixed block of words at the left end of a newsCrawl. A note takes it from the first of two --text lines.",
      bullets: "Sets background (bg) and letter (fg) hex colors for each marked character.",
      color: "Sets the main LED color in hex. A newsCrawl defaults to white.",
      pitch: "Sets the distance between LEDs in meters.",
      rows: "Sets the height in LED rows. Use at least seven, or nine for discs.",
      module: "Sets the number of columns in each power-on section.",
      scroll: "Sets the scrolling speed in LED columns per second.",
      rods: "Set toY to the world height where the rods attach. Set every to the spacing between rods in meters. A note takes the overhead surface at the middle, when within 1.5 m above.",
    },
    measures: ["midspan", "ends"],
    needsText: true,
    usesLine: false,
    usesEnd: true,
    selfLit: design => design === "fullColor" || design === "newsCrawl",
    // Ruling R23: a band pinned on two faces of a corner stays at its pins; this says it cuts into the corner and gives
    // the --set of both ends that moves it out along the faces' bisector until its housing clears each face by 0.08 m.
    warn(item, input) {
      const from = item.from as UV, to = item.to as UV;
      const turn = input && tickerTurn(input, { from, to });
      const moved = (p: UV) => JSON.stringify({ u: micrometers(p.u + turn!.shift.u), v: micrometers(p.v + turn!.shift.v) });
      return [
        ...(turn && turn.by > 0.0005 ? [`the two notes are on faces ${Math.round(turn.angle)} degrees apart (a corner): the band's `
          + `housing cuts into the corner or comes within ${TICKER_CLEAR} m of a face. To clear both faces by ${TICKER_CLEAR} m, move it `
          + `${turn.by.toFixed(2)} m out: --set '${item.name}.from=${moved(from)}' --set '${item.name}.to=${moved(to)}'. `
          + "Or pin both notes on one face"] : []),
        ...(item.rods ? [] : ["nothing within 1.5 m above the middle of the band to hang it from: it floats at the pins. "
          + "Pin both notes under a beam, or hang it yourself with --set <name>.rods={\"toY\":<height>,\"every\":2}"]),
      ];
    },
    build(input) {
      const { at, end } = input;
      const point = (p: P3 | undefined, which: string): P3 => {
        if (!p || ![p.u, p.v, p.y].every(Number.isFinite)) {
          throw new Error(`${input.name} needs ${which} note's clicked point: pin it on the structure the band runs along`);
        }
        return p;
      };
      const a = point(at, "the first"), b = point(end, "the second");
      const run = Math.hypot(b.u - a.u, b.v - a.v);
      if (!(run >= 1 - 1e-9)) throw new Error(`the two notes are ${run.toFixed(2)} m apart: a ticker needs at least 1 m between them`);
      const rise = Math.abs(b.y - a.y);
      if (rise > 0.3 + 1e-9) throw new Error(`the two notes differ by ${rise.toFixed(2)} m in height (limit 0.3 m): pin both on the same run`);
      if (!input.text?.some(line => line.trim())) throw new Error(`${input.name} needs text`);
      if (!input.faceToward) throw new Error(`${input.name} needs faceToward`);
      const design = input.set?.design ?? input.design;
      const news = design === "newsCrawl";
      // A newsCrawl with two or more lines takes the first as its fixed label.
      const lines = input.text.map(line => line.trim()).filter(Boolean);
      const label = news && lines.length > 1 ? lines.shift() : undefined;
      const message = lines.join(" * ") + " * ";
      const problem = tickerMessageProblem(message) ?? (label === undefined ? undefined : tickerMessageProblem(label));
      if (problem) throw new Error(`${input.name}: ${problem}`);
      const y = (a.y + b.y) / 2;
      // Pinned on two faces of a corner it stays at the pins (ruling R23; warn offers the move); faces turned away stop here.
      tickerTurn(input);
      // Rods need a hand's width of reach above the housing's top.
      const [pitch, rows] = news ? [0.05, 9] : [0.055, 11];
      const reach = input.underside !== undefined && Number.isFinite(input.underside) ? input.underside : undefined;
      const rods = reach !== undefined && reach > y && reach - y <= 1.5 && reach - (y + tickerTopAbove(typeof design === "string" ? design : undefined, rows, pitch)) >= 0.1
        ? { toY: reach, every: 2 } : undefined;
      const item = { kind: "ticker", name: input.name, t0: input.t0, ...(input.design !== undefined && { design: input.design }),
        faceToward: input.faceToward, from: { u: a.u, v: a.v }, to: { u: b.u, v: b.v }, y, message,
        ...(label !== undefined && { label }), ...(news && { pitch, rows }), ...(rods && { rods }), ...input.set };
      return { item, imports: [] };
    },
  },
  board: {
    kind: "board",
    fields: {
      at: "Places a wall board's back center on the wall, or a hung board's top edge middle, at room coordinates u and v and world height y. A note puts a wall board 0.01 m off the wall's visible front at the pinned height, and a hung one 0.45 m under what it hangs from.",
      mount: "Chooses wall or hang. A note puts the board on the wall when wallat accepts the click as one, and otherwise hangs it from the click overhead or an underside within 6 m above the ground.",
      normal: "Sets the horizontal direction out of the wall as a room vector. A note takes it from the measured wall.",
      hangTo: "Sets the measured world height of the overhead surface in meters. A hung board hangs on rods from it.",
      faceToward: "Turns a hung board to face this room point, where the walker stands.",
      message: "Sets one string per line; a dot board's lines are seven dot rows each, and a message too long for the columns stops the film. On a dot board, \"shape: heart\" (or star, ring, diamond, arrow) draws a shape.",
      cols: "Sets dots across, or characters across a split-flap board. Defaults to 56, 20 or 64 by design; a note widens it to fit the longest line.",
      rows: "Sets dot rows, or lines of a split-flap board. Defaults to 14 or 32 by design; a split-flap board has a row for each line, and a note gives a hung disc wall the rows that keep it 2.1 m over the floor.",
      scale: "Grows the whole board, cells and housing, by this factor (0.25 to 8; default 1). A note sizes it so the capitals read from where the board is read, to capitals of 0.35 m at most and, hung, a bottom 2.1 m over the floor.",
    },
    measures: ["wall", "underside"], // gfx-add measures one or the other, by the mount
    needsText: true,
    usesLine: false,
    reads: true,
    selfLit: () => false, // no design is lit from within: the scan's light falls on it
    sized(item, input) {
      const fixed = {
        ...(input.set?.scale === undefined && { scale: item.scale ?? 1 }),
        ...(item.cols !== undefined && input.set?.cols === undefined && { cols: item.cols }),
        ...(item.rows !== undefined && input.set?.rows === undefined && item.design === "discWall" && { rows: item.rows }),
      };
      return Object.keys(fixed).length ? fixed : undefined;
    },
    warn(item, input) {
      const it = item as unknown as BoardItem, reach = boardReach(it, input), reading = readingOf(input, it.at);
      const larger = reading && reach.cap > 0 ? Math.min(BOARD_SCALE_RANGE[1], upCm(needed(reading) / reach.cap)) : undefined;
      const flipsAtT0 = input && it.wake === undefined && !boardWakes(input, it.at)
        ? [`after t0 the walk comes no nearer than ${input.nearest!.toFixed(2)} m to the pin, so a ${BOARD_WAKE} m wake might never happen: it flips at t0 (${it.t0} s)`]
        : [];
      // hung lower than a walker passes beneath at its own size (or the user's scale): it stays, and says so
      const over = hungOver(it, input), bottom = over === undefined ? undefined : over - boardSpan(it).h;
      const low = bottom !== undefined && bottom < BOARD_HEADROOM - 1e-9
        ? [`hung here its bottom is ${bottom.toFixed(2)} m over the floor, under the ${BOARD_HEADROOM} m a walker passes beneath: `
          + "pin it under something higher, or use --mount wall"] : [];
      const fit = input?.rebuild && input.sized?.scale !== undefined && reading
        ? readingFitWarning(input, item, { scale: boardFitScale(it, input, reading, true) }) : [];
      const warnings = [...flipsAtT0, ...low, ...hungWidthLine(it)];
      if (fit.length) return [...warnings, ...fit];
      return [...warnings, ...listed(readWarning(boardCap(it), reading, reach.headroom
        ? `hung here, any larger it would hang lower than ${BOARD_HEADROOM} m over the floor` : `a board's capitals are ${SIGN_MAX_CAP} m at most`,
        reach.headroom ? "pin it under something higher, or use --mount wall"
        : larger ? `make it larger with --set ${it.name}.scale=${larger}` : undefined))];
    },
    wallSpan(item) {
      const span = boardSpan(item as unknown as BoardItem);
      return { w: span.w, top: (item.at as P3).y + span.h / 2 };
    },
    build(input) {
      if (!input.text?.some(line => line.trim())) throw new Error(`${input.name} needs text (--text "<line>", once for each line)`);
      // --set <name>.mount= takes "wall" or "hang", but a saved board has only its own mount's measurement (the wall, or
      // what it hangs from), so the other stops below on the one it lacks: rerun its note with --mount to change it.
      const mount = input.set?.mount ?? input.mount ?? (input.wall ? "wall" : "hang");
      // It flips as the camera comes within 6 m (ruling R3), when the walk surely does.
      const common = (at: UV) => ({ message: input.text, ...(boardWakes(input, at) && { wake: { within: BOARD_WAKE } }) });
      let built: Built;
      if (mount === "wall") {
        const { wall } = input;
        if (!wall) throw new Error(`${input.name} needs the wall at its point: pin a note on the wall itself`);
        const { normal } = wall;
        const at = { u: micrometers(wall.at.u + BOARD_STANDOFF * normal.u), v: micrometers(wall.at.v + BOARD_STANDOFF * normal.v), y: wall.at.y };
        built = buildItem("board", input, { at, mount, normal, ...common(at) });
        fitBoardGrid(built.item, input);
      } else {
        const u = measuredNumber(input.anchor?.u, input.name, "anchor.u");
        const v = measuredNumber(input.anchor?.v, input.name, "anchor.v");
        if (typeof input.underside !== "number" || !Number.isFinite(input.underside)) {
          throw new Error(noHangAt({ u, v }, true));
        }
        if (!input.faceToward) throw new Error(`${input.name} needs faceToward`);
        const at = { ...input.anchor, y: micrometers(input.underside - BOARD_HANG_DROP) };
        built = buildItem("board", input, { at, mount, hangTo: input.underside, faceToward: input.faceToward, ...common(at) });
        fitBoardGrid(built.item, input);
        const { h } = boardSpan(built.item as unknown as BoardItem);
        const bottom = input.underside - BOARD_HANG_DROP - h;
        if (bottom < input.ground) {
          throw new Error(`${input.name} would hang down to ${bottom.toFixed(2)} m, below the floor (${input.ground.toFixed(2)} m): `
            + "use --mount wall, fewer rows (--set <name>.rows=N) or a higher spot");
        }
      }
      boardCheck(built.item as unknown as BoardItem); // a message too long for the columns stops here, naming the board and the limit
      // Cells large enough to read (24 px at 1080p) from where it is read: capitals of 0.35 m at most, and hung, its bottom
      // 2.1 m over the floor (and on the first write, at most 3 m wide when capitals there still reach 24 px).
      const reading = readingOf(input, built.item.at as UV);
      if (reading && built.item.scale === undefined) {
        const scale = boardFitScale(built.item as unknown as BoardItem, input, reading, !input.rebuild && input.sized?.scale === undefined);
        if (scale !== 1) built.item.scale = scale;
      }
      return built;
    },
  },
  screen: {
    kind: "screen",
    fields: {
      at: "Places a wall screen's back center on the wall, or a hung screen's top edge middle, at room coordinates u and v and world height y. A note puts a wall screen 0.01 m off the wall's visible front at the pinned height, and a hung one 0.45 m under what it hangs from.",
      mount: "Chooses wall or hang. A note mounts the screen on the wall when wallat accepts the click as one, and otherwise hangs it from the click overhead or an underside within 6 m above the ground.",
      normal: "Sets the horizontal direction out of the wall as a room vector. A note takes it from the measured wall.",
      hangTo: "Sets the measured world height of the overhead surface in meters. A hung screen hangs from it on cables, a pole or rods.",
      faceToward: "Turns a hung screen to face this room point, where the walker stands.",
      w: "Sets the picture's width in meters. Defaults to 1.6. A crtStack's three monitors share it; an ledWall rounds it to whole 0.192 m modules.",
      h: "Sets the picture's height in meters. A note gives w times the clip's aspect. A crtStack takes none.",
      src: "Names the clip's folder in public/screens/ (tools/screenframes.py). gfx-add --src <clip or image> extracts it there at the film's frame rate, named after the piece; the folder is git-ignored and never committed.",
      loop: "Plays the clip again from its start when it ends. Without it the last frame holds.",
    },
    measures: ["wall", "underside"], // gfx-add measures one or the other, by the mount
    needsText: false,
    usesLine: false,
    selfLit: design => design === undefined || (SCREEN_DESIGN_IDS as readonly string[]).includes(design), // every design lights the scan
    wallSpan(item) {
      const span = screenSpan(item as unknown as ScreenItem);
      return { w: span.w, top: (item.at as P3).y + span.h / 2 };
    },
    warn(item, input) {
      const it = item as unknown as ScreenItem;
      if (it.mount !== "hang" || !input || !Number.isFinite(input.ground)) return [];
      const bottom = it.at.y - screenSpan(it, input.aspect).h - input.ground;
      const narrowed = !input.rebuild && typeof input.set?.w !== "number" && it.w < SCREEN_W - 1e-9
        ? [`narrowed to ${it.w} m wide so its bottom stays ${BOARD_HEADROOM} m over the floor, where a walker passes beneath: `
          + "pin it under something higher for a wider one, or use --mount wall"] : [];
      const low = bottom < BOARD_HEADROOM - 1e-9 ? [lowLine(bottom, "pin it under something higher, or use --mount wall")] : [];
      return [...narrowed, ...low];
    },
    sized(item, input) {
      return item.mount === "hang" && typeof input.set?.w !== "number" && (item.w as number) < SCREEN_W - 1e-9 ? { w: item.w } : undefined;
    },
    build(input) {
      const src = input.set?.src ?? input.src;
      if (typeof src !== "string" || !src) throw new Error(`${input.name} needs --src <clip or image>: the user's own footage or picture`);
      // --set <name>.mount= takes "wall" or "hang", but a saved screen has only its own mount's measurement (the wall, or
      // what it hangs from), so the other stops below on the one it lacks: rerun its note with --mount to change it.
      const mount = input.set?.mount ?? input.mount ?? (input.wall ? "wall" : "hang");
      const design = input.set?.design ?? input.design;
      const w = typeof input.set?.w === "number" ? input.set.w : typeof input.sized?.w === "number" ? input.sized.w : SCREEN_W;
      // The picture's height is the clip's shape at this width, written into the entry so every report sees it.
      const size = { w, ...(design !== "crtStack" && input.aspect !== undefined ? { h: micrometers(w * input.aspect) } : {}), src };
      let built: Built;
      if (mount === "wall") {
        const { wall } = input;
        if (!wall) throw new Error(`${input.name} needs the wall at its point: pin a note on the wall itself`);
        const { normal } = wall;
        built = buildItem("screen", input, {
          at: { u: micrometers(wall.at.u + SCREEN_STANDOFF * normal.u), v: micrometers(wall.at.v + SCREEN_STANDOFF * normal.v), y: wall.at.y },
          mount, normal, ...size,
        });
        screenCheck(built.item as unknown as ScreenItem);
      } else {
        const u = measuredNumber(input.anchor?.u, input.name, "anchor.u");
        const v = measuredNumber(input.anchor?.v, input.name, "anchor.v");
        if (typeof input.underside !== "number" || !Number.isFinite(input.underside)) {
          throw new Error(noHangAt({ u, v }, true));
        }
        if (!input.faceToward) throw new Error(`${input.name} needs faceToward`);
        built = buildItem("screen", input, {
          at: { ...input.anchor, y: micrometers(input.underside - SCREEN_HANG_DROP) }, mount, hangTo: input.underside,
          faceToward: input.faceToward, ...size,
        });
        screenCheck(built.item as unknown as ScreenItem);
        // Its bottom no lower than 2.1 m over the floor: narrowed by the cm until it fits (the user's own w stays). Where
        // not even the narrowest fits, it keeps its width and warns.
        if (typeof input.set?.w !== "number" && input.sized?.w === undefined && !input.rebuild) {
          const room = input.underside - SCREEN_HANG_DROP - input.ground - BOARD_HEADROOM + 1e-9;
          const shape = typeof built.item.h === "number" ? built.item.h / (built.item.w as number) : undefined; // the picture's h over w
          const at = (cm: number) => ({ ...built.item, w: cm / 100,
            ...(shape !== undefined && { h: micrometers(cm / 100 * shape) }) }) as unknown as ScreenItem;
          if (screenSpan(built.item as unknown as ScreenItem, input.aspect).h > room) {
            const least = Math.ceil(SCREEN_LIMITS[screenDesign(built.item as unknown as ScreenItem)].w[0] * 100);
            for (let cm = Math.round((built.item.w as number) * 100) - 1; cm >= least; cm--) {
              const trial = at(cm);
              if (screenSpan(trial, input.aspect).h > room) continue;
              try { screenCheck(trial); } catch { continue; } // a picture too short for the design
              Object.assign(built.item, { w: trial.w, ...(trial.h !== undefined && { h: trial.h }) });
              break;
            }
          }
        }
        const bottom = input.underside - SCREEN_HANG_DROP - screenSpan(built.item as unknown as ScreenItem, input.aspect).h;
        if (bottom < input.ground) {
          throw new Error(`${input.name} would hang down to ${bottom.toFixed(2)} m, below the floor (${input.ground.toFixed(2)} m): `
            + "use --mount wall, a smaller w (--set <name>.w=<m>) or a higher spot");
        }
      }
      return built;
    },
  },
  festoon: {
    kind: "festoon",
    fields: {
      from: "Sets one end: the first note's point on the structure, in room coordinates u and v and world height y.",
      to: "Sets the other end: the second note's point.",
      walls: "Sets the direction out of the wall at each end as a room vector, or null. A wall end gets a round plate, any other an eye bolt alone. A note takes them from wallat where it finds a wall the cable meets squarely enough.",
      sag: "Sets how far the cable hangs under a straight line at its middle, in meters. A note gives 6 % of the run, less (to 2 %) where that keeps the lowest glass 2.1 m over the ground.",
      every: "Sets the distance between bulbs in meters. Defaults to 0.6, 0.9 or 0.45 by design.",
      on: "Sets how many seconds after t0 the bulbs start to light, one after another. With t0 0 the string hangs dark from the first frame until then. Without it they light behind the cable as it draws out.",
      wind: "Sets how much the string sways, from 0 (still) to 1. Defaults to 0.3.",
      color: "Sets every bulb's glow as #rrggbb. Defaults to warm white by design.",
      nightDownReach: "Sets how far light reaches straight down from each bulb's center at night, from 0.1 to 6 m. Defaults to 1.5 m, or 3.2 m for shaded bulbs.",
    },
    measures: [], // gfx-add measures the span itself (tools/spanclear.py) and each end's wall
    needsText: false,
    usesLine: false,
    usesEnd: true,
    selfLit: design => design === undefined || (FESTOON_DESIGN_IDS as readonly string[]).includes(design),
    sized: (item, input) => input.set?.sag === undefined ? { sag: item.sag } : undefined,
    warn(item, input) {
      const it = item as unknown as FestoonItem, span = input?.span;
      if (!span) return [];
      const { low, sag, run } = festoonLayout(it), warnings: string[] = [];
      const things = { cable: "the cable", bulbs: "the bulbs" };
      for (const { what, from, to } of span.hits) {
        warnings.push(`something in the scan is in the way of ${things[what]} ${from.toFixed(1)} to ${to.toFixed(1)} m from the first end: `
          + "look at the stills there, or pin an end elsewhere");
      }
      if (span.floor === null) warnings.push("the ground under it is not captured: check in the stills that a walker clears the bulbs");
      else if (liesOn(it, span.floor)) {
        warnings.push(`it hangs at the height of a level surface (${span.floor.toFixed(2)} m) with no ground captured under that: if that is the floor, `
          + "pin both ends 3 m up or more; if it is a ceiling, check in the stills that a walker clears the bulbs");
      } else {
        const measured = span.samples - span.unmeasured;
        if (measured < span.samples / 2) {
          warnings.push(`the ground under it was captured at only ${measured} of ${span.samples} places: check in the stills that a walker clears the bulbs`);
        }
        const short = span.floor + DRESSING_HEADROOM - low;
        if (short > 0.005) {
          const least = Math.max(FESTOON_SAG.least, FESTOON_SAG.floor * run), flatter = downCm(sag - short);
          const [a, b] = [it.from.y - span.floor, it.to.y - span.floor], glass = `its lowest glass is ${(low - span.floor).toFixed(2)} m over`;
          const what = Math.min(a, b) < DRESSING_HEADROOM
            ? `its ends are pinned ${a.toFixed(2)} and ${b.toFixed(2)} m over the ground and ${glass} it` : `${glass} the ground`;
          warnings.push(`${what}, under the ${DRESSING_HEADROOM} m a walker passes beneath: `
            + (flatter >= least ? `--set ${it.name}.sag=${flatter} clears it, or pin both ends ${upCm(short).toFixed(2)} m higher` : `pin both ends ${upCm(short).toFixed(2)} m higher`));
        }
      }
      return warnings;
    },
    build(input) {
      const { at, end } = input;
      for (const [p, which] of [[at, "the first"], [end, "the second"]] as const) {
        if (!p || ![p.u, p.v, p.y].every(Number.isFinite)) throw new Error(`${input.name} needs ${which} note's clicked point: pin it on the structure the string is fixed to`);
      }
      const ends = { from: at!, to: end! };
      const built = buildItem("festoon", input, { ...ends, ...(input.walls?.some(Boolean) && { walls: input.walls }), sag: 0 });
      const it = built.item as unknown as FestoonItem;
      if (input.set?.sag === undefined && input.sized?.sag === undefined) {
        const { run } = festoonSpan(it), known = input.span?.floor ?? undefined;
        const floor = known === undefined || liesOn(it, known) ? undefined : known;
        it.sag = Math.max(FESTOON_SAG.least, Math.round(festoonSag(run) * 100) / 100);
        festoonCheck(it);
        // flatter by the cm until the lowest glass clears a walker's head; where even the flattest does not, warn says so
        const least = Math.max(FESTOON_SAG.least, FESTOON_SAG.floor * run);
        const at = (cm: number) => ({ ...it, sag: cm / 100 });
        for (let cm = Math.round(it.sag * 100); floor !== undefined && cm / 100 >= least - 1e-9; cm--) {
          it.sag = cm / 100;
          if (festoonLayout(at(cm)).low >= floor + DRESSING_HEADROOM) break;
        }
      }
      festoonCheck({ ...it });
      return built;
    },
  },
  lantern: {
    kind: "lantern",
    fields: {
      at: "Places the center of a wall lantern's back plate on the wall, or the point overhead a hung one hangs from, at room coordinates u and v and world height y. A note measures it.",
      mount: "Chooses wall or hang. A note puts the lantern on the wall when wallat accepts the click as one, and otherwise hangs it from the click overhead or an underside within 6 m above the ground.",
      normal: "Sets the horizontal direction out of the wall as a room vector. A note takes it from the measured wall.",
      faceToward: "Turns a hung lantern's front to this room point, where the walker stands.",
      drop: "Sets a hung lantern's distance from what it hangs from to its top, in meters. Defaults to 0.6, 0.4 or 0.5 by design; a note shortens it to keep the bottom 2.1 m over the floor.",
      size: "Sets the lantern's own height in meters, 0.2 to 1.5. Defaults to 0.45, 0.3 or 0.4 by design.",
      on: "Sets how many seconds after t0 its lamp comes on. With t0 0 it is there, dark, from the first frame until then. Without it the lamp comes on once it is in place.",
      wind: "Sets how much it swings, from 0 (still) to 1. Defaults to 0.3. A globe on a wall is stiff.",
      color: "Sets the lamp's glow as #rrggbb. Defaults to warm white by design.",
      nightDownReach: "Sets how far light reaches straight down from the lamp's center at night, from 0.1 to 6 m. The default is 3 m at the design's usual size, scaled with lantern height up to 6 m.",
    },
    measures: ["wall", "underside"], // gfx-add measures one or the other, by the mount
    needsText: false,
    usesLine: false,
    selfLit: design => design === undefined || (LANTERN_DESIGN_IDS as readonly string[]).includes(design),
    sized: (item, input) => item.mount === "hang" && input.set?.drop === undefined && item.drop !== undefined ? { drop: item.drop } : undefined,
    wallSpan(item) {
      const it = item as unknown as LanternItem, { w, h } = lanternLayout(it);
      return { w, top: it.at.y + 0.4 * h }; // the back plate's top
    },
    warn(item, input) {
      const it = item as unknown as LanternItem;
      if (!input || !Number.isFinite(input.ground)) return [];
      const bottom = lanternLayout(it).bottom - input.ground;
      if (it.mount === "wall") {
        // its bracket holds it out over the way, so a walker meets it as he does a hung one
        const smaller = lanternLayout({ ...it, size: LANTERN_SIZE[0] }).bottom - input.ground >= DRESSING_HEADROOM;
        return bottom < DRESSING_HEADROOM - 1e-3 ? [`on the wall here its bottom is ${bottom.toFixed(2)} m over the floor, under the ${DRESSING_HEADROOM} m a walker passes beneath: `
          + `pin it ${upCm(DRESSING_HEADROOM - bottom).toFixed(2)} m higher${smaller ? `, or make it smaller with --set ${it.name}.size=<m>` : ""}`] : [];
      }
      return bottom < DRESSING_HEADROOM - 1e-3 ? [lowLine(bottom, "pin it under something higher, make it smaller with --set <name>.size=<m>, or use --mount wall").replace("<name>", it.name)] : [];
    },
    build(input) {
      // --set <name>.mount= takes "wall" or "hang", but a saved lantern has only its own mount's measurement, so the
      // other stops below on the one it lacks: rerun its note with --mount to change it.
      const mount = input.set?.mount ?? input.mount ?? (input.wall ? "wall" : "hang");
      let built: Built;
      if (mount === "wall") {
        const { wall } = input;
        if (!wall) throw new Error(`${input.name} needs the wall at its point: pin a note on the wall itself`);
        built = buildItem("lantern", input, { at: wall.at, mount, normal: wall.normal });
      } else {
        const u = measuredNumber(input.anchor?.u, input.name, "anchor.u"), v = measuredNumber(input.anchor?.v, input.name, "anchor.v");
        if (typeof input.underside !== "number" || !Number.isFinite(input.underside)) throw new Error(noHangAt({ u, v }, true));
        if (!input.faceToward) throw new Error(`${input.name} needs faceToward`);
        built = buildItem("lantern", input, { at: { u, v, y: input.underside }, mount, faceToward: input.faceToward });
        const it = built.item as unknown as LanternItem & { drop?: number };
        if (input.set?.drop === undefined && input.sized?.drop === undefined && !input.rebuild) {
          const least = Math.ceil(LANTERN_DROP[0] * 100), start = Math.round(lanternDefaults(it).drop * 100);
          for (let cm = start; cm >= least; cm--) {
            if (cm < start) it.drop = cm / 100;
            if (lanternLayout({ ...it }).bottom >= input.ground + DRESSING_HEADROOM) break;
          }
        }
        const { bottom } = lanternLayout({ ...it });
        if (bottom < input.ground) {
          throw new Error(`${input.name} would hang down to ${bottom.toFixed(2)} m, below the floor (${input.ground.toFixed(2)} m): use --mount wall or a higher spot`);
        }
      }
      lanternCheck(built.item as unknown as LanternItem);
      return built;
    },
  },
} satisfies { [K in FromNoteKind]?: Recipe & { kind: K } };
export const RECIPES: { [K in keyof typeof recipes]: Recipe } = recipes;

// A kind leaves this list when its recipe lands; every kind has one now.
export const NOT_FROM_NOTE: { [K in FromNoteKind]?: string } = {};

/** Print an object literal for the items array. Only the recorded ground import is source code. */
export function entrySource({ item, imports }: Built): string {
  const fields = Object.entries(item).filter(([, value]) => value !== undefined).map(([key, value]) => {
    const field = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
    if (key === "ground" && value && typeof value === "object" && "$import" in value) {
      const name = value.$import;
      if (typeof name !== "string" || !/^[A-Za-z_$][\w$]*$/.test(name) || !imports.some(entry => entry.name === name)) {
        throw new Error("Invalid ground import identifier");
      }
      return `  ground: ${name}`;
    }
    return `  ${field}: ${JSON.stringify(value)}`;
  });
  return `{\n${fields.join(",\n")}\n}`;
}

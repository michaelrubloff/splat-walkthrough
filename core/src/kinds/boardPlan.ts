/**
 * Boards that flip, as plain numbers (no three.js, no DOM), so scripts/export-gfx.mts, the recipe and the tests can read
 * them under Node: the grid of each design and what it shows, the checks on an item, how big it stands, and the flip
 * itself: when each dot turns over and which flap shows which character at a given film time. src/kinds/board.ts
 * draws them.
 *
 *   flipDot    yellow on black, 0.03 m dots, 56 x 14: the 5 x 7 font, centered, two lines of seven rows
 *   splitFlap  a departure board, one flap module per character, 20 across and a row for each line, letters left aligned
 *   discWall   a large two-color flip-disc wall, 0.06 m discs, 64 x 32: the same font as large as it goes, or a shape
 *
 * Every dot or flap starts on its dark side or blank, and the message arrives in a seeded wave from left to right.
 * A dot turns over in 0.08 s; a flap steps through the alphabet from blank at 0.06 s a step. `scale` grows the whole
 * board (cells and housing, not the mount) so its capitals read from far off.
 */
import type { BoardItem } from "../gfxPlan.ts";
import { FONT } from "../dotFont.ts";

export const BOARD_DESIGN_IDS = ["flipDot", "splitFlap", "discWall"] as const;
export type BoardDesign = typeof BOARD_DESIGN_IDS[number];
/** Each design's grid: a split-flap board has no rows here, as it has a row for each line of its message. */
export const BOARD_DEFAULTS: Record<BoardDesign, { cols: number; rows?: number }> = {
  flipDot: { cols: 56, rows: 14 }, splitFlap: { cols: 20 }, discWall: { cols: 64, rows: 32 },
};
export const BOARD_SHAPES = ["heart", "star", "ring", "diamond", "arrow"] as const;
export const BOARD_DOT_FLIP = 0.08; // seconds a dot or disc takes to turn over
export const BOARD_COL_STEP = 0.025; // seconds the dot wave takes to move one column
export const BOARD_JITTER = 0.03; // seconds a dot may be late by (seeded)
export const BOARD_FLAP_STEP = 0.06; // seconds a flap takes to drop one character along the alphabet
export const FLAP_COL_STEP = 0.04; // seconds the flap wave takes to move one module along
export const FLAP_ROW_STEP = 0.03; // and one row down
export const FLAP_JITTER = 0.15; // seconds a module may start late by (seeded)
export const FLAP_HEIGHT = 0.094; // m: a whole flap, its two halves
export const FLAP_CAP = 0.064; // m: the capital printed on it
export const BOARD_STANDOFF = 0.01; // the recipe puts the back this far off the wall's visible front
export const BOARD_HANG_DROP = 0.45; // m a hung board's top edge hangs below what it hangs from (as a sign does)
/** The flaps on a split-flap drum, in the order they fall; blank first. */
export const FLAP_ALPHABET = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-.:/&'!?,+";
export const BOARD_CHARS = "A-Z, 0-9 and - . , : ' ! ? / & +";

/**
 * Sizes of each design in meters: the pitch between dots (or flap modules), the size of one dot (or flap), the frame
 * round the display, the depth of the housing and the depth of the mount that carries it off a wall.
 */
export const BOARD_DIMS = {
  flipDot: { px: 0.0345, py: 0.0345, d: 0.03, margin: 0.035, housing: 0.055, mount: 0.04 },
  splitFlap: { px: 0.068, py: 0.104, d: 0.062, margin: 0.03, housing: 0.09, mount: 0.045 },
  discWall: { px: 0.064, py: 0.064, d: 0.06, margin: 0.04, housing: 0.05, mount: 0.04 },
} as const satisfies Record<BoardDesign, object>;

const isDesign = (v: unknown): v is BoardDesign => (BOARD_DESIGN_IDS as readonly unknown[]).includes(v);
const bad = (it: Pick<BoardItem, "name">, what: string) => new Error(`board "${it.name}": ${what}`);

/** The design an item uses (the first when none is named) and its grid: a split-flap board's rows are its lines, at least one. */
export function boardGrid(it: BoardItem): { design: BoardDesign; cols: number; rows: number } {
  const design = isDesign(it.design) ? it.design : "flipDot";
  const lines = Array.isArray(it.message) ? it.message.length : 1;
  return { design, cols: it.cols ?? BOARD_DEFAULTS[design].cols, rows: it.rows ?? BOARD_DEFAULTS[design].rows ?? Math.max(1, lines) };
}

export const BOARD_SCALE_RANGE = [0.25, 8] as const;
/** How much larger than its design's size the board is drawn (1 unless the item says). */
export const boardScale = (it: Pick<BoardItem, "scale">) => it.scale ?? 1;

// ------------------------------------------------------------------------------------------------ the checks
const SHAPE_LINE = /^\s*shape\s*:\s*(\S*)\s*$/i;
const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
const whole = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** How many characters a line of this board holds: one per column of a flap board, one per six dot columns less the gap. */
export const boardCapacity = (design: BoardDesign, cols: number) => design === "splitFlap" ? cols : Math.floor((cols + 1) / 6);

/** Stops with the board's name when it cannot be drawn. */
export function boardCheck(it: BoardItem): void {
  if (it.mount !== "wall" && it.mount !== "hang") throw bad(it, `mount must be "wall" or "hang", not ${JSON.stringify((it as { mount?: unknown }).mount)}`);
  if (it.mount === "wall") {
    const { u, v } = it.normal ?? { u: NaN, v: NaN };
    if (!(Number.isFinite(u) && Number.isFinite(v) && Math.hypot(u, v) > 1e-6)) throw bad(it, "normal must be a direction out of the wall");
  } else {
    if (!(Number.isFinite(it.hangTo) && it.hangTo > it.at?.y)) {
      throw bad(it, `hangTo ${it.hangTo} must be above the board's top edge (at.y ${it.at?.y})`);
    }
    const { u, v } = it.faceToward ?? { u: NaN, v: NaN };
    if (!(Number.isFinite(u) && Number.isFinite(v))) throw bad(it, "faceToward must be a point of the room");
  }
  const { u, v, y } = it.at ?? { u: NaN, v: NaN, y: NaN };
  if (![u, v, y].every(Number.isFinite)) throw bad(it, "at must be a point");
  if (!Array.isArray(it.message)) throw bad(it, "message must be a list of lines");
  const { design, cols, rows } = boardGrid(it);
  if (!whole(cols, 4, 128)) throw bad(it, `cols must be a whole number from 4 to 128, not ${it.cols}`);
  if (!whole(rows, 1, 64)) throw bad(it, `rows must be a whole number from 1 to 64, not ${it.rows}`);
  const scale = (it as { scale?: unknown }).scale;
  if (scale !== undefined && !(typeof scale === "number" && scale >= BOARD_SCALE_RANGE[0] && scale <= BOARD_SCALE_RANGE[1])) {
    throw bad(it, `scale must be a number from ${BOARD_SCALE_RANGE[0]} to ${BOARD_SCALE_RANGE[1]}, not ${JSON.stringify(scale)}`);
  }
  if (!it.message.every(line => typeof line === "string")) throw bad(it, "message must be a list of lines");
  if (!it.message.some(line => line.trim())) throw bad(it, "message needs at least one line of text");
  const shape = SHAPE_LINE.exec(it.message[0]);
  if (shape) {
    if (design === "splitFlap") throw bad(it, "a split-flap board shows letters, not a shape");
    if (!(BOARD_SHAPES as readonly string[]).includes(shape[1].toLowerCase())) throw bad(it, `shape must be one of ${BOARD_SHAPES.join(", ")}`);
    if (it.message.length !== 1) throw bad(it, "a shape stands alone: give one line");
    return;
  }
  const capacity = boardCapacity(design, cols);
  it.message.forEach((line, k) => {
    for (const ch of line) {
      if (ch !== " " && !FONT[ch.toUpperCase()]) throw bad(it, `line ${k + 1} has "${ch}", which the lettering does not have (it has ${BOARD_CHARS})`);
    }
    const n = [...line].length;
    if (n > capacity) throw bad(it, `line ${k + 1} has ${n} characters, the board fits ${capacity}`);
  });
  if (design !== "splitFlap") {
    const need = it.message.length * 7;
    if (need > rows) throw bad(it, `${lines(it.message.length)} ${it.message.length === 1 ? "needs" : "need"} ${need} rows, the board has ${rows}`);
  } else if (it.message.length > rows) {
    throw bad(it, `${lines(it.message.length)} ${it.message.length === 1 ? "needs" : "need"} ${it.message.length} rows, the board has ${rows}`);
  }
}

// ------------------------------------------------------------------------------------------------ the layout
export type BoardLayout = {
  design: BoardDesign; cols: number; rows: number;
  bits?: boolean[]; // dot boards: which dots end on their lit side, row by row from the top
  chars?: string[]; // flap boards: the character each module ends on
  steps?: number[]; // flap boards: how many flaps each module drops through from blank
  shape?: string; // the shape a dot board draws instead of text
  scale: number; // the font's magnification on a dot board (1 elsewhere)
  glyphRows: number; // rows of one capital: 7 times the scale
};

const layouts = new WeakMap<BoardItem, BoardLayout>();

function shapeBits(shape: string, cols: number, rows: number): boolean[] {
  const s = Math.min(cols, rows) / 2 * 0.96;
  const star = Array.from({ length: 10 }, (_, k) => {
    const a = Math.PI / 2 + (k * Math.PI) / 5, r = k % 2 ? 0.42 : 1;
    return [r * Math.cos(a), r * Math.sin(a)] as const;
  });
  const inside = (x: number, y: number, poly: readonly (readonly [number, number])[]) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const arrow = [[-1, 0.3], [0.05, 0.3], [0.05, 0.85], [1, 0], [0.05, -0.85], [0.05, -0.3], [-1, -0.3]] as const;
  return Array.from({ length: cols * rows }, (_, i) => {
    const nx = (i % cols + 0.5 - cols / 2) / s, ny = (rows / 2 - (Math.floor(i / cols) + 0.5)) / s;
    switch (shape) {
      case "heart": { const x = nx * 1.2, y = ny * 1.2 - 0.1; return (x * x + y * y - 1) ** 3 - x * x * y ** 3 <= 0; }
      case "star": return inside(nx, ny, star);
      case "ring": { const r = Math.hypot(nx, ny); return r <= 1 && r >= 0.62; }
      case "diamond": return Math.abs(nx) + Math.abs(ny) <= 1;
      default: return inside(nx, ny, arrow);
    }
  });
}

/** What an item ends up showing, cell by cell. Throws as boardCheck does. */
export function boardLayout(it: BoardItem): BoardLayout {
  const known = layouts.get(it);
  if (known) return known;
  boardCheck(it);
  const { design, cols, rows } = boardGrid(it);
  const lines = it.message;
  let layout: BoardLayout;
  if (design === "splitFlap") {
    const chars = Array<string>(cols * rows).fill(" ");
    lines.forEach((line, r) => [...line.toUpperCase()].forEach((ch, c) => { chars[r * cols + c] = ch; }));
    layout = { design, cols, rows, chars, steps: chars.map(ch => FLAP_ALPHABET.indexOf(ch)), scale: 1, glyphRows: 1 };
  } else {
    const shape = SHAPE_LINE.exec(lines[0]);
    if (shape) layout = { design, cols, rows, bits: shapeBits(shape[1].toLowerCase(), cols, rows), shape: shape[1].toLowerCase(), scale: 1, glyphRows: 7 };
    else {
      const longest = Math.max(...lines.map(line => [...line].length));
      const gap = (k: number) => lines.length * 7 * k + (lines.length - 1) * k <= rows ? k : 0;
      const fits = (k: number) => 6 * k * longest - k <= cols && lines.length * 7 * k + (lines.length - 1) * gap(k) <= rows;
      let scale = 1;
      if (design === "discWall") while (fits(scale + 1)) scale++;
      const bits = Array<boolean>(cols * rows).fill(false);
      const height = lines.length * 7 * scale + (lines.length - 1) * gap(scale);
      const top = Math.floor((rows - height) / 2);
      lines.forEach((line, k) => {
        const chars = [...line.toUpperCase()];
        const left = Math.floor((cols - (6 * scale * chars.length - scale)) / 2);
        const y0 = top + k * (7 * scale + gap(scale));
        chars.forEach((ch, n) => {
          const glyph = FONT[ch];
          if (!glyph) return; // a space
          glyph.forEach((rowBits, gy) => [...rowBits].forEach((bit, gx) => {
            if (bit !== "1") return;
            for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
              bits[(y0 + gy * scale + dy) * cols + left + n * 6 * scale + gx * scale + dx] = true;
            }
          }));
        });
      });
      layout = { design, cols, rows, bits, scale, glyphRows: 7 * scale };
    }
  }
  layouts.set(it, layout);
  return layout;
}

// ------------------------------------------------------------------------------------------------ the size
/** The housing's width and height (display and frame) and its depth, in meters, at the item's scale (or `scale`). */
export function boardSpan(it: BoardItem, scale = boardScale(it)): { w: number; h: number; depth: number; px: number; py: number } {
  const { design, cols, rows } = boardGrid(it);
  const d = BOARD_DIMS[design];
  return { w: (cols * d.px + 2 * d.margin) * scale, h: (rows * d.py + 2 * d.margin) * scale, depth: d.housing * scale, px: d.px * scale, py: d.py * scale };
}

/**
 * How far from the wall plane a wall mount's parts reach: `face` the front-most part, `hardware` where the mount ends and
 * the housing begins. A scaled board's housing is deeper; its mount is not.
 */
export function boardFront(design: BoardDesign, scale = 1): { face: number; hardware: number } {
  const d = BOARD_DIMS[design];
  return { face: d.mount + d.housing * scale, hardware: d.mount };
}

/** Its capitals' height in meters, as the reports judge it: a flap's print, or seven dot rows at the font's size; 0 for a shape. */
export function boardCap(it: BoardItem): number {
  const layout = boardLayout(it);
  return layout.design === "splitFlap" ? FLAP_CAP * boardScale(it) : layout.shape ? 0 : layout.glyphRows * boardSpan(it).py;
}

// ------------------------------------------------------------------------------------------------ the flip
const hash = (seed: number, a: number, b: number) => {
  let h = Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(a + 1, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
};
/** Which cells are stuck (they never flip), and the seed the wave and the stuck ones come from (default the item's own). */
export type BoardState = { seed?: number; stuck?: readonly boolean[] };

/** Seconds after t0 that the wave reaches a dot or a module and it begins: left to right, a little late or not, seeded. */
export function boardDelay(it: BoardItem, col: number, row: number, seed: number = it.seed ?? 0): number {
  const { design, cols } = boardGrid(it);
  const jitter = hash(seed, row * cols + col, 1);
  return design === "splitFlap" ? col * FLAP_COL_STEP + row * FLAP_ROW_STEP + jitter * FLAP_JITTER : col * BOARD_COL_STEP + jitter * BOARD_JITTER;
}

const stuckAt = (it: BoardItem, col: number, row: number, o?: BoardState) => o?.stuck?.[row * boardGrid(it).cols + col] === true;
const stuckSide = (seed: number, index: number) => hash(seed, index, 2) < 0.5 ? 0 : 1;
const stuckFlap = (seed: number, index: number) => 1 + Math.floor(hash(seed, index, 3) * (FLAP_ALPHABET.length - 1));

/**
 * How far a dot (or disc) has turned over at film time `t`: 0 on its dark side, 1 on its lit side, easing in the 0.08 s
 * it takes. A dot that is not part of the message never moves; a stuck one stays on its seeded side. For a flap
 * module it is the share of its steps taken.
 */
export function boardCell(it: BoardItem, col: number, row: number, t: number, o?: BoardState): number {
  const layout = boardLayout(it), seed = o?.seed ?? it.seed ?? 0, index = row * layout.cols + col;
  if (stuckAt(it, col, row, o)) return layout.design === "splitFlap" ? 0 : stuckSide(seed, index);
  const x = t - it.t0 - boardDelay(it, col, row, seed);
  if (layout.design === "splitFlap") {
    const steps = layout.steps![index];
    return steps > 0 ? Math.min(1, Math.max(0, x / (steps * BOARD_FLAP_STEP))) : 0;
  }
  if (!layout.bits![index]) return 0;
  const p = Math.min(1, Math.max(0, x / BOARD_DOT_FLIP));
  return 1 - (1 - p) * (1 - p);
}

/** What a flap module shows at `t`: the character in its lower half, the one coming into its upper half, and how far the dropping flap has fallen (0..1). */
export function flapPose(it: BoardItem, col: number, row: number, t: number, o?: BoardState): { shown: string; next: string; fall: number } {
  const layout = boardLayout(it), seed = o?.seed ?? it.seed ?? 0, index = row * layout.cols + col;
  if (stuckAt(it, col, row, o)) { const ch = FLAP_ALPHABET[stuckFlap(seed, index)]; return { shown: ch, next: ch, fall: 0 }; }
  const steps = layout.steps![index];
  const x = (t - it.t0 - boardDelay(it, col, row, seed)) / BOARD_FLAP_STEP + 1e-9;
  if (x < 0) return { shown: " ", next: " ", fall: 0 };
  const k = Math.floor(x);
  if (k >= steps) return { shown: layout.chars![index], next: layout.chars![index], fall: 0 };
  return { shown: FLAP_ALPHABET[k], next: FLAP_ALPHABET[k + 1], fall: Math.min(1, x - k) };
}

/** The character a flap module shows at `t`: blank, then each letter of the alphabet in turn, then its own. */
export const flapChar = (it: BoardItem, col: number, row: number, t: number, o?: BoardState): string => flapPose(it, col, row, t, o).shown;

/** Seconds after t0 by which the last dot or flap has landed (an upper bound that does not depend on the seed). */
export function boardSettle(it: BoardItem): number {
  const layout = boardLayout(it);
  let latest = 0;
  for (let i = 0; i < layout.cols * layout.rows; i++) {
    const col = i % layout.cols, row = Math.floor(i / layout.cols);
    if (layout.design === "splitFlap") {
      if (layout.steps![i] > 0) latest = Math.max(latest, col * FLAP_COL_STEP + row * FLAP_ROW_STEP + FLAP_JITTER + layout.steps![i] * BOARD_FLAP_STEP);
    } else if (layout.bits![i]) latest = Math.max(latest, col * BOARD_COL_STEP + BOARD_JITTER + BOARD_DOT_FLIP);
  }
  return latest;
}

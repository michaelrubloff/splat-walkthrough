/**
 * Single-stroke letters for neon tubes: the Hershey Simplex font (src/kinds/strokeFontData.ts; its source and terms are
 * in NOTICE) read as centerlines. Units are the font's own: a capital is 21 tall on a baseline of 0, y up, and each
 * glyph starts at x = 0 and is `advance` wide. A glyph is a list of strokes (polylines); a stroke is one tube.
 */
import { HERSHEY_SIMPLEX_JHF } from "./strokeFontData.ts";

export type Pt = [number, number];
export type Glyph = { advance: number; strokes: Pt[][] };
export const FONT_CAP = 21;

const R = "R".charCodeAt(0);
const BASELINE = 9; // the font's baseline, in its own downward y relative to "R"

function parse(line: string): Glyph {
  const count = Number(line.slice(5, 8));
  const left = line.charCodeAt(8) - R, right = line.charCodeAt(9) - R;
  const strokes: Pt[][] = [];
  let stroke: Pt[] = [];
  const end = () => { if (stroke.length) strokes.push(stroke); stroke = []; };
  for (let i = 10; i < 10 + 2 * (count - 1); i += 2) {
    const pair = line.slice(i, i + 2);
    if (pair === " R") { end(); continue; }
    stroke.push([pair.charCodeAt(0) - R - left, BASELINE - (pair.charCodeAt(1) - R)]);
  }
  end();
  // A lone point is not a tube.
  return { advance: right - left, strokes: strokes.filter(s => s.length >= 2) };
}

let glyphs: Glyph[] | undefined;

/** The glyph of one ASCII character (32-126). */
export function glyphStrokes(ch: string): Glyph {
  const code = ch.length === 1 ? ch.charCodeAt(0) : -1;
  if (code < 32 || code > 126) {
    throw new Error(`${JSON.stringify(ch)} is not in the font (the letters, digits and punctuation of ASCII 32-126)`);
  }
  glyphs ??= HERSHEY_SIMPLEX_JHF.slice(0, 95).map(parse);
  return glyphs[code - 32];
}

/** A line of text as strokes in font units, left to right from x = 0; `glyph` says which character each stroke is of. */
export function textStrokes(text: string): { strokes: Pt[][]; glyph: number[]; width: number } {
  const strokes: Pt[][] = [], glyph: number[] = [];
  let x = 0;
  [...text].forEach((ch, i) => {
    const g = glyphStrokes(ch);
    for (const stroke of g.strokes) { strokes.push(stroke.map(([px, py]) => [px + x, py])); glyph.push(i); }
    x += g.advance;
  });
  return { strokes, glyph, width: x };
}

// Plain strings only: the recipes also run where there is no scene (see signSize.ts).
const GLYPHS = /^[A-Za-z0-9 \-.,:'!?/&+*·]$/;

/** What is wrong with a ticker message, or undefined: characters the 5x7 font lacks, and marks that are not "{X}" or "{#rrggbb}". */
export const tickerMessageProblem = (message: string): string | undefined => {
  if (!message.trim()) return "the message is empty";
  for (let i = 0; i < message.length; i++) {
    const ch = message[i];
    if (ch === "{") {
      if (message[i + 1] === "#") {
        if (!/^\{#[0-9a-f]{6}\}/i.test(message.slice(i, i + 9))) return `"${message.slice(i, i + 9)}" is not a {#rrggbb} color mark`;
        i += 8;
      } else if (message[i + 2] === "}" && GLYPHS.test(message[i + 1] ?? "")) i += 2;
      else return `"${message.slice(i, i + 3)}" is not a {X} bullet or a {#rrggbb} color mark`;
    } else if (!GLYPHS.test(ch)) return `the display has no glyph for "${ch}" (it has A-Z, 0-9 and - . , : ' ! ? / & +)`;
  }
  return undefined;
};

/** Height of a ticker design's housing top above the middle of its LEDs, where its rods start (the one place this is decided). */
export const tickerTopAbove = (design: string | undefined, rows: number, pitch: number) =>
  rows * pitch / 2 + (design === "fullColor" ? 0.09 : design === "newsCrawl" ? 0.05 : 0.07); // rim, and the board's lugs

/** How far a design's housing reaches behind the LEDs (`back`) and past each end of them (`rim`), m (ticker.ts draws it). */
export const tickerHousing = (design: string | undefined) =>
  design === "newsCrawl" ? { back: 0.075 + 0.004, rim: 0.05 } : { back: 0.12 + 0.004, rim: 0.04 };

type UV = { u: number; v: number };
export const TICKER_CORNER_DEG = 30; // two faces whose normals differ by more than this are a corner, not one run
export const TICKER_CLEAR = 0.08; // m: the housing stands this far clear of each face it passes (as ruling R9 asks of a wall)

/**
 * A band pinned on two faces whose normals (`w1` the wall wallat fits at the first pin, `w2` at the second) differ by more
 * than 30 degrees runs straight across the corner between them and, at a pillar's corner, sinks into it. This is how far
 * to move the band with ends `a` and `b` (the pins, or where the user has put it) out, along the faces' bisector, so that
 * its housing (from the line a-b to `back` behind it, toward the side away from `faceToward`, and `rim` past each end)
 * stands at least 0.08 m clear of the solid: for an outside corner (each face's fitted point behind the other face) that
 * is in front of one face or the other, for an inside corner in front of both. Undefined when the faces are one run; `by`
 * is 0 when the band clears them already. Throws when the faces turn away from each other. Nothing is moved here: ruling
 * R23 keeps the band at its pins, and the recipe offers the move.
 */
export function tickerCorner(a: UV, b: UV, w1: { at: UV; normal: UV }, w2: { at: UV; normal: UV }, faceToward: UV,
    design: string | undefined): { angle: number; by: number; shift: UV } | undefined {
  const unit = (p: UV) => { const l = Math.hypot(p.u, p.v); return { u: p.u / l, v: p.v / l }; };
  const m1 = unit(w1.normal), m2 = unit(w2.normal);
  const angle = (Math.acos(Math.max(-1, Math.min(1, m1.u * m2.u + m1.v * m2.v))) * 180) / Math.PI;
  if (!(angle > TICKER_CORNER_DEG + 1e-6)) return undefined;
  const bis = { u: m1.u + m2.u, v: m1.v + m2.v };
  if (Math.hypot(bis.u, bis.v) < 0.2) throw new Error(`the two notes are on faces ${Math.round(angle)} degrees apart: pin both on the same side`);
  const out = unit(bis), c = out.u * m1.u + out.v * m1.v; // the bisector moves each face's distance alike, by c a meter
  const f1 = (p: UV) => (p.u - w1.at.u) * m1.u + (p.v - w1.at.v) * m1.v; // in front of each face's visible front, m
  const f2 = (p: UV) => (p.u - w2.at.u) * m2.u + (p.v - w2.at.v) * m2.v;
  // each face's fitted point lies behind the other face: a pillar, not the inside of a room (from the walls, so a band
  // already moved out is judged as the corner it was pinned on)
  const outside = f2(w1.at) + f1(w2.at) < 0;
  const len = Math.hypot(b.u - a.u, b.v - a.v), d = { u: (b.u - a.u) / len, v: (b.v - a.v) / len };
  const mid = { u: (a.u + b.u) / 2, v: (a.v + b.v) / 2 };
  let n = { u: -d.v, v: d.u };
  if (n.u * (faceToward.u - mid.u) + n.v * (faceToward.v - mid.v) < 0) n = { u: -n.u, v: -n.v };
  const { back, rim } = tickerHousing(design), half = len / 2 + rim;
  const at = (s: number, t: number) => ({ u: mid.u + s * d.u - t * n.u, v: mid.v + s * d.v - t * n.v });
  const corners = [at(-half, 0), at(half, 0), at(half, back), at(-half, back)];
  const clear = (p: UV) => outside ? Math.max(f1(p), f2(p)) : Math.min(f1(p), f2(p));
  // the least clearance over the footprint: at a corner, or (outside) where an edge crosses the line the faces tie on
  const points = [...corners];
  if (outside) {
    corners.forEach((p, i) => {
      const q = corners[(i + 1) % 4], gp = f1(p) - f2(p), gq = f1(q) - f2(q);
      if (gp * gq < 0) { const k = gp / (gp - gq); points.push({ u: p.u + k * (q.u - p.u), v: p.v + k * (q.v - p.v) }); }
    });
  }
  const least = Math.min(...points.map(clear));
  const by = Math.max(0, (TICKER_CLEAR - least) / c);
  return { angle, by, shift: { u: by * out.u, v: by * out.v } };
}

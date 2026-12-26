import type { GfxItem, PaintItem, RouteItem, WallFit } from "./gfxPlan.ts";
import { depthAdvice, frameRuns, readingFrames, sharpLetters, type FocusLens, type FrameRun } from "./gfxFocus.ts";

/**
 * What the report reads on each kind, in one table so that a new kind cannot be left out: the words it shows (the
 * capitals check; a shape, a row of glyphs, a picture or a path shows none) and whether it lies on the ground (its
 * footprint is judged; every upright piece is checked for how near the walk passes).
 */
const READS: { [K in GfxItem["kind"]]: { ground?: true; words: (it: Extract<GfxItem, { kind: K }>) => (string | undefined)[] } } = {
  arrow: { words: () => [] },
  route: { ground: true, words: () => [] },
  paint: { ground: true, words: it => it.lines ?? [] },
  dimension: { words: it => [it.caption] },
  title: { words: it => it.lines ?? [] },
  sign: { words: it => [it.text] },
  label: { words: it => [it.text, it.sub] },
  neon: { words: it => [it.text] },
  board: { words: it => (it.message ?? []).filter(line => !/^\s*shape\s*:/i.test(line)) },
  blade: { words: it => [it.text, it.sub] },
  pylon: { words: it => it.lines ?? [] },
  marquee: { words: it => [it.text] },
  festoon: { words: () => [] },
  lantern: { words: () => [] },
  ticker: { words: it => [it.message, it.label] },
  screen: { words: () => [] },
};

/** Whether a piece lies on the ground (a route or paint): its footprint is judged instead of how near the walk passes. */
export const onGround = (it: GfxItem): it is PaintItem | RouteItem => READS[it.kind].ground === true;
/** Set dressing has nothing to read: a column in front of a string of lights is part of the place, not a fault. */
const SCENIC: ReadonlySet<string> = new Set<GfxItem["kind"]>(["festoon", "lantern"]);
/** Whether a piece shows words, whose capitals must be 18 px while it is read. */
export const hasWords = (it: GfxItem): boolean =>
  (READS[it.kind].words as (item: GfxItem) => (string | undefined)[])(it).some(word => !!word?.trim());

export const seeThroughNote = (letters: string) =>
  `The see-through ${letters} is drawn after depth-of-field blur. Sharp letters can appear on an out-of-focus frame.`;

export type CheckLine = {
  name: string;
  inFrame: string;
  capsPx?: number;
  covered: string;
  focusNote?: string;
  focusTiming?: { t0: number; until: number };
  groundAreaPx?: number;
  missingCaps?: true;
  missingFootprint?: true;
  warnings: string[];
};

type Piece = { name: string; kind: string; hasText: boolean };
type ProjectionItem = {
  name: string;
  inFrame: number[];
  /** Its capitals' height (px at 1080p) on each frame, from export-gfx, for a piece with lettering. */
  caps?: number[];
  /** Gaussian blur radius of the lettering, in output pixels, when its pass applies depth of field. */
  blurPx?: number[];
  seeThroughLetters?: string;
  capScale?: number | number[];
  paintHalfDepth?: number[];
  settle?: number;
  sharpRuns?: FrameRun[];
  hasWake?: boolean;
  done: number;
  f1: number;
  /** Maximum 1080p footprint, added by the caller after projecting the ground polygon. */
  groundAreaPx?: number;
};
type CoverItem = { name: string; kind: string; ground: boolean; rows: [number, number][]; sharpClearRuns?: FrameRun[] };
export type CoverReport = { fps: number; step: number; items: CoverItem[] };

export type Box = [number, number, number, number];
export type Polygon = [number, number][];
export type TilePiece = { name: string; draws: number; done: number; cover?: number; selfLit: boolean;
  footprint?: { frame: number; box: Box; poly: Polygon; exclude: Box[] } };
type Pair = "ground" | "selflit" | "light";
type Tile = { piece: string; label: string; frame: number; gfx: boolean;
  role: "draws" | "done" | "cover" | Pair; check?: Pair; box?: Box; poly?: Polygon; exclude?: Box[] };

/** The first frame from `done` until a piece is taken away (f1) on which it is wholly in frame (from its front). */
function firstSeenFinished(inFrame: readonly number[], done: number, f1: number): number | undefined {
  for (let f = Math.max(0, done); f < Math.min(f1, inFrame.length); f++) if (inFrame[f]) return f;
  return undefined;
}

/** Whether a piece is wholly in frame (from its front) on some frame from `done` until it is taken away (f1). */
export const seenFinished = (inFrame: readonly number[], done: number, f1: number): boolean =>
  firstSeenFinished(inFrame, done, f1) !== undefined;

/**
 * The frame a piece's "done" tile shows (and its self-lit pair): among frames on which it is wholly in frame (from its
 * front) once finished and, given `clear` (uncoveredAt), nothing in the scan is in front of it, picks the lowest
 * `blurPx / caps` (earliest on a tie) when both arrays are present, or the earliest otherwise; with no clear frame,
 * falls back to the first whole frame; else `done` (a tile of a piece out of frame shows only the scan).
 */
export function doneTileFrame(
  inFrame: readonly number[],
  done: number,
  f1: number,
  clear?: (frame: number) => boolean,
  caps?: readonly number[],
  blurPx?: readonly number[],
): number {
  const start = Math.max(0, done), end = Math.min(f1, inFrame.length);
  const whole: number[] = [];
  for (let f = start; f < end; f++) if (inFrame[f]) whole.push(f);
  if (!whole.length) return done;
  const clearFrames = clear ? whole.filter(clear) : whole;
  if (!clearFrames.length) return whole[0];
  if (!caps || !blurPx || caps.length !== inFrame.length || blurPx.length !== inFrame.length) return clearFrames[0];
  const ratio = (f: number) => caps[f] > 0 && Number.isFinite(blurPx[f]) ? blurPx[f] / caps[f] : Infinity;
  let best = clearFrames[0], bestRatio = ratio(best);
  for (let i = 1; i < clearFrames.length; i++) {
    const f = clearFrames[i], r = ratio(f);
    if (r < bestRatio) { best = f; bestRatio = r; }
  }
  return best;
}

/**
 * Whether nothing in the scan is in front of a piece on a frame, from tools/gfxcover.py's samples (one every `step`
 * frames while it is finished and wholly in frame): a frame takes the latest sample at or before it, less than `step`
 * frames back. A frame no sample answers for is not clear: it was never tested.
 */
export function uncoveredAt(item: Pick<CoverItem, "rows">, fps: number, step: number): (frame: number) => boolean {
  const sampled = new Map(item.rows.map(([t, fraction]) => [Math.round(t * fps), fraction]));
  return frame => {
    for (let f = frame; f > frame - Math.max(1, step); f--) {
      const fraction = sampled.get(f);
      if (fraction !== undefined) return fraction <= 0;
    }
    return false;
  };
}

export function buildTiles(pieces: TilePiece[], lightChecked: boolean): Tile[] {
  const tiles: Tile[] = [];
  for (const [index, p] of pieces.entries()) {
    for (const role of ["draws", "done", "cover"] as const) {
      const frame = role === "done" && p.footprint ? p.footprint.frame : p[role];
      if (frame !== undefined) tiles.push({ piece: p.name, label: `${p.name} ${role}`, frame, gfx: true, role });
    }
    const pair = (check: Pair) => {
      // A ground piece can be out of view at its finish frame: all its pairs are where its footprint is largest, the
      // ground pair masked to the footprint, the self-lit and light pairs over the whole frame (light falls round it).
      const view = !p.footprint ? { frame: p.done } : check === "ground" ? p.footprint : { frame: p.footprint.frame };
      // gfx labels the two comparison states. For selflit, gfxstills switches only this piece's lamp.
      for (const gfx of [true, false]) tiles.push({ piece: p.name, label: `${p.name} ${check} ${gfx ? "on" : "off"}`,
        ...view, gfx, role: check, check });
    };
    if (p.footprint) pair("ground");
    if (p.selfLit) pair("selflit");
    if (index === 0 && !lightChecked) pair("light");
  }
  return tiles;
}

/** Shoelace area in square pixels. Supply projected corners in perimeter order, in either direction. */
export function groundAreaPx(cornersPx: readonly { x: number; y: number }[]): number {
  let twiceArea = 0;
  for (let i = 0; i < cornersPx.length; i++) {
    const a = cornersPx[i];
    const b = cornersPx[(i + 1) % cornersPx.length];
    twiceArea += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twiceArea) / 2;
}

function timeRange(first: number, last: number): string {
  return `${first.toFixed(2)}-${last.toFixed(2)} s`;
}

function inFrameRuns(flags: number[], fps: number): string {
  const runs: string[] = [];
  let start = 0;
  for (let f = 0; f < flags.length; f++) {
    if (!flags[f]) continue;
    if (!flags[f - 1]) start = f;
    if (!flags[f + 1]) runs.push(timeRange(start / fps, f / fps));
  }
  return runs.join(", ") || "never";
}

function capitalHeights(exportText: string) {
  const heights = new Map<string, { px: number; under18: boolean }>();
  let name: string | undefined;
  for (const line of exportText.split(/\r?\n/)) {
    const header = /^\w+ "(.*)": draws /.exec(line);
    if (header) name = header[1];
    const caps = /^  capitals about (\d+)-\d+ px on a /.exec(line);
    if (name !== undefined && caps) {
      heights.set(name, { px: Number(caps[1]), under18: line.includes("<-- under 18 px:") });
    }
  }
  return heights;
}

export function coverage(item: CoverItem, fps: number, step: number, projection: Pick<ProjectionItem, "inFrame" | "done" | "f1">): { text: string; frame?: number } {
  if (item.ground) return { text: "not tested (on the ground)" };
  const { inFrame, done, f1 } = projection;
  const end = Math.min(f1, inFrame.length);
  let lo = Math.max(0, done);
  while (lo < end && !inFrame[lo]) lo++;
  let hi = lo;
  while (hi < end && inFrame[hi]) hi++;
  const rows = item.rows.filter(([t]) => Math.round(t * fps) >= lo && Math.round(t * fps) < hi);
  const obstructed = new Set(item.rows.filter(([, fraction]) => fraction > 0).map(([t]) => Math.round(t * fps)));
  const later: string[] = [];
  let reported = false;
  for (let f = hi; f < end; f++) {
    if (!inFrame[f]) reported = false;
    else if (!reported && obstructed.has(f)) {
      later.push(`; covered later at ${(f / fps).toFixed(2)} s (in passing)`);
      reported = true;
    }
  }
  const suffix = later.join("");
  let covered = 0, run = 0, longest = 0;
  let previousFrame = -Infinity, start = 0, first = 0, last = 0;
  for (const [time, fraction] of rows) {
    if (fraction <= 0) {
      run = 0;
      continue;
    }
    covered++;
    // Rows skip out-of-frame samples. Compare frame indices to avoid floating-point time gaps.
    const frame = Math.round(time * fps);
    if (frame !== previousFrame + step) run = 0;
    if (run === 0) start = time;
    run++;
    if (run > longest) {
      longest = run;
      first = start;
      last = time;
    }
    previousFrame = frame;
  }
  if (covered === 0) return { text: "no" + suffix };
  if (longest * step / fps < 0.5 && covered * 4 <= rows.length) return { text: "in passing" + suffix };
  const worst = rows.filter(([t]) => t >= first && t <= last).reduce((a, b) => b[1] > a[1] ? b : a);
  return { text: `covered while read ${timeRange(first, last)}${suffix}`, frame: Math.round(worst[0] * fps) };
}

type Point3 = readonly [number, number, number];
export function nearCameraWarning(first: number, end: number, fps: number, lens: (f: number) => Point3, center: (f: number) => Point3) {
  let closest = Infinity, frame = first;
  for (let f = first; f < end; f++) {
    const p = lens(f), q = center(f);
    const distance = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (distance < closest) { closest = distance; frame = f; }
  }
  if (closest < 1) return `the walk passes ${closest.toFixed(2)} m from it at ${(frame / fps).toFixed(2)} s; ask the user before moving it`;
}

/** The report line for the wall a piece hangs on (tools/wallat.py). */
export function wallLine(name: string, wall: WallFit): string {
  const fixed = (x: number, digits: number) => (Math.abs(x) < 0.5 * 10 ** -digits ? 0 : x).toFixed(digits); // no "-0.00"
  return `${name}  wall: rms ${fixed(wall.rms, 3)} m, faces (${fixed(wall.normal.u, 2)}, ${fixed(wall.normal.v, 2)}), `
    + `flat ${fixed(wall.width, 2)} m wide, clear to ${fixed(wall.top, 2)} m`
    + (wall.r === undefined ? "" : `, r ${fixed(wall.r, 2)} m`);
}

/**
 * A piece's capitals as the check judges them: the least over the frames it is read (finished and wholly in frame, from
 * its front) with nothing in the scan in front of it (uncoveredAt), the frames readingDistance sizes it from. With no
 * such frame, every read frame counts. Undefined without per-frame capitals (export-gfx's text is used then).
 */
function clearCaps(item: ProjectionItem, sample: CoverItem, cover: CoverReport) {
  const { caps } = item;
  if (!Array.isArray(caps) || caps.length !== item.inFrame.length) return undefined;
  const read = caps.flatMap((_, f) => item.inFrame[f] && f >= item.done && f < item.f1 ? [f] : []);
  const clear = uncoveredAt(sample, cover.fps, cover.step);
  const clearFrames = sample.ground ? read : read.filter(clear);
  const judged = clearFrames.length ? clearFrames : read;
  const least = Math.min(...judged.map(f => caps[f]));
  return { height: judged.length ? { px: Math.round(least), under18: least < 18 } : undefined, clearFrames };
}

type WakeTime = (name: string, t0: number, until: number) => number | undefined;

function timingAdvice(item: ProjectionItem, sample: CoverItem, fps: number, step: number, wakeTime?: WakeTime) {
  if (item.settle === undefined) return;
  const runs = sample.ground ? item.sharpRuns : sample.sharpClearRuns;
  for (const [first, end] of runs ?? []) {
    if (end - first < readingFrames(fps)) continue;
    const until = +(end / fps).toFixed(6);
    const latestStart = Math.floor(Math.max(0, first / fps - item.settle) * 1e6) / 1e6;
    // A camera wake may only fire earlier in the walk. Starting at zero lets that trigger settle before this run.
    for (const t0 of item.hasWake ? [latestStart, 0] : [latestStart]) {
      const start = item.hasWake ? wakeTime?.(item.name, t0, until) : t0;
      if (start === undefined) continue;
      const done = Math.round((start + item.settle) * fps);
      let shown = done;
      if (item.hasWake && done < first) {
        if (item.caps?.slice(done, first).some(px => px > 0 && px < 18)) continue;
        // Wait for the first coverage sample on the retimed grid inside the densely tested clear interval.
        shown += Math.ceil((first - done) / step) * step;
      }
      if ((!item.hasWake && done !== first) || end - shown < readingFrames(fps)) continue;
      const view = sample.ground ? "Sharp and in frame (ground cover untested)" : "Sharp and clear";
      return { focusTiming: { t0, until },
        note: `${view} ${timeRange(shown / fps, end / fps)} with --set ${item.name}.t0=${t0} --set ${item.name}.until=${until}` };
    }
  }
}

function checkFocus(item: ProjectionItem, clear: number[], sample: CoverItem, cover: CoverReport, focus?: number[], lens?: FocusLens,
  wakeTime?: WakeTime): { warning?: string; note?: string; focusTiming?: CheckLine["focusTiming"] } {
  const { fps, step } = cover;
  const { caps, blurPx } = item;
  if (!caps || blurPx?.length !== caps.length || focus?.length !== caps.length) return {};
  const sharp = Array<boolean>(caps.length).fill(false);
  for (const f of clear) sharp[f] = sharpLetters(blurPx[f], caps[f]);
  const [run] = frameRuns(sharp, readingFrames(fps));
  if (run && sharp[clear[0]]) return {};
  const timing = timingAdvice(item, sample, fps, step, wakeTime);
  if (run) return { ...timing, note: `First clear frame is soft. ${timing?.note ?? `Lettering is sharp ${timeRange(run[0] / fps, run[1] / fps)}.`}` };
  if (!clear.length) return timing ?? {};
  const ratio = (f: number) => caps[f] > 0 ? blurPx[f] / caps[f] : Infinity;
  const best = clear.reduce((a, b) => ratio(b) < ratio(a) ? b : a);
  const scale = Array.isArray(item.capScale) ? item.capScale[best] : item.capScale;
  const depth = lens && scale !== undefined
    ? depthAdvice(focus[best], lens.gainPx[best], lens.band, lens.blurCapPx, scale, item.paintHalfDepth?.[best]) : "";
  const warning = `WARNING - lettering lacks 0.5 s of continuous sharp, clear reading time. Best at ${(best / fps).toFixed(2)} s, `
    + `blur radius ${blurPx[best].toFixed(1)} px against ${caps[best].toFixed(1)} px capitals. ${depth}`;
  return { warning: warning.trimEnd(), ...(timing ?? { note: "No verified timing edit gives 0.5 s of sharp, clear lettering at 18 px or larger." }) };
}

export function summarizeChecks(projection: unknown, exportText: string, cover: CoverReport, pieces: Piece[], wakeTime?: WakeTime): CheckLine[] {
  const data = projection as { fps: number; frames: number; focus?: number[]; lens?: FocusLens; items: ProjectionItem[] } | null;
  if (!data || !Number.isFinite(data.fps) || data.fps <= 0 || !Number.isInteger(data.frames) || data.frames <= 0 || !Array.isArray(data.items)) {
    throw new Error("Expected fps and items in gfx_projection.json");
  }
  const projections = new Map(data.items.map(item => [item.name, item]));
  const covers = new Map(cover.items.map(item => [item.name, item]));
  const heights = capitalHeights(exportText);
  return pieces.map(piece => {
    const item = projections.get(piece.name);
    const sample = covers.get(piece.name);
    if (!item || !sample || sample.kind !== piece.kind) throw new Error(`Missing check data for ${piece.kind} "${piece.name}"`);

    if (!Array.isArray(item.inFrame) || item.inFrame.length !== data.frames || item.inFrame.some(f => f !== 0 && f !== 1)) {
      throw new Error(`Invalid inFrame flags in gfx_projection.json for "${piece.name}"`);
    }
    let covered = coverage(sample, cover.fps, cover.step, item).text;
    if (SCENIC.has(piece.kind) && covered.startsWith("covered while read")) {
      const shown = sample.rows.filter(([t]) => { const f = Math.round(t * cover.fps); return f >= item.done && f < item.f1 && item.inFrame[f]; });
      covered = shown.length && shown.every(([, share]) => share > 0.99) ? "wholly, whenever it is in frame"
        : covered.replace("covered while read", "partly, by things in front of it,") + ": look at the stills there";
    }
    const line: CheckLine = { name: piece.name, inFrame: inFrameRuns(item.inFrame, data.fps), covered, warnings: [] };
    const measured = clearCaps(item, sample, cover);
    const caps = measured?.height ?? heights.get(piece.name);
    if (caps) {
      line.capsPx = caps.px;
      if (piece.hasText && caps.under18) line.warnings.push("FAIL - capitals under 18 px while read");
    } else if (piece.hasText) line.missingCaps = true;
    if (piece.hasText && item.seeThroughLetters) {
      line.focusNote = seeThroughNote(item.seeThroughLetters);
    } else if (piece.hasText && measured) {
      const result = checkFocus(item, measured.clearFrames, sample, cover, data.focus, data.lens, wakeTime);
      if (result.warning) line.warnings.push(result.warning);
      if (result.note) line.focusNote = result.note;
      if (result.focusTiming) line.focusTiming = result.focusTiming;
    }
    if (covered.startsWith("wholly")) line.warnings.push("FAIL - hidden behind the scan whenever it is in frame");
    if (covered.startsWith("covered while read")) line.warnings.push(`FAIL - ${covered}`);
    // A piece that is never wholly in frame (from its front) once finished cannot be read in the film.
    if (!sample.ground && !seenFinished(item.inFrame, item.done, item.f1)) {
      if (SCENIC.has(piece.kind)) line.warnings.push("FAIL - never in frame once lit: check its position and timing");
      else line.warnings.push("FAIL - never seen finished from the front: move it, turn it, or start it earlier");
    }
    if (sample.ground && item.groundAreaPx !== undefined) {
      line.groundAreaPx = item.groundAreaPx;
      if (item.done < item.f1 && item.groundAreaPx < 2000) line.warnings.push("Warning - ground footprint under 2,000 px2");
    } else if (sample.ground) line.missingFootprint = true;
    return line;
  });
}

export function formatReport(lines: CheckLine[], extra: Record<string, string[]>, headings: Record<string, string[]> = {}): string {
  return lines.flatMap(line => {
    const rows = [[line.name, ...(headings[line.name] ?? [])].join("  ")];
    // inFrame is when it is wholly in frame (from its front): a long floor piece can be seen yet never wholly
    const sizes = [line.inFrame === "never" ? "never wholly in frame" : `In frame ${line.inFrame}`];
    if (line.missingCaps) sizes.push("capitals not measured");
    if (line.missingFootprint) sizes.push("footprint not measured");
    if (line.capsPx !== undefined) sizes.push(`Capitals ${line.capsPx} px`);
    if (line.groundAreaPx !== undefined) sizes.push(`Ground footprint ${Math.floor(line.groundAreaPx)} px2`);
    rows.push("  " + sizes.join("; "));
    if (!line.covered.startsWith("covered while read")) rows.push("  Covered - " + line.covered);
    for (const warning of line.warnings) rows.push("  " + warning);
    if (line.focusNote) rows.push("  " + line.focusNote);
    for (const detail of extra[line.name] ?? []) rows.push("  " + detail);
    return rows.map(row => row.replace(/\s*[\r\n]+\s*/g, " "));
  }).join("\n");
}

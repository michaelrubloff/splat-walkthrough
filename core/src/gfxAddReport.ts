export type CheckLine = {
  name: string;
  inFrame: string;
  capsPx?: number;
  covered: string;
  groundAreaPx?: number;
  missingCaps?: true;
  missingFootprint?: true;
  warnings: string[];
};

type Piece = { name: string; kind: string; hasText: boolean };
type ProjectionItem = {
  name: string;
  inFrame: number[];
  /** Maximum 1080p footprint, added by the caller after projecting the ground polygon. */
  groundAreaPx?: number;
};
type CoverItem = { name: string; kind: string; ground: boolean; rows: [number, number][] };
export type CoverReport = { fps: number; step: number; items: CoverItem[] };

export type Box = [number, number, number, number];
export type TilePiece = { name: string; draws: number; done: number; cover?: number; selfLit: boolean; box?: Box };
type Pair = "ground" | "selflit" | "light";
type Tile = { piece: string; label: string; frame: number; gfx: boolean;
  role: "draws" | "done" | "cover" | Pair; check?: Pair; box?: Box };

export function buildTiles(pieces: TilePiece[], lightChecked: boolean): Tile[] {
  const tiles: Tile[] = [];
  for (const [index, p] of pieces.entries()) {
    for (const role of ["draws", "done", "cover"] as const) {
      const frame = p[role];
      if (frame !== undefined) tiles.push({ piece: p.name, label: `${p.name} ${role}`, frame, gfx: true, role });
    }
    const pair = (check: Pair, box?: Box) => {
      for (const gfx of [true, false]) tiles.push({ piece: p.name, label: `${p.name} ${check} ${gfx ? "on" : "off"}`,
        frame: p.done, gfx, role: check, check, ...(box && { box }) });
    };
    if (p.box) pair("ground", p.box);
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

export function coverage(item: CoverItem, fps: number, step: number): { text: string; frame?: number } {
  if (item.ground) return { text: "not tested (on the ground)" };
  let covered = 0, run = 0, longest = 0;
  let previousFrame = -Infinity, start = 0, first = 0, last = 0;
  for (const [time, fraction] of item.rows) {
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
  if (covered === 0) return { text: "no" };
  if (longest * step / fps < 0.5 && covered * 4 <= item.rows.length) return { text: "in passing" };
  const worst = item.rows.filter(([t]) => t >= first && t <= last).reduce((a, b) => b[1] > a[1] ? b : a);
  return { text: `covered while read ${timeRange(first, last)}`, frame: Math.round(worst[0] * fps) };
}

export function summarizeChecks(projection: unknown, exportText: string, cover: CoverReport, pieces: Piece[]): CheckLine[] {
  const data = projection as { fps: number; frames: number; items: ProjectionItem[] } | null;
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
    const covered = coverage(sample, cover.fps, cover.step).text;
    const line: CheckLine = { name: piece.name, inFrame: inFrameRuns(item.inFrame, data.fps), covered, warnings: [] };
    const caps = heights.get(piece.name);
    if (caps) {
      line.capsPx = caps.px;
      if (piece.hasText && caps.under18) line.warnings.push("FAIL — capitals under 18 px while read");
    } else if (piece.hasText) line.missingCaps = true;
    if (covered.startsWith("covered while read")) line.warnings.push(`FAIL — ${covered}`);
    if (sample.ground && item.groundAreaPx !== undefined) {
      line.groundAreaPx = item.groundAreaPx;
      if (item.groundAreaPx < 2000) line.warnings.push("Warning — ground footprint under 2,000 px²");
    } else if (sample.ground) line.missingFootprint = true;
    return line;
  });
}

export function formatReport(lines: CheckLine[], extra: Record<string, string[]>): string {
  return lines.flatMap(line => {
    const rows = [line.name, `  In frame ${line.inFrame}`, `  Covered — ${line.covered}`];
    const sizes: string[] = [];
    if (line.missingCaps) sizes.push("capitals not measured");
    if (line.missingFootprint) sizes.push("footprint not measured");
    if (line.capsPx !== undefined) sizes.push(`Capitals ${line.capsPx} px`);
    if (line.groundAreaPx !== undefined) sizes.push(`Ground footprint ${Math.floor(line.groundAreaPx)} px²`);
    if (sizes.length) rows.push("  " + sizes.join(" · "));
    if (line.warnings.length) rows.push("  " + line.warnings.join(" · "));
    if (Object.hasOwn(extra, line.name) && extra[line.name].length) rows.push("  " + extra[line.name].join(" · "));
    return rows.map(row => row.replace(/\s*[\r\n]+\s*/g, " "));
  }).join("\n");
}

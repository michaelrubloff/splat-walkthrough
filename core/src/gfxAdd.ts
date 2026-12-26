import { createRequire } from "node:module";
import { designsOf, itemNeedsFit, rankDesigns } from "./gfxDesign.ts";
import type { GfxConfig, GfxItem, P3, WallFit } from "./gfxPlan.ts";
import "./kinds/designs.ts";
import { NOT_FROM_NOTE, RECIPES, type Recipe, type RecipeInput, type SpanFit, type UV } from "./kinds/recipes.ts";
import { readPlace } from "./place.ts";
import type { Treatment } from "./themes.ts";

export const SENTINEL = "// gfx-add: new entries go above this line";
export const sentinelHint = `Add this line inside items: [ in src/gfxItems.ts:\n    ${SENTINEL}\nthen rerun`;
export type Piece = {
  note?: number; at?: UV; kind: string; design?: string; text?: string[]; glyphs?: string[];
  post?: boolean; mount?: "wall" | "hang"; src?: string; sourceNote?: number; logo?: string; alongWalk?: number; to?: UV; toNote?: number; target?: UV; targetNote?: number; t0?: number; ground?: number;
};
export type AddRequest = {
  pieces: Piece[]; dryRun: boolean; fields?: string; stillsOnly: boolean; noStills: boolean;
  set: { name: string; field: string; value: unknown }[];
  python?: string;
};
export type Note = {
  id: number; t: number; frame: number; text: string; point: (UV & { y: number }) | null; where?: UV;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function groundAgreement(samples: number[]) {
  const spread = Math.max(...samples) - Math.min(...samples);
  return { ok: samples.length > 0 && spread <= 0.03 + 1e-12, ground: median(samples), spread };
}

/**
 * The stop when the ground round a note disagrees (a step or a stair head beside the piece), with the fix offered: the
 * walk's own floor where the walker stood (`--ground`), or a note pinned over even floor.
 */
export function groundDisagreement(samples: number[], walkFloor: number, frame: number): string {
  const { spread } = groundAgreement(samples);
  const floor = walkFloor.toFixed(3);
  return `Ground samples differ by ${spread.toFixed(3)} m (limit 0.03 m): ${samples.map(g => g.toFixed(2)).join(", ")} m `
    + `round the note, a step or stairs. The walk's floor at frame ${frame} is ${floor} m: pass --ground ${floor} if the `
    + "piece stands on that floor, or pin the note over even floor.";
}

/** The kinds whose note is pinned on the ground they stand on (a label's is on its object, a sign's on or under what it hangs from). */
export const STANDS_AT_PIN: ReadonlySet<string> = new Set(["arrow", "route", "paint", "dimension", "title", "pylon"]);
const PIN_GROUND = 0.3; // m: a pin farther than this from the ground measured round it is not on that ground

/**
 * The stop for the ground measured round a note, if any: the samples disagree (groundDisagreement), or, for a piece
 * standing at its pin (`pin`, the pinned point's height), they agree more than 0.3 m from it. On the Chambers Street
 * stairs vclear builds a ground from a few stray splats below the step, and its three probes agree on it.
 */
export function groundStop(samples: number[], walkFloor: () => number, frame: number, pin?: number): string | undefined {
  const { ok, ground } = groundAgreement(samples);
  if (!ok) return groundDisagreement(samples, walkFloor(), frame);
  if (pin === undefined || !Number.isFinite(pin) || Math.abs(ground - pin) <= PIN_GROUND + 1e-9) return undefined;
  const off = pin - ground, at = pin.toFixed(3);
  return `Ground measured at ${ground.toFixed(3)} m round the note is ${Math.abs(off).toFixed(2)} m ${off > 0 ? "below" : "above"} the `
    + `pinned point (${at} m), more than the ${PIN_GROUND} m allowed (stray splats under stairs or a step?): pass --ground ${at} if `
    + "the piece stands where the note is pinned, or pin the note over even floor.";
}

/** One vclear point: its first overhead layer and the dense layers it lists (heights, lowest first). */
export type HangSample = { underside: number; layers?: number[] };
const HANG_AGREE = 0.3; // m: two points are on one structure when their layers are this close
const HANG_DENSE = 0.25; // a layer is dense with at least this share of the profile's peak

/** One 0.05 m bin of a vclear profile: its lower edge's height and the opacity in it. */
export type ProfileBin = readonly [height: number, opacity: number];

/**
 * The whole profile `vclear.py --profile` prints after a point's lines ("   profile: [[2.05, 9.1], [2.9, 310.4], ...]"),
 * or undefined for any other line. Its line for people stops at 400 characters, so a deck over a run of thin layers
 * (the Queensboro deck at 4.7 m) is only in this one.
 */
export function profileBins(line: string | undefined): ProfileBin[] | undefined {
  const match = /^\s*profile: (\[.*\])\s*$/.exec(line ?? "");
  if (!match) return undefined;
  const bins: unknown = JSON.parse(match[1]);
  if (!Array.isArray(bins) || !bins.every(b => Array.isArray(b) && b.length === 2 && b.every(finite))) {
    throw new Error(`vclear printed a profile that is not [height, opacity] pairs: ${match[1].slice(0, 80)}`);
  }
  return bins as ProfileBin[];
}

/** The dense layers of a profile (vclear's bins, or its line for people "2.5:9 2.9:310 ..."), lowest first. */
export function denseLayers(profile: string | readonly ProfileBin[]): number[] {
  const bins = typeof profile === "string"
    ? [...profile.matchAll(/(\d+(?:\.\d+)?):(\d+)/g)].map(m => [Number(m[1]), Number(m[2])] as const)
    : profile;
  const peak = Math.max(0, ...bins.map(([, count]) => count));
  return bins.filter(([, count]) => count >= HANG_DENSE * peak).map(([height]) => height).sort((a, b) => a - b);
}

const OVERHEAD = 2.2; // m above the ground: a click this high is on what to hang from
const clickedOverhead = (ground: number, point: { y: number } | null | undefined) =>
  !!point && Number.isFinite(point.y) && point.y >= ground + OVERHEAD;

export const HANG_WITHIN = 6; // m: what a sign, a board or a screen hangs from is at most this far above the ground at the click

/**
 * Whether a piece can hang from `underside` (signHang's answer): the click itself was overhead, or the underside is at
 * most 6 m above the ground at the click. Notes are mostly clicked on the floor, so the ground is what counts, not the
 * clicked point (a 2.9 m ceiling or a 4.8 m deck over a floor click both hang it).
 */
export function hangReach(ground: number, point: { y: number } | null | undefined, underside: number): { ok: boolean; why: string } {
  if (clickedOverhead(ground, point) && Math.abs(underside - point!.y) < 1e-9) return { ok: true, why: "the click is overhead" };
  const rise = underside - ground;
  if (rise <= HANG_WITHIN + 1e-9) return { ok: true, why: `an underside ${underside.toFixed(2)} m is ${rise.toFixed(2)} m above the ground` };
  return { ok: false, why: `the nearest underside is ${rise.toFixed(2)} m above the ground (more than ${HANG_WITHIN} m)` };
}

/**
 * What a sign hangs from. A click overhead (2.2 m or more above the ground) is the user pointing at it: its height.
 * Otherwise the lowest dense layer two of the points agree on within 0.3 m, not the first thin layer (cables, another
 * sign); where the points disagree (girders), the middle point's own, which sits at the clicked u,v. The samples are
 * the clicked point first. None when nothing dense is overhead.
 */
export function signHang(ground: number, point: { y: number } | null | undefined, samples: HangSample[]): number | undefined {
  if (clickedOverhead(ground, point)) return point!.y;
  const layersOf = (s: HangSample) =>
    (s.layers?.length ? s.layers : Number.isFinite(s.underside) ? [s.underside] : []).filter(h => h > ground + 1);
  const all = samples.map(layersOf);
  const heights = all.flat().sort((a, b) => a - b);
  for (const c of heights) {
    const near = all.flatMap(layers => {
      const hit = layers.filter(h => Math.abs(h - c) <= HANG_AGREE).sort((a, b) => Math.abs(a - c) - Math.abs(b - c))[0];
      return hit === undefined ? [] : [hit];
    });
    if (near.length >= 2) return median(near);
  }
  return all[0]?.[0];
}

export type PaintGrid = {
  ns: number; nd: number; step: number; hMed: (number | null)[]; hTop: (number | null)[];
  from: [number, number]; to: [number, number]; origin?: [number, number]; captured?: number[];
};

// Project the true grid origin. roadsurface rounds the number of rows/columns up.
function stripAxes(grid: PaintGrid) {
  const du = grid.to[0] - grid.from[0], dv = grid.to[1] - grid.from[1];
  const length = Math.hypot(du, dv);
  if (!length) throw new Error("Ground strip needs distinct endpoints");
  if (!grid.origin) return { length, s0: (length - (grid.ns - 1) * grid.step) / 2,
    d0: -(grid.nd - 1) * grid.step / 2 };
  const x = grid.origin[0] - grid.from[0], y = grid.origin[1] - grid.from[1];
  return { length, s0: (x * du + y * dv) / length, d0: (y * du - x * dv) / length };
}

export function capturedAtStart(grid: PaintGrid, ground: number) {
  const { s0, d0 } = stripAxes(grid);
  const k = Math.round(-d0 / grid.step) * grid.ns + Math.round(-s0 / grid.step);
  const height = grid.hMed[k];
  return grid.captured?.[k] === 1 && height != null && Math.abs(height - ground) <= 0.08 + 1e-5;
}

export function laneLevelCut(grid: PaintGrid, ground: number) {
  const { length, s0, d0 } = stripAxes(grid);
  // With an even number of rows the line can run exactly between two cell centers.
  const middle = -d0 / grid.step;
  const rows = [...new Set([Math.round(middle - 0.0001 / grid.step), Math.round(middle + 0.0001 / grid.step)])];
  for (let i = 0; i < grid.ns; i++) {
    const s = s0 + i * grid.step;
    if (s < -0.0001 || s > length + 0.0001) continue;
    for (const row of rows) {
      const k = row * grid.ns + i, h = grid.hMed[k];
      if (grid.captured?.[k] && h != null && Math.abs(h - ground) > 0.10 + 1e-12) {
        const change = Math.max(0, Math.min(length, s));
        return { change, stop: Math.max(0, change - 0.15) };
      }
    }
  }
}

export function groundQuality(grid: PaintGrid, lane: number) {
  const { ns, nd, step, captured } = grid;
  const { length, s0, d0 } = stripAxes(grid);
  const heights: number[] = [];
  const uncaptured: [number, number][] = [];
  if (captured && captured.length !== ns * nd) throw new Error("Incomplete roadsurface capture mask");
  let total = 0, seen = 0;
  // Allow for the tool's rounded room coordinates in the JSON.
  const epsilon = 0.0001;
  for (let i = 0; i < ns; i++) {
    const s = s0 + i * step;
    if (s < -epsilon || s > length + epsilon) continue;
    let missing = false;
    for (let j = 0; j < nd; j++) {
      if (Math.abs(d0 + j * step) > lane / 2 + epsilon) continue;
      const k = j * ns + i, h = grid.hMed[k];
      if (h != null && Number.isFinite(h)) heights.push(h);
      if (!captured) continue;
      total++;
      if (captured[k]) seen++;
      else missing = true;
    }
    if (missing) {
      const lo = Math.max(0, s - step / 2), hi = Math.min(length, s + step / 2);
      const previous = uncaptured.at(-1);
      if (previous && lo <= previous[1] + epsilon) previous[1] = hi;
      else uncaptured.push([lo, hi]);
    }
  }
  const middle = median(heights);
  const outlierCells = heights.filter(h => h - middle > 0.05 + 1e-12).length;
  return { coverage: total ? seen / total : null, uncaptured, outlierCells };
}

/**
 * The width of ground a paint's lettering needs measured across its strip: twice the farthest a corner of its page
 * (src/gfxPlan.ts paintLayout: `room` lays the page's x right along `width`, its y down along `height`) lies from the
 * strip's line. A note's words run across the walk, so that is their width; their height runs along the strip.
 */
export function paintLane(layout: { room: (x: number, y: number) => [number, number]; width: number; height: number },
    line: { from: UV; to: UV }): number {
  const du = line.to.u - line.from.u, dv = line.to.v - line.from.v, length = Math.hypot(du, dv);
  if (!(length > 0)) throw new Error("A paint strip needs distinct endpoints");
  const across = (x: number, y: number) => {
    const [u, v] = layout.room(x, y);
    return Math.abs((v - line.from.v) * du - (u - line.from.u) * dv) / length;
  };
  const w = layout.width / 2, h = layout.height / 2;
  return 2 * Math.max(across(-w, -h), across(w, -h), across(-w, h), across(w, h));
}

/** A paint's floor as tools/roadsurface.py wrote it: the grid, with the note that says how, and the holes it cuts. */
type PaintGround = PaintGrid & { note?: string; holes?: { u: number; v: number; r: number; source?: string }[] };

/**
 * What to tell the user when an edit (a larger `cap`, longer `lines`) makes a paint's words wider across the walk
 * (`lane`, paintLane's) than the floor measured for them when the note was added: the grid reaches as far each side of
 * the strip's line as roadsurface was asked (`--half`), and the paint's sampler holds the edge beyond. Undefined while
 * the words are within it. The piece stays as built; the warning gives both widths and the roadsurface run, with
 * `python`, that measures the floor as gfx-add would for these words (half their width and 0.3 m each side), in the
 * grid's own slab and with the holes given by hand.
 */
export function paintGroundWarning(name: string, lane: number, grid: PaintGround, python: string): string | undefined {
  const { d0 } = stripAxes(grid);
  const width = 2 * Math.min(-d0, d0 + (grid.nd - 1) * grid.step);
  if (!(lane > width + 1e-6)) return undefined;
  const half = Math.ceil((lane / 2 + 0.3) * 1000 - 1e-6) / 1000;
  const slab = /\bslab (\S+?,\S+?) m\b/.exec(grid.note ?? "")?.[1];
  const holes = (grid.holes ?? []).filter(h => h.source === "given").map(h => ` --hole ${h.u},${h.v},${h.r}`).join("");
  const rerun = `${python} -I tools/roadsurface.py ${grid.from.join(",")} ${grid.to.join(",")} --name ${name} --half ${half}`
    + (slab ? ` --slab ${slab}` : "") + holes;
  return `the words are ${lane.toFixed(2)} m across the walk, wider than the ${width.toFixed(2)} m of floor measured for them `
    + "when the note was added: the outer letters take the edge's height and light, and no cover cutouts. To measure the "
    + `floor as wide as the words: ${rerun}; then node scripts/gfx-add.mts --stills-only`;
}

export function walkPath(poses: { pos: [number, number, number] }[], fromFrame: number): UV[] {
  // The starter has no scene.json until it becomes a project. Load the room only for walk operations.
  const { worldToRoom } = createRequire(import.meta.url)("./room.ts") as typeof import("./room.ts");
  return poses.slice(Math.max(0, Math.min(poses.length - 1, fromFrame))).map(({ pos }) => {
    const [u, v] = worldToRoom(pos[0], pos[2]);
    return { u, v };
  });
}

const distance = (a: UV, b: UV) => Math.hypot(b.u - a.u, b.v - a.v);
const towards = (a: UV, b: UV, k: number) => ({ u: a.u + k * (b.u - a.u), v: a.v + k * (b.v - a.v) });

export function lastHeading(path: UV[]): UV {
  let remaining = 1;
  const end = path.at(-1);
  if (end) {
    let start = end;
    for (let i = path.length - 2; i >= 0 && remaining > 0; i--) {
      const leg = distance(path[i], path[i + 1]);
      if (leg === 0) continue;
      start = towards(path[i + 1], path[i], Math.min(1, remaining / leg));
      remaining -= leg;
    }
    const len = distance(start, end);
    if (len > 0) return { u: (end.u - start.u) / len, v: (end.v - start.v) / len };
  }
  throw new Error("The walk has no heading here. Give an explicit endpoint or target.");
}

export function nextTurnTarget(path: UV[], anchor: UV, future: (UV & { frame: number })[]): UV | "nextTurn" | undefined {
  // Project the anchor onto the remaining sampled walk. Waypoint frames index this same distance clock.
  const distances = [0];
  let closest = Infinity, anchorDistance = 0;
  for (let i = 1; i < path.length; i++) {
    const previous = path[i - 1], point = path[i];
    const leg = distance(previous, point);
    const fraction = leg ? Math.max(0, Math.min(1, ((anchor.u - previous.u) * (point.u - previous.u)
      + (anchor.v - previous.v) * (point.v - previous.v)) / (leg * leg))) : 0;
    const offset = distance(anchor, towards(previous, point, fraction));
    if (offset < closest) {
      closest = offset;
      anchorDistance = distances[i - 1] + leg * fraction;
    }
    distances.push(distances[i - 1] + leg);
  }
  const index = future.findIndex(p => distances[p.frame] - anchorDistance >= 2 - 1e-9);
  if (index === 0) return "nextTurn";
  if (index > 0) return { u: future[index].u, v: future[index].v };
}

export function alongWalk(path: UV[], start: UV, length: number, fullPath = path) {
  if (!(length > 0)) throw new Error("--along-walk needs a positive length in meters.");
  let followed = 0;
  const points = [start];
  for (let i = 1; i < path.length && followed < length; i++) {
    const leg = distance(path[i - 1], path[i]);
    const take = Math.min(leg, length - followed);
    if (!leg) continue;
    const p = towards(path[i - 1], path[i], take / leg);
    points.push({ u: start.u + (p.u - path[0].u), v: start.v + (p.v - path[0].v) });
    followed += take;
  }
  let to = points.at(-1)!;
  const extended = length - followed;
  let note: string | undefined;
  if (extended > 1e-9) {
    const heading = lastHeading(fullPath);
    to = { u: to.u + heading.u * extended, v: to.v + heading.v * extended };
    note = `Followed ${followed.toFixed(2)} m of walk, extended ${extended.toFixed(2)} m along the last heading.`;
  }
  const du = to.u - start.u, dv = to.v - start.v, chord2 = du * du + dv * dv;
  let stray = 0;
  for (const p of points) {
    const k = chord2 ? ((p.u - start.u) * du + (p.v - start.v) * dv) / chord2 : 0;
    stray = Math.max(stray, distance(p, towards(start, to, Math.max(0, Math.min(1, k)))));
  }
  return { to, followed, extended, stray, note };
}

function numberArg(flag: string, arg: string): number {
  const value = Number(arg);
  if (!arg.trim() || !Number.isFinite(value)) throw new Error(`${flag} needs a finite number`);
  return value;
}

function coordinate(flag: string, arg: string): UV {
  const pair = arg.split(",");
  if (pair.length !== 2) throw new Error(`${flag} needs u,v`);
  return { u: numberArg(flag, pair[0]), v: numberArg(flag, pair[1]) };
}

function noteId(flag: string, arg: string): number {
  const id = numberArg(flag, arg);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error(`${flag} needs a positive note ID`);
  return id;
}

function parseSet(arg: string): AddRequest["set"][number] {
  const match = /^([\w-]+)\.([a-zA-Z]\w*)=([\s\S]+)$/.exec(arg);
  if (!match) throw new Error("--set needs <name>.<field>=<value>");
  const [, name, field, raw] = match;
  let value: unknown = raw;
  try { value = JSON.parse(raw); } catch { /* Accept unquoted words such as paintedLane. */ }
  return { name, field, value };
}

export function parseArgs(argv: string[]): AddRequest {
  const request: AddRequest = { pieces: [], dryRun: false, stillsOnly: false, noStills: false, set: [] };
  let piece: Piece | undefined;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--dry-run") { request.dryRun = true; continue; }
    if (flag === "--stills-only") { request.stillsOnly = true; continue; }
    if (flag === "--no-stills") { request.noStills = true; continue; }
    if (flag === "--post") {
      if (!piece) throw new Error("Start a piece with --note or --at before --post");
      piece.post = true;
      continue;
    }
    const arg = argv[++i];
    if (arg === undefined || arg.startsWith("--")) throw new Error(`${flag} needs a value`);
    if (flag === "--fields") { request.fields = arg; continue; }
    if (flag === "--set") { request.set.push(parseSet(arg)); continue; }
    if (flag === "--python") { request.python = arg; continue; }
    if (flag === "--note" || flag === "--at") {
      piece = flag === "--note" ? { note: noteId(flag, arg), kind: "" } : { at: coordinate(flag, arg), kind: "" };
      request.pieces.push(piece);
      continue;
    }
    if (!piece) throw new Error(`Start a piece with --note or --at before ${flag}`);
    switch (flag) {
      case "--mount":
        if (arg !== "wall" && arg !== "hang") throw new Error("--mount needs wall or hang");
        piece.mount = arg;
        break;
      case "--src": piece.src = arg; break;
      case "--source-note": piece.sourceNote = noteId(flag, arg); break;
      case "--logo": piece.logo = arg; break;
      case "--kind":
        if (piece.kind) throw new Error("Give --kind only once per piece.");
        if (!arg.trim()) throw new Error("--kind needs a graphic kind.");
        piece.kind = arg;
        break;
      case "--design": piece.design = arg; break;
      case "--text": (piece.text ??= []).push(arg); break;
      case "--glyph": (piece.glyphs ??= []).push(arg); break;
      case "--ground": piece.ground = numberArg(flag, arg); break;
      case "--t0": piece.t0 = numberArg(flag, arg); break;
      case "--along-walk": piece.alongWalk = numberArg(flag, arg); break;
      case "--to": piece.to = coordinate(flag, arg); break;
      case "--to-note": piece.toNote = noteId(flag, arg); break;
      case "--target": piece.target = coordinate(flag, arg); break;
      case "--target-note": piece.targetNote = noteId(flag, arg); break;
      default: throw new Error(`Unknown flag ${flag}`);
    }
  }
  if (request.stillsOnly && (request.noStills || request.pieces.length)) {
    throw new Error("--stills-only takes existing entries or --set edits");
  }
  for (const [i, item] of request.pieces.entries()) {
    if (item.kind) continue;
    const previous = request.pieces[i - 1];
    const hint = item.note && previous?.kind === "arrow" ? " Use --target-note <N> to aim the previous arrow."
      : item.note && ["paint", "route", "ticker", "festoon"].includes(previous?.kind) ? " Use --to-note <N> to end the previous piece." : "";
    throw new Error(`Each --note or --at starts a piece and needs --kind.${hint}`);
  }
  return request;
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const uv = (v: unknown): v is UV => record(v) && finite(v.u) && finite(v.v);
const pickedPoint = (v: unknown): v is UV & { y: number } => uv(v) && "y" in v && finite(v.y);

export function readNotes(json: unknown): Note[] {
  if (!record(json) || !Array.isArray(json.notes)) throw new Error("review/notes.json needs a notes array");
  return json.notes.map((n: unknown) => {
    if (!record(n) || !finite(n.id) || !finite(n.t) || !finite(n.frame) || typeof n.text !== "string") {
      throw new Error("Invalid review note (expected id, t, frame and text)");
    }
    const { point, where } = n;
    if (point !== null && !pickedPoint(point)) throw new Error(`Invalid point in note ${n.id}`);
    if (where !== undefined && !uv(where)) throw new Error(`Invalid where in note ${n.id}`);
    return { id: n.id, t: n.t, frame: n.frame, text: n.text,
      point: point && { u: point.u, v: point.v, y: point.y },
      ...(where && { where: { u: where.u, v: where.v } }) };
  });
}

export function anchorOf(notes: Note[], id: number): { anchor: UV; t: number } | { ask: string } {
  const note = notes.find(n => n.id === id);
  if (!note) return { ask: `There is no note ${id}. Which pinned note should I use?` };
  if (!note.point) return { ask: `Note ${id} has no clicked point. Could you pin the spot in the review window?` };
  return { anchor: { u: note.point.u, v: note.point.v }, t: note.t };
}

/**
 * Where a board (or a screen) goes: as asked (--mount), else on the wall when wallat accepts the click as one (`wallOk`,
 * ruling R15), else hung when hangReach accepts what was measured overhead (`underside`, signHang's answer: the click
 * overhead, or an underside within 6 m above the ground at the click), else on the wall.
 */
export function boardMount(requested: "wall" | "hang" | undefined, point: { y: number } | null | undefined, ground: number | undefined,
    underside: number | undefined, wallOk?: boolean): { mount: "wall" | "hang"; why: string } {
  if (requested) return { mount: requested, why: `--mount ${requested}` };
  if (wallOk) return { mount: "wall", why: "wallat accepts the click as a wall" }; // ruling R15: a wall wins
  if (underside === undefined || !Number.isFinite(underside)) return { mount: "wall", why: "nothing to hang from overhead" };
  const reach = hangReach(ground ?? 0, point, underside);
  return { mount: reach.ok ? "hang" : "wall", why: reach.why };
}

/**
 * A piece that hangs on a wall is measured from the point its note was pinned at, on the wall itself. A board or a
 * screen from a note needs that point either way: on the wall, or under what it hangs from. Without one it can still
 * hang at a spot the user gives, started with --at in place of the note (at the note's moment).
 */
export function wallPoint(notes: Note[], piece: Pick<Piece, "note" | "kind">): P3 {
  if (piece.note === undefined) {
    throw new Error(`${piece.kind} goes on a wall: start it with --note N, a note pinned on the wall itself`);
  }
  const note = notes.find(n => n.id === piece.note);
  if (!note) throw new Error(`There is no note ${piece.note}. Which pinned note should I use?`);
  if (!note.point && (piece.kind === "board" || piece.kind === "screen" || piece.kind === "lantern")) {
    throw new Error(`note ${piece.note} has no point on the scan: ${aKind(piece.kind)} needs one. Pin the note on the wall itself, `
      + `or on the floor under what it hangs from; or start the piece with --at <u,v> --t0 ${note.t} --mount hang instead of `
      + `--note ${piece.note} to hang it there`);
  }
  if (!note.point) throw new Error(`note ${piece.note} has no point on the scan: pin it on the wall itself`);
  return note.point;
}

/** tools/wallat.py's arguments: the wall at `point`, its normal turned toward `toward` (where the walker stands). */
export function wallArgs(point: P3, toward: UV): string[] {
  return [`${point.u},${point.v},${point.y}`, "--toward", `${toward.u},${toward.v}`, "--json"];
}

/** The fit tools/wallat.py --json prints (its last line). */
export function readWallFit(stdout: string): WallFit {
  const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  let fit: unknown;
  try { fit = JSON.parse(line); } catch { /* reported below */ }
  const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(finite);
  if (!record(fit) || !numbers(fit.at, 3) || !numbers(fit.normal, 2) || !numbers(fit.along, 2) || !finite(fit.ground)
      || !finite(fit.width) || !finite(fit.top) || !finite(fit.rms) || !(fit.r === undefined || finite(fit.r))
      || !(fit.clutter === undefined || finite(fit.clutter))) {
    throw new Error(`wallat printed no wall fit: ${line}`);
  }
  const [u, v, y] = fit.at;
  return { at: { u, v, y }, normal: { u: fit.normal[0], v: fit.normal[1] }, along: { u: fit.along[0], v: fit.along[1] },
    ground: fit.ground, width: fit.width, top: fit.top, rms: fit.rms, ...(fit.r !== undefined && { r: fit.r }),
    ...(fit.clutter !== undefined && { clutter: fit.clutter }) };
}

/** A recipe's `at` (the note's clicked point) and, when it measures "wall", the wall fitted there by `wallat`. */
export function wallInputs(recipe: Pick<Recipe, "measures">, point: P3 | null | undefined, toward: UV,
    wallat: (args: string[]) => string): Pick<RecipeInput, "at" | "wall"> {
  if (!recipe.measures.includes("wall")) return point ? { at: point } : {};
  if (!point) throw new Error("a wall piece needs a note pinned on the wall itself");
  return { at: point, wall: readWallFit(wallat(wallArgs(point, toward))) };
}

/** tools/spanclear.py's arguments: a cable from `a` to `b`, its sag, and how far under it the middle of the glass is. */
export const spanArgs = (a: P3, b: P3, sag: number, drop: number): string[] =>
  [...[a, b].map(p => `${p.u},${p.v},${p.y}`), "--sag", String(sag), "--drop", String(drop), "--json"];

/** What tools/spanclear.py --json prints (its last line). */
export function readSpan(stdout: string): SpanFit {
  const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  let fit: unknown;
  try { fit = JSON.parse(line); } catch { /* reported below */ }
  if (!record(fit) || !Array.isArray(fit.held) || fit.held.length !== 2 || !fit.held.every(finite) || !Array.isArray(fit.hits)
      || !fit.hits.every(h => record(h) && (h.what === "cable" || h.what === "bulbs") && finite(h.from) && finite(h.to))
      || !(fit.floor === null || finite(fit.floor)) || !finite(fit.unmeasured) || !finite(fit.samples) || !finite(fit.sag)) {
    throw new Error(`spanclear printed no span: ${line}`);
  }
  const { held, hits, floor, unmeasured, samples, sag } = fit as SpanFit;
  return { held, hits: hits.map(({ what, from, to }) => ({ what, from, to })), floor, unmeasured, samples, sag };
}

export const SPAN_HELD = 5; // opacity within 0.15 m of an end: real pins gave 15 and more, points in the air 0
/** Why a string of lights cannot be fixed there, if it cannot: an end with nothing under it would hang in the air. */
export function spanRefusal(span: SpanFit, ends: [string, string]): string | undefined {
  const loose = ends.filter((_, i) => span.held[i] < SPAN_HELD);
  return loose.length ? `${loose.join(" and ")} ${loose.length > 1 ? "hold" : "holds"} on nothing here: pin it on the wall, column or beam itself` : undefined;
}

const PLATE_FACING = Math.cos(Math.PI / 3), PLATE_SNAP = 0.1;
/**
 * A string's end on the wall wallat fitted at its pin, where the cable leaves it within 60 degrees of square: the wall's
 * normal, and the pin moved onto the wall's visible front when that is within 0.1 m. Undefined otherwise (an eye bolt).
 */
export function endOnWall(pin: P3, other: P3, wall: WallFit): { at: P3; normal: UV } | undefined {
  const du = other.u - pin.u, dv = other.v - pin.v, len = Math.hypot(du, dv);
  if (!(len > 0) || (du * wall.normal.u + dv * wall.normal.v) / len < PLATE_FACING) return undefined;
  const near = Math.hypot(wall.at.u - pin.u, wall.at.v - pin.v) <= PLATE_SNAP;
  return near ? { at: { u: wall.at.u, v: wall.at.v, y: pin.y }, normal: wall.normal } : undefined;
}

/**
 * What to tell the user about a piece wider than the flat wall it is on, or reaching above it. It stays at the pin.
 * What stands in front of the wall or behind it (`clutter`) is wallat's to say: gfx-add passes its stderr on.
 */
export function wallWarnings(wall: WallFit, pieceW: number, pieceTop: number): string[] {
  const warnings: string[] = [];
  if (pieceW > wall.width + 1e-9) {
    warnings.push(`wider than the flat wall here (${wall.width.toFixed(2)} m): make it narrower or move it`);
  }
  if (pieceTop > wall.top + 1e-9) {
    warnings.push(`taller than the wall here (clear to ${wall.top.toFixed(2)} m): make it smaller or move it`);
  }
  return warnings;
}

export function preconditionWarnings(state: string, brand: unknown): string[] {
  const warnings: string[] = [];
  if (!/^[ \t]*(?:[-*][ \t]+)?Approved by the user:[^\r\n]*\bmotion\b/im.test(state)) {
    warnings.push("The walk is not approved yet. Check the pieces again after approval.");
  }
  if (record(brand) && Object.hasOwn(brand, "PLACEHOLDER")) warnings.push("The brand still uses placeholder colours.");
  return warnings;
}

export function engineRefusal(engine: string, kind: string, design: string | undefined, fit: boolean): string | null {
  if (Object.hasOwn(NOT_FROM_NOTE, kind)) return NOT_FROM_NOTE[kind as keyof typeof NOT_FROM_NOTE] ?? null;
  if (!Object.hasOwn(RECIPES, kind)) return `Unknown graphic kind "${kind}". Choose one of ${Object.keys(RECIPES).join(", ")}.`;
  if (engine.toLowerCase() === "playcanvas" && itemNeedsFit({ fit } as GfxConfig, { kind, design } as GfxItem)) {
    return `PlayCanvas cannot draw ${kind} (${design ?? "default"}) with fitting. Use Radix in Remotion or HyperFrames.`;
  }
  return null;
}

// The piece flags and the kinds that take them (`only`), or that do not (`not`); every kind takes --kind, --design and --t0.
// Run-wide flags (--python, --dry-run, --set and the rest) belong to no piece and are never refused here.
const FLAG_KINDS: { key: keyof Piece; flag: string; only?: string[]; not?: string[] }[] = [
  { key: "post", flag: "--post", only: ["label"] },
  { key: "src", flag: "--src", only: ["screen"] },
  { key: "mount", flag: "--mount", only: ["board", "screen", "lantern"] },
  { key: "target", flag: "--target", only: ["arrow"] },
  { key: "targetNote", flag: "--target-note", only: ["arrow"] },
  { key: "to", flag: "--to", only: ["route", "paint"] },
  { key: "toNote", flag: "--to-note", only: ["route", "paint", "ticker", "festoon"] },
  { key: "alongWalk", flag: "--along-walk", only: ["route", "paint"] },
  { key: "glyphs", flag: "--glyph", only: ["paint", "neon", "pylon", "gather", "projection", "swarm"] },
  { key: "sourceNote", flag: "--source-note", only: ["gather"] },
  { key: "logo", flag: "--logo", only: ["gather", "projection", "swarm"] },
  { key: "text", flag: "--text", not: ["arrow", "route", "screen", "festoon", "lantern"] },
  { key: "ground", flag: "--ground", not: ["neon", "blade", "marquee", "ticker", "festoon"] },
];
const aKind = (kind: string) => (kind === "arrow" ? "an " : "a ") + (kind === "paint" ? "paint strip" : kind);
const orList = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items.at(-1)}` : items[0];

function flagHint(kind: string, flag: string): string {
  if (kind === "arrow" && ["--to", "--to-note", "--along-walk"].includes(flag)) return ". Use --target <u,v> or --target-note <N> to aim an arrow.";
  if ((kind === "route" || kind === "paint") && flag.startsWith("--target")) return ". Use --to <u,v>, --to-note <N> or --along-walk <m> to end a path.";
  if (kind === "ticker" && (flag === "--to" || flag === "--along-walk")) return ". A ticker takes its other end from --to-note only.";
  if (kind === "festoon" && (flag === "--to" || flag === "--along-walk")) return ". A festoon takes its other end from --to-note only.";
  if (kind === "screen" && flag === "--text") return ": it shows the clip given with --src";
  if (flag === "--ground") return kind === "ticker" || kind === "festoon" ? ": it runs between its two notes' points" : ": it goes on the wall at the pin";
  return "";
}

/**
 * The refusal for a flag the piece's kind does not take, if any: a flag given to the wrong kind is never dropped
 * silently (an arrow given --to-note pointed at the next turn instead). An unknown kind is the engine check's to refuse.
 */
export function flagRefusal(piece: Piece): string | undefined {
  if (!Object.hasOwn(RECIPES, piece.kind)) return undefined;
  for (const { key, flag, only, not } of FLAG_KINDS) {
    if (piece[key] === undefined || piece[key] === false) continue;
    if (only && !only.includes(piece.kind)) {
      const added = only.filter(kind => Object.hasOwn(RECIPES, kind)); // name no kind the helper would refuse
      if (!added.length) return `${flag} is for ${orList(only.map(aKind))}, which this helper does not add yet`;
      return `${flag} only applies to ${orList(added.map(aKind))}${flagHint(piece.kind, flag)}`;
    }
    if (not?.includes(piece.kind)) return `${aKind(piece.kind)} takes no ${flag}${flagHint(piece.kind, flag)}`;
  }
  return undefined;
}

export function pieceName(note: number | undefined, kind: string, index: number, taken: ReadonlySet<string> = new Set()): string {
  // A piece without a note takes the first at<N>-<kind> from N = index + 1 on that no other piece has.
  while (note === undefined && taken.has(`at${index + 1}-${kind}`)) index++;
  return `${note === undefined ? "at" + (index + 1) : "note" + note}-${kind}`;
}

/**
 * The design for a piece: the one given, else the place's best (its sheet described) or the kind's default, among
 * those the engine draws (engineRefusal): PlayCanvas draws a route as ribbon even at a station. When the engine draws
 * none of the kind's designs, the pick stands and the engine check refuses it.
 */
export function chooseDesign(kind: string, given: string | undefined, place: unknown, treatments: string[], engine = "", fit = false):
    { design: string | undefined; note?: string } {
  if (given !== undefined) return { design: given };
  const drawn = (id: string) => engineRefusal(engine, kind, id, fit) === null;
  const sheet = readPlace({ name: "", measured: null, ...(record(place) ? place : {}) });
  if (sheet.era || sheet.setting || sheet.materials?.length || sheet.mood || sheet.location) {
    const ranked = rankDesigns(kind, sheet, treatments as Treatment[]).map(d => d.id);
    const design = ranked.find(drawn) ?? ranked[0];
    if (design === ranked[0]) return { design };
    const which = engine.toLowerCase() === "playcanvas" ? "PlayCanvas" : engine;
    return { design, note: `${which} draws ${design} of the ${kind} designs; ${ranked[0]} suits the place best (Radix in Remotion or HyperFrames draws it).` };
  }
  const ids = designsOf(kind).map(d => d.id);
  const design = ids.find(drawn) ?? ids[0];
  return { design, note: `Using the default design ${design} for ${kind}. Describe the scouting stills in src/place.json (see guide-graphics-reference.md#place-sheet).` };
}

// A field's type when the piece does not have it yet (the shared fields); its own fields carry theirs in their value.
const SET_TYPES: Record<string, unknown> = { t0: 0, until: 0, seed: 0, design: "" };
// A field that takes more than its current value's type: an arrow aims at the next turn or at a point.
const SET_ALSO: Record<string, (value: unknown) => boolean> = { target: value => value === "nextTurn" || uv(value) };

/**
 * Why `--set <name>.<field>=<value>` cannot go in, if it cannot: the value is not of the field's type, read from the
 * field's own value (`current`): a number, words, true or false, a list of them, a point {u, v[, y]} or an object. A
 * field the piece lacks is checked only when its type is known (t0, until, seed, design).
 */
export function setValueProblem(name: string, field: string, current: unknown, value: unknown): string | undefined {
  const like = current ?? SET_TYPES[field];
  if (like === undefined || like === null || SET_ALSO[field]?.(value)) return undefined;
  const example = (text: string) => current === undefined ? "" : text;
  const quotes = ". In PowerShell 5.1 write each inner quote as \\\"";
  let type: string, ok: boolean, hint = "";
  if (typeof like === "number") [type, ok] = [`a number${example(` (like ${like})`)}`, finite(value)];
  else if (typeof like === "boolean") [type, ok] = ["true or false", typeof value === "boolean"];
  else if (typeof like === "string") [type, ok, hint] = [`words${example(` (a string, like ${JSON.stringify(like)})`)}`, typeof value === "string", quotes];
  else if (Array.isArray(like)) {
    const of = like.length ? typeof like[0] : undefined;
    type = `${of === "string" ? "a list of strings" : of === "number" ? "a list of numbers" : "a list"}${example(` (JSON, like ${JSON.stringify(like)})`)}`;
    ok = Array.isArray(value) && (of === undefined || value.every(v => typeof v === of && (of !== "number" || finite(v))));
    hint = quotes;
  } else if (uv(like)) {
    type = `a point${example(` (JSON, like ${JSON.stringify(like)})`)}`;
    ok = uv(value) && (!finite((like as { y?: unknown }).y) || pickedPoint(value));
    hint = quotes;
  } else [type, ok, hint] = [`an object${example(` (JSON, like ${JSON.stringify(like)})`)}`, record(value), quotes];
  return ok ? undefined : `${name}.${field} takes ${type}, not ${JSON.stringify(value)}${hint}`;
}

export function applySet(saved: RecipeInput, field: string, value: unknown): RecipeInput {
  if (["name", "kind", "__proto__", "constructor", "prototype"].includes(field)) throw new Error(`Cannot change ${field}`);
  return { ...saved, set: { ...saved.set, [field]: value } };
}

/** Only a board changes grid units and cell pitch with its design. Compare after all edits. */
export function rebuildInput(recipe: Recipe, saved: RecipeInput, edited: RecipeInput): RecipeInput {
  const original = saved.set?.design ?? saved.design ?? designsOf(recipe.kind)[0]?.id;
  if (recipe.kind === "board" && edited.set?.design !== undefined && edited.set.design !== original) {
    return { ...edited, sized: undefined, rebuild: false };
  }
  return { ...edited, rebuild: true };
}

export function insertEntries(source: string, entries: { name: string; src: string }[], imports: string[]):
    { text: string } {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/(?<=\n)/);
  let sentinel = lines.findIndex(line => line.trim() === SENTINEL);
  if (sentinel < 0) throw new Error(sentinelHint);
  const indent = lines[sentinel].slice(0, lines[sentinel].indexOf(SENTINEL));
  const additions = [...new Set(imports)].filter(line => !lines.some(existing => existing.trimEnd() === line));
  const blocks = entries.map(({ name, src }) => {
    if (!/^[\w-]+$/.test(name)) throw new Error(`Invalid graphic name "${name}"`);
    const begin = indent + "// gfx-add: begin " + name, end = indent + "// gfx-add: end " + name;
    return [begin, ...(src.trimEnd() + ",").split(/\r?\n/).map(line => indent + line), end];
  });
  for (const block of blocks) {
    const start = lines.findIndex(line => line.trimEnd() === block[0]);
    const end = lines.findIndex(line => line.trimEnd() === block[block.length - 1]);
    const replacement = block.map(line => line + eol);
    if (start === -1 && end === -1) {
      lines.splice(sentinel, 0, ...replacement);
      sentinel += block.length;
    } else {
      if (start < 0 || end < start || end >= sentinel) throw new Error(`Damaged gfx-add markers at ${block[0].trim()}`);
      lines.splice(start, end - start + 1, ...replacement);
      sentinel += block.length - (end - start + 1);
    }
  }
  const firstStatement = lines.findIndex(line => /^(?:import|export)\s/.test(line));
  lines.splice(Math.max(0, firstStatement), 0, ...additions.map(line => line + eol));
  const changed = new Set(entries.map(entry => entry.name));
  const kept = lines.filter((line, index) => {
    const prior = /^import (\w+) from "\.\/generated\/paint_([\w-]+)\.json" with \{ type: "json" \};$/.exec(line.trimEnd());
    if (!prior || !changed.has(prior[2]) || imports.includes(line.trimEnd())) return true;
    const reference = new RegExp(`\\b${prior[1]}\\b`);
    return lines.some((other, i) => i !== index && reference.test(other));
  });
  return { text: kept.join("") };
}

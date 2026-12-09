import { designsOf, itemNeedsFit, rankDesigns } from "./gfxDesign.ts";
import type { GfxConfig, GfxItem } from "./gfxPlan.ts";
import "./kinds/designs.ts";
import { NOT_FROM_NOTE, RECIPES, type RecipeInput, type UV } from "./kinds/recipes.ts";
import { readPlace } from "./place.ts";
import type { Treatment } from "./themes.ts";

export const SENTINEL = "// gfx-add: new entries go above this line";
export type Piece = {
  note?: number; at?: UV; kind: string; design?: string; text?: string[]; glyphs?: string[];
  alongWalk?: number; to?: UV; toNote?: number; target?: UV; targetNote?: number; t0?: number; ground?: number;
};
export type AddRequest = {
  pieces: Piece[]; dryRun: boolean; fields?: string; stillsOnly: boolean; noStills: boolean;
  set: { name: string; field: string; value: unknown }[];
};
export type Note = {
  id: number; t: number; frame: number; text: string; point: (UV & { y: number }) | null; where?: UV;
};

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
    const arg = argv[++i];
    if (arg === undefined || arg.startsWith("--")) throw new Error(`${flag} needs a value`);
    if (flag === "--fields") { request.fields = arg; continue; }
    if (flag === "--set") { request.set.push(parseSet(arg)); continue; }
    if (flag === "--note" || flag === "--at") {
      piece = flag === "--note" ? { note: noteId(flag, arg), kind: "" } : { at: coordinate(flag, arg), kind: "" };
      request.pieces.push(piece);
      continue;
    }
    if (!piece) throw new Error(`Start a piece with --note or --at before ${flag}`);
    switch (flag) {
      case "--kind": piece.kind = arg; break;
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

export function preconditionWarnings(state: string, brand: unknown): string[] {
  const warnings: string[] = [];
  if (!/^[ \t]*(?:[-*][ \t]+)?Approved by the user:[^\r\n]*\bmotion\b/im.test(state)) {
    warnings.push("The walk is not approved yet. Check the pieces again after approval.");
  }
  if (record(brand) && Object.hasOwn(brand, "PLACEHOLDER")) warnings.push("The brand still uses placeholder colours.");
  return warnings;
}

export function engineRefusal(engine: string, kind: string, design: string | undefined, fit: boolean): string | null {
  if (Object.hasOwn(NOT_FROM_NOTE, kind)) return NOT_FROM_NOTE[kind as keyof typeof NOT_FROM_NOTE];
  if (!Object.hasOwn(RECIPES, kind)) return `Unknown graphic kind "${kind}". Choose one of ${Object.keys(RECIPES).join(", ")}.`;
  if (engine.toLowerCase() === "playcanvas" && itemNeedsFit({ fit } as GfxConfig, { kind, design } as GfxItem)) {
    return `PlayCanvas cannot draw ${kind} (${design ?? "default"}) with fitting. Use Radix in Remotion or HyperFrames.`;
  }
  return null;
}

export function pieceName(note: number | undefined, kind: string, index: number): string {
  return `${note === undefined ? "at" + (index + 1) : "note" + note}-${kind}`;
}

export function chooseDesign(kind: string, given: string | undefined, place: unknown, treatments: string[]):
    { design: string | undefined; note?: string } {
  if (given !== undefined) return { design: given };
  const sheet = readPlace({ name: "", measured: null, ...(record(place) ? place : {}) });
  if (sheet.era || sheet.setting || sheet.materials?.length || sheet.mood || sheet.location) {
    return { design: rankDesigns(kind, sheet, treatments as Treatment[])[0]?.id };
  }
  const design = designsOf(kind)[0]?.id;
  return { design, note: `Using the default design ${design} for ${kind}. Describe the scouting stills in src/place.json (see guide-graphics.md).` };
}

export function applySet(saved: RecipeInput, field: string, value: unknown): RecipeInput {
  if (["name", "kind", "__proto__", "constructor", "prototype"].includes(field)) throw new Error(`Cannot change ${field}`);
  return { ...saved, set: { ...saved.set, [field]: value } };
}

export function insertEntries(source: string, entries: { name: string; src: string }[], imports: string[]):
    { text: string } | { paste: string } {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/(?<=\n)/);
  let sentinel = lines.findIndex(line => line.trim() === SENTINEL);
  const indent = sentinel < 0 ? "    " : lines[sentinel].slice(0, lines[sentinel].indexOf(SENTINEL));
  const additions = [...new Set(imports)].filter(line => !lines.some(existing => existing.trimEnd() === line));
  const blocks = entries.map(({ name, src }) => {
    if (!/^[\w-]+$/.test(name)) throw new Error(`Invalid graphic name "${name}"`);
    const begin = indent + "// gfx-add: begin " + name, end = indent + "// gfx-add: end " + name;
    return [begin, ...(src.trimEnd() + ",").split(/\r?\n/).map(line => indent + line), end];
  });
  if (sentinel < 0) return { paste: [...additions, ...blocks.flat()].join(eol) };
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

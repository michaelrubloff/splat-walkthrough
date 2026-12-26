import type { EntryRef, WalkRef } from "./filmEdit-types.ts";

export type FieldRef = Exclude<EntryRef, { list: "SCENE" }> | WalkRef;
/** One number of the film's source. Fields are the only part of the file that comes back. */
export type ExchangeField = {
  ref: FieldRef;
  path: (string | number)[]; // where the number sits in its entry, as in an EditOp; a time tied to a stop is its offset `o`
  value: number | null; // as the source holds it, never rounded; null only for a waypoint speed that is not written
  unit: "m" | "s" | "m/s";
  edit: boolean; // the number is written out in the source and is what the film uses
  why?: string; // with edit false: the reason, in one line
  base?: number | null; // only in a returned file, on a changed field: the value it had
};
export type ExchangeEntry = {
  label: string;
  t0: number;
  t1: number; // a mark has t1 = t0
  start: number | null; // the index in `fields` of the number its start is written in
  end: number | null; // the same for a stored end; null = the end follows from other numbers
};
export type Exchange = {
  format: "splat-walkthrough-exchange";
  version: 1;
  conventions: string;
  project: { name: string; engine: string };
  film: { fps: number; frames: number; durationS: number; move: "walk" | "glide"; size: [number, number]; hFovDeg: number };
  room: { C: [number, number]; A: [number, number]; N: [number, number] };
  scan: { file: string; matrix: number[] }; // the first place's scan; matrix: capture -> world, column-major
  places?: string[]; // the names, in a film of several places
  waypoints: { index: number; x: number; z: number; floorY: number; stop: number | null }[];
  subjects: { name: string; x: number; y: number; z: number }[];
  stops: { arr: number; dep: number }[];
  camera: { pos: number[][]; quat: number[][] }; // one per frame; [x, y, z] and [x, y, z, w]
  rows: { id: string; label: string; entries: ExchangeEntry[] }[];
  fields: ExchangeField[];
};
export type ExchangeChange = { ref: FieldRef; path: (string | number)[]; from: number | null; to: number; line: string };
export type ExchangePlan = {
  changes: ExchangeChange[];
  conflicts: string[]; // the film is no longer the one the file was made from
  refusals: string[]; // the file asks for something an import does not do
  ignored: string[]; // values that differ from the film without a `base`: an older export, or a hand edit
};
export type ImportResult = ExchangePlan & {
  status: "unchanged" | "planned" | "applied" | "refused" | "conflict";
  film?: { durationS: number; was: number; stops: { arr: number; dep: number }[] };
  outOfDate: string[];
  saved?: string; // where the earlier files were kept
};

// What a drag of a timeline block writes. Pure: shared by the page and the MCP server, so no node imports.
import type { Segment } from "./film-types.ts";
import type { EditOp, EntryRef } from "./filmEdit-types.ts";

const ms = (x: number): number => Math.round(x * 1000) / 1000;
const set = (ref: EntryRef, path: (string | number)[], value: number): EditOp[] => [{ op: "set", ref, path, value: ms(value) }];

/**
 * The edit that makes block `seg` start ("start", or "move": the block's start follows), or end ("end"), at newT
 * seconds. A start tied to a stop changes only its offset `o`, so it keeps following the stop; a clock start changes
 * the time itself. `end` sets `until` (a graphic) or the effect's end setting; an effect with no end setting, a
 * block with no ref and a `wake` graphic return [] (for a wake graphic the caller asks first, then sends
 * `unset wake` and `set t0`).
 */
export const retimeOps = (
  seg: Segment,
  stops: { arr: number; dep: number }[],
  edge: "move" | "start" | "end",
  newT: number,
): EditOp[] => {
  const ref = seg.ref;
  if (!ref || seg.wake || !Number.isFinite(newT)) return [];
  const companion = seg.fxIndex !== undefined;
  const fxPath = (key: string): (string | number)[] => ["fx", seg.fxIndex ?? 0, key];

  if (edge === "end") {
    const kind = seg.label;
    if (ref.list === "GFX") {
      if (!companion) return set(ref, ["until"], newT);
      return kind === "dissolve" ? set(ref, fxPath("back"), newT) : [];
    }
    if (ref.list === "EFFECTS") return kind === "dissolve" || kind === "pattern" ? set(ref, ["back"], newT) : [];
    if (ref.list === "PORTAL_KEYS") {
      if (newT <= seg.t0) return [];
      if (seg.label === "ring opens") return set(ref, ["openS"], newT - seg.t0);
      if (seg.label === "shuts") return set(ref, ["closeS"], newT - seg.t0);
    }
    return [];
  }

  // the field the block's start is written in
  let base: (string | number)[];
  if (ref.list === "EFFECTS") base = ["at"];
  else if (ref.list === "GFX") base = companion ? fxPath("at") : ["t0"];
  else if (ref.list === "LOOKS" || ref.list === "LEANS") base = [];
  else if (ref.list === "PORTAL_KEYS") {
    if (seg.label === "ring opens") base = ["ignite"];
    else if (seg.label === "shuts") base = ["close"];
    else return [];
  } else return [];

  const tie = seg.anchor;
  if (tie) {
    const stop = stops[tie.a[1]];
    if (!stop) return [];
    const flat = ref.list === "LOOKS" || ref.list === "LEANS"; // these keep `a` and `o` on the entry itself
    return set(ref, flat ? ["o"] : [...base, "o"], newT - stop[tie.a[0]]);
  }
  if (base.length === 0) return []; // a look or lean is always tied
  return set(ref, base, newT);
};

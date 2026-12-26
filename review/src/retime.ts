// What a drag of a timeline block writes. Pure: shared by the page and the MCP server, so no node imports.
import type { Segment } from "./film-types.ts";
import type { EditOp, EntryRef } from "./filmEdit-types.ts";

const ms = (x: number): number => Math.round(x * 1000) / 1000;
const set = (ref: EntryRef, path: (string | number)[], value: number): EditOp[] => [{ op: "set", ref, path, value: ms(value) }];

type EndTarget = { path: (string | number)[]; tail: boolean };

/** The stored end a block's edge sets, if it has one. `tail`: the block's window runs past it (dissolve, pattern). */
const endTarget = (seg: Segment, ref: EntryRef): EndTarget | null => {
  if (seg.endAt === undefined) return null;
  const kind = seg.label;
  if (ref.list === "GFX") {
    if (seg.fxIndex === undefined) return { path: ["until"], tail: kind === "formation" }; // its splats go home after `until`
    return kind === "dissolve" ? { path: ["fx", seg.fxIndex, "back"], tail: true } : null;
  }
  if (ref.list === "EFFECTS") return kind === "dissolve" || kind === "pattern" ? { path: ["back"], tail: true } : null;
  if (ref.list === "PORTAL_KEYS" && kind === "open") return { path: ["close"], tail: false };
  return null;
};

/**
 * The edit that makes block `seg` start ("start"), end ("end") or move as a whole ("move") at newT seconds. A start
 * tied to a stop changes only its offset `o`, so it keeps following the stop; a clock start changes the time itself.
 * `end` sets the block's stored end (`until`, an effect's `back`, a portal's `close`), keeping its tie. `move` shifts
 * the start and shifts a stored end by the same amount, keeping the block's length. A block with no ref, an
 * effect with no stored end setting and a `wake` graphic return [] (for a wake graphic the caller asks first, then
 * sends `unset wake` and `set t0`).
 */
export const retimeOps = (
  seg: Segment,
  stops: { arr: number; dep: number }[],
  edge: "move" | "start" | "end",
  newT: number,
): EditOp[] => {
  const ref = seg.ref;
  if (!ref || seg.wake || !Number.isFinite(newT)) return [];

  // write a stored end whose new value is `value` seconds
  const writeEnd = (target: EndTarget, value: number): EditOp[] => {
    const tie = seg.endAnchor;
    if (!tie) return set(ref, target.path, value);
    const stop = stops[tie.a[1]];
    return stop ? set(ref, [...target.path, "o"], value - stop[tie.a[0]]) : [];
  };

  if (edge === "end") {
    const target = endTarget(seg, ref);
    if (target) return writeEnd(target, newT - (target.tail ? seg.t1 - (seg.endAt as number) : 0));
    if (ref.list === "PORTAL_KEYS" && newT > seg.t0) {
      if (seg.label === "ring opens") return set(ref, ["openS"], newT - seg.t0);
      if (seg.label === "shuts") return set(ref, ["closeS"], newT - seg.t0);
    }
    return [];
  }

  // the field the block's start is written in
  const companion = seg.fxIndex !== undefined;
  let base: (string | number)[];
  if (ref.list === "EFFECTS") base = ["at"];
  else if (ref.list === "GFX") base = companion ? ["fx", seg.fxIndex as number, "at"] : ["t0"];
  else if (ref.list === "LOOKS" || ref.list === "LEANS") base = [];
  else if (ref.list === "PORTAL_KEYS") {
    if (seg.label === "ring opens") base = ["ignite"];
    else if (seg.label === "shuts") base = ["close"];
    else return [];
  } else return [];

  let ops: EditOp[];
  const tie = seg.anchor;
  if (tie) {
    const stop = stops[tie.a[1]];
    if (!stop) return [];
    const flat = ref.list === "LOOKS" || ref.list === "LEANS"; // these keep `a` and `o` on the entry itself
    ops = set(ref, flat ? ["o"] : [...base, "o"], newT - stop[tie.a[0]]);
  } else if (base.length === 0) {
    return []; // a look or lean is always tied
  } else {
    ops = set(ref, base, newT);
  }
  if (edge === "move" && ref.list !== "PORTAL_KEYS") {
    const target = endTarget(seg, ref);
    if (target) ops = [...ops, ...writeEnd(target, (seg.endAt as number) + (newT - seg.t0))];
  }
  return ops;
};

import { test } from "node:test";
import assert from "node:assert/strict";
import { selection } from "../scripts/look-sheet.mts";

test("a look sheet deduplicates in order and rejects missing frames and unsafe IDs", () => {
  assert.deepEqual(selection("5,0,5", ["snow", "dusk", "snow"], 6), { frames: [5,0], ids: ["snow","dusk"] });
  for (const frames of ["", "6", "2,", "-1", "1.5"]) assert.throws(() => selection(frames, ["night"], 6));
  for (const ids of [[], ["../../frame"], ["<b>"], [""]]) assert.throws(() => selection("1", ids, 2));
});

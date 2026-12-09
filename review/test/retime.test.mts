import { test } from "node:test";
import assert from "node:assert/strict";
import { retimeOps } from "../src/retime.ts";
import type { Segment } from "../src/film-types.ts";

const stops = [{ arr: 0, dep: 2 }, { arr: 5, dep: 7 }];
const eff = { list: "EFFECTS", index: 1 } as const;

test("a tied start moved by 0.4 s changes only the offset", () => {
  const seg: Segment = { t0: 2.5, t1: 4, label: "ripple", ref: eff, anchor: { a: ["dep", 0], o: 0.5 } };
  assert.deepEqual(retimeOps(seg, stops, "move", 2.9), [{ op: "set", ref: eff, path: ["at", "o"], value: 0.9 }]);
  assert.deepEqual(retimeOps(seg, stops, "start", 2.9), [{ op: "set", ref: eff, path: ["at", "o"], value: 0.9 }]);
});
test("a clock start sets the time itself", () => {
  const seg: Segment = { t0: 1, t1: 4, label: "dissolve", ref: { list: "EFFECTS", index: 0 }, anchor: null };
  assert.deepEqual(retimeOps(seg, stops, "move", 1.5), [{ op: "set", ref: seg.ref!, path: ["at"], value: 1.5 }]);
  const g: Segment = { t0: 2, t1: 10, label: "Sign", ref: { list: "GFX", index: 0, name: "Sign" } };
  assert.deepEqual(retimeOps(g, stops, "start", 3), [{ op: "set", ref: g.ref!, path: ["t0"], value: 3 }]);
});
test("a graphic's end drag sets until", () => {
  const g: Segment = { t0: 1, t1: 6, label: "Pedestal label", ref: { list: "GFX", index: 1, name: "Pedestal label" }, endAnchor: null, endAt: 6 };
  assert.deepEqual(retimeOps(g, stops, "end", 7.5), [{ op: "set", ref: g.ref!, path: ["until"], value: 7.5 }]);
});
test("an effect's end sets its end setting; effects without one return nothing", () => {
  const d: Segment = { t0: 1, t1: 7, label: "dissolve", ref: { list: "EFFECTS", index: 0 }, anchor: null, endAnchor: null, endAt: 6 };
  // the window runs 1 s past `back`, so an end at 8 means back = 7
  assert.deepEqual(retimeOps(d, stops, "end", 8), [{ op: "set", ref: d.ref!, path: ["back"], value: 7 }]);
  const s: Segment = { t0: 1, t1: 7, label: "snow", ref: { list: "EFFECTS", index: 3 }, anchor: null };
  assert.deepEqual(retimeOps(s, stops, "end", 8), []);
});
test("a look moves by its offset; a lean too; a portal clock by the field it starts", () => {
  const look: Segment = { t0: 2.3, t1: 3.5, label: "frame", ref: { list: "LOOKS", index: 1 }, anchor: { a: ["dep", 0], o: 0.3 } };
  assert.deepEqual(retimeOps(look, stops, "move", 3), [{ op: "set", ref: look.ref!, path: ["o"], value: 1 }]);
  const ring: Segment = { t0: 3, t1: 4.5, label: "ring opens", ref: { list: "PORTAL_KEYS", index: 0 }, anchor: { a: ["dep", 0], o: 1 } };
  assert.deepEqual(retimeOps(ring, stops, "move", 3.5), [{ op: "set", ref: ring.ref!, path: ["ignite", "o"], value: 1.5 }]);
  assert.deepEqual(retimeOps(ring, stops, "end", 5), [{ op: "set", ref: ring.ref!, path: ["openS"], value: 2 }]);
  const shut: Segment = { t0: 11, t1: 12, label: "shuts", ref: { list: "PORTAL_KEYS", index: 0 }, anchor: null };
  assert.deepEqual(retimeOps(shut, stops, "move", 11.5), [{ op: "set", ref: shut.ref!, path: ["close"], value: 11.5 }]);
});
test("a wake graphic, or a block with no ref, returns nothing", () => {
  const w: Segment = { t0: 2, t1: 10, label: "Panel", ref: { list: "GFX", index: 2, name: "Panel" }, wake: true };
  assert.deepEqual(retimeOps(w, stops, "start", 3), []);
  assert.deepEqual(retimeOps({ t0: 0, t1: 1, label: "stop 0" }, stops, "move", 1), []);
});
test("a graphic's companion effect edits the graphic's fx entry", () => {
  const ref = { list: "GFX", index: 0, name: "Sign" } as const;
  const c: Segment = { t0: 3, t1: 6, label: "ripple", ref, fxIndex: 0, anchor: null };
  assert.deepEqual(retimeOps(c, stops, "move", 3.5), [{ op: "set", ref, path: ["fx", 0, "at"], value: 3.5 }]);
});

test("an end drag keeps a tied back: only o changes", () => {
  const ref = { list: "EFFECTS", index: 0 } as const;
  const d: Segment = { t0: 1, t1: 8, label: "pattern", ref, anchor: null, endAnchor: { a: ["arr", 1], o: 0.5 }, endAt: 5.5 };
  assert.deepEqual(retimeOps(d, stops, "end", 9), [{ op: "set", ref, path: ["back", "o"], value: 1.5 }]);
});
test("a companion's fx back: clock and tied", () => {
  const ref = { list: "GFX", index: 0, name: "Sign" } as const;
  const c: Segment = { t0: 3, t1: 6, label: "dissolve", ref, fxIndex: 1, anchor: null, endAnchor: null, endAt: 5 };
  assert.deepEqual(retimeOps(c, stops, "end", 7), [{ op: "set", ref, path: ["fx", 1, "back"], value: 6 }]);
  const t: Segment = { ...c, endAnchor: { a: ["dep", 0], o: 3 } };
  assert.deepEqual(retimeOps(t, stops, "end", 7), [{ op: "set", ref, path: ["fx", 1, "back", "o"], value: 4 }]);
});
test("dragging the end of a portal's open segment edits close, tie kept", () => {
  const ref = { list: "PORTAL_KEYS", index: 0 } as const;
  const clock: Segment = { t0: 4, t1: 10, label: "open", ref, endAnchor: null, endAt: 10 };
  assert.deepEqual(retimeOps(clock, stops, "end", 11), [{ op: "set", ref, path: ["close"], value: 11 }]);
  const tied: Segment = { ...clock, endAnchor: { a: ["dep", 1], o: 3 } };
  assert.deepEqual(retimeOps(tied, stops, "end", 11), [{ op: "set", ref, path: ["close", "o"], value: 4 }]);
  assert.deepEqual(retimeOps(tied, stops, "move", 5), [], "the open segment starts at a derived time");
});
test("move keeps a block's length: until, clock back, tied back", () => {
  const g: Segment = { t0: 1, t1: 6, label: "Pedestal", ref: { list: "GFX", index: 1, name: "Pedestal" }, endAnchor: null, endAt: 6 };
  assert.deepEqual(retimeOps(g, stops, "move", 2), [
    { op: "set", ref: g.ref!, path: ["t0"], value: 2 },
    { op: "set", ref: g.ref!, path: ["until"], value: 7 },
  ]);
  assert.deepEqual(retimeOps(g, stops, "start", 2), [{ op: "set", ref: g.ref!, path: ["t0"], value: 2 }], "start moves the start only");
  const ref = { list: "EFFECTS", index: 0 } as const;
  const e: Segment = { t0: 1, t1: 7, label: "dissolve", ref, anchor: null, endAnchor: null, endAt: 6 };
  assert.deepEqual(retimeOps(e, stops, "move", 1.5), [
    { op: "set", ref, path: ["at"], value: 1.5 },
    { op: "set", ref, path: ["back"], value: 6.5 },
  ]);
  const tied: Segment = { ...e, anchor: { a: ["dep", 0], o: -1 }, endAnchor: { a: ["arr", 1], o: 1 }, endAt: 6 };
  assert.deepEqual(retimeOps(tied, stops, "move", 1.5), [
    { op: "set", ref, path: ["at", "o"], value: -0.5 },
    { op: "set", ref, path: ["back", "o"], value: 1.5 },
  ]);
});

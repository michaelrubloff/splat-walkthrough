import assert from "node:assert/strict";
import { test } from "node:test";
import type { PylonItem } from "../src/gfxPlan.ts";
import {
  PYLON_DESIGN_IDS, PYLON_H_DEFAULT, PYLON_MAX_W, PYLON_PULSE, PYLON_RISE, PYLON_SETTLE, pylonCheck, pylonLayout, pylonLean,
  pylonProblems, pylonState,
} from "../src/kinds/pylonPlan.ts";
import * as pylonPlan from "../src/kinds/pylonPlan.ts";

const timeout = { timeout: 10_000 };
const base: PylonItem = { kind: "pylon", name: "totem", t0: 1, at: { u: 2, v: 1 }, ground: 0.1, faceToward: { u: 0, v: 6 },
  lines: ["Platform 4", "Exit"], arrows: ["left", "up"] };
const bad = (change: Record<string, unknown>) => ({ ...base, ...change }) as PylonItem;

test("the rise height is 0 at t0 and h after t0 + 1.2 s, 2.4 m unless h is given", timeout, () => {
  assert.equal(PYLON_RISE, 1.2);
  assert.equal(PYLON_H_DEFAULT, 2.4);
  for (const [item, h] of [[base, 2.4], [bad({ h: 3.1 }), 3.1], [bad({ h: 1.5 }), 1.5]] as [PylonItem, number][]) {
    assert.equal(pylonState(0, item).rise, 0);
    assert.equal(pylonState(-3, item).rise, 0);
    for (const s of [PYLON_RISE, PYLON_RISE + 0.001, 2, 9]) assert.equal(pylonState(s, item).rise, h, `${h} at ${s}`);
    let last = 0;
    for (let s = 0; s <= PYLON_RISE; s += 0.01) {
      const rise = pylonState(s, item).rise;
      assert.ok(rise >= last - 1e-12 && rise <= h + 1e-12, `${s}: ${rise}`);
      last = rise;
    }
    assert.ok(pylonState(PYLON_RISE / 2, item).rise > 0.3 * h && pylonState(PYLON_RISE / 2, item).rise < 0.7 * h);
  }
});

test("the panels turn into place after the rise and are square on by the time it settles", timeout, () => {
  for (const panels of [1, 2, 5]) {
    const early = pylonState(0.2, base, panels).turn;
    assert.equal(early.length, panels);
    for (const turn of early) assert.ok(Math.abs(turn - Math.PI / 2) < 1e-12, "edge on while it rises");
    for (const turn of pylonState(PYLON_SETTLE, base, panels).turn) assert.equal(turn, 0);
    for (const turn of pylonState(PYLON_SETTLE + 4, base, panels).turn) assert.equal(turn, 0);
    const middle = pylonState(1.4, base, panels).turn;
    assert.ok(middle.some(turn => turn !== 0 && turn !== Math.PI / 2), "in motion at 1.4 s");
  }
  assert.equal(PYLON_SETTLE, 1.8);
});

test("the arrows pulse from the moment it settles, between 0 and 1, each cycle the same", timeout, () => {
  assert.equal(pylonState(PYLON_SETTLE, base).pulse, 1);
  assert.equal(pylonState(0.3, base).pulse, 1);
  assert.ok(Math.abs(pylonState(PYLON_SETTLE + PYLON_PULSE / 2, base).pulse) < 1e-12);
  assert.ok(Math.abs(pylonState(PYLON_SETTLE + PYLON_PULSE, base).pulse - 1) < 1e-12);
  for (let s = 0; s < 8; s += 0.037) {
    const { pulse, phase } = pylonState(s, base);
    assert.ok(pulse >= 0 && pulse <= 1 && phase >= 0 && phase < 1, `${s}: ${pulse} ${phase}`);
    assert.deepEqual(pylonState(s, base), pylonState(s, { ...base }), "pure");
  }
  const a = pylonState(3.1, base), b = pylonState(3.1 + 5 * PYLON_PULSE, base);
  assert.ok(Math.abs(a.pulse - b.pulse) < 1e-9 && Math.abs(a.phase - b.phase) < 1e-9);
});

test("arrows longer than lines, an unknown arrow, no words and bad numbers fail naming the pylon", timeout, () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ arrows: ["left", "up", "right"] }, /graphic "totem" \(pylon\): arrows has 3 entries for 2 lines/],
    [{ arrows: ["down"] }, /graphic "totem" \(pylon\): arrows\[0\] must be one of left, right, up, none, not "down"/],
    [{ lines: [] }, /graphic "totem" \(pylon\): needs at least one line of words/],
    [{ lines: ["Exit", "  "] }, /graphic "totem" \(pylon\): line 2 is empty/],
    [{ lines: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }, /graphic "totem" \(pylon\): at most 8 lines, not 9/],
    [{ h: 0.5 }, /graphic "totem" \(pylon\): h must be between 1 and 6 m, not 0\.5/],
    [{ cap: 0.01 }, /graphic "totem" \(pylon\): cap must be between 0\.05 and 0\.6 m, not 0\.01/],
    [{ ground: NaN }, /graphic "totem" \(pylon\): ground must be a measured height/],
    [{ faceToward: { u: 2, v: 1 } }, /graphic "totem" \(pylon\): faceToward is the pylon's own spot/],
  ];
  for (const [change, message] of cases) assert.throws(() => pylonCheck(bad(change)), message);
  assert.doesNotThrow(() => pylonCheck(base));
  assert.doesNotThrow(() => pylonCheck(bad({ arrows: ["right"] })), "fewer arrows than lines: the rest have none");
  assert.doesNotThrow(() => pylonCheck(bad({ arrows: undefined })));
});

test("the panel is sized by its words and arrows; what does not fit is reported, never resized", timeout, () => {
  const short = pylonLayout(bad({ lines: ["Exit"], arrows: undefined, cap: 0.18 }));
  const long = pylonLayout(bad({ lines: ["Exit to the river path"], arrows: undefined, cap: 0.18 }));
  const arrowed = pylonLayout(bad({ lines: ["Exit"], arrows: ["left"], cap: 0.18 }));
  assert.ok(long.w > short.w && arrowed.w > short.w);
  assert.equal(short.cap, 0.18);
  assert.equal(pylonLayout(base).cap, 0.18, "the default capital height");
  assert.equal(short.rows.length, 1);
  assert.deepEqual(pylonProblems(bad({ lines: ["Exit"], arrows: undefined, cap: 0.18 })), []);
  const wide = pylonProblems(bad({ lines: ["Platform four and the river exit"], cap: 0.3, arrows: undefined }));
  assert.equal(wide.length, 1);
  assert.match(wide[0], new RegExp(`wider than the ${PYLON_MAX_W} m a pylon panel can be`));
  const tall = pylonProblems(bad({ lines: ["a", "b", "c", "d", "e", "f", "g"], cap: 0.3, arrows: undefined }));
  assert.match(tall.join("\n"), /7 lines need [\d.]+ m of panel, this one has [\d.]+ m/);
  // the pylon is as the item says: no resizing to fit
  assert.equal(pylonLayout(bad({ lines: ["Platform four and the river exit"], cap: 0.3, arrows: undefined })).cap, 0.3);
  // every design has a layout whose rows lie inside its lettering zone
  for (const design of PYLON_DESIGN_IDS) {
    const layout = pylonLayout(bad({ design }));
    assert.ok(layout.zone.top > layout.zone.bottom, design);
    for (const row of layout.rows) assert.ok(row.y > layout.zone.bottom && row.y < layout.zone.top, `${design}: ${row.y}`);
  }
});

test("a neglected pylon leans up to 2 degrees, seeded", timeout, () => {
  const seen = new Set<string>();
  for (const seed of [1, 2, 3, 40, 913345]) {
    const { roll, pitch, tilt: radians } = pylonLean(seed);
    const tilt = radians * 180 / Math.PI;
    assert.ok(Math.abs(Math.hypot(roll, pitch) - radians) < 1e-12);
    assert.ok(tilt >= 1 - 1e-9 && tilt <= 2 + 1e-9, `${seed}: ${tilt}`);
    assert.deepEqual(pylonLean(seed), pylonLean(seed));
    seen.add(roll.toFixed(5));
  }
  assert.ok(seen.size >= 4);
});

test("pylonMaxFitCap finds the largest capital height that fits both panel width and lettering zone", timeout, () => {
  const maxFit = (pylonPlan as { pylonMaxFitCap?: (it: PylonItem) => number }).pylonMaxFitCap;
  assert.equal(typeof maxFit, "function", "pylonMaxFitCap should be exported");
  const uptown = bad({ lines: ["Uptown"], arrows: ["left"] });
  const fit = maxFit!(uptown);
  assert.ok(fit < 0.18 && fit > 0.16, `${fit}`);
  assert.deepEqual(pylonProblems({ ...uptown, cap: Math.floor(fit * 1000) / 1000 }), []);
  assert.ok(pylonLayout({ ...uptown, cap: Math.floor(fit * 1000) / 1000 }).w <= PYLON_MAX_W + 1e-9);
  const timber = bad({ design: "parkTimber", lines: ["Uptown"], arrows: ["left"] });
  assert.ok(maxFit!(timber) < fit, "finger board pointed tip leaves less room for capitals");
  const tall = bad({ lines: ["A", "B", "C", "D", "E", "F", "G"], arrows: undefined });
  assert.deepEqual(pylonProblems({ ...tall, cap: Math.floor(maxFit!(tall) * 1000) / 1000 }), []);
});

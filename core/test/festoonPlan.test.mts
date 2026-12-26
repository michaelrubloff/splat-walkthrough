import assert from "node:assert/strict";
import { test } from "node:test";
import type { FestoonItem } from "../src/gfxPlan.ts";
import {
  FESTOON, FESTOON_DESIGN_IDS, festoonCheck, festoonDrop, festoonLayout, festoonPower, festoonSettled, festoonState,
} from "../src/kinds/festoonPlan.ts";

const limit = { timeout: 10_000 };
const base: FestoonItem = { kind: "festoon", name: "string", t0: 1, from: { u: 0, v: 0, y: 3.5 }, to: { u: 10, v: 0, y: 3.5 }, sag: 0.6 };
const item = (more: Partial<FestoonItem> = {}): FestoonItem => ({ ...base, ...more });
const round = (v: unknown) => JSON.stringify(v, (_, x) => typeof x === "number" ? +x.toFixed(6) : x);

test("the cable runs from end to end and hangs its sag under the line between them", limit, () => {
  for (const it of [item(), item({ to: { u: 6, v: 8, y: 5.5 } })]) {
    const { cable, sag } = festoonLayout(it), rise = it.to.y - it.from.y;
    assert.deepEqual(cable[0].map(v => Math.abs(v) < 1e-9), [true, true, true]);
    assert.ok(Math.abs(cable.at(-1)![0] - 10) < 1e-9 && Math.abs(cable.at(-1)![1] - rise) < 1e-9);
    assert.ok(Math.abs(cable[48][1] - (rise / 2 - sag)) < 1e-9);
  }
  assert.ok(Math.abs(Math.min(...festoonLayout(item()).cable.map(p => p[1])) + 0.6) < 1e-9, "the lowest point of a level run");
  assert.equal(festoonLayout(item({ sag: undefined })).sag, 0.6, "6 % of the run by default");
  assert.equal(festoonLayout(item({ sag: undefined, to: { u: 2, v: 0, y: 3.5 } })).sag, 0.15, "0.15 m at least");
  assert.equal(+festoonLayout(item({ sag: undefined, to: { u: 1, v: 0, y: 3.5 } })).sag.toFixed(3), 0.15);
});

test("bulbs are as far apart as each other along the cable, but for 3 %, half a step in from the ends", limit, () => {
  for (const design of FESTOON_DESIGN_IDS) {
    const { bulbs, cable, length } = festoonLayout(item({ design })), step = length / bulbs.length;
    assert.ok(Math.abs(step - FESTOON[design].every) < 0.03 * FESTOON[design].every + 0.02, design);
    const s = bulbs.map(b => b.k * length);
    s.slice(1).forEach((v, i) => assert.ok(Math.abs(v - s[i] - step) <= 0.03 * step + 1e-9, `${design} ${i}`));
    assert.ok(Math.abs(s[0] - step / 2) <= 0.015 * step + 1e-9 && Math.abs(length - s.at(-1)! - step / 2) <= 0.015 * step + 1e-9);
    assert.ok(new Set(s.slice(1).map((v, i) => (v - s[i]).toFixed(5))).size > 3, "not a perfect row");
    for (const b of bulbs) {
      assert.ok(Math.abs(b.tilt) <= 4 * Math.PI / 180 && Math.abs(b.kelvin - FESTOON[design].kelvin) <= 100);
      const i = cable.findIndex(p => p[0] >= b.at[0]), [p, q] = [cable[i - 1], cable[i]];
      const on = p[1] + (q[1] - p[1]) * (b.at[0] - p[0]) / (q[0] - p[0]);
      assert.ok(Math.abs(b.at[1] - on) < 1e-9, "on the cable");
    }
  }
});

test("the same item gives the same layout, another name another one", limit, () => {
  assert.equal(round(festoonLayout(item())), round(festoonLayout(item())));
  assert.notEqual(round(festoonLayout(item()).bulbs), round(festoonLayout(item({ name: "string 2" })).bulbs));
  assert.equal(round(festoonLayout(item({ seed: 4 })).bulbs), round(festoonLayout(item({ seed: 4, name: "string 2" })).bulbs));
});

test("a string's state is a pure function of time, and wind 0 is still", limit, () => {
  const it = item({ on: 4 }), at6 = round(festoonState(it, 6));
  for (const s of [9, 2]) festoonState(it, s);
  assert.equal(round(festoonState(it, 6)), at6);
  assert.equal(round(festoonState(item({ on: 4 }), 6)), at6);
  const still = festoonState(item({ wind: 0 }), 7.3);
  assert.ok(still.swing === 0 && still.drops.every(d => d === 0));
  const swings = Array.from({ length: 200 }, (_, i) => festoonState(item({ wind: 1 }), i / 10).swing);
  assert.ok(Math.max(...swings) > 0.03 && Math.min(...swings) < -0.03 && Math.max(...swings.map(Math.abs)) < 0.1);
});

test("bulbs light in order behind the cable's end, dip once and stay at 1", limit, () => {
  for (const it of [item(), item({ on: 4 }), item({ design: "opal", every: 0.15 }), item({ on: 0 })]) {
    const settled = festoonSettled(it), n = festoonLayout(it).bulbs.length;
    const first = Array<number>(n).fill(Infinity);
    for (let s = 0; s <= settled + 1; s += 0.01) {
      const { drawn, lit } = festoonState(it, s);
      lit.forEach((v, i) => {
        assert.ok(v >= 0 && v <= 1, `${v}`);
        if (v > 0) {
          first[i] = Math.min(first[i], s);
          assert.ok(s >= (it.on ?? 0) && drawn >= festoonLayout(it).bulbs[i].k, `bulb ${i} at ${s} s`);
        }
      });
    }
    assert.ok(first.every((v, i) => i === 0 || v >= first[i - 1]), "in order");
    assert.ok(festoonState(it, settled - 0.02).lit.some(v => v < 1));
    assert.deepEqual([...new Set(festoonState(it, settled + 1e-6).lit)], [1]);
    assert.ok(festoonState(it, settled).drawn === 1);
  }
});

test("told when to light, a string that starts with the film hangs there dark from the first frame", limit, () => {
  const it = item({ t0: 0, on: 6 });
  assert.equal(festoonState(it, 0).drawn, 1);
  assert.equal(festoonState(it, 2).drawn, 1);
  assert.ok(festoonState(it, 5.9).lit.every(v => v === 0));
  assert.ok(festoonState(it, 6.1).lit[0] > 0);
  assert.equal(festoonState(item({ t0: 2, on: 6 }), 0).drawn, 0, "one that starts later draws out");
});

test("the lowest glass counts the drop, the glass and the greatest lean", limit, () => {
  for (const design of FESTOON_DESIGN_IDS) {
    const still = festoonLayout(item({ design, wind: 0 })), blown = festoonLayout(item({ design, wind: 1 }));
    const under = 3.5 - 0.6 - festoonDrop(design);
    assert.ok(still.low < under + 0.02 && still.low > under - 0.05, `${design}: ${still.low}, about ${under}`);
    assert.ok(blown.low <= still.low, design);
  }
});

test("each setting out of its limits stops, naming the piece and the limit", limit, () => {
  const cases: [Partial<FestoonItem>, RegExp][] = [
    [{ to: { u: 0.5, v: 0, y: 3.5 } }, /graphic "string" \(festoon\): the run between its two ends must be between 1 and 15 m, not 0\.5/],
    [{ to: { u: 16, v: 0, y: 3.5 } }, /between 1 and 15 m, not 16/],
    [{ to: { u: 2, v: 0, y: 6 } }, /2\.50 m apart in height over 2\.00 m: 45 degrees is the steepest/],
    [{ sag: 0.01 }, /sag must be between 0\.05 and 3\.333 m/], [{ sag: 4 }, /sag must be between/], [{ sag: NaN }, /sag must be between/],
    [{ every: 0.1 }, /every must be between 0\.15 and 3 m/], [{ on: -1 }, /on must be 0 or more/], [{ wind: 2 }, /wind must be between 0 and 1/],
    [{ color: "amber" }, /color "amber" is not #rrggbb/], [{ design: "disco" }, /no design "disco" for festoon; try: filament, shaded, opal/],
    [{ to: undefined }, /to must be a point/], [{ walls: [{ u: 0, v: 0 }, null] }, /walls takes a direction/],
  ];
  for (const [more, message] of cases) assert.throws(() => festoonCheck(item(more)), message);
  festoonCheck(item({ every: 0.15, walls: [null, { u: -1, v: 0 }] }));
});

test("twice the string with twice the bulbs has twice the power", limit, () => {
  const short = item({ to: { u: 5, v: 0, y: 3.5 }, sag: 0.05, every: 0.5 }), long = item({ sag: 0.05, every: 0.5 });
  assert.equal(festoonLayout(long).bulbs.length, 2 * festoonLayout(short).bulbs.length);
  assert.ok(Math.abs(festoonPower(long) - 2 * festoonPower(short)) < 1e-9);
  assert.ok(festoonPower(item()) > 0.15 && festoonPower(item()) < 0.3);
});

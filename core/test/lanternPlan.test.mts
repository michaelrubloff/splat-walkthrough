import assert from "node:assert/strict";
import { test } from "node:test";
import type { LanternItem } from "../src/gfxPlan.ts";
import { LANTERN, LANTERN_DESIGN_IDS, lanternCheck, lanternLayout, lanternPower, lanternSettled, lanternState } from "../src/kinds/lanternPlan.ts";

const limit = { timeout: 10_000 };
const at = { u: 1, v: 2, y: 4 };
const hung = (more: Record<string, unknown> = {}) => ({ kind: "lantern", name: "lamp", t0: 1, at, mount: "hang", faceToward: { u: 0, v: 9 }, ...more }) as LanternItem;
const onWall = (more: Record<string, unknown> = {}) => ({ kind: "lantern", name: "lamp", t0: 1, at, mount: "wall", normal: { u: 0, v: 1 }, ...more }) as LanternItem;
const round = (v: unknown) => JSON.stringify(v, (_, x) => typeof x === "number" ? +x.toFixed(6) : x);

test("each design hangs its own height and drop under its point, or stands clear of the wall", limit, () => {
  for (const design of LANTERN_DESIGN_IDS) {
    const d = LANTERN[design], h = lanternLayout(hung({ design, wind: 0 })), w = lanternLayout(onWall({ design, wind: 0 }));
    assert.deepEqual([h.h, h.top], [d.size, [0, -d.drop, 0]], design);
    assert.ok(h.bottom <= 4 - d.drop - d.size && h.bottom > 4 - d.drop - d.size - 0.02, `${design}: ${h.bottom}`);
    assert.ok(h.lamp[1] < h.top[1] && h.lamp[1] > h.top[1] - d.size);
    assert.ok(w.lamp[2] - w.w / 2 >= 0.1, `${design} clears the wall`);
    assert.equal(lanternLayout(hung({ design, size: 0.8, drop: 1.1 })).top[1], -1.1);
    assert.ok(lanternLayout(hung({ design, wind: 1, drop: 0.1, size: 1.5 })).bottom < 4 - 0.1 - 1.5, "a wide one dips as it swings");
  }
});

test("a lantern's state is a pure function of time: it arrives, lights once, and swings at its drop's own period", limit, () => {
  const it = hung({ on: 3 }), at6 = round(lanternState(it, 6));
  for (const s of [9, 2]) lanternState(it, s);
  assert.equal(round(lanternState(it, 6)), at6);
  assert.equal(lanternState(it, 0).arrive, 0);
  assert.equal(lanternState(hung({ on: 3, t0: 0 }), 0).arrive, 1, "there from the first frame when told when to light");
  for (const each of [it, hung(), onWall(), hung({ on: 0 })]) {
    const settled = lanternSettled(each);
    for (let s = 0; s < settled + 1; s += 0.01) {
      const { lit } = lanternState(each, s);
      assert.ok(lit >= 0 && lit <= 1);
      if (s < (each.on ?? 0)) assert.equal(lit, 0);
    }
    assert.ok(lanternState(each, settled - 0.02).lit < 1);
    assert.equal(lanternState(each, settled + 1e-6).lit, 1);
    assert.equal(lanternState(each, settled).arrive, 1);
  }
  assert.equal(lanternState(hung({ wind: 0 }), 5).swing, 0);
  assert.equal(lanternState(onWall({ design: "opalGlobe", wind: 1 }), 5).swing, 0, "a stiff gooseneck");
  // crossings of its middle: a long drop swings slower than a short one
  const turns = (drop: number) => {
    const swing = Array.from({ length: 6000 }, (_, i) => lanternState(hung({ drop, wind: 1 }), i / 100).swing);
    assert.ok(Math.max(...swing.map(Math.abs)) <= 0.1 + 1e-9);
    return swing.filter((v, i) => i > 0 && i < 5999 && (v - swing[i - 1]) * (swing[i + 1] - v) < 0).length;
  };
  assert.ok(turns(0.2) > 1.5 * turns(3), `${turns(0.2)} and ${turns(3)}`);
});

test("each setting out of its limits stops, naming the piece and the limit", limit, () => {
  const cases: [LanternItem, RegExp][] = [
    [hung({ size: 0.1 }), /graphic "lamp" \(lantern\): size must be between 0\.2 and 1\.5 m, not 0\.1/], [hung({ drop: 0 }), /drop must be between 0\.08 and 6 m/],
    [hung({ on: NaN }), /on must be 0 or more/], [hung({ wind: -0.1 }), /wind must be between 0 and 1/], [hung({ color: "#fff" }), /color "#fff" is not #rrggbb/],
    [hung({ faceToward: undefined }), /mount "hang" needs faceToward/], [onWall({ normal: { u: 0, v: 0 } }), /mount "wall" needs normal/],
    [hung({ mount: "floor" }), /mount must be "wall" or "hang"/], [hung({ design: "tiki" }), /no design "tiki" for lantern; try: carriage, opalGlobe, paper/],
    [hung({ at: { u: 1, v: 2 } }), /at must be a point/],
  ];
  for (const [it, message] of cases) assert.throws(() => lanternCheck(it), message);
});

test("power grows with the lit face", limit, () => {
  for (const design of LANTERN_DESIGN_IDS) {
    assert.ok(Math.abs(lanternPower(hung({ design, size: 1 })) / lanternPower(hung({ design, size: 0.5 })) - 4) < 1e-9, design);
    assert.ok(lanternPower(hung({ design })) > 0.03, design);
  }
});

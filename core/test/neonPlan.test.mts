import assert from "node:assert/strict";
import { test } from "node:test";
import type { NeonItem } from "../src/gfxPlan.ts";
import { glyphStrokes, textStrokes } from "../src/kinds/strokeFont.ts";
import {
  NEON_DESIGN_IDS, NEON_TUBE_D, neonChase, neonChaseCycle, neonCheck, neonFront, neonLayout, neonLevels, strikeAt,
} from "../src/kinds/neonPlan.ts";

const timeout = { timeout: 10_000 };
const base: NeonItem = { kind: "neon", name: "open", t0: 1, at: { u: 0, v: 0, y: 1.8 }, normal: { u: 0, v: 1 }, text: "OPEN" };
const bad = (change: Record<string, unknown>) => ({ ...base, ...change }) as NeonItem;

test("strikeAt is 0 before the strike, 1 after 0.6 s, and the same for the same seed", timeout, () => {
  for (const seed of [1, 7, 40021, 913345, 305419896]) {
    assert.equal(strikeAt(seed, -0.001), 0);
    assert.equal(strikeAt(seed, -5), 0);
    for (const s of [0.6, 0.61, 1, 3, 100]) assert.equal(strikeAt(seed, s), 1, `${seed} at ${s}`);
    for (let s = 0; s <= 0.6; s += 0.005) {
      const v = strikeAt(seed, s);
      assert.ok(v >= 0 && v <= 1, `${seed} at ${s}: ${v}`);
      assert.equal(strikeAt(seed, s), v);
    }
  }
  const a = Array.from({ length: 120 }, (_, k) => strikeAt(11, k * 0.005));
  const b = Array.from({ length: 120 }, (_, k) => strikeAt(11, k * 0.005));
  assert.deepEqual(a, b);
});

test("strikeAt stutters 2 to 4 times in 0.6 s, each seed in its own way", timeout, () => {
  const shapes = new Set<string>();
  for (let seed = 1; seed <= 60; seed++) {
    let flashes = 0, up = false;
    const trace: string[] = [];
    for (let s = 0; s < 0.6; s += 0.002) {
      const on = strikeAt(seed, s) > 0.05;
      if (on && !up) flashes++;
      up = on;
      trace.push(on ? "1" : "0");
    }
    // The last flash is the strike itself, which stays lit: it counts as a flash too.
    assert.ok(flashes >= 2 && flashes <= 5, `seed ${seed}: ${flashes} flashes`);
    shapes.add(trace.join(""));
  }
  assert.ok(shapes.size >= 30, "seeded: the stutters differ between seeds");
});

test("every glyph of AZ09 yields at least one polyline, and all of ASCII 32-126 is in the font", timeout, () => {
  for (const ch of "AZ09") {
    const { strokes, advance } = glyphStrokes(ch);
    assert.ok(strokes.length >= 1, ch);
    assert.ok(advance > 0);
    for (const stroke of strokes) {
      assert.ok(stroke.length >= 2, ch);
      for (const [x, y] of stroke) assert.ok(Number.isFinite(x) && Number.isFinite(y));
    }
  }
  for (let code = 33; code <= 126; code++) assert.ok(glyphStrokes(String.fromCharCode(code)).strokes.length >= 1, String(code));
  assert.deepEqual(glyphStrokes(" ").strokes, []);
  assert.ok(glyphStrokes(" ").advance > 0);
  assert.throws(() => glyphStrokes("é"), /"é" is not in the font/);
  assert.throws(() => glyphStrokes("\n"), /not in the font/);
  // Capitals are 21 units tall on a baseline of 0, y up, as the font is drawn.
  const heights = glyphStrokes("H").strokes.flat().map(p => p[1]);
  assert.equal(Math.min(...heights), 0);
  assert.equal(Math.max(...heights), 21);
  assert.equal(textStrokes("AZ").strokes.length, glyphStrokes("A").strokes.length + glyphStrokes("Z").strokes.length);
});

test("a chase cycle lights each segment once per `chase` seconds, in order", timeout, () => {
  for (const [cycle, count] of [[1.2, 5], [2, 3], [0.8, 8], [1.2, 1]] as const) {
    const steps = 2000;
    const rows = Array.from({ length: steps }, (_, k) => neonChase(10 + (k / steps) * cycle, cycle, count));
    const rises: number[][] = Array.from({ length: count }, () => []);
    rows.forEach((levels, k) => {
      assert.equal(levels.length, count);
      levels.forEach((v, i) => {
        assert.ok(v >= 0 && v <= 1);
        // the cycle repeats, so the step before the first one is the last
        if (v > 0.9 && !(rows[(k + steps - 1) % steps][i] > 0.9)) rises[i].push(k);
      });
    });
    if (count > 1) {
      assert.deepEqual(rises.map(r => r.length), Array(count).fill(1), `${cycle} s, ${count} segments`);
      for (let i = 0; i < count; i++) { // each lights one segment's share of the cycle after the one before it
        const gap = (rises[(i + 1) % count][0] - rises[i][0] + steps) % steps;
        assert.ok(Math.abs(gap - steps / count) <= steps * 0.01, `${i}: ${gap}`);
      }
    } else assert.ok(rises[0].length <= 1);
    // one cycle later, the same levels
    assert.deepEqual(neonChase(3.3, cycle, count).map(v => +v.toFixed(9)), neonChase(3.3 + cycle, cycle, count).map(v => +v.toFixed(9)));
  }
  assert.deepEqual(neonChase(2.7, 1.2, 0), []);
});

test("arrows chase 1.2 s a cycle unless told otherwise, and text holds steady", timeout, () => {
  assert.equal(neonChaseCycle(bad({ text: undefined, shape: "arrowLeft" })), 1.2);
  assert.equal(neonChaseCycle(bad({ text: undefined, shape: "arrowUp", chase: 2 })), 2);
  assert.equal(neonChaseCycle(bad({ text: undefined, shape: "heart" })), undefined);
  assert.equal(neonChaseCycle(base), undefined);
  assert.equal(neonChaseCycle({ ...base, chase: 0.9 }), 0.9);
});

test("levels: dark before the strike, every live segment lit once it settles, dead ones never", timeout, () => {
  const item = bad({ text: undefined, shape: "arrowRight" });
  const { strokes } = neonLayout(item);
  assert.equal(strokes.length, 5);
  const alive = strokes.map((_, i) => i !== 2);
  assert.ok(neonLevels(item, 7, -0.1, alive).every(v => v === 0));
  const steady = neonLevels(base, 7, 5, strokes.map(() => true));
  assert.ok(steady.every(v => v === 1));
  const settled = neonLevels(item, 7, 5, alive);
  assert.equal(settled[2], 0);
  assert.ok(settled.some(v => v > 0.9), "something is lit on the chase");
  // one full chase cycle later, the same levels
  const round = (v: number[]) => v.map(x => +x.toFixed(9));
  assert.deepEqual(round(neonLevels(item, 7, 5, alive)), round(neonLevels(item, 7, 5 + 1.2, alive)));
});

test("neither text nor shape, or both, fails naming the item", timeout, () => {
  assert.throws(() => neonCheck(bad({ text: undefined })), { message: 'graphic "open" (neon): needs text or a shape (arrowLeft, arrowRight, arrowUp, heart, star)' });
  assert.throws(() => neonCheck(bad({ text: "" })), /graphic "open" \(neon\): needs text or a shape/);
  assert.throws(() => neonCheck(bad({ shape: "heart" })), /graphic "open" \(neon\): give text or a shape, not both/);
  assert.throws(() => neonCheck(bad({ text: undefined, shape: "circle" })), /graphic "open" \(neon\): shape must be one of arrowLeft/);
  assert.throws(() => neonCheck(bad({ text: "Café" })), /graphic "open" \(neon\): "é" is not in the font/);
  assert.throws(() => neonCheck(bad({ cap: 0.05 })), /graphic "open" \(neon\): cap must be between 0\.12 and 2 m/);
  assert.throws(() => neonCheck(bad({ cap: Infinity })), /graphic "open" \(neon\): cap must be/);
  assert.throws(() => neonCheck(bad({ chase: 0 })), /graphic "open" \(neon\): chase must be a positive number of seconds/);
  assert.throws(() => neonCheck(bad({ color: "red" })), /graphic "open" \(neon\): color "red" is not #rrggbb/);
  assert.throws(() => neonCheck(bad({ normal: { u: 0, v: 0 } })), /graphic "open" \(neon\): normal must be a direction/);
  assert.doesNotThrow(() => neonCheck(base));
  assert.doesNotThrow(() => neonCheck(bad({ text: undefined, shape: "star", color: "#ff3b6b" })));
});

test("the layout is centered, sized by cap (0.35 m by default) and gives crossings a gap", timeout, () => {
  const layout = neonLayout(base);
  const xs = layout.strokes.flatMap(s => s.points.map(p => p[0])), ys = layout.strokes.flatMap(s => s.points.map(p => p[1]));
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2) < 0.003); // a gap in a closed letter moves its extreme a little
  assert.ok(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2) < 0.003);
  assert.ok(Math.abs(layout.h - (0.35 + NEON_TUBE_D)) < 1e-9, `height ${layout.h}`);
  const big = neonLayout({ ...base, cap: 0.7 });
  assert.ok(Math.abs(big.w - (2 * (layout.w - NEON_TUBE_D) + NEON_TUBE_D)) < 1e-6, "twice the cap, twice the letters");
  assert.ok(neonLayout({ ...base, text: "OPEN 24" }).w > layout.w);
  // The crossbar of an A stops short of the diagonals it meets (a tube cannot cross another).
  const a = neonLayout({ ...base, text: "A" }).strokes;
  assert.equal(a.length, 2, "the two diagonals are one tube bent at the apex, and the crossbar");
  const bar = a.find(s => Math.abs(s.points[0][1] - s.points.at(-1)![1]) < 1e-9)!;
  const diagonals = a.filter(s => s !== bar);
  const clearance = (p: number[]) => Math.min(...diagonals.map(d => d.points.slice(1).map((q, i) => {
    const o = d.points[i], dx = q[0] - o[0], dy = q[1] - o[1];
    const k = Math.max(0, Math.min(1, ((p[0] - o[0]) * dx + (p[1] - o[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - o[0] - k * dx, p[1] - o[1] - k * dy);
  }).reduce((m, v) => Math.min(m, v), Infinity)));
  assert.ok(clearance(bar.points[0]) >= NEON_TUBE_D / 2 + 0.004, `${clearance(bar.points[0])}`);
  assert.ok(clearance(bar.points.at(-1)!) >= NEON_TUBE_D / 2 + 0.004);
  // a dot is a short dash, not a circle too small to bend
  const dot = neonLayout({ ...base, text: "." }).strokes;
  assert.equal(dot.length, 1);
  assert.ok(Math.hypot(dot[0].points[0][0] - dot[0].points.at(-1)![0], dot[0].points[0][1] - dot[0].points.at(-1)![1]) >= 0.03);
});

test("every shape builds from segments in order, arrows tail to tip", timeout, () => {
  for (const shape of ["arrowLeft", "arrowRight", "arrowUp", "heart", "star"] as const) {
    const layout = neonLayout(bad({ text: undefined, shape }));
    assert.ok(layout.strokes.length >= 2, shape);
    assert.ok(layout.w > 0.2 && layout.h > 0.2, shape);
    layout.strokes.forEach(s => assert.ok(s.points.length >= 2));
    const orders = layout.strokes.map(s => s.order);
    assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
    assert.equal(layout.orders, Math.max(...orders) + 1);
  }
  const right = neonLayout(bad({ text: undefined, shape: "arrowRight" }));
  const centers = right.strokes.map(s => s.points.reduce((sum, p) => sum + p[0], 0) / s.points.length);
  assert.ok(centers[0] < centers[3], "the shaft runs toward the tip");
  const left = neonLayout(bad({ text: undefined, shape: "arrowLeft" }));
  assert.ok(left.strokes[0].points[0][0] > left.strokes[3].points[0][0]);
  const up = neonLayout(bad({ text: undefined, shape: "arrowUp" }));
  assert.ok(up.h > up.w);
});

test("the front face of every design stands at least 0.08 m off the wall, with hardware bridging it", timeout, () => {
  assert.deepEqual([...NEON_DESIGN_IDS], ["glassTube", "ledFlex", "bareTube"]);
  for (const design of NEON_DESIGN_IDS) {
    const front = neonFront(design);
    assert.ok(front.face >= 0.08, `${design}: ${front.face}`);
    assert.ok(front.hardware >= front.face - 0.03, `${design}: hardware to ${front.hardware}`);
  }
});

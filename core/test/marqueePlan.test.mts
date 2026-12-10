import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarqueeItem } from "../src/gfxPlan.ts";
import {
  MARQUEE_DESIGN_IDS, MARQUEE_EACH, MARQUEE_MAX_BULBS, MARQUEE_PERIOD, bulbLevels, marqueeCapPx, marqueeCapWarning,
  marqueeChase, marqueeCheck, marqueeFront, marqueeLayout, marqueeLit, marqueeSpan,
} from "../src/kinds/marqueePlan.ts";

const timeout = { timeout: 10_000 };
const base: MarqueeItem = { kind: "marquee", name: "show", t0: 1, at: { u: 0, v: 0, y: 2 }, normal: { u: 0, v: 1 }, text: "NOW SHOWING" };
const item = (more: Record<string, unknown> = {}) => ({ ...base, ...more }) as MarqueeItem;
const alive = (it: MarqueeItem) => marqueeLayout(it).bulbs.map(() => true);

test("the lit fraction is 0 before t0 and at it, rises letter by letter, and is 1 after the last letter", timeout, () => {
  const it = item({ text: "OPEN" });
  const letters = marqueeLayout(it).nLetters;
  assert.equal(letters, 4);
  assert.equal(marqueeLit(it, -3), 0);
  assert.equal(marqueeLit(it, -1e-9), 0);
  assert.equal(marqueeLit(it, 0), 0);
  // a letter takes MARQUEE_EACH (0.25 s): the first is whole at 0.25 s, the last at 4 * 0.25 s
  assert.equal(MARQUEE_EACH, 0.25);
  let before = 0;
  for (let s = 0.01; s < letters * MARQUEE_EACH; s += 0.01) {
    const v = marqueeLit(it, s);
    assert.ok(v >= before - 1e-12 && v < 1, `${s}: ${v}`);
    before = v;
  }
  assert.equal(marqueeLit(it, letters * MARQUEE_EACH), 1);
  assert.equal(marqueeLit(it, 9), 1);
  assert.equal(marqueeLit(it, 1e6), 1);
  // a space takes no time: it is not a letter
  assert.equal(marqueeLayout(item({ text: "A B" })).nLetters, 2);
  assert.equal(marqueeLit(item({ text: "A B" }), 2 * MARQUEE_EACH), 1);
});

test("each bulb lights with its own letter, left to right", timeout, () => {
  const it = item({ design: "carnival", text: "ABC" });
  const { bulbs } = marqueeLayout(it);
  const levels = bulbLevels(it, 0.25 * 1.5, alive(it));
  bulbs.forEach((b, i) => {
    const expected = [1, 0.5, 0][b.letter];
    if (b.letter === 0) assert.equal(levels[i], 1);
    if (b.letter === 2) assert.equal(levels[i], 0);
    if (b.letter === 1) assert.ok(levels[i] > 0 && levels[i] < 1, `${expected}: ${levels[i]}`);
  });
  const letters = new Set(bulbs.map(b => b.letter));
  assert.deepEqual([...letters].sort(), [0, 1, 2]);
});

test("the chase moves one bulb every 1 / chase seconds and repeats every three bulbs", timeout, () => {
  assert.equal(MARQUEE_PERIOD, 3);
  for (const chase of [6, 2.5, 11]) {
    const step = 1 / chase;
    for (const k of [0, 1, 7, 40]) for (const s of [0.013, 0.2, 0.9, 3.3]) {
      const here = marqueeChase(s, chase, k);
      assert.ok(Math.abs(marqueeChase(s + step, chase, k + 1) - here) < 1e-9, `chase ${chase} bulb ${k} at ${s}`);
      assert.ok(Math.abs(marqueeChase(s + 3 * step, chase, k) - here) < 1e-9);
      assert.ok(here >= 0.3 - 1e-12 && here <= 1 + 1e-12, `${here}`);
    }
  }
  // a front moves along: some bulb is full at every moment, and not all of them are
  const levels = Array.from({ length: 9 }, (_, k) => marqueeChase(0.4, 6, k));
  assert.ok(levels.some(v => v > 0.99) && levels.some(v => v < 0.4), levels.join());
  // default chase: 6 bulbs a second
  const it = item({ design: "carnival" });
  const settled = MARQUEE_EACH * marqueeLayout(it).nLetters + 5;
  const a = bulbLevels(it, settled, alive(it)), b = bulbLevels(it, settled + 1 / 6, alive(it));
  const order = marqueeLayout(it).bulbs.map(bulb => bulb.order);
  const byOrder = new Map(order.map((o, i) => [o, i]));
  for (const [o, i] of byOrder) {
    const next = byOrder.get(o + 1);
    if (next !== undefined) assert.ok(Math.abs(b[next] - a[i]) < 1e-9, `order ${o}`);
  }
});

test("a dead bulb never lights, and nothing lights before its letter", timeout, () => {
  const it = item({ design: "carnival", text: "AB" });
  const n = marqueeLayout(it).bulbs.length;
  const dead = Array.from({ length: n }, (_, i) => i % 5 !== 0);
  const levels = bulbLevels(it, 9, dead);
  levels.forEach((v, i) => { if (!dead[i]) assert.equal(v, 0); });
  assert.ok(levels.some(v => v > 0));
  assert.ok(bulbLevels(it, -1, alive(it)).every(v => v === 0));
});

test("more than 2000 bulbs fails naming the marquee and the limit; 2000 or fewer builds", timeout, () => {
  assert.equal(MARQUEE_MAX_BULBS, 2000);
  const huge = item({ design: "carnival", text: "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW" });
  const n = marqueeLayout(item({ ...huge, text: huge.text, name: "x" }), { unchecked: true }).bulbs.length;
  assert.ok(n > 2000, `${n}`);
  assert.throws(() => marqueeCheck(huge), new Error(`marquee "show": ${n} bulbs, the limit is 2000`));
  assert.throws(() => marqueeLayout(huge), /^Error: marquee "show": \d+ bulbs, the limit is 2000$/);
  for (const design of MARQUEE_DESIGN_IDS) {
    const it = item({ design, text: "NOW SHOWING" });
    assert.doesNotThrow(() => marqueeCheck(it), design);
    assert.ok(marqueeLayout(it).bulbs.length <= 2000, design);
  }
});

test("bad settings fail naming the item", timeout, () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ text: "" }, /^Error: graphic "show" \(marquee\): needs text$/],
    [{ text: undefined }, /graphic "show" \(marquee\): needs text/],
    [{ text: "Café" }, /graphic "show" \(marquee\): "é" is not in the font/],
    [{ cap: 0.05 }, /graphic "show" \(marquee\): cap must be between 0\.15 and 2 m, not 0\.05/],
    [{ cap: 3 }, /graphic "show" \(marquee\): cap must be between 0\.15 and 2 m/],
    [{ chase: 0 }, /graphic "show" \(marquee\): chase must be a positive number of bulbs a second, not 0/],
    [{ chase: -2 }, /graphic "show" \(marquee\): chase must be a positive number/],
    [{ bulbColor: "amber" }, /graphic "show" \(marquee\): bulbColor "amber" is not #rrggbb/],
    [{ normal: { u: 0, v: 0 } }, /graphic "show" \(marquee\): normal must be a direction out of the wall/],
    [{ at: { u: 0, v: NaN, y: 1 } }, /graphic "show" \(marquee\): at must be a point on the wall/],
  ];
  for (const [change, message] of cases) assert.throws(() => marqueeCheck(item(change)), message);
});

test("the lettering is centered, sized by cap (0.6 m by default), and the piece spans it", timeout, () => {
  for (const design of MARQUEE_DESIGN_IDS) {
    const small = marqueeLayout(item({ design }));
    const tall = marqueeLayout(item({ design, cap: 1.2 }));
    assert.equal(small.cap, 0.6, design);
    assert.equal(tall.cap, 1.2);
    assert.ok(tall.textW > 1.8 * small.textW && tall.textW < 2.2 * small.textW, `${design}: ${small.textW} -> ${tall.textW}`);
    const xs = small.letters.flatMap(l => [l.x0, l.x1]);
    assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2) < 1e-9, "centered");
    const { w, h } = marqueeSpan(item({ design }));
    assert.ok(w > small.textW && h > small.cap, `${design}: ${w} x ${h}`);
    assert.equal(w, small.w);
    // every bulb is inside the piece
    for (const b of small.bulbs) assert.ok(Math.abs(b.x) <= w / 2 && Math.abs(b.y) <= h / 2, `${design} bulb ${b.x},${b.y}`);
    // order is a permutation of 0..n-1 (a chase path)
    assert.deepEqual(small.bulbs.map(b => b.order).sort((a, b) => a - b), small.bulbs.map((_, i) => i));
  }
  // theater: one ring of bulbs around the box, a multiple of three so the chase closes up
  const theater = marqueeLayout(item({ design: "theater" }));
  assert.equal(theater.bulbs.length % 3, 0);
  // an item with no design is a theater marquee
  assert.equal(marqueeLayout(item()).design, "theater");
});

test("the front face of every design stands at least 0.08 m off the wall, with hardware bridging it", timeout, () => {
  assert.deepEqual([...MARQUEE_DESIGN_IDS], ["theater", "carnival", "cagedIndustrial"]);
  for (const design of MARQUEE_DESIGN_IDS) {
    const front = marqueeFront(design);
    assert.ok(front.face >= 0.08, `${design}: ${front.face}`);
    assert.ok(front.hardware >= 0.08, `${design}: hardware to ${front.hardware}`);
    assert.ok(front.face - front.hardware <= 0.1, `${design}: the lettering stands ${front.face - front.hardware} m off its mount`);
  }
});

test("capitals shorter than 24 px at the note's distance are reported, never resized", timeout, () => {
  const hFov = 70;
  const px = (cap: number, d: number) => marqueeCapPx(cap, d, hFov);
  assert.ok(Math.abs(px(0.6, 10) - 0.6 * (960 / Math.tan(35 * Math.PI / 180)) / 10) < 1e-9);
  const near = marqueeCapWarning(item(), 4, hFov);
  assert.equal(near, undefined, "0.6 m capitals at 4 m read fine");
  const far = marqueeCapWarning(item({ name: "note3-marquee" }), 40, hFov)!;
  assert.match(far, /^capitals 0\.60 m tall come to about \d+ px on a 1920x1080 frame from 40\.0 m \(24 px is the least\): /);
  assert.match(far, /--set note3-marquee\.cap=\d\.\d{2}/);
  assert.equal(marqueeCapWarning(item({ cap: 1.2 }), 40, hFov), undefined, "a taller one is fine");
});

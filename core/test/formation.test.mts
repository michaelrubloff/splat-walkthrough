import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FORMATION_BACK, checkFigure, figureBox, figureKey, formState, layoutLines, maskSize, pickSplats, pointsFromMask, pointTable, progress, shapeMask,
} from "../src/formation.ts";
import type { Figure } from "../src/gfxPlan.ts";

const timeout = { timeout: 20_000 };
const cellOf = (x: number, y: number, w: number, h: number) =>
  Math.floor((0.5 - y) * h) * w + Math.floor((x + 0.5) * w);

/** An L with a hole of nothing beside it: 300 x 100 px. */
function ell() {
  const w = 300, h = 100, mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 40 || y >= 70) mask[y * w + x] = 1;
  return { mask, w, h };
}

test("the same mask and seed give the same points, exactly as many as asked, every one on the mask", timeout, () => {
  const { mask, w, h } = ell();
  for (const n of [1, 7, 24_000, 120_000]) { // fewer points than pixels, and more
    const points = pointsFromMask(mask, w, h, n, 11);
    assert.equal(points.length, 2 * n);
    assert.deepEqual(points, pointsFromMask(mask, w, h, n, 11));
    for (let i = 0; i < n; i++) {
      const x = points[2 * i], y = points[2 * i + 1];
      assert.ok(Math.abs(x) < 0.5 && Math.abs(y) < 0.5);
      assert.equal(mask[cellOf(x, y, w, h)], 1, `point ${i} of ${n} at ${x}, ${y} is off the mask`);
    }
  }
  assert.notDeepEqual(pointsFromMask(mask, w, h, 500, 11), pointsFromMask(mask, w, h, 500, 12));
});

test("points spread evenly over the mask: every part holds its share", timeout, () => {
  const { mask, w, h } = ell(), n = 6000, size = 20;
  const area = new Map<number, number>(), held = new Map<number, number>();
  const block = (x: number, y: number) => Math.floor(y / size) * 1000 + Math.floor(x / size);
  let total = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
    total++;
    area.set(block(x, y), (area.get(block(x, y)) ?? 0) + 1);
  }
  const points = pointsFromMask(mask, w, h, n, 3);
  for (let i = 0; i < n; i++) {
    const k = block((points[2 * i] + 0.5) * w, (0.5 - points[2 * i + 1]) * h);
    held.set(k, (held.get(k) ?? 0) + 1);
  }
  for (const [k, pixels] of area) {
    const want = n * pixels / total;
    assert.ok(Math.abs((held.get(k) ?? 0) - want) <= Math.max(3, 0.1 * want), `part ${k}: ${held.get(k)} of ${want.toFixed(1)}`);
  }
});

test("an empty mask is refused, never a word with no points", timeout, () => {
  assert.throws(() => pointsFromMask(new Uint8Array(12), 4, 3, 10, 1), /nothing was drawn/);
  assert.throws(() => pointsFromMask(new Uint8Array(5), 4, 3, 10, 1), /4 x 3/);
});

test("shapes fill their box to its edges and are the shapes they name", timeout, () => {
  const inked = (shape: "arrow" | "heart" | "star" | "ring", w = 200, h = 200) => {
    const mask = shapeMask(shape, w, h);
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    assert.ok(x0 <= 0.03 * w && x1 >= 0.97 * w - 1 && y0 <= 0.04 * h && y1 >= 0.96 * h - 1, `${shape}: ${[x0, x1, y0, y1]}`);
    return (x: number, y: number) => mask[Math.floor(y * h) * w + Math.floor(x * w)] === 1; // x right, y down, 0..1
  };
  const ring = inked("ring");
  assert.ok(!ring(0.5, 0.5) && ring(0.5, 0.05) && ring(0.95, 0.5));
  const arrow = inked("arrow", 280, 200); // points to the reader's right
  assert.ok(arrow(0.97, 0.5) && arrow(0.05, 0.5) && !arrow(0.05, 0.1) && !arrow(0.97, 0.1));
  const heart = inked("heart");
  assert.ok(heart(0.5, 0.9) && !heart(0.5, 0.04) && heart(0.25, 0.1) && heart(0.75, 0.1) && !heart(0.05, 0.9));
  const star = inked("star");
  assert.ok(star(0.5, 0.04) && star(0.5, 0.5) && !star(0.05, 0.05) && !star(0.5, 0.97));
});

test("a figure's box: a word's by its longest line, a shape's by its breadth; a mask keeps the box's proportions", timeout, () => {
  const one = figureBox({ lines: ["UPTOWN"] }, 0.5);
  assert.equal(one.h, 0.5);
  assert.ok(one.w > 2 && one.w < 3.2);
  const two = figureBox({ lines: ["UP", "UPTOWN"] }, 0.5);
  assert.equal(two.w, one.w);
  assert.ok(two.h > 1.1 && two.h < 1.3);
  assert.deepEqual(figureBox({ shape: "heart" }, 0.8), { w: 0.8, h: 0.8 });
  assert.ok(figureBox({ shape: "arrow" }, 1).w > 1);
  const [w, h] = maskSize(2.7, 0.5);
  assert.ok(Math.max(w, h) === 1024 && Math.abs(w / h - 5.4) < 0.05);
  assert.deepEqual(maskSize(0.5, 2.7), [h, w]);
});

test("lettering is fitted into the planned box by its real ink, descenders too, whatever the font", timeout, () => {
  // widths a font could measure at 100 px: one that is far wider than the plan, one narrower
  for (const wide of [120, 40]) {
    const ink = (line: string) => ({ left: 4, right: wide * line.length, ascent: 72, descent: /[gpy]/.test(line) ? 21 : 0 });
    for (const lines of [["UPTOWN"], ["Uptown"], ["Up", "Queens"]]) {
      const { scale, at } = layoutLines(lines, ink, 72, 1024, 300);
      lines.forEach((line, k) => {
        const m = ink(line), [x, y] = at[k];
        assert.ok(x - m.left * scale >= -1e-6 && x + m.right * scale <= 1024 + 1e-6, `${line} across`);
        assert.ok(y - m.ascent * scale >= -1e-6 && y + m.descent * scale <= 300 + 1e-6, `${line} down`);
      });
      if (lines.length > 1) assert.ok(at[1][1] - at[0][1] > 72 * scale); // the lines never touch
    }
  }
});

test("a figure from a project file is checked: exactly one kind, words to show, a known shape, a plain logo name", timeout, () => {
  const refuse = (f: unknown, why: RegExp) => assert.throws(() => checkFigure("word", f as Figure), (e: Error) => {
    assert.match(e.message, /graphic "word"/);
    assert.match(e.message, why);
    return true;
  });
  refuse(undefined, /figure/);
  refuse({}, /figure/);
  refuse({ lines: ["A"], shape: "star" }, /one of/);
  refuse({ lines: [] }, /words/);
  refuse({ lines: [" "] }, /words/);
  refuse({ lines: [3] }, /words/);
  refuse({ shape: "constructor" }, /arrow, heart, star, ring/);
  for (const logo of ["../secret.png", "a/b.png", "logo", "logo.exe", "C:\\logo.png", "https://example.com/a.png"]) refuse({ logo }, /public\/logos/);
  for (const good of [{ lines: ["Uptown", "2 min"] }, { shape: "ring" }, { logo: "note3-gather.svg" }]) checkFigure("word", good as Figure);
  assert.notEqual(figureKey({ lines: ["A B"] }), figureKey({ lines: ["A", "B"] }));
});

test("formState: nothing before t0, whole by the settle time, held to `until`, then home; the same after a seek", timeout, () => {
  for (const [design, settle] of [["calmLift", 2.5], ["swarm", 3], ["pourSand", 3], ["crystallize", 2]] as const) {
    const at = (s: number) => formState(design, s, 6);
    assert.deepEqual(at(-1), { out: 0, hold: 0, back: 0 });
    assert.deepEqual(at(0), { out: 0, hold: 0, back: 0 });
    assert.ok(at(settle / 2).out > 0.4 && at(settle / 2).out < 0.6 && at(settle / 2).hold === 0);
    assert.deepEqual(at(settle), { out: 1, hold: 1, back: 0 });
    assert.deepEqual(at(6), { out: 1, hold: 1, back: 0 });
    assert.ok(at(6 + FORMATION_BACK / 2).back > 0.4 && at(6 + FORMATION_BACK / 2).hold === 0);
    assert.deepEqual(at(6 + FORMATION_BACK), { out: 1, hold: 0, back: 1 });
    assert.deepEqual(at(99), { out: 1, hold: 0, back: 1 });
    const fresh = at(4.2);
    at(9); at(2);
    assert.deepEqual(at(4.2), fresh);
    assert.deepEqual(formState(design, 500), { out: 1, hold: 1, back: 0 }, "no `until`: it stays");
  }
  assert.throws(() => formState("wobble", 1), /calmLift, swarm, pourSand, crystallize/);
  assert.throws(() => formState("constructor", 1), /calmLift/);
});

test("every design's slowest point is there at the settle time and home at the end", timeout, () => {
  const { mask, w, h } = ell();
  const points = pointsFromMask(mask, w, h, 2000, 5);
  for (const design of ["calmLift", "swarm", "pourSand", "crystallize"]) {
    const table = pointTable(design, points, 5);
    assert.equal(table.length, 4 * 2000);
    let slow = 0, early = 1;
    for (let i = 0; i < 2000; i++) {
      assert.equal(table[4 * i], points[2 * i]);
      assert.equal(table[4 * i + 1], points[2 * i + 1]);
      const order = table[4 * i + 2];
      assert.ok(order >= 0 && order <= 1);
      slow = Math.max(slow, order); early = Math.min(early, order);
      assert.equal(progress({ out: 0, hold: 0, back: 0 }, order), 0);
      assert.equal(progress({ out: 1, hold: 1, back: 0 }, order), 1);
      assert.equal(progress({ out: 1, hold: 0, back: 1 }, order), 0);
      const half = progress({ out: 0.5, hold: 0, back: 0 }, order);
      assert.ok(half >= 0 && half <= 1);
    }
    assert.ok(slow > 0.9 && early < 0.1, `${design} uses its whole time`);
  }
  // calmLift and pourSand fill from the bottom, crystallize from the left
  const orderAt = (design: string, xy: number[]) => pointTable(design, new Float32Array(xy), 5)[2];
  assert.ok(orderAt("calmLift", [0, -0.45]) < orderAt("calmLift", [0, 0.45]));
  assert.ok(orderAt("pourSand", [0, -0.45]) < orderAt("pourSand", [0, 0.45]));
  assert.ok(orderAt("crystallize", [-0.45, 0]) < orderAt("crystallize", [0.45, 0]));
});

test("a formation's splats come from all over its source, the same ones every time, and too few stops the film", timeout, () => {
  const inSource = (i: number) => i >= 1000 && i < 3000;
  const picked = pickSplats(5000, inSource, 400, 9);
  assert.equal(picked.length, 400);
  assert.equal(new Set(picked).size, 400);
  assert.ok(picked.every(inSource));
  assert.deepEqual(picked, pickSplats(5000, inSource, 400, 9));
  assert.deepEqual(picked, Uint32Array.from(picked).sort(), "in stored order");
  for (let part = 0; part < 4; part++) {
    const here = picked.filter(i => i >= 1000 + 500 * part && i < 1500 + 500 * part).length;
    assert.ok(here > 70 && here < 130, `${here} from quarter ${part}`);
  }
  // a scan with levels of detail offers only its finest splats
  const finest = Uint32Array.from({ length: 1000 }, (_, k) => 5 * k);
  assert.ok(pickSplats(1000, inSource, 300, 9, finest).every(i => i % 5 === 0 && inSource(i)));
  assert.throws(() => pickSplats(5000, inSource, 2001, 9), /holds 2000 splats and it needs 2001/);
});

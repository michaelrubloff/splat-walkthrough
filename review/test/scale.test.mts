import { test } from "node:test";
import assert from "node:assert/strict";
import { frameAt, tOf, xOf, zoomAt, type Scale } from "../src/page/scale.ts";

const s: Scale = { durationS: 20, widthPx: 1000, zoom: 1, offsetS: 0 };

test("time and x are inverses", () => {
  assert.equal(xOf(s, 5), 250);
  assert.equal(tOf(s, 250), 5);
});

test("zooming keeps the time under the pointer", () => {
  const z = zoomAt(s, 250, 2);
  assert.equal(z.zoom, 2);
  assert.equal(Math.round(xOf(z, 5)), 250);
});

test("zoom stays within 1 and 64 and the view stays inside the film", () => {
  assert.equal(zoomAt(s, 500, 0.1).zoom, 1);
  assert.equal(zoomAt({ ...s, zoom: 64 }, 500, 2).zoom, 64);
  const z = zoomAt(s, 1000, 4);
  assert.equal(z.offsetS + 20 / z.zoom <= 20 + 1e-9, true);
});

test("frameAt rounds to a frame and clamps", () => {
  assert.equal(frameAt(s, 250, 30, 600), 150);
  assert.equal(frameAt(s, -50, 30, 600), 0);
  assert.equal(frameAt(s, 5000, 30, 600), 599);
});

test("zooming out or past the edges clamps offset inside [0, duration - visible]", () => {
  const z1 = zoomAt(s, 0, 4);
  assert.equal(z1.offsetS, 0);
  const z2 = zoomAt(z1, -200, 2);
  assert.equal(z2.offsetS, 0);
  const z3 = zoomAt({ durationS: 20, widthPx: 1000, zoom: 4, offsetS: 15 }, 500, 0.25);
  assert.equal(z3.zoom, 1);
  assert.equal(z3.offsetS, 0);
});

test("degenerate scales return 0 safely", () => {
  const empty: Scale = { durationS: 0, widthPx: 1000, zoom: 1, offsetS: 0 };
  assert.equal(xOf(empty, 5), 0);
  assert.equal(tOf(empty, 250), 0);
  assert.equal(frameAt(empty, 250, 30, 0), 0);
  assert.equal(zoomAt(empty, 250, 2).offsetS, 0);
});

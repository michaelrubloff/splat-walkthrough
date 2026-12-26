import assert from "node:assert/strict";
import { test } from "node:test";
import { createTiming } from "../src/page/timing.ts";

test("open timings use the page clock once per step, even across remounts", { timeout: 10_000 }, () => {
  const lines: string[] = [];
  const timing = createTiming(null, () => 9000, line => lines.push(line));
  for (const step of ["state", "film", "mount-start", "engine-ready", "first-frame", "mount-start", "engine-ready", "first-frame"] as const) {
    timing.open(step, lines.length + 0.6);
  }
  assert.deepEqual(lines, [
    "[timing] open:state 1", "[timing] open:film 2", "[timing] open:mount-start 3",
    "[timing] open:engine-ready 4", "[timing] open:first-frame 5",
  ]);
});

test("a staged open prints its marks between the older ones, each once", { timeout: 2000 }, () => {
  const lines: string[] = [];
  const { open } = createTiming(null, () => 0, line => lines.push(line));
  // The engine is given open itself, so it must work without its object.
  for (const step of ["base-read", "base-uploaded", "engine-ready", "first-frame", "rest-read", "exact-frame", "exact-frame"] as const) {
    open(step, 10 * (lines.length + 1));
  }
  assert.deepEqual(lines, ["base-read 10", "base-uploaded 20", "engine-ready 30", "first-frame 40", "rest-read 50", "exact-frame 60"]
    .map(line => "[timing] open:" + line));
});

test("an in-page swap tracks its warm-up and first visible draw in the added window", { timeout: 30_000 }, () => {
  const lines: string[] = [];
  const timing = createTiming(null, () => 0, line => lines.push(line));
  const ev = {};
  timing.event(ev, [[0, 1]]);
  timing.decision(ev, "swap", [[0, 1], [2, 4]]);
  timing.step("swap-done");
  timing.step("warm-done");
  timing.draw(0.5);
  timing.draw(3);
  timing.draw(3.5);
  assert.deepEqual(lines.map(line => line.split(" ")[1]), ["event", "decision:swap", "swap-done", "warm-done", "frame-in-window"]);
});

test("a reload keeps the POST clock and only the first draw inside a new window counts", { timeout: 30_000 }, () => {
  let ms = 1000;
  let saved: string | null = null;
  const lines: string[] = [];
  const page = () => createTiming({
    getItem: () => saved,
    setItem: (_, value) => { saved = value; },
    removeItem: () => { saved = null; },
  }, () => ms, line => lines.push(line));
  const before = page();
  before.post();
  ms += 5;
  const ev = {};
  before.event(ev, [[0, 5]]);
  ms += 2;
  before.decision(ev, "reload");
  before.reload();
  ms += 100;
  const after = page();
  assert.equal(saved, null);
  after.loaded([[0, 5], [6, 10]]);
  after.draw(2);
  after.draw(6);
  ms += 1;
  after.draw(7);
  after.draw(8);
  // A later remount of the same scan is not another edit.
  after.loaded([[0, 5], [6, 10]]);
  after.draw(7);
  assert.deepEqual(lines, [
    "[timing] event 5", "[timing] decision:reload 7", "[timing] reload-start 7",
    "[timing] scan-loaded 107", "[timing] frame-in-window 108",
  ]);
});

test("queued events keep their own start and unchanged windows never count", { timeout: 30_000 }, () => {
  let ms = 500;
  const lines: string[] = [];
  const timing = createTiming(null, () => ms, line => lines.push(line));
  const first = {}, next = {};
  timing.event(first, []);
  ms += 10;
  timing.event(next, [[1, 2]]);
  timing.decision(first, "none", []);
  ms += 2;
  timing.decision(next, "none", [[1, 2]]);
  timing.draw(1.5);
  assert.deepEqual(lines, ["[timing] event 0", "[timing] event 0", "[timing] decision:none 10", "[timing] decision:none 2"]);
});

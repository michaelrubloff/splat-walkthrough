import assert from "node:assert/strict";
import { test } from "node:test";
import { createTiming } from "../src/page/timing.ts";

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

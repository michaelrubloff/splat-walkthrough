import { test } from "node:test";
import assert from "node:assert/strict";
import { GfxProfile } from "../src/gfxProfile.ts";

test("graphics profiling separates pieces and stages and includes the warm tail", () => {
  let time = 0;
  const rows: any[] = [];
  const profile = new GfxProfile(() => time, row => rows.push(row));
  for (let i = 0; i < 301; i++) {
    const start = profile.start();
    time += i === 0 ? 100 : 2;
    profile.end("update", "sign", start);
  }
  assert.equal(rows.length, 301);
  assert.equal(rows[0].firstMs, 100);
  assert.equal(rows[300].count, 301);
  assert.equal(rows[300].totalMs, 700);
  assert.equal(rows[300].warmMeanMs, 2);
  assert.equal(rows[1].cpuOnly, true);
  profile.end("probe", "sign", profile.start());
  profile.end("update", "arrow", profile.start());
  assert.equal(rows.length, 303);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatReport, groundAreaPx, summarizeChecks } from "../src/gfxAddReport.ts";
import * as report from "../src/gfxAddReport.ts";

const timeout = { timeout: 5000 };
const pieces = [
  { name: "West", kind: "title", hasText: true },
  { name: "Turn", kind: "paint", hasText: false },
  { name: "Path", kind: "route", hasText: false },
];
const flags = [1, 1, 1, 0, 1, 1, 1, 1, 1, 1];

test("tiles use draw midpoint, finished frame, covered moment, and one project light pair", timeout, () => {
  const box: [number, number, number, number] = [30, 12, 80, 70];
  const saved = [{ name: "lane", draws: 6, done: 12, box, selfLit: true },
    { name: "arrow", draws: 14, done: 17, cover: 22, selfLit: false }];
  const tiles = report.buildTiles(saved, false);
  assert.deepEqual(tiles.map(t => [t.piece, t.role, t.frame, t.gfx]), [
    ["lane","draws",6,true], ["lane","done",12,true], ["lane","ground",12,true], ["lane","ground",12,false],
    ["lane","selflit",12,true], ["lane","selflit",12,false], ["lane","light",12,true], ["lane","light",12,false],
    ["arrow","draws",14,true], ["arrow","done",17,true], ["arrow","cover",22,true]]);
  assert.ok(tiles.filter(t => t.check === "ground").every(t => t.box === box));
  assert.deepEqual(report.buildTiles(saved, true), tiles.filter(t => t.check !== "light"));
});
const projection = {
  fps: 4, frames: 10, cam: Array.from({ length: 10 }, () => [0, 1, 0]),
  items: [
    { name: "West", kind: "title", center: [0, 1, -4], corners: [[-1, 2, -4], [1, 2, -4], [-1, 0, -4], [1, 0, -4]] },
    { name: "Turn", kind: "paint", center: [0, 0, -4], corners: [[-1, 0, -5], [1, 0, -5], [-1, 0, -3], [1, 0, -3]] },
    { name: "Path", kind: "route", center: [0, 0, -4], corners: [[0, 0, -2], [0, 0, -4], [0, 0, -6]] },
  ].map(item => ({ ...item, f0: 0, f1: 10, done: 1, inFrame: flags, dist: Array(10).fill(4) })),
};
const exportText = `film: 10 frames (2.50 s); 3 item(s)

title "West": draws 0.00-0.25 s
  wholly in frame: 0.00-0.50 s, 1.00-2.25 s
  finished and wholly in frame: 0.25-0.50 s, 1.00-2.25 s
  capitals about 18-23 px on a 1920x1080 (16:9) frame while it can be read

paint "Turn": draws 0.00-0.25 s
  wholly in frame: 0.00-0.50 s, 1.00-2.25 s
  finished and wholly in frame: 0.25-0.50 s, 1.00-2.25 s
  capitals about 12-17 px on a 1920x1080 (16:9) frame while it can be read   <-- under 18 px: make it larger or bring it nearer

route "Path": draws 0.00-0.25 s
  wholly in frame: 0.00-0.50 s, 1.00-2.25 s
  finished and wholly in frame: 0.25-0.50 s, 1.00-2.25 s

wrote tools/out/gfx_projection.json (next: python -I tools/gfxcover.py)`;

function coverage(coveredFrames: number[] = []) {
  const rows = [1, 2, 4, 5, 6, 7, 8, 9].map((f): [number, number] =>
    [f / 4, coveredFrames.includes(f) ? 1 / 9 : 0]);
  return { fps: 4, step: 1, items: [
    { name: "West", kind: "title", ground: false, rows },
    { name: "Turn", kind: "paint", ground: true, rows: [] },
    { name: "Path", kind: "route", ground: true, rows: [] },
  ] };
}

test("summarizes in-frame times and caps for the requested pieces in order", timeout, () => {
  const [route, title] = summarizeChecks(projection, exportText.replaceAll("\n", "\r\n"), coverage(), [pieces[2], pieces[0]]);
  assert.equal(route.name, "Path");
  assert.equal(route.capsPx, undefined);
  assert.deepEqual(title, { name: "West", inFrame: "0.00-0.50 s, 1.00-2.25 s", capsPx: 18, covered: "no", warnings: [] });
  assert.equal(summarizeChecks(projection, exportText, coverage(), []).length, 0);
});

test("caps under 18 px while read fail a text piece even when the minimum rounds to 18", timeout, () => {
  const flagged = exportText.replace("while it can be read\n", "while it can be read   <-- under 18 px: make it larger or bring it nearer\n");
  const [title, glyph] = summarizeChecks(projection, flagged, coverage(), pieces);
  assert.equal(title.capsPx, 18);
  assert.match(title.warnings.join(" "), /under 18 px/);
  assert.equal(glyph.capsPx, 12);
  assert.deepEqual(glyph.warnings, []);
  assert.equal(glyph.covered, "not tested (on the ground)");
});

test("covered while read fails, in passing does not", timeout, () => {
  function title(frames: number[]) {
    return summarizeChecks(projection, exportText, coverage(frames), pieces)[0];
  }
  // Frame 3 was outside the reading window. Exactly one quarter of the samples are covered.
  assert.equal(title([2, 4]).covered, "in passing");
  assert.deepEqual(title([2, 4]).warnings, []);
  // Two consecutive samples last exactly half a second.
  assert.equal(title([8, 9]).covered, "covered while read 2.00-2.25 s");
  assert.match(title([8, 9]).warnings.join(" "), /covered while read/);
  assert.equal(title([1, 4, 7]).covered, "covered while read 0.25-0.25 s");
  assert.equal(title([1, 5, 6, 7]).covered, "covered while read 1.25-1.75 s");
});

test("uses the producer's actual stride and handles an empty reading window", timeout, () => {
  const cover = coverage();
  // At 18 fps gfxcover's round(fps / 4) is 4 frames. Two samples cover less than 0.5 s.
  cover.fps = 18;
  cover.step = 4;
  const frames = 32;
  const item = { ...projection.items[0], done: 0, f1: frames, inFrame: Array(frames).fill(1), dist: Array(frames).fill(4) };
  const film = { fps: 18, frames, cam: Array(frames).fill([0, 1, 0]), items: [item] };
  cover.items[0].rows = Array.from({ length: 8 }, (_, i) => [i * 4 / 18, i >= 6 ? 1 / 9 : 0]);
  assert.equal(summarizeChecks(film, exportText, cover, [pieces[0]])[0].covered, "in passing");
  cover.items[0].rows = [];
  item.inFrame = Array(frames).fill(0);
  const [unseen] = summarizeChecks(film, "", cover, [pieces[0]]);
  assert.equal(unseen.covered, "no");
  assert.equal(unseen.inFrame, "never");
  assert.equal(unseen.capsPx, undefined);
  assert.match(formatReport([unseen], {}), /capitals not measured/);
  assert.match(formatReport(summarizeChecks(projection, exportText, coverage(), [pieces[2]]), {}), /footprint not measured/);
});

test("a small ground footprint warns using the largest projected area", timeout, () => {
  const corners = [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 70, y: 50 }, { x: 20, y: 50 }];
  assert.equal(groundAreaPx(corners), 2000);
  assert.equal(groundAreaPx([...corners].reverse()), 2000);
  assert.equal(groundAreaPx(corners.slice(0, 2)), 0);
  // The CLI supplies the maximum across frames on its in-memory projection item.
  const measured = { ...projection, items: projection.items.map(item => ({
    ...item, groundAreaPx: item.kind === "route" ? 1999.75 : 2000,
  })) };
  const [title, paint, route] = summarizeChecks(measured, exportText, coverage(), pieces);
  assert.equal(title.groundAreaPx, undefined);
  assert.equal(paint.groundAreaPx, 2000);
  assert.deepEqual(paint.warnings, []);
  assert.equal(route.groundAreaPx, 1999.75);
  assert.match(route.warnings.join(" "), /under 2,000 px/);
});

test("the report stays within six lines per piece and retains each warning and extra", timeout, () => {
  const [title, paint] = summarizeChecks(projection, exportText, coverage([1, 2]), pieces);
  const line = { ...paint, groundAreaPx: 500, warnings: ["small footprint", "second warning"] };
  const extra = { West: ["walk approved"], Turn: ["first still\r\nsecond still", "third still", "fourth still"] };
  const reports = [title, line].map(item => formatReport([item], extra));
  for (const report of reports) assert.ok(report.split(/\r?\n/).length <= 6);
  for (const word of ["West", title.inFrame, "18 px", title.covered, "walk approved"]) assert.ok(reports[0].includes(word));
  for (const word of ["Turn", "12 px", "500", line.covered, ...line.warnings, "first still", "second still", "third still", "fourth still"]) {
    assert.ok(reports[1].includes(word));
  }
  assert.equal(formatReport([title, line], extra), reports.join("\n"));
  assert.equal(formatReport([], extra), "");
});

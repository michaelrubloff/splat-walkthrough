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

test("ground done and comparison tiles share the largest footprint frame; draws keep the midpoint", timeout, () => {
  const box: [number, number, number, number] = [30, 12, 80, 70];
  const footprint = { frame: 21, box, poly: [[30,12],[80,12],[50,70]] as report.Polygon, exclude: [box] };
  const saved = [{ name: "lane", draws: 6, done: 12, footprint, selfLit: true },
    { name: "arrow", draws: 14, done: 17, cover: 22, selfLit: true }];
  const tiles = report.buildTiles(saved, false);
  // A ground piece can be out of view at its finish frame (12): its self-lit and light pairs are where its footprint is.
  assert.deepEqual(tiles.map(t => [t.piece, t.role, t.frame, t.gfx]), [
    ["lane","draws",6,true], ["lane","done",21,true], ["lane","ground",21,true], ["lane","ground",21,false],
    ["lane","selflit",21,true], ["lane","selflit",21,false], ["lane","light",21,true], ["lane","light",21,false],
    ["arrow","draws",14,true], ["arrow","done",17,true], ["arrow","cover",22,true], ["arrow","selflit",17,true], ["arrow","selflit",17,false]]);
  assert.ok(tiles.filter(t => t.check === "ground").every(t => t.box === box && t.poly === footprint.poly && t.exclude === footprint.exclude));
  // the light on the scan is counted over the whole frame, not only inside the footprint
  assert.ok(tiles.filter(t => t.check === "selflit" || t.check === "light").every(t => !t.box && !t.poly && !t.exclude));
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
  assert.equal(title([8,9]).covered, "no; covered later at 2.00 s (in passing)");
  assert.deepEqual(title([8,9]).warnings, []);
  // Only two samples in the first window: one covered sample exceeds one quarter.
  const both = title([2,4,5]);
  assert.equal(both.covered, "covered while read 0.50-0.50 s; covered later at 1.00 s (in passing)");
  assert.equal((formatReport([both], {}).match(/covered while read/g) ?? []).length, 1);
  const sparse = coverage([4,5]).items[0];
  sparse.rows = sparse.rows.filter(([t]) => t >= 1);
  assert.deepEqual(report.coverage(sparse, 4, 1, projection.items[0]), { text: "no; covered later at 1.00 s (in passing)" });
  const uninterrupted = { ...projection.items[0], inFrame: Array(10).fill(1) };
  assert.equal(report.coverage(coverage([2,4]).items[0], 4, 1, uninterrupted).text, "in passing");
});

test("near-camera uses moving 3D centers and the half-open drawn frame interval", timeout, () => {
  const lens = () => [0,0,0] as const;
  const center = (f: number): [number,number,number] => [0, [0, 1, 0.6, 0][f], f === 2 ? 0.2 : 0];
  assert.equal(report.nearCameraWarning(1,3,4,lens,center),
    "the walk passes 0.63 m from it at 0.50 s; ask the user before moving it");
  assert.equal(report.nearCameraWarning(1,2,4,lens,center), undefined);
  assert.equal(report.nearCameraWarning(2,2,4,lens,center), undefined);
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
  const line = { ...paint, missingFootprint: undefined, groundAreaPx: 500, warnings: ["small footprint"] };
  const extra = { West: ["walk approved"], Turn: ["first still\r\nsecond still", "visible: 42 px in its footprint; may not read"] };
  const reports = [title, line].map(item => formatReport([item], extra));
  for (const report of reports) assert.ok(report.split(/\r?\n/).length <= 6);
  for (const word of ["West", title.inFrame, "18 px", title.covered, "walk approved"]) assert.ok(reports[0].includes(word));
  for (const word of ["Turn", "12 px", "500", line.covered, ...line.warnings, "first still", "second still", "visible: 42 px"]) {
    assert.ok(reports[1].includes(word));
  }
  assert.equal(formatReport([title, line], extra), reports.join("\n"));
  assert.equal(formatReport([], extra), "");
});

test("the wall line names the fit's residual, facing, flat width, clear height and radius", timeout, () => {
  const wall = { at: { u: 1, v: 2, y: 1.6 }, normal: { u: 0.9941, v: -0.1084 }, along: { u: -0.1084, v: -0.9941 },
    ground: 0.05, width: 2.4, top: 3.104, rms: 0.0123, r: 0.25 };
  assert.equal(report.wallLine("note5-neon", wall),
    "note5-neon  wall: rms 0.012 m, faces (0.99, -0.11), flat 2.40 m wide, clear to 3.10 m, r 0.25 m");
  const { r: _, ...withoutRadius } = wall;
  assert.equal(report.wallLine("w", { ...withoutRadius, normal: { u: -0.0004, v: 1 } }),
    "w  wall: rms 0.012 m, faces (0.00, 1.00), flat 2.40 m wide, clear to 3.10 m");
});

test("a piece never in frame once finished fails, and its done tile shows it where it first is", timeout, () => {
  const exportText = "";
  const film = (inFrame: number[], kind = "title") => ({ fps: 4, frames: 10, cam: Array(10).fill([0, 1, 0]),
    items: [{ name: "West", kind, f0: 0, f1: 10, done: 4, inFrame, dist: Array(10).fill(4) }] });
  const cover = (kind = "title", ground = false) => ({ fps: 4, step: 1, items: [{ name: "West", kind, ground, rows: [] as [number, number][] }] });
  const piece = { name: "West", kind: "title", hasText: false };
  const fail = /FAIL - never seen finished from the front/;
  // seen only while it draws (frames 1-3): never read
  const [early] = summarizeChecks(film([0, 1, 1, 1, 0, 0, 0, 0, 0, 0]), exportText, cover(), [piece]);
  assert.ok(early.warnings.some(w => fail.test(w)), early.warnings.join("; "));
  // seen once finished (frame 7): read; the done tile moves there
  const [late] = summarizeChecks(film([0, 0, 0, 0, 0, 0, 0, 1, 1, 0]), exportText, cover(), [piece]);
  assert.ok(!late.warnings.some(w => fail.test(w)));
  assert.equal(report.doneTileFrame([0, 0, 0, 0, 0, 0, 0, 1, 1, 0], 4, 10), 7);
  assert.equal(report.doneTileFrame([1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 4, 10), 4);
  assert.equal(report.doneTileFrame(Array(10).fill(0), 4, 10), 4, "never: the finished frame");
  assert.equal(report.doneTileFrame([0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 4, 9), 4, "not after it is taken away");
  // covered by the scan where it is first whole (frames 4-5, sampled every 2 frames at 30 fps): the done tile (and its
  // self-lit pair) waits for the first frame nothing is in front of it, as the reading moment does
  const clear = report.uncoveredAt({ rows: [[4 / 30, 0.5], [6 / 30, 0], [8 / 30, 0.2]] }, 30, 2);
  assert.deepEqual([3, 4, 5, 6, 7, 8, 9, 10].map(clear), [false, false, false, true, true, false, false, false],
    "a frame takes the sample at or before it, less than a step back; an untested frame is not clear");
  assert.equal(report.doneTileFrame(Array(10).fill(1), 4, 10, clear), 6);
  assert.equal(report.doneTileFrame(Array(10).fill(1), 4, 10, () => false), 4, "never clear: the first whole frame");
  // a ground piece is judged by its footprint instead
  const [ground] = summarizeChecks(film(Array(10).fill(0), "paint"), exportText, cover("paint", true),
    [{ name: "West", kind: "paint", hasText: false }]);
  assert.ok(!ground.warnings.some(w => fail.test(w)));
});

test("capitals are judged on the frames read clear of the scan, as the reading distance is; with none clear, on all read", timeout, () => {
  // review r4, Important 2: a sign sized from its farthest clear frame failed on a farther frame the scan hides
  const caps = [30, 12, 14, 0, 24, 22, 20, 19, 25, 26]; // per frame, from export-gfx; frames 1-2 are far and hidden
  const withCaps = { ...projection, items: projection.items.map(item => item.name === "West" ? { ...item, caps } : item) };
  const flaggedText = exportText.replace("capitals about 18-23 px on a 1920x1080 (16:9) frame while it can be read",
    "capitals about 12-30 px on a 1920x1080 (16:9) frame while it can be read   <-- under 18 px: make it larger or bring it nearer");
  const [title] = summarizeChecks(withCaps, flaggedText, coverage([1, 2]), pieces);
  assert.equal(title.capsPx, 19);
  assert.ok(!title.warnings.some(w => /under 18 px/.test(w)), title.warnings.join("|"));
  // seen clear only where the capitals are small, it still fails
  const [small] = summarizeChecks(withCaps, flaggedText, coverage([4, 5, 6, 7, 8, 9]), pieces);
  assert.equal(small.capsPx, 12);
  assert.match(small.warnings.join(" "), /FAIL - capitals under 18 px while read/);
  // no frame read clear: every read frame counts, as before
  const [hidden] = summarizeChecks(withCaps, flaggedText, coverage([1, 2, 4, 5, 6, 7, 8, 9]), pieces);
  assert.equal(hidden.capsPx, 12);
  assert.match(hidden.warnings.join(" "), /under 18 px/);
});

test("focus compares blur with capitals on the same clear reading frame, across every run", timeout, () => {
  const caps = [20, 40, 20, 20, 20, 30, 40, 50, 20, 20];
  const item = { ...projection.items[0], f1: 9, caps };
  const film = { ...projection, focus: Array(10).fill(12) };
  const check = (blurPx: number[], hidden = [1], hasText = true) =>
    summarizeChecks({ ...film, items: [{ ...item, blurPx }] }, "", coverage(hidden), [{ ...pieces[0], hasText }])[0];
  // The sharp frames are before settle, covered, out of frame, or after removal. The best clear frame is 7.
  const blur = [0, 0, 4, 0, 4, 5, 7, 5, 8, 0];
  assert.match(formatReport([check(blur)], {}), /WARNING .*1\.75 s, blur radius 5\.0 px against 50\.0 px capitals.*note.*12\.0 m/);
  assert.doesNotMatch(check(blur.map((px, f) => f === 7 ? 4.9 : px)).warnings.join(" "), /focus/, "one sharp enough frame");
  assert.deepEqual(check(blur, []).warnings, [], "frame 1 is sharp when uncovered");
  assert.ok(!check(blur, [1, 2, 4, 5, 6, 7, 8]).warnings.some(w => w.includes("focus")), "never clear");
  assert.doesNotMatch(check(blur, [1], false).warnings.join(" "), /focus/, "no words");
});

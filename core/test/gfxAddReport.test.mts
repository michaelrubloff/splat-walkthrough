import assert from "node:assert/strict";
import { test } from "node:test";
import { formatReport, groundAreaPx, summarizeChecks } from "../src/gfxAddReport.ts";
import * as report from "../src/gfxAddReport.ts";
import { apertureFor, dofRadius } from "../src/dof.ts";
import { depthAdvice, MAX_BLUR_SHARE } from "../src/gfxFocus.ts";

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
  assert.match(formatReport([check(blur)], {}), /WARNING .*1\.75 s, blur radius 5\.0 px against 50\.0 px capitals/);
  const once = blur.map((px, f) => f === 7 ? 1.9 : px);
  assert.match(check(once).warnings.join(" "), /lacks 0.5 s/, "one sharp frame");
  assert.match(check(once, []).warnings.join(" "), /lacks 0.5 s/, "two disconnected sharp frames");
  const consecutive = once.map((px, f) => f === 8 ? 0.7 : px);
  assert.doesNotMatch(check(consecutive).warnings.join(" "), /lacks 0.5 s/, "two consecutive frames at 4 fps");
  assert.match(check(consecutive).focusNote!, /First clear frame is soft/);
  assert.doesNotMatch(check(blur, [1, 2, 4, 5, 6, 7, 8]).warnings.join(" "), /lacks 0.5 s/, "never clear");
  assert.doesNotMatch(check(blur, [1], false).warnings.join(" "), /lacks 0.5 s/, "no words");
});

test("both printed depths meet the film lens and capital checks at the stated time", timeout, () => {
  const focus = 12.04, angle = apertureFor(130, focus), focal = 1536, k = 0.18 * focal;
  const advice = depthAdvice(focus, focal * Math.tan(angle / 2), 0.2, 394, k);
  const [lo, hi, nearCap, farCap] = [...advice.split("Try a note ")[1].matchAll(/(\d+\.\d+)/g)].map(m => Number(m[1]));
  for (const [d, printed] of [[lo, nearCap], [hi, farCap]]) {
    const caps = k / d, blur = Math.min(394, dofRadius(d, focus, angle, 0.2) * focal / d);
    assert.ok(blur < MAX_BLUR_SHARE * caps && caps >= 18, advice);
    assert.equal(+caps.toFixed(1), printed);
  }
  assert.ok(lo < focus && hi > focus);
  assert.match(depthAdvice(focus, 4, 0.2, 394, 1), /No verified depth/);
});

test("a focus interval between two centimeter marks gives no depth recommendation", timeout, () => {
  assert.equal(depthAdvice(2.005, 1000, 0, 394, 1),
    "No depth around focus keeps blur under 4% of the capitals at the reported precision.");
});

test("the report identifies the lettering drawn after depth of field", timeout, () => {
  for (const seeThroughLetters of ["etching", "frit"]) {
    const item = { ...projection.items[0], seeThroughLetters };
    const [line] = summarizeChecks({ ...projection, items: [item] }, exportText, coverage(), [pieces[0]]);
    assert.match(formatReport([line], {}), new RegExp(`see-through ${seeThroughLetters} is drawn after depth-of-field blur`));
  }
});

test("applying the printed t0 and until gives fifteen consecutive sharp clear frames", timeout, () => {
  const fps = 30, frames = 240, settle = 1.5, first = 120, end = 135;
  const indices = Array.from({length: frames}, (_, f) => f);
  const cover = {fps, step: 8, items: [{ name: "West", kind: "title", ground: false,
    rows: [] as [number, number][], sharpClearRuns: [[first, end] as [number, number]] }]};
  const check = (t0: number, until: number) => {
    const done = Math.round((t0 + settle) * fps), f1 = Math.round(until * fps);
    const item = {name: "West", done, f1, settle, inFrame: indices.map(f => +(f >= t0 * fps && f < f1)),
      caps: indices.map(() => 40), blurPx: indices.map(f => f >= first && f < end ? 1.59 : 1.6)};
    cover.items[0].rows = indices.filter(f => f >= done && f < f1 && (f - done) % cover.step === 0).map(f => [f / fps, 0]);
    return summarizeChecks({fps, frames, focus: indices.map(() => 12), items: [item]}, "", cover, [pieces[0]])[0];
  };
  for (const [t0, until] of [[5.5, 8], [0, 3], [2.5, (first + 1) / fps]]) {
    const line = check(t0, until);
    assert.match(line.warnings.join(" "), /lacks 0.5 s/);
    const edit = /--set West.t0=([\d.]+) --set West.until=([\d.]+)/.exec(line.focusNote!)!;
    assert.ok(edit);
    assert.deepEqual(check(+edit[1], +edit[2]).warnings, []);
  }
  cover.items[0].sharpClearRuns = [];
  assert.match(check(5.5, 8).focusNote!, /No verified timing edit/);
});

test("a timing suggestion respects a camera wake and the resulting coverage sample grid", timeout, () => {
  const frames = 60, fps = 30;
  const item = { name: "West", done: 40, f1: frames, settle: 0.2, hasWake: true,
    inFrame: Array(frames).fill(1), caps: Array(frames).fill(40), blurPx: Array(frames).fill(6) };
  item.blurPx.fill(0, 18, 38);
  const film = { frames, fps, focus: Array(frames).fill(12), items: [item] };
  const sample = { name: "West", kind: "title", ground: false, sharpClearRuns: [[18, 38] as [number, number]],
    rows: [[40 / fps, 0] as [number, number]] };
  const cover = { fps, step: 8, items: [sample] };
  // A wake at frame 5 settles at 11. The next sample in the verified run is frame 19.
  const check = (wake: number) => summarizeChecks(film, "", cover, [pieces[0]],
    (_name, t0, until) => t0 <= wake && wake < until ? wake : undefined)[0].focusNote;
  assert.match(check(5 / fps)!, /Sharp and clear 0\.63-1\.27 s with --set West.t0=0 --set West.until=/);
  assert.match(check(50 / fps)!, /No verified timing edit/);
});

test("focus warns at 4.4 px blur on 45 px capitals, passes at 1.7 px, and prints 4% when no depth fits", timeout, () => {
  const frames = 10, fps = 4;
  const item = { ...projection.items[0], done: 1, f1: 9, inFrame: Array(frames).fill(1), caps: Array(frames).fill(45) };
  const cover = { fps, step: 1, items: [{ name: "West", kind: "title", ground: false,
    rows: Array.from({ length: frames }, (_, f): [number, number] => [f / fps, 0]) }] };
  const check = (sigma: number) => summarizeChecks(
    { ...projection, frames, focus: Array(frames).fill(12), items: [{ ...item, blurPx: Array(frames).fill(sigma) }] },
    "", cover, [pieces[0]])[0];
  const soft = check(4.4);
  assert.match(soft.warnings.join(" "), /WARNING - lettering lacks 0\.5 s/);
  assert.ok(!soft.warnings.some(w => w.startsWith("FAIL")), "stays a warning");
  assert.deepEqual(check(1.7).warnings, []);
  assert.equal(depthAdvice(2.005, 1000, 0, 394, 1),
    "No depth around focus keeps blur under 4% of the capitals at the reported precision.");
});

test("doneTileFrame picks the sharpest clear frame (earliest on a tie) when caps and blurPx are given", timeout, () => {
  const inFrame = Array(10).fill(1);
  const clear = (f: number) => f >= 4;
  const caps = Array(10).fill(45);
  // Soft at first clear frame (4), sharper at 6, tied at 7, sharpest at 2 (before done) and 3 (covered)
  const blurPx = [0, 0, 0, 0, 4.4, 3.0, 2.2, 2.2, 3.5, 4.0];
  assert.equal(report.doneTileFrame(inFrame, 4, 10, clear, caps, blurPx), 6);
  // Without blurPx (or caps), keeps the first clear frame
  assert.equal(report.doneTileFrame(inFrame, 4, 10, clear, caps, undefined), 4);
  assert.equal(report.doneTileFrame(inFrame, 4, 10, clear), 4);
  // Lower blurPx/caps ratio wins even if blurPx is slightly higher on larger capitals
  const growingCaps = [40, 40, 40, 40, 30, 60, 60, 40, 40, 40];
  const growingBlur = [0, 0, 0, 0, 2.0, 2.5, 2.5, 4.0, 4.0, 4.0];
  assert.equal(report.doneTileFrame(inFrame, 4, 10, clear, growingCaps, growingBlur), 5);
});

test("a string of lights behind a column is no fault, one the scan always hides is", timeout, () => {
  const dressed = (name: string, kind: string) => ({ ...projection.items[0], name, kind });
  const film = { ...projection, items: [dressed("lights", "festoon"), dressed("screen", "screen")] };
  const check = (share: number, frames: number[]) => summarizeChecks(film, "", { fps: 4, step: 1, items: film.items.map(({ name, kind }) => ({ name, kind, ground: false,
    rows: [1, 2, 4, 5, 6, 7, 8, 9].map((f): [number, number] => [f / 4, frames.includes(f) ? share : 0]) })) }, [
    { name: "lights", kind: "festoon", hasText: false }, { name: "screen", kind: "screen", hasText: false }]);
  const [lights, screen] = check(0.4, [1, 2, 5]);
  assert.deepEqual(lights.warnings, []);
  assert.match(lights.covered, /^partly, by things in front of it, 0\.25-0\.50 s.*: look at the stills there$/);
  assert.match(screen.warnings.join(), /FAIL - covered while read/, "as before");
  assert.deepEqual(check(1, [1, 2, 4, 5, 6, 7, 8, 9])[0].warnings, ["FAIL - hidden behind the scan whenever it is in frame"]);
  assert.deepEqual(check(0, [])[0].covered, "no");
  const lamp = { ...dressed("lamp", "lantern"), inFrame: Array(projection.frames).fill(0) };
  const [hidden] = summarizeChecks({ ...projection, items: [lamp] }, "", { fps: 4, step: 1,
    items: [{ name: "lamp", kind: "lantern", ground: false, rows: [] }] }, [{ name: "lamp", kind: "lantern", hasText: false }]);
  assert.deepEqual(hidden.warnings, ["FAIL - never in frame once lit: check its position and timing"]);
});

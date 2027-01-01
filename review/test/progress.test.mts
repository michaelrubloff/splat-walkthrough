import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { confirmAnchor, readProgress } from "../src/progress.mts";
import { phaseTone, progressLine } from "../src/page/progress.ts";
import { renderPython } from "../src/renderPython.mts";
import { missingPython } from "./helpers.mts";

const survey = { skip: missingPython(renderPython(import.meta.dirname, process.platform)) };
const scene = { scale: 1, floor: 0, room: { C: [0,0], A: [1,0], N: [0,1] } };
const intent = { brief: "Start near the open side. Turn to the panel.", start: "open side", end: "exit", reveal: "panel" };
const brief = "walk-brief.json";
const scan = "public/scene.ply";
const calibration = "src/scene.json";
const views = "src/generated/survey.json";
const ledger = "tools/out/survey-review.json";
const clear = { people: "clear" };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "brief review "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name: string, value: unknown) => writeFileSync(join(root, name), JSON.stringify(value));
  for (const sub of ["src/generated", "public", "tools/out"]) mkdirSync(join(root, sub), { recursive: true });
  write(brief, intent);
  write(calibration, scene);
  write(views, [{x: 0}, {x: 1}]);
  write(scan, "no scan data needed for coverage");
  const read = () => readProgress(root);
  const inspected = async () => {
    write(ledger, { signature: (await read()).signature, views: { 0: clear, 1: clear } });
    return read();
  };
  return { root, write, read, inspected };
}

test("missing link, malformed inputs, provisional calibration and missing views yield precise next actions", survey, async t => {
  const { root, write, read } = fixture(t);
  unlinkSync(join(root, scan));
  assert.equal(progressLine(await read(), "loading"), "Check scan link");
  write(scan, 1);
  for (const invalid of [{ ...scene, TODO: "measure scale" }, { ...scene, floor: "unknown" }, { ...scene, scale: 0 },
    { ...scene, room: { ...scene.room, note: "TODO: describe room" } }, { ...scene, room: { ...scene.room, A: [0,1] } }]) {
    write(calibration, invalid);
    const p = await read();
    assert.equal(p.calibrated, false);
    assert.equal(p.canPlan, false);
    assert.match(p.issue!, /scale/);
  }
  write(calibration, { ...scene, added: ["snow.ply"] });
  assert.equal(progressLine(await read(), "ready"), "Single room required");
  write(calibration, scene);
  write(views, []);
  assert.match((await read()).issue!, /mkviews/);
  write(brief, { ...intent, duration: -10 });
  assert.match((await read()).issue!, /duration/);
  write(brief, { brief: 4 });
  assert.equal((await read()).canPlan, false);
  unlinkSync(join(root, brief));
  assert.equal((await read()).brief, null);
});

test("inspection counts use the signed ledger. Uncertainty blocks, known people retain a separate permission check", survey, async t => {
  const { root, write, read } = fixture(t);
  const p = await read();
  assert.match(p.signature!, /^[a-f0-9]{64}$/);
  assert.equal(p.views, 2);
  assert.equal(p.reviewed, 0);
  assert.equal(p.canPlan, false);
  assert.equal(progressLine(p, "loading"), "Loading preview");
  assert.match(progressLine(p, "ready"), /0 of 2/);
  await assert.rejects(confirmAnchor(root, { version: p.version, name: "exit", world: [0,1,2] }), { status: 409 });
  write(ledger, { signature: p.signature, views: { 0: clear } });
  assert.equal((await read()).reviewed, 1);
  write(ledger, { signature: p.signature, views: { 0: clear, 1: { people: "uncertain", notes: "door" } } });
  const uncertain = await read();
  assert.equal(uncertain.inspectionComplete, false);
  assert.match(progressLine(uncertain, "ready"), /uncertain/);
  write(ledger, { signature: p.signature, views: { 0: clear, 1: { people: "found", notes: "door" } } });
  const found = await read();
  assert.equal(found.found, 1);
  assert.equal(found.inspectionComplete, true);
  assert.deepEqual(found.missing, ["open side", "exit", "panel"]);
  assert.equal(found.canPlan, false);
  assert.match(progressLine(found, "ready"), /open side/);
  write(ledger, { signature: p.signature, views: { 0: clear, 1: {} } });
  assert.equal((await read()).inspectionComplete, false);
});

test("only a current, explicitly named world pin is saved. The second writer cannot overwrite an earlier pick", survey, async t => {
  const { root, inspected, read, write } = fixture(t);
  const p = await inspected();
  const data = { name: "exit", world: [0,0,1], version: p.version };
  for (const bad of [{ name: "window" }, { world: [0,1] }, { world: [0,NaN,1] }])
    await assert.rejects(confirmAnchor(root, { ...data, ...bad }), { status: 400 });
  write(brief + ".lock", "another writer");
  await assert.rejects(confirmAnchor(root, data), { status: 409 });
  unlinkSync(join(root, brief + ".lock"));
  const both = await Promise.allSettled([confirmAnchor(root, data), confirmAnchor(root, { ...data, world:[3,2,0] })]);
  assert.deepEqual(both.map(result => result.status).sort(), ["fulfilled","rejected"]);
  const saved = await read();
  assert.deepEqual(saved.missing, ["open side", "panel"]);
  assert.equal(saved.brief!.anchorSignature, p.signature);
  assert.equal(saved.brief!.brief, intent.brief);
  assert.notEqual(saved.version, p.version);
  await assert.rejects(confirmAnchor(root, data), { status: 409 });
  write(brief, { ...saved.brief!, brief: "Different words" });
  await assert.rejects(confirmAnchor(root, { ...data, version: saved.version }), { status: 409 });
  assert.equal((await read()).brief?.brief, "Different words");
});

test("scan, calibration and view changes invalidate coverage and anchors. Floor changes invalidate the plan", survey, async t => {
  const { root, inspected, read, write } = fixture(t);
  const p = await inspected();
  const anchors = { exit: [1,0,1], "open side": [2,0,2], panel: [3,1,2] };
  write(brief, { ...intent, anchorSignature: p.signature, anchors });
  const ready = await read();
  assert.equal(ready.canPlan, true);
  assert.equal((await read()).version, ready.version);
  write("src/generated/floor.json", { nx: 0, nz: 0 });
  assert.notEqual((await read()).version, ready.version);
  for (const [path, value] of [[scan, 2], [calibration, { ...scene, scale: 0.5 }], [views, [{x: 3}, {x: 2}]]] as const) {
    write(path, value);
    const stale = await read();
    assert.equal(stale.canPlan, false);
    assert.equal(stale.inspectionComplete, false);
    assert.equal(stale.staleAnchors, true);
    assert.deepEqual(stale.missing, ["open side", "exit", "panel"]);
    assert.notEqual(stale.signature, p.signature);
    assert.equal((await inspected()).canPlan, false);
  }
  const changed = await confirmAnchor(root, { name: "exit", world: [1,1,1], version: (await read()).version });
  assert.equal(changed.staleAnchors, false);
  assert.deepEqual(changed.missing, ["open side", "panel"]);
  assert.deepEqual(changed.brief?.anchors, { exit: [1,1,1] });
  assert.deepEqual(JSON.parse(readFileSync(join(root, brief), "utf8")).previousAnchors.anchors, anchors);
});

test("the measured walk's ready tone alone selects green", {timeout:2000}, () => {
  const css = readFileSync(new URL("../src/page/progress.ts", import.meta.url), "utf8");
  const tone = phaseTone("ready", false, true);
  assert.ok(css.includes("#walk-phase[data-tone=" + tone + "]{color:#8be0ad}"));
  assert.equal(phaseTone("ready", true, true), "warning");
});

test("preview and planning states come from the actual page and route, including on a warm read", {...survey, timeout:30000}, async t => {
  const { inspected, read, write } = fixture(t);
  const p = await inspected();
  write(brief, { ...intent, anchorSignature: p.signature, anchors: { exit: [1,0,1], "open side": [2,0,2], panel: [3,1,2] } });
  const current = await read();
  assert.equal(current.canPlan, true);
  assert.equal(progressLine(current, "failed"), "Preview needs attention");
  assert.equal(phaseTone("failed", false, true), "warning");
  assert.equal(phaseTone("failed", false, false), "warning");
  assert.equal(phaseTone("ready", false, true), "ready");
  for (const [state, line] of [
    ["planning", "Planning walk"], ["validating", "Checking camera path"], ["proposal", "Review proposed walk"],
    ["blocked", "Walk needs attention"], ["ready", "Measured walk ready"], ["stale", "Recheck walk"], ["edited", "Walk edited"],
  ] as const) assert.equal(progressLine({ ...current, route: { state, message:"" } }, "ready"), line);
});

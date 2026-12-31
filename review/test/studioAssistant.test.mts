import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FilmDoc } from "../src/film-types.ts";
import { directionContext, gradeEdit, guardCameraLock, propose } from "../src/studioAssistant.mts";
import { captureDirection } from "../src/page/directionBar.ts";
import { grabStill, type ApiV1Deps } from "../src/apiV1.mts";
import { addDraft, checkNewDraft, checkDraftPatch } from "../src/drafts.mts";

function measured(): FilmDoc {
  return {
    move: "walk", project: {engine: "remotion"}, track: {},
    subjects: [{ name: "pedestal" }, { name: "wall_panel" }],
    route: { waypoints: [{ dwell: 1.2 }, {}, { dwell: 8 }] },
    timeline: {fps: 30, frames: 450, rows: [
      {id: "walk", kind: "segments", segments: [
        {t0: 0, t1: 1.2, label: "stop 0"}, {t0: 7, t1: 15, label: "stop 1"},
      ]},
      {id: "looks", kind: "segments", segments: [
        {t0: 0, t1: 0.01, label: "pedestal", anchor: {a: ["arr", 0], o: 0}, ref: {list: "LOOKS", index: 0}},
        {t0: 8, t1: 13.1, label: "wall_panel", anchor: {a: ["arr", 1], o: 1}, ref: {list: "LOOKS", index: 1}},
      ]},
      {id: "effects", kind: "segments", segments: [
        {t0: 0, t1: 15, label: "public"}, {t0: 0, t1: 15, label: "secret", draftId: 1},
      ]},
      {id: "notes", kind: "segments", segments: [{t0: 7, t1: 15, label: "secret"}]},
    ]},
  } as unknown as FilmDoc;
}
const root = join(import.meta.dirname, "fixtures/radix-room");
const frame = 326;
const direction = (text: string) => propose(root, measured(), { frame, text, base: "same" });

test("invalid directions give readable advice on create, patch and propose", {timeout:5000}, async () => {
  const draft = {direction:{}, text:"a", t:0, frame:0};
  assert.throws(()=>checkNewDraft(draft), /Check the direction field fps/);
  assert.throws(()=>checkDraftPatch(draft), /Check the direction field fps/);
  await assert.rejects(direction(" "), /Enter a direction/);
});

test("an earlier look and second gentle warm ending have their own values and one base", async () => {
  const result = await direction("Give me two endings. In one, start turning earlier and hold on the panel. In the other, take a gentler turn and warm the picture. Leave the opening alone.");
  assert.equal(result.base, "same");
  const [early, late] = result.choices;
  assert.equal(early.delta, 0);
  assert.deepEqual(early.edit, [{kind: "look", index: 1, target: "wall_panel", offset: .25, duration: 5.1}]);
  assert.equal(late.delta, 0);
  assert.deepEqual(late.edit, [{kind: "look", index: 1, target: "wall_panel", offset: 1, duration: 5.7},
    {kind: "grade", at: 10.167, amount: .7}]);
});

test("direction, follow-up, locks, stop extension and selective undo", async () => {
  const first = await direction("Start turning toward the panel earlier and warm the picture.");
  assert.equal(first.choices[0].edit.length, 2);
  const next = await direction("Ease that turn over 5.9 seconds instead.");
  assert.deepEqual(next.choices[0].edit, [{kind: "look", index: 1, target: "wall_panel", offset: 1, duration: 5.9}]);
  assert.deepEqual((await direction("Keep the first five seconds unchanged")).lock, { lo: 0, hi: 149 });
  assert.deepEqual((await direction("Protect the last 1.5 seconds")).lock, { lo: 405, hi: 449 });
  const hold = await propose(root,measured(),{frame:420,text:"Hold this view one second longer."});
  assert.deepEqual(hold.choices[0].edit, [{kind: "hold", index: 2, dwell: 9, keep: false}]);
  assert.equal(hold.choices[0].delta, 1);
  const pause = await propose(root,measured(),{frame:215,text:"Hold this view one second longer."});
  assert.deepEqual(pause.choices[0].edit[1], {kind: "look", index: 1, target: "wall_panel", offset: 2, duration: 5.1});
  assert.equal((await direction("Undo just the proposed ending")).undo, true);
});

test("context includes submitted point, active cues, constraint and versions without drafts, notes or unrelated metadata", t => {
  const tmp = mkdtempSync(join(tmpdir(), "assistant-"));
  t.after(() => rmSync(tmp, {recursive:true, force:true}));
  mkdirSync(join(tmp,"review"));
  writeFileSync(join(tmp,"review/studio.json"), JSON.stringify({
    versions:[{id:"abc", name:"Original", source:"secret"}],
    lock:{lo:0,hi:149,digest:"secret"},recent:{comment:"secret"},
  }));
  const c = directionContext(tmp, measured(), frame, [210,449], [1,2,3]);
  assert.deepEqual(c.versions, [{id:"abc",name:"Original"}]);
  assert.deepEqual(c.lock,{lo:0,hi:149});
  assert.deepEqual(c.pin,[1,2,3]);
  assert.deepEqual(c.cues.map(e=>e.label),["stop 1","wall_panel","public"]);
  assert.doesNotMatch(JSON.stringify(c), /secret/);
  assert.throws(()=>guardCameraLock(tmp,"edit"),/locked/);
  assert.throws(()=>guardCameraLock(tmp,"undo"),/Cuts/);
});

test("a selected cue at the film end stays inside the last exported frame", () => {
  const film=measured();
  Object.assign(film,{ room:{A:[1,0], N:[0,1], C:[0,0]}, perFrame:[] });
  Object.assign(film.track,{frames:Array.from({length:450},()=>({pos:[0,1.6,0]}))});
  const shot=captureDirection({film,frame:449,point:null,loop:null,look:null,
    selected:{label:"cue",t0:13,t1:15.0083}},"selected");
  assert.deepEqual(shot.direction.range,[390,449]);
});

test("a playing private Library effect stays out of a requested MCP preview", async t=>{
  const tmp=mkdtempSync(join(tmpdir(),"assistant-still-"));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  mkdirSync(join(tmp,"review"));
  const film=measured();
  film.drafts=[{id:1,preview:"playing",why:null}];
  addDraft(tmp,{ text:"Private fog",frame:0,t:0,cue:null,point:null,anchor:null,item:null,
    where:{u:0,v:0,y:0,world:[0,0,0],place:0},active:{walk:null,effects:[],graphics:[],speed:0}});
  const api={root:tmp,film:()=>film,pages:()=>1,link:{askStill:()=>assert.fail("No request for this frame")}} as unknown as ApiV1Deps;
  const response=await grabStill(api,10);
  assert.equal(response.ok,false);
  assert.match(response.error,/unsent/);
});

test("unknown and ambiguous subjects ask once, explicit reply resolves the target", async () => {
  const film = measured();
  film.subjects.push({...film.subjects[1],name:"rear_panel"});
  const body = {frame,text:"Look at the panel earlier."};
  const a = await propose(root,film,body);
  assert.match(a.question!, /subject/);
  assert(!a.choices.length);
  const b = await propose(root,film,{...body,target:"rear_panel"});
  assert.deepEqual(b.choices[0].edit,[{kind:"look",index:1,target:"rear_panel",offset:.25,duration:5.1}]);
  assert.equal((await direction("Look at the crystal earlier.")).choices.length,0);
  await assert.rejects(propose(root,film,{...body,range:[300,450]}),/selection/);
});

test("light requests remain explicit, grades check engine, bounds and existing effects", async () => {
  assert.match((await direction("Make the lights warmer.")).question!, /fixture/);
  const partial = await direction("Look at the panel earlier and warm the lighting.");
  assert.match(partial.choices[0].warnings[0], /lights/);
  assert(partial.choices[0].edit.every(e=>e.kind!=="grade"));
  const grade = {kind:"grade" as const, at:10, amount:.7};
  const original = "export const EFFECTS = [];";
  assert.match(gradeEdit(original, measured(), grade), /"grade"/);
  assert.throws(()=>gradeEdit(original, measured(), {...grade,amount:NaN}));
  const film=measured();
  film.project.engine="playcanvas";
  assert.throws(()=>gradeEdit(original, film, grade),/engine/);
  film.project.engine="remotion";
  film.track.fx = {items: [{kind:"grade"}]} as NonNullable<FilmDoc["track"]["fx"]>;
  assert.throws(()=>gradeEdit(original, film, grade),/already/);
});

test("walking speed and unrecognized instructions never offer a camera edit", {timeout: 5000}, async () => {
  for (const text of ["Walk slower", "Slow down at the turnstiles", "Walk faster", "Speed up", "Set my pace",
                      "Slow down and warm the picture", "Take the last turn faster"]) {
    const p = await direction(text);
    assert.match(p.question!, /Direct can .*Set pace/);
    assert.deepEqual(p.choices, []);
    assert.equal(p.targets, undefined);
  }
  for (const text of ["Turn the music up", "make it sparkle", "turn bananas", "zoom and warm the picture"]) {
    assert.deepEqual((await direction(text)).choices, []);
  }
  assert.equal((await direction("Make the last turn gentler and the picture warmer")).choices[0].edit.length, 2);
});

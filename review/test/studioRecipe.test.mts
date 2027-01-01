import assert from "node:assert/strict";
import test from "node:test";
import { appendGrade, recipeGrades, transferCue } from "../src/filmEdit.mts";
import { cameraDigest } from "../src/studioLock.mts";
import type { FilmDoc } from "../src/film-types.ts";

test("transfer preserves unrelated effects and custom grades cannot silently become warmth",()=>{
  const base="export const EFFECTS: FxCue[] = [];\n";
  const grade=appendGrade(base,7.25,.7);
  assert.deepEqual(recipeGrades(grade),[{at:7.25,amount:.7}]);
  assert.throws(()=>recipeGrades(grade.replace("0.145","0.17")),/Custom grades/);
  const before=base.replace("[];","[{kind:'fog', at:2}];");
  const saved=appendGrade(before,7.25,.7);
  const next=transferCue(before,saved,"EFFECTS",1);
  assert.match(next.source,/kind:'fog'/);
  assert.deepEqual(recipeGrades(next.source),[{at:7.25,amount:.7}]);
  assert.throws(()=>transferCue(before,saved,"SUBJ",1));
});

test("opening checks the last included pose, readout and lens independently of exposure",()=>{
  const film={track:{fps:30,camera:{hFov:64},frames:Array.from({length:4},(_,i)=>({
    pos:[i,1,0],quat:[0,0,0,1],qTab:[0,0,0,1],ev:0,
  }))}} as unknown as FilmDoc;
  const sample=()=>cameraDigest(film,0,2);
  const original=sample();
  film.track.frames[2].ev=1;
  film.track.frames[3].pos[0]=9;
  assert.equal(sample(),original);
  film.track.frames[2].qTab[0]=1e-9;
  assert.notEqual(sample(),original);
  film.track.frames[2].qTab[0]=0;
  film.track.camera.hFov=68;
  assert.notEqual(sample(),original);
  assert.throws(()=>cameraDigest(film,3,4));
});

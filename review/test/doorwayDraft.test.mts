import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aperture, checkFiles, checkPreset, checkProject, createDraft, destinationPath, stageDraft } from "../src/doorwayDraft.mts";
import type { FilmDoc } from "../src/film-types.ts";
import { validate } from "../src/page/doorway/model.ts";

const settings = {material:"Fire",shape:"Circle",density:"Soft",brightness:1.52,glow:.21,sparks:1250,opacity:1,
  width:1,height:1,corners:4,approach:0,speed:1,crossing:5,exit:13.77,side:.6,forward:.18,gaze:4,
  ignite:.6,openS:1.25,close:6.25,closeS:1.15} as const;
const preset = {version:1,name:"Clear entrance",settings};

test("render clock leaves a full second after the crossing even though Review can preview less", () => {
  const short = {...settings,close:5.6};
  validate(short,8);
  assert.throws(()=>checkPreset({...preset,settings:short},8),/one second/);
  assert.equal(checkPreset({...preset,settings:{...settings,close:6}},8).settings.close,6);
  for (const time of [NaN, Infinity, -1, 7]) assert.throws(()=>checkPreset(preset,time));
});

test("aperture gets only bounded renderer inputs and cannot receive imported code or paths", () => {
  for (const material of ["Glass","Ripple"]) assert.throws(()=>checkPreset({...preset,settings:{...settings,material}},8),/preview only/);
  for (const change of [{sparks:12.5},{glow:"0.1"},{width:20},{forward:NaN},{clock:{}},{side:1/0},{shape:"../../door"}])
    assert.throws(()=>checkPreset({...preset,settings:{...settings,...change}},8));
  const arch=checkPreset({...preset,name:"../test'; throw 'hello",settings:{...settings,material:"Energy",shape:"Arch",width:.85}},8);
  assert.deepEqual(aperture(arch.settings),{material:"Energy",shape:"Arch",width:.85,height:1,corners:4,opacity:1});
  for (const data of [null,[],{...preset,version:"1"},{...preset,src:"path"},{...preset,settings:[]},{...preset,version:2}])
    assert.throws(()=>checkPreset(data,8));
});

test("an incompatible film is refused before evaluating any draft camera samples", () => {
  const doc={move:"glide",glide:{speed:.8},values:{graphics:[]},stale:{},track:{focusSource:"center autofocus"}};
  for (const change of [{move:"walk"},{glide:undefined},{values:{graphics:[1]}},{stale:{focus:"stale"}},
      {stale:{exposure:"stale"}},{track:{fx:{}}},{track:{film:{aperture:{}}}},{track:{focusSource:"fallback"}}])
    assert.throws(()=>checkProject({...doc,...change} as unknown as FilmDoc),/focused glide/);
});

test("a destination is never re-used, nested in the source or created for malformed input", async t => {
  const dir=mkdtempSync(join(tmpdir(),"doorway-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  const project=join(dir,"source"), output=join(dir,"output"), file=join(dir,"bad.json");
  mkdirSync(project);
  writeFileSync(file,"{");
  assert.equal(destinationPath(project,output),output);
  assert.throws(()=>destinationPath(project,join(project,"nested")),/outside/);
  for (const old of [file,project,dir]) await assert.rejects(createDraft(project,file,old),/protected/);
  await assert.rejects(createDraft(project,file,output),SyntaxError);
  assert.equal(readFileSync(file,"utf8"),"{");
  writeFileSync(file," ".repeat(8193));
  await assert.rejects(createDraft(project,file,output),/small JSON/);
  assert.deepEqual(readdirSync(dir).sort(),["bad.json","source"]);
});

test("scan links require distinct, plain, existing capture and sky names", t => {
  const dir=mkdtempSync(join(tmpdir(),"doorway-files-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  mkdirSync(join(dir,"public"));
  for (const f of ["scene.ply","sky.ply","second.ply"]) writeFileSync(join(dir,"public",f),"fixture");
  const first={files:["scene.ply","sky.ply"]};
  assert.equal(checkFiles(dir,[first,{files:["second.ply"]}]).length,3);
  linkSync(join(dir,"public/scene.ply"),join(dir,"public/alias.ply"));
  assert.throws(()=>checkFiles(dir,[first,{files:["alias.ply"]}]),/distinct/);
  for (const second of [{files:["..\\scene.ply"]},{files:["missing.ply"]},{files:["Scene.PLY"]},
      {files:["second.ply"],added:["snow.ply"]},{files:["second.ply:alt"]},{files:["second.ply/../scene.ply"]}])
    assert.throws(()=>checkFiles(dir,[first,second]));
});

test("failed measurements and a competing writer never publish a draft", t => {
  const dir=mkdtempSync(join(tmpdir(),"stage-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  const target=join(dir,"output");
  assert.throws(()=>stageDraft(target,temp=>{
    writeFileSync(join(temp,"focus.json"),"incomplete");
    throw Error("measurement failed");
  }),/measurement failed/);
  assert.deepEqual(readdirSync(dir),[]);
  assert.throws(()=>stageDraft(target,temp=>{
    writeFileSync(join(temp,"draft.json"),"{}");
    mkdirSync(target);
    writeFileSync(join(target,"owner.txt"),"mine");
  }),/EEXIST/);
  assert.deepEqual(readdirSync(dir),["output"]);
  assert.deepEqual(readdirSync(target),["owner.txt"]);
  assert.equal(readFileSync(join(target,"owner.txt"),"utf8"),"mine");
});

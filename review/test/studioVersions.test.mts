/** Real file transactions and journal, synthetic camera samples and explicit refresh faults.
 * The separate browser acceptance run covers actual exports and measured paths. */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FilmDoc } from "../src/film-types.ts";
import { fileVersion } from "../src/filmEdit.mts";
import { openHistory } from "../src/history.mts";
import { timelineStudio } from "../src/studio.mts";

const path = "src/blocking.ts";
const source = (offset: number, background = "white") => [
  'export const PATH = [{u: 93.21, v: 45.67, dwell: 1}, {u: 95, v: 48, dwell: 2}];',
  'export const LOOKS = [{a:["arr",0],o:0,target:"pedestal",dur:0.01}, {a:["arr",1],o:' + offset + ',target:"panel",dur:1}];',
  'export const EFFECTS = [];',
  'export const BACKGROUND = "' + background + '";\n',
].join("\n");

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "studio-cuts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["src", "public", "review"]) mkdirSync(join(root,dir));
  const write = (rel: string, text: string) => writeFileSync(join(root, rel), text);
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  write(path, source(.25));
  write("public/scene.ply", "synthetic placeholder");
  write("src/scene.json", "{}");
  write("src/gfxItems.ts", "export const gfx = 1;");
  write("review/notes.json", "private notes");
  write("review/drafts.json", "private drafts");
  let history = openHistory(root);
  function sample(): FilmDoc {
    const scan = statSync(join(root, "public/scene.ply"));
    const offset = Number(/o:([\d.]+),target:"panel"/.exec(read(path))![1]);
    const samples = [0,0,offset,offset].map(x => ({ pos: [x,1.6,1], quat:[0,0,0,1], qTab: [0,0,0,1] }));
    return {
      move:"walk", track:{fps:1, camera:{hFov:64}, frames:samples},
      route:{waypoints:[{u:93.21,v:45.67,dwell:1},{u:95,v:48,dwell:2}]},
      timeline:{fps:1, frames:4, rows:[
        {kind:"segments",id:"walk",segments:[{label:"stop 0",t0:0,t1:1},{label:"stop 1",t0:2,t1:4}]},
        {kind:"segments",id:"looks",segments:[{label:"pedestal",t0:0,t1:.01,anchor:{a:["arr",0],o:0}},
          {label:"panel",t0:2+offset,t1:3+offset,anchor:{a:["arr",1],o:offset}}]},
      ]},
      sourceVersions:Object.fromEntries([path,"src/scene.json","src/gfxItems.ts"].map(rel=>[rel,fileVersion(root,rel)])),
      scanStamps:{"scene.ply":scan.size+"-"+scan.mtimeMs},
      fxKey:"none", walkKey:"walk-"+offset,
    } as unknown as FilmDoc;
  }
  let film = sample();
  let failNext: (()=>void) | undefined;
  const open = () => timelineStudio(root, { film:()=>film, history, busy:()=>false, refresh:async()=>{
    if (failNext) {
      const inject=failNext;
      failNext=undefined;
      inject();
      throw Error("injected export failure");
    }
    film=sample();
    return {film};
  }});
  let studio = open();
  function external(rel: string, text: string) {
    write(rel,text);
    history.record([rel], "outside", "intervening change");
    film=sample();
  }
  const state=()=>studio.state();
  return {
    read, write, state, external, root,
    fail: (inject=()=>{})=>{failNext=inject;},
    run: (action:string,opts:object={})=>studio.run(action,{base:state().base,revision:state().revision,...opts}),
    restart: ()=>{history=openHistory(root);film=sample();studio=open();},
  };
}

test("saved alternatives and duplicates survive reopen, rename, discard and torn temporary files", async t=>{
  const f=fixture(t);
  const {id}=await f.run("save",{name:"First"});
  const revision=f.state().revision;
  const alias=await f.run("duplicate",{id,name:"Copy"});
  assert.notEqual(alias.id,id);
  await assert.rejects(f.run("discard",{id,revision}),/changed/);
  await f.run("rename",{id:alias.id,name:"Second"});
  f.write("review/studio.json.tmp","{");
  f.restart();
  assert.deepEqual(f.state().versions.map(v=>v.name),["First","Second"]);
  await f.run("discard",{id});
  assert.equal((await f.run("snapshot",{id:alias.id})).name,"Second");
  const v=f.state().versions[0];
  f.write("review/cuts/"+v.file+".json","{");
  await assert.rejects(f.run("restore",{id:alias.id}),/damaged/);
  assert.equal(f.read(path),source(.25));
});

test("copy checks its ticket and base then changes just the selected cue, with undo and redo after restart",async t=>{
  const f=fixture(t);
  const {id}=await f.run("save",{name:"Early"});
  const stale=f.state().base;
  f.external(path,source(.75,"gray"));
  const args={id,list:"LOOKS",index:1};
  const preview=await f.run("previewCopy",args);
  assert.match(preview.before,/o:0\.75/);
  assert.match(preview.after,/o:0\.25/);
  await assert.rejects(f.run("copy",{...args,ticket:"wrong"}),/cue/);
  await assert.rejects(f.run("copy",{...args,ticket:preview.ticket,base:stale}),/changed/);
  const count=f.state().history.length;
  const change=await f.run("copy",{...args,ticket:preview.ticket});
  assert.equal(f.state().history.length,count+1);
  assert.equal(f.read(path),source(.25,"gray"));
  f.restart();
  await f.run("undo",{step:change.step});
  assert.equal(f.read(path),source(.75,"gray"));
  f.restart();
  const redo=await f.run("redo");
  assert.equal(f.read(path),source(.25,"gray"));
  await f.run("undo",{step:redo.step});
  f.external(path,source(.8,"silver"));
  await assert.rejects(f.run("redo"),/redo/);
  assert.equal(f.read(path),source(.8,"silver"));
});

test("restore rejects recalibration, missing scan and protected changes, preserving graphics, notes and drafts",async t=>{
  const f=fixture(t);
  const {id}=await f.run("save",{name:"Opening"});
  f.external(path,source(.7));
  f.external("src/gfxItems.ts","export const gfx = 42;");
  await f.run("lock",{lo:2,hi:3});
  await assert.rejects(f.run("restore",{id}),/locked/i);
  assert.equal(f.read(path),source(.7));
  await f.run("lock",{lo:0,hi:1});
  await f.run("restore",{id});
  assert.equal(f.read(path),source(.25));
  assert.equal(f.read("src/gfxItems.ts"),"export const gfx = 42;");
  assert.equal(f.read("review/notes.json"),"private notes");
  assert.equal(f.read("review/drafts.json"),"private drafts");
  f.external("src/scene.json",'{"scale":2}');
  assert.equal(f.state().versions[0].compatible,false);
  await assert.rejects(f.run("restore",{id}),/calibration/i);
  rmSync(join(f.root,"public/scene.ply"));
  assert.throws(f.state,/scan/i);
});

test("a failed rebuild restores the last film, a later writer takes priority",async t=>{
  const f=fixture(t);
  const {id}=await f.run("save",{name:"Original"});
  f.external(path,source(.5));
  const before=f.state();
  f.fail();
  await assert.rejects(f.run("restore",{id}),/injected/);
  assert.equal(f.read(path),source(.5));
  assert.equal(f.state().base,before.base);
  assert.equal(f.state().step,before.step);
  f.fail(()=>f.external(path,source(.6)));
  await assert.rejects(f.run("restore",{id}),/injected/);
  assert.equal(f.read(path),source(.6));
  f.restart();
  assert.equal(f.state().versions.length,1);
});

test("a newly protected ending invalidates a previous undo target", async t => {
  const f=fixture(t);
  const {id}=await f.run("save",{name:"First"});
  f.external(path,source(.8));
  const {step}=await f.run("restore",{id});
  assert(f.state().undo);
  await f.run("lock",{lo:2,hi:3});
  assert.equal(f.state().undo,null);
  await assert.rejects(f.run("undo",{step}),/undo/i);
  assert.equal(f.read(path),source(.25));
});

test("portable recipe retains subject names and pacing without locations, pins, approval or survey results",async t=>{
  const f=fixture(t);
  const recipe=await f.run("recipe");
  const [camera]=recipe.camera;
  assert.equal(camera.looks[1].target,"panel");
  assert.equal(camera.stops[1].dwell,2);
  assert.doesNotMatch(JSON.stringify(recipe),/93\.21|45\.67|private|clearance|people|approved|signature|digest/i);
});

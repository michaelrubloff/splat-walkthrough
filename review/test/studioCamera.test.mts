import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { FilmDoc } from "../src/film-types.ts";
import { fileVersion } from "../src/filmEdit.mts";
import { cameraRecipe, prepareCamera } from "../src/studioCamera.mts";

function project(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),"camera-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"src"));
  mkdirSync(join(root,"review"));
  const write=(file:string,text:string)=>writeFileSync(join(root,"src",file),text);
  const text=`
import { at } from "./room.ts";
export const PATH = [
  {u:0,v:0,dwell:1},
  {u:2,v:0,dwell:5,speed:.6}, // preserve
];
export const SUBJ={panel:at(3,0,1.5)};
export const LOOKS=[{a:["arr",0],o:0,target:"path",dur:.01},{a:["arr",1],o:1,target:"panel",dur:2}];
export const EFFECTS=[{kind:"grade",at:{a:["arr",1],o:.4}},{kind:"fog",at:2.2}];
export const SOUNDS=[{at:{a:["dep",1],o:-1.1},sound:"wind"}];
export const LENS_HFOV=64;
export const BACKGROUND={color:[.1,.5,.8]};
`;
  write("blocking.ts",text);
  write("motion.ts","// WALK_LENS_HEIGHT");
  write("gfxItems.ts","export const GFX=[];");
  const film={
    move:"walk", track:{lensFov:64},room:{C:[3,2],A:[0,1],N:[-1,0]},
    sourceVersions:{"src/blocking.ts":fileVersion(root,"src/blocking.ts")},
    route:{waypoints:[{u:0,v:0,dwell:1},{u:2,v:0,dwell:5,speed:.6}]},
    subjects:[{name:"panel",x:3,y:1.5,z:5}],
    timeline:{frames:300,fps:30,rows:[
      {id:"walk",kind:"segments",segments:[{label:"stop 0",t0:0,t1:1},{label:"stop 1",t0:5,t1:10}]},
      {id:"looks",kind:"segments",segments:[{label:"path",t0:0,t1:.01},{label:"panel",t0:6,t1:8,anchor:{a:["arr",1],o:1}}]},
    ]},
  } as unknown as FilmDoc;
  return {root,film,write,text,read:()=>readFileSync(join(root,"src/blocking.ts"),"utf8"),
    edit:(edits:unknown)=>prepareCamera(root,film,edits)};
}

test("staged camera changes preserve unrelated code and keep gaze separate from standing points",async t=>{
  const p=project(t);
  const result=await p.edit([{kind:"move",index:1,u:2.3,v:.1},{kind:"look",index:1,point:[2,1.6,4],duration:2.4,ease:.6}]);
  assert.match(result.source,/u:2.3,v:0.1,dwell:5/);
  assert.ok(result.source.includes("picked: at(2, 1, 1.6)") && result.source.includes('target:"picked"'));
  assert.ok(result.source.includes("panel:at(3,0,1.5)") && result.source.includes("// preserve"));
  assert.ok(result.source.includes("BACKGROUND={color:[.1,.5,.8]}") && result.source.includes("TURN_EASE = [1,0.6]"));
  assert.equal(p.read(),p.text);
  assert.equal(result.adjust,1);
  assert.equal((await p.edit({kind:"hold",index:1,dwell:6})).adjust,0);
});

test("new stops renumber direct ties but not fixed clocks, and refuse ambiguous external ties",async t=>{
  const p=project(t);
  const stop={kind:"insert",index:1,u:1,v:.1,dwell:.3};
  const {source}=await p.edit(stop);
  for(const tie of ['["arr",2],o:.4','["arr",2],o:1','["dep",2],o:-1.1','kind:"fog",at:2.2'])
    assert.ok(source.includes(tie));
  const removed=await p.edit([stop,{kind:"remove",index:1}]);
  assert.ok(removed.source.includes('["dep",1],o:-1.1') && !removed.source.includes('"dwell":0.3'));
  p.write("gfxItems.ts",'export const GFX=[{t0:{a:["dep",1],o:.1}}];');
  await assert.rejects(p.edit(stop),/graphic uses/i);
  await p.edit({kind:"insert",index:1,u:1,v:.1});
  assert.equal(p.read(),p.text);
});

test("recipes are coordinate free, unconfirmed names and conflicting sources stop before sampling",async t=>{
  const p=project(t);
  const recipe=cameraRecipe(p.root,p.film);
  assert.doesNotMatch(JSON.stringify(recipe),/"(?:u|v|x|y|z|point|people|approval|clearance)":/);
  recipe[0].looks[1].target="unknown";
  await assert.rejects(p.edit(recipe),/Confirm the target/);
  await assert.rejects(p.edit({kind:"move",index:1,u:NaN,v:1}),/must be/);
  await assert.rejects(p.edit({kind:"remove",index:0}),/interior/);
  await assert.rejects(p.edit({kind:"look",index:1,point:[0,2,"3);"]}),/coordinate/);
  p.write("motion.ts","// previous project");
  await assert.rejects(p.edit({kind:"lens",height:1.6}),/older project/);
  await p.edit({kind:"lens",hfov:72});
  p.write("blocking.ts",p.text+" // later");
  await assert.rejects(p.edit({kind:"check"}),/current walk/);
});

import { angularPeak, fitAim, type AimFix } from "../src/aimTiming.ts";

test("suggest the first passing Hold and Turn steps together, including the camera tail", {timeout:3000}, async()=>{
  const timeline=(duration:number,dwell:number,rate:number)=>({
    fps:30, frames:Math.floor(30*(5+dwell)),stops:[{wp:2,arr:5,dep:5+dwell}],
    looks:[{t:0,dur:.01},{t:6,dur:duration}],
    perFrame:Array.from({length:Math.floor(30*(5+dwell))},(_,i)=>({yaw:i*rate*Math.PI/5400,pitch:0})),
  });
  const steps:AimFix[]=[];
  const answer=await fitAim(timeline(2,3,31),1,[0,1],async fix=>{
    steps.push(structuredClone(fix));
    return timeline(fix.duration??2,fix.hold!.dwell,(fix.duration??2)<2.1 ? 31 : 29.9);
  });
  assert.deepEqual(answer?.fix,{duration:2.1,hold:{index:2,dwell:4.4}});
  assert.ok(steps.some(f=>f.duration===2.05));
  assert.match(answer!.message,/Turn 1 to 2.10 s.*Hold at handle 3 to 4.40 s.*Keep total/);
  assert.equal(answer?.automatic,false);
  const slight=timeline(2,6,30.1);
  assert.ok(Math.abs(angularPeak(slight)-30.1)<1e-7);
  const rounded=await fitAim(slight,1,[0,1],async fix=>timeline(fix.duration!,6,29.95));
  assert.equal(rounded?.automatic,true);
  assert.match(rounded!.message,/automatically to 2.05 s/);
  assert.equal(await fitAim(timeline(2,6,28),1,[0,1],async()=>assert.fail()),undefined);
});

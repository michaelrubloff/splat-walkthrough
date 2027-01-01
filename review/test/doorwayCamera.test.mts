import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Euler, Quaternion } from "three";
import { PHONE, tabWindow, type Track } from "../../core/src/track.ts";
import { buildCamera, focusCamera, focusCoverage, preflightCamera, rackFocus } from "../src/doorwayCamera.mts";
import { destination, radius, sample, source, starters, type Settings } from "../src/page/doorway/model.ts";
import { readout } from "../src/page/doorway/readout.ts";

const eye = () => [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
const glide = {speed:1,height:1.5,ease:0};
function straight(offset = 0): Track {
  const [t0,t1] = tabWindow(PHONE);
  const camera = {...PHONE,hFov:64};
  const clock = {ignite:0.6,openS:1.25,close:6.25,closeS:1.15};
  const matrix = eye();
  matrix[13] = 1.5;
  const frames = Array.from({length:240},(_,i) => {
    const t = i/30+PHONE.readout/2;
    const z = 5-t;
    const quat = new Quaternion().setFromEuler(new Euler(t*0.02,t*0.03,0,"YXZ")).toArray();
    return {frame:i,t,pos:[offset,1.5,z],quat,ev:0,wb:[1,1,1],focus:4,pupilMm:130,
      qTab:Array.from({length:16},()=>[0,0,0,1]).flat(),
      film:{t,portal:0,place:z>0?0:1,planeDist:z,radius:radius(clock as Settings,t,1)}};
  });
  return {
    format:"splat-walkthrough-track",version:1,fps:30,frameCount:frames.length,
    shape:"16:9",size:[1920,1080],lensFov:64,lensMode:"diagonal",focusSource:"center autofocus",
    checksum:Math.round(frames.reduce((v,_,i)=>v+offset+1.5+5-i/30,0)*100)/100,
    scene:{scale:1,floor:0,rot:[0,0,0],flipX:false,position:[0,0,0],quat:[0,0,0,1],matrix:eye()},
    camera,qTab:{count:16,t0,t1},film:{far:100,extSplats:false,
      places:[{name:"Near",files:["scene.ply"],matrix:eye()},{name:"Far",files:["b.ply"],matrix:eye()}],
      portals:[{from:0,to:1,ground:-1.5,radius:1,matrix,clock}],
      look:{spin:1,glowKey:1.05,hazeRgb:[1,1,1],ember:Array(3).fill([1,1,1]),lightTint:Array(2).fill([1,1,1])}},
    frames,
  } as unknown as Track;
}

test("unchanged glide preserves every camera sample and is clearly awaiting a depth pass",()=>{
  const t=straight(), original=structuredClone(t), s=source(t);
  const result=buildCamera(s,starters(s)[0],glide);
  assert.match(result.focusSource,/pending/);
  assert.deepEqual(result.frames,t.frames);
  result.frames[0].pos[1]=9;
  result.film!.places[1].matrix[12]=1;
  assert.deepEqual(t,original);
});

test("a turned, shifted exit uses the same framing as Review and recomputes the exposure window",()=>{
  const s=source(straight(0.25)), d={...starters(s)[1],side:0.6,forward:0.18};
  const result=buildCamera(s,d,glide);
  assert.deepEqual(result.film!.places[1].matrix,destination(s,d));
  assert.equal(result.film!.places[1].matrix[12],-0.6);
  assert.equal(result.film!.places[1].matrix[14],0.18);
  assert.notDeepEqual(result.frames[150].qTab,s.track.frames[150].qTab);
  for(const [i,f] of result.frames.entries()){
    const preview=sample(s,d,i);
    assert.deepEqual(f.pos,preview.pos);
    assert.deepEqual(f.quat,preview.quat);
    assert.deepEqual(f.film,preview.film);
  }
});

test("preview seeks reuse Final's readout without changing the original sensor samples",()=>{
  const s=source(straight()), d={...starters(s)[1],crossing:4.5,speed:1.15,approach:1};
  const before=structuredClone(s.track), sensor=readout(s), track=buildCamera(s,d,glide);
  for (const i of [135,0,56,239,134,135,136,1]) {
    const preview=sensor(d,sample(s,d,i));
    assert.deepEqual(preview.qTab,track.frames[i].qTab);
  }
  assert.deepEqual(s.track,before);
  // Review can also preview a rolled source, which is outside the Final glide contract.
  const rolled=source(straight());
  for(const f of rolled.track.frames) f.qTab=Array.from({length:16},()=>[0,0,Math.sin(.01),Math.cos(.01)]).flat();
  const view=readout(rolled)(d,sample(rolled,d,100));
  const raw=new Quaternion().fromArray(view.quat).multiply(new Quaternion().fromArray(view.qTab,4));
  assert.ok(Math.abs(new Euler().setFromQuaternion(raw,"YXZ").z-.02)<1e-6);
  assert.throws(()=>buildCamera(rolled,d,glide),/raw glide roll/);
});

test("retime preserves a level glide and evaluates all 16 sensor orientations on the new clock",()=>{
  const s=source(straight()), d={...starters(s)[1],crossing:4.5,speed:1.15,approach:1};
  const result=buildCamera(s,d,glide);
  assert.notEqual(result.checksum,s.track.checksum);
  assert.equal(source(result).frame,135);
  for(const [i,f] of result.frames.entries()){
    assert.equal(f.t,i/30+PHONE.readout/2);
    assert.equal(f.qTab.length,64);
    const q=new Quaternion().fromArray(f.quat);
    const level=(orientation:Quaternion)=>assert.ok(Math.abs(new Euler().setFromQuaternion(orientation,"YXZ").z)<1e-9);
    level(q);
    for(let j=0;j<16;j++){
      const rel=new Quaternion().fromArray(f.qTab,j*4);
      assert.ok(Math.abs(rel.length()-1)<1e-10);
      level(q.clone().multiply(rel));
    }
  }
});

test("bad openings, clipped moves, excessive glide speed and unsupported refraction fail before measurement",()=>{
  const s=source(straight()), [d]=starters(s);
  assert.throws(()=>buildCamera(s,{...d,speed:.8},glide),/clips a moving endpoint/);
  assert.throws(()=>buildCamera(s,{...d,approach:20},glide),/speed/);
  assert.throws(()=>buildCamera(s,{...d,close:5.5},glide),/one second/);
  assert.throws(()=>buildCamera(s,{...d,openS:5},glide),/opening/);
  assert.throws(()=>buildCamera(s,{...d,material:"Glass"},glide),/preview/);
  assert.throws(()=>buildCamera(source(straight(.75)),d,glide),/inner 70%/);
  assert.throws(()=>buildCamera(source(straight(.39)),{...d,shape:"Arch",width:.5},glide),/inner 70%/);
});

test("reject malformed or stale sensor, timeline, focus, exposure and camera transforms",()=>{
  const edits:((t:Track)=>void)[]=[
    t=>t.frames[12].film!.radius=42, t=>t.frames[10].film!.planeDist=-5,
    t=>t.frames[4].t=1,t=>t.frames[8].film!.t=.54,t=>t.frames[5].qTab[3]=2,
    t=>t.frames[1].focus=NaN,t=>t.frames[100].ev=.1,t=>t.frames[199].wb[2]=.98,
    t=>t.frames[10].quat[0]=Infinity,t=>t.qTab.count=15,t=>t.checksum++,
    t=>t.frames[180].frame--,t=>t.film!.places[1].matrix[5]=0,t=>t.camera.readout=.5,
    t=>t.focusSource="subject points",t=>t.scene.flipX=true,t=>t.size![0]=10,
  ];
  for (const edit of edits){
    const s=source(straight());
    edit(s.track);
    assert.throws(()=>buildCamera(s,starters(s)[0],glide),/Doorway camera/);
  }
});

test("focus racks in diopters and the pupil follows. Missing hits interpolate and an empty pass fails",()=>{
  const rack=rackFocus([30,...Array(29).fill(1),...Array(90).fill(8)],30);
  assert.deepEqual(rack(0),{focus:1,pupilMm:40});
  assert.ok(rack(1.1).focus>1 && rack(1.1).focus<3);
  assert.ok(rack(3).focus>7.99 && rack(3).pupilMm>129);
  for(const samples of [[],[30,30],[1,Infinity],[2,0]])assert.throws(()=>rackFocus(samples,30));
});

test("distinguish supported area depth from interpolation and reject stale or unsupported estimates",()=>{
  const zones={narrow:[30,30,2],wide:[30,30,6],area:[7,30,1],areaHits:[5,4,25]};
  const depth=[7,30,1.714];
  assert.deepEqual(focusCoverage(depth,zones),{areaOnly:1,noHit:1});
  for (const bad of [[4,4,25],[5,4,26],[5,4],[5.1,4,25],[NaN,4,25],[-1,4,25]])
    assert.throws(()=>focusCoverage(depth,{...zones,areaHits:bad}),/support|incomplete/);
  for (const bad of [[7,30,3],[30,30,1.714],[7,0,1.714]])
    assert.throws(()=>focusCoverage(bad,zones),/inconsistent|incomplete/);
});

test("probe surveyed support without writes and refuse an existing AF file",()=>{
  const s=source(straight()), d=starters(s)[0];
  const root=mkdtempSync(join(tmpdir(),"camera-"));
  try {
    const dest=join(root,"src/generated");
    mkdirSync(dest,{recursive:true});
    mkdirSync(join(root,"tools/out"),{recursive:true});
    const f={x0:-8,z0:-8,nx:16,nz:16,res:1,h:Array(256).fill(0)};
    writeFileSync(join(root,"src/scene.json"),JSON.stringify({...s.track.scene,places:[s.track.scene]}));
    writeFileSync(join(dest,"floor.json"),JSON.stringify(f));
    const floor=(v:unknown)=>writeFileSync(join(dest,"floors.json"),JSON.stringify([null,v]));
    for(const bad of [null,{...f,h:Array(256).fill(null)},{...f,h:Array(256).fill(.1)}]){
      floor(bad);
      assert.throws(()=>preflightCamera(s,d,root,glide),/floor|height/);
    }
    floor(f);
    assert.equal(preflightCamera(s,d,root,glide).firstDestinationFrame,150);
    const rolled=source(straight());
    rolled.track.frames[87].qTab.splice(60,4,0,0,Math.sin(.01),Math.cos(.01));
    assert.throws(()=>preflightCamera(rolled,d,root,glide),/raw glide roll at 87, row 15/);
    // A simultaneous yaw/pitch turn can introduce bank if we slerp the two rows bracketing t=0.
    const turned=source(straight()), {t0,t1,count}=turned.track.qTab;
    const f0=turned.track.frames[0];
    f0.qTab=Array.from({length:count},(_,i)=>{
      const t=(t0+(t1-t0)*i/(count-1))*Math.PI/180;
      const q=new Quaternion().setFromEuler(new Euler(5*t,10*t,0,"YXZ"));
      return new Quaternion().fromArray(f0.quat).invert().multiply(q).toArray();
    }).flat();
    assert.equal(preflightCamera(turned,d,root,glide).firstDestinationFrame,150);
    writeFileSync(join(dest,"afdepth.json"),"protected");
    assert.throws(()=>focusCamera(s,d,root,"python",glide),/existing camera data/);
    assert.equal(readFileSync(join(dest,"afdepth.json"),"utf8"),"protected");
    assert.deepEqual(readdirSync(join(root,"tools/out")),[]);
  }finally{
    rmSync(root,{recursive:true});
  }
});

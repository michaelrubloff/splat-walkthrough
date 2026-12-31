import assert from "node:assert/strict";
import test from "node:test";
import type { Track } from "../../core/src/track.ts";
import { appearance, camera, destination, mix, radius, ring, sample, source, starters, storedPresets, unpack, validate } from "../src/page/doorway/model.ts";

const ident = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
const track = () => ({
  fps:30, film:{places:[{matrix:ident},{matrix:ident}],look:{glowKey:1.05}, portals:[
    {from:0,to:1,matrix:ident,radius:1,clock:{ignite:0.6,openS:1.25,close:6.25,closeS:1.15}},
  ]},
  frames:Array.from({length:240},(_,i)=>{
    const t=i/30+0.006;
    return {frame:i,pos:[0,0,5-t],quat:[0,0,0,1],focus:2,pupilMm:4,
      film:{t,place:t<5?0:1,portal:0,planeDist:5-t}};
  }),
}) as unknown as Track;

test("preset saves merge other tabs and keep unreadable rows", {timeout:5000}, ()=>{
  const settings=starters(source(track()))[0];
  const row=(name:string)=>({name,version:1 as const,settings});
  const future='{"version":2, "number":9007199254740993}';
  let raw="["+future+","+JSON.stringify(row("old"))+"]";
  const storage={getItem:()=>raw,setItem:(_:string,v:string)=>{raw=v;}};
  assert.deepEqual(storedPresets(storage),[row("old")]);
  storedPresets(storage,row("X"));
  assert.deepEqual(storedPresets(storage,row("Y")).map(x=>x.name),["Y","X","old"]);
  assert.ok(raw.includes(future));
  assert.throws(()=>storedPresets(storage,row("old")), /taken/);
  raw="{}";
  assert.throws(()=>storedPresets(storage,row("Z")));
  assert.equal(raw,"{}");
});

test("mixing rim and exit leaves the opening shape, approach and clock alone",()=>{
  const s=source(track()),[a,b]=starters(s);
  const d={...b,shape:"Arch" as const,approach:12,crossing:4.4};
  const bright=mix(d,a,appearance);
  assert.equal(bright.exit,b.exit);
  assert.equal(bright.shape,"Arch");
  assert.equal(bright.brightness,a.brightness);
  const straight=mix(d,a,camera);
  assert.equal(straight.gaze,0);
  assert.equal(straight.approach,12);
  assert.equal(straight.brightness,b.brightness);
  assert.equal(straight.crossing,4.4);
});
test("changing destination rotates the second place about the opening only",()=>{
  const t=track(), initial=structuredClone(t);
  const s=source(t),[a,b]=starters(s);
  assert.deepEqual(destination(s,a),ident);
  const matrix=destination(s,{...b,side:0.6,forward:0.2});
  assert.equal(matrix[12],-0.6);assert.equal(matrix[14],0.2);
  assert.ok(Math.abs(matrix[0]-Math.cos(b.exit*Math.PI/180))<1e-10);
  assert.deepEqual(t,initial);
});
test("retimed motion crosses once at the chosen time, independent of scrub order",()=>{
  const s=source(track()),[a,b]=starters(s);
  assert.equal(a.crossing,5);
  assert.deepEqual(sample(s,a,60).pos,s.track.frames[60].pos);
  const d={...b,approach:20,crossing:4.5,speed:1.15};
  const middle=sample(s,d,135);
  assert.equal(middle.film!.place,1);
  assert.equal(sample(s,d,134).film!.place,0);
  for(let i=0;i<240;i++) {
    const input=sample(s,d,i);
    assert.equal(input.film!.place,i>=135?1:0);
    assert.ok(Math.abs(Math.hypot(...input.quat)-1)<1e-9);
  }
  assert.deepEqual(sample(s,d,135),middle);
});
test("invalid clocks, a closed door and a path that misses the opening cannot silently pass",()=>{
  const t=track(), s=source(t), [d]=starters(s);
  assert.equal(radius(d,0.2,1),0);
  assert.equal(radius(d,5,1),1);
  assert.equal(radius(d,7.5,1),0);
  for (const key of [{ignite:4.2},{close:4.99},{closeS:2},{openS:0}])
    assert.throws(()=>validate({...d,...key},8));
  t.frames[150].pos[0]=1;
  assert.throws(()=>sample(s,d,150),/close to the edge/);
});
test("preset data has a bounded versioned format and no scan data",()=>{
  const s=source(track()), [,b]=starters(s);
  const row={version:1,name:"A mix",settings:b};
  assert.deepEqual(unpack(JSON.parse(JSON.stringify(row)),8),row);
  for (const change of [{shape:"<b>"},{opacity:false},{side:Infinity},{sparks:-1},{exit:"0"},{src:"x"},{material:"Smoke"}])
    assert.throws(()=>unpack({...row,settings:{...b,...change}},8));
  assert.throws(()=>unpack({...row,version:2},8));
  assert.throws(()=>unpack({...row,name:" "},8));
  assert.throws(()=>unpack({...row,path:"scan"},8));
  assert.equal(ring(s,{...b,material:"Seamless"}).glow,0);
});
test("ordinary walks, multiple crossings and morph-only links cannot enter the doorway editor",()=>{
  assert.throws(()=>source({...track(),film:undefined}));
  const t=track();t.frames[190].film!.place=0;
  assert.throws(()=>source(t));
  const m=track();m.film!.portals[0].morphOnly=true;
  assert.throws(()=>source(m));
});
